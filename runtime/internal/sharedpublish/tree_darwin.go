//go:build darwin && cgo

package sharedpublish

/*
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <sys/acl.h>
#include <sys/stat.h>
#include <unistd.h>

static int nimi_copy_shared_inheritance(const char *destination, const char *path, int is_dir) {
	acl_t source = acl_get_file(destination, ACL_TYPE_EXTENDED);
	if (source == NULL) {
		int err = errno;
		struct stat parent;
		if ((err == ENOATTR || err == ENOENT) && lstat(destination, &parent) == 0 && S_ISDIR(parent.st_mode)) return 0;
		return err;
	}
	struct stat info;
	if (lstat(path, &info) != 0) { int err = errno; acl_free(source); return err; }
	acl_t target = acl_init(0);
	if (target == NULL) {
		int result = errno;
		acl_free(source);
		return result;
	}
	int result = 0;
	acl_entry_t entry;
	int index = ACL_FIRST_ENTRY;
	while (acl_get_entry(source, index, &entry) == 0) {
		index = ACL_NEXT_ENTRY;
		acl_flagset_t flags;
		if (acl_get_flagset_np(entry, &flags) != 0) { result = errno; break; }
		int inherit_dir = acl_get_flag_np(flags, ACL_ENTRY_DIRECTORY_INHERIT);
		int inherit_file = acl_get_flag_np(flags, ACL_ENTRY_FILE_INHERIT);
		if (inherit_dir < 0 || inherit_file < 0) { result = errno; break; }
		if (is_dir ? !(inherit_file || inherit_dir) : !inherit_file) continue;
		acl_entry_t next;
		if (acl_create_entry(&target, &next) != 0 || acl_copy_entry(next, entry) != 0 ||
		    acl_get_flagset_np(next, &flags) != 0 ||
		    (!is_dir && acl_clear_flags_np(flags) != 0) ||
		    (is_dir && !inherit_dir && acl_add_flag_np(flags, ACL_ENTRY_ONLY_INHERIT) != 0) ||
		    (is_dir && inherit_dir && acl_delete_flag_np(flags, ACL_ENTRY_ONLY_INHERIT) != 0) ||
		    acl_set_flagset_np(next, flags) != 0) { result = errno; break; }
		if (!is_dir) {
			acl_permset_mask_t mask;
			acl_tag_t tag;
			if (acl_get_tag_type(next, &tag) != 0 || acl_get_permset_mask_np(next, &mask) != 0) { result = errno; break; }
			if (tag == ACL_EXTENDED_ALLOW) {
				if (S_ISLNK(info.st_mode)) {
					mask &= (ACL_READ_DATA | ACL_READ_ATTRIBUTES | ACL_READ_SECURITY);
				} else {
					mask &= ~(acl_permset_mask_t)ACL_DELETE_CHILD;
					if (!(info.st_mode & 0111)) mask &= ~(acl_permset_mask_t)ACL_EXECUTE;
					else if ((mask & (ACL_READ_DATA | ACL_WRITE_DATA)) == (ACL_READ_DATA | ACL_WRITE_DATA)) mask |= ACL_EXECUTE;
				}
				if (acl_set_permset_mask_np(next, mask) != 0) { result = errno; break; }
			}
		}
	}
	if (result == 0 && S_ISLNK(info.st_mode)) {
		int fd = open(path, O_SYMLINK | O_CLOEXEC);
		if (fd < 0) {
			result = errno;
		} else {
			struct stat opened;
			if (fstat(fd, &opened) != 0) result = errno;
			else if (!S_ISLNK(opened.st_mode) || opened.st_dev != info.st_dev || opened.st_ino != info.st_ino) result = EAGAIN;
			else if (acl_set_fd_np(fd, target, ACL_TYPE_EXTENDED) != 0) result = errno;
			close(fd);
		}
	} else if (result == 0 && acl_set_file(path, ACL_TYPE_EXTENDED, target) != 0) result = errno;
	acl_free(target);
	acl_free(source);
	return result;
}
*/
import "C"

import (
	"syscall"
	"unsafe"
)

func destinationPolicy(destinationParent string) (func(string, bool) error, error) {
	return func(path string, directory bool) error { return prepareEntry(path, destinationParent, directory) }, nil
}

func prepareSharedLink(path, destinationParent string) error {
	return prepareEntry(path, destinationParent, false)
}

func prepareEntry(path, destinationParent string, directory bool) error {
	source := C.CString(destinationParent)
	defer C.free(unsafe.Pointer(source))
	target := C.CString(path)
	defer C.free(unsafe.Pointer(target))
	var dir C.int
	if directory {
		dir = 1
	}
	if code := C.nimi_copy_shared_inheritance(source, target, dir); code != 0 {
		return syscall.Errno(code)
	}
	return nil
}
