package ai

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/connector"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/metadata"
)

type localAppScenarioJobEventCollector struct {
	ctx    context.Context
	mu     sync.Mutex
	events []*runtimev1.LocalAppScenarioJobEvent
}

func (c *localAppScenarioJobEventCollector) SetHeader(metadata.MD) error  { return nil }
func (c *localAppScenarioJobEventCollector) SendHeader(metadata.MD) error { return nil }
func (c *localAppScenarioJobEventCollector) SetTrailer(metadata.MD)       {}
func (c *localAppScenarioJobEventCollector) Context() context.Context     { return c.ctx }
func (c *localAppScenarioJobEventCollector) SendMsg(any) error            { return nil }
func (c *localAppScenarioJobEventCollector) RecvMsg(any) error            { return nil }
func (c *localAppScenarioJobEventCollector) Send(ev *runtimev1.LocalAppScenarioJobEvent) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.events = append(c.events, ev)
	return nil
}

func minimalWAVFixture() []byte {
	var buf bytes.Buffer
	dataLen := uint32(1600)
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(36+dataLen))
	buf.WriteString("WAVEfmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))    // PCM fmt chunk size
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))     // PCM
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))     // mono
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16000)) // sample rate
	_ = binary.Write(&buf, binary.LittleEndian, uint32(32000)) // byte rate
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))     // block align
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))    // bits per sample
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, dataLen)
	buf.Write(make([]byte, dataLen))
	return buf.Bytes()
}

func TestSubscribeLocalAppScenarioJobEventsAdvancesViduAsyncSoundEffectWithoutGet(t *testing.T) {
	origBackoff := scenarioJobSubscribeObserveBackoff
	scenarioJobSubscribeObserveBackoff = []time.Duration{15 * time.Millisecond, 20 * time.Millisecond}
	defer func() { scenarioJobSubscribeObserveBackoff = origBackoff }()

	wavBytes := minimalWAVFixture()
	var queries atomic.Int32
	cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/wav")
		_, _ = w.Write(wavBytes)
	}))
	defer cdn.Close()

	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost && r.URL.Path == "/ent/v2/text2audio" {
			_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "vidu-sfx-sub-1", "state": "created"})
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/ent/v2/tasks/vidu-sfx-sub-1/creations" {
			n := queries.Add(1)
			if n < 3 {
				_ = json.NewEncoder(w).Encode(map[string]any{"state": "processing"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"state":     "success",
				"creations": []map[string]any{{"url": cdn.URL + "/rain.wav"}},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer api.Close()

	const appID = "app.moodist.subscribe"
	const subject = "moodist-sub-subject"
	const capability = "audio.sound_effect.generate"
	f := newManagedCloudScenarioTestFixture(t, "vidu", "audio1.0", api.URL, Config{AllowLoopbackEndpoint: true})
	f.service.jobWorkAuthorizer = newNativeMediaWorkAuthorizer("user-001", appID, subject)
	f.service.requireJobWorkAuthority = true
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	f.service.scenarioJobs = store
	bodies, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetRuntimeArtifactStore(bodies)

	options, _, err := connector.ListAIConfigCloudTargetOptions(context.Background(), f.service.connStore, f.service.speechCatalog, "user-001", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: capability, ConnectorRef: f.connectorID}, 100)
	if err != nil || len(options) != 1 {
		t.Fatalf("vidu sound effect options=%v err=%v", options, err)
	}
	intent := &runtimev1.AIConfigCapabilityIntent{CapabilityContract: capability, Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
		ConnectorRef: f.connectorID, Target: options[0].Target,
	}}}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig(appID, intent)); err != nil {
		t.Fatal(err)
	}
	decision := func(parent context.Context, op accountservice.LocalAppOperation, capID string) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(parent, accountservice.LocalAppCallerDecision{
			AccountID: "user-001", AppID: appID, RegisteredAppSubject: subject,
			Operation: op, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: capID,
		})
	}

	submitRes, err := f.service.SubmitLocalAppScenarioJob(
		decision(context.Background(), accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
		&runtimev1.SubmitLocalAppScenarioJobRequest{
			ClientSubmissionId: "vidu-sub-only-1",
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SoundEffectGenerate{
				SoundEffectGenerate: &runtimev1.SoundEffectGenerateScenarioSpec{Prompt: "soft rain on cedar roof"},
			},
		},
	)
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	jobID := submitRes.GetJob().GetJobId()

	// Subscribe ONLY — never call GetLocalAppScenarioJob!
	subCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	collector := &localAppScenarioJobEventCollector{
		ctx: decision(subCtx, accountservice.LocalAppOperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe),
	}
	if err := f.service.SubscribeLocalAppScenarioJobEvents(&runtimev1.SubscribeLocalAppScenarioJobEventsRequest{JobId: jobID}, collector); err != nil {
		t.Fatalf("SubscribeLocalAppScenarioJobEvents: %v", err)
	}
	if len(collector.events) == 0 {
		t.Fatal("expected subscription events")
	}
	last := collector.events[len(collector.events)-1]
	if last.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("final subscribed status = %v, want COMPLETED (queries=%d)", last.GetJob().GetStatus(), queries.Load())
	}
	if len(last.GetJob().GetArtifacts()) != 1 {
		t.Fatalf("expected 1 sound effect artifact, got %d", len(last.GetJob().GetArtifacts()))
	}
	readRes, err := f.service.ReadLocalAppArtifact(
		decision(context.Background(), accountservice.LocalAppOperationArtifactRead, localappop.AppOperationIDArtifactRead),
		&runtimev1.ReadLocalAppArtifactRequest{ArtifactId: last.GetJob().GetArtifacts()[0].GetArtifactId()},
	)
	if err != nil || !bytes.Equal(readRes.GetBytes(), wavBytes) {
		t.Fatalf("ReadLocalAppArtifact mismatch: err=%v len=%d", err, len(readRes.GetBytes()))
	}
}

func TestSubscribeLocalAppScenarioJobEventsStopsNativePollingOnDisconnect(t *testing.T) {
	origBackoff := scenarioJobSubscribeObserveBackoff
	scenarioJobSubscribeObserveBackoff = []time.Duration{15 * time.Millisecond, 20 * time.Millisecond}
	defer func() { scenarioJobSubscribeObserveBackoff = origBackoff }()

	var queries atomic.Int32
	polled := make(chan struct{}, 1)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost && r.URL.Path == "/ent/v2/text2audio" {
			_ = json.NewEncoder(w).Encode(map[string]any{"task_id": "vidu-sfx-disc-1", "state": "created"})
			return
		}
		if r.Method == http.MethodGet && r.URL.Path == "/ent/v2/tasks/vidu-sfx-disc-1/creations" {
			if queries.Add(1) == 1 {
				select {
				case polled <- struct{}{}:
				default:
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"state": "processing"})
			return
		}
		http.NotFound(w, r)
	}))
	defer api.Close()

	const appID = "app.moodist.disconnect"
	const subject = "moodist-disc-subject"
	const capability = "audio.sound_effect.generate"
	f := newManagedCloudScenarioTestFixture(t, "vidu", "audio1.0", api.URL, Config{AllowLoopbackEndpoint: true})
	f.service.jobWorkAuthorizer = newNativeMediaWorkAuthorizer("user-001", appID, subject)
	f.service.requireJobWorkAuthority = true
	store, _ := newDurableScenarioJobStoreForFailureTest(t)
	f.service.scenarioJobs = store
	bodies, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	f.service.SetRuntimeArtifactStore(bodies)

	options, _, err := connector.ListAIConfigCloudTargetOptions(context.Background(), f.service.connStore, f.service.speechCatalog, "user-001", &runtimev1.AIConfigCloudTargetOptionsQuery{CapabilityContract: capability, ConnectorRef: f.connectorID}, 100)
	if err != nil || len(options) != 1 {
		t.Fatalf("vidu options=%v err=%v", options, err)
	}
	intent := &runtimev1.AIConfigCapabilityIntent{CapabilityContract: capability, Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
		ConnectorRef: f.connectorID, Target: options[0].Target,
	}}}
	if err := overwriteAIConfigStoreForTest(context.Background(), f.service.aiConfigStore, "user-001", appAIConfig(appID, intent)); err != nil {
		t.Fatal(err)
	}
	decision := func(parent context.Context, op accountservice.LocalAppOperation, capID string) context.Context {
		return accountservice.ContextWithAuthorizedLocalAppDecision(parent, accountservice.LocalAppCallerDecision{
			AccountID: "user-001", AppID: appID, RegisteredAppSubject: subject,
			Operation: op, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: capID,
		})
	}

	submitRes, err := f.service.SubmitLocalAppScenarioJob(
		decision(context.Background(), accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit),
		&runtimev1.SubmitLocalAppScenarioJobRequest{
			ClientSubmissionId: "vidu-disc-1",
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SoundEffectGenerate{
				SoundEffectGenerate: &runtimev1.SoundEffectGenerateScenarioSpec{Prompt: "distant thunder"},
			},
		},
	)
	if err != nil {
		t.Fatalf("SubmitLocalAppScenarioJob: %v", err)
	}
	jobID := submitRes.GetJob().GetJobId()

	subCtx, cancel := context.WithCancel(context.Background())
	collector := &localAppScenarioJobEventCollector{
		ctx: decision(subCtx, accountservice.LocalAppOperationScenarioJobSubscribe, localappop.AppOperationIDScenarioJobSubscribe),
	}
	done := make(chan error, 1)
	go func() {
		done <- f.service.SubscribeLocalAppScenarioJobEvents(&runtimev1.SubscribeLocalAppScenarioJobEventsRequest{JobId: jobID}, collector)
	}()

	select {
	case <-polled:
	case <-time.After(3 * time.Second):
		t.Fatal("subscription never initiated native observation")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("disconnect subscription: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("SubscribeLocalAppScenarioJobEvents did not return on disconnect")
	}
	// Allow any single already-claimed in-flight observation round to finish, then confirm zero further polling.
	time.Sleep(60 * time.Millisecond)
	afterDisconnect := queries.Load()
	time.Sleep(100 * time.Millisecond)
	if queries.Load() != afterDisconnect {
		t.Fatalf("native polling continued after subscriber disconnect: before=%d after=%d", afterDisconnect, queries.Load())
	}
}
