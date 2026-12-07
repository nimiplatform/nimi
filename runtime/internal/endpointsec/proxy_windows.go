//go:build windows

package endpointsec

import (
	"context"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	winINETSettingsKeyPath      = `Software\Microsoft\Windows\CurrentVersion\Internet Settings`
	winHTTPAccessTypeNamedProxy = 3
)

type winHTTPProxyInfo struct {
	AccessType  uint32
	Proxy       *uint16
	ProxyBypass *uint16
}

func readOSProxy(_ context.Context) (SystemProxySnapshot, error) {
	// 1. User-level WinINET proxy (dev / desktop user session: Clash, v2rayN, Windows Settings).
	if snap, ok := readWinINETRegistryProxy(registry.CURRENT_USER); ok {
		return snap, nil
	}
	// 2. Machine-level WinINET proxy (fallback when running under Windows Service).
	if snap, ok := readWinINETRegistryProxy(registry.LOCAL_MACHINE); ok {
		return snap, nil
	}
	// 3. WinHTTP default proxy (`netsh winhttp set proxy`, standard for Windows Services).
	if snap, ok := readWinHTTPDefaultProxy(); ok {
		return snap, nil
	}
	return SystemProxySnapshot{}, nil
}

func readWinINETRegistryProxy(root registry.Key) (SystemProxySnapshot, bool) {
	key, err := registry.OpenKey(root, winINETSettingsKeyPath, registry.QUERY_VALUE)
	if err != nil {
		return SystemProxySnapshot{}, false
	}
	defer func() { _ = key.Close() }()

	enabled, _, err := key.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return SystemProxySnapshot{}, false
	}
	server, _, err := key.GetStringValue("ProxyServer")
	if err != nil || strings.TrimSpace(server) == "" {
		return SystemProxySnapshot{}, false
	}
	override, _, _ := key.GetStringValue("ProxyOverride")
	snap := parseWindowsProxySettings(server, override)
	if snap.HTTPProxy == "" && snap.HTTPSProxy == "" && snap.SOCKSProxy == "" {
		return SystemProxySnapshot{}, false
	}
	return snap, true
}

var (
	winhttpDLL                       = windows.NewLazySystemDLL("winhttp.dll")
	procWinHttpGetDefaultProxyConfig = winhttpDLL.NewProc("WinHttpGetDefaultProxyConfiguration")
	kernel32DLL                      = windows.NewLazySystemDLL("kernel32.dll")
	procGlobalFree                   = kernel32DLL.NewProc("GlobalFree")
)

func readWinHTTPDefaultProxy() (SystemProxySnapshot, bool) {
	if err := procWinHttpGetDefaultProxyConfig.Find(); err != nil {
		return SystemProxySnapshot{}, false
	}
	var info winHTTPProxyInfo
	r1, _, _ := procWinHttpGetDefaultProxyConfig.Call(uintptr(unsafe.Pointer(&info)))
	if r1 == 0 {
		return SystemProxySnapshot{}, false
	}
	defer freeWinHTTPProxyInfo(&info)

	if info.AccessType != winHTTPAccessTypeNamedProxy || info.Proxy == nil {
		return SystemProxySnapshot{}, false
	}
	server := strings.TrimSpace(windows.UTF16PtrToString(info.Proxy))
	if server == "" {
		return SystemProxySnapshot{}, false
	}
	override := ""
	if info.ProxyBypass != nil {
		override = windows.UTF16PtrToString(info.ProxyBypass)
	}
	snap := parseWindowsProxySettings(server, override)
	if snap.HTTPProxy == "" && snap.HTTPSProxy == "" && snap.SOCKSProxy == "" {
		return SystemProxySnapshot{}, false
	}
	return snap, true
}

func freeWinHTTPProxyInfo(info *winHTTPProxyInfo) {
	if info == nil {
		return
	}
	if procGlobalFree.Find() != nil {
		return
	}
	if info.Proxy != nil {
		_, _, _ = procGlobalFree.Call(uintptr(unsafe.Pointer(info.Proxy)))
		info.Proxy = nil
	}
	if info.ProxyBypass != nil {
		_, _, _ = procGlobalFree.Call(uintptr(unsafe.Pointer(info.ProxyBypass)))
		info.ProxyBypass = nil
	}
}
