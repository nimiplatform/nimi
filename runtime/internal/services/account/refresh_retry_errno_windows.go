//go:build windows

package account

import (
	"errors"

	"golang.org/x/sys/windows"
)

func isUnsentSyscallError(err error) bool {
	return errors.Is(err, windows.WSAECONNREFUSED) ||
		errors.Is(err, windows.WSAENETUNREACH) ||
		errors.Is(err, windows.WSAEHOSTUNREACH)
}
