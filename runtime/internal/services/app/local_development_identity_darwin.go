//go:build darwin

package app

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"path/filepath"

	"github.com/nimiplatform/nimi/runtime/internal/fileio"
	"golang.org/x/sys/unix"
)

// localDevelopmentCanonicalProjectFileID binds project authority to the
// opened directory vnode rather than its pathname. The O_NOFOLLOW open and
// fstat happen on one descriptor; later launch preparation repeats the check,
// so path or volume replacement invalidates the authorization.
func localDevelopmentCanonicalProjectFileID(projectRoot string) (string, error) {
	fd, err := unix.Open(filepath.Clean(projectRoot), unix.O_RDONLY|unix.O_CLOEXEC|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return "", errLocalDevelopmentProjectChanged
	}
	defer func() { _ = unix.Close(fd) }()

	var stat unix.Stat_t
	if err := unix.Fstat(fd, &stat); err != nil || stat.Mode&unix.S_IFMT != unix.S_IFDIR || stat.Ino == 0 {
		return "", errLocalDevelopmentProjectChanged
	}
	volume, err := fileio.VolumeUUID(fd)
	if err != nil {
		return "", errLocalDevelopmentProjectChanged
	}
	return localDevelopmentVnodeID(volume, stat), nil
}

func localDevelopmentVnodeID(volume [16]byte, stat unix.Stat_t) string {
	// st_dev is assigned at mount time. Only use durable attributes read
	// from the opened directory, never a device number or a second path lookup.
	identity := append([]byte("nimi.macos-project-vnode-id.v2\x00"), volume[:]...)
	identity = binary.BigEndian.AppendUint64(identity, stat.Ino)
	identity = binary.BigEndian.AppendUint32(identity, stat.Gen)
	identity = binary.BigEndian.AppendUint64(identity, uint64(stat.Btim.Sec))
	identity = binary.BigEndian.AppendUint64(identity, uint64(stat.Btim.Nsec))
	identity = binary.BigEndian.AppendUint32(identity, stat.Uid)
	identity = binary.BigEndian.AppendUint32(identity, stat.Gid)
	digest := sha256.Sum256(identity)
	return "lacpf_v1_" + base64.RawURLEncoding.EncodeToString(digest[:])
}
