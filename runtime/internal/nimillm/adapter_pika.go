package nimillm

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

const pikaQueryPath = "/v1/media/jobs/{task_id}"

type pikaJob struct {
	ID        string   `json:"id"`
	Status    string   `json:"status"`
	DeletedAt *float64 `json:"deleted_at"`
	Output    *struct {
		MediaType string `json:"media_type"`
		Video     *struct {
			URL string `json:"url"`
		} `json:"video"`
	} `json:"output"`
	Error *struct {
		Code string `json:"code"`
	} `json:"error"`
	Usage *struct {
		Input         *int64   `json:"input_tokens"`
		Output        *int64   `json:"output_tokens"`
		VideoOutput   *int64   `json:"video_output_tokens"`
		OutputSeconds *float64 `json:"output_seconds"`
	} `json:"usage"`
	Billing *struct {
		State  string `json:"state"`
		Charge *int64 `json:"charge_micro_usd"`
	} `json:"billing"`
}

func validPikaTaskID(id string) bool {
	return id != "" && len(id) <= 128 && strings.IndexFunc(id, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_')
	}) < 0
}
func pikaOutputInvalid() error {
	return grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
}
func pikaJobStatus(status string) bool {
	switch status {
	case "queued", "running", "completed", "failed", "cancelled":
		return true
	default:
		return false
	}
}

// Acknowledged intent and confirmed cancellation remain different outcomes.
func cancelPikaTask(ctx context.Context, id string, cfg MediaAdapterConfig) (ProviderTaskCleanupOutcome, error) {
	if !validPikaTaskID(id) {
		return ProviderTaskCleanupFailed, pikaOutputInvalid()
	}
	b, err := nativeMediaBackend(ctx, cfg, "pika")
	if err != nil {
		return ProviderTaskCleanupFailed, err
	}
	defer b.client.CloseIdleConnections()
	response, err := sendNativeMediaRequest(ctx, b, http.MethodPost, ResolveTaskQueryPath(pikaQueryPath, id)+"/cancel", "application/json", nil)
	if err != nil {
		return ProviderTaskCleanupUnconfirmed, err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out struct {
		pikaJob
		CancellationStatus string `json:"cancellation_status"`
		Code               string `json:"code"`
	}
	data, err := readLimitedResponseBody(response.Body, 1<<20)
	if err != nil {
		return ProviderTaskCleanupUnconfirmed, err
	}
	decodeErr := json.Unmarshal(data, &out)
	if response.StatusCode == http.StatusConflict {
		return ProviderTaskCleanupNotCancelable, nil
	}
	if response.StatusCode != http.StatusOK && response.StatusCode != http.StatusAccepted {
		return ProviderTaskCleanupFailed, MapProviderHTTPError(response.StatusCode, nil)
	}
	if decodeErr != nil || out.ID != id || !pikaJobStatus(out.Status) {
		return ProviderTaskCleanupUnconfirmed, pikaOutputInvalid()
	}
	if response.StatusCode == http.StatusOK && out.Status == "cancelled" && out.CancellationStatus == "cancelled" {
		return ProviderTaskCleanupCanceled, nil
	}
	return ProviderTaskCleanupUnconfirmed, nil
}
