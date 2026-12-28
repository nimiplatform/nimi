package app

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappkernel"
	"github.com/nimiplatform/nimi/runtime/internal/nimiappinstall"
	"github.com/nimiplatform/nimi/runtime/internal/protectedlocal"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	"github.com/nimiplatform/nimi/runtime/internal/rpcctx"
	runtimeagentservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeagent"
	runtimeartifactservice "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"github.com/nimiplatform/nimi/runtime/internal/streamutil"
	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type trustedInternalCallerContextKey struct{}

type trustedInternalCaller struct {
	appID string
}

func (s *Service) CheckSyncDataRoot(dataRoot string) error {
	if s == nil {
		return errors.New("App storage owner is unavailable")
	}
	configured := filepath.Clean(strings.TrimSpace(s.appStorageDataRoot))
	expected := filepath.Clean(strings.TrimSpace(dataRoot))
	equal := configured == expected
	if runtime.GOOS == "windows" {
		equal = strings.EqualFold(configured, expected)
	}
	if configured == "." || expected == "." || !filepath.IsAbs(configured) || !equal {
		return errors.New("App storage owner is not bound to the current data-root activation")
	}
	managedRoot := filepath.Join(s.appStorageStateDirectory(), "managed-app-storage")
	info, err := os.Lstat(managedRoot)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("managed App storage root is not a direct directory")
	}
	return nil
}

func (s *Service) CheckSharedPrograms(ctx context.Context) error {
	if s.appInstallCoordinator == nil {
		return nil
	}
	return s.appInstallCoordinator.CheckSharedPrograms(ctx)
}

func (s *Service) CheckSyncManagedOwner(ctx context.Context, dataRoot string, owner appstorage.ManagedOwner) (bool, error) {
	if err := s.CheckSyncDataRoot(dataRoot); err != nil {
		return false, err
	}
	if s.localAppJSONStoreErr != nil || s.localAppJSONStore == nil {
		return false, appstorage.ErrLocalAppJSONUnavailable
	}
	owner, err := s.resolveSaveOwner(ctx, owner)
	if err != nil {
		return false, err
	}
	exists, err := s.localAppJSONStore.Inspect(ctx, owner)
	if err != nil || !exists {
		return exists, err
	}
	assets, err := s.localAppAssets()
	if err != nil {
		return true, err
	}
	if _, _, err := assets.Usage(ctx, owner); err != nil {
		return true, err
	}
	return true, nil
}

type Option func(*Service)

type subscriber struct {
	id                   uint64
	appID                string
	subjectUserID        string
	conversationAnchorID string
	fromAppFilter        map[string]bool
	relay                *streamutil.Relay[*runtimev1.AppMessageEvent]
}

type InternalConsumer func(context.Context, *runtimev1.AppMessageEvent) error

type formalAppConnectionKey struct {
	desktop     *protectedlocal.Connection
	appID       string
	bindingSlot string
}

type formalAppBinding struct {
	mu         sync.Mutex
	connection *protectedlocal.LocalAppConnection
}

// Service implements RuntimeAppService with in-memory pub/sub channels.
type Service struct {
	runtimev1.UnimplementedRuntimeAppServiceServer
	runtimev1.UnimplementedRuntimeDevelopmentServiceServer
	runtimev1.UnimplementedRuntimeAppPackageServiceServer
	logger *slog.Logger
	audit  *auditlog.Store

	mu                          sync.RWMutex
	nextSeq                     uint64
	nextSubID                   uint64
	subscribers                 map[uint64]subscriber
	internalConsumers           map[string]InternalConsumer
	now                         func() time.Time
	rateLimiter                 *appRateLimiter
	loopDetector                *appLoopDetector
	appStorageDataRoot          string
	appStorageStateRoot         string
	accountProjection           runtimeAccountProjectionProvider
	accountSecurity             runtimeAccountSecurityContextProvider
	localDevelopment            *localDevelopmentStore
	localDevelopmentRegistry    *protectedlocal.LocalAppLaunchRegistry
	localDevelopmentVerifier    protectedlocal.LocalDevelopmentProcessVerifier
	directLocalAppLaunches      *protectedlocal.DirectLocalAppLaunches
	perUserRuntimeRebind        bool
	localDevelopmentArtifacts   runtimeartifactservice.Store
	localAppKernel              *localappkernel.Kernel
	approvedAppCatalog          ApprovedAppCatalogProvider
	appInstallCoordinator       *nimiappinstall.Coordinator
	managedWebCarrierResolver   protectedlocal.ManagedWebCarrierResolver
	homeHarness                 *nimiappinstall.InstalledLaunch
	formalAppReleaseResolver    FormalAppReleaseResolver
	formalAppSourceDevelopment  bool
	sourceDevelopmentHosts      map[string]protectedlocal.Identifier // guarded by installedAppRegistrationMu
	localAppJSONStore           *appstorage.LocalAppJSONStore
	localAppJSONStoreErr        error
	finderViews                 appstorage.AssetRevealViews
	localAppAssetStoreOnce      sync.Once
	localAppAssetStore          *appstorage.AssetStore
	localAppAssetStoreErr       error
	localAppAssetPolicy         appstorage.AssetPolicy
	localAppSessionRebindMu     sync.Mutex
	localAppRebindVerifier      func(context.Context, *protectedlocal.LocalAppConnection, localAppRuntimeSession) (localappkernel.Registration, error)
	installedProcessVerifier    func(context.Context, uint32, protectedlocal.InstalledAppProcessPolicy) (protectedlocal.ProcessTuple, protectedlocal.DesktopProcessLiveness, error)
	localAppSessionMu           sync.RWMutex
	localAppSessions            map[*protectedlocal.LocalAppConnection]localAppRuntimeSession
	remoteAppSessions           sync.Map
	developmentRegistrationMu   sync.Mutex
	localDevWebPeers            localDevWebPeerManager
	localAppSessionEntropy      io.Reader
	localAppSessionTTL          time.Duration
	localAppRuntimeGeneration   uint64
	installedAppRegistrationMu  sync.Mutex
	installedLaunchMu           sync.Mutex
	installedLaunches           map[protectedlocal.Identifier]*installedAppLaunch
	formalAppMu                 sync.Mutex
	formalApps                  map[formalAppConnectionKey]*formalAppBinding
	catalogRefreshMu            sync.Mutex
	catalogRefreshPersistMu     sync.Mutex
	catalogRefreshClosed        bool
	catalogRefreshQuiesced      bool
	catalogRefreshResumePending bool
	catalogRefreshDrainDone     chan struct{}
	catalogRefreshCtx           context.Context
	catalogRefreshCancel        context.CancelFunc
	catalogRefreshWG            sync.WaitGroup
	catalogRefreshFlight        *approvedAppCatalogRefreshFlight
	catalogRefreshCompleted     bool
	catalogLastLiveResponse     *catalogView
	catalogLastRefreshErr       error
	catalogLastRefreshAt        time.Time
}

// WithAuditStore binds the Runtime audit plane that records the App owner's
// sensitive commits, such as developer-mode changes.
func WithAuditStore(store *auditlog.Store) Option {
	return func(s *Service) {
		s.audit = store
	}
}

func WithClock(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.now = now
		}
	}
}

// WithAppStorageDataRoot injects the product-selected nimi_data root used for
// app-scoped storage projections. The active path is local development;
// ordinary package release roots are deferred and absent.
func WithAppStorageDataRoot(dataRootRef string) Option {
	return func(s *Service) {
		s.appStorageDataRoot = strings.TrimSpace(dataRootRef)
	}
}

func WithAppStorageStateDirectory(directory string) Option {
	return func(s *Service) { s.appStorageStateRoot = directory }
}

func (s *Service) appStorageStateDirectory() string {
	if s.appStorageStateRoot != "" {
		return s.appStorageStateRoot
	}
	return s.appStorageDataRoot
}

func WithNativeAssetReveals(views appstorage.AssetRevealViews) Option {
	return func(s *Service) { s.finderViews = views }
}

func WithLocalAppAssetPolicy(policy appstorage.AssetPolicy) Option {
	return func(s *Service) {
		s.localAppAssetPolicy = policy
	}
}

func WithRuntimeAccountProjectionProvider(provider runtimeAccountProjectionProvider) Option {
	return func(s *Service) {
		s.accountProjection = provider
		if security, ok := provider.(runtimeAccountSecurityContextProvider); ok {
			s.accountSecurity = security
		}
	}
}

func WithLocalDevelopmentAuthority(store *localDevelopmentStore, registry *protectedlocal.LocalAppLaunchRegistry, verifier protectedlocal.LocalDevelopmentProcessVerifier, artifacts runtimeartifactservice.Store) Option {
	return func(s *Service) {
		s.localDevelopment = store
		s.localDevelopmentRegistry = registry
		s.localDevelopmentVerifier = verifier
		s.localDevelopmentArtifacts = artifacts
	}
}

func WithDirectLocalDevelopmentAuthority(store *localDevelopmentStore, launches *protectedlocal.DirectLocalAppLaunches, artifacts runtimeartifactservice.Store) Option {
	return func(s *Service) {
		s.localDevelopment = store
		s.directLocalAppLaunches = launches
		s.localDevelopmentArtifacts = artifacts
	}
}

func WithPerUserRuntimeRebind(enabled bool) Option {
	return func(s *Service) {
		s.perUserRuntimeRebind = enabled
	}
}

func WithLocalAppKernel(kernel *localappkernel.Kernel) Option {
	return func(s *Service) {
		s.localAppKernel = kernel
	}
}

func WithLocalDevelopmentWebPeers(manager localDevWebPeerManager) Option {
	return func(s *Service) {
		s.localDevWebPeers = manager
	}
}

func (s *Service) SetLocalDevelopmentWebPeers(manager localDevWebPeerManager) {
	if s == nil {
		return
	}
	s.localDevWebPeers = manager
}

func WithApprovedAppCatalogProvider(provider ApprovedAppCatalogProvider) Option {
	return func(s *Service) {
		s.approvedAppCatalog = provider
	}
}

func WithAppInstallCoordinator(coordinator *nimiappinstall.Coordinator) Option {
	return func(s *Service) {
		s.appInstallCoordinator = coordinator
	}
}

func WithManagedWebCarrierResolver(resolver protectedlocal.ManagedWebCarrierResolver) Option {
	return func(s *Service) {
		s.managedWebCarrierResolver = resolver
	}
}

func (s *Service) resolveManagedWebCarrier(ctx context.Context) (protectedlocal.ManagedWebCarrier, error) {
	if s != nil && s.managedWebCarrierResolver != nil {
		return s.managedWebCarrierResolver.ResolveManagedWebCarrier(ctx)
	}
	return protectedlocal.ResolveManagedWebCarrier(ctx)
}

func (s *Service) resolveLocalDevelopmentHostExecutable(ctx context.Context, project localDevelopmentProjectSnapshot) (string, error) {
	if project.ManagedWeb {
		if project.ShellKind != runtimev1.LocalDevelopmentShellKind_LOCAL_DEVELOPMENT_SHELL_KIND_ELECTRON {
			return "", errLocalDevelopmentProjectChanged
		}
		carrier, err := s.resolveManagedWebCarrier(ctx)
		if err != nil || !carrier.Valid() {
			return "", errLocalDevelopmentProjectChanged
		}
		return carrier.ExecutablePath, nil
	}
	return localDevelopmentHostExecutable(project)
}

func WithFormalAppReleaseResolver(resolver FormalAppReleaseResolver) Option {
	return func(s *Service) {
		s.formalAppReleaseResolver = resolver
		s.formalAppSourceDevelopment = false
	}
}

// WithSourceDevelopmentAppResolver is supplied only by the verified source
// Runtime composition. It changes platform input, never App access semantics.
func WithSourceDevelopmentAppResolver(resolver FormalAppReleaseResolver) Option {
	return func(s *Service) {
		s.formalAppReleaseResolver = resolver
		s.formalAppSourceDevelopment = true
	}
}

func WithLocalAppSessionRuntime(entropy io.Reader, ttl time.Duration) Option {
	return func(s *Service) {
		if entropy != nil {
			s.localAppSessionEntropy = entropy
		}
		if ttl > 0 {
			s.localAppSessionTTL = ttl
		}
	}
}

func New(logger *slog.Logger, opts ...Option) *Service {
	catalogCtx, catalogCancel := context.WithCancel(context.Background())
	svc := &Service{
		logger:                 logger,
		subscribers:            make(map[uint64]subscriber),
		internalConsumers:      make(map[string]InternalConsumer),
		now:                    time.Now,
		rateLimiter:            newAppRateLimiter(),
		loopDetector:           newAppLoopDetector(),
		localAppSessions:       make(map[*protectedlocal.LocalAppConnection]localAppRuntimeSession),
		formalApps:             make(map[formalAppConnectionKey]*formalAppBinding),
		localAppSessionEntropy: rand.Reader,
		localAppSessionTTL:     10 * time.Minute,
		catalogRefreshCtx:      catalogCtx,
		catalogRefreshCancel:   catalogCancel,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(svc)
		}
	}
	svc.localAppJSONStore, svc.localAppJSONStoreErr = appstorage.NewLocalAppJSONStore(svc.appStorageStateDirectory())
	return svc
}

// CloseLocalAppStorage is called after transport draining. Forced transport
// stop does not prove synchronous filesystem work has returned, so the owner
// rejects further acquisitions and waits for its real holders before release.
func (s *Service) CloseLocalAppStorage() {
	if s == nil {
		return
	}
	s.closeApprovedAppCatalogRefresh()
	if s.localAppJSONStore != nil {
		s.localAppJSONStore.Close()
	}
}

// Close stops background catalog refresh work and closes App storage owners.
func (s *Service) Close() {
	s.CloseLocalAppStorage()
}

func WithTrustedInternalCaller(ctx context.Context, appID string) context.Context {
	trimmed := strings.TrimSpace(appID)
	if trimmed == "" {
		return ctx
	}
	if ctx == nil {
		ctx = context.Background()
	}
	return context.WithValue(ctx, trustedInternalCallerContextKey{}, trustedInternalCaller{appID: trimmed})
}

func (s *Service) SendAppMessage(ctx context.Context, req *runtimev1.SendAppMessageRequest) (*runtimev1.SendAppMessageResponse, error) {
	if req == nil {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if connection, protected := protectedlocal.LocalAppConnectionFromContext(ctx); protected && connection != nil {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	protectedPrincipal, protectedAuthorized := protectedprincipal.AttachedToContext(ctx)
	if protectedAuthorized && !protectedPrincipal.Valid() {
		return nil, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if protectedAuthorized {
		candidateFromAppID := strings.TrimSpace(req.GetFromAppId())
		if !runtimeagentservice.IsPublicChatIngressMessageType(strings.TrimSpace(req.GetMessageType())) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		if (candidateFromAppID != "" && candidateFromAppID != protectedPrincipal.AppID) ||
			strings.TrimSpace(req.GetToAppId()) != "runtime.agent" {
			return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		cloned, ok := proto.Clone(req).(*runtimev1.SendAppMessageRequest)
		if !ok {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		cloned.FromAppId = protectedPrincipal.AppID
		cloned.SubjectUserId = protectedPrincipal.AccountID
		req = cloned
	}
	fromAppID := strings.TrimSpace(req.GetFromAppId())
	toAppID := strings.TrimSpace(req.GetToAppId())
	subjectUserID := strings.TrimSpace(req.GetSubjectUserId())
	messageType := strings.TrimSpace(req.GetMessageType())
	conversationBroadcast := toAppID == "" && isTrustedInternalCaller(ctx, fromAppID) && runtimeAgentConversationBroadcastEnvelope(
		fromAppID, subjectUserID, messageType, req.GetPayload(),
	)
	if fromAppID == "" || (toAppID == "" && !conversationBroadcast) {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if contextAppID := appIDFromContext(ctx); contextAppID != "" && contextAppID != fromAppID {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	trustedInternal := isTrustedInternalCaller(ctx, fromAppID)
	if !protectedAuthorized && !trustedInternal && toAppID != "runtime.agent" {
		return nil, grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}

	if toAppID == "runtime.agent" {
		if !runtimeagentservice.IsPublicChatIngressMessageType(messageType) {
			return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		if err := validateRuntimeAgentAccess(ctx, fromAppID, requiredRuntimeAgentSendScope(messageType)); err != nil {
			return nil, err
		}
	}

	if payload := req.GetPayload(); payload != nil && proto.Size(payload) > maxPayloadBytes {
		return nil, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_APP_MESSAGE_PAYLOAD_TOO_LARGE)
	}

	now := s.now().UTC()
	if !s.rateLimiter.Allow(fromAppID, now) {
		return nil, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_APP_MESSAGE_RATE_LIMITED)
	}
	if !s.loopDetector.Allow(fromAppID, toAppID, now) {
		return nil, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_APP_MESSAGE_LOOP_DETECTED)
	}

	messageID := ulid.Make().String()
	traceID := ulid.Make().String()

	receivedEvent := &runtimev1.AppMessageEvent{
		EventType:     runtimev1.AppMessageEventType_APP_MESSAGE_EVENT_RECEIVED,
		MessageId:     messageID,
		FromAppId:     fromAppID,
		ToAppId:       toAppID,
		SubjectUserId: subjectUserID,
		MessageType:   messageType,
		Payload:       clonePayload(req.GetPayload()),
		ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
		TraceId:       traceID,
		Timestamp:     timestamppb.New(now),
	}
	if consumer := s.internalConsumer(toAppID); consumer != nil {
		if err := consumer(ctx, cloneEvent(receivedEvent)); err != nil {
			return nil, err
		}
	}
	s.publish(receivedEvent)

	if req.GetRequireAck() {
		s.publish(&runtimev1.AppMessageEvent{
			EventType:     runtimev1.AppMessageEventType_APP_MESSAGE_EVENT_ACKED,
			MessageId:     messageID,
			FromAppId:     fromAppID,
			ToAppId:       toAppID,
			SubjectUserId: subjectUserID,
			MessageType:   messageType,
			ReasonCode:    runtimev1.ReasonCode_ACTION_EXECUTED,
			TraceId:       traceID,
			Timestamp:     timestamppb.New(s.now().UTC()),
		})
	}

	s.logger.Info(
		"app message sent",
		"message_id", messageID,
		"from_app_id", fromAppID,
		"to_app_id", toAppID,
		"subject_user_id", subjectUserID,
		"message_type", messageType,
	)
	return &runtimev1.SendAppMessageResponse{
		MessageId:  messageID,
		Accepted:   true,
		ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED,
	}, nil
}

func (s *Service) RegisterInternalConsumer(appID string, consumer InternalConsumer) {
	key := strings.TrimSpace(appID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if key == "" || consumer == nil {
		delete(s.internalConsumers, key)
		return
	}
	s.internalConsumers[key] = consumer
}

func (s *Service) HasInternalConsumer(appID string) bool {
	return s.internalConsumer(strings.TrimSpace(appID)) != nil
}

func (s *Service) SubscribeAppMessages(req *runtimev1.SubscribeAppMessagesRequest, stream runtimev1.RuntimeAppService_SubscribeAppMessagesServer) error {
	if req == nil {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if connection, protected := protectedlocal.LocalAppConnectionFromContext(stream.Context()); protected && connection != nil {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_OPERATION_UNAVAILABLE)
	}
	protectedPrincipal, protectedAuthorized := protectedprincipal.AttachedToContext(stream.Context())
	if protectedAuthorized && !protectedPrincipal.Valid() {
		return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if protectedAuthorized {
		candidateAppID := strings.TrimSpace(req.GetAppId())
		if (candidateAppID != "" && candidateAppID != protectedPrincipal.AppID) ||
			len(req.GetFromAppIds()) != 1 ||
			strings.TrimSpace(req.GetFromAppIds()[0]) != "runtime.agent" {
			return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
		}
		cloned, ok := proto.Clone(req).(*runtimev1.SubscribeAppMessagesRequest)
		if !ok {
			return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
		}
		cloned.AppId = protectedPrincipal.AppID
		cloned.SubjectUserId = protectedPrincipal.AccountID
		req = cloned
	}
	if strings.TrimSpace(req.GetAppId()) == "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if strings.TrimSpace(req.GetCursor()) != "" {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_PROTOCOL_ENVELOPE_INVALID)
	}
	if contextAppID := appIDFromContext(stream.Context()); contextAppID != "" && contextAppID != strings.TrimSpace(req.GetAppId()) {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	trustedInternal := isTrustedInternalCaller(stream.Context(), strings.TrimSpace(req.GetAppId()))
	if subscribesRuntimeAgent(req) {
		if err := validateRuntimeAgentAccess(stream.Context(), strings.TrimSpace(req.GetAppId()), "runtime.agent.turn.read"); err != nil {
			return err
		}
	} else if !protectedAuthorized && !trustedInternal {
		return grpcerr.WithReasonCode(codes.Unauthenticated, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
	}
	if err := stream.SendHeader(metadata.MD{}); err != nil {
		return err
	}
	sub := s.addSubscriber(req)
	defer s.removeSubscriber(sub.id)

	err := sub.relay.Run(stream.Context(), func(event *runtimev1.AppMessageEvent) error {
		return stream.Send(event)
	})
	if err == nil && rpcctx.WasServerShutdown(stream.Context()) {
		return rpcctx.ServerShutdownError()
	}
	return err
}

func appIDFromContext(ctx context.Context) string {
	md, ok := metadata.FromIncomingContext(ctx)
	if !ok {
		return ""
	}
	values := md.Get("x-nimi-app-id")
	if len(values) == 0 {
		return ""
	}
	return strings.TrimSpace(values[0])
}

func isTrustedInternalCaller(ctx context.Context, appID string) bool {
	if ctx == nil {
		return false
	}
	caller, ok := ctx.Value(trustedInternalCallerContextKey{}).(trustedInternalCaller)
	if !ok {
		return false
	}
	return strings.TrimSpace(caller.appID) != "" && strings.TrimSpace(caller.appID) == strings.TrimSpace(appID)
}

func (s *Service) addSubscriber(req *runtimev1.SubscribeAppMessagesRequest) subscriber {
	filter := make(map[string]bool, len(req.GetFromAppIds()))
	for _, appID := range req.GetFromAppIds() {
		trimmed := strings.TrimSpace(appID)
		if trimmed == "" {
			continue
		}
		filter[trimmed] = true
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	s.nextSubID++
	sub := subscriber{
		id:                   s.nextSubID,
		appID:                strings.TrimSpace(req.GetAppId()),
		subjectUserID:        strings.TrimSpace(req.GetSubjectUserId()),
		conversationAnchorID: strings.TrimSpace(req.GetConversationAnchorId()),
		fromAppFilter:        filter,
		relay: streamutil.NewRelay(streamutil.RelayOptions[*runtimev1.AppMessageEvent]{
			Budget:              32,
			MaxConsecutiveDrops: 3,
			CloseErr:            status.Error(codes.ResourceExhausted, "slow consumer"),
		}),
	}
	s.subscribers[sub.id] = sub
	return sub
}

func (s *Service) removeSubscriber(id uint64) {
	s.mu.Lock()
	defer s.mu.Unlock()

	sub, exists := s.subscribers[id]
	if !exists {
		return
	}
	delete(s.subscribers, id)
	sub.relay.Close()
}

func (s *Service) publish(event *runtimev1.AppMessageEvent) {
	s.mu.Lock()
	s.nextSeq++
	event.Sequence = s.nextSeq

	targets := make([]subscriber, 0, len(s.subscribers))
	for _, sub := range s.subscribers {
		targets = append(targets, sub)
	}
	s.mu.Unlock()

	for _, sub := range targets {
		if !matches(sub, event) {
			continue
		}
		if err := sub.relay.Enqueue(cloneEvent(event)); err != nil && s.logger != nil {
			s.logger.Warn("app subscriber relay closed", "subscriber_id", sub.id, "error", err)
		}
	}
}

func (s *Service) internalConsumer(appID string) InternalConsumer {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.internalConsumers[strings.TrimSpace(appID)]
}

func matches(sub subscriber, event *runtimev1.AppMessageEvent) bool {
	if runtimeAgentConversationBroadcastEvent(event) {
		if !sub.fromAppFilter[runtimeagentservice.PublicChatRuntimeAppID] ||
			sub.subjectUserID == "" || sub.subjectUserID != strings.TrimSpace(event.GetSubjectUserId()) {
			return false
		}
		fields := event.GetPayload().GetFields()
		if sub.conversationAnchorID != "" && sub.conversationAnchorID != strings.TrimSpace(fields["conversation_anchor_id"].GetStringValue()) {
			return false
		}
		return true
	}
	if sub.appID != "" && sub.appID != event.GetToAppId() {
		return false
	}
	if sub.subjectUserID != "" && sub.subjectUserID != event.GetSubjectUserId() {
		return false
	}
	if len(sub.fromAppFilter) > 0 && !sub.fromAppFilter[event.GetFromAppId()] {
		return false
	}
	return true
}

func runtimeAgentConversationBroadcastEnvelope(fromAppID string, subjectUserID string, messageType string, payload *structpb.Struct) bool {
	if strings.TrimSpace(fromAppID) != runtimeagentservice.PublicChatRuntimeAppID ||
		strings.TrimSpace(subjectUserID) == "" || payload == nil {
		return false
	}
	trimmedType := strings.TrimSpace(messageType)
	if !strings.HasPrefix(trimmedType, "runtime.agent.turn.") && !strings.HasPrefix(trimmedType, "runtime.agent.presentation.") {
		return false
	}
	fields := payload.GetFields()
	return strings.TrimSpace(fields["conversation_anchor_id"].GetStringValue()) != ""
}

func runtimeAgentConversationBroadcastEvent(event *runtimev1.AppMessageEvent) bool {
	return event != nil && strings.TrimSpace(event.GetToAppId()) == "" && runtimeAgentConversationBroadcastEnvelope(
		event.GetFromAppId(), event.GetSubjectUserId(), event.GetMessageType(), event.GetPayload(),
	)
}

func cloneEvent(event *runtimev1.AppMessageEvent) *runtimev1.AppMessageEvent {
	cloned := proto.Clone(event)
	out, ok := cloned.(*runtimev1.AppMessageEvent)
	if !ok {
		return &runtimev1.AppMessageEvent{}
	}
	return out
}

func clonePayload(input *structpb.Struct) *structpb.Struct {
	if input == nil {
		return nil
	}
	cloned := proto.Clone(input)
	out, ok := cloned.(*structpb.Struct)
	if !ok {
		return nil
	}
	return out
}

func subscribesRuntimeAgent(req *runtimev1.SubscribeAppMessagesRequest) bool {
	for _, appID := range req.GetFromAppIds() {
		if strings.TrimSpace(appID) == "runtime.agent" {
			return true
		}
	}
	return false
}

func requiredRuntimeAgentSendScope(messageType string) string {
	return "runtime.agent.turn.write"
}

func validateRuntimeAgentAccess(ctx context.Context, appID string, requiredScope string) error {
	if envelope.HasValidatedProtectedCapability(ctx, appID, requiredScope) {
		return nil
	}
	return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_PRINCIPAL_UNAUTHORIZED)
}
