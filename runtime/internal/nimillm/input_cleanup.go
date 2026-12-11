package nimillm

import (
	"context"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// InputCleanupResult records observed storage disposition, never inference
// cancellation or immediate physical erasure. It contains no provider locator.
type StagedInputRecord struct {
	ProviderOrigin        string `json:"provider_origin,omitempty"`
	Mode                  string `json:"mode"`
	ContentIndex          int    `json:"content_index"`
	StagingID             string `json:"staging_id"`
	SHA256                string `json:"sha256,omitempty"`
	ExpiresAt             string `json:"expires_at,omitempty"`
	PutComplete           bool   `json:"put_complete"`
	ProviderManagedExpiry bool   `json:"provider_managed_expiry,omitempty"`
}

type InputCleanupResult struct {
	Scope                                string `json:"scope,omitempty"`
	State                                string
	Deleted, Absent, Failed, Unconfirmed int
	ReasonCode                           runtimev1.ReasonCode
}

func (r InputCleanupResult) Outcome() ProviderTaskCleanupOutcome {
	if r.State == "deleted" || r.State == "not_required" {
		return ProviderTaskCleanupResourcesDeleted
	}
	if r.State == "failed" {
		return ProviderTaskCleanupFailed
	}
	return ProviderTaskCleanupUnconfirmed
}

type stagedInputRecorderKey struct{}

func WithStagedInputRecorder(ctx context.Context, recorder func(StagedInputRecord) error) context.Context {
	return context.WithValue(ctx, stagedInputRecorderKey{}, recorder)
}

func StagedInputRecorder(ctx context.Context) func(StagedInputRecord) error {
	recorder, _ := ctx.Value(stagedInputRecorderKey{}).(func(StagedInputRecord) error)
	return recorder
}
