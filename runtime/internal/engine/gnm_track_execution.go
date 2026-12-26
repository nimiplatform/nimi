package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

var _ localexecution.GNMTrackExecutionHost = (*VisionExecutionHost)(nil)

func (h *VisionExecutionHost) ExecuteGNMTrack(ctx context.Context, plan *capabilitydriver.GNMTrackPlan, onStart func() error) (localexecution.GNMTrackResult, error) {
	if h == nil || h.manager == nil || plan == nil {
		return localexecution.GNMTrackResult{}, executionFailure(localexecution.FailureLoad, fmt.Errorf("face tracking requires a vision host and captured plan"))
	}
	payload, err := h.executeGNM(ctx, gnmWorkerPlan{
		expectedConsumer: GNMTrackConsumerID, consumer: plan.ProfileConsumerID, root: plan.ProfileRoot,
		digest: plan.ProfileDigest, bundleDigest: plan.DriverBundleDigest, protocol: plan.DriverProtocol,
		bindings: plan.Bindings, source: plan.Source, script: "track.py", filename: "motion.json", limit: capabilitydriver.GNMTrackMaxJSONBytes,
		args: []string{plan.GLRPath, plan.GLRMetadataPath, plan.GMRPath, plan.GMRMetadataPath, plan.HeadPath, plan.MapperPath, plan.MapperMetadataPath},
	}, onStart)
	if err != nil {
		return localexecution.GNMTrackResult{}, err
	}
	result, err := decodeGNMTrack(payload)
	if err != nil {
		return localexecution.GNMTrackResult{}, visionOutputError(err)
	}
	return result, nil
}

// A missing observation carries only its source time and status. RawMessage
// distinguishes absent measurements from explicit nulls on an untracked frame.
type gnmFrame struct {
	PTS                                                *int64
	Status                                             string
	Weights, HeadRotVec, LeftEyeRotVec, RightEyeRotVec json.RawMessage
}

func validGNMMeasurements(data json.RawMessage, count int) bool {
	var values []*float64
	if json.Unmarshal(data, &values) != nil || len(values) != count {
		return false
	}
	for _, value := range values {
		// encoding/json rejects non-finite numbers and float64 overflow.
		if value == nil || (count == 68 && (*value < 0 || *value > 1)) {
			return false
		}
	}
	return true
}

func decodeGNMTrack(payload []byte) (localexecution.GNMTrackResult, error) {
	var empty localexecution.GNMTrackResult
	var track struct {
		Version       int
		TimeBase      struct{ Num, Den int64 }
		DurationTicks int64
		Frames        []gnmFrame
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&track); err != nil {
		return empty, fmt.Errorf("decode face track: %w", err)
	}
	if decoder.Decode(new(any)) != io.EOF {
		return empty, fmt.Errorf("trailing face track data")
	}
	const maxExactInteger = 1<<53 - 1
	if track.Version != 1 || len(track.Frames) < 1 || len(track.Frames) > 300 ||
		track.TimeBase.Num < 1 || track.TimeBase.Den < 1 || track.TimeBase.Num > maxExactInteger || track.TimeBase.Den > maxExactInteger ||
		track.DurationTicks <= 0 || track.DurationTicks > maxExactInteger {
		return empty, fmt.Errorf("invalid face track timeline")
	}
	var tracked uint32
	var previous int64
	for i, frame := range track.Frames {
		if frame.PTS == nil || *frame.PTS < -maxExactInteger || *frame.PTS > maxExactInteger || (i > 0 && *frame.PTS <= previous) {
			return empty, fmt.Errorf("invalid source timestamp at frame %d", i)
		}
		previous = *frame.PTS
		switch frame.Status {
		case "untracked":
			if frame.Weights != nil || frame.HeadRotVec != nil || frame.LeftEyeRotVec != nil || frame.RightEyeRotVec != nil {
				return empty, fmt.Errorf("unexpected measurements at untracked frame %d", i)
			}
		case "tracked":
			if !validGNMMeasurements(frame.Weights, 68) || !validGNMMeasurements(frame.HeadRotVec, 3) ||
				!validGNMMeasurements(frame.LeftEyeRotVec, 3) || !validGNMMeasurements(frame.RightEyeRotVec, 3) {
				return empty, fmt.Errorf("invalid measurements at tracked frame %d", i)
			}
			tracked++
		default:
			return empty, fmt.Errorf("unknown face observation at frame %d", i)
		}
	}
	if tracked == 0 || previous-*track.Frames[0].PTS >= track.DurationTicks {
		return empty, fmt.Errorf("face track has no observations or omits its last frame duration")
	}
	milliseconds := math.Round(1000 * float64(track.DurationTicks) * float64(track.TimeBase.Num) / float64(track.TimeBase.Den))
	if milliseconds >= math.MaxInt64 {
		return empty, fmt.Errorf("face track duration is too large")
	}
	return localexecution.GNMTrackResult{JSON: payload, FrameCount: uint32(len(track.Frames)), TrackedCount: tracked, DurationMs: max(1, int64(milliseconds))}, nil
}
