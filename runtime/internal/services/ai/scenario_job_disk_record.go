package ai

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"google.golang.org/protobuf/encoding/protojson"
)

func scenarioJobDiskRecordFor(jobID string, record *scenarioJobRecord, validate bool) (scenarioJobDiskRecord, error) {
	return scenarioJobDiskRecordForWithRegistry(defaultScenarioJobRouteRegistry(), jobID, record, validate)
}

func scenarioJobDiskRecordForWithRegistry(registry *scenarioJobRouteRegistry, jobID string, record *scenarioJobRecord, validate bool) (scenarioJobDiskRecord, error) {
	if registry == nil {
		registry = defaultScenarioJobRouteRegistry()
	}
	if record == nil || record.job == nil {
		return scenarioJobDiskRecord{}, fmt.Errorf("scenario job %q has no record", jobID)
	}
	if validate {
		if err := validateInputCleanupRecord(record); err != nil {
			return scenarioJobDiskRecord{}, err
		}
		if record.publicEvicted && !isTerminalScenarioJobStatus(record.job.GetStatus()) {
			return scenarioJobDiskRecord{}, fmt.Errorf("nonterminal Job cannot have terminal public eviction")
		}
		if err := validatePersistedNativeReceiptWithRegistry(registry, record); err != nil {
			return scenarioJobDiskRecord{}, err
		}
		if err := validatePersistedScenarioJobWithRegistry(registry, record.job, record.createdAt, record.updatedAt, record.terminalAt); err != nil {
			return scenarioJobDiskRecord{}, fmt.Errorf("scenario job %q public record: %w", jobID, err)
		}
		if err := validateScenarioJobPayloadWithRegistry(registry, record); err != nil {
			return scenarioJobDiskRecord{}, fmt.Errorf("scenario job %q captured inputs: %w", jobID, err)
		}
		if err := validateScenarioJobTerminalResults(record); err != nil {
			return scenarioJobDiskRecord{}, fmt.Errorf("scenario job %q terminal result: %w", jobID, err)
		}
		if err := validateLocalAppMusicSubmission(record.musicSubmission, record.localAppOwner, record.job, record.cloudAssembly); err != nil {
			return scenarioJobDiskRecord{}, err
		}
	}
	raw, err := (protojson.MarshalOptions{UseProtoNames: true}).Marshal(record.job)
	if err != nil {
		return scenarioJobDiskRecord{}, err
	}
	var voiceAssetRaw json.RawMessage
	if record.voiceAsset != nil {
		voiceAssetRaw, err = (protojson.MarshalOptions{UseProtoNames: true}).Marshal(record.voiceAsset)
		if err != nil {
			return scenarioJobDiskRecord{}, fmt.Errorf("marshal scenario job %q terminal VoiceAsset: %w", jobID, err)
		}
	}
	var voiceReferenceRaw json.RawMessage
	if record.voiceReference != nil {
		voiceReferenceRaw, err = (protojson.MarshalOptions{UseProtoNames: true}).Marshal(record.voiceReference)
		if err != nil {
			return scenarioJobDiskRecord{}, fmt.Errorf("marshal scenario job %q terminal VoiceReference: %w", jobID, err)
		}
	}
	var visionRaw json.RawMessage
	if record.visionLocate != nil {
		visionRaw, err = (protojson.MarshalOptions{UseProtoNames: true}).Marshal(record.visionLocate)
		if err != nil {
			return scenarioJobDiskRecord{}, fmt.Errorf("marshal scenario job %q Locate result: %w", jobID, err)
		}
	}
	receipt := record.nativeReceipt
	if record.nativeReceiptPending {
		receipt = nil
	}
	diskRow := scenarioJobDiskRecord{
		InputCleanup:          cloneInputCleanup(record.inputCleanup),
		StagedInputs:          append([]nimillm.StagedInputRecord(nil), record.stagedInputs...),
		PublicEvicted:         record.publicEvicted,
		DispatchPossible:      cloneScenarioDispatch(record.dispatchPossible),
		NativeReceipt:         receipt,
		NativeResult:          record.nativeResult,
		InputBodyArtifactIDs:  append([]string(nil), record.inputBodyArtifactIDs...),
		OutputBodyArtifactIDs: append([]string(nil), record.outputBodyArtifactIDs...),
		ResultCandidate:       cloneScenarioResultCandidate(record.resultCandidate),
		Payload:               cloneEmbeddingPayload(record.payload),
		Job:                   raw,
		Owner:                 cloneLocalAppJobOwner(record.localAppOwner),
		VoiceAsset:            voiceAssetRaw,
		VoiceReference:        voiceReferenceRaw,
		MusicSubmission:       cloneLocalAppMusicSubmission(record.musicSubmission),
		VisionLocate:          visionRaw,
		CreatedAt:             record.createdAt,
		UpdatedAt:             record.updatedAt,
		TerminalAt:            record.terminalAt,
	}
	if err := registry.encodeDiskCaptures(jobID, record, &diskRow); err != nil {
		return scenarioJobDiskRecord{}, err
	}
	return diskRow, nil
}

func scenarioJobDiskPendingCustodyFor(jobID string, pending scenarioPendingCloudCustody) (scenarioJobDiskPendingCustody, error) {
	if pending.jobID != jobID || strings.TrimSpace(pending.ref) == "" || pending.capturedAt.IsZero() {
		return scenarioJobDiskPendingCustody{}, fmt.Errorf("pending credential custody for scenario job %q is invalid", jobID)
	}
	if err := connector.ValidateCredentialCustodyRefForJob(pending.ref, jobID); err != nil {
		return scenarioJobDiskPendingCustody{}, fmt.Errorf("pending credential custody for scenario job %q: %w", jobID, err)
	}
	return scenarioJobDiskPendingCustody{JobID: jobID, Ref: pending.ref, CapturedAt: pending.capturedAt}, nil
}
