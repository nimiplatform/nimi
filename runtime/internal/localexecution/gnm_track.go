package localexecution

import (
	"context"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

// GNMTrackResult carries the validated portable motion file and its summary.
type GNMTrackResult struct {
	JSON                     []byte
	FrameCount, TrackedCount uint32
	DurationMs               int64
}

type GNMTrackExecutionHost interface {
	ExecuteGNMTrack(context.Context, *capabilitydriver.GNMTrackPlan, func() error) (GNMTrackResult, error)
}
