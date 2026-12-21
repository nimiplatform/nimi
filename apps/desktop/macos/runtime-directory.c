#include <errno.h>
#include <fcntl.h>
#include <stdbool.h>
#include <sys/stat.h>
#include <sysexits.h>
#include <unistd.h>

// launchd publishes the two fixed sockets, but their parent is boot-local.
// This one-shot job only establishes that parent. It never opens the sockets.
static int prepare_runtime_directory(const char *run_path) {
    int run = open(run_path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
    if (run < 0) return EX_NOINPUT;

    int result = EX_NOPERM;
    int directory = -1;
    struct stat parent, child, published;
    // macOS uses root:daemon 0775 for /private/var/run on some systems.
    if (fstat(run, &parent) != 0 || parent.st_uid != geteuid() ||
        (parent.st_mode & S_IWOTH) ||
        ((parent.st_mode & S_IWGRP) && parent.st_gid != 0 && parent.st_gid != 1)) {
        goto done;
    }

    umask(0022);
    bool created = mkdirat(run, "nimi", 0755) == 0;
    if (!created && errno != EEXIST) {
        result = EX_CANTCREAT;
        goto done;
    }
    directory = openat(run, "nimi", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (directory < 0 || fstat(directory, &child) != 0 ||
        child.st_uid != geteuid() || (child.st_mode & ALLPERMS) != 0755) {
        goto done;
    }
    // Darwin mkdir inherits the parent's group. Only set wheel on a new
    // directory, never change an existing object to make it pass validation.
    if (created && child.st_gid != getegid() &&
        (child.st_gid != parent.st_gid || fchown(directory, (uid_t)-1, getegid()) != 0)) {
        goto done;
    }
    if (fstatat(run, "nimi", &published, AT_SYMLINK_NOFOLLOW) == 0 &&
        published.st_dev == child.st_dev && published.st_ino == child.st_ino &&
        published.st_uid == geteuid() && published.st_gid == getegid() &&
        (published.st_mode & ALLPERMS) == 0755) {
        result = EX_OK;
    }

done:
    if (directory >= 0) close(directory);
    close(run);
    return result;
}

int main(int argc, char **argv) {
    (void)argv;
    if (argc != 1) return EX_USAGE;
    if (getuid() != 0 || geteuid() != 0 || getgid() != 0 || getegid() != 0) return EX_NOPERM;
    return prepare_runtime_directory("/private/var/run");
}
