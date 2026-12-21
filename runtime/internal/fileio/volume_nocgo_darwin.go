//go:build darwin && !cgo

package fileio

import (
	"unsafe"

	"github.com/ebitengine/purego"
	"golang.org/x/sys/unix"
)

// VolumeUUID uses the same libSystem call for Web development without cgo.
func VolumeUUID(fd int) ([16]byte, error) {
	addr, err := purego.Dlsym(purego.RTLD_DEFAULT, "fgetattrlist")
	if err != nil {
		return [16]byte{}, err
	}
	type result struct {
		length uint32
		uuid   [16]byte
	}
	var fgetattrlist func(int32, *unix.Attrlist, *result, uintptr, uint32) int32
	purego.RegisterFunc(&fgetattrlist, addr)
	attrs := unix.Attrlist{Bitmapcount: unix.ATTR_BIT_MAP_COUNT, Volattr: unix.ATTR_VOL_INFO | unix.ATTR_VOL_UUID}
	var buf result
	size := unsafe.Sizeof(buf)
	if fgetattrlist(int32(fd), &attrs, &buf, size, 0) != 0 || uintptr(buf.length) != size || buf.uuid == [16]byte{} {
		return [16]byte{}, unix.EIO
	}
	return buf.uuid, nil
}
