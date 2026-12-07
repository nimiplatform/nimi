package nimillm

import (
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func validKlingTaskID(id string) bool {
	return id != "" && len(id) <= 128 && strings.IndexFunc(id, func(r rune) bool {
		return !(r >= '0' && r <= '9' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r == '-' || r == '_')
	}) < 0
}

func klingOutputInvalid() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}

func klingServiceError(code *int) error {
	if code == nil {
		return klingOutputInvalid()
	}
	if *code == 0 {
		return nil
	}
	status := http.StatusServiceUnavailable
	switch {
	case *code >= 1000 && *code <= 1004:
		status = http.StatusUnauthorized
	case *code == 1103:
		status = http.StatusForbidden
	case *code == 1100 || *code == 1302 || *code == 1303:
		status = http.StatusTooManyRequests
	case *code == 1101 || *code == 1102:
		status = http.StatusPaymentRequired
	case *code >= 1200 && *code <= 1203:
		status = http.StatusBadRequest
	case *code == 1300 || *code == 1301:
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_AI_CONTENT_FILTER_BLOCKED)
	}
	return MapProviderHTTPError(status, map[string]any{"code": *code})
}
