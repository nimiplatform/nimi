package cognition

import (
	"context"
	"errors"
	"time"

	nimicognition "github.com/nimiplatform/nimi/nimi-cognition/cognition"
)

type AgentSourceUnitBinding = nimicognition.RuntimeSourceUnitBinding

type AgentSourceSelection struct {
	SourceRef AgentSourceRef
	Basis     string
	Term      string
	Units     []AgentSourceUnitBinding
}

type AgentSourceQuery struct {
	Text              string
	PartitionIdentity string
	UnitCount         uint32
	OmissionCount     uint32
	ExactSourceRefs   []AgentSourceSelection
	Limit             int
}

// Index reads share this budget. Embedding is an existing Runtime AI Job
// with its own execution deadline; model loading is not an index read.
const agentSourceIndexReadBudget = 750 * time.Millisecond

func AgentSourceUnitContentHash(unit AgentSourceUnit) string {
	return nimicognition.RuntimeSourceUnitContentHash(nimicognition.RuntimeSourceUnit{UnitID: unit.UnitID, Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: nimicognition.RuntimeSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: unit.ProvenanceRefs, Priority: unit.Priority})
}

func projectAgentSourceUnit(unit nimicognition.RuntimeSourceUnit) AgentSourceUnit {
	return AgentSourceUnit{UnitID: unit.UnitID, Category: unit.Category, SourcePath: unit.SourcePath, SourceRef: AgentSourceRef{Kind: unit.SourceRef.Kind, WorldID: unit.SourceRef.WorldID, RefID: unit.SourceRef.RefID, SchemaVersion: unit.SourceRef.SchemaVersion, ContentHash: unit.SourceRef.ContentHash}, Text: unit.Text, ProvenanceRefs: append([]string{}, unit.ProvenanceRefs...), Priority: unit.Priority, Score: unit.Score, HasSemanticScore: unit.HasSemanticScore, SelectionBasis: unit.SelectionBasis, MatchedTerm: unit.MatchedTerm}
}

// @nimi-authority: rule.nimi.cognition.runtime-bridge.r013
// @nimi-authority: rule.nimi.cognition.runtime-bridge.r015
func (s *Service) SearchAgentSource(ctx context.Context, accountID, localAgentRef, scopeID, snapshotIdentity string, query AgentSourceQuery) (AgentSourceOutcome, error) {
	if query.Limit <= 0 || query.Limit > 12 {
		return AgentSourceOutcome{}, errors.New("cognition service: source query limit is invalid")
	}
	if s == nil || s.sourceBridge == nil {
		out := AgentSourceOutcome{Status: "unavailable", ScopeID: scopeID, SnapshotIdentity: snapshotIdentity}
		if len(query.ExactSourceRefs) > 0 {
			out.ExactStatus = "unavailable"
		}
		return out, nil
	}
	budget := agentSourceIndexReadBudget
	if deadline, ok := ctx.Deadline(); ok {
		budget = min(budget, time.Until(deadline))
	}
	var exactReserve time.Duration
	if len(query.ExactSourceRefs) > 0 {
		exactReserve = budget / 3
	}
	start := time.Now()
	indexCtx, cancelIndex := context.WithTimeout(ctx, budget-exactReserve)
	auth := agentSourceAuthorization(accountID, scopeID, nimicognition.RuntimeAuthorizationActionSearchAgentSource, nimicognition.RuntimeBridgeOperationSearchAgentSource)
	state, err := s.sourceBridge.InspectAgentSource(indexCtx, auth, scopeID, snapshotIdentity)
	remaining := budget - time.Since(start)
	inspectTimeout := errors.Is(indexCtx.Err(), context.DeadlineExceeded)
	cancelIndex()
	if ctx.Err() != nil {
		return AgentSourceOutcome{}, ctx.Err()
	}
	corruptVector := nimicognition.IsRuntimeSourceVectorCorrupt(err)
	if err != nil && (len(query.ExactSourceRefs) == 0 || !(corruptVector || inspectTimeout)) {
		return AgentSourceOutcome{}, err
	}
	if remaining <= 0 {
		return AgentSourceOutcome{}, context.DeadlineExceeded
	}

	semantic := projectAgentSourceOutcome(state)
	if err != nil {
		semantic.Status = "failure"
		if inspectTimeout {
			semantic.Status = "timeout"
		}
	}
	if err == nil && (state.PartitionIdentity != query.PartitionIdentity || state.UnitCount != query.UnitCount || state.OmissionCount != query.OmissionCount) {
		return AgentSourceOutcome{}, errors.New("cognition service: source query partition changed")
	}
	var execution AgentSourceEmbeddingExecution
	if err == nil && state.Status != "building" && query.Text != "" {
		executor := s.agentSourceExecutor()
		space := executor.space(ctx, accountID)
		switch {
		case space.Status != "ready":
			semantic.Status = space.Status
		case state.Status != "ready" || state.EmbeddingIdentity != space.Identity || state.EmbeddingDimension != space.Dimension:
			semantic.Build = AgentSourceBuild{Generation: state.Generation, Space: space}
			if state.Status != "failure" {
				semantic.Status = "unavailable"
			}
		default:
			// Capture pins the checked space before any provider dispatch.
			var executionErr error
			execution, executionErr = executor.Execute(ctx, accountID, localAgentRef, []string{query.Text}, "retrieval-query", space.Identity)
			semantic.Status = normalizeAgentSourceEmbeddingStatus(execution.Status)
			if semantic.Status == "ready" {
				if executionErr != nil || execution.Identity != space.Identity || execution.Dimension != space.Dimension || len(execution.Vectors) != 1 {
					semantic.Status = "failure"
				} else if executor.space(ctx, accountID) != space {
					semantic.Status = "unavailable"
				}
			}
			if executionErr != nil && s.logger != nil {
				s.logger.Warn("source Cognition query embedding did not reach ready", "status", semantic.Status, "error", executionErr)
			}
		}
	} else if state.Status == "ready" {
		semantic.Status = "not_requested"
	}
	if ctx.Err() != nil {
		return AgentSourceOutcome{}, ctx.Err()
	}

	// Both semantic lookup and exact body read use the remaining index budget.
	// Read exact bodies after model I/O so unavailable semantics cannot return
	// a body whose source was deleted while the embedding was in flight.
	indexCtx, cancelIndex = context.WithTimeout(ctx, remaining)
	defer cancelIndex()
	if semantic.Status == "ready" {
		auth = agentSourceAuthorization(accountID, scopeID, nimicognition.RuntimeAuthorizationActionSearchAgentSource, nimicognition.RuntimeBridgeOperationSearchAgentSource)
		searchCtx, cancelSearch := context.WithTimeout(indexCtx, remaining-exactReserve)
		out, searchErr := s.sourceBridge.SearchAgentSource(searchCtx, auth, scopeID, snapshotIdentity, execution.Identity, query.Text, execution.Vectors[0], query.Limit)
		searchTimeout := errors.Is(searchCtx.Err(), context.DeadlineExceeded)
		cancelSearch()
		if searchErr != nil {
			if len(query.ExactSourceRefs) == 0 {
				return AgentSourceOutcome{}, searchErr
			}
			semantic.Status = "failure"
			if searchTimeout {
				semantic.Status = "timeout"
			}
		} else if state.Generation != out.Generation {
			semantic = projectAgentSourceOutcome(out)
			semantic.Status = "unavailable"
		} else {
			semantic = projectAgentSourceOutcome(out)
			for _, unit := range out.Units {
				semantic.Units = append(semantic.Units, projectAgentSourceUnit(unit))
			}
		}
	}
	if len(query.ExactSourceRefs) == 0 {
		return semantic, nil
	}
	selections := make([]nimicognition.RuntimeSourceSelection, 0, len(query.ExactSourceRefs))
	for _, selection := range query.ExactSourceRefs {
		ref := selection.SourceRef
		selections = append(selections, nimicognition.RuntimeSourceSelection{SourceRef: nimicognition.RuntimeSourceRef{Kind: ref.Kind, WorldID: ref.WorldID, RefID: ref.RefID, SchemaVersion: ref.SchemaVersion, ContentHash: ref.ContentHash}, Basis: selection.Basis, Term: selection.Term, Units: append([]nimicognition.RuntimeSourceUnitBinding{}, selection.Units...)})
	}
	auth = agentSourceAuthorization(accountID, scopeID, nimicognition.RuntimeAuthorizationActionSearchAgentSource, nimicognition.RuntimeBridgeOperationSearchAgentSource)
	out, err := s.sourceBridge.ReadAgentSourceReferences(indexCtx, auth, nimicognition.RuntimeSourceReferenceRead{ScopeID: scopeID, SnapshotIdentity: snapshotIdentity, PartitionIdentity: query.PartitionIdentity, UnitCount: query.UnitCount, OmissionCount: query.OmissionCount, Selections: selections, Limit: query.Limit})
	if err != nil {
		return AgentSourceOutcome{}, err
	}
	exact := projectAgentSourceOutcome(out)
	for _, unit := range out.Units {
		exact.Units = append(exact.Units, projectAgentSourceUnit(unit))
	}
	result := exact
	result.Status = semantic.Status
	if state.Generation == 0 {
		// A corrupt vector cannot be scored. The independent exact read
		// establishes the current binding for a fresh snapshot projection.
		if corruptVector && query.Text != "" {
			if space := s.agentSourceExecutor().space(ctx, accountID); space.Status == "ready" {
				result.Build = AgentSourceBuild{Generation: exact.Generation, Space: space}
			}
		}
		return result, nil
	}
	if semantic.Generation != exact.Generation {
		// The body is current, but the earlier semantic result belongs to a
		// different generation. Keep the exact read without its old scores.
		result.Status = "unavailable"
		return result, nil
	}
	result.Build = semantic.Build
	result.GenerationStatus = semantic.GenerationStatus
	result.Generation = semantic.Generation
	if semantic.ScopeID != exact.ScopeID || semantic.SnapshotIdentity != exact.SnapshotIdentity || semantic.PartitionIdentity != exact.PartitionIdentity || semantic.UnitCount != exact.UnitCount || semantic.OmissionCount != exact.OmissionCount {
		return AgentSourceOutcome{}, errors.New("cognition service: source query binding changed")
	}
	seen := make(map[string]int, len(result.Units))
	for index, unit := range result.Units {
		seen[unit.UnitID] = index
	}
	for _, unit := range semantic.Units {
		if index, duplicate := seen[unit.UnitID]; duplicate {
			if AgentSourceUnitContentHash(result.Units[index]) != AgentSourceUnitContentHash(unit) {
				return AgentSourceOutcome{}, errors.New("cognition service: source query content changed")
			}
			result.Units[index].Score = unit.Score
			result.Units[index].HasSemanticScore = unit.HasSemanticScore
			continue
		}
		if len(result.Units) < query.Limit {
			seen[unit.UnitID] = len(result.Units)
			result.Units = append(result.Units, unit)
		}
	}
	return result, nil
}
