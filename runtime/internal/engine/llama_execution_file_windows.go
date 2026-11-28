package engine

import (
	"fmt"
	"golang.org/x/sys/windows"
	"os"
)

func pinLlamaExecutionFile(source, target string) (*os.File, error) {
	if err := os.Link(source, target); err != nil {
		return nil, err
	}
	path, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(path, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(h), target)
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		file.Close()
		return nil, fmt.Errorf("invalid shared executable file %q", source)
	}
	return file, nil
}
