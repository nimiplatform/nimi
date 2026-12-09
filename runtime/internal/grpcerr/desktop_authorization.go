package grpcerr

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"google.golang.org/grpc/codes"
)

// DesktopAuthorizationCode maps the protected Desktop session owner's refusal
// consistently for transport admission and service lifecycle commands.
func DesktopAuthorizationCode(reason runtimev1.ReasonCode) codes.Code {
	switch reason {
	case runtimev1.ReasonCode_DESKTOP_CONTROL_TRANSPORT_REQUIRED,
		runtimev1.ReasonCode_DESKTOP_EXECUTABLE_TRUST_FAILED,
		runtimev1.ReasonCode_PROTECTED_ORIGIN_ROLE_MISMATCH,
		runtimev1.ReasonCode_PROTECTED_LOCAL_RUNTIME_PRINCIPAL_REQUIRED:
		return codes.PermissionDenied
	case runtimev1.ReasonCode_DESKTOP_PROCESS_VERIFICATION_UNAVAILABLE:
		return codes.Unauthenticated
	case runtimev1.ReasonCode_PROTECTED_LOCAL_BOOT_EPOCH_MISMATCH:
		return codes.FailedPrecondition
	case runtimev1.ReasonCode_PROTECTED_LOCAL_LEDGER_ROLLBACK_DETECTED:
		return codes.DataLoss
	default:
		return codes.Unavailable
	}
}
