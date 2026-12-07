package ai

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/executionintent"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

func p12TestWAVBytes(payloadMarker string) []byte {
	pcm := bytes.Repeat([]byte(payloadMarker), 64)
	if len(pcm)%2 != 0 {
		pcm = append(pcm, 0)
	}
	var buf bytes.Buffer
	buf.WriteString("RIFF")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(36+len(pcm)))
	buf.WriteString("WAVEfmt ")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(16000))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(32000))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(2))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(16))
	buf.WriteString("data")
	_ = binary.Write(&buf, binary.LittleEndian, uint32(len(pcm)))
	buf.Write(pcm)
	return buf.Bytes()
}

func TestP12InlineWAVTranscribeZeroRawBytesInScenarioJobsAndReopenCompletes(t *testing.T) {
	wavBytes := p12TestWAVBytes("P12-INLINE-STT-WAV-MARKER-")
	wavB64 := base64.StdEncoding.EncodeToString(wavBytes)
	wavPrefixB64 := wavB64[:48]

	var receivedMu sync.Mutex
	var receivedAudio []byte
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" {
			http.NotFound(w, r)
			return
		}
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			t.Errorf("ParseMultipartForm: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		f, _, err := r.FormFile("file")
		if err != nil {
			t.Errorf("FormFile(file): %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		data, _ := io.ReadAll(f)
		_ = f.Close()
		receivedMu.Lock()
		receivedAudio = data
		receivedMu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"text": "reopened inline transcript"})
	}))
	defer server.Close()

	fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini-transcribe", server.URL, Config{AllowLoopbackEndpoint: true})
	store, localStatePath := newDurableScenarioJobStoreForFailureTest(t)
	fixture.service.scenarioJobs = store
	diskArtifacts, err := runtimeartifact.NewDiskStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	fixture.service.SetRuntimeArtifactStore(diskArtifacts)

	// Block scheduler slots so the job stays durably persisted in QUEUED before execution.
	var blockers []func()
	for range 2 {
		release, _, err := fixture.service.scheduler.Acquire(context.Background(), "nimi.desktop")
		if err != nil {
			t.Fatal(err)
		}
		blockers = append(blockers, release)
	}
	released := false
	releaseAll := func() {
		if released {
			return
		}
		released = true
		for _, fn := range blockers {
			fn()
		}
	}
	defer releaseAll()

	const sttArtID = "art-p12-stt-wav-001"
	head := &runtimev1.ScenarioRequestHead{AppId: "nimi.desktop", SubjectUserId: "user-001"}
	if err := diskArtifacts.Put(sttArtID, runtimeartifact.ArtifactRecord{
		MimeType: "audio/wav",
		Owner:    runtimeArtifactOwner(head),
		Bytes:    wavBytes,
	}); err != nil {
		t.Fatal(err)
	}

	ctx := withCloudScenarioTestIntent(scenarioJobUserContext("nimi.desktop", "user-001"), aicapabilities.AudioTranscribe, fixture.targetRef)
	submitResp, err := fixture.service.SubmitScenarioJob(ctx, &runtimev1.SubmitScenarioJobRequest{
		Head:          head,
		ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
		ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
		Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{
			SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
				MimeType: "audio/wav",
				Inputs: []*runtimev1.MediaInputItem{
					mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, sttArtID),
				},
			},
		}},
	})
	if err != nil {
		t.Fatalf("SubmitScenarioJob inline WAV transcribe: %v", err)
	}
	jobID := submitResp.GetJob().GetJobId()

	// 1. Inspect persisted scenario-jobs.json & cloudResolvedAssembly.Request: ZERO raw WAV base64 bytes!
	rawDoc, err := readScenarioJobDocument(store.durablePath)
	if err != nil {
		t.Fatalf("read scenario-jobs.json: %v", err)
	}
	if bytes.Contains(rawDoc, []byte(wavPrefixB64)) || bytes.Contains(rawDoc, []byte("P12-INLINE-STT-WAV-MARKER-")) || bytes.Contains(rawDoc, []byte("audioBytes")) {
		t.Fatalf("scenario-jobs.json leaked inline WAV bytes")
	}
	assembly, ok := store.cloudResolvedAssembly(jobID)
	if !ok || assembly == nil {
		t.Fatalf("missing cloudResolvedAssembly for job %s", jobID)
	}
	if bytes.Contains(assembly.Request, []byte(wavPrefixB64)) || bytes.Contains(assembly.Request, []byte("audioBytes")) {
		t.Fatalf("cloudResolvedAssembly.Request leaked inline WAV bytes: %s", string(assembly.Request))
	}
	if len(assembly.Inputs) != 1 || assembly.Inputs[0].CustodyBodyID == "" {
		t.Fatalf("expected staged JobBodyStore input ref on assembly, got %+v", assembly.Inputs)
	}

	// 2. Reopen scenario-jobs.json from disk and execute the reopened assembly against the real provider host.
	reopenedStore, err := newScenarioJobStoreForLocalStatePath(localStatePath)
	if err != nil {
		t.Fatalf("reopen scenario-jobs.json: %v", err)
	}
	reopenedAssembly, ok := reopenedStore.cloudResolvedAssembly(jobID)
	if !ok || reopenedAssembly == nil {
		t.Fatalf("reopened store missing cloudResolvedAssembly for job %s", jobID)
	}
	reopenedEffective, err := fixture.service.cloudMediaEffectiveInputsFromResolvedAssembly(reopenedAssembly)
	if err != nil {
		t.Fatalf("rehydrate cloudMediaEffectiveInputsFromResolvedAssembly after reopen: %v", err)
	}
	reopenedEffective.jobID = jobID
	media, _, err := fixture.service.openCloudMediaResolvedInputs(reopenedEffective)
	if err != nil {
		t.Fatalf("openCloudMediaResolvedInputs after reopen: %v", err)
	}
	if err := media.Close(); err != nil {
		t.Fatalf("close reopened media: %v", err)
	}

	// 3. Release scheduler and execute the job to COMPLETED.
	releaseAll()
	terminal := waitScenarioJobTerminal(t, fixture.service, jobID, 5*time.Second)
	if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
		t.Fatalf("inline WAV transcribe job status = %v reason=%v detail=%q", terminal.GetStatus(), terminal.GetReasonCode(), terminal.GetReasonDetail())
	}
	receivedMu.Lock()
	gotAudio := append([]byte(nil), receivedAudio...)
	receivedMu.Unlock()
	if !bytes.Equal(gotAudio, wavBytes) {
		t.Fatalf("provider received %d audio bytes, want exact %d WAV bytes", len(gotAudio), len(wavBytes))
	}
}

func TestP14LabArtifactInputsTranscribeAndVoiceCreateZeroRawBytesComplete(t *testing.T) {
	t.Run("cloud audio.transcribe accepts Lab inputs[] artifact_id with zero raw bytes persisted", func(t *testing.T) {
		wavBytes := p12TestWAVBytes("P14-LAB-STT-ARTIFACT-")
		wavPrefixB64 := base64.StdEncoding.EncodeToString(wavBytes)[:48]
		var receivedMu sync.Mutex
		var receivedAudio []byte
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" {
				http.NotFound(w, r)
				return
			}
			_ = r.ParseMultipartForm(4 << 20)
			f, _, err := r.FormFile("file")
			if err != nil {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			data, _ := io.ReadAll(f)
			_ = f.Close()
			receivedMu.Lock()
			receivedAudio = data
			receivedMu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"text": "lab artifact transcript"})
		}))
		defer server.Close()

		fixture := newManagedCloudScenarioTestFixture(t, "openai", "gpt-4o-mini-transcribe", server.URL, Config{AllowLoopbackEndpoint: true})
		store, _ := newDurableScenarioJobStoreForFailureTest(t)
		fixture.service.scenarioJobs = store
		diskArtifacts, err := runtimeartifact.NewDiskStore(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		fixture.service.SetRuntimeArtifactStore(diskArtifacts)

		const appID = "nimi.desktop"
		intent := &runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: aicapabilities.AudioTranscribe,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: fixture.connectorID,
				Target:       cloudModelTargetForDescriptor(fixture.descriptor, aicapabilities.AudioTranscribe),
			}},
		}
		if err := overwriteAIConfigStoreForTest(context.Background(), fixture.service.aiConfigStore, "user-001", appAIConfig(appID, intent)); err != nil {
			t.Fatal(err)
		}

		// Upload owned audio artifact via protected LocalApp UploadLocalAppArtifact RPC.
		uploadCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID: "user-001", AppID: appID, RegisteredAppSubject: "lab-principal",
			Operation: accountservice.LocalAppOperationArtifactUpload, AuthorityClass: localappop.AuthorityClassAppAccess,
			OperationCapability: localappop.AppOperationIDArtifactUpload,
		})
		uploaded, err := fixture.service.UploadLocalAppArtifact(uploadCtx, &runtimev1.UploadLocalAppArtifactRequest{
			MimeType: "audio/wav",
			Bytes:    wavBytes,
		})
		if err != nil {
			t.Fatalf("UploadLocalAppArtifact: %v", err)
		}
		artifactID := uploaded.GetArtifactId()
		if artifactID == "" {
			t.Fatal("UploadLocalAppArtifact returned empty artifact_id")
		}

		// Submit Lab request shape using inputs[] artifact_id (no legacy audio_source).
		submitCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID: "user-001", AppID: appID, RegisteredAppSubject: "lab-principal",
			Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
			OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
		})

		submitted, err := fixture.service.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechTranscribe{
				SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, artifactID),
					},
				},
			},
		})
		if err != nil {
			t.Fatalf("SubmitLocalAppScenarioJob(audio.transcribe inputs[]): %v", err)
		}
		jobID := submitted.GetJob().GetJobId()
		terminal := waitScenarioJobTerminal(t, fixture.service, jobID, 5*time.Second)
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("Lab inputs[] transcribe status = %v reason=%v detail=%q", terminal.GetStatus(), terminal.GetReasonCode(), terminal.GetReasonDetail())
		}
		rawDoc, err := readScenarioJobDocument(store.durablePath)
		if err != nil {
			t.Fatalf("read scenario-jobs.json: %v", err)
		}
		if bytes.Contains(rawDoc, []byte(wavPrefixB64)) || bytes.Contains(rawDoc, []byte("P14-LAB-STT-ARTIFACT-")) {
			t.Fatalf("scenario-jobs.json persisted raw WAV bytes for artifact-backed transcribe")
		}
		receivedMu.Lock()
		gotAudio := append([]byte(nil), receivedAudio...)
		receivedMu.Unlock()
		if !bytes.Equal(gotAudio, wavBytes) {
			t.Fatalf("provider received %d bytes, want exact %d WAV bytes", len(gotAudio), len(wavBytes))
		}
	})

	t.Run("cloud voice.create accepts Lab inputs[] artifact_id and strips inline reference bytes", func(t *testing.T) {
		wavBytes := p12TestWAVBytes("P14-LAB-VOICE-ARTIFACT-")
		wavPrefixB64 := base64.StdEncoding.EncodeToString(wavBytes)[:48]
		var receivedMu sync.Mutex
		var receivedAudio []byte
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost || r.URL.Path != "/v1/voices/add" {
				http.NotFound(w, r)
				return
			}
			_ = r.ParseMultipartForm(4 << 20)
			f, _, err := r.FormFile("files")
			if err != nil {
				t.Errorf("FormFile(files): %v", err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			data, _ := io.ReadAll(f)
			_ = f.Close()
			receivedMu.Lock()
			receivedAudio = data
			receivedMu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"voice_id": "voice-el-lab-001"})
		}))
		defer server.Close()

		fixture := newManagedCloudScenarioTestFixture(t, "elevenlabs", "eleven_multilingual_sts_v2", server.URL, Config{AllowLoopbackEndpoint: true})
		store, localStatePath := newDurableScenarioJobStoreForFailureTest(t)
		fixture.service.scenarioJobs = store
		diskArtifacts, err := runtimeartifact.NewDiskStore(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		fixture.service.SetRuntimeArtifactStore(diskArtifacts)

		const appID = "nimi.desktop"
		intent := &runtimev1.AIConfigCapabilityIntent{
			CapabilityContract: aicapabilities.VoiceCreate,
			Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: fixture.connectorID,
				Target:       cloudModelTargetForDescriptor(fixture.descriptor, aicapabilities.VoiceCreate),
			}},
		}
		if err := overwriteAIConfigStoreForTest(context.Background(), fixture.service.aiConfigStore, "user-001", appAIConfig(appID, intent)); err != nil {
			t.Fatal(err)
		}

		// Upload owned reference audio artifact.
		const artifactID = "art-lab-voice-ref-001"
		if err := diskArtifacts.Put(artifactID, runtimeartifact.ArtifactRecord{
			MimeType: "audio/wav",
			Owner: &runtimeartifact.ArtifactOwner{
				SubjectUserID:        "user-001",
				AppID:                appID,
				RegisteredAppSubject: "lab-principal",
			},
			Bytes: wavBytes,
		}); err != nil {
			t.Fatal(err)
		}

		// 1. Submit Lab request shape: inputs: [{role: reference, media_kind: audio, ref: {artifact_id}}] with Source == nil.
		submitCtx := accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{
			AccountID: "user-001", AppID: appID, RegisteredAppSubject: "lab-principal",
			Operation: accountservice.LocalAppOperationScenarioJobSubmit, AuthorityClass: localappop.AuthorityClassAppAccess,
			OperationCapability: localappop.AppOperationIDScenarioJobSubmit,
		})
		submitted, err := fixture.service.SubmitLocalAppScenarioJob(submitCtx, &runtimev1.SubmitLocalAppScenarioJobRequest{
			Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_VoiceCreate{
				VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, artifactID),
					},
				},
			},
		})
		if err != nil {
			t.Fatalf("SubmitLocalAppScenarioJob(voice.create inputs[]): %v", err)
		}
		jobID := submitted.GetJob().GetJobId()
		terminal := waitScenarioJobTerminal(t, fixture.service, jobID, 5*time.Second)
		if terminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("Lab inputs[] voice.create status = %v reason=%v detail=%q", terminal.GetStatus(), terminal.GetReasonCode(), terminal.GetReasonDetail())
		}
		rawDoc, err := readScenarioJobDocument(store.durablePath)
		if err != nil {
			t.Fatalf("read scenario-jobs.json: %v", err)
		}
		if bytes.Contains(rawDoc, []byte(wavPrefixB64)) || bytes.Contains(rawDoc, []byte("P14-LAB-VOICE-ARTIFACT-")) {
			t.Fatalf("scenario-jobs.json persisted raw WAV bytes for voice.create")
		}
		receivedMu.Lock()
		gotAudio := append([]byte(nil), receivedAudio...)
		receivedMu.Unlock()
		if !bytes.Equal(gotAudio, wavBytes) {
			t.Fatalf("voice.create provider received %d bytes, want exact %d WAV bytes", len(gotAudio), len(wavBytes))
		}

		// 2. Also verify SubmitScenarioJob voice.create via inputs[] + ReferenceAudio metadata persists ZERO raw WAV bytes and reopens cleanly!
		secondWAV := p12TestWAVBytes("P12-SUBMIT-VOICE-BYTES-")
		secondPrefixB64 := base64.StdEncoding.EncodeToString(secondWAV)[:48]
		const secondArtifactID = "art-submit-voice-ref-002"
		submitHead := &runtimev1.ScenarioRequestHead{AppId: appID, SubjectUserId: "user-001"}
		if err := diskArtifacts.Put(secondArtifactID, runtimeartifact.ArtifactRecord{
			MimeType: "audio/wav",
			Owner:    runtimeArtifactOwner(submitHead),
			Bytes:    secondWAV,
		}); err != nil {
			t.Fatal(err)
		}
		inlineCtx := withCloudScenarioTestIntent(scenarioJobUserContext(appID, "user-001"), aicapabilities.VoiceCreate, fixture.targetRef)
		inlineResp, err := fixture.service.SubmitScenarioJob(inlineCtx, &runtimev1.SubmitScenarioJobRequest{
			Head:          submitHead,
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_VOICE_CREATE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_VoiceCreate{
				VoiceCreate: &runtimev1.VoiceCreateScenarioSpec{
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, secondArtifactID),
					},
					Source: &runtimev1.VoiceCreateScenarioSpec_ReferenceAudio{
						ReferenceAudio: &runtimev1.VoiceV2VInput{},
					},
				},
			}},
		})
		if err != nil {
			t.Fatalf("SubmitScenarioJob voice.create: %v", err)
		}
		inlineJobID := inlineResp.GetJob().GetJobId()
		inlineTerminal := waitScenarioJobTerminal(t, fixture.service, inlineJobID, 5*time.Second)
		if inlineTerminal.GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED {
			t.Fatalf("SubmitScenarioJob voice.create status = %v reason=%v detail=%q", inlineTerminal.GetStatus(), inlineTerminal.GetReasonCode(), inlineTerminal.GetReasonDetail())
		}
		reopenedStore, err := newScenarioJobStoreForLocalStatePath(localStatePath)
		if err != nil {
			t.Fatalf("reopen store: %v", err)
		}
		inlineAssembly, ok := reopenedStore.cloudResolvedAssembly(inlineJobID)
		if !ok || inlineAssembly == nil {
			t.Fatalf("reopened store missing voice assembly for %s", inlineJobID)
		}
		if bytes.Contains(inlineAssembly.Request, []byte(secondPrefixB64)) {
			t.Fatalf("voice.create cloudResolvedAssembly.Request leaked raw WAV bytes: %s", string(inlineAssembly.Request))
		}
		rawDoc, err = readScenarioJobDocument(store.durablePath)
		if err != nil {
			t.Fatalf("read scenario-jobs.json: %v", err)
		}
		if bytes.Contains(rawDoc, []byte(secondPrefixB64)) || bytes.Contains(rawDoc, []byte("P12-SUBMIT-VOICE-BYTES-")) {
			t.Fatalf("scenario-jobs.json leaked voice.create WAV bytes")
		}
	})

	t.Run("local audio.transcribe accepts inputs[] artifact_id cleanly", func(t *testing.T) {
		wavBytes := p12TestWAVBytes("P14-LOCAL-STT-ARTIFACT-")
		svc := newTestService(nil)
		artifacts := runtimeartifact.NewMemoryStore()
		svc.SetRuntimeArtifactStore(artifacts)
		head := &runtimev1.ScenarioRequestHead{AppId: "app.local-stt", SubjectUserId: "user-001"}
		const artID = "art-local-stt-001"
		if err := artifacts.Put(artID, runtimeartifact.ArtifactRecord{
			MimeType: "audio/wav",
			Owner:    runtimeArtifactOwner(head),
			Bytes:    wavBytes,
		}); err != nil {
			t.Fatal(err)
		}
		selected := selectedSpeechExecutionForTest(t, capabilitydriver.AudioTranscribeContract, "speech-stt")
		svc.SetLocalExecutionResolver(&mutableLocalExecutionResolver{projection: selected})
		ctx := executionintent.WithIntent(scenarioJobUserContext("app.local-stt", "user-001"), executionintent.Intent{
			CapabilityContract: capabilitydriver.AudioTranscribeContract,
			Route:              runtimev1.RoutePolicy_ROUTE_POLICY_LOCAL,
			LocalLoadoutRef:    selected.LoadoutID,
		})
		req := &runtimev1.SubmitScenarioJobRequest{
			Head:          head,
			ScenarioType:  runtimev1.ScenarioType_SCENARIO_TYPE_SPEECH_TRANSCRIBE,
			ExecutionMode: runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB,
			Spec: &runtimev1.ScenarioSpec{Spec: &runtimev1.ScenarioSpec_SpeechTranscribe{
				SpeechTranscribe: &runtimev1.SpeechTranscribeScenarioSpec{
					Inputs: []*runtimev1.MediaInputItem{
						mediaInputArtifact(runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_SOURCE, runtimev1.MediaKind_MEDIA_KIND_AUDIO, artID),
					},
				},
			}},
		}
		if err := validateSubmitScenarioAsyncJobRequest(req); err != nil {
			t.Fatalf("validateSubmitScenarioAsyncJobRequest rejected local inputs[] transcribe: %v", err)
		}
		effective, err := svc.captureLocalSpeechEffectiveInputs(ctx, head, req)
		if err != nil {
			t.Fatalf("captureLocalSpeechEffectiveInputs(inputs[] artifact_id): %v", err)
		}
		if len(effective.stagedInputs) != 1 || !bytes.Equal(effective.stagedInputs[0].bytes, wavBytes) {
			t.Fatalf("captured local STT staged inputs = %+v, want exact %d WAV bytes", effective.stagedInputs, len(wavBytes))
		}
		if effective.resolvedAssembly == nil || len(effective.resolvedAssembly.Inputs) != 1 || effective.resolvedAssembly.Inputs[0].SizeBytes != int64(len(wavBytes)) || effective.resolvedAssembly.Inputs[0].MIMEType != "audio/wav" {
			t.Fatalf("unexpected local STT resolvedAssembly inputs: %+v", effective.resolvedAssembly)
		}
	})
}
