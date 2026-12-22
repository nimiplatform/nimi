#import <CoreFoundation/CoreFoundation.h>
#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <Foundation/Foundation.h>
#import <Security/SecCode.h>
#import <Security/SecRequirement.h>
#import <ServiceManagement/ServiceManagement.h>

#include "macos_profile.h"

#include <Availability.h>
#include <bsm/libbsm.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <libproc.h>
#include <limits.h>
#include <membership.h>
#include <pwd.h>
#include <signal.h>
#include <spawn.h>
#include <stddef.h>
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/attr.h>
#include <sys/event.h>
#include <sys/kauth.h>
#include <sys/proc_info.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/un.h>
#include <sys/vnode.h>
#include <sys/wait.h>
#include <unistd.h>

// Request an OS-owned location on the target volume, outside the tool workspace.
int nimi_open_delete_staging(int parent, const char *workspace, char *resolved, size_t capacity) {
    @autoreleasepool {
        if (!workspace || !resolved || !capacity) { errno = EINVAL; return -1; }
        char parent_path[PATH_MAX];
        if (fcntl(parent, F_GETPATH, parent_path) == -1) return -1;
        NSURL *target = [NSURL fileURLWithFileSystemRepresentation:parent_path isDirectory:YES relativeToURL:nil];
        NSURL *root = [NSURL fileURLWithFileSystemRepresentation:workspace isDirectory:YES relativeToURL:nil];
        NSFileManager *manager = NSFileManager.defaultManager;
        NSURL *dir = [manager URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask
                             appropriateForURL:target create:YES error:NULL];
        if (!dir) { errno = EACCES; return -1; }
        const char *created = dir.fileSystemRepresentation;
        int fd = -1;
        int failure = EACCES;
        NSURLRelationship relationship;
        char canonical[PATH_MAX];
        struct stat owned, source;
        if (!created || ![manager getRelationship:&relationship ofDirectoryAtURL:root toItemAtURL:dir error:NULL]
            || relationship != NSURLRelationshipOther) goto fail;
        if (!realpath(created, canonical)) { failure = errno; goto fail; }
        if (strlen(canonical) >= capacity) { failure = ENAMETOOLONG; goto fail; }
        fd = open(canonical, O_RDONLY | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW_ANY);
        if (fd < 0) { failure = errno; goto fail; }
        if (fstat(fd, &owned) || fstat(parent, &source) || owned.st_dev != source.st_dev ||
            owned.st_uid != geteuid() || (owned.st_mode & 077) != 0) goto fail;
        strlcpy(resolved, canonical, capacity);
        return fd;
    fail:
        if (fd >= 0) close(fd);
        if (created) rmdir(created);
        errno = failure;
        return -1;
    }
}

enum {
    NIMI_MACOS_ACL_SEARCH_DIRECTORY = 1,
    NIMI_MACOS_ACL_PRODUCT_CONTROL_DIRECTORY = 2,
    NIMI_MACOS_ACL_DATA_DIRECTORY = 3,
    NIMI_MACOS_ACL_MODIFY_FILE = 4,
    NIMI_MACOS_ACL_SHARED_DIRECTORY = 6,
    NIMI_MACOS_ACL_SHARED_EXECUTABLE_DIRECTORY = 7,
    NIMI_MACOS_ACL_SELECTED_ROOT = 8,
    NIMI_MACOS_ACL_SHARED_FILE = 9,
    NIMI_MACOS_ACL_SHARED_EXECUTABLE_FILE = 10,
};

static const acl_permset_mask_t NIMI_MACOS_ACL_SEARCH_MASK = ACL_SEARCH;
// File rights must propagate through newly created directories to reach their
// children on APFS. Traversal/execute is granted separately to directories.
static const uint32_t NIMI_MACOS_ACL_SHARED_FILE_INHERITANCE =
    ACL_ENTRY_FILE_INHERIT | ACL_ENTRY_DIRECTORY_INHERIT;
static const acl_permset_mask_t NIMI_MACOS_ACL_MODIFY_MASK =
    ACL_READ_DATA | ACL_WRITE_DATA | ACL_EXECUTE | ACL_DELETE | ACL_APPEND_DATA |
    ACL_READ_ATTRIBUTES | ACL_WRITE_ATTRIBUTES | ACL_READ_EXTATTRIBUTES |
    ACL_WRITE_EXTATTRIBUTES | ACL_READ_SECURITY | ACL_SYNCHRONIZE;
static const acl_permset_mask_t NIMI_MACOS_ACL_BROAD_MUTATION_MASK =
    ACL_WRITE_DATA | ACL_DELETE | ACL_APPEND_DATA | ACL_DELETE_CHILD |
    ACL_WRITE_ATTRIBUTES | ACL_WRITE_EXTATTRIBUTES | ACL_WRITE_SECURITY |
    ACL_CHANGE_OWNER;

static int nimi_fixed_runtime_service_identity(uid_t *uid, gid_t *gid, uuid_t uuid) {
    if (uid == NULL || gid == NULL || uuid == NULL) return EINVAL;
    errno = 0;
    struct passwd *account = getpwnam(NIMI_MACOS_RUNTIME_ACCOUNT);
    int account_error = errno;
    if (account == NULL) return account_error != 0 ? account_error : ENOENT;
    if (account->pw_name == NULL || account->pw_dir == NULL || account->pw_shell == NULL ||
        strcmp(account->pw_name, NIMI_MACOS_RUNTIME_ACCOUNT) != 0 ||
        account->pw_uid != account->pw_gid || account->pw_uid < 450 || account->pw_uid > 499 ||
        strcmp(account->pw_dir, "/var/empty") != 0 ||
        strcmp(account->pw_shell, "/usr/bin/false") != 0) {
        return EACCES;
    }
    uid_t account_uid = account->pw_uid;
    gid_t account_gid = account->pw_gid;
    errno = 0;
    struct group *group = getgrnam(NIMI_MACOS_RUNTIME_ACCOUNT);
    int group_error = errno;
    if (group == NULL) return group_error != 0 ? group_error : ENOENT;
    if (group->gr_name == NULL ||
        strcmp(group->gr_name, NIMI_MACOS_RUNTIME_ACCOUNT) != 0 ||
        account_gid != group->gr_gid) {
        return EACCES;
    }
    int status = mbr_uid_to_uuid(account_uid, uuid);
    if (status != 0) return status;
    *uid = account_uid;
    *gid = account_gid;
    return 0;
}

static int nimi_fixed_runtime_service_uid(uid_t *output) {
    if (output == NULL) return EINVAL;
    gid_t ignored_gid = 0;
    uuid_t ignored_uuid;
    return nimi_fixed_runtime_service_identity(output, &ignored_gid, ignored_uuid);
}

static bool nimi_acl_is_shared_directory(int policy) {
    return policy == NIMI_MACOS_ACL_SHARED_DIRECTORY ||
        policy == NIMI_MACOS_ACL_SHARED_EXECUTABLE_DIRECTORY;
}

static bool nimi_acl_is_shared_file(int policy) {
    return policy == NIMI_MACOS_ACL_SHARED_FILE ||
        policy == NIMI_MACOS_ACL_SHARED_EXECUTABLE_FILE;
}

static bool nimi_acl_is_shared(int policy) {
    return nimi_acl_is_shared_directory(policy) || nimi_acl_is_shared_file(policy);
}

static bool nimi_acl_is_data_path(int policy) {
    return policy == NIMI_MACOS_ACL_SELECTED_ROOT ||
        policy == NIMI_MACOS_ACL_DATA_DIRECTORY ||
        nimi_acl_is_shared(policy);
}

static int nimi_acl_shared_file_policy(int directory_policy) {
    if (directory_policy == NIMI_MACOS_ACL_SHARED_EXECUTABLE_DIRECTORY) {
        return NIMI_MACOS_ACL_SHARED_EXECUTABLE_FILE;
    }
    return NIMI_MACOS_ACL_SHARED_FILE;
}

static acl_permset_mask_t nimi_acl_shared_file_permissions(int policy) {
    if (policy == NIMI_MACOS_ACL_SHARED_EXECUTABLE_DIRECTORY ||
        policy == NIMI_MACOS_ACL_SHARED_EXECUTABLE_FILE) {
        return NIMI_MACOS_ACL_MODIFY_MASK;
    }
    return NIMI_MACOS_ACL_MODIFY_MASK & ~(acl_permset_mask_t)ACL_EXECUTE;
}

static int nimi_acl_policy(int policy, mode_t file_mode,
                           acl_permset_mask_t *expected_permissions,
                           uint32_t *expected_flags) {
    if (expected_permissions == NULL || expected_flags == NULL) return EINVAL;
    switch (policy) {
        case NIMI_MACOS_ACL_SEARCH_DIRECTORY:
            if (!S_ISDIR(file_mode)) return ENOTDIR;
            *expected_permissions = NIMI_MACOS_ACL_SEARCH_MASK;
            *expected_flags = 0;
            return 0;
        case NIMI_MACOS_ACL_PRODUCT_CONTROL_DIRECTORY:
            if (!S_ISDIR(file_mode)) return ENOTDIR;
            *expected_permissions = NIMI_MACOS_ACL_MODIFY_MASK;
            *expected_flags = ACL_ENTRY_FILE_INHERIT;
            return 0;
        case NIMI_MACOS_ACL_SELECTED_ROOT:
            if (!S_ISDIR(file_mode)) return ENOTDIR;
            *expected_permissions = NIMI_MACOS_ACL_MODIFY_MASK;
            *expected_flags = 0;
            return 0;
        case NIMI_MACOS_ACL_DATA_DIRECTORY:
            if (!S_ISDIR(file_mode)) return ENOTDIR;
            *expected_permissions = NIMI_MACOS_ACL_MODIFY_MASK;
            *expected_flags = ACL_ENTRY_FILE_INHERIT | ACL_ENTRY_DIRECTORY_INHERIT;
            return 0;
        case NIMI_MACOS_ACL_SHARED_DIRECTORY:
        case NIMI_MACOS_ACL_SHARED_EXECUTABLE_DIRECTORY:
            if (!S_ISDIR(file_mode)) return ENOTDIR;
            *expected_permissions = NIMI_MACOS_ACL_MODIFY_MASK | ACL_DELETE_CHILD;
            *expected_flags = ACL_ENTRY_DIRECTORY_INHERIT;
            return 0;
        case NIMI_MACOS_ACL_MODIFY_FILE:
            if (!S_ISREG(file_mode)) return EINVAL;
            *expected_permissions = NIMI_MACOS_ACL_MODIFY_MASK;
            *expected_flags = 0;
            return 0;
        case NIMI_MACOS_ACL_SHARED_FILE:
        case NIMI_MACOS_ACL_SHARED_EXECUTABLE_FILE:
            if (!S_ISREG(file_mode)) return EINVAL;
            *expected_permissions = nimi_acl_shared_file_permissions(policy);
            *expected_flags = 0;
            return 0;
        default:
            return EINVAL;
    }
}

static int nimi_open_pinned_path(const char *path, int policy, int *fd_out) {
    if (path == NULL || path[0] != '/' || fd_out == NULL) return EINVAL;
    *fd_out = -1;
    int flags = O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC;
    switch (policy) {
        case NIMI_MACOS_ACL_SEARCH_DIRECTORY:
        case NIMI_MACOS_ACL_PRODUCT_CONTROL_DIRECTORY:
        case NIMI_MACOS_ACL_DATA_DIRECTORY:
        case NIMI_MACOS_ACL_SHARED_DIRECTORY:
        case NIMI_MACOS_ACL_SHARED_EXECUTABLE_DIRECTORY:
        case NIMI_MACOS_ACL_SELECTED_ROOT:
            flags |= O_DIRECTORY;
            break;
        case NIMI_MACOS_ACL_MODIFY_FILE:
        case NIMI_MACOS_ACL_SHARED_FILE:
        case NIMI_MACOS_ACL_SHARED_EXECUTABLE_FILE:
            flags |= O_NONBLOCK;
            break;
        default:
            return EINVAL;
    }
    int fd = open(path, flags);
    if (fd < 0) {
        int open_error = errno == 0 ? EIO : errno;
        return open_error == ELOOP ? EACCES : open_error;
    }
    *fd_out = fd;
    return 0;
}

static int nimi_acl_entry_flags(acl_entry_t entry, uint32_t *output) {
    if (entry == NULL || output == NULL) return EINVAL;
    acl_flagset_t flagset = NULL;
    if (acl_get_flagset_np(entry, &flagset) != 0 || flagset == NULL) {
        return errno == 0 ? EIO : errno;
    }
    const acl_flag_t flags[] = {
        ACL_ENTRY_INHERITED,
        ACL_ENTRY_FILE_INHERIT,
        ACL_ENTRY_DIRECTORY_INHERIT,
        ACL_ENTRY_LIMIT_INHERIT,
        ACL_ENTRY_ONLY_INHERIT,
    };
    uint32_t value = 0;
    for (size_t index = 0; index < sizeof(flags) / sizeof(flags[0]); index++) {
        int present = acl_get_flag_np(flagset, flags[index]);
        if (present < 0) return errno == 0 ? EIO : errno;
        if (present != 0) value |= (uint32_t)flags[index];
    }
    *output = value;
    return 0;
}

static int nimi_acl_entry_matches_uuid(acl_entry_t entry, const uuid_t expected, int *matches) {
    if (entry == NULL || expected == NULL || matches == NULL) return EINVAL;
    *matches = 0;
    acl_tag_t tag = ACL_UNDEFINED_TAG;
    if (acl_get_tag_type(entry, &tag) != 0) return errno == 0 ? EIO : errno;
    if (tag != ACL_EXTENDED_ALLOW && tag != ACL_EXTENDED_DENY) return 0;
    void *qualifier = acl_get_qualifier(entry);
    if (qualifier == NULL) return errno == 0 ? EIO : errno;
    *matches = uuid_compare((const unsigned char *)qualifier, expected) == 0;
    acl_free(qualifier);
    return 0;
}

static int nimi_acl_entry_is_broad_group(acl_entry_t entry, int *broad) {
    if (entry == NULL || broad == NULL) return EINVAL;
    *broad = 0;
    acl_tag_t tag = ACL_UNDEFINED_TAG;
    if (acl_get_tag_type(entry, &tag) != 0) return errno == 0 ? EIO : errno;
    if (tag != ACL_EXTENDED_ALLOW) return 0;
    void *qualifier = acl_get_qualifier(entry);
    if (qualifier == NULL) return errno == 0 ? EIO : errno;
    id_t identifier = 0;
    int identifier_type = -1;
    int status = mbr_uuid_to_id(
        (const unsigned char *)qualifier, &identifier, &identifier_type);
    acl_free(qualifier);
    if (status == ENOENT || status == ESRCH) {
        return 0;
    }
    if (status != 0) return status;
    if (identifier_type != ID_TYPE_GID) return 0;
    switch (identifier) {
        case 12: // everyone
        case 20: // staff
        case 50: // authedusers
        case 51: // interactusers
        case 52: // netusers
        case 53: // consoleusers
        case 61: // localaccounts
        case 62: // netaccounts
            *broad = 1;
            break;
        default:
            break;
    }
    return 0;
}

static int nimi_inspect_fixed_runtime_acl(struct stat info, acl_t acl, uid_t expected_owner,
                                          uid_t runtime_owner, int policy,
                                          const uuid_t runtime_uuid, int *exact) {
    *exact = 0;
    bool is_data_path = nimi_acl_is_data_path(policy);
    bool is_shared = nimi_acl_is_shared(policy);
    bool is_shared_dir = nimi_acl_is_shared_directory(policy);
    int owner_is_admitted = is_data_path || info.st_uid == expected_owner ||
        (policy == NIMI_MACOS_ACL_MODIFY_FILE && info.st_uid == runtime_owner);
    if (S_ISLNK(info.st_mode) || !owner_is_admitted ||
        (!is_data_path && (info.st_mode & (S_IWGRP | S_IWOTH)) != 0)) {
        return EACCES;
    }
    acl_permset_mask_t expected_permissions = 0;
    uint32_t expected_flags = 0;
    int status = nimi_acl_policy(policy, info.st_mode, &expected_permissions, &expected_flags);
    if (status != 0) return status;
    if (acl == NULL) return 0;
    int exact_owner_files = 0, exact_runtime_files = 0;
    int exact_owner = 0;
    uuid_t owner_uuid;
    if (is_shared) {
        status = mbr_uid_to_uuid(expected_owner, owner_uuid);
        if (status != 0) return status;
    }
    int matching_entries = 0;
    int exact_entry = 0;
    acl_entry_t entry = NULL;
    int entry_status = acl_get_entry(acl, ACL_FIRST_ENTRY, &entry);
    while (entry_status == 0 && entry != NULL) {
        acl_tag_t tag = ACL_UNDEFINED_TAG;
        acl_permset_mask_t permissions = 0;
        uint32_t flags = 0;
        int matches_runtime = 0;
        int broad_group = 0;
        if (acl_get_tag_type(entry, &tag) != 0 ||
            acl_get_permset_mask_np(entry, &permissions) != 0) {
            status = errno == 0 ? EIO : errno;
            break;
        }
        status = nimi_acl_entry_flags(entry, &flags);
        if (status != 0) break;
        status = nimi_acl_entry_matches_uuid(entry, runtime_uuid, &matches_runtime);
        if (status != 0) break;
        if (!is_data_path) {
            status = nimi_acl_entry_is_broad_group(entry, &broad_group);
            if (status != 0) break;
            if (broad_group && (permissions & NIMI_MACOS_ACL_BROAD_MUTATION_MASK) != 0) {
                status = EACCES;
                break;
            }
        }
        uint32_t semantic_flags = flags & ~(uint32_t)ACL_ENTRY_INHERITED;
        int applies = (flags & ACL_ENTRY_ONLY_INHERIT) == 0;
        int sufficient = tag == ACL_EXTENDED_ALLOW && applies &&
            (permissions & expected_permissions) == expected_permissions &&
            (semantic_flags & expected_flags) == expected_flags;
        acl_permset_mask_t file_access = nimi_acl_shared_file_permissions(policy);
        int shared_files = is_shared_dir && tag == ACL_EXTENDED_ALLOW &&
            (permissions & file_access) == file_access &&
            (semantic_flags & NIMI_MACOS_ACL_SHARED_FILE_INHERITANCE) == NIMI_MACOS_ACL_SHARED_FILE_INHERITANCE;
        if (matches_runtime && shared_files) exact_runtime_files = 1;
        if (is_shared) {
            int matches_owner = 0;
            status = nimi_acl_entry_matches_uuid(entry, owner_uuid, &matches_owner);
            if (status != 0) break;
            if (matches_owner) {
                if (shared_files) exact_owner_files = 1;
                if (tag == ACL_EXTENDED_DENY && (permissions & expected_permissions)) {status = EACCES; break;}
                if (sufficient) exact_owner = 1;
            }
        }
        if (matches_runtime) {
            matching_entries++;
            if (is_data_path && tag == ACL_EXTENDED_DENY && (permissions & expected_permissions)) {status = EACCES; break;}
            if (is_data_path ? sufficient : (tag == ACL_EXTENDED_ALLOW && permissions == expected_permissions && semantic_flags == expected_flags)) {
                exact_entry = 1;
            }
        }
        entry = NULL;
        errno = 0;
        entry_status = acl_get_entry(acl, ACL_NEXT_ENTRY, &entry);
    }
    if (status == 0 && entry_status < 0 && errno != EINVAL) {
        status = errno == 0 ? EIO : errno;
    }
    if (status != 0) return status;
    *exact = (is_data_path || matching_entries == 1) && exact_entry &&
        (!is_shared || exact_owner) &&
        (!is_shared_dir || (exact_runtime_files && exact_owner_files));
    return 0;
}

static int nimi_inspect_fixed_runtime_acl_fd(int fd, uid_t owner, uid_t runtime_uid, int policy,
                                             const uuid_t runtime_uuid,
                                             struct stat *info_out, int *exact) {
    struct stat info;
    if (fstat(fd, &info) != 0) return errno == 0 ? EIO : errno;
    if (info_out != NULL) *info_out = info;
    errno = 0;
    acl_t acl = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (!acl && errno != ENOENT && errno != ENOATTR) return errno == 0 ? EIO : errno;
    int status = nimi_inspect_fixed_runtime_acl(info, acl, owner, runtime_uid, policy, runtime_uuid, exact);
    if (acl) acl_free(acl);
    return status;
}

// Runtime writes nimi.json as a private file. Inspect ownership, type, mode
// and ACL in one no-symlink lookup without requiring access to its contents.
// This path cannot grant permissions or modify the record.
static int nimi_validate_private_control_record(const char *path, uid_t owner,
                                                uid_t runtime_uid, const uuid_t runtime_uuid) {
    struct attrlist attrs = {
        .bitmapcount = ATTR_BIT_MAP_COUNT,
        .commonattr = ATTR_CMN_OBJTYPE | ATTR_CMN_OWNERID | ATTR_CMN_ACCESSMASK | ATTR_CMN_EXTENDED_SECURITY,
    };
    struct control_record_attributes {
        uint32_t size, type, uid, mode;
        attrreference_t security;
        unsigned char data[KAUTH_FILESEC_SIZE(ACL_MAX_ENTRIES)];
    } record = {0};
    if (getattrlist(path, &attrs, &record, sizeof(record), FSOPT_NOFOLLOW_ANY) != 0) {
        return errno == 0 ? EIO : errno;
    }
    if (record.type != VREG || record.size > sizeof(record) ||
        record.security.attr_dataoffset != sizeof(attrreference_t) ||
        record.security.attr_length < KAUTH_FILESEC_SIZE(0) ||
        record.security.attr_length > sizeof(record.data) ||
        record.size != offsetof(struct control_record_attributes, data) + record.security.attr_length) return EACCES;

    acl_t acl = acl_copy_int_native(record.data);
    if (!acl) return EACCES;
    struct stat info = { .st_uid = record.uid, .st_mode = S_IFREG | (record.mode & ALLPERMS) };
    int exact = 0;
    int status = nimi_inspect_fixed_runtime_acl(info, acl, owner, runtime_uid,
                                               NIMI_MACOS_ACL_MODIFY_FILE, runtime_uuid, &exact);
    acl_free(acl);
    if (status != 0) return status;
    return exact ? 0 : EACCES;
}

static int nimi_acl_entry_is_stale_runtime(acl_entry_t entry,
                                           acl_permset_mask_t expected_permissions,
                                           uint32_t expected_flags,
                                           int *stale) {
    if (entry == NULL || stale == NULL) return EINVAL;
    *stale = 0;
    acl_tag_t tag = ACL_UNDEFINED_TAG;
    if (acl_get_tag_type(entry, &tag) != 0) return errno == 0 ? EIO : errno;
    if (tag != ACL_EXTENDED_ALLOW) return 0;
    void *qualifier = acl_get_qualifier(entry);
    if (qualifier == NULL) return errno == 0 ? EIO : errno;
    id_t identifier = 0;
    int identifier_type = -1;
    int status = mbr_uuid_to_id(
        (const unsigned char *)qualifier, &identifier, &identifier_type);
    acl_free(qualifier);
    if (status == 0) return 0;
    if (status != ENOENT && status != ESRCH) return status;

    acl_permset_mask_t permissions = 0;
    uint32_t flags = 0;
    if (acl_get_permset_mask_np(entry, &permissions) != 0) {
        return errno == 0 ? EIO : errno;
    }
    status = nimi_acl_entry_flags(entry, &flags);
    if (status != 0) return status;
    uint32_t semantic_flags = flags & ~(uint32_t)ACL_ENTRY_INHERITED;
    *stale = permissions == expected_permissions && semantic_flags == expected_flags;
    return 0;
}

static int nimi_copy_acl_without_runtime(acl_t source, const uuid_t runtime_uuid,
                                         acl_permset_mask_t expected_permissions,
                                         uint32_t expected_flags, int remove_stale, acl_t *output) {
    if (source == NULL || runtime_uuid == NULL || output == NULL) return EINVAL;
    acl_t next = acl_init(0);
    if (next == NULL) return errno == 0 ? ENOMEM : errno;
    int status = 0;
    acl_entry_t entry = NULL;
    int entry_status = acl_get_entry(source, ACL_FIRST_ENTRY, &entry);
    while (entry_status == 0 && entry != NULL) {
        int matches_runtime = 0;
        int stale_runtime = 0;
        status = nimi_acl_entry_matches_uuid(entry, runtime_uuid, &matches_runtime);
        if (status != 0) break;
        if (remove_stale) {
            status = nimi_acl_entry_is_stale_runtime(
                entry, expected_permissions, expected_flags, &stale_runtime);
            if (status != 0) break;
        }
        if (!matches_runtime && !stale_runtime) {
            acl_entry_t copied = NULL;
            if (acl_create_entry(&next, &copied) != 0 || copied == NULL ||
                acl_copy_entry(copied, entry) != 0) {
                status = errno == 0 ? EIO : errno;
                break;
            }
        }
        entry = NULL;
        errno = 0;
        entry_status = acl_get_entry(source, ACL_NEXT_ENTRY, &entry);
    }
    if (status == 0 && entry_status < 0 && errno != EINVAL) {
        status = errno == 0 ? EIO : errno;
    }
    if (status != 0) {
        acl_free(next);
        return status;
    }
    *output = next;
    return 0;
}

static int nimi_append_fixed_runtime_acl_entry(acl_t *acl, const uuid_t runtime_uuid,
                                                acl_permset_mask_t permissions,
                                                uint32_t flags) {
    if (acl == NULL || *acl == NULL || runtime_uuid == NULL) return EINVAL;
    acl_entry_t entry = NULL;
    if (acl_create_entry(acl, &entry) != 0 || entry == NULL) {
        return errno == 0 ? EIO : errno;
    }
    if (acl_set_tag_type(entry, ACL_EXTENDED_ALLOW) != 0 ||
        acl_set_qualifier(entry, runtime_uuid) != 0 ||
        acl_set_permset_mask_np(entry, permissions) != 0) {
        return errno == 0 ? EIO : errno;
    }
    acl_flagset_t flagset = NULL;
    if (acl_get_flagset_np(entry, &flagset) != 0 || flagset == NULL ||
        acl_clear_flags_np(flagset) != 0) {
        return errno == 0 ? EIO : errno;
    }
    const acl_flag_t supported_flags[] = {
        ACL_ENTRY_FILE_INHERIT,
        ACL_ENTRY_DIRECTORY_INHERIT,
        ACL_ENTRY_LIMIT_INHERIT,
        ACL_ENTRY_ONLY_INHERIT,
    };
    for (size_t index = 0; index < sizeof(supported_flags) / sizeof(supported_flags[0]); index++) {
        if ((flags & (uint32_t)supported_flags[index]) != 0 &&
            acl_add_flag_np(flagset, supported_flags[index]) != 0) {
            return errno == 0 ? EIO : errno;
        }
    }
    if (acl_set_flagset_np(entry, flagset) != 0) return errno == 0 ? EIO : errno;
    return 0;
}

static int nimi_prepare_acl_fd(int fd, int policy, uid_t owner,
                               uid_t runtime_uid, const uuid_t runtime_uuid) {
    struct stat info;
    int exact = 0;
    int status = nimi_inspect_fixed_runtime_acl_fd(
        fd, owner, runtime_uid, policy, runtime_uuid, &info, &exact);
    if (status != 0) return status;
    if (exact) return 0;

    bool is_data_path = nimi_acl_is_data_path(policy);
    bool is_shared = nimi_acl_is_shared(policy);
    bool is_shared_dir = nimi_acl_is_shared_directory(policy);
    if (!is_data_path && info.st_uid == runtime_uid) return EACCES;
    acl_permset_mask_t expected_permissions = 0;
    uint32_t expected_flags = 0;
    status = nimi_acl_policy(policy, info.st_mode, &expected_permissions, &expected_flags);
    if (status != 0) return status;
    errno = 0;
    acl_t current = acl_get_fd_np(fd, ACL_TYPE_EXTENDED);
    if (current == NULL && (errno == ENOENT || errno == ENOATTR)) current = acl_init(0);
    if (current == NULL) return errno == 0 ? EIO : errno;
    acl_t next = NULL;
    if (is_data_path) {
        next = acl_dup(current);
        status = next == NULL ? (errno ? errno : ENOMEM) : 0;
    } else {
        status = nimi_copy_acl_without_runtime(current, runtime_uuid, expected_permissions, expected_flags, 1, &next);
    }
    acl_free(current);
    if (status != 0) return status;
    if (is_shared) {
        uuid_t owner_uuid;
        status = mbr_uid_to_uuid(owner, owner_uuid);
        if (status == 0) {
            status = nimi_append_fixed_runtime_acl_entry(&next, owner_uuid, expected_permissions, expected_flags);
        }
        if (status == 0 && is_shared_dir) {
            acl_permset_mask_t file_permissions = nimi_acl_shared_file_permissions(policy);
            status = nimi_append_fixed_runtime_acl_entry(&next, owner_uuid, file_permissions, NIMI_MACOS_ACL_SHARED_FILE_INHERITANCE);
            if (status == 0) {
                status = nimi_append_fixed_runtime_acl_entry(&next, runtime_uuid, file_permissions, NIMI_MACOS_ACL_SHARED_FILE_INHERITANCE);
            }
        }
        if (status != 0) { acl_free(next); return status; }
    }
    status = nimi_append_fixed_runtime_acl_entry(
        &next, runtime_uuid, expected_permissions, expected_flags);
    if (status == 0 && acl_valid(next) != 0) status = errno == 0 ? EIO : errno;
    if (status == 0 && acl_set_fd_np(fd, next, ACL_TYPE_EXTENDED) != 0) {
        status = errno == 0 ? EIO : errno;
    }
    acl_free(next);
    if (status != 0) return status;
    exact = 0;
    status = nimi_inspect_fixed_runtime_acl_fd(
        fd, owner, runtime_uid, policy, runtime_uuid, NULL, &exact);
    return status ? status : (exact ? 0 : EACCES);
}

static int nimi_fixed_runtime_path_acl(const char *path, int policy, bool prepare) {
    uid_t runtime_uid = 0;
    gid_t runtime_gid = 0;
    uuid_t runtime_uuid;
    int status = nimi_fixed_runtime_service_identity(&runtime_uid, &runtime_gid, runtime_uuid);
    if (status != 0) return status;
    (void)runtime_gid;
    uid_t owner = geteuid();
    if (owner == 0 || getuid() != owner) return EACCES;
    int fd = -1;
    status = nimi_open_pinned_path(path, policy, &fd);
    if (status == EACCES && policy == NIMI_MACOS_ACL_MODIFY_FILE) {
        return nimi_validate_private_control_record(path, owner, runtime_uid, runtime_uuid);
    }
    if (status != 0) return status;
    if (prepare) {
        status = nimi_prepare_acl_fd(fd, policy, owner, runtime_uid, runtime_uuid);
    } else {
        int exact = 0;
        status = nimi_inspect_fixed_runtime_acl_fd(fd, owner, runtime_uid, policy, runtime_uuid, NULL, &exact);
        if (status == 0 && !exact) status = EACCES;
    }
    close(fd);
    return status;
}

int nimi_macos_validate_fixed_runtime_path_acl(const char *path, int policy) {
    return nimi_fixed_runtime_path_acl(path, policy, false);
}

int nimi_macos_prepare_fixed_runtime_path_acl(const char *path, int policy) {
    return nimi_fixed_runtime_path_acl(path, policy, true);
}

static int nimi_prepare_acl_subtree_fd(int dir_fd, const struct stat *dir_info, int policy,
                                       uid_t owner, uid_t runtime_uid, const uuid_t runtime_uuid,
                                       int depth) {
    if (dir_fd < 0 || dir_info == NULL || !nimi_acl_is_shared_directory(policy)) {
        return EINVAL;
    }
    if (depth > 128) return ELOOP;
    if (dir_info->st_uid == owner) {
        int status = nimi_prepare_acl_fd(dir_fd, policy, owner, runtime_uid, runtime_uuid);
        if (status != 0) return status;
    }

    int list_fd = fcntl(dir_fd, F_DUPFD_CLOEXEC, 0);
    if (list_fd < 0) return errno == 0 ? EIO : errno;
    errno = 0;
    DIR *dir = fdopendir(list_fd);
    if (dir == NULL) {
        int open_error = errno == 0 ? EIO : errno;
        close(list_fd);
        if (dir_info->st_uid != owner && (open_error == EACCES || open_error == EPERM)) return 0;
        return open_error;
    }

    // Collect entry names and release DIR*/list_fd BEFORE descending so open
    // directory streams never accumulate across recursive levels (avoiding EMFILE).
    char **names = NULL;
    size_t count = 0;
    size_t capacity = 0;
    int status = 0;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(dir);
        if (entry == NULL) {
            if (errno != 0) status = errno;
            break;
        }
        if (entry->d_name[0] == '\0' ||
            strcmp(entry->d_name, ".") == 0 ||
            strcmp(entry->d_name, "..") == 0) {
            continue;
        }
        if (entry->d_type != DT_DIR &&
            entry->d_type != DT_REG &&
            entry->d_type != DT_UNKNOWN) {
            continue;
        }
        if (count == capacity) {
            size_t next_capacity = capacity == 0 ? 16 : capacity * 2;
            if (next_capacity < capacity || next_capacity > SIZE_MAX / sizeof(char *)) {
                status = ENOMEM;
                break;
            }
            char **grown = realloc(names, next_capacity * sizeof(char *));
            if (grown == NULL) {
                status = ENOMEM;
                break;
            }
            names = grown;
            capacity = next_capacity;
        }
        char *copy = strdup(entry->d_name);
        if (copy == NULL) {
            status = ENOMEM;
            break;
        }
        names[count++] = copy;
    }
    closedir(dir);

    int file_policy = nimi_acl_shared_file_policy(policy);
    for (size_t index = 0; status == 0 && index < count; index++) {
        const char *name = names[index];
        int child_fd = openat(dir_fd, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
        if (child_fd < 0) {
            int open_error = errno == 0 ? EIO : errno;
            if (open_error == ENOENT || open_error == ELOOP ||
                open_error == ENXIO || open_error == EOPNOTSUPP) {
                continue;
            }
            if (open_error == EACCES || open_error == EPERM) {
                struct stat child_stat;
                if (fstatat(dir_fd, name, &child_stat, AT_SYMLINK_NOFOLLOW) != 0) {
                    int stat_error = errno == 0 ? EIO : errno;
                    if (stat_error == ENOENT) continue;
                    status = stat_error;
                    break;
                }
                if (S_ISLNK(child_stat.st_mode) ||
                    (!S_ISDIR(child_stat.st_mode) && !S_ISREG(child_stat.st_mode)) ||
                    child_stat.st_uid != owner) {
                    continue;
                }
            }
            status = open_error;
            break;
        }
        struct stat child_info;
        if (fstat(child_fd, &child_info) != 0) {
            status = errno == 0 ? EIO : errno;
            close(child_fd);
            break;
        }
        if (S_ISDIR(child_info.st_mode)) {
            status = nimi_prepare_acl_subtree_fd(
                child_fd, &child_info, policy, owner, runtime_uid, runtime_uuid, depth + 1);
        } else if (S_ISREG(child_info.st_mode)) {
            if (child_info.st_uid == owner) {
                status = nimi_prepare_acl_fd(
                    child_fd, file_policy, owner, runtime_uid, runtime_uuid);
            }
        }
        close(child_fd);
    }

    for (size_t index = 0; index < count; index++) {
        free(names[index]);
    }
    free(names);
    return status;
}

static int nimi_prepare_acl_subtree_for_principals(const char *dir_path, int policy, uid_t owner,
                                                   uid_t runtime_uid, const uuid_t runtime_uuid) {
    if (dir_path == NULL || dir_path[0] != '/' || !nimi_acl_is_shared_directory(policy)) {
        return EINVAL;
    }
    int root_fd = open(dir_path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
    if (root_fd < 0) {
        int open_error = errno == 0 ? EIO : errno;
        if (open_error == ELOOP) return EACCES;
        if (open_error == EACCES || open_error == EPERM) {
            struct stat root_stat;
            if (lstat(dir_path, &root_stat) == 0 &&
                !S_ISLNK(root_stat.st_mode) &&
                S_ISDIR(root_stat.st_mode) &&
                root_stat.st_uid != owner) {
                return 0;
            }
        }
        return open_error;
    }
    struct stat root_info;
    if (fstat(root_fd, &root_info) != 0) {
        int stat_error = errno == 0 ? EIO : errno;
        close(root_fd);
        return stat_error;
    }
    if (!S_ISDIR(root_info.st_mode)) {
        close(root_fd);
        return EACCES;
    }
    int status = nimi_prepare_acl_subtree_fd(
        root_fd, &root_info, policy, owner, runtime_uid, runtime_uuid, 0);
    close(root_fd);
    return status;
}

int nimi_macos_prepare_fixed_runtime_subtree_acl(const char *path, int policy) {
    if (path == NULL || path[0] != '/' || !nimi_acl_is_shared_directory(policy)) {
        return EINVAL;
    }
    uid_t runtime_uid = 0;
    gid_t runtime_gid = 0;
    uuid_t runtime_uuid;
    int status = nimi_fixed_runtime_service_identity(&runtime_uid, &runtime_gid, runtime_uuid);
    if (status != 0) return status;
    (void)runtime_gid;
    uid_t owner = geteuid();
    if (owner == 0 || getuid() != owner) return EACCES;
    return nimi_prepare_acl_subtree_for_principals(
        path, policy, owner, runtime_uid, runtime_uuid);
}

int nimi_macos_copy_current_user_profile(char *output, size_t output_size) {
    if (output == NULL || output_size < 2) return EINVAL;
    uid_t owner = geteuid();
    if (owner == 0 || getuid() != owner) return EACCES;
    errno = 0;
    struct passwd *account = getpwuid(owner);
    if (account == NULL || account->pw_uid != owner || account->pw_dir == NULL) {
        return errno == 0 ? ENOENT : errno;
    }
    size_t length = strlen(account->pw_dir);
    if (length < 2 || account->pw_dir[0] != '/' || length >= output_size) return EINVAL;
    memcpy(output, account->pw_dir, length + 1);
    return 0;
}

static int nimi_process_snapshot(pid_t pid, struct proc_bsdinfo *output, char *path, size_t path_size) {
    if (pid <= 0 || output == NULL || path == NULL || path_size < 2) return EINVAL;
    memset(output, 0, sizeof(*output));
    memset(path, 0, path_size);
    struct kinfo_proc info;
    memset(&info, 0, sizeof(info));
    int selectors[4] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, (int)pid };
    size_t info_length = sizeof(info);
    if (sysctl(selectors, 4, &info, &info_length, NULL, 0) != 0) {
        return errno == 0 ? EIO : errno;
    }
    if (info_length != sizeof(info) || info.kp_proc.p_pid != pid ||
        info.kp_proc.p_starttime.tv_sec <= 0 ||
        info.kp_proc.p_starttime.tv_usec < 0 ||
        info.kp_proc.p_starttime.tv_usec >= 1000000) {
        return ESRCH;
    }
    output->pbi_pid = (uint32_t)info.kp_proc.p_pid;
    output->pbi_ppid = (uint32_t)info.kp_eproc.e_ppid;
    output->pbi_uid = (uint32_t)info.kp_eproc.e_ucred.cr_uid;
    output->pbi_ruid = (uint32_t)info.kp_eproc.e_pcred.p_ruid;
    output->pbi_start_tvsec = (uint64_t)info.kp_proc.p_starttime.tv_sec;
    output->pbi_start_tvusec = (uint64_t)info.kp_proc.p_starttime.tv_usec;
    if (output->pbi_pid != (uint32_t)pid) {
        return errno == 0 ? ESRCH : errno;
    }
    int path_length = proc_pidpath(pid, path, (uint32_t)path_size);
    if (path_length <= 0 || path[0] != '/') return errno == 0 ? ESRCH : errno;
    return 0;
}

static int nimi_same_process(const struct proc_bsdinfo *left, const struct proc_bsdinfo *right) {
    return left->pbi_pid == right->pbi_pid && left->pbi_ppid == right->pbi_ppid &&
        left->pbi_uid == right->pbi_uid && left->pbi_ruid == right->pbi_ruid &&
        left->pbi_start_tvsec == right->pbi_start_tvsec &&
        left->pbi_start_tvusec == right->pbi_start_tvusec;
}

static int nimi_verify_runtime_code(pid_t pid, const audit_token_t *token,
                                    const char *expected_requirement,
                                    const char *expected_team,
                                    const char *expected_identifier,
                                    int require_trusted_anchor,
                                    int require_ad_hoc) {
    if (pid <= 0 || token == NULL || expected_requirement == NULL || expected_team == NULL ||
        expected_identifier == NULL || expected_requirement[0] == '\0' ||
        expected_identifier[0] == '\0' ||
        (require_trusted_anchor != 0 && require_trusted_anchor != 1) ||
        (require_ad_hoc != 0 && require_ad_hoc != 1) ||
        (require_ad_hoc && (expected_team[0] != '\0' || require_trusted_anchor)) ||
        (!require_ad_hoc && (expected_team[0] == '\0' || !require_trusted_anchor))) return EINVAL;

    CFDataRef audit_data = CFDataCreate(kCFAllocatorDefault, (const UInt8 *)token, sizeof(*token));
    if (audit_data == NULL) return ENOMEM;
    const void *keys[] = { kSecGuestAttributeAudit };
    const void *values[] = { audit_data };
    CFDictionaryRef attributes = CFDictionaryCreate(kCFAllocatorDefault, keys, values, 1,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFRelease(audit_data);
    if (attributes == NULL) return ENOMEM;
    SecCodeRef code = NULL;
    OSStatus status = SecCodeCopyGuestWithAttributes(NULL, attributes, kSecCSDefaultFlags, &code);
    CFRelease(attributes);
    if (status != errSecSuccess || code == NULL) return status == errSecSuccess ? EACCES : (int)status;

    int result = 0;
    CFStringRef requirement_string = CFStringCreateWithCString(kCFAllocatorDefault,
        expected_requirement, kCFStringEncodingUTF8);
    CFStringRef team_string = expected_team[0] == '\0' ? NULL :
        CFStringCreateWithCString(kCFAllocatorDefault, expected_team, kCFStringEncodingUTF8);
    CFStringRef identifier_string = CFStringCreateWithCString(kCFAllocatorDefault,
        expected_identifier, kCFStringEncodingUTF8);
    if (requirement_string == NULL ||
        (expected_team[0] != '\0' && team_string == NULL) ||
        identifier_string == NULL) {
        result = ENOMEM;
        goto cleanup_strings;
    }
    SecRequirementRef requirement = NULL;
    status = SecRequirementCreateWithString(requirement_string, kSecCSDefaultFlags, &requirement);
    if (status != errSecSuccess || requirement == NULL) {
        result = status == errSecSuccess ? EACCES : (int)status;
        goto cleanup_strings;
    }
    // Static validation owns architecture, trust-anchor, and notarization checks.
    status = SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement);
    if (status != errSecSuccess) {
        result = (int)status;
        CFRelease(requirement);
        goto cleanup_strings;
    }
    CFDictionaryRef signing = NULL;
    status = SecCodeCopySigningInformation(code, kSecCSSigningInformation, &signing);
    if (status != errSecSuccess || signing == NULL) {
        result = status == errSecSuccess ? EACCES : (int)status;
        CFRelease(requirement);
        goto cleanup_strings;
    }
    CFStringRef team = (CFStringRef)CFDictionaryGetValue(signing, kSecCodeInfoTeamIdentifier);
    CFStringRef identifier = (CFStringRef)CFDictionaryGetValue(signing, kSecCodeInfoIdentifier);
    CFNumberRef flags = (CFNumberRef)CFDictionaryGetValue(signing, kSecCodeInfoFlags);
    int32_t code_flags = 0;
    if (identifier == NULL || flags == NULL ||
        CFGetTypeID(identifier) != CFStringGetTypeID() ||
        CFGetTypeID(flags) != CFNumberGetTypeID() ||
        !CFEqual(identifier, identifier_string) ||
        !CFNumberGetValue(flags, kCFNumberSInt32Type, &code_flags) ||
        (((uint32_t)code_flags) & kSecCodeSignatureRuntime) == 0 ||
        (require_ad_hoc && ((((uint32_t)code_flags) & kSecCodeSignatureAdhoc) == 0 ||
            team != NULL)) ||
        (!require_ad_hoc && ((((uint32_t)code_flags) & kSecCodeSignatureAdhoc) != 0 ||
            team == NULL || CFGetTypeID(team) != CFStringGetTypeID() ||
            !CFEqual(team, team_string)))) {
        result = EACCES;
        CFRelease(signing);
        CFRelease(requirement);
        goto cleanup_strings;
    }
    CFRelease(signing);
    CFRelease(requirement);

cleanup_strings:
    if (identifier_string != NULL) CFRelease(identifier_string);
    if (team_string != NULL) CFRelease(team_string);
    if (requirement_string != NULL) CFRelease(requirement_string);
    CFRelease(code);
    return result;
}

static int nimi_validate_runtime_socket_path(const char *expected_path) {
    if (expected_path == NULL ||
        (strcmp(expected_path, NIMI_MACOS_RUNTIME_SOCKET) != 0 &&
         strcmp(expected_path, NIMI_MACOS_LOCAL_APP_SOCKET) != 0)) return EINVAL;
    const char *ancestors[] = { "/private", "/private/var", "/private/var/run",
        NIMI_MACOS_RUNTIME_SOCKET_DIRECTORY };
    for (size_t index = 0; index < sizeof(ancestors) / sizeof(ancestors[0]); index++) {
        struct stat info;
        if (lstat(ancestors[index], &info) != 0 || !S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode)) {
            return EACCES;
        }
        if (index == 3 && (info.st_uid != 0 || (info.st_mode & 0022) != 0)) return EACCES;
    }
    struct group *staff = getgrnam("staff");
    struct stat endpoint;
    if (staff == NULL || lstat(expected_path, &endpoint) != 0 || !S_ISSOCK(endpoint.st_mode) ||
        endpoint.st_uid != 0 || endpoint.st_gid != staff->gr_gid ||
        (endpoint.st_mode & 0777) != 0660) return EACCES;
    return 0;
}

static bool nimi_matches_runtime_socket_address(const struct sockaddr_un *address, const char *expected_path) {
    if (address->sun_family != AF_UNIX) return false;
    const char *path = address->sun_path;
    size_t length = strnlen(path, sizeof(address->sun_path));
    if (length == sizeof(address->sun_path)) return false;
    if (strcmp(path, expected_path) == 0) return true;

    // Launchd can rename its socket vnode to the fixed path during activation.
    // The kernel still reports the original address for a connected peer.
    const char prefix[] = "/var/run/com.apple.launchd.";
    size_t prefix_length = sizeof(prefix) - 1;
    if (length <= prefix_length + 11 || memcmp(path, prefix, prefix_length) != 0) return false;
    const char *directory_id = path + prefix_length;
    for (size_t i = 0; i < 10; i++) {
        char c = directory_id[i];
        if (!((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'))) return false;
    }
    if (directory_id[10] != '/') return false;
    const char *name = strcmp(expected_path, NIMI_MACOS_RUNTIME_SOCKET) == 0 ? "DesktopControl" : "LocalAppHost";
    return strcmp(directory_id + 11, name) == 0;
}

// Darwin initially reports the publisher of a launchd socket as the peer.
// Home must wait on this same descriptor for accept(), never trust launchd
// as Runtime. Classify the audit token before the second socket query since
// the peer can change from launchd to Runtime between those two observations.
__attribute__((visibility("hidden")))
int nimi_macos_runtime_token_status(const char *expected_path, pid_t pid, uint32_t pid_version,
                                    uid_t euid, uid_t ruid, uid_t service_uid) {
    if (pid <= 0 || pid_version == 0) return EACCES;
    if (pid == 1) {
        return euid == 0 && ruid == 0 && strcmp(expected_path, NIMI_MACOS_RUNTIME_SOCKET) == 0
            ? ENOTCONN : EACCES;
    }
    return euid == service_uid && ruid == service_uid ? 0 : EACCES;
}

int nimi_macos_verify_runtime_peer(int socket_fd, const char *expected_path,
                                   const char *expected_executable,
                                   const char *expected_requirement,
                                   const char *expected_team,
                                   const char *expected_identifier,
                                   int require_trusted_anchor,
                                   int require_ad_hoc) {
    if (socket_fd < 0 || expected_executable == NULL ||
        strcmp(expected_executable, NIMI_MACOS_RUNTIME_EXECUTABLE) != 0) return EINVAL;
    uid_t service_uid = 0;
    int result = nimi_fixed_runtime_service_uid(&service_uid);
    if (result != 0) return result;
    result = nimi_validate_runtime_socket_path(expected_path);
    if (result != 0) return result;

    struct sockaddr_un peer_address;
    memset(&peer_address, 0, sizeof(peer_address));
    socklen_t peer_address_length = sizeof(peer_address);
    if (getpeername(socket_fd, (struct sockaddr *)&peer_address, &peer_address_length) != 0) return errno;
    if (!nimi_matches_runtime_socket_address(&peer_address, expected_path)) {
        return EACCES;
    }
    audit_token_t token;
    memset(&token, 0, sizeof(token));
    socklen_t token_length = sizeof(token);
    pid_t peer_pid = 0;
    socklen_t pid_length = sizeof(peer_pid);
    // A peer that has not reached accept(), or has disconnected, may have no
    // audit token yet. Preserve the socket error separately from a verified
    // identity mismatch so the caller can retry only unavailable transport.
    if (getsockopt(socket_fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &token_length) != 0) return errno;
    if (token_length != sizeof(token)) return EACCES;
    result = nimi_macos_runtime_token_status(expected_path, audit_token_to_pid(token),
        audit_token_to_pidversion(token), audit_token_to_euid(token), audit_token_to_ruid(token), service_uid);
    if (result != 0) return result;
    if (getsockopt(socket_fd, SOL_LOCAL, LOCAL_PEERPID, &peer_pid, &pid_length) != 0) return errno;
    if (pid_length != sizeof(peer_pid) || audit_token_to_pid(token) != peer_pid) {
        return EACCES;
    }
    struct proc_bsdinfo before;
    char process_path[PROC_PIDPATHINFO_MAXSIZE];
    result = nimi_process_snapshot(peer_pid, &before, process_path, sizeof(process_path));
    if (result != 0 || before.pbi_ppid != 1 || before.pbi_uid != service_uid ||
        before.pbi_ruid != service_uid || strcmp(process_path, expected_executable) != 0) return EACCES;

    char canonical[PATH_MAX];
    if (realpath(expected_executable, canonical) == NULL || strcmp(canonical, expected_executable) != 0) {
        return EACCES;
    }
    struct stat executable_info;
    if (lstat(expected_executable, &executable_info) != 0 ||
        !S_ISREG(executable_info.st_mode) || S_ISLNK(executable_info.st_mode) ||
        executable_info.st_uid != 0 || (executable_info.st_mode & 0022) != 0) return EACCES;
    result = nimi_verify_runtime_code(peer_pid, &token, expected_requirement, expected_team,
        expected_identifier, require_trusted_anchor, require_ad_hoc);
    if (result != 0) return result;
    struct proc_bsdinfo after;
    char after_path[PROC_PIDPATHINFO_MAXSIZE];
    result = nimi_process_snapshot(peer_pid, &after, after_path, sizeof(after_path));
    if (result != 0 || !nimi_same_process(&before, &after) || strcmp(process_path, after_path) != 0) {
        return EACCES;
    }
    return 0;
}

int nimi_macos_verify_per_user_runtime_peer(int socket_fd, const char *expected_path,
                                            const char *expected_executable) {
    if (socket_fd < 0 || expected_path == NULL || expected_executable == NULL ||
        expected_executable[0] != '/') return EINVAL;
    uid_t uid = geteuid();
    gid_t gid = getegid();
    if (uid == 0 || gid == 0 || getuid() != uid || getgid() != gid) return EACCES;
    errno = 0;
    struct passwd *account = getpwuid(uid);
    if (account == NULL || account->pw_dir == NULL || account->pw_dir[0] != '/') {
        return errno != 0 ? errno : EACCES;
    }
    char run_root[PATH_MAX];
    char desktop_socket[PATH_MAX];
    char local_app_socket[PATH_MAX];
    if (snprintf(run_root, sizeof(run_root), "%s/Library/Application Support/Nimi/RuntimeLocalDevelopment/run", account->pw_dir) <= 0 ||
        snprintf(desktop_socket, sizeof(desktop_socket), "%s/runtime-desktop.sock", run_root) <= 0 ||
        snprintf(local_app_socket, sizeof(local_app_socket), "%s/runtime-local-app.sock", run_root) <= 0 ||
        (strcmp(expected_path, desktop_socket) != 0 && strcmp(expected_path, local_app_socket) != 0)) {
        return EACCES;
    }
    struct stat directory;
    struct stat endpoint;
    if (lstat(run_root, &directory) != 0 || !S_ISDIR(directory.st_mode) || S_ISLNK(directory.st_mode) ||
        directory.st_uid != uid || (directory.st_mode & 0777) != 0700 ||
        lstat(expected_path, &endpoint) != 0 || !S_ISSOCK(endpoint.st_mode) || S_ISLNK(endpoint.st_mode) ||
        endpoint.st_uid != uid || (endpoint.st_mode & 0777) != 0600) {
        return EACCES;
    }
    struct sockaddr_un peer_address;
    memset(&peer_address, 0, sizeof(peer_address));
    socklen_t peer_address_length = sizeof(peer_address);
    if (getpeername(socket_fd, (struct sockaddr *)&peer_address, &peer_address_length) != 0 ||
        peer_address.sun_family != AF_UNIX || strcmp(peer_address.sun_path, expected_path) != 0) {
        return EACCES;
    }
    audit_token_t token;
    memset(&token, 0, sizeof(token));
    socklen_t token_length = sizeof(token);
    pid_t peer_pid = 0;
    socklen_t pid_length = sizeof(peer_pid);
    if (getsockopt(socket_fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &token_length) != 0 ||
        token_length != sizeof(token) ||
        getsockopt(socket_fd, SOL_LOCAL, LOCAL_PEERPID, &peer_pid, &pid_length) != 0 ||
        pid_length != sizeof(peer_pid) || peer_pid <= 1 ||
        audit_token_to_pid(token) != peer_pid || audit_token_to_pidversion(token) == 0 ||
        audit_token_to_euid(token) != uid || audit_token_to_ruid(token) != uid) {
        return EACCES;
    }
    struct proc_bsdinfo before;
    char process_path[PROC_PIDPATHINFO_MAXSIZE];
    int result = nimi_process_snapshot(peer_pid, &before, process_path, sizeof(process_path));
    if (result != 0 || before.pbi_ppid <= 1 || before.pbi_uid != uid || before.pbi_ruid != uid ||
        strcmp(process_path, expected_executable) != 0) {
        return EACCES;
    }
    char canonical[PATH_MAX];
    struct stat executable;
    if (realpath(expected_executable, canonical) == NULL || strcmp(canonical, expected_executable) != 0 ||
        lstat(expected_executable, &executable) != 0 || !S_ISREG(executable.st_mode) || S_ISLNK(executable.st_mode) ||
        executable.st_uid != uid || (executable.st_mode & 0022) != 0) {
        return EACCES;
    }
    struct proc_bsdinfo after;
    char after_path[PROC_PIDPATHINFO_MAXSIZE];
    result = nimi_process_snapshot(peer_pid, &after, after_path, sizeof(after_path));
    if (result != 0 || !nimi_same_process(&before, &after) ||
        strcmp(process_path, after_path) != 0 || strcmp(after_path, expected_executable) != 0) {
        return EACCES;
    }
    return 0;
}

static SMAppService *nimi_macos_embedded_service(bool directory) {
    return [SMAppService daemonServiceWithPlistName:directory
        ? @"ai.nimi.runtime-directory.plist" : @"ai.nimi.runtime.plist"];
}

int nimi_macos_runtime_service_status(bool directory) {
    @autoreleasepool {
        if (![NSBundle.mainBundle.bundlePath isEqualToString:@NIMI_MACOS_DESKTOP_APPLICATION]) {
            return -2;
        }
        SMAppService *service = nimi_macos_embedded_service(directory);
        return (int)service.status;
    }
}

static int nimi_macos_register_service(SMAppService *service) {
    NSError *error = nil;
    if ([service registerAndReturnError:&error]) return (int)service.status;
    if (service.status == SMAppServiceStatusRequiresApproval) {
        return (int)SMAppServiceStatusRequiresApproval;
    }
    return -3;
}

int nimi_macos_verify_outer_bundle(const char *expected_path,
                                   const char *expected_requirement,
                                   const char *expected_team,
                                   const char *expected_identifier,
                                   int require_trusted_anchor,
                                   int require_notarization,
                                   int require_ad_hoc) {
    if (expected_path == NULL || expected_requirement == NULL || expected_team == NULL ||
        expected_identifier == NULL ||
        strcmp(expected_path, NIMI_MACOS_DESKTOP_APPLICATION) != 0 ||
        expected_requirement[0] == '\0' || expected_identifier[0] == '\0' ||
        (require_trusted_anchor != 0 && require_trusted_anchor != 1) ||
        (require_notarization != 0 && require_notarization != 1) ||
        (require_ad_hoc != 0 && require_ad_hoc != 1) ||
        (require_notarization && (!require_trusted_anchor || require_ad_hoc)) ||
        (require_ad_hoc && (expected_team[0] != '\0' || require_trusted_anchor)) ||
        (!require_ad_hoc && (expected_team[0] == '\0' || !require_trusted_anchor))) return EINVAL;
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(
        kCFAllocatorDefault, (const UInt8 *)expected_path, (CFIndex)strlen(expected_path), true);
    if (url == NULL) return ENOMEM;
    SecStaticCodeRef code = NULL;
    OSStatus status = SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &code);
    CFRelease(url);
    if (status != errSecSuccess || code == NULL) {
        return status == errSecSuccess ? EACCES : (int)status;
    }
    CFStringRef requirement_string = CFStringCreateWithCString(
        kCFAllocatorDefault, expected_requirement, kCFStringEncodingUTF8);
    CFStringRef team_string = expected_team[0] == '\0' ? NULL :
        CFStringCreateWithCString(kCFAllocatorDefault, expected_team, kCFStringEncodingUTF8);
    CFStringRef identifier_string = CFStringCreateWithCString(
        kCFAllocatorDefault, expected_identifier, kCFStringEncodingUTF8);
    if (requirement_string == NULL ||
        (expected_team[0] != '\0' && team_string == NULL) ||
        identifier_string == NULL) {
        if (identifier_string != NULL) CFRelease(identifier_string);
        if (team_string != NULL) CFRelease(team_string);
        if (requirement_string != NULL) CFRelease(requirement_string);
        CFRelease(code);
        return ENOMEM;
    }
    SecRequirementRef requirement = NULL;
    status = SecRequirementCreateWithString(
        requirement_string, kSecCSDefaultFlags, &requirement);
    if (status != errSecSuccess || requirement == NULL) {
        CFRelease(identifier_string);
        if (team_string != NULL) CFRelease(team_string);
        CFRelease(requirement_string);
        CFRelease(code);
        return status == errSecSuccess ? EACCES : (int)status;
    }
    CFErrorRef error = NULL;
    SecCSFlags validation_flags = kSecCSStrictValidate | kSecCSCheckGatekeeperArchitectures |
        kSecCSCheckNestedCode | kSecCSRestrictSymlinks | kSecCSRestrictToAppLike |
        kSecCSConsiderExpiration;
    if (require_trusted_anchor) validation_flags |= kSecCSCheckTrustedAnchors;
    status = SecStaticCodeCheckValidityWithErrors(code, validation_flags, requirement, &error);
    if (error != NULL) CFRelease(error);
    if (status == errSecSuccess) {
        CFDictionaryRef signing = NULL;
        status = SecCodeCopySigningInformation(
            code, kSecCSSigningInformation | kSecCSContentInformation, &signing);
        if (status == errSecSuccess && signing != NULL) {
            CFStringRef team = (CFStringRef)CFDictionaryGetValue(signing, kSecCodeInfoTeamIdentifier);
            CFStringRef identifier = (CFStringRef)CFDictionaryGetValue(signing, kSecCodeInfoIdentifier);
            CFDataRef ticket = (CFDataRef)CFDictionaryGetValue(signing, kSecCodeInfoStapledNotarizationTicket);
            CFNumberRef flags = (CFNumberRef)CFDictionaryGetValue(signing, kSecCodeInfoFlags);
            int32_t code_flags = 0;
            if (identifier == NULL || flags == NULL ||
                CFGetTypeID(identifier) != CFStringGetTypeID() ||
                CFGetTypeID(flags) != CFNumberGetTypeID() ||
                (require_notarization && (ticket == NULL || CFGetTypeID(ticket) != CFDataGetTypeID() ||
                    CFDataGetLength(ticket) <= 0)) ||
                !CFNumberGetValue(flags, kCFNumberSInt32Type, &code_flags) ||
                (((uint32_t)code_flags) & kSecCodeSignatureRuntime) == 0 ||
                (require_ad_hoc && ((((uint32_t)code_flags) & kSecCodeSignatureAdhoc) == 0 ||
                    team != NULL)) ||
                (!require_ad_hoc && ((((uint32_t)code_flags) & kSecCodeSignatureAdhoc) != 0 ||
                    team == NULL || CFGetTypeID(team) != CFStringGetTypeID() ||
                    !CFEqual(team, team_string))) ||
                !CFEqual(identifier, identifier_string)) {
                status = errSecCSReqFailed;
            }
            CFRelease(signing);
        } else if (status == errSecSuccess) {
            status = errSecCSReqFailed;
        }
    }
    CFRelease(requirement);
    CFRelease(identifier_string);
    if (team_string != NULL) CFRelease(team_string);
    CFRelease(requirement_string);
    CFRelease(code);
    return status == errSecSuccess ? 0 : (int)status;
}

int nimi_macos_register_runtime_service(bool directory) {
    @autoreleasepool {
        if (![NSBundle.mainBundle.bundlePath isEqualToString:@NIMI_MACOS_DESKTOP_APPLICATION]) {
            return -2;
        }
        SMAppService *service = nimi_macos_embedded_service(directory);
        return nimi_macos_register_service(service);
    }
}

int nimi_macos_unregister_runtime_service(bool directory) {
    @autoreleasepool {
        if (![NSBundle.mainBundle.bundlePath isEqualToString:@NIMI_MACOS_DESKTOP_APPLICATION]) {
            return -2;
        }
        SMAppService *service = nimi_macos_embedded_service(directory);
        if (service.status == SMAppServiceStatusNotRegistered) return 0;
        dispatch_semaphore_t completion = dispatch_semaphore_create(0);
        __block BOOL unregister_failed = NO;
        [service unregisterWithCompletionHandler:^(NSError *error) {
            unregister_failed = error != nil;
            dispatch_semaphore_signal(completion);
        }];
        const dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, 30LL * NSEC_PER_SEC);
        if (dispatch_semaphore_wait(completion, deadline) != 0 || unregister_failed ||
            service.status != SMAppServiceStatusNotRegistered) {
            return -3;
        }
        return (int)service.status;
    }
}

int nimi_macos_reregister_runtime_service(void) {
    int result = nimi_macos_unregister_runtime_service(false);
    return result == 0 ? nimi_macos_register_runtime_service(false) : result;
}

int nimi_macos_open_runtime_service_settings(void) {
    @autoreleasepool {
        if (![NSBundle.mainBundle.bundlePath isEqualToString:@NIMI_MACOS_DESKTOP_APPLICATION]) return -2;
        [SMAppService openSystemSettingsLoginItems];
        return 0;
    }
}

int nimi_macos_open_url(const char *raw_url) {
    if (raw_url == NULL || raw_url[0] == '\0' || strlen(raw_url) > 4096) return EINVAL;
    @autoreleasepool {
        NSString *value = [[NSString alloc] initWithBytes:raw_url
            length:strlen(raw_url) encoding:NSUTF8StringEncoding];
        if (value == nil) return EINVAL;
        NSURL *url = [NSURL URLWithString:value];
        if (url == nil) return EINVAL;
        return [[NSWorkspace sharedWorkspace] openURL:url] ? 0 : EIO;
    }
}

static int nimi_macos_spawn_authorized(const char *executable, char *const argv[], char *const envp[],
                                      const char *working_directory, uint32_t *pid_output,
                                      int installed, int suspended) {
    if (executable == NULL || argv == NULL || argv[0] == NULL || envp == NULL ||
        working_directory == NULL || pid_output == NULL ||
        executable[0] != '/' || working_directory[0] != '/') return EINVAL;
    if (geteuid() == 0 || geteuid() != getuid()) return EACCES;
    if (installed) {
        char canonical[PATH_MAX];
        struct stat info;
        if (realpath(executable, canonical) == NULL || strcmp(canonical, executable) != 0 ||
            lstat(executable, &info) != 0 || !S_ISREG(info.st_mode) ||
            (info.st_mode & (S_ISUID | S_ISGID | 0022)) != 0) return EACCES;
    } else {
#ifdef NIMI_MACOS_SOURCE_LOCAL_DEVELOPMENT
    char canonical_executable[PATH_MAX];
    struct stat executable_info;
    uid_t uid = geteuid();
    if (uid == 0 || realpath(executable, canonical_executable) == NULL ||
        strcmp(canonical_executable, executable) != 0 ||
        lstat(executable, &executable_info) != 0 || !S_ISREG(executable_info.st_mode) ||
        S_ISLNK(executable_info.st_mode) || executable_info.st_uid != uid ||
        (executable_info.st_mode & 0022) != 0) return EACCES;
#else
    if (strcmp(executable, NIMI_MACOS_LOCAL_APP_HOST) != 0) return EINVAL;
#endif
    }
    posix_spawnattr_t attributes;
    posix_spawn_file_actions_t actions;
    int result = posix_spawnattr_init(&attributes);
    if (result != 0) return result;
    result = posix_spawn_file_actions_init(&actions);
    if (result != 0) {
        posix_spawnattr_destroy(&attributes);
        return result;
    }
    short flags = POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT;
    if (suspended) flags |= POSIX_SPAWN_START_SUSPENDED;
    if ((result = posix_spawnattr_setflags(&attributes, flags)) == 0) {
        result = posix_spawnattr_setpgroup(&attributes, 0);
    }
    if (result == 0) {
#if defined(__MAC_26_0) && __MAC_OS_X_VERSION_MIN_REQUIRED >= __MAC_26_0
        result = posix_spawn_file_actions_addchdir(&actions, working_directory);
#else
        result = posix_spawn_file_actions_addchdir_np(&actions, working_directory);
#endif
    }
    pid_t pid = 0;
    if (result == 0) result = posix_spawn(&pid, executable, &actions, &attributes, argv, envp);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attributes);
    if (result != 0 || pid <= 0) return result == 0 ? EIO : result;
    *pid_output = (uint32_t)pid;
    return 0;
}

int nimi_macos_spawn_suspended(const char *executable, char *const argv[], char *const envp[],
                               const char *working_directory, uint32_t *pid_output) {
    return nimi_macos_spawn_authorized(executable, argv, envp, working_directory, pid_output, 0, 1);
}

int nimi_macos_spawn_installed_suspended(const char *executable, char *const argv[], char *const envp[],
                                         const char *working_directory, uint32_t *pid_output) {
    return nimi_macos_spawn_authorized(executable, argv, envp, working_directory, pid_output, 1, 1);
}

// Home's service connections, Chromium descriptors and stdio must never
// cross into the long-lived user agent. Use the same CLOEXEC spawn primitive
// as installed children, with the fixed supervisor image and no App profile.
int nimi_macos_spawn_app_supervisor(const char *executable, char *const envp[], uint32_t *pid) {
    char *argv[] = {(char *)executable, NULL};
    return nimi_macos_spawn_authorized(executable, argv, envp, "/", pid, 1, 0);
}

int nimi_macos_watch_child(uint32_t pid) {
    if (pid == 0) return -1;
    int queue = kqueue();
    if (queue < 0) return -1;
    struct kevent change;
    EV_SET(&change, (uintptr_t)pid, EVFILT_PROC, EV_ADD | EV_ENABLE | EV_CLEAR,
        NOTE_EXIT | NOTE_EXEC, 0, NULL);
    if (kevent(queue, &change, 1, NULL, 0, NULL) != 0) {
        close(queue);
        return -1;
    }
    return queue;
}

int nimi_macos_child_running(uint32_t pid, int kqueue_fd) {
    if (pid == 0 || kqueue_fd < 0) return 0;
    struct kevent event;
    struct timespec timeout = {0, 0};
    int count = kevent(kqueue_fd, NULL, 0, &event, 1, &timeout);
    if (count != 0) return 0;
    struct proc_bsdinfo process;
    char path[PROC_PIDPATHINFO_MAXSIZE];
    return nimi_process_snapshot((pid_t)pid, &process, path, sizeof(path)) == 0 ? 1 : 0;
}

int nimi_macos_child_exit_code(uint32_t pid, uint32_t *output) {
    if (pid == 0 || output == NULL) return -1;
    siginfo_t info;
    memset(&info, 0, sizeof(info));
    int result;
    do { result = waitid(P_PID, (id_t)pid, &info, WEXITED | WNOHANG | WNOWAIT); } while (result < 0 && errno == EINTR);
    if (result < 0) return -1;
    if (info.si_pid == 0) return 0;
    if (info.si_pid != (pid_t)pid) return -1;
    if (info.si_code == CLD_EXITED) *output = (uint32_t)info.si_status;
    else if (info.si_code == CLD_KILLED || info.si_code == CLD_DUMPED) *output = (uint32_t)(128 + info.si_status);
    else return 0;
    return 1;
}

// Fixed layout shared with macos_supervised_process::FocusTarget.
typedef struct {
    uint32_t pid;
    uint32_t parent;
    uint64_t started_us;
    unsigned char path_hash[CC_SHA256_DIGEST_LENGTH];
} nimi_focus_target;

static int nimi_focus_snapshot(uint32_t pid, uint32_t parent, nimi_focus_target *out) {
    struct proc_bsdinfo info;
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (!parent || !out || nimi_process_snapshot((pid_t)pid, &info, path, sizeof(path)) != 0 ||
        info.pbi_ppid != parent || info.pbi_uid != geteuid() || info.pbi_ruid != getuid()) return ESRCH;
    out->pid = pid;
    out->parent = parent;
    out->started_us = info.pbi_start_tvsec * 1000000 + info.pbi_start_tvusec;
    CC_SHA256(path, (CC_LONG)strlen(path), out->path_hash);
    return 0;
}

int nimi_macos_child_focus_target(uint32_t pid, nimi_focus_target *out) {
    return nimi_focus_snapshot(pid, (uint32_t)getpid(), out);
}

int nimi_macos_focus_target_current(nimi_focus_target expected) {
    nimi_focus_target current;
    return nimi_focus_snapshot(expected.pid, expected.parent, &current) == 0 &&
           current.started_us == expected.started_us &&
           memcmp(current.path_hash, expected.path_hash, sizeof(current.path_hash)) == 0;
}

// @nimi-authority: rule.nimi.desktop.bridge-ipc.r022
static int nimi_macos_focus_child_on_main(nimi_focus_target target) {
    @autoreleasepool {
        NSRunningApplication *application = [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)target.pid];
        if (application == nil || application.terminated || !nimi_macos_focus_target_current(target)) return ESRCH;
        // Use the existing Electron application only. This carrier must never
        // manufacture a second shell when called without an AppKit host.
        if (NSApp == nil) return ESRCH;
        NSRunningApplication *source = NSRunningApplication.currentApplication;
        if (source == nil || source.terminated) return ESRCH;
        const BOOL source_active = source.active;
        const BOOL host_active = NSApp.active;
        const BOOL target_active = application.active;
        const BOOL target_hidden = application.hidden;
        const NSInteger target_policy = application.activationPolicy;
        // Cooperative activation has been available since macOS 14.0 (and our
        // deployment target is macOS 26+); avoid deprecated
        // NSApplicationActivateIgnoringOtherApps so -Werror passes on macOS 26 SDK.
        [NSApp yieldActivationToApplication:application];
        const BOOL accepted = [application activateFromApplication:source options:NSApplicationActivateAllWindows];
        const char *diagnostics = getenv("NIMI_PROTECTED_LOCAL_DIAGNOSTICS");
        if (diagnostics != NULL && strcmp(diagnostics, "1") == 0) {
            // Numeric observations only, captured before the request. An
            // accepted request is not evidence of the target's final focus.
            fprintf(stderr, "[protected-local macos-focus] source_active=%d host_active=%d target_active=%d target_hidden=%d target_policy=%ld accepted=%d\n",
                source_active, host_active, target_active, target_hidden, (long)target_policy, accepted);
        }
        return accepted ? 0 : EIO;
    }
}

int nimi_macos_focus_child(nimi_focus_target target) {
    if (target.pid == 0) return EINVAL;
    if (NSApp == nil) return ESRCH;
    if (NSThread.isMainThread) return nimi_macos_focus_child_on_main(target);
    @autoreleasepool {
        // Bound the handoff from the NAPI worker. The child may exit while
        // Home is waiting for the main queue to process the request.
        const NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 2.0;
        __block int result = ETIMEDOUT;
        dispatch_block_t request = dispatch_block_create(0, ^{
            if (NSProcessInfo.processInfo.systemUptime >= deadline) return;
            result = nimi_macos_focus_child_on_main(target);
        });
        dispatch_async(dispatch_get_main_queue(), request);
        if (dispatch_block_wait(request, dispatch_time(DISPATCH_TIME_NOW, 2LL * NSEC_PER_SEC)) != 0) {
            dispatch_block_cancel(request);
            return ETIMEDOUT;
        }
        return result;
    }
}

static int nimi_macos_signal_child_group(pid_t child, int signal) {
    if (kill(-child, signal) == 0 || errno == ESRCH) return 0;
    int failure = errno;
    if (failure != EPERM) return failure;
    // Darwin reports EPERM when a waitable group contains only zombies.
    // Confirm that state instead of treating a live permission failure as exit.
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_PGRP, child};
    size_t size = 0;
    if (sysctl(mib, 4, NULL, &size, NULL, 0) != 0) return failure;
    if (size == 0) return 0;
    struct kinfo_proc *members = malloc(size);
    if (members == NULL) return ENOMEM;
    if (sysctl(mib, 4, members, &size, NULL, 0) != 0) { free(members); return failure; }
    int live = 0;
    for (size_t index = 0; index < size / sizeof(*members); index++) {
        if (members[index].kp_proc.p_stat != SZOMB) { live = 1; break; }
    }
    free(members);
    return live ? failure : 0;
}

int nimi_macos_terminate_child_group(uint32_t pid) {
    if (pid == 0) return EINVAL;
    pid_t child = (pid_t)pid;
    int status = 0;
    uint32_t exit_code = 0;
    int exited = nimi_macos_child_exit_code(pid, &exit_code);
    if (exited < 0) return ECHILD;
    // Do not reap the leader until its group is terminated. Keeping the owned
    // child waitable prevents reuse of its PID/process-group identifier.
    if (exited == 1) {
        int failure = nimi_macos_signal_child_group(child, SIGKILL);
        if (failure != 0) return failure;
        while (waitpid(child, &status, 0) < 0 && errno == EINTR) {}
        return 0;
    }
    int failure = nimi_macos_signal_child_group(child, SIGTERM);
    if (failure != 0) return failure;
    for (int index = 0; index < 40; index++) {
        exited = nimi_macos_child_exit_code(pid, &exit_code);
        if (exited < 0) return ECHILD;
        if (exited == 1) {
            failure = nimi_macos_signal_child_group(child, SIGKILL);
            if (failure != 0) return failure;
            while (waitpid(child, &status, 0) < 0 && errno == EINTR) {}
            return 0;
        }
        usleep(50000);
    }
    failure = nimi_macos_signal_child_group(child, SIGKILL);
    if (failure != 0) return failure;
    pid_t observed;
    do {
        observed = waitpid(child, &status, 0);
    } while (observed < 0 && errno == EINTR);
    return observed == child || (observed < 0 && errno == ECHILD) ? 0 : EIO;
}

// Each management connection is between the signed Home and user agent in
// the same login session. Socket location and file permissions are not proof.
int nimi_macos_supervisor_session(uint32_t *asid) {
    audit_token_t own;
    mach_msg_type_number_t length = TASK_AUDIT_TOKEN_COUNT;
    if (asid == NULL || geteuid() == 0 || getuid() != geteuid() ||
        task_info(mach_task_self(), TASK_AUDIT_TOKEN, (task_info_t)&own, &length) != KERN_SUCCESS ||
        length != TASK_AUDIT_TOKEN_COUNT || audit_token_to_asid(own) == 0) return EACCES;
    *asid = audit_token_to_asid(own);
    return 0;
}

int nimi_macos_verify_supervisor_peer(int fd, const char *path, const char *requirement,
                                      const char *team, const char *identifier,
                                      int anchor, int adhoc) {
#ifdef NIMI_MACOS_SOURCE_LOCAL_DEVELOPMENT
    (void)requirement; (void)team; (void)identifier; (void)anchor; (void)adhoc;
#endif
    audit_token_t token;
    socklen_t size = sizeof(token);
    uint32_t asid;
    if (!path || path[0] != '/' || nimi_macos_supervisor_session(&asid) != 0 ||
        getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) != 0 || size != sizeof(token) ||
        (uint32_t)audit_token_to_asid(token) != asid || audit_token_to_euid(token) != geteuid() ||
        audit_token_to_ruid(token) != getuid() || audit_token_to_pidversion(token) == 0) return EACCES;
    pid_t pid = audit_token_to_pid(token);
    struct proc_bsdinfo before, after;
    char actual[PROC_PIDPATHINFO_MAXSIZE], checked[PROC_PIDPATHINFO_MAXSIZE];
    if (nimi_process_snapshot(pid, &before, actual, sizeof(actual)) != 0 ||
        strcmp(path, actual) != 0 || before.pbi_ruid != getuid() || before.pbi_uid != geteuid()) return EACCES;
#ifndef NIMI_MACOS_SOURCE_LOCAL_DEVELOPMENT
    struct stat st;
    if (lstat(path, &st) != 0 || !S_ISREG(st.st_mode) || st.st_uid != 0 || (st.st_mode & 0022) != 0) return EACCES;
    int result = nimi_verify_runtime_code(pid, &token, requirement, team, identifier, anchor, adhoc);
    if (result != 0) return result;
#endif
    return nimi_process_snapshot(pid, &after, checked, sizeof(checked)) == 0 &&
           strcmp(path, checked) == 0 && nimi_same_process(&before, &after) ? 0 : EACCES;
}

void nimi_macos_wait_control_disconnect(int fd) {
    int q = kqueue();
    if (q < 0) return;
    struct kevent event;
    EV_SET(&event, fd, EVFILT_READ, EV_ADD | EV_CLEAR, 0, 0, NULL);
    if (kevent(q, &event, 1, NULL, 0, NULL) == 0) {
        for (;;) {
            int n = kevent(q, NULL, 0, &event, 1, NULL);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0 || (event.flags & (EV_ERROR | EV_EOF))) break;
        }
    }
    close(q);
}
