package runtimeagent

import (
	"context"
	"fmt"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	cognitionservice "github.com/nimiplatform/nimi/runtime/internal/services/cognition"
)

// @nimi-authority: rule.nimi.runtime.agent-service.r060
// @nimi-authority: rule.nimi.cognition.runtime-bridge.r016
type sourceCognitionBridge interface {
	BuildAgentSource(context.Context, string, string, string, string, string, []cognitionservice.AgentSourceUnit, []cognitionservice.AgentSourceOmission, cognitionservice.AgentSourceBuild) error
	InvalidateAgentSourceIndex(context.Context, string, string, string) error
	IngestAgentSource(context.Context, string, string, string, string, string, []cognitionservice.AgentSourceUnit, []cognitionservice.AgentSourceOmission) (cognitionservice.AgentSourceOutcome, error)
	SearchAgentSource(context.Context, string, string, string, string, cognitionservice.AgentSourceQuery) (cognitionservice.AgentSourceOutcome, error)
	InspectAgentSource(context.Context, string, string, string) (cognitionservice.AgentSourceOutcome, error)
	DeleteAgentSource(context.Context, string, string, string) (cognitionservice.AgentSourceOutcome, error)
}

func validateSourceCognitionOutcomeBinding(outcome cognitionservice.AgentSourceOutcome, scopeID, snapshotIdentity string) error {
	if outcome.ScopeID != scopeID || outcome.SnapshotIdentity != snapshotIdentity {
		return fmt.Errorf("source Cognition outcome binding mismatch")
	}
	return nil
}

func validateSourceCognitionGenerationBinding(outcome cognitionservice.AgentSourceOutcome, binding localAgentSourcePartitionBindingV1) error {
	if outcome.Generation == 0 || outcome.PartitionIdentity != binding.PartitionHash || outcome.UnitCount != binding.UnitCount || outcome.OmissionCount != binding.OmissionCount {
		return fmt.Errorf("source Cognition generation partition binding mismatch")
	}
	return nil
}

func (s *Service) invalidateSourceCognitionIndexes(ctx context.Context, accountID string) {
	if s.sourceCognitionBridge == nil {
		return
	}
	s.mu.RLock()
	snapshots := make(map[string]string)
	for ref, entry := range s.agents {
		if entry != nil && entry.Agent.GetOwnerUserId() == accountID {
			if hash := entry.Agent.GetSourceContextStatus().GetSnapshotHash(); hash != "" {
				snapshots[ref] = hash
			}
		}
	}
	s.mu.RUnlock()
	for ref, hash := range snapshots {
		if err := s.sourceCognitionBridge.InvalidateAgentSourceIndex(ctx, accountID, sourceCognitionScopeID(ref), hash); err != nil && s.logger != nil {
			s.logger.Warn("source Cognition index invalidation failed", "error", err)
		}
	}
}

// A zero build generation checks or repairs text only. A semantic request
// supplies the precise generation it inspected, never a standing instruction
// to build the next generation.
type sourceCognitionWork struct {
	accountID, localAgentRef, snapshotHash string
	repairText                             bool
	build                                  cognitionservice.AgentSourceBuild
}

// @nimi-authority: rule.nimi.runtime.agent-service.r060
func (s *Service) scheduleSourceCognitionRebuild(work sourceCognitionWork) {
	jobKey := fmt.Sprintf("%s\x00%s\x00%s\x00%d", work.accountID, work.localAgentRef, work.snapshotHash, work.build.Generation)
	s.sourceCognitionLifecycleMu.Lock()
	if s.isClosed() || s.sourceCognitionJobs[jobKey] {
		s.sourceCognitionLifecycleMu.Unlock()
		return
	}
	if s.sourceCognitionJobs == nil {
		s.sourceCognitionJobs = make(map[string]bool)
	}
	s.sourceCognitionJobs[jobKey] = true
	s.sourceCognitionWG.Add(1)
	lifecycleCtx := s.sourceCognitionLifecycleCtx
	if lifecycleCtx == nil {
		lifecycleCtx = context.Background()
	}
	s.sourceCognitionLifecycleMu.Unlock()
	go func() {
		defer func() {
			s.sourceCognitionLifecycleMu.Lock()
			delete(s.sourceCognitionJobs, jobKey)
			s.sourceCognitionLifecycleMu.Unlock()
			s.sourceCognitionWG.Done()
		}()
		ctx, cancel := context.WithTimeout(lifecycleCtx, 5*time.Minute)
		defer cancel()
		if err := s.rebuildSourceCognition(ctx, work); err != nil && s.logger != nil {
			s.logger.Warn("source Cognition snapshot replay did not complete", "error", err)
		}
	}()
}

func (s *Service) rebuildSourceCognition(ctx context.Context, work sourceCognitionWork) error {
	if !work.repairText && work.build.Generation == 0 {
		scopeID := sourceCognitionScopeID(work.localAgentRef)
		outcome, inspectErr := s.sourceCognitionBridge.InspectAgentSource(ctx, work.accountID, scopeID, work.snapshotHash)
		view, found := s.turnSourceView(work.localAgentRef)
		if found && view.SnapshotHash == work.snapshotHash && inspectErr == nil && validateSourceCognitionOutcomeBinding(outcome, scopeID, work.snapshotHash) == nil &&
			validateSourceCognitionGenerationBinding(outcome, view.Partition) == nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	if s.publicChatSourceSnapshotResolve == nil {
		return fmt.Errorf("source Cognition snapshot owner is unavailable")
	}
	snapshot, found, err := s.publicChatSourceSnapshotResolve(ctx, work.localAgentRef)
	if err != nil {
		return err
	}
	if !found || snapshot.SnapshotHash != work.snapshotHash {
		return fmt.Errorf("source Cognition rebuild snapshot is absent or changed")
	}
	partition, err := projectLocalAgentSourcePartitionV1(snapshot)
	if err != nil {
		return err
	}
	if partition.PartitionHash != snapshot.Partition.PartitionHash || uint32(len(partition.CognitionUnits)) != snapshot.Partition.UnitCount || uint32(len(partition.Omissions)) != snapshot.Partition.OmissionCount {
		return fmt.Errorf("source Cognition rebuild partition binding changed")
	}
	return s.writeSourceCognitionWhileAgentActive(ctx, work, snapshot, partition)
}

func (s *Service) SetSourceCognitionBridge(bridge sourceCognitionBridge) {
	if s != nil {
		s.sourceCognitionBridge = bridge
		if bridge == nil {
			return
		}
		terminationReasons := make(map[string]memoryv1.DeleteReason)
		if s.cognitionMemoryTermination != nil {
			if states, err := s.cognitionMemoryTermination.AgentTerminationStates(context.Background()); err == nil {
				for _, state := range states {
					terminationReasons[state.LocalAgentRef] = state.Reason
				}
			}
		}
		s.mu.RLock()
		var checks []sourceCognitionWork
		var terminationResumes []*runtimev1.AgentRequestContext
		for _, entry := range s.agents {
			if entry != nil && entry.Agent != nil {
				if s.agentDurableTerminationFenced(entry.Agent.GetLocalAgentRef()) {
					if terminationReasons[entry.Agent.GetLocalAgentRef()] != memoryv1.DeleteReasonAgentTermination {
						continue
					}
					terminationResumes = append(terminationResumes, &runtimev1.AgentRequestContext{
						OwnerUserId: entry.Agent.GetOwnerUserId(), RuntimeSourceRef: entry.Agent.GetRuntimeSourceRef(), LocalAgentRef: entry.Agent.GetLocalAgentRef(),
					})
					continue
				}
				if entry.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE && !s.accountTerminationFencedLocked(entry.Agent.GetOwnerUserId()) {
					checks = append(checks, sourceCognitionWork{accountID: entry.Agent.GetOwnerUserId(), localAgentRef: entry.Agent.GetLocalAgentRef(), snapshotHash: entry.Agent.GetSourceContextStatus().GetSnapshotHash()})
				}
			}
		}
		s.mu.RUnlock()
		for _, requestContext := range terminationResumes {
			if _, err := s.TerminateAgent(context.Background(), &runtimev1.TerminateAgentRequest{Context: requestContext, Reason: "resume durable LocalAgent termination"}); err != nil && s.logger != nil {
				s.logger.Warn("durable LocalAgent termination remains pending", "local_agent_ref", requestContext.GetLocalAgentRef(), "error", err)
			}
		}
		if err := s.ResumeRealmAccountTerminations(context.Background()); err != nil {
			if s.logger != nil {
				s.logger.Warn("durable Realm Account termination remains pending", "error", err)
			}
			s.scheduleRealmAccountTerminationRetry()
		}
		for _, check := range checks {
			s.scheduleSourceCognitionRebuild(check)
		}
	}
}

func sourceCognitionScopeID(localAgentRef string) string {
	return "agent_source_" + sha256HexBytes([]byte("nimi.runtime.agent-source-scope/v1\x00"+localAgentRef))
}

func cognitionUnitsFromPartition(partition localAgentSourcePartitionV1) []cognitionservice.AgentSourceUnit {
	result := make([]cognitionservice.AgentSourceUnit, 0, len(partition.CognitionUnits))
	for _, unit := range partition.CognitionUnits {
		result = append(result, cognitionservice.AgentSourceUnit{UnitID: unit.StableID, Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: cognitionservice.AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: append([]string{}, unit.ProvenanceRefs...), Priority: unit.Priority})
	}
	return result
}

func cognitionOmissionsFromPartition(partition localAgentSourcePartitionV1) []cognitionservice.AgentSourceOmission {
	result := make([]cognitionservice.AgentSourceOmission, 0, len(partition.Omissions))
	for _, omission := range partition.Omissions {
		result = append(result, cognitionservice.AgentSourceOmission{
			UnitID: omission.StableID, Category: omission.Category, SourcePath: omission.SourcePath,
			SourceRef:      cognitionservice.AgentSourceRef{Kind: omission.SourceRef.Kind, WorldID: omission.SourceRef.WorldID, RefID: omission.SourceRef.RefID, SchemaVersion: omission.SourceRef.SchemaVersion, ContentHash: omission.SourceRef.ContentHash},
			OmissionReason: omission.OmissionReason,
			ProvenanceRefs: append([]string{}, omission.ProvenanceRefs...),
		})
	}
	return result
}

func (s *Service) writeSourceCognitionWhileAgentActive(ctx context.Context, work sourceCognitionWork, snapshot localAgentSourceSnapshotV2, partition localAgentSourcePartitionV1) error {
	scopeID := sourceCognitionScopeID(work.localAgentRef)
	units, omissions := cognitionUnitsFromPartition(partition), cognitionOmissionsFromPartition(partition)
	s.mu.RLock()
	defer s.mu.RUnlock()
	entry := s.agents[work.localAgentRef]
	if s.isClosed() || s.accountTerminationFencedLocked(work.accountID) || s.agentDurableTerminationFenced(work.localAgentRef) || entry == nil || entry.Agent == nil || entry.Agent.GetOwnerUserId() != work.accountID ||
		entry.Agent.GetLocalAgentRef() != work.localAgentRef || entry.Agent.GetLifecycleStatus() != runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE ||
		entry.Agent.GetSourceContextStatus().GetSnapshotHash() != work.snapshotHash {
		return fmt.Errorf("source Cognition ingest LocalAgent binding is no longer active")
	}
	if work.build.Generation != 0 {
		return s.sourceCognitionBridge.BuildAgentSource(ctx, work.accountID, work.localAgentRef, scopeID, work.snapshotHash, partition.PartitionHash, units, omissions, work.build)
	}
	outcome, err := s.sourceCognitionBridge.IngestAgentSource(ctx, work.accountID, work.localAgentRef, scopeID, work.snapshotHash, partition.PartitionHash, units, omissions)
	if err != nil {
		return fmt.Errorf("ingest source Cognition text: %w", err)
	}
	if err := validateSourceCognitionOutcomeBinding(outcome, scopeID, work.snapshotHash); err != nil {
		return err
	}
	if err := validateSourceCognitionGenerationBinding(outcome, snapshot.Partition); err != nil {
		return err
	}
	if outcome.Status != "unconfigured" && outcome.Status != "unavailable" {
		return fmt.Errorf("unexpected source Cognition text ingestion status %q", outcome.Status)
	}
	return nil
}

func (s *Service) ingestPreparedSourceCognition(ctx context.Context, accountID string, prepared *preparedRealmSourceMaterializationProductV3) error {
	if s == nil || s.sourceCognitionBridge == nil || prepared == nil {
		return nil
	}
	work := sourceCognitionWork{accountID: accountID, localAgentRef: prepared.localAgentRef, snapshotHash: prepared.snapshot.SnapshotHash}
	return s.writeSourceCognitionWhileAgentActive(ctx, work, prepared.snapshot, prepared.partition)
}
