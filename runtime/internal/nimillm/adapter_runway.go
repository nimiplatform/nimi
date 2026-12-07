package nimillm

import (
	"context"
	"net/http"
	"regexp"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const runwayAPIVersion = "2024-11-06"
const runwayQueryPath = "/v1/tasks/{task_id}"

var runwayTaskIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$`)

func runwayInvalidOutput() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}
func runwayRequestHeaders(extra map[string]string) map[string]string {
	headers := cloneMediaHeaders(extra)
	if headers == nil {
		headers = map[string]string{}
	}
	for name := range headers {
		if strings.EqualFold(name, "X-Runway-Version") {
			delete(headers, name)
		}
	}
	headers["X-Runway-Version"] = runwayAPIVersion
	return headers
}
func runwayBackend(ctx context.Context, cfg MediaAdapterConfig) (*Backend, error) {
	cfg.Headers = runwayRequestHeaders(cfg.Headers)
	return nativeMediaBackend(ctx, cfg, "runway")
}

// Runway explicitly says cancellation/deletion acknowledgment does not prove
// generation stopped or credits were refunded. A missing task is not proof.
func cancelRunwayTask(ctx context.Context, id string, cfg MediaAdapterConfig) (ProviderTaskCleanupOutcome, error) {
	if !runwayTaskIDPattern.MatchString(id) {
		return ProviderTaskCleanupFailed, runwayInvalidOutput()
	}
	b, err := runwayBackend(ctx, cfg)
	if err != nil {
		return ProviderTaskCleanupFailed, err
	}
	defer b.client.CloseIdleConnections()
	response, err := sendNativeMediaRequest(ctx, b, http.MethodDelete, ResolveTaskQueryPath(runwayQueryPath, id), "application/json", nil)
	if err != nil {
		return ProviderTaskCleanupUnconfirmed, err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	if response.StatusCode == http.StatusNoContent || response.StatusCode == http.StatusNotFound {
		return ProviderTaskCleanupUnconfirmed, nil
	}
	return ProviderTaskCleanupFailed, MapProviderHTTPError(response.StatusCode, nil)
}
