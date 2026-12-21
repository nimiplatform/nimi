//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/productrelease"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

var (
	errUninstallBusy         = errors.New("Nimi is still in use")
	errServiceRemovalPending = errors.New("Windows has not finished removing NimiRuntime")
)

// NSIS owns the machine installer mutex and the explicit user confirmation.
// The bootstrap authenticates the remover. Only the installed inventory can
// authorize the bytes removed, even for another build of the same version.
// @nimi-authority: rule.nimi.platform.product-lifecycle.p-supd-014
func uninstall(version string) error {
	if err := elevated(); err != nil {
		return err
	}
	if _, _, err := bootstrapIdentity(version); err != nil {
		return err
	}
	root, err := releaseRoot(version)
	if err != nil {
		return err
	}
	manager, err := mgr.Connect()
	if err != nil {
		return err
	}
	defer func() { _ = manager.Disconnect() }()
	service, err := manager.OpenService(protectedlocal.WindowsProductionServiceName)
	var status svc.Status
	if err == nil {
		defer func() {
			if service != nil {
				_ = service.Close()
			}
		}()
		status, err = service.Query()
		if err != nil {
			return err
		}
	} else if err != windows.ERROR_SERVICE_DOES_NOT_EXIST && err != windows.ERROR_SERVICE_MARKED_FOR_DELETE {
		return fmt.Errorf("open NimiRuntime: %w", err)
	}
	// A previous attempt may only have the Windows uninstall entry left.
	if _, err := os.Lstat(root); os.IsNotExist(err) && service == nil {
		return confirmServiceRemoved(manager)
	}
	if _, err := productrelease.ValidateProductPath(filepath.Join(root, productrelease.IdentityFile)); err != nil {
		return err
	}
	// Never terminate Home or an App. Only the fixed service can be stopped
	// by this operation, and only after checking its installed image.
	live, err := runningProductVersions(filepath.Dir(root), status.ProcessId)
	if err != nil {
		return err
	}
	if len(live) != 0 {
		return errUninstallBusy
	}
	if service != nil && status.State != svc.Stopped {
		if err := verifyFixedService(service, root); err != nil {
			return err
		}
		image := filepath.Join(root, "runtime", "nimi.exe")
		digest, err := productrelease.FileSHA256(image)
		if err != nil {
			return err
		}
		if _, err := productrelease.VerifyInstalledExecutable(image, digest, "runtime/nimi.exe", productrelease.PublicKey); err != nil {
			return err
		}
		if err := stopRuntimeService(service, status); err != nil {
			return err
		}
	}
	// Detach SCM only after every remaining file has been locked and verified.
	err = productrelease.UninstallVersion(root, productrelease.PublicKey, productrelease.ValidateAdministrativePath, func() error {
		if service != nil {
			if err := deleteStoppedService(service, root); err != nil {
				return err
			}
			err := service.Close()
			service = nil
			if err != nil {
				return err
			}
		}
		return confirmServiceRemoved(manager)
	})
	if errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return errUninstallBusy
	}
	return err
}

func deleteStoppedService(service *mgr.Service, root string) error {
	if err := verifyFixedService(service, root); err != nil {
		return err
	}
	status, err := service.Query()
	if err != nil {
		return err
	}
	if status.State != svc.Stopped {
		return errUninstallBusy
	}
	if err := service.Delete(); err != nil && err != windows.ERROR_SERVICE_MARKED_FOR_DELETE {
		return fmt.Errorf("remove NimiRuntime: %w", err)
	}
	return nil
}

// DeleteService marks the service until the last handle closes. Only observe
// the fixed name here: a later handle could refer to a replacement service.
func confirmServiceRemoved(manager *mgr.Mgr) error {
	name, _ := windows.UTF16PtrFromString(protectedlocal.WindowsProductionServiceName)
	return waitForServiceRemoval(func() error {
		remaining, err := windows.OpenService(manager.Handle, name, windows.SERVICE_QUERY_STATUS)
		if err != nil {
			return err
		}
		if err := windows.CloseServiceHandle(remaining); err != nil {
			return fmt.Errorf("close NimiRuntime observation handle: %w", err)
		}
		return nil
	})
}

func waitForServiceRemoval(probe func() error) error {
	deadline := time.Now().Add(5 * time.Second)
	for {
		switch err := probe(); err {
		case windows.ERROR_SERVICE_DOES_NOT_EXIST:
			return nil
		case nil, windows.ERROR_SERVICE_MARKED_FOR_DELETE:
			// The name is still registered. Release each probe before waiting.
		default:
			return fmt.Errorf("confirm removal of NimiRuntime: %w", err)
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return errServiceRemovalPending
		}
		time.Sleep(min(100*time.Millisecond, remaining))
	}
}
