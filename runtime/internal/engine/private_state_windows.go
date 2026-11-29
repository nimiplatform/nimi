package engine

import (
	"fmt"
	"os"

	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"golang.org/x/sys/windows"
)

// Keep the verified core directory open without delete sharing while its
// executable versions are being prepared or used.
func openPrivateEngineState(path string) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := windows.CreateFile(name, windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(handle), path)
	info, err := file.Stat()
	if err != nil || !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		_ = file.Close()
		return nil, fmt.Errorf("invalid private engine directory %s", path)
	}
	descriptor, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		_ = file.Close()
		return nil, err
	}
	owner, _, err := descriptor.Owner()
	if err != nil || owner == nil || owner.String() != protectedlocal.WindowsProductionServiceSID {
		_ = file.Close()
		return nil, fmt.Errorf("private engine directory is not owned by the fixed service")
	}
	control, _, err := descriptor.Control()
	if err != nil || control&windows.SE_DACL_PROTECTED == 0 {
		_ = file.Close()
		return nil, fmt.Errorf("private engine directory lacks its protected DACL")
	}
	return file, nil
}
