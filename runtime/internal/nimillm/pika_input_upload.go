package nimillm

import (
	"context"
	"net/http"
	"net/url"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

// PikaInputUpload is private Job custody. The temporary signed PUT URL and its
// headers are never persisted or exposed to the App, and PUT is never replayed.
type PikaInputUpload struct {
	ContentIndex int    `json:"content_index"`
	URL          string `json:"url"`
	PutComplete  bool   `json:"put_complete"`
}

func ValidatePikaInputUpload(upload PikaInputUpload) error {
	if upload.ContentIndex < 0 || len(upload.URL) > 8192 || !validNativeVideoArtifactURL(upload.URL) {
		return pikaOutputInvalid()
	}
	return nil
}

// The provider deletes an upload by permanent locator. Persist the object's
// path and provider origin, never a bearer URL or signed query.
func PikaStagingReceipt(upload PikaInputUpload) (StagedInputRecord, error) {
	if err := ValidatePikaInputUpload(upload); err != nil {
		return StagedInputRecord{}, err
	}
	u, err := url.Parse(upload.URL)
	if err != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Path == "" {
		return StagedInputRecord{}, pikaOutputInvalid()
	}
	return StagedInputRecord{Mode: "provider_upload", ProviderOrigin: u.Scheme + "://" + u.Host, StagingID: strings.TrimPrefix(u.EscapedPath(), "/"), ContentIndex: upload.ContentIndex, PutComplete: upload.PutComplete}, nil
}

func (r StagedInputRecord) PikaUpload() PikaInputUpload {
	return PikaInputUpload{ContentIndex: r.ContentIndex, URL: r.ProviderOrigin + "/" + r.StagingID, PutComplete: r.PutComplete}
}

func pikaUnconfirmedInputs(count int) InputCleanupResult {
	return InputCleanupResult{State: "unconfirmed", Unconfirmed: count, ReasonCode: runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED}
}

func CleanupPikaInputs(ctx context.Context, cfg MediaAdapterConfig, uploads []PikaInputUpload) InputCleanupResult {
	if len(uploads) == 0 {
		return InputCleanupResult{State: "not_required", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}
	}
	b, err := nativeMediaBackend(ctx, cfg, "pika")
	if err != nil {
		return pikaUnconfirmedInputs(len(uploads))
	}
	defer b.client.CloseIdleConnections()
	result := InputCleanupResult{State: "deleted", ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}
	for _, item := range uploads {
		if ValidatePikaInputUpload(item) != nil || !item.PutComplete {
			result.Unconfirmed++
			continue
		}
		// The URL is a private upload receipt, not an arbitrary App URL. The API
		// itself verifies this org owns it; no credential is sent to that URL.
		response, err := sendNativeMediaRequest(ctx, b, http.MethodDelete, "/v1/media/uploads?url="+url.QueryEscape(item.URL), "application/json", nil)
		if err != nil {
			result.Unconfirmed++
			continue
		}
		_ = response.Body.Close()
		switch response.StatusCode {
		case http.StatusNoContent:
			result.Deleted++
		case http.StatusNotFound:
			result.Absent++
		default:
			result.Failed++
		}
	}
	if result.Unconfirmed > 0 {
		result.State = "unconfirmed"
		result.ReasonCode = runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED
	} else if result.Failed > 0 {
		result.State = "failed"
		result.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
	}
	return result
}

func pikaCapturedInputError() error {
	return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
}

// Cleanup may observe terminality without requiring a playable output. It
// neither cancels the original job nor changes the Runtime terminal result.
func PikaOriginalTaskTerminal(ctx context.Context, cfg MediaAdapterConfig, receipt *AsyncTaskReceipt) (bool, error) {
	if receipt == nil || receipt.DialectID != DialectPikaVideo || !validPikaTaskID(receipt.TaskID) || ValidateAsyncTaskReceiptShape(receipt) != nil {
		return false, pikaOutputInvalid()
	}
	b, err := nativeMediaBackend(ctx, cfg, "pika")
	if err != nil {
		return false, err
	}
	defer b.client.CloseIdleConnections()
	response, err := nativeMediaJSONRequest(ctx, b, http.MethodGet, ResolveTaskQueryPath(pikaQueryPath, receipt.TaskID), nil)
	if err != nil {
		return false, err
	}
	defer func(cleanup func() error) { _ = cleanup() }(response.Body.Close)
	var out pikaJob
	if err := DecodeResponseJSON(response, &out); err != nil {
		return false, err
	}
	if out.ID != receipt.TaskID || !pikaJobStatus(out.Status) {
		return false, pikaOutputInvalid()
	}
	return out.Status == "completed" || out.Status == "failed" || out.Status == "cancelled", nil
}
