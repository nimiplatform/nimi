package ai

import (
	"context"
	"encoding/binary"
	"fmt"
	"net/http/httptest"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"golang.org/x/net/websocket"
)

func TestCosyVoiceWordPublicJobGetCarriesAlignmentAndRejectsMissingTiming(t *testing.T) {
	for _, missing := range []bool{false, true} {
		t.Run(fmt.Sprint("missing=", missing), func(t *testing.T) {
			wave := make([]byte, 44+96000)
			copy(wave, "RIFF")
			binary.LittleEndian.PutUint32(wave[4:], uint32(len(wave)-8))
			copy(wave[8:], "WAVEfmt ")
			binary.LittleEndian.PutUint32(wave[16:], 16)
			binary.LittleEndian.PutUint16(wave[20:], 1)
			binary.LittleEndian.PutUint16(wave[22:], 1)
			binary.LittleEndian.PutUint32(wave[24:], 24000)
			binary.LittleEndian.PutUint32(wave[28:], 48000)
			binary.LittleEndian.PutUint16(wave[32:], 2)
			binary.LittleEndian.PutUint16(wave[34:], 16)
			copy(wave[36:], "data")
			binary.LittleEndian.PutUint32(wave[40:], 96000)
			server := httptest.NewServer(websocket.Handler(func(conn *websocket.Conn) {
				defer func() { _ = conn.Close() }()
				if conn.Request().URL.Path != "/api-ws/v1/inference" {
					t.Errorf("unexpected WS path %q", conn.Request().URL.Path)
					return
				}
				var runTask map[string]any
				if err := websocket.JSON.Receive(conn, &runTask); err != nil {
					t.Errorf("read run-task: %v", err)
					return
				}
				params, _ := nimillm.MapField(runTask["payload"], "parameters").(map[string]any)
				if params["word_timestamp_enabled"] != true {
					t.Errorf("protected WORD did not enable word_timestamp_enabled in run-task: %+v", params)
				}
				taskID := nimillm.ValueAsString(nimillm.MapField(runTask["header"], "task_id"))
				_ = websocket.JSON.Send(conn, map[string]any{
					"header":  map[string]any{"task_id": taskID, "event": "task-started"},
					"payload": map[string]any{},
				})
				var contTask, finTask map[string]any
				if err := websocket.JSON.Receive(conn, &contTask); err != nil {
					t.Errorf("read continue-task: %v", err)
					return
				}
				if err := websocket.JSON.Receive(conn, &finTask); err != nil {
					t.Errorf("read finish-task: %v", err)
					return
				}
				if err := websocket.Message.Send(conn, wave); err != nil {
					t.Errorf("send audio: %v", err)
					return
				}
				if !missing {
					_ = websocket.JSON.Send(conn, map[string]any{
						"header": map[string]any{"task_id": taskID, "event": "result-generated", "request_uuid": "public-word-request"},
						"payload": map[string]any{
							"output": map[string]any{
								"sentence": map[string]any{
									"index": 0,
									"words": []any{
										map[string]any{"text": "Hello", "begin_time": 0, "end_time": 400},
										map[string]any{"text": "Nimi", "begin_time": 650, "end_time": 1050},
									},
								},
							},
						},
					})
				}
				_ = websocket.JSON.Send(conn, map[string]any{
					"header":  map[string]any{"task_id": taskID, "event": "task-finished", "request_uuid": "public-word-request"},
					"payload": map[string]any{},
				})
			}))
			defer server.Close()
			fixture := newManagedCloudScenarioTestFixture(t, "dashscope", "cosyvoice-v3-plus", server.URL, Config{AllowLoopbackEndpoint: true})
			const appID = "app.word-timing"
			intent := publicCloudFeatureIntent(t, fixture, appID, "audio.synthesize")
			// This loopback provider speaks the WebSocket dialect explicitly.
			intent.GetCloud().Target.WireDialect = nimillm.DialectDashScopeTTSWS
			w, err := fixture.service.OverwriteAppAIConfig(protectedAppAIConfigPrincipalContext("user-001", appID), &runtimev1.OverwriteAppAIConfigRequest{Config: appAIConfig(appID, intent), ExpectedRevision: "0"})
			if err != nil || !w.GetCommitted() {
				t.Fatalf("public config = %v %v", w, err)
			}
			decision := func(op accountservice.LocalAppOperation, id string) context.Context {
				return accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), accountservice.LocalAppCallerDecision{AccountID: "user-001", AppID: appID, RegisteredAppSubject: "word-principal", Operation: op, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: id})
			}
			created, err := fixture.service.SubmitLocalAppScenarioJob(decision(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit), &runtimev1.SubmitLocalAppScenarioJobRequest{Spec: &runtimev1.SubmitLocalAppScenarioJobRequest_SpeechSynthesize{SpeechSynthesize: &runtimev1.SpeechSynthesizeScenarioSpec{Text: "Hello Nimi.", AudioFormat: "wav", TimingMode: runtimev1.SpeechTimingMode_SPEECH_TIMING_MODE_WORD, VoiceRef: &runtimev1.VoiceReference{Kind: runtimev1.VoiceReferenceKind_VOICE_REFERENCE_KIND_PRESET, Reference: &runtimev1.VoiceReference_PresetVoiceId{PresetVoiceId: "longanyang"}}}}})
			if err != nil {
				t.Fatal(err)
			}
			var get *runtimev1.GetLocalAppScenarioJobResponse
			deadline := time.Now().Add(3 * time.Second)
			for time.Now().Before(deadline) {
				get, err = fixture.service.GetLocalAppScenarioJob(decision(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet), &runtimev1.GetLocalAppScenarioJobRequest{JobId: created.GetJob().GetJobId()})
				if err != nil || get.GetJob().GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || get.GetJob().GetStatus() == runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED {
					break
				}
				time.Sleep(10 * time.Millisecond)
			}
			if err != nil {
				t.Fatal(err)
			}
			if missing {
				if get.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_FAILED || len(get.GetJob().GetArtifacts()) != 0 {
					t.Fatalf("missing timing succeeded: %v", get)
				}
				return
			}
			if get.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(get.GetJob().GetArtifacts()) != 1 {
				t.Fatalf("word Job = %v", get)
			}
			a := get.GetJob().GetArtifacts()[0]
			if a.GetSpeechAlignment().GetUnit() != runtimev1.SpeechAlignmentUnit_SPEECH_ALIGNMENT_UNIT_WORD || len(a.GetSpeechAlignment().GetTokens()) != 2 || a.GetSpeechAlignment().GetTokens()[0].GetStartMs() != 0 || a.GetSpeechAlignment().GetTokens()[1].GetEndMs() != 1050 || a.GetSizeBytes() != int64(len(wave)) {
				t.Fatalf("trimmed alignment = %v", a)
			}
		})
	}
}
