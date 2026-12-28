package grpcserver

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
	appservice "github.com/nimiplatform/nimi/runtime/internal/services/app"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
	"hash/fnv"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/nimiplatform/nimi/nimi-cognition/memoryv1"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/services/agentsession"
	aiservice "github.com/nimiplatform/nimi/runtime/internal/services/ai"
	"github.com/nimiplatform/nimi/runtime/internal/services/cognitionmemory"
	runtimeagentservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func buildProductionAgentSessionService(
	cfg config.Config,
	logger *slog.Logger,
	aiSvc *aiservice.Service,
	agentSvc *runtimeagentservice.Service,
	memoryFacade *cognitionmemory.Facade,
	kernel *localappkernel.Kernel,
	pcWorkOwner func(context.Context) (string, bool),
) (*agentsession.Service, error) {
	svc, err := openProductionAgentSessionService(cfg, logger, aiSvc, agentSvc, memoryFacade, kernel, pcWorkOwner, nil)
	if err != nil {
		return nil, err
	}
	startProductionAgentSessionBackgroundWork(svc)
	return svc, nil
}

func openProductionAgentSessionService(
	cfg config.Config,
	logger *slog.Logger,
	aiSvc *aiservice.Service,
	agentSvc *runtimeagentservice.Service,
	memoryFacade *cognitionmemory.Facade,
	kernel *localappkernel.Kernel,
	pcWorkOwner func(context.Context) (string, bool),
	artifacts runtimeartifact.Store,
) (*agentsession.Service, error) {
	sessionsDBPath := ""
	requirePersistent := false
	if strings.TrimSpace(cfg.LocalStatePath) != "" {
		sessionsDBPath = filepath.Join(filepath.Dir(cfg.LocalStatePath), "sessions.db")
		requirePersistent = true
	}

	var (
		milestoneHook agentsession.MilestoneHook = func(context.Context, agentsession.SessionMilestone) error {
			return errors.New("session milestone awaiting Cognition owner")
		}
		memoryCleanupHook agentsession.MemoryCleanupHook = func(context.Context, string, string, string) (uint32, error) {
			return 0, errors.New("session memory cleanup awaiting Cognition owner")
		}
		readSetQualifier agentsession.ReadSetQualifier = func(context.Context, string, string, string, int64) (bool, int64, error) {
			return false, 0, errors.New("session memory qualification awaiting Cognition owner")
		}
	)
	var qualifyMemory agentsession.MemoryQualifier
	if memoryFacade != nil {
		qualifyMemory = memoryFacade.QualifyReadSet
		facadeRef := memoryFacade
		milestoneHook = func(ctx context.Context, milestone agentsession.SessionMilestone) error {
			effectiveBodyKind := strings.TrimSpace(milestone.BodyKind)
			if effectiveBodyKind == "" {
				effectiveBodyKind = agentsession.DefaultPCNamespace
			}
			_, err := facadeRef.CommitSessionPointer(ctx, milestone.DeliveryID, milestone.AgentBinding, milestone.WorkSessionRef, milestone.Kind, milestone.TopicSummary, effectiveBodyKind, time.Now().UTC())
			return err
		}
		memoryCleanupHook = func(ctx context.Context, _ string, agentBinding, workSessionRef string) (uint32, error) {
			forgotten, _, err := facadeRef.ForgetSessionLineage(ctx, agentBinding, workSessionRef)
			return forgotten, err
		}
		readSetQualifier = func(ctx context.Context, _, agentBinding, _ string, lastEpoch int64) (bool, int64, error) {
			proj, err := facadeRef.InspectBinding(ctx, agentBinding)
			if err != nil {
				// Only an explicitly absent Cognition memory binding (unconfigured agent)
				// may proceed with epoch 0; any storage/owner failure MUST fail closed!
				if errors.Is(err, sql.ErrNoRows) && lastEpoch == 0 {
					return true, 0, nil
				}
				return false, lastEpoch, err
			}
			if proj.Outcome == memoryv1.OutcomeUnconfigured || !proj.Enabled || proj.AdoptionRequired {
				if lastEpoch > 0 {
					return false, 0, nil
				}
				return true, 0, nil
			}
			// Derive read-set epoch strictly from lifecycle_ref (delete-all/disable cutoff)
			// and ForgottenCount; NEVER include SupersededCount so ordinary milestone pointer
			// updates do not invalidate active Body sessions.
			h := fnv.New64a()
			_, _ = h.Write([]byte(strings.TrimSpace(proj.LifecycleRef)))
			lifecycleTag := int64(h.Sum64() & 0x0000_0000_7fff_ffff)
			currentEpoch := (lifecycleTag << 24) | int64(proj.ForgottenCount&0x00ff_ffff)
			if currentEpoch <= 0 {
				currentEpoch = 1
			}
			if lastEpoch > 0 && currentEpoch != lastEpoch {
				return false, currentEpoch, nil
			}
			return true, currentEpoch, nil
		}
	}

	var svcRef *agentsession.Service
	var (
		endpointResolver    func(string) string
		agentHandleResolver agentsession.AgentHandleResolver
		bodyStepExecutor    agentsession.BodyStepExecutor
		brainTurnExecutor   agentsession.BrainTurnExecutor
	)
	if agentSvc != nil {
		agentRef := agentSvc
		endpointResolver = agentRef.ResolveAgentEndpointKey
		agentHandleResolver = agentRef.ResolveAgentSessionBinding
		bodyStepExecutor = func(ctx context.Context, in agentsession.BodyStepExecutionInput, emitter agentsession.BodyStepEmitter) (agentsession.BodyStepExecutionResult, error) {
			res, err := agentRef.ExecuteAgentBodyStep(ctx, runtimeagentservice.BodyStepRuntimeInput{
				AccountID:           in.AccountID,
				CallerAppID:         in.CallerAppID,
				CallerSubject:       in.CallerSubject,
				AgentBinding:        in.AgentBinding,
				WorkSessionRef:      in.WorkSessionRef,
				Purpose:             in.Purpose,
				AdvisoryNonceBlock:  in.AdvisoryNonceBlock,
				Tools:               in.Tools,
				CanonicalMessages:   in.CanonicalMessages,
				ContextBudgetTokens: in.ContextBudgetTokens,
			}, runtimeagentservice.BodyStepRuntimeCallbacks{
				SendTextDelta:             emitter.SendTextDelta,
				SendReasoningSummaryDelta: emitter.SendReasoningSummaryDelta,
				SendToolCallActivity:      emitter.SendToolCallActivity,
				SendToolCall:              emitter.SendToolCall,
			})
			if err != nil {
				return agentsession.BodyStepExecutionResult{}, err
			}
			return agentsession.BodyStepExecutionResult{
				MemoryReadSet:       res.MemoryReadSet,
				FinishReason:        res.FinishReason,
				UsageInputTokens:    res.UsageInputTokens,
				UsageOutputTokens:   res.UsageOutputTokens,
				AssistantText:       res.AssistantText,
				CompactionSummary:   res.CompactionSummary,
				IssuedToolCalls:     res.IssuedToolCalls,
				ContextBudgetTokens: res.ContextBudgetTokens,
			}, nil
		}
		brainTurnExecutor = func(ctx context.Context, in agentsession.BrainTurnExecutionInput, emit func(eventType, payloadJSON string, persist bool) error) error {
			offlineRecall := ""
			if memoryFacade != nil && svcRef != nil && in.Session != nil &&
				in.Session.GetTrustTier() == "trusted" &&
				in.Session.GetSessionKind() == "general_inbox" &&
				strings.TrimSpace(in.UserText) != "" {
				// Authorize eligible non-restricted sessions BEFORE Cognition matches or ranks
				// pointers so hidden brief content in legacy pointers never affects hits,
				// ordering, or result limits.
				eligibleSlots, slotErr := svcRef.EligibleOfflineRecallSlotKeys(ctx, in)
				if slotErr == nil && len(eligibleSlots) > 0 {
					recallRes, recallErr := memoryFacade.Recall(ctx, cognitionmemory.RecallIntent{
						NoModelWork:     true,
						LocalAgentRef:   in.Session.GetAgentBinding(),
						Query:           in.UserText,
						Limit:           4,
						ScopeTags:       []string{memoryv1.ScopeTagSessionPointer},
						FilterSlotKeys:  true,
						AllowedSlotKeys: eligibleSlots,
					})
					if recallErr == nil && len(recallRes.Hits) > 0 {
						ptrs := make([]agentsession.OfflineRecallPointer, 0, len(recallRes.Hits))
						for i, hit := range recallRes.Hits {
							ref := strings.TrimPrefix(strings.TrimSpace(hit.SlotKey), "session_ref:")
							if ref == "" || ref == hit.SlotKey {
								continue
							}
							ptrs = append(ptrs, agentsession.OfflineRecallPointer{
								WorkSessionRef: ref,
								TopicSummary:   hit.Content,
								Score:          float64(len(recallRes.Hits) - i),
							})
						}
						if len(ptrs) > 0 {
							// Always authorize recall strictly against the real caller decision!
							if frame, _, err := svcRef.BuildOfflineSessionRecallInjection(ctx, in, ptrs); err == nil {
								offlineRecall = frame
							}
						}
					}
				}
			}
			return agentRef.ExecuteBrainInlineTurn(
				ctx,
				runtimeagentservice.BrainInlineTurnRuntimeInput{
					AccountID:            in.AccountID,
					CallerAppID:          in.CallerDecision.AppID,
					LocalAgentRef:        in.Session.GetAgentBinding(),
					WorkSessionRef:       in.Session.GetWorkSessionRef(),
					SessionKind:          in.Session.GetSessionKind(),
					TrustTier:            in.Session.GetTrustTier(),
					UserText:             in.UserText,
					RequestID:            in.RequestID,
					OfflineRecallContext: offlineRecall,
					History:              in.History,
				},
				emit,
			)
		}

	}

	var agentTerminatedChecker func(accountID, agentBinding string) bool
	if agentSvc != nil {
		agentRef := agentSvc
		agentTerminatedChecker = agentRef.IsAgentTerminated
	}

	svc, err := agentsession.Open(agentsession.Options{
		WorkArtifacts:       artifacts,
		Logger:              logger,
		DBPath:              sessionsDBPath,
		RequirePersistentDB: requirePersistent,
		Scheduler:           aiSvc.Scheduler(),
		EndpointResolver:    endpointResolver,
		AgentHandleResolver: agentHandleResolver,
		MintAgentBinding:    runtimeagentservice.MintLocalAppAgentBinding,
		BodyStepExecutor:    bodyStepExecutor,
		ReadSetQualifier:    readSetQualifier,
		QualifyMemory:       qualifyMemory,
		MilestoneHook:       milestoneHook,
		MemoryCleanupHook:   memoryCleanupHook,
		BrainTurnExecutor:   brainTurnExecutor,
		BodyNamespaceOwner: func(ctx context.Context, ns string) (string, error) {
			if kernel == nil {
				return "", errors.New("registration authority unavailable")
			}
			return kernel.Registrations().BodyNamespaceOwner(ctx, ns)
		},
		PCWorkOwner: pcWorkOwner,
		PartnerChatReceivers: func(ctx context.Context, accountID, subject string) ([]agentsession.PartnerChatCandidate, error) {
			return partnerChatReceivers(ctx, kernel, accountID, subject)
		},
		PCWorkReceivers: func(ctx context.Context, accountID, subject string) ([]agentsession.InstalledPCWorkReceiver, error) {
			if kernel == nil {
				return nil, agentsession.ErrNamedRecipientUnavailable
			}
			return installedPCWorkReceivers(ctx, kernel, accountID, subject, logger)
		},
		AgentTerminatedChecker: agentTerminatedChecker,
	})
	if err != nil {
		return nil, err
	}
	svcRef = svc

	if memoryFacade != nil {
		// Install fail-closed restricted-session fencing before any outbox replay
		// or publication can deliver legacy content-bearing named handoff payloads
		// into general Cognition Memory or indexes.
		memoryFacade.SetSessionRestrictionChecker(svc.IsSessionContentRestricted)
		restrictedSessions, listErr := svc.ListRestrictedSessions(context.Background())
		if listErr != nil {
			_ = svc.Close()
			return nil, fmt.Errorf("list restricted sessions for Cognition Memory fencing: %w", listErr)
		}
		for _, item := range restrictedSessions {
			if _, fenceErr := memoryFacade.FenceRestrictedSessionLegacyReplay(context.Background(), item.AgentBinding, item.WorkSessionRef); fenceErr != nil {
				_ = svc.Close()
				return nil, fmt.Errorf("fence legacy Cognition Memory replay for restricted session %s: %w", item.WorkSessionRef, fenceErr)
			}
		}
	}

	if agentSvc != nil {
		if artifacts != nil {
			agentSvc.SetAccountWorkUploadPurger(svc.PurgeAccountWorkUploads)
		}
		agentSvc.SetAgentTerminatedHook(func(ctx context.Context, accountID, localAgentRef string) {
			purgeTerminatedAgentSessions(ctx, svc, logger, accountID, localAgentRef)
		})
	}
	return svc, nil
}

func partnerChatReceivers(ctx context.Context, kernel *localappkernel.Kernel, accountID, subject string) ([]agentsession.PartnerChatCandidate, error) {
	if kernel == nil {
		return nil, agentsession.ErrNamedRecipientUnavailable
	}
	store := kernel.Registrations()
	var registrations []localappkernel.Registration
	if subject != "" {
		reg, err := store.GetBySubject(ctx, subject)
		if errors.Is(err, localappkernel.ErrNotFound) || errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		registrations = append(registrations, reg)
	} else {
		statuses, err := store.ListStatuses(ctx)
		if err != nil {
			return nil, err
		}
		for _, status := range statuses {
			if !status.Available || status.SourceClass == localappkernel.SourceClassRemote {
				continue
			}
			reg, err := store.GetActiveByHandle(ctx, status.RegistrationHandle)
			if err == nil {
				registrations = append(registrations, reg)
			}
		}
	}
	var items []agentsession.PartnerChatCandidate
	for _, reg := range registrations {
		if reg.State != localappkernel.RegistrationStateActive ||
			!slices.Contains(reg.ActivatedDomains, agentsession.DomainAgentLocal) ||
			!slices.Contains(reg.ActivatedDomains, agentsession.DomainAgentCompanion) ||
			!slices.Contains(reg.ActivatedDomains, "app.activity") {
			continue
		}
		var name string
		switch reg.SourceClass {
		case localappkernel.SourceClassLocalDevelopment:
			if reg.ShellKind != int32(runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON) {
				continue
			}
			release, err := appservice.ReadDevelopmentDisplayRelease(reg.ProjectRoot, reg.ManifestPath)
			if err != nil || release.SourceRef != reg.SourceRef || !release.AcceptsPartnerChat ||
				release.AppID != reg.AppID || !slices.Equal(release.Declaration, reg.RawDeclaration) {
				continue
			}
			name = release.DisplayName
		case localappkernel.SourceClassVerified, localappkernel.SourceClassUserImported:
			packages := kernel.PackageLifecycle()
			release, err := packages.GetCommittedRelease(ctx, reg.AppID, reg.SourceClass)
			if err != nil || release.RegistrationHandle != reg.RegistrationHandle || release.PayloadRootDigest != reg.PayloadRootDigest {
				continue
			}
			raw, err := packages.ReadAppInfo(ctx, reg.RegistrationHandle, release.ReleaseRef)
			if err != nil {
				continue
			}
			info, err := nimiapppackage.ParseAppInfo(raw)
			if err != nil || !info.AcceptsPartnerChat || info.AppID != reg.AppID || !slices.Equal(info.AppAccess, reg.RawDeclaration) {
				continue
			}
			name = info.DisplayName
		default:
			continue
		}
		items = append(items, agentsession.PartnerChatCandidate{
			Subject: reg.RegisteredAppSubject,
			Projection: &runtimev1.PartnerChatReceiver{
				AppId: reg.AppID, DisplayName: name, SourceRef: appactivity.AppSourceRef(accountID, reg.RegisteredAppSubject),
				SourceClass: string(reg.SourceClass),
			},
		})
	}
	return items, ctx.Err()
}

func homeHarnessReceiver(accountID string, reg localappkernel.Registration) agentsession.InstalledPCWorkReceiver {
	return agentsession.InstalledPCWorkReceiver{
		Subject: reg.RegisteredAppSubject,
		Projection: &runtimev1.PcWorkHandoffReceiver{
			IncludedWithHome: true,
			AppId:            reg.AppID, DisplayName: reg.DisplayName, LaunchSelector: []byte(reg.RegistrationHandle),
			ActivitySourceRef: appactivity.AppSourceRef(accountID, reg.RegisteredAppSubject),
		},
	}
}

func installedPCWorkReceivers(ctx context.Context, kernel *localappkernel.Kernel, accountID, subject string, logger *slog.Logger) ([]agentsession.InstalledPCWorkReceiver, error) {
	packages := kernel.PackageLifecycle()
	var receivers []agentsession.InstalledPCWorkReceiver
	var releases []localappkernel.CommittedRelease
	var development []localappkernel.Registration
	if subject == "" {
		home, err := kernel.Registrations().GetActiveByBindingSlot(ctx, appservice.HomeHarnessBindingSlot)
		if err == nil && appservice.IsHomeHarness(home) {
			receivers = append(receivers, homeHarnessReceiver(accountID, home))
		} else if err != nil && !errors.Is(err, localappkernel.ErrNotFound) &&
			!errors.Is(err, localappkernel.ErrRegistrationUnavailable) && !errors.Is(err, localappkernel.ErrRegistrationTombstoned) {
			return nil, err
		}
		development, err = kernel.Registrations().ListDevelopment(ctx)
		if err != nil {
			return nil, err
		}
		releases, err = packages.ListCommittedReleases(ctx)
		if err != nil {
			return nil, err
		}
	} else {
		reg, err := kernel.Registrations().GetBySubject(ctx, subject)
		if errors.Is(err, localappkernel.ErrNotFound) || errors.Is(err, localappkernel.ErrRegistrationUnavailable) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if appservice.IsHomeHarness(reg) {
			return []agentsession.InstalledPCWorkReceiver{homeHarnessReceiver(accountID, reg)}, nil
		}
		if reg.SourceClass == localappkernel.SourceClassLocalDevelopment {
			return developmentPCWorkReceivers(ctx, kernel, accountID, []localappkernel.Registration{reg}, logger)
		}
		if reg.SourceClass != localappkernel.SourceClassVerified && reg.SourceClass != localappkernel.SourceClassUserImported {
			return nil, nil
		}
		release, err := packages.GetCommittedRelease(ctx, reg.AppID, reg.SourceClass)
		if errors.Is(err, localappkernel.ErrCommittedReleaseNotFound) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if release.RegistrationHandle != reg.RegistrationHandle {
			return nil, nil
		}
		releases = []localappkernel.CommittedRelease{release}
	}
	devReceivers, err := developmentPCWorkReceivers(ctx, kernel, accountID, development, logger)
	if err != nil {
		return nil, err
	}
	receivers = append(receivers, devReceivers...)
	for _, release := range releases {
		status, err := kernel.Registrations().Status(ctx, release.RegistrationHandle)
		if errors.Is(err, localappkernel.ErrNotFound) {
			continue
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if logger != nil {
				logger.Warn("skipping unavailable PC work receiver", "registration", release.RegistrationHandle, "operation", "status", "error", err)
			}
			continue
		}
		if !status.Available || status.State != localappkernel.RegistrationStateActive {
			continue
		}
		reg, err := kernel.Registrations().GetByHandle(ctx, release.RegistrationHandle)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if logger != nil {
				logger.Warn("skipping unavailable PC work receiver", "registration", release.RegistrationHandle, "operation", "registration", "error", err)
			}
			continue
		}
		if !slices.Contains(reg.ActivatedDomains, agentsession.DomainAgentBodyPC) {
			continue
		}
		raw, err := packages.ReadAppInfo(ctx, release.RegistrationHandle, release.ReleaseRef)
		if errors.Is(err, localappkernel.ErrCommittedReleaseNotFound) {
			continue
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if logger != nil {
				logger.Warn("skipping unavailable PC work receiver", "registration", release.RegistrationHandle, "operation", "app-info", "error", err)
			}
			continue
		}
		info, err := nimiapppackage.ParseAppInfo(raw)
		if err != nil {
			if logger != nil {
				logger.Warn("skipping invalid PC work receiver declaration", "app_id", reg.AppID, "release", release.ReleaseRef)
			}
			continue
		}
		if !info.AcceptsPCWorkHandoff {
			continue
		}
		receivers = append(receivers, agentsession.InstalledPCWorkReceiver{
			Subject: reg.RegisteredAppSubject,
			Projection: &runtimev1.PcWorkHandoffReceiver{AppId: reg.AppID, DisplayName: info.DisplayName,
				LaunchSelector: []byte(release.RegistrationHandle), ActivitySourceRef: appactivity.AppSourceRef(accountID, reg.RegisteredAppSubject)},
		})
	}
	return receivers, nil
}

func developmentPCWorkReceivers(ctx context.Context, kernel *localappkernel.Kernel, accountID string, registrations []localappkernel.Registration, logger *slog.Logger) ([]agentsession.InstalledPCWorkReceiver, error) {
	var receivers []agentsession.InstalledPCWorkReceiver
	for _, reg := range registrations {
		if !slices.Contains(reg.ActivatedDomains, agentsession.DomainAgentBodyPC) {
			continue
		}
		status, err := kernel.Registrations().Status(ctx, reg.RegistrationHandle)
		if errors.Is(err, localappkernel.ErrNotFound) {
			continue
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if logger != nil {
				logger.Warn("skipping unavailable PC work receiver", "registration", reg.RegistrationHandle, "operation", "status", "error", err)
			}
			continue
		}
		if !status.Available || status.State != localappkernel.RegistrationStateActive {
			continue
		}
		release, err := appservice.ReadDevelopmentAppRelease(reg.ProjectRoot, reg.ManifestPath)
		if err != nil || release.AppID != reg.AppID {
			if logger != nil {
				logger.Warn("skipping invalid development PC work receiver declaration", "app_id", reg.AppID)
			}
			continue
		}
		if !release.AcceptsPCWorkHandoff {
			continue
		}
		// Match the registered development carrier without exposing its private management handle.
		selector := sha256.Sum256([]byte(reg.RegistrationHandle))
		receivers = append(receivers, agentsession.InstalledPCWorkReceiver{Subject: reg.RegisteredAppSubject, Projection: &runtimev1.PcWorkHandoffReceiver{
			AppId: reg.AppID, DisplayName: release.DisplayName, LaunchSelector: selector[:], ActivitySourceRef: appactivity.AppSourceRef(accountID, reg.RegisteredAppSubject),
		}})
	}
	return receivers, nil
}

func purgeTerminatedAgentSessions(
	ctx context.Context,
	svc *agentsession.Service,
	logger *slog.Logger,
	accountID string,
	localAgentRef string,
) {
	if svc == nil {
		return
	}
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	if err := svc.EnqueueAndPurgeAgent(cleanupCtx, accountID, localAgentRef); err != nil && logger != nil {
		logger.Warn("purge agent sessions on agent termination deferred for background reconciliation", "agent", localAgentRef, "error", err)
	}
}

func startProductionAgentSessionBackgroundWork(svc *agentsession.Service) {
	if svc == nil {
		return
	}
	// StartRecoveryLoop runs the immediate startup reconciliation/recovery sweep
	// (deleting sessions, pending/terminated agent purges, queued milestones,
	svc.StartRecoveryLoop(context.Background(), 15*time.Second)
}
