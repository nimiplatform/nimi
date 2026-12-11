package ai

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/aiconfig"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/externalexec"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	"github.com/nimiplatform/nimi/runtime/internal/remoteexecution"
	"github.com/nimiplatform/nimi/runtime/internal/riskcontrol"
	"github.com/nimiplatform/nimi/runtime/internal/runtimeidentity"
	"github.com/nimiplatform/nimi/runtime/internal/scheduler"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	externalexecservice "github.com/nimiplatform/nimi/runtime/internal/services/externalexec"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/nimiplatform/nimi/runtime/internal/videomedia"
)

const (
	// minStreamChunkBytes is the minimum buffered bytes before flushing a
	// streaming text delta to the client. (K-STREAM-006)
	minStreamChunkBytes                           = 32
	defaultGenerateTimeout                        = 30 * time.Second
	defaultTextGenerateJobTimeout                 = 120 * time.Second
	defaultStreamFirstTimeout                     = 60 * time.Second
	defaultStreamIdleTimeout                      = 30 * time.Second
	defaultStreamTotalTimeout                     = 120 * time.Second
	defaultEmbedTimeout                           = 20 * time.Second
	defaultDecideTimeout                          = 120 * time.Second
	defaultGenerateImageTimeout                   = 120 * time.Second
	defaultGenerateVideoTimeout                   = 300 * time.Second
	defaultSynthesizeTimeout                      = 45 * time.Second
	defaultTranscribeTimeout                      = 90 * time.Second
	defaultLocalSpeechJobTimeout                  = 15 * time.Minute
	defaultGenerateMusicTimeout                   = 300 * time.Second
	defaultLocalMusicJobTimeout                   = 15 * time.Minute
	defaultVoiceAssetDeleteReconciliationInterval = 15 * time.Second
)

// Local inference can be requested while the daemon initializes private execution
// hosts in the background. Unpublished slots retain the ordinary unavailable result.
type executionHostSlot[T any] struct {
	value atomic.Pointer[T]
}

func (slot *executionHostSlot[T]) load() T {
	if p := slot.value.Load(); p != nil {
		return *p
	}
	var zero T
	return zero
}

func (slot *executionHostSlot[T]) store(host T) { slot.value.Store(&host) }

// Service implements RuntimeAiService with deterministic in-memory behavior.
type Service struct {
	runtimev1.UnimplementedRuntimeAiServiceServer
	runtimev1.UnimplementedRuntimeAiRealtimeServiceServer
	logger                                 *slog.Logger
	config                                 Config
	audit                                  *auditlog.Store
	aiObservation                          *aitelemetry.Store
	scheduler                              *scheduler.Scheduler
	scenarioJobs                           *scenarioJobStore
	scenarioJobRoutes                      *scenarioJobRouteRegistry
	realtimeSessions                       *realtimeSessionStore
	videoSessions                          *videoSessionStore
	visualSessions                         sync.Map // Runtime-issued session ID -> *visualSessionRecord
	voiceAssets                            *voiceAssetStore
	runtimeArtifacts                       runtimeartifact.Store
	canonicalAudio                         *audiomedia.Processor
	canonicalAudioStagingRoot              string
	localAppAssetSource                    func(context.Context, appstorage.ManagedOwner, string) (*appstorage.AssetSource, error)
	runtimeCustodyIssuer                   *capabilitydriver.RuntimeCustodyIssuer
	aiConfigStore                          aiconfig.Store
	appSlotPolicyResolver                  AppSlotRoutePolicyResolver
	spendDisclosureReporter                SpendDisclosureReporter
	connStore                              *connector.ConnectorStore
	externalExecSvc                        *externalexecservice.Service
	externalExecRegistry                   *externalexec.Registry
	localExecution                         localexecution.Resolver
	localTextHost                          executionHostSlot[localexecution.TextExecutionHost]
	textRisk                               *riskcontrol.Detector
	localImageHost                         executionHostSlot[localexecution.ImageExecutionHost]
	localMusicHost                         executionHostSlot[localexecution.MusicExecutionHost]
	localVideoHost                         executionHostSlot[localexecution.VideoExecutionHost]
	localSpeechHost                        executionHostSlot[localexecution.SpeechExecutionHost]
	localVisionHost                        executionHostSlot[localexecution.VisionExecutionHost]
	localDocumentHost                      executionHostSlot[localexecution.DocumentExecutionHost]
	localDocumentJobOrder                  localMediaSubmissionOrder
	localAnnotationHost                    executionHostSlot[localexecution.TextAnnotationExecutionHost]
	localSpeakerEmbeddingHost              executionHostSlot[localexecution.SpeakerEmbeddingExecutionHost]
	localDecisionHost                      executionHostSlot[localexecution.TextDecisionExecutionHost]
	localAnnotationJobOrder                localMediaSubmissionOrder
	localVisionJobOrder                    localMediaSubmissionOrder
	localFaceSwapHost                      executionHostSlot[localexecution.FaceSwapExecutionHost]
	localUpscaleHost                       executionHostSlot[localexecution.UpscaleExecutionHost]
	localArtifactJobOrder                  localMediaSubmissionOrder
	localImageJobOrder                     localMediaSubmissionOrder
	localMusicJobOrder                     localMediaSubmissionOrder
	localVideoJobOrder                     localMediaSubmissionOrder
	localSpeechJobOrder                    localSpeechSubmissionOrder
	mediaStagingRoot                       string
	localMusicStagingRoot                  string
	localSpeechStagingRoot                 string
	localVideoMedia                        videomedia.Pipeline
	capabilityDrivers                      *capabilitydriver.Registry
	cloudProvider                          *nimillm.CloudProvider
	cloudTextProvider                      provider
	remoteTextHost                         remoteexecution.TextHost
	remoteEmbedHost                        remoteexecution.EmbedHost
	remoteDecideHost                       remoteexecution.DecideHost
	remoteRerankHost                       *remoteexecution.RerankHost
	remoteMediaHost                        remoteexecution.MediaHost
	remoteRealtimeHost                     *remoteexecution.ProviderRealtimeHost
	runtimeAccountProjection               runtimeAccountProjectionProvider
	jobWorkAuthorizer                      JobWorkAuthorizer
	requireJobWorkAuthority                bool
	speechCatalog                          *catalog.Resolver
	allowLoopback                          bool
	streamFirstPacketTimeout               time.Duration
	streamIdleTimeout                      time.Duration
	voiceAssetDeleteReconciliationInterval time.Duration
	runtimeRestarting                      atomic.Bool
	cloudPDFDocumentLimit                  int64
}

type runtimeAccountProjectionProvider interface {
	AuthenticatedRuntimeProjection(context.Context) (*runtimev1.AccountProjection, bool)
}

// New creates a Service with all dependencies.
func New(logger *slog.Logger, auditStore *auditlog.Store, connStore *connector.ConnectorStore, daemonCfg config.Config, options ...JobExecutionOption) (*Service, error) {
	effectiveCfg := loadConfigFromEnv()
	if daemonCfg.AIHTTPTimeoutSeconds > 0 {
		effectiveCfg.AIHTTPTimeout = time.Duration(daemonCfg.AIHTTPTimeoutSeconds) * time.Second
	}
	effectiveCfg.EnforceEndpointSecurity = true
	effectiveCfg.AllowLoopbackEndpoint = daemonCfg.AllowLoopbackProviderEndpoint
	for providerID, target := range daemonCfg.Providers {
		creds := effectiveCfg.CloudProviders[providerID]
		if strings.TrimSpace(creds.BaseURL) == "" {
			creds.BaseURL = strings.TrimSpace(target.BaseURL)
		}
		if strings.TrimSpace(creds.APIKey) == "" {
			creds.APIKey = strings.TrimSpace(config.ResolveProviderAPIKey(target))
		}
		if strings.TrimSpace(creds.BaseURL) != "" || strings.TrimSpace(creds.APIKey) != "" {
			effectiveCfg.CloudProviders[providerID] = creds
		}
	}
	svc, err := newService(logger, auditStore, connStore, effectiveCfg, daemonCfg, options...)
	if err != nil {
		return nil, err
	}
	return svc, nil
}

// NewProtected creates the production protected-service AI surface. Provider
// endpoints and credentials are deliberately absent from this constructor:
// remote execution resolves them through the Runtime-owned connector store.
func NewProtected(logger *slog.Logger, auditStore *auditlog.Store, connStore *connector.ConnectorStore, daemonCfg config.Config, options ...JobExecutionOption) (*Service, error) {
	if connStore == nil {
		return nil, fmt.Errorf("protected AI service requires Runtime-owned connector resolver")
	}
	effectiveCfg := Config{
		AIHTTPTimeout:           defaultAIHTTPTimeout,
		EnforceEndpointSecurity: true,
	}.normalized()
	if daemonCfg.AIHTTPTimeoutSeconds > 0 {
		effectiveCfg.AIHTTPTimeout = time.Duration(daemonCfg.AIHTTPTimeoutSeconds) * time.Second
	}
	svc, err := newService(logger, auditStore, connStore, effectiveCfg, daemonCfg, options...)
	if err != nil {
		return nil, err
	}
	svc.requireJobWorkAuthority = true
	return svc, nil
}

func newService(logger *slog.Logger, auditStore *auditlog.Store, connStore *connector.ConnectorStore, effectiveCfg Config, daemonCfg config.Config, options ...JobExecutionOption) (*Service, error) {
	globalConc := daemonCfg.GlobalConcurrencyLimit
	if globalConc <= 0 {
		globalConc = 8
	}
	perAppConc := daemonCfg.PerAppConcurrencyLimit
	if perAppConc <= 0 {
		perAppConc = 2
	}
	svc, err := newFromProviderConfig(logger, auditStore, connStore, effectiveCfg, globalConc, perAppConc)
	if err != nil {
		return nil, err
	}
	voiceAssets, err := newVoiceAssetStoreForLocalStatePath(daemonCfg.LocalStatePath)
	if err != nil {
		return nil, fmt.Errorf("init voice asset store: %w", err)
	}
	svc.voiceAssets = voiceAssets
	scenarioJobs, err := newScenarioJobStoreForLocalStatePathBeforeStartupPrune(daemonCfg.LocalStatePath)
	if err != nil {
		return nil, fmt.Errorf("init scenario job store: %w", err)
	}
	svc.scenarioJobs = scenarioJobs
	for _, option := range options {
		option(svc)
	}
	if err := scenarioJobs.sweepExpiredDurableCopies(time.Now().UTC()); err != nil {
		svc.logScenarioJobPersistenceFailure("ScenarioJob quarantine sweep remains pending", "error", err)
	}
	svc.scenarioJobs.setMusicArtifactStore(svc.runtimeArtifacts)
	if localStatePath := strings.TrimSpace(daemonCfg.LocalStatePath); localStatePath != "" {
		if err := cleanupMusicStagingAtStartup(filepath.Dir(localStatePath)); err != nil {
			return nil, fmt.Errorf("cleanup interrupted music staging: %w", err)
		}
		if err := cleanupMediaStagingAtStartup(filepath.Dir(localStatePath)); err != nil {
			return nil, fmt.Errorf("cleanup interrupted media staging: %w", err)
		}
		svc.mediaStagingRoot = filepath.Join(filepath.Dir(localStatePath), "media-staging")
		svc.localMusicStagingRoot = filepath.Join(filepath.Dir(localStatePath), "music-staging")
		svc.localSpeechStagingRoot = filepath.Join(filepath.Dir(localStatePath), "speech-staging")
		if err := svc.cleanupAudioCppReferenceVoicesAtStartup(); err != nil {
			return nil, fmt.Errorf("cleanup previous-session audio.cpp reference voices: %w", err)
		}
	}
	// Provider-persistent voice publication spans the VoiceAsset content store
	// and the primary ScenarioJob owner. Reconcile its private pending records
	// only after both durable stores have loaded, and before the Service becomes
	// reachable: a completed primary Job promotes the exact captured result;
	// every other pending record remains non-public and is removed.
	if err := voiceAssets.reconcilePendingPublications(scenarioJobs); err != nil {
		return nil, fmt.Errorf("reconcile pending voice publications: %w", err)
	}
	if err := svc.releaseRecoveredTerminalCloudCredentialCustody(); err != nil {
		return nil, err
	}
	if err := svc.resumeEmbeddingPayloadDisposals(context.Background()); err != nil {
		svc.logScenarioJobPersistenceFailure("embedding payload cleanup remains pending", "error", err)
	}
	if err := scenarioJobs.pruneRecoveredDurableState(); err != nil {
		return nil, fmt.Errorf("prune recovered scenario job state: %w", err)
	}
	if logger != nil {
		for _, diagnostic := range scenarioJobs.IsolationDiagnostics() {
			logger.Warn(
				"ScenarioJob durable state was isolated",
				"reason_code", diagnostic.ReasonCode,
				"level", diagnostic.Level,
				"section", diagnostic.Section,
				"record_index", diagnostic.RecordIndex,
				"record_id", diagnostic.RecordID,
				"quarantine_path", diagnostic.QuarantinePath,
				"detail", diagnostic.Message,
			)
		}
	}
	voiceCatalog, err := catalog.NewResolver(catalog.ResolverConfig{
		Logger: logger,
	})
	if err != nil {
		return nil, fmt.Errorf("init catalog: %w", err)
	}
	svc.speechCatalog = voiceCatalog
	return svc, nil
}

// newFromProviderConfig is an internal constructor used by New and tests.
func newFromProviderConfig(logger *slog.Logger, auditStore *auditlog.Store, connStore *connector.ConnectorStore, cfg Config, globalConc int, perAppConc int) (*Service, error) {
	cfg = cfg.normalized()
	if globalConc <= 0 {
		globalConc = 8
	}
	if perAppConc <= 0 {
		perAppConc = 2
	}
	realtimeSessions := newRealtimeSessionStore()
	cloudProvider := nimillm.NewCloudProvider(cfg.toCloudConfig())
	remoteCloudConfig := cfg.toCloudConfig()
	// Remote cloud execution may receive credentials only from the request-scoped
	// Host opening the committed Connector; configured probe credentials are
	// deliberately absent from the shared transport instance.
	remoteCloudConfig.Providers = nil
	remoteCloudTransport := nimillm.NewCloudProvider(remoteCloudConfig)
	hostAudit := auditStore
	if hostAudit == nil {
		// Unit/in-process construction still receives an auditable Host seam;
		// production always supplies the unified Runtime audit store.
		hostAudit = auditlog.New(256)
	}
	svc := &Service{
		textRisk:                               riskcontrol.New(),
		logger:                                 logger,
		config:                                 cfg,
		audit:                                  auditStore,
		scheduler:                              scheduler.New(scheduler.Config{GlobalConcurrency: globalConc, PerAppConcurrency: perAppConc, StarvationThreshold: 30 * time.Second}),
		scenarioJobs:                           newScenarioJobStore(),
		realtimeSessions:                       realtimeSessions,
		videoSessions:                          newVideoSessionStore(),
		voiceAssets:                            newVoiceAssetStore(),
		runtimeArtifacts:                       runtimeartifact.NewMemoryStore(),
		runtimeCustodyIssuer:                   capabilitydriver.NewRuntimeCustodyIssuer(),
		aiConfigStore:                          aiconfig.NewMemoryStore(),
		capabilityDrivers:                      capabilitydriver.NewProductionRegistry(),
		cloudProvider:                          cloudProvider,
		cloudTextProvider:                      remoteCloudTransport,
		remoteTextHost:                         remoteexecution.NewProviderTextHost(connStore, remoteCloudTransport, hostAudit, cfg.AllowLoopbackEndpoint),
		remoteEmbedHost:                        remoteexecution.NewProviderEmbedHost(connStore, remoteCloudTransport, hostAudit, cfg.AllowLoopbackEndpoint),
		remoteRerankHost:                       &remoteexecution.RerankHost{Connectors: connStore, Transport: remoteCloudTransport, Audit: hostAudit, AllowLoopback: cfg.AllowLoopbackEndpoint},
		remoteDecideHost:                       remoteexecution.NewProviderDecideHost(connStore, remoteCloudTransport, hostAudit, cfg.AllowLoopbackEndpoint),
		remoteMediaHost:                        remoteexecution.NewProviderMediaHost(connStore, remoteCloudTransport, hostAudit, cfg.AllowLoopbackEndpoint),
		remoteRealtimeHost:                     remoteexecution.NewProviderRealtimeHost(connStore, cfg.AllowLoopbackEndpoint),
		connStore:                              connStore,
		allowLoopback:                          cfg.AllowLoopbackEndpoint,
		streamFirstPacketTimeout:               defaultStreamFirstTimeout,
		streamIdleTimeout:                      defaultStreamIdleTimeout,
		voiceAssetDeleteReconciliationInterval: defaultVoiceAssetDeleteReconciliationInterval,
	}
	svc.scenarioJobs.setMusicArtifactStore(svc.runtimeArtifacts)
	voiceCatalog, err := catalog.NewResolver(catalog.ResolverConfig{Logger: logger})
	if err != nil {
		return nil, fmt.Errorf("init default speech catalog: %w", err)
	}
	svc.speechCatalog = voiceCatalog
	return svc, nil
}

// Scheduler returns the shared physical-endpoint execution scheduler owned by
// the AI service so sibling Runtime services (such as AgentSession) coordinate
// endpoint concurrency and P0/P1/P2 priorities on the same buckets.
func (s *Service) Scheduler() *scheduler.Scheduler {
	if s == nil {
		return nil
	}
	return s.scheduler
}

// SetLocalExecutionResolver wires the machine Loadout owner into job-time
// composition. It is independent from legacy LocalAsset listing and lifecycle
// APIs.
func (s *Service) SetLocalExecutionResolver(resolver localexecution.Resolver) {
	if s != nil {
		s.localExecution = resolver
		if s.scenarioJobs != nil {
			holder, _ := resolver.(localexecution.ModelAssetUseHolder)
			s.scenarioJobs.setModelAssetUseHolder(holder)
		}
	}
}

// SetLocalTextExecutionHost wires the native substrate executor. The Host does
// not participate in route or selection decisions.
func (s *Service) SetLocalTextExecutionHost(host localexecution.TextExecutionHost) {
	if s != nil {
		s.localTextHost.store(host)
	}
}

// SetLocalImageExecutionHost wires the Runtime-private serial image substrate
// executor. The Host never participates in route, selection, or binding truth.
func (s *Service) SetLocalImageExecutionHost(host localexecution.ImageExecutionHost) {
	if s != nil {
		s.localImageHost.store(host)
	}
}

func (s *Service) SetLocalVisionExecutionHost(host localexecution.VisionExecutionHost) {
	if s != nil {
		s.localVisionHost.store(host)
	}
}

func (s *Service) SetLocalFaceSwapExecutionHost(host localexecution.FaceSwapExecutionHost) {
	if s != nil {
		s.localFaceSwapHost.store(host)
	}
}

func (s *Service) SetLocalUpscaleExecutionHost(host localexecution.UpscaleExecutionHost) {
	if s != nil {
		s.localUpscaleHost.store(host)
	}
}

func (s *Service) SetLocalMusicExecutionHost(host localexecution.MusicExecutionHost) {
	if s != nil {
		s.localMusicHost.store(host)
	}
}

// SetLocalVideoExecutionHost wires the Runtime-private video substrate. The
// Host receives only immutable Driver plans and never resolves route or model
// selection.
func (s *Service) SetLocalVideoExecutionHost(host localexecution.VideoExecutionHost) {
	if s != nil {
		s.localVideoHost.store(host)
	}
}

// SetLocalSpeechExecutionHost wires the supervised Qwen3 speech substrate.
// The Host receives only exact immutable Driver plans and owns no selection or
// route truth.
func (s *Service) SetLocalSpeechExecutionHost(host localexecution.SpeechExecutionHost) {
	if s != nil {
		s.localSpeechHost.store(host)
	}
}

// SetLocalVideoMediaPipeline wires the private codec owner for complete input
// inspection and raw AV candidate encoding.
func (s *Service) SetLocalVideoMediaPipeline(pipeline videomedia.Pipeline) {
	if s != nil {
		s.localVideoMedia = pipeline
	}
}

// SetRemoteTextExecutionHost replaces the Remote Host transport seam. The Host
// never participates in route, implementation, or target selection.
func (s *Service) SetRemoteTextExecutionHost(host remoteexecution.TextHost) {
	if s != nil && host != nil {
		s.remoteTextHost = host
	}
}

// SetRemoteEmbedExecutionHost replaces the Remote Host transport seam. The
// Host never participates in route, implementation, or target selection.
func (s *Service) SetRemoteEmbedExecutionHost(host remoteexecution.EmbedHost) {
	if s != nil && host != nil {
		s.remoteEmbedHost = host
	}
}

// SetRemoteMediaExecutionHost replaces the Remote Host transport seam. The
// Host never participates in route, implementation, target, or dialect
// selection.
func (s *Service) SetRemoteMediaExecutionHost(host remoteexecution.MediaHost) {
	if s != nil && host != nil {
		s.remoteMediaHost = host
	}
}

// SetRemoteRealtimeDial replaces only the provider WebSocket transport.
func (s *Service) SetRemoteRealtimeDial(dial remoteexecution.RealtimeDial) {
	s.remoteRealtimeHost.Dial = dial
}

// SetRuntimeArtifactStore wires the generic by-id artifact byte store used by
// RuntimeArtifactService. Producers write before emitting ids to consumers.
func (s *Service) SetRuntimeArtifactStore(store runtimeartifact.Store) {
	s.runtimeArtifacts = store
	if owner, ok := store.(interface{ SetJobStagingRoots([]string) }); ok {
		owner.SetJobStagingRoots([]string{s.localMusicStagingRoot, s.localSpeechStagingRoot})
	}
	if s.scenarioJobs != nil {
		s.scenarioJobs.setMusicArtifactStore(store)
		s.scenarioJobs.mu.Lock()
		s.scenarioJobs.jobBodies, _ = store.(runtimeartifact.JobBodyStore)
		s.scenarioJobs.mu.Unlock()
	}
}

// SetAIConfigStore replaces the constructor's process-local store with the
// Runtime persistence owner during startup. The service is not serving calls
// when this wiring occurs.
func (s *Service) SetAIConfigStore(store aiconfig.Store) {
	if s == nil || store == nil {
		return
	}
	s.aiConfigStore = store
}

func (s *Service) SetAIInputRelay(relay remoteexecution.AIInputRelay) {
	if host, ok := s.remoteMediaHost.(*remoteexecution.ProviderMediaHost); ok {
		host.SetAIInputRelay(relay)
	}
}

// SetRuntimeAccountProjectionProvider binds protected bundled consumers to
// Runtime-owned account truth. Renderer-provided subject ids are never used as
// scenario-job authority.
func (s *Service) SetRuntimeAccountProjectionProvider(provider runtimeAccountProjectionProvider) {
	s.runtimeAccountProjection = provider
}

// RegisterSchedulerDenialCheck adds a K-SCHED-004 denial check to the scheduler.
// Called during daemon bootstrap after device profile collection is available.
func (s *Service) RegisterSchedulerDenialCheck(check scheduler.DenialCheck) {
	if s.scheduler != nil {
		s.scheduler.RegisterDenialCheck(check)
	}
}

// SetSchedulerResourceAssessor injects the resource snapshot provider for
// Phase 2+ risk assessment (K-SCHED-005).
func (s *Service) SetSchedulerResourceAssessor(assessor scheduler.ResourceAssessor) {
	if s.scheduler != nil {
		s.scheduler.SetResourceAssessor(assessor)
	}
}

// SetSchedulerRiskThresholds sets configurable risk thresholds on the scheduler (K-SCHED-005).
func (s *Service) SetSchedulerRiskThresholds(thresholds scheduler.RiskThresholds) {
	if s.scheduler != nil {
		s.scheduler.SetRiskThresholds(thresholds)
	}
}

// SetSchedulerDependencyChecker injects the K-SCHED-004 dependency feasibility checker.
func (s *Service) SetSchedulerDependencyChecker(checker scheduler.DependencyFeasibilityChecker) {
	if s.scheduler != nil {
		s.scheduler.SetDependencyFeasibilityChecker(checker)
	}
}

func (s *Service) ResolvePublicChatTextBinding(
	ctx context.Context,
	routeHint runtimev1.RoutePolicy,
	modelID string,
) (runtimev1.RoutePolicy, string, error) {
	if s == nil || s.cloudTextProvider == nil {
		return runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if routeHint == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL {
		selected, ok := localexecution.SelectedLocalExecutionFromContext(ctx, capabilitydriver.LlamaCapabilityContract)
		if !ok {
			return runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
		}
		if !validSelectedTextExecution(selected) {
			return runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CONFIGURATION_NOT_CONFIGURED)
		}
		resolved := strings.TrimSpace(selected.DisplayName)
		if resolved == "" {
			resolved = strings.TrimSpace(selected.LoadoutID)
		}
		return runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL, resolved, nil
	}
	if routeHint == runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED {
		return runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, "", missingAIConfigRouteError()
	}
	rawModel := strings.TrimSpace(modelID)
	if rawModel == "" {
		return runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, "", grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	if routeHint == runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		return runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL, rawModel, nil
	}
	if routeHint != runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD {
		return runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, "", missingAIConfigRouteError()
	}
	return runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD, rawModel, nil
}

type publicChatTextContextMetadataResolution struct {
	contextWindow  uint64
	catalogVersion string
	modelRevision  string
	provider       string
	targetRef      *runtimeidentity.Target
	release        func()
}

// ResolvePublicChatTextContextMetadata resolves the context metadata used by
// Runtime Agent. Local metadata is derived from the selected configuration's
// portable Driver config and exact content identities, never a resident worker.
func (s *Service) ResolvePublicChatTextContextMetadata(
	ctx context.Context,
	route runtimev1.RoutePolicy,
	modelID string,
	targetRef *runtimeidentity.Target,
) (uint64, string, string, string, *runtimeidentity.Target, error) {
	resolved, err := s.resolvePublicChatTextContextMetadataLease(ctx, route, modelID, targetRef)
	if err != nil {
		return 0, "", "", "", nil, err
	}
	if resolved.release != nil {
		resolved.release()
	}
	return resolved.contextWindow, resolved.catalogVersion, resolved.modelRevision, resolved.provider, resolved.targetRef, nil
}

// ResolvePublicChatTextContextMetadataLease preserves the existing ownership
// shape for Cloud metadata. Local selection is an immutable job-time snapshot;
// it has no worker lease or durable target.
func (s *Service) ResolvePublicChatTextContextMetadataLease(
	ctx context.Context,
	route runtimev1.RoutePolicy,
	modelID string,
	targetRef *runtimeidentity.Target,
) (uint64, string, string, string, *runtimeidentity.Target, func(), error) {
	resolved, err := s.resolvePublicChatTextContextMetadataLease(ctx, route, modelID, targetRef)
	if err != nil {
		return 0, "", "", "", nil, nil, err
	}
	return resolved.contextWindow, resolved.catalogVersion, resolved.modelRevision, resolved.provider, resolved.targetRef, resolved.release, nil
}

func (s *Service) resolvePublicChatTextContextMetadataLease(
	ctx context.Context,
	route runtimev1.RoutePolicy,
	modelID string,
	targetRef *runtimeidentity.Target,
) (publicChatTextContextMetadataResolution, error) {
	if route == runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL {
		if targetRef != nil && targetRef.Valid() {
			return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
		}
		return s.resolveSelectedLocalTextContextMetadata(ctx)
	}
	if route == runtimev1.RoutePolicy_ROUTE_POLICY_EXTERNAL {
		if targetRef != nil && targetRef.Valid() {
			return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_LOCAL_CAPABILITY_MISMATCH)
		}
		return s.resolveExternalTextContextMetadata(ctx, modelID)
	}
	if s == nil || s.speechCatalog == nil {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID)
	}
	provider := ""
	resolvedModelID := strings.TrimSpace(modelID)
	resolvedTargetRef := targetRef.Clone()
	var cloud *runtimeidentity.CloudTarget
	switch route {
	case runtimev1.RoutePolicy_ROUTE_POLICY_CLOUD:
		if targetRef != nil {
			cloud = targetRef.GetCloud()
		}
		if cloud == nil {
			return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		provider = strings.TrimSpace(cloud.Provider)
		if providerModelID := strings.TrimSpace(cloud.ProviderModelID); providerModelID != "" {
			resolvedModelID = providerModelID
		}
	default:
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_PROVIDER_UNAVAILABLE)
	}
	if resolvedTargetRef == nil || !resolvedTargetRef.Valid() {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID, grpcerr.ReasonOptions{
			Message: "runtime target reference is invalid",
		})
	}
	release := func() {}
	unverifiedResult := func() publicChatTextContextMetadataResolution {
		// UNVERIFIED / custom-proxy / unverified-dialect / unlisted targets carry
		// unknown context window (0) rather than leaking official catalog window
		// or fabricating 32768. RuntimeAgent applies its own configurable budget.
		return publicChatTextContextMetadataResolution{
			contextWindow:  0,
			catalogVersion: "unverified",
			modelRevision:  "unverified",
			provider:       provider,
			targetRef:      resolvedTargetRef,
			release:        release,
		}
	}

	// Resolve connector + target verification in ONE consistent step. Adopt
	// official catalog ContextWindowTokens ONLY when VerificationState == VERIFIED.
	connectorID := strings.TrimSpace(cloud.ConnectorID)
	if s.connStore == nil || connectorID == "" {
		return unverifiedResult(), nil
	}
	record, found, connErr := s.connStore.Get(connectorID)
	if connErr != nil {
		return publicChatTextContextMetadataResolution{}, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_PROVIDER_INTERNAL, connErr, grpcerr.ReasonOptions{
			Message: "connector registry could not be read",
		})
	}
	if !found || strings.TrimSpace(record.Provider) != provider {
		return unverifiedResult(), nil
	}
	accountID := catalogSubjectUserIDFromContext(ctx)
	if accountID == "" {
		if runtimeSubject, ok := executionintent.RuntimeAccountSubjectFromContext(ctx); ok {
			accountID = strings.TrimSpace(runtimeSubject)
		}
	}
	if accountID != "" && strings.TrimSpace(record.OwnerID) != "" && strings.TrimSpace(record.OwnerID) != accountID {
		return unverifiedResult(), nil
	}
	if accountID == "" {
		accountID = strings.TrimSpace(record.OwnerID)
	}
	wireDialect := strings.TrimSpace(cloud.WireDialect)
	if wireDialect == "" {
		if intent, ok := executionintent.FromContext(ctx); ok && intent.IsCloud() && intent.CloudModelTarget != nil {
			wireDialect = strings.TrimSpace(intent.CloudModelTarget.GetWireDialect())
		}
	}
	verificationState, _ := connector.DeriveCloudVerificationState(
		record,
		s.speechCatalog,
		accountID,
		aicapabilities.TextGenerate,
		resolvedModelID,
		wireDialect,
	)
	if verificationState != runtimev1.VerificationState_VERIFICATION_STATE_VERIFIED {
		return unverifiedResult(), nil
	}
	metadata, catalogErr := s.speechCatalog.ResolveTextContextMetadata(
		provider,
		resolvedModelID,
	)
	if catalogErr != nil {
		if errors.Is(catalogErr, catalog.ErrModelNotFound) || errors.Is(catalogErr, catalog.ErrModelContextWindowUnavailable) {
			return unverifiedResult(), nil
		}
		return publicChatTextContextMetadataResolution{}, grpcerr.WrapWithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MODULE_CONFIG_INVALID, catalogErr, grpcerr.ReasonOptions{
			ActionHint: "add_model_context_window_to_runtime_catalog",
			Message:    "runtime target catalog metadata could not be resolved",
		})
	}
	return publicChatTextContextMetadataResolution{
		contextWindow:  metadata.ContextWindowTokens,
		catalogVersion: metadata.CatalogVersion,
		modelRevision:  metadata.ModelRevision,
		provider:       metadata.Provider,
		targetRef:      resolvedTargetRef,
		release:        release,
	}, nil
}

func (s *Service) resolveExternalTextContextMetadata(
	ctx context.Context,
	modelID string,
) (publicChatTextContextMetadataResolution, error) {
	resolvedModelID := strings.TrimSpace(modelID)
	if resolvedModelID == "" {
		return publicChatTextContextMetadataResolution{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONFIG_INVALID)
	}
	provider := "external"
	catalogVersion := "unverified"
	modelRevision := "external"
	var contextWindow uint64
	if s != nil && s.externalExecSvc != nil {
		if intent, ok := executionintent.FromContext(ctx); ok && intent.IsExternal() {
			accountID := catalogSubjectUserIDFromContext(ctx)
			if accountID == "" {
				if runtimeSubject, ok := executionintent.RuntimeAccountSubjectFromContext(ctx); ok {
					accountID = runtimeSubject
				}
			}
			if accountID != "" {
				extRes, _, _ := s.externalExecSvc.ProjectEffectiveSelection(
					ctx,
					accountID,
					intent.ExternalExecutorRef,
					intent.ExternalTargetRef,
					aicapabilities.TextGenerate,
				)
				if extRes != nil {
					if kind := extRes.GetExecutor().GetAdapterKind(); kind != runtimev1.ExternalExecutorAdapterKind_EXTERNAL_EXECUTOR_ADAPTER_KIND_UNSPECIFIED {
						provider = strings.TrimPrefix(strings.ToLower(kind.String()), "external_executor_adapter_kind_")
					}
					if cw := extRes.GetTarget().GetCapabilityProfile().GetContextWindowTokens(); cw > 0 {
						contextWindow = cw
						catalogVersion = "external"
					}
				}
			}
		}
	}
	return publicChatTextContextMetadataResolution{
		contextWindow:  contextWindow,
		catalogVersion: catalogVersion,
		modelRevision:  modelRevision,
		provider:       provider,
		targetRef:      nil,
		release:        func() {},
	}, nil
}

// CloudProvider returns the underlying cloud provider for cross-service wiring (e.g., ConnectorService probe).
func (s *Service) CloudProvider() *nimillm.CloudProvider {
	if s == nil {
		return nil
	}
	return s.cloudProvider
}

// SetExternalExecutorService wires the Runtime-owned ExternalExecutor service
// into RuntimeAiService for AIConfig validation, projections, and execution.
func (s *Service) SetExternalExecutorService(svc *externalexecservice.Service) {
	if s == nil {
		return
	}
	s.externalExecSvc = svc
	if svc != nil && s.externalExecRegistry == nil {
		s.externalExecRegistry = svc.Registry()
	}
	if svc != nil {
		if err := s.ReconcileExternalCredentialCustody(); err != nil {
			s.logScenarioJobPersistenceFailure("recovered terminal External ScenarioJob credential custody could not be released", "error", err)
		}
	}
}

// ExternalExecutorService returns the wired ExternalExecutor service, if any.
func (s *Service) ExternalExecutorService() *externalexecservice.Service {
	if s == nil {
		return nil
	}
	return s.externalExecSvc
}

// SetExternalExecutorRegistry wires the ExternalExecutor adapter registry.
func (s *Service) SetExternalExecutorRegistry(reg *externalexec.Registry) {
	if s == nil {
		return
	}
	s.externalExecRegistry = reg
}

// ExternalExecutorRegistry returns the active ExternalExecutor adapter registry.
func (s *Service) ExternalExecutorRegistry() *externalexec.Registry {
	if s == nil {
		return nil
	}
	if s.externalExecRegistry != nil {
		return s.externalExecRegistry
	}
	if s.externalExecSvc != nil {
		return s.externalExecSvc.Registry()
	}
	return nil
}

// SpeechCatalogResolver exposes the runtime speech catalog resolver for other
// runtime services (for example connector config surfaces).
func (s *Service) SpeechCatalogResolver() *catalog.Resolver {
	return s.speechCatalog
}

func (s *Service) RunVoiceAssetDeleteReconciliationLoop(ctx context.Context) {
	if s == nil {
		return
	}
	interval := s.voiceAssetDeleteReconciliationInterval
	if interval <= 0 {
		interval = defaultVoiceAssetDeleteReconciliationInterval
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			sweepCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
			s.reconcilePendingVoiceAssetDeletes(sweepCtx, maxVoiceAssetReconciliationSweep)
			s.reconcileUnpublishedVoiceDeletes(sweepCtx, maxVoiceAssetReconciliationSweep)
			cancel()
		}
	}
}

func (s *Service) recordStreamSimulation(appID string, subjectUserID string, requestedModelID string, resolvedModelID string) {
	if s.audit == nil {
		return
	}
	payload, _ := structpb.NewStruct(map[string]any{
		"requestedModelId": strings.TrimSpace(requestedModelID),
		"resolvedModelId":  strings.TrimSpace(resolvedModelID),
	})
	s.audit.AppendEvent(&runtimev1.AuditEventRecord{
		AuditId:       ulid.Make().String(),
		AppId:         strings.TrimSpace(appID),
		SubjectUserId: strings.TrimSpace(subjectUserID),
		Domain:        "runtime.ai",
		Operation:     "stream_simulated",
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       ulid.Make().String(),
		Timestamp:     timestamppb.New(time.Now().UTC()),
		Payload:       payload,
	})
}
