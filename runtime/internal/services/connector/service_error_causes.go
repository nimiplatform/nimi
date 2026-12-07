package connector

import (
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func catalogModelNotFoundError(cause error) error {
	return grpcerr.WrapWithReasonCode(
		codes.NotFound,
		runtimev1.ReasonCode_AI_MODEL_NOT_FOUND,
		cause,
		grpcerr.ReasonOptions{Message: "catalog model was not found"},
	)
}

func connectorLimitExceededError(cause error) error {
	return grpcerr.WrapWithReasonCode(
		codes.ResourceExhausted,
		runtimev1.ReasonCode_AI_CONNECTOR_LIMIT_EXCEEDED,
		cause,
		grpcerr.ReasonOptions{Message: "connector limit was exceeded"},
	)
}
