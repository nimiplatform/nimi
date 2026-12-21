package runtimeagent

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	"github.com/oklog/ulid/v2"
	"google.golang.org/protobuf/proto"
)

func lifeEnabled(entry *agentEntry) bool {
	return entry != nil && entry.Agent.GetLifecycleStatus() == runtimev1.AgentLifecycleStatus_AGENT_LIFECYCLE_STATUS_ACTIVE && entry.Agent.GetAutonomy().GetEnabled() && autonomyMode(entry.Agent.GetAutonomy().GetConfig()) != runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_OFF
}

func lifePlanningInterval(entry *agentEntry) time.Duration {
	base := 2 * time.Hour
	switch autonomyMode(entry.Agent.GetAutonomy().GetConfig()) {
	case runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_HIGH:
		base = 30 * time.Minute
	case runtimev1.AgentAutonomyMode_AGENT_AUTONOMY_MODE_MEDIUM:
		base = time.Hour
	}
	if minimum := entry.Agent.GetAutonomy().GetConfig().GetMinPlanningInterval(); minimum != nil && minimum.AsDuration() > base {
		base = minimum.AsDuration()
	}
	return base
}

func lifeMinimumAttemptInterval(entry *agentEntry) time.Duration {
	minimum := entry.Agent.GetAutonomy().GetConfig().GetMinPlanningInterval()
	return max(30*time.Second, minimum.AsDuration())
}

func pacedLifePlanningInterval(entry *agentEntry, now time.Time) time.Duration {
	base := lifePlanningInterval(entry)
	autonomy := entry.Agent.GetAutonomy()
	budget := autonomy.GetConfig().GetDailyTokenBudget()
	if budget == 0 || autonomy.WindowStartedAt == nil {
		return base
	}
	end := autonomy.WindowStartedAt.AsTime().Add(24 * time.Hour)
	remaining := end.Sub(now)
	if remaining <= 0 {
		return base
	}
	estimate := max(entry.Life.LastPlanningTokens, int64(2048))
	slots := max((budget-autonomy.UsedTokensInWindow)/estimate, 1)

	return max(base, remaining/time.Duration(max(slots, 1)))
}

// @nimi-authority: rule.nimi.runtime.agent-life.timeline
// Sweeps do bounded owner work; inference never blocks other Agents.
func (s *Service) runLifeFrameSweep(ctx context.Context, now time.Time) error {
	publicAccount, settings, lifeSpace, shared, lifeSpaceErr := s.maintainCurrentLifeSpace(ctx, now)
	s.mu.RLock()
	refs := make([]string, 0, len(s.agents))
	for ref := range s.agents {
		refs = append(refs, ref)
	}
	s.mu.RUnlock()
	sort.Strings(refs)
	var sweepErrors []error
	if lifeSpaceErr != nil {
		sweepErrors = append(sweepErrors, lifeSpaceErr)
	}
	for _, ref := range refs {
		if err := ctx.Err(); err != nil {
			return errors.Join(append(sweepErrors, err)...)
		}
		source, found := s.turnSourceView(ref)
		if !found {
			continue
		}
		var shouldPlan, shouldContact, shouldChoosePublic, shouldRespond, delivered bool
		var proactive *lifeProactiveIntent
		s.cognitionMemoryOwnerLifecycleMu.Lock()
		err := s.mutateAgent(ref, func(entry *agentEntry) (outEvents []*agentEvent, outHook runtimeAgentStateTxHook, outErr error) {
			beforeBudget := snapshotAutonomy(entry.Agent.GetAutonomy())
			hadCurrent := entry.Life.Current != nil
			hadInteraction := entry.Life.Interaction != nil
			defer func() {
				if outErr == nil {
					outEvents = append(outEvents, optionalEvents(budgetEventForTransition(ref, beforeBudget, entry.Agent.GetAutonomy(), now), s.syncLifePresentation(entry, hadCurrent, now))...)
				}
			}()
			advanceAutonomyWindow(entry, now)
			l := entry.Life
			shouldContact = lifeContactAllowed(entry, now) && !l.ContactNextAt.IsZero() && !now.Before(l.ContactNextAt)
			if source.WorldTimeDecodeFailure != "" {
				l.WaitReason = "source_snapshot_invalid"
				return nil, nil, nil
			}
			proactive = selectLifeProactive(entry, now)
			if i := l.Interaction; i != nil {
				if lifeInteractionBlocks(i, now) || s.lifeInteractionBusy(ref) {
					l.WaitReason = "interaction"
					return nil, nil, nil
				}
				if err := l.finishInteraction(now); err != nil {
					return nil, nil, err
				}
			}
			if !lifeEnabled(entry) {
				return nil, nil, nil
			}
			if l.StartedAt.IsZero() {
				l.StartedAt = now
				l.SettledAt = now
				if err := l.changed(); err != nil {
					return nil, nil, err
				}
			}
			completed, err := l.advance(now)
			if err != nil {
				return nil, nil, err
			}

			proactive = selectLifeProactive(entry, now)
			hook, err := s.lifeActivityMemoryTxHook(entry, completed, now)
			if err != nil {
				return nil, nil, err
			}
			delivered = hook != nil
			if hadInteraction && (l.Current != nil || len(l.Future) > 0) {
				// Keep advancing retained coverage before taking another model opportunity.
				return nil, hook, nil
			}
			if entry.Agent.GetAutonomy().GetBudgetExhausted() {
				l.WaitReason = "budget_exhausted"
				return nil, hook, nil
			}
			if until := entry.Agent.GetAutonomy().GetSuspendedUntil(); until != nil && until.AsTime().After(now) {
				l.WaitReason = "suspended"
				return nil, hook, nil
			}
			if !l.LifeBudgetWaiting && !l.ContactBudgetWaiting && l.WaitReason != "planning_unavailable" && l.WaitReason != "context_insufficient" {
				l.WaitReason = ""
			}
			if !now.Before(l.LastLifeAttempt.Add(lifeMinimumAttemptInterval(entry))) {
				shouldPlan = l.canPlanAt(now)
				shouldChoosePublic, shouldRespond = s.publicLifeOpportunityLocked(entry, publicAccount, settings, lifeSpace, shared, now, shouldPlan)
			}
			return nil, hook, nil
		})
		s.cognitionMemoryOwnerLifecycleMu.Unlock()
		if err != nil {
			sweepErrors = append(sweepErrors, fmt.Errorf("maintain life for %s: %w", ref, err))
			continue
		}
		if delivered {
			s.triggerCognitionMemory(ref)
		}
		if proactive != nil && !shouldRespond {
			s.chatSurfaceMu.Lock()
			busy := s.localAgentExecutionBusyLocked(ref) || s.foregroundWaitingByAgent[ref] > 0
			s.chatSurfaceMu.Unlock()
			if !busy {
				intent := *proactive
				s.startPublicChatAsync(func() { s.launchLifeProactive(ref, intent) })
			}
			continue
		}
		if !shouldPlan && !shouldContact && !shouldChoosePublic && !shouldRespond {
			continue
		}
		purpose := "life_planning"
		if shouldRespond {
			purpose = lifeSharedResponsePurpose
		} else if shouldChoosePublic {
			purpose = lifePublicPurpose
		} else if !shouldPlan {
			purpose = "contact_judgment"
		}
		work := s.claimAgentBackgroundFor(ctx, ref, purpose)
		if work == nil {
			continue
		}
		s.lifeFrameWG.Add(1)
		go func() {
			defer s.lifeFrameWG.Done()
			defer s.releaseAgentBackground(ref, work)
			if work.source == lifePublicPurpose || work.source == lifeSharedResponsePurpose {
				s.runPublicLifeChoice(work, ref, now)
				return
			}
			s.runLifeFramePlanning(work, ref, source, now)
		}()
	}
	return errors.Join(sweepErrors...)
}

func (s *Service) runLifeFramePlanning(work *agentBackgroundExecution, ref string, source localAgentTurnSourceViewV1, now time.Time) {
	entry, err := s.agentByID(ref)
	if err != nil || s.runtimeAccountProjection == nil {
		return
	}
	projection, scope, ready := s.currentLifeAccount(work.ctx)
	if !ready || projection.GetAccountId() != entry.Agent.GetOwnerUserId() {
		// Account restoration is an eligibility condition, not a failed model
		// attempt. Leave the opportunity due so the existing sweep can resume.
		return
	}
	stop := scope.cancelOnReplacement(work)
	defer stop()
	s.cognitionMemoryOwnerLifecycleMu.Lock()
	entry, err = s.qualifyLifeState(work.ctx, ref)
	s.cognitionMemoryOwnerLifecycleMu.Unlock()
	if err != nil {
		entry, err = s.agentByID(ref)
		if err != nil {
			return
		}
		entry.Life.Explanation = nil
		entry.Life.MemoryReadSet = cognitionmemory.MemoryReadSet{}
		for _, a := range entry.Life.Activities {
			if len(a.MemoryRefs) > 0 {
				a.Title = "Activity"
				a.MemoryRefs = nil
			}
		}
		for _, f := range entry.Life.frames() {
			if len(f.MemoryRefs) > 0 {
				f.Title = "Activity"
				f.MemoryRefs = nil
			}
		}
	}
	if work.source != "contact_judgment" && !lifeEnabled(entry) {
		return
	}
	if work.source == "contact_judgment" && !lifeContactAllowed(entry, time.Now().UTC()) {
		return
	}
	ctx := executionintent.WithRuntimeAccountSubject(work.ctx, entry.Agent.GetOwnerUserId())
	binding, _, err := s.committedTextGenerateExecutionBinding(ref)
	if err != nil {
		s.recordLifePlanningFailure(work, entry, err, 0)
		return
	}
	outputCap := entry.Agent.GetAutonomy().GetConfig().GetMaxBackgroundOutputTokens()
	if outputCap == 0 {
		outputCap = lifeFrameDefaultOutputTokens
	}
	binding, release, err := s.resolvePublicChatTextExecutionBinding(ctx, entry.Agent.GetOwnerUserId(), binding, publicChatTurnRequestPayload{MaxOutputTokens: int32(outputCap)})
	if err != nil {
		s.recordLifePlanningFailure(work, entry, err, 0)
		return
	}
	if release != nil {
		defer release()
	}
	input := lifeFrameExecutionInput{Entry: entry, Source: source, Binding: binding, Now: now, RequestID: "life_" + ulid.Make().String(), Work: work, Account: scope, ContactOnly: work.source == "contact_judgment"}
	var omitSupplemental bool
	input.Transcript, input.TranscriptRead, omitSupplemental, err = s.lifeConversationInput(ctx, ref)
	if err != nil {
		s.recordLifePlanningFailure(work, entry, err, 0)
		return
	}
	// Conversation selection bounds the chat we actually consume. Its
	// supplemental-omission switch does not disable solitary life's own Memory.
	omitSupplemental = input.ContactOnly && omitSupplemental
	input.Context = projectLifeContext(entry.Life, !input.ContactOnly, omitSupplemental, input.TranscriptRead, now)
	input.Context.Planning = true
	if input.ContactOnly {
		if settings, sErr := s.readLifeSpaceSettings(ctx, projection.GetAccountId()); sErr == nil {
			if lifeSpace, uErr := settings.effectiveAt(now); uErr == nil {
				if posture, pErr := lifeSpace.compileMinimalPostureJSON(entry.Life, now); pErr == nil {
					input.Context.LifeSpace = &lifeSpace
					input.Context.LifeSpaceModelJSON = posture.JSON
					input.Context.LifeSpaceRead = posture.Read
				}
			}
		}
	} else {
		settings, err := s.readLifeSpaceSettings(ctx, projection.GetAccountId())
		if err != nil {
			s.recordLifePlanningFailure(work, entry, err, 0)
			return
		}
		lifeSpace, err := settings.effectiveAt(now)
		if err != nil {
			s.recordLifePlanningFailure(work, entry, err, 0)
			return
		}
		relocatedFrom := entry.Life.relocatedFromForLifeSpace(lifeSpace, now)
		input.Context.LifeSpace = &lifeSpace
		input.Context.LifeSpaceSolitary = settings.Solitary[ref]
		input.Context.LifeSpaceRelocatedFrom = relocatedFrom
		if err := input.Context.ensureLifeSpaceModelProjection(now); err != nil {
			s.recordLifePlanningFailure(work, entry, err, 0)
			return
		}
		if previous := entry.Life.LastPlannedLifeSpace; previous != nil && *previous != lifeSpace.planningConditions() {
			input.Context.PreviousLifeSpace = previous
		}
		// Reconsider a rejected minimum input on the normal planning cadence.
		// Stable inputs need no further Recall or generation until the model,
		// its window, the output cap, source or required life state changes.
		work.planningCapacityKey = sha256HexBytes([]byte(fmt.Sprintf("%s/%d/%d/%s/%d/%s",
			binding.RouteDigest, binding.ContextWindowTokens, outputCap, source.SnapshotHash, entry.Life.Revision, input.Context.LifeSpaceModelJSON)))
		if entry.Life.BlockedPlanningContext == work.planningCapacityKey {
			if err := s.mutateAgent(ref, func(current *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
				if current.Life.Revision == entry.Life.Revision && lifeEnabled(current) && work.ctx.Err() == nil {
					current.Life.NextCheckAt = now.Add(lifePlanningInterval(current))
					current.Life.WaitReason = "context_insufficient"
				}
				return nil, nil, nil
			}); err != nil && s.logger != nil {
				s.logger.Warn("defer life planning until context changes", "error", err)
			}
			return
		}
	}
	if s.cognitionMemoryFacade != nil && !omitSupplemental {
		query := entry.Agent.GetDisplayName() + " ongoing activities interests"
		query += " " + input.Context.RecallQuery
		// Solitary work already has one cancelable 90s owner budget, including
		// model loading. Do not apply the foreground's index-only wait window
		// to embedding execution and repeatedly abort a cold model.
		recalled, recallErr := s.cognitionMemoryFacade.Recall(ctx, cognitionmemory.RecallIntent{
			IncludeRecentLife: true,
			LocalAgentRef:     ref,
			Query:             query,
			Limit:             8,
			ScopeTags:         []string{memoryv1.ScopeTagGlobalFact},
		})
		if recallErr == nil {
			input.Memory, err = publicChatCognitionMemoryInputs(recalled.Hits)
			if err != nil {
				s.recordLifePlanningFailure(work, entry, err, 0)
				return
			}
			input.ReadSet = recalled.ReadSet
		}
	}
	input.ReadSet, input.Memory = mergeLifeReadSet(input.Context.CoreMemoryReadSet, input.ReadSet, input.Memory)
	if input.Context.Explanation != "" {
		merged, err := unionMemoryReadSet(input.ReadSet, input.Context.MemoryReadSet)
		if err != nil {
			input.Context.Explanation = ""
			input.Context.MemoryReadSet = cognitionmemory.MemoryReadSet{}
			input.Context.ExplanationConversationRead = nil
		} else {
			input.ReadSet = merged
		}
	}
	result, usage, err := s.executeLifeFrames(ctx, &input)
	if err != nil {
		s.recordLifePlanningFailure(work, entry, err, usage)
		return
	}
	s.cognitionMemoryOwnerLifecycleMu.Lock()
	defer s.cognitionMemoryOwnerLifecycleMu.Unlock()
	if len(input.ReadSet.Refs) > 0 {
		qualified, checkErr := s.cognitionMemoryFacade.QualifyReadSet(ctx, ref, input.ReadSet)
		if checkErr != nil || len(qualified) != len(input.ReadSet.Refs) {
			s.recordLifePlanningFailure(work, entry, fmt.Errorf("life Memory inputs changed"), usage)
			return
		}
	}
	err = s.commitLifeFramePlanning(work, input, result, usage)
	if err != nil {
		s.recordLifePlanningFailure(work, entry, err, usage)
	} else {
		s.triggerCognitionMemory(ref)
	}
}

func (s *Service) commitLifeFramePlanning(work *agentBackgroundExecution, input lifeFrameExecutionInput, result *lifeFrameResult, usage int64) error {
	ref := input.Entry.Agent.GetLocalAgentRef()
	var habitatRead *lifeSpaceRead
	if input.Context != nil {
		habitatRead = input.Context.LifeSpaceRead
	}
	return s.mutateAgentWithPersistence(ref, func(current *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		now := time.Now().UTC()
		if !proto.Equal(current.Agent.GetCreatedAt(), input.Entry.Agent.GetCreatedAt()) {
			return nil, nil, nil
		}
		beforeBudget := snapshotAutonomy(current.Agent.GetAutonomy())
		applyTokenUsage(current, usage, now)
		budgetEvents := optionalEvents(budgetEventForTransition(ref, beforeBudget, current.Agent.GetAutonomy(), now))
		if usage > 0 {
			current.Life.LastPlanningTokens = usage
		}
		if work.ctx.Err() != nil || (!input.ContactOnly && !lifeEnabled(current)) || (!input.ContactOnly && current.Life.Revision != input.Entry.Life.Revision) || (input.ContactOnly && current.Life.ContactEpoch != input.Entry.Life.ContactEpoch) {
			return budgetEvents, nil, nil
		}
		l := current.Life
		var committedLifeSpace *lifeSpace
		if input.Context != nil && input.Context.LifeSpace != nil {
			settings, err := s.readLifeSpaceSettings(work.ctx, current.Agent.GetOwnerUserId())
			if err != nil {
				if input.ContactOnly {
					return budgetEvents, nil, nil
				}
				return nil, nil, err
			}
			lifeSpace, err := settings.effectiveAt(now)
			if err != nil {
				if input.ContactOnly {
					return budgetEvents, nil, nil
				}
				return nil, nil, err
			}
			if !input.Context.LifeSpace.sameConditions(lifeSpace) || !lifeSpace.acceptsRead(input.Context.LifeSpaceRead, now) {
				return budgetEvents, nil, nil
			}
			if !input.ContactOnly {
				committedLifeSpace = &lifeSpace
				solitary := settings.Solitary[ref]
				segStart := now
				if l.SettledAt.After(segStart) {
					segStart = l.SettledAt
				}
				for i := 0; i < len(result.Future); i++ {
					frame := result.Future[i]
					if (frame.Place == "") != (frame.LifeSpaceActivity == "") {
						return nil, nil, fmt.Errorf("life proposal must specify both place and space_activity or neither")
					}
					if frame.Place != "" {
						if !lifeSpace.allowsPlaceAndParameters(frame.Place, frame.LifeSpaceActivity) {
							return nil, nil, fmt.Errorf("life proposal used an unavailable LifeSpace activity")
						}
						act, _ := lifeSpace.Spec.activityByID(frame.LifeSpaceActivity)
						if solitary && frame.Place != habitatPersonalQuarterID {
							return nil, nil, fmt.Errorf("life proposal used a public LifeSpace place while solitary")
						}
						if act.MinDurationMinutes > 0 && (frame.DurationMinutes < float64(act.MinDurationMinutes) || frame.DurationMinutes > float64(act.MaxDurationMinutes)) {
							return nil, nil, fmt.Errorf("life proposal duration is outside habitat activity bounds")
						}
						if !lifeSpace.allowsAt(frame.Place, frame.LifeSpaceActivity, segStart, solitary) {
							if i == 0 {
								if evalHabitatDaypart(segStart, lifeSpace.Timezone) != input.Context.LifeSpace.Daypart {
									return budgetEvents, nil, nil
								}
								return nil, nil, fmt.Errorf("life proposal used an unavailable LifeSpace activity for daypart")
							}
							// Multi-segment proposal crossed into an ineligible daypart: keep valid prefix 0..i-1.
							copied := *result
							copied.Future = append([]lifeFrameProposal(nil), result.Future[:i]...)
							result = &copied
							break
						}
					}
					result.Future[i] = lifeSpace.enrichProposal(frame)
					if frame.DurationMinutes > 0 {
						segStart = segStart.Add(time.Duration(float64(time.Minute) * frame.DurationMinutes))
					}
				}
			}
		}
		if input.ContactOnly {
			// Generation was admitted before spending this usage. Exhausting
			// its allowance must not discard the paid message or no-send.
			if !lifeContactPermitted(current, now) {
				return budgetEvents, nil, nil
			}
			l.ContactConsideredAt = input.Now
			l.ContactNextAt = now.Add(6 * time.Hour)
			if result.Contact != "" {
				l.Intents = append(l.Intents, lifeProactiveIntent{ID: "intent_" + ulid.Make().String(), Source: "contact", LifeSpaceRead: habitatRead, DueAt: now, ExpiresAt: now.Add(30 * time.Minute), Text: result.Contact, MemoryRefs: append([]string(nil), input.ReadSet.Refs...), ConversationRead: input.ConversationRead})
				stored, err := unionStoredMemoryReadSets(l.MemoryReadSet, input.ReadSet)
				if err != nil {
					return nil, nil, err
				}
				l.MemoryReadSet = stored
			}
			if err := l.changed(); err != nil {
				return nil, nil, err
			}
			return budgetEvents, func(tx *sql.Tx) error {
				if err := work.ctx.Err(); err != nil {
					return err
				}
				if work.invalidated || s.backgroundByAgent[ref] != work || !s.lifeConversationReadCurrentLocked(input.ConversationRead) {
					return fmt.Errorf("contact source invalidated")
				}
				return habitatRead.checkCommitTime()
			}, nil
		}
		if input.PastFrom.After(l.SettledAt) {
			l.SettledAt = input.PastFrom
		}
		for i := range result.Past {
			result.Past[i].CustomSceneryActive = input.Context.customSceneryRead()
		}
		completed, err := l.acceptPast(result.Past, input.Now, input.ReadSet.Refs, input.ConversationRead != nil)
		if err != nil {
			return nil, nil, err
		}
		var intentionHook runtimeAgentStateTxHook
		intentionAccepted := false
		if raw := strings.TrimSpace(string(result.SelfIntention)); raw != "" && raw != "null" {
			proposal, invalid := decodeSelfIntention(raw)
			if invalid == nil && (proposal.Action == "change" || proposal.Action == "abandon") {
				next := cloneAgentLifeState(l)
				accepted, acceptErr := acceptSelfIntention(next, proposal, now)
				if acceptErr == nil {
					current.Life, l = next, next
					intentionAccepted = true
					if a := l.Activities[accepted.ActivityRef]; a != nil {
						a.CustomSceneryDerived = a.CustomSceneryDerived || input.Context.customSceneryRead()
					}
					if !input.Context.customSceneryRead() {
						intentionHook, err = s.selfIntentionMemoryTxHook(current, proposal, accepted, input.RequestID, now)
						if err != nil {
							return nil, nil, err
						}
					}
				}
			}
			if !intentionAccepted {
				// New dependent proposals cannot assume a rejected mutation.
				// Previously accepted unrelated future stays untouched.
				copy := *result
				copy.Future, copy.Explanation, copy.Contact = nil, "", ""
				result = &copy
			}
		}
		for i := range result.Future {
			result.Future[i].CustomSceneryActive = input.Context.customSceneryRead()
		}
		if len(result.Future) > 0 {
			if err := l.acceptFuture(result.Future, now, input.ReadSet.Refs, input.ConversationRead != nil); err != nil {
				return nil, nil, err
			}
		}
		if _, err := l.advance(now); err != nil {
			return nil, nil, err
		}
		if committedLifeSpace != nil {
			conditions := committedLifeSpace.planningConditions()
			l.LastPlannedLifeSpace = &conditions
			l.LastObservedHabitatActivationID = committedLifeSpace.HabitatActivationID
			l.LastObservedHabitatID = committedLifeSpace.Spec.HabitatID
			l.LastObservedHabitatTitle = committedLifeSpace.Spec.Title
		}
		oldFrames := map[string]bool{}
		for _, f := range input.Entry.Life.frames() {
			oldFrames[f.ID] = true
		}
		for _, f := range l.frames() {
			if !oldFrames[f.ID] {
				f.ConversationRead = input.ConversationRead
			}
		}
		storedRead, mergeErr := unionStoredMemoryReadSets(l.MemoryReadSet, input.ReadSet)
		if mergeErr != nil {
			return nil, nil, mergeErr
		}
		l.MemoryReadSet = storedRead
		l.Explanation = nil
		if text := strings.TrimSpace(result.Explanation); text != "" {
			l.Explanation = &lifeExplanation{Text: text, CustomSceneryDerived: input.Context.customSceneryRead(), MemoryRefs: append([]string(nil), input.ReadSet.Refs...), ConversationRead: input.ConversationRead}
		}
		l.NextCheckAt = now.Add(max(pacedLifePlanningInterval(current, now), time.Duration(result.NextCheckMinutes)*time.Minute))
		if current.Life.ContactEpoch == input.Entry.Life.ContactEpoch && lifeContactPermitted(current, now) && lifeContactAllowed(input.Entry, input.Now) &&
			!input.Entry.Life.ContactNextAt.IsZero() && !input.Entry.Life.ContactNextAt.After(input.Now) {
			// A due contact opportunity was already considered by this joint
			// generation, including no-send. Do not immediately ask again.
			l.ContactConsideredAt = input.Now
			l.ContactNextAt = now.Add(6 * time.Hour)
		}
		if intentionAccepted && l.Current == nil {
			l.NextCheckAt = now
		}
		l.WaitReason = ""
		l.BlockedPlanningContext = ""
		if result.Contact != "" && current.Life.ContactEpoch == input.Entry.Life.ContactEpoch && lifeContactAllowed(current, now) {
			activityRef := ""
			if l.Current != nil {
				activityRef = l.Current.ActivityRef
			} else if len(completed) > 0 {
				for _, frame := range l.Recent {
					if frame.ID == completed[len(completed)-1] {
						activityRef = frame.ActivityRef
					}
				}
			}
			if activityRef != "" {
				l.cancelFreeIntents("life")
				l.Intents = append(l.Intents, lifeProactiveIntent{ID: "intent_" + ulid.Make().String(), Source: "life", ActivityRef: activityRef, LifeSpaceRead: habitatRead, DueAt: now, Purpose: result.Contact, ExpiresAt: now.Add(lifePlanningInterval(current)), MemoryRefs: append([]string(nil), input.ReadSet.Refs...), ConversationRead: input.ConversationRead})
			}
		}
		if err := l.changed(); err != nil {
			return nil, nil, err
		}
		hook, err := s.lifeActivityMemoryTxHook(current, completed, time.Now().UTC())
		if err != nil {
			return nil, nil, err
		}
		return append(budgetEvents, optionalEvents(s.syncLifePresentation(current, false, now))...), func(tx *sql.Tx) error {
			if err := work.ctx.Err(); err != nil {
				return err
			}
			// mutateAgent holds chatSurfaceMu through commit, ordered with yield.
			if work.invalidated || s.backgroundByAgent[ref] != work || !s.lifeConversationReadCurrentLocked(input.ConversationRead) {
				return fmt.Errorf("life planning yielded to foreground")
			}
			if err := habitatRead.checkCommitTime(); err != nil {
				return err
			}
			if hook != nil {
				if err := hook(tx); err != nil {
					return err
				}
			}
			if intentionHook != nil {
				return intentionHook(tx)
			}
			return nil
		}, nil
	}, func(entry *agentEntry, events []*agentEvent, sequence uint64, hook runtimeAgentStateTxHook) error {
		if hook == nil {
			// Actual usage remains accountable after cancellation. This branch
			// carries no new life or contact effects.
			return s.stateRepo.persistAgentDelta(entry, events, sequence, nil)
		}
		return s.commitLifeAccount(work.ctx, entry.Agent.GetOwnerUserId(), input.Account, func(ctx context.Context) error {
			return s.stateRepo.persistAgentDeltaContext(ctx, entry, events, sequence, hook)
		})
	})
}

func (s *Service) recordLifePlanningFailure(work *agentBackgroundExecution, attempt *agentEntry, cause error, usage int64) {
	ref, revision := attempt.Agent.GetLocalAgentRef(), attempt.Life.Revision
	now := time.Now().UTC()
	err := s.mutateAgent(ref, func(entry *agentEntry) ([]*agentEvent, runtimeAgentStateTxHook, error) {
		if !proto.Equal(entry.Agent.GetCreatedAt(), attempt.Agent.GetCreatedAt()) {
			return nil, nil, nil
		}
		before := snapshotAutonomy(entry.Agent.GetAutonomy())
		applyTokenUsage(entry, usage, now)
		if usage > 0 {
			entry.Life.LastPlanningTokens = usage
		}
		budgetEvents := optionalEvents(budgetEventForTransition(ref, before, entry.Agent.GetAutonomy(), now))
		contact := work.source == "contact_judgment"
		if work.ctx.Err() == context.Canceled || errors.Is(cause, errLifeAccountChanged) ||
			contact && (!entry.Agent.GetAutonomy().GetConfig().GetFreeContactEnabled() || entry.Life.ContactEpoch != attempt.Life.ContactEpoch) ||
			!contact && (!lifeEnabled(entry) || entry.Life.Revision != revision) {
			return budgetEvents, nil, nil
		}
		var allowance *lifeBudgetUnavailable
		if errors.As(cause, &allowance) {
			entry.Life.WaitReason = "budget_exhausted"
			nextWindow := entry.Agent.GetAutonomy().GetWindowStartedAt().AsTime().Add(24 * time.Hour)
			if contact {
				entry.Life.ContactNextAt = nextWindow
				entry.Life.ContactBudgetWaiting = true
			} else {
				entry.Life.NextCheckAt = nextWindow
				entry.Life.LifeBudgetWaiting = true
			}
			if allowance.minimum {
				entry.Life.WaitReason = "budget_insufficient"
			}
			return budgetEvents, nil, nil
		}
		var capacity *agentTurnContextCapacityExceededError
		if errors.As(cause, &capacity) || reasonCodeFromError(cause) == runtimev1.ReasonCode_AI_INPUT_LIMIT_EXCEEDED {
			entry.Life.WaitReason = "context_insufficient"
			if contact {
				entry.Life.ContactNextAt = now.Add(30 * time.Minute)
			} else {
				entry.Life.NextCheckAt = now.Add(lifePlanningInterval(entry))
				entry.Life.BlockedPlanningContext = work.planningCapacityKey
			}
			return budgetEvents, nil, nil
		}
		if contact {
			entry.Life.ContactNextAt = maxTime(entry.Life.ContactNextAt, now.Add(30*time.Minute))
			return budgetEvents, nil, nil
		}
		entry.Life.NextCheckAt = now.Add(pacedLifePlanningInterval(entry, now))
		entry.Life.WaitReason = "planning_unavailable"
		return budgetEvents, nil, nil
	})
	if s.logger != nil && cause != nil && (work.ctx.Err() != context.Canceled || err != nil) {
		s.logger.Warn("life planning unavailable", "local_agent_ref", ref, "error", cause, "accounting_error", err)
	}
}
