//go:build windows

package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"golang.org/x/sys/windows"
)

func engineFileIdentityOf(path string) (engineFileIdentity, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path {
		return engineFileIdentity{}, fmt.Errorf("file path is not canonical and absolute")
	}
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return engineFileIdentity{}, err
	}
	handle, err := windows.CreateFile(
		name,
		windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return engineFileIdentity{}, &os.PathError{Op: "open", Path: path, Err: err}
	}
	defer func() { _ = windows.CloseHandle(handle) }()

	fileType, err := windows.GetFileType(handle)
	if err != nil || fileType != windows.FILE_TYPE_DISK {
		return engineFileIdentity{}, fmt.Errorf("path is not a direct regular file")
	}
	var fileInfo windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &fileInfo); err != nil {
		return engineFileIdentity{}, err
	}
	if fileInfo.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		return engineFileIdentity{}, fmt.Errorf("path is not a direct regular file")
	}
	return engineFileIdentity{
		volume:          uint64(fileInfo.VolumeSerialNumber),
		index:           uint64(fileInfo.FileIndexHigh)<<32 | uint64(fileInfo.FileIndexLow),
		size:            int64(uint64(fileInfo.FileSizeHigh)<<32 | uint64(fileInfo.FileSizeLow)),
		modTimeUnixNano: fileInfo.LastWriteTime.Nanoseconds(),
		fileStamp:       strconv.FormatInt(fileInfo.CreationTime.Nanoseconds(), 16),
	}, nil
}
