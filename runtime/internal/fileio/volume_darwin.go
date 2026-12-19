//go:build darwin && cgo

package fileio

/*
#include <errno.h>
#include <string.h>
#include <sys/attr.h>
#include <unistd.h>
#include <uuid/uuid.h>

static int volume_uuid(int fd, unsigned char *uuid) {
    struct attrlist a = {.bitmapcount = ATTR_BIT_MAP_COUNT,
                         .volattr = ATTR_VOL_INFO | ATTR_VOL_UUID};
    struct {
        uint32_t length;
        uuid_t uuid;
    } result = {0};
    if (fgetattrlist(fd, &a, &result, sizeof(result), 0))
        return errno;
    if (result.length != sizeof(result) || uuid_is_null(result.uuid))
        return EIO;
    memcpy(uuid, result.uuid, sizeof(result.uuid));
    return 0;
}
*/
import "C"

import (
	"syscall"
	"unsafe"
)

// VolumeUUID identifies the volume of the open file even if its mount
// acquired a different device number since the last boot.
func VolumeUUID(fd int) ([16]byte, error) {
	var uuid [16]byte
	if e := C.volume_uuid(C.int(fd), (*C.uchar)(unsafe.Pointer(&uuid[0]))); e != 0 {
		return uuid, syscall.Errno(e)
	}
	return uuid, nil
}
