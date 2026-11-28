package sharedpublish

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// A Windows reparse point does not use a POSIX readlink ACL.
func prepareSharedLink(string, string) error { return nil }

// Let NTFS derive the effective child ACLs, including inherit-only and deny
// entries. A moved tree keeps its original ACL until its publisher applies these.
func destinationPolicy(parent string) (func(string, bool) error, error) {
	dir, err := os.MkdirTemp(parent, ".nimi-dir-acl-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(dir)
	file, err := os.CreateTemp(parent, ".nimi-file-acl-*")
	if err != nil {
		return nil, err
	}
	defer os.Remove(file.Name())
	if err := file.Close(); err != nil {
		return nil, err
	}
	read := func(path string) (*windows.ACL, error) {
		descriptor, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			return nil, err
		}
		acl, _, err := descriptor.DACL()
		if err != nil || acl == nil {
			return nil, errors.Join(fmt.Errorf("missing effective shared DACL"), err)
		}
		return acl, nil
	}
	dirACL, err := read(dir)
	if err != nil {
		return nil, err
	}
	fileACL, err := read(file.Name())
	if err != nil {
		return nil, err
	}
	return func(path string, directory bool) error {
		acl := fileACL
		if directory {
			acl = dirACL
		}
		return windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, acl, nil)
	}, nil
}
