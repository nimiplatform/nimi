//go:build !unix && !windows

package account

func isUnsentSyscallError(error) bool {
	return false
}
