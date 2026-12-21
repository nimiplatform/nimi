//go:build windows

package main

import (
	"path/filepath"
	"syscall"
	"testing"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc/mgr"
)

func TestFixedServiceMustOwnTheInstalledRuntime(t *testing.T) {
	root := `C:\Program Files\Nimi\Product\0.4.0`
	command, err := runtimeServiceCommand(filepath.Join(root, "runtime", "nimi.exe"))
	if err != nil {
		t.Fatal(err)
	}
	config := mgr.Config{BinaryPathName: command, ServiceType: windows.SERVICE_WIN32_OWN_PROCESS, ServiceStartName: "LocalSystem"}
	if err := checkFixedServiceConfig(config, root); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name string
		edit func(*mgr.Config)
	}{
		{"different version", func(c *mgr.Config) { c.BinaryPathName = `"C:\Program Files\Nimi\Product\0.3.0\runtime\nimi.exe" serve` }},
		{"different role", func(c *mgr.Config) { c.BinaryPathName = `"C:\Program Files\Nimi\Product\0.4.0\Nimi.exe" serve` }},
		{"different principal", func(c *mgr.Config) { c.ServiceStartName = "LocalService" }},
		{"shared service", func(c *mgr.Config) { c.ServiceType = windows.SERVICE_WIN32_SHARE_PROCESS }},
	} {
		wrong := config
		test.edit(&wrong)
		if checkFixedServiceConfig(wrong, root) == nil {
			t.Errorf("accepted %s", test.name)
		}
	}
}

func TestNativeServiceCommandMatchesActualCreateServiceAndWindowsArgumentTools(t *testing.T) {
	for _, executable := range []string{`C:\Program Files\Nimi\Product\0.3.0\runtime\nimi.exe`, `D:\Apps\Nimi\Product\0.3.0\runtime\nimi.exe`} {
		created := syscall.EscapeArg(executable) + " " + syscall.EscapeArg("serve")
		updated, err := runtimeServiceCommand(executable)
		if err != nil || updated != created {
			t.Fatalf("actual CreateService and UpdateConfig differ: %q %q %v", created, updated, err)
		}
		args, err := windows.DecomposeCommandLine(created)
		if err != nil || len(args) != 2 || args[0] != executable || args[1] != "serve" {
			t.Fatalf("Windows decoded args %v %v", args, err)
		}
		parsed, err := runtimeServiceExecutable(updated)
		if err != nil || parsed != executable {
			t.Fatalf("probe/repair parsed %q %v", parsed, err)
		}
		if _, err := runtimeServiceExecutable(updated + " --extra"); err == nil {
			t.Fatal("additional argument admitted")
		}
	}
}
