package grpcserver

import (
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/structpb"
)

func TestRemotePersonalWorkspaceMethods(t *testing.T) {
	for _, tc := range []struct {
		method  string
		request proto.Message
		ingress localappop.Ingress
	}{
		{protectedPersonalReadinessMethod, &runtimev1.GetPersonalAgentReadinessRequest{}, localappop.IngressPersonalAgentReadiness},
		{protectedPersonalPinMethod, &runtimev1.SetPersonalAgentPinRequest{}, localappop.IngressPersonalAgentPin},
		{protectedAgentSessionRouteSubmitMethod, &runtimev1.RouteAndSubmitInputRequest{}, localappop.IngressAgentSessionRouteSubmit},
		{protectedAgentSessionSplitRedirectMethod, &runtimev1.SplitOrRedirectInputRequest{}, localappop.IngressAgentSessionSplitRedirect},
		{protectedAgentSessionSubmissionLookupMethod, &runtimev1.LookupSessionSubmissionRequest{}, localappop.IngressAgentSessionSubmissionLookup},
		{protectedAgentSessionAttachmentUploadMethod, &runtimev1.UploadWorkAttachmentRequest{}, localappop.IngressAgentSessionAttachmentUpload},
		{protectedAgentSessionAttachmentReadMethod, &runtimev1.ReadWorkAttachmentRequest{}, localappop.IngressAgentSessionAttachmentRead},
		{protectedAgentSessionBrainEventsMethod, &runtimev1.SubscribeBrainSessionEventsRequest{}, localappop.IngressAgentSessionBrainEventsSubscribe},
		{protectedAgentSessionBrainTurnStopMethod, &runtimev1.StopBrainSessionTurnRequest{}, localappop.IngressAgentSessionBrainTurnStop},
		{protectedAgentSessionHandoffReceiverGetMethod, &runtimev1.GetSelectedPcWorkHandoffReceiverRequest{}, localappop.IngressAgentSessionHandoffReceiverGet},
		{protectedAgentSessionGetMethod, &runtimev1.GetSessionRequest{}, localappop.IngressAgentSessionGet},
		{protectedAgentSessionListMethod, &runtimev1.ListSessionsRequest{}, localappop.IngressAgentSessionList},
		{protectedAgentSessionOverviewWatchMethod, &runtimev1.WatchSessionOverviewRequest{}, localappop.IngressAgentSessionOverviewWatch},
	} {
		ingress, enabled := remoteAppIngress(tc.method, tc.request, tc.method == protectedAgentSessionOverviewWatchMethod || tc.method == protectedAgentSessionBrainEventsMethod)
		if !enabled || ingress != tc.ingress || !remoteAppMethodSupported(tc.method) || remoteManagerMethodSupported(tc.method) {
			t.Fatalf("unexpected remote eligibility for %s", tc.method)
		}
	}
	for _, method := range []string{protectedAgentSessionUpdateMethod, protectedAgentSessionDeleteMethod} {
		if remoteAppMethodSupported(method) || remoteManagerMethodSupported(method) {
			t.Fatalf("unexpected remote write: %s", method)
		}
	}
}

func TestRemoteStreamOwnersUseTheNativeStreamAdmissionBoundary(t *testing.T) {
	for _, item := range []struct {
		method  string
		request proto.Message
		ingress localappop.Ingress
	}{
		{protectedStreamTextTurnMethod, &runtimev1.StreamLocalAppTextTurnRequest{}, localappop.IngressTextTurnStream},
		{protectedSubscribeScenarioJobMethod, &runtimev1.SubscribeLocalAppScenarioJobEventsRequest{}, localappop.IngressScenarioJobSubscribe},
		{protectedSubscribeConversationMethod, &runtimev1.SubscribeLocalAppConversationEventsRequest{}, localappop.IngressConversationEventsSubscribe},
		{protectedReadLocalAppAssetMethod, &runtimev1.ReadLocalAppAssetRequest{}, localappop.IngressStorageAssetRead},
		{protectedWriteLocalAppAssetMethod, &runtimev1.WriteLocalAppAssetRequest{}, localappop.IngressStorageAssetWrite},
		{protectedUploadLocalAppArtifactStreamMethod, &runtimev1.UploadLocalAppArtifactStreamRequest{}, localappop.IngressArtifactUploadStream},
		{protectedCommitPresentationMethod, &runtimev1.CommitLocalAppAgentPresentationRequest{}, localappop.IngressAgentPresentationCommit},
		{protectedAgentBodyOutboxSubscribeMethod, &runtimev1.SubscribeBodyOutboxRequest{CapabilityNamespace: "app.example.execute"}, localappop.IngressAgentBodyAppOutboxSubscribe},
		{protectedAgentBodyStepStreamMethod, &runtimev1.StreamLocalAgentBodyStepRequest{CapabilityNamespace: "app.example.execute"}, localappop.IngressAgentBodyAppStepStream},
		{protectedIntegrationSnapshotsMethod, &runtimev1.SubscribeIntegrationSnapshotsRequest{}, localappop.IngressIntegrationSnapshotsSubscribe},
		{protectedSubscribeAppActivityChangesMethod, &runtimev1.SubscribeAppActivityChangesRequest{}, localappop.IngressAppActivitySubscribe},
	} {
		classified, enabled := remoteAppIngress(item.method, item.request, true)
		if !enabled || classified != item.ingress {
			t.Fatalf("stream %s did not reach its existing operation owner", item.method)
		}
		if _, enabled := remoteAppIngress(item.method, item.request, false); enabled {
			t.Fatal("stream was admitted as a unary operation")
		}
	}
	if _, enabled := remoteAppIngress("/unknown/stream", &runtimev1.StreamLocalAppTextTurnRequest{}, true); enabled {
		t.Fatal("unknown stream owner was admitted")
	}
}

func TestRemoteStreamInputRejectsUnknownFieldsBeforeOwnerDelivery(t *testing.T) {
	media := &runtimev1.UploadLocalAppArtifactStreamRequest{Payload: &runtimev1.UploadLocalAppArtifactStreamRequest_Chunk{
		Chunk: &runtimev1.UploadArtifactChunk{Sequence: 1, Bytes: []byte("media")},
	}}
	asset := &runtimev1.WriteLocalAppAssetRequest{Frame: &runtimev1.WriteLocalAppAssetRequest_BodyChunk{BodyChunk: []byte("data")}}
	for _, frame := range []proto.Message{asset, media} {
		raw, err := proto.Marshal(frame)
		if err != nil {
			t.Fatal(err)
		}
		received := frame.ProtoReflect().New().Interface()
		if err := decodeRemoteStreamInput(raw, received); err != nil || !proto.Equal(received, frame) {
			t.Fatalf("valid frame rejected: %v", err)
		}
		if err := decodeRemoteStreamInput(append(raw, 0xf8, 0x07, 1), received); err == nil {
			t.Fatal("unknown outer field reached the owner")
		}
	}
	media.GetChunk().ProtoReflect().SetUnknown([]byte{0xf8, 0x07, 1})
	raw, err := proto.Marshal(media)
	if err != nil {
		t.Fatal(err)
	}
	if err := decodeRemoteStreamInput(raw, &runtimev1.UploadLocalAppArtifactStreamRequest{}); err == nil {
		t.Fatal("unknown chunk field reached the owner")
	}
}

func TestRemoteAssetWriteUsesOriginalStreamingOwner(t *testing.T) {
	dispatcher := newRemoteDispatcher(nil, nil, nil)
	dispatcher.register(nil, &runtimev1.RuntimeAppService_ServiceDesc)
	method, ok := dispatcher.methods[protectedWriteLocalAppAssetMethod]
	if !ok || method.stream == nil || !method.stream.ClientStreams || method.stream.ServerStreams || !remoteAppMethodSupported(protectedWriteLocalAppAssetMethod) {
		t.Fatal("the existing App asset client-stream owner is unavailable")
	}
}

func TestRemoteAgentWorkUsesDeclaredAgentServiceOperations(t *testing.T) {
	dispatcher := newRemoteDispatcher(nil, nil, nil)
	dispatcher.register(nil, &runtimev1.RuntimeAgentService_ServiceDesc)
	for method, expected := range map[string]localappop.Ingress{
		protectedAgentWorkReferenceListMethod:    localappop.IngressAgentWorkReferenceList,
		protectedAgentWorkStartMethod:            localappop.IngressAgentWorkStart,
		protectedAgentWorkGetMethod:              localappop.IngressAgentWorkGet,
		protectedAgentWorkStatusGetMethod:        localappop.IngressAgentWorkStatusGet,
		protectedAgentWorkToolCallsListMethod:    localappop.IngressAgentWorkToolCallsList,
		protectedAgentWorkToolResultSubmitMethod: localappop.IngressAgentWorkToolResultSubmit,
		protectedAgentWorkCancelMethod:           localappop.IngressAgentWorkCancel,
		protectedAgentWorkEventsSubscribeMethod:  localappop.IngressAgentWorkEventsSubscribe,
	} {
		t.Run(method, func(t *testing.T) {
			rpc, registered := dispatcher.methods[method]
			if !registered || !remoteAppMethodSupported(method) || remoteManagerMethodSupported(method) {
				t.Fatal("unexpected ordinary App or manager carrier for registered method")
			}
			stream := method == protectedAgentWorkEventsSubscribeMethod
			if (rpc.stream != nil) != stream || (stream && (!rpc.stream.ServerStreams || rpc.stream.ClientStreams)) {
				t.Fatal("unexpected Agent Work RPC cardinality")
			}
			ingress, enabled := remoteAppIngress(method, rpc.input.New().Interface(), stream)
			if !enabled || ingress != expected {
				t.Fatalf("got ingress %v, owner enabled %v", ingress, enabled)
			}
		})
	}
}

func TestRemoteIntegrationUsesOnlyExistingConsumerIngress(t *testing.T) {
	methods := []struct {
		name    string
		request proto.Message
		ingress localappop.Ingress
	}{
		{"ListIntegrationCatalog", &runtimev1.ListIntegrationCatalogRequest{}, localappop.IngressIntegrationCatalogList},
		{"ListIntegrationConnections", &runtimev1.ListIntegrationConnectionsRequest{}, localappop.IngressIntegrationConnectionList},
		{"InvokeIntegrationCall", &runtimev1.InvokeIntegrationCallRequest{}, localappop.IngressIntegrationCallInvoke},
		{"GetIntegrationCall", &runtimev1.GetIntegrationCallRequest{}, localappop.IngressIntegrationCallGet},
		{"ListIntegrationCalls", &runtimev1.ListIntegrationCallsRequest{}, localappop.IngressIntegrationCallList},
		{"CancelIntegrationCall", &runtimev1.CancelIntegrationCallRequest{}, localappop.IngressIntegrationCallCancel},
	}
	for _, method := range methods {
		name := "/nimi.runtime.v1.RuntimeIntegrationService/" + method.name
		ingress, enabled := remoteAppIngress(name, method.request, false)
		if !remoteAppMethodSupported(name) || !enabled || ingress != method.ingress {
			t.Fatalf("consumer owner missing for %s", name)
		}
	}
	for _, method := range []string{"RegisterIntegrationProvider", "PollIntegrationProvider", "CompleteIntegrationProvider", "GetIntegrationManagement", "SetIntegrationPermission", "PutIntegrationConnection"} {
		if remoteAppMethodSupported("/nimi.runtime.v1.RuntimeIntegrationService/" + method) {
			t.Fatalf("consumer gained %s", method)
		}
	}
}

func TestRemoteActivityPublicationUsesExistingAdmissionAndCannotLaunch(t *testing.T) {
	ingress, ok := remoteAppIngress(protectedPutAppActivityMethod, &runtimev1.PutAppActivityRequest{}, false)
	if !ok || ingress != localappop.IngressAppActivityPut {
		t.Fatal("remote activity publication did not reach its existing owner")
	}
	if _, ok := remoteAppIngress(protectedPutAppActivityMethod, &runtimev1.PutAppActivityRequest{}, true); ok {
		t.Fatal("publication was admitted as a stream")
	}
	for _, method := range []string{"/nimi.runtime.v1.RuntimeAppActivityService/ResolveAppActivityOpenLaunch", "/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeStop"} {
		if remoteAppMethodSupported(method) {
			t.Fatal("publication implied Host launch authority")
		}
	}
}

func TestRemoteRealmCarrierAdmitsOnlyImplementedResourceOperations(t *testing.T) {
	for method, expected := range map[string]localappop.Ingress{
		"WorldCoreController_getWorldCreationEligibility": localappop.IngressRealmWorldCreationEligibilityGet,
		"WorldCoreController_createWorldCore":             localappop.IngressRealmWorldCoreCreate,
		"WorldCoreController_replaceWorldCore":            localappop.IngressRealmWorldCoreReplace,
		"WorldCoreController_listWorldCharacters":         localappop.IngressRealmWorldCharacterList,
		"WorldCoreController_getWorldCharacter":           localappop.IngressRealmWorldCharacterGet,
		"WorldCoreController_createWorldCharacter":        localappop.IngressRealmWorldCharacterCreate,
		"WorldCoreController_replaceWorldCharacter":       localappop.IngressRealmWorldCharacterReplace,
		"WorldCoreController_listWorldEntities":           localappop.IngressRealmWorldEntityList,
		"WorldCoreController_getWorldEntity":              localappop.IngressRealmWorldEntityGet,
		"WorldCoreController_createWorldEntity":           localappop.IngressRealmWorldEntityCreate,
		"WorldCoreController_listWorldRelationships":      localappop.IngressRealmWorldRelationshipList,
		"WorldCoreController_getWorldRelationship":        localappop.IngressRealmWorldRelationshipGet,
		"WorldCoreController_listWorldCores":              localappop.IngressRealmWorldCoreList,
		"WorldCoreController_getWorldCore":                localappop.IngressRealmWorldCoreGet,
		"WorldCoreController_listPersonaCharacters":       localappop.IngressRealmPersonaCharacterListOwned,
		"WorldCoreController_getPersonaCharacter":         localappop.IngressRealmPersonaCharacterGetOwned,
		"WorldCoreController_createPersonaCharacter":      localappop.IngressRealmPersonaCharacterCreate,
		"WorldCoreController_replacePersonaCharacter":     localappop.IngressRealmPersonaCharacterReplace,
		"WorldCoreController_deletePersonaCharacter":      localappop.IngressRealmPersonaCharacterDelete,
	} {
		ingress, enabled := remoteAppIngress(protectedInvokeRealmUnaryMethod, &runtimev1.InvokeRealmUnaryRequest{MethodId: method}, false)
		if !enabled || ingress != expected {
			t.Fatalf("resource method %s lost its original admission", method)
		}
	}
	for _, method := range []string{"AuthController_login", "PostsController_createPost", "not-a-method"} {
		if _, enabled := remoteAppIngress(protectedInvokeRealmUnaryMethod, &runtimev1.InvokeRealmUnaryRequest{MethodId: method}, false); enabled {
			t.Fatalf("unimplemented Realm operation exposed remotely: %s", method)
		}
	}
	if _, enabled := remoteAppIngress(protectedInvokeRealmUnaryMethod, &runtimev1.InvokeRealmUnaryRequest{MethodId: "WorldCoreController_listWorldCores"}, true); enabled {
		t.Fatal("Realm unary acquired a stream carrier")
	}
}

func TestRemoteLabCarrierDoesNotExposeNativeOrManagerAuthority(t *testing.T) {
	for _, method := range []string{protectedAgentReferenceListMethod, protectedOpenConversationMethod, protectedReadLocalAppStorageJSONMethod, protectedAgentManagerSnapshotMethod} {
		if !remoteAppMethodSupported(method) {
			t.Fatalf("implemented App operation unavailable: %s", method)
		}
	}
	for _, method := range []string{protectedOpenLocalAppSessionMethod, protectedDesktopAgentReferenceResolveMethod, protectedRevealLocalAppAssetMethod,
		"/nimi.runtime.v1.RuntimeServiceControlService/RequestRuntimeStop", "/nimi.runtime.v1.RuntimeConnectorService/CreateConnector"} {
		if remoteAppMethodSupported(method) {
			t.Fatalf("native or manager authority exposed: %s", method)
		}
	}
}

func TestSingleConnectionEndRemainsHomeOnly(t *testing.T) {
	method := "/nimi.runtime.v1.RuntimeRemoteAccessService/DisconnectRemoteConnection"
	if remoteAppMethodSupported(method) || remoteManagerMethodSupported(method) {
		t.Fatal("a remote caller acquired Home connection termination")
	}
}

func TestRemoteUpscaleValidatesExplicitVideoSource(t *testing.T) {
	ref := &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://media.example.com/source.mp4"}
	source := &runtimev1.MediaUpscaleScenarioSpec{TargetResolution: "1080p", Inputs: []*runtimev1.MediaInputItem{{Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, MediaKind: runtimev1.MediaKind_MEDIA_KIND_VIDEO, Ref: &runtimev1.MediaInputRef{Source: ref}}}}
	video := &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VideoUpscale{VideoUpscale: source}}
	if remoteMediaReference(video.ProtoReflect()) {
		t.Fatal("validated HTTPS media reference was rejected")
	}
	ref.HttpsUrl = "http://media.example.com/source.mp4"
	if !remoteMediaReference(video.ProtoReflect()) {
		t.Fatal("insecure source was admitted")
	}
}

func TestRemoteMediaBoundaryPreservesBusinessContentAndOwnedArtifacts(t *testing.T) {
	business, err := structpb.NewStruct(map[string]any{"url": "http://192.168.1.1/private", "nested": map[string]any{"image_url": "https://business.example"}})
	if err != nil {
		t.Fatal(err)
	}
	request := &runtimev1.StreamLocalAppTextTurnRequest{
		Spec: &runtimev1.LocalAppTextTurnSpec{
			Messages: []*runtimev1.LocalAppTextCandidateMessage{{Role: "user", Text: "Explain http://192.168.1.1/private without fetching it"}},
			Tools:    []*runtimev1.ToolSpec{{Name: "store_link", InputSchema: business}},
		},
	}
	if remoteMediaReference(request.ProtoReflect()) {
		t.Fatal("business text or tool JSON became a media locator")
	}
	part := &runtimev1.ChatContentPart{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_ARTIFACT_REF,
		Content: &runtimev1.ChatContentPart_ArtifactRef{ArtifactRef: &runtimev1.ChatContentArtifactRef{ArtifactId: "owned-artifact"}}}
	if remoteMediaReference(part.ProtoReflect()) {
		t.Fatal("scoped artifact was rejected")
	}
	part = &runtimev1.ChatContentPart{Type: runtimev1.ChatContentPartType_CHAT_CONTENT_PART_TYPE_IMAGE_URL,
		Content: &runtimev1.ChatContentPart_ImageUrl{ImageUrl: &runtimev1.ChatContentImageURL{Url: "http://192.168.1.1/private"}}}
	if !remoteMediaReference(part.ProtoReflect()) {
		t.Fatal("typed PC-network media locator was accepted")
	}
	// AD-06: MediaInputItem.ref.https_url is validated at the parent MediaInputItem layer
	// for all canonical MediaKind values (including DOCUMENT and SCORE).
	for name, validItem := range map[string]*runtimev1.MediaInputItem{
		"image": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://example.com/photo.png"}},
		},
		"document": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_DOCUMENT,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://example.com/manual.pdf"}},
		},
		"score": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_SCORE,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://example.com/etude.mid"}},
		},
	} {
		if remoteMediaReference(validItem.ProtoReflect()) {
			t.Fatalf("valid public HTTPS %s MediaInputItem was rejected", name)
		}
	}
	for name, badItem := range map[string]*runtimev1.MediaInputItem{
		"plaintext http": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "http://example.com/photo.png"}},
		},
		"document loopback ssrf": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_DOCUMENT,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://127.0.0.1/secret.pdf"}},
		},
		"score plaintext http": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SCORE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_SCORE,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "http://example.com/etude.mid"}},
		},
		"unspecified kind": {
			Role: runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			Ref:  &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://example.com/photo.png"}},
		},
		"loopback ssrf": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://127.0.0.1/photo.png"}},
		},
		"single label host": {
			Role:      runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE,
			MediaKind: runtimev1.MediaKind_MEDIA_KIND_IMAGE,
			Ref:       &runtimev1.MediaInputRef{Source: &runtimev1.MediaInputRef_HttpsUrl{HttpsUrl: "https://intranet/photo.png"}},
		},
	} {
		if !remoteMediaReference(badItem.ProtoReflect()) {
			t.Fatalf("unsafe MediaInputItem %s was admitted on remote transport", name)
		}
	}
}

func TestRemoteAIRealtimeDispatchUsesExistingOperationOwners(t *testing.T) {
	dispatcher := newRemoteDispatcher(nil, nil, nil)
	dispatcher.register(nil, &runtimev1.RuntimeAiRealtimeService_ServiceDesc)
	for _, method := range []string{protectedOpenAIRealtimeMethod, protectedAppendAIRealtimeInputMethod, protectedSubmitAIRealtimeOwnerControlMethod, protectedReadAIRealtimeEventsMethod, protectedInterruptAIRealtimeOutputMethod, protectedCloseAIRealtimeMethod} {
		rpc, ok := dispatcher.methods[method]
		if !ok || !remoteAppMethodSupported(method) {
			t.Fatalf("missing App RPC %s", method)
		}
		if _, enabled := remoteAppIngress(method, rpc.input.New().Interface(), rpc.stream != nil); !enabled {
			t.Fatalf("missing ingress %s", method)
		}
	}
}
