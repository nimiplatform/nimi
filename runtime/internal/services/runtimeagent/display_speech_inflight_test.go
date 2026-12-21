package runtimeagent

import (
	"bytes"
	"context"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	runtimeartifact "github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/protobuf/proto"
)

// A submitted synthesis can consume quota even if the user changes
// receivers before GetScenarioJob reports completion.
type displayVoiceJob struct {
	*fakeVoiceLipsyncScenarioExecutor
	submissions  int
	beforeResult func()
}

func (j *displayVoiceJob) SubmitScenarioJob(ctx context.Context, req *runtimev1.SubmitScenarioJobRequest) (*runtimev1.SubmitScenarioJobResponse, error) {
	j.submissions++
	return j.fakeVoiceLipsyncScenarioExecutor.SubmitScenarioJob(ctx, req)
}
func (j *displayVoiceJob) GetScenarioJob(ctx context.Context, req *runtimev1.GetScenarioJobRequest) (*runtimev1.GetScenarioJobResponse, error) {
	if f := j.beforeResult; f != nil {
		j.beforeResult = nil
		f()
	}
	return j.fakeVoiceLipsyncScenarioExecutor.GetScenarioJob(ctx, req)
}

type pausedDisplayVoiceRead struct {
	runtimeartifact.Store
	entered, resume chan struct{}
}

func (s pausedDisplayVoiceRead) Get(id string) (runtimeartifact.ArtifactRecord, bool) {
	record, ok := s.Store.Get(id)
	if id == "inflight-reply" {
		select {
		case s.entered <- struct{}{}:
			select {
			case <-s.resume:
			case <-time.After(3 * time.Second):
			}
		default:
		}
	}
	return record, ok
}

func TestDisplaySpeechAdmissionAndLateJobOwnership(t *testing.T) {
	for _, action := range []string{"same", "switch", "switch-during-read", "revoke", "quiet", "hide-before-submit"} {
		t.Run(action, func(t *testing.T) {
			svc := newRuntimeAgentServiceForPublicChatTest(t)
			upsertPublicChatTestAgentAIConfig(t, svc, publicChatTestAudioSynthesizeBinding())
			setPublicChatTestPresentationProfile(t, svc, "agent-alpha", "desktop.app", "user-1", true)
			anchor := openPublicChatTestAnchor(t, svc, "agent-alpha", "desktop.app", "user-1")
			f := newDisplayFixture(t, svc, anchor)
			stopped, revoked := make(chan struct{}), make(chan struct{})
			f.runStopped = stopped
			f.show(t, "first")
			receiver, _ := accountservice.AuthorizedLocalAppDecisionFromContext(f.receiver)
			receiver.SessionInvalidated = revoked
			f.receiver = accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), receiver)
			if !f.receive(t, "visible").CanPlay {
				t.Fatal("initial receiver not eligible")
			}
			original := *f

			turnID := reserveConversationPublicationTestTurn(t, svc, anchor)
			message := &publicChatStructuredEnvelope{Message: publicChatStructuredMessage{MessageID: "message", Text: "One reply."}}
			err := svc.commitPublicChatTranscriptTurn(t.Context(), anchor, turnID, publicChatTurnOriginUser, "publication test", nil, message.Message.Text, func(p *publicChatTurnProjectionState) {
				applyCommittedPublicChatMessageProjection(p, "", "", runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED, message, nil, &runtimev1.ScenarioStreamCompleted{FinishReason: runtimev1.FinishReason_FINISH_REASON_STOP}, nil)
			})
			if err != nil {
				t.Fatal(err)
			}
			svc.chatSurfaceMu.Lock()
			session, turn := *svc.chatAnchors[anchor], *svc.chatTurns[turnID]
			svc.chatSurfaceMu.Unlock()
			ticket := svc.committedDisplaySpeech(anchor, turnID, message.Message.MessageID)
			if ticket == nil {
				t.Fatal("visible receiver had no automatic demand at commit")
			}
			audio := make([]byte, 960) // One silent 20 ms frame, mono PCM16.
			if action == "switch-during-read" {
				audio = make([]byte, 960*1200) // 24 seconds, spans two display chunks.
			}
			const mediaType = "audio/pcm;rate=24000"
			const artifact = "inflight-reply"
			if err := svc.runtimeArtifacts.Put(artifact, runtimeartifact.ArtifactRecord{Bytes: audio, SizeBytes: int64(len(audio)), MimeType: mediaType}); err != nil {
				t.Fatal(err)
			}
			job := &displayVoiceJob{fakeVoiceLipsyncScenarioExecutor: &fakeVoiceLipsyncScenarioExecutor{
				jobID: "submitted", modelResolved: "speech/qwen3tts",
				artifact: &runtimev1.ScenarioArtifact{ArtifactId: artifact, MimeType: mediaType},
			}}
			svc.SetVoiceLipsyncScenarioExecutor(job, "", runtimev1.RoutePolicy_ROUTE_POLICY_UNSPECIFIED)
			if action == "hide-before-submit" {
				f.receive(t, "hidden")
				f.receive(t, "visible")
			}
			job.beforeResult = func() {
				if job.submissions != 1 {
					t.Fatal("handoff did not occur during the original job")
				}
				switch action {
				case "switch", "revoke":
					if action == "revoke" {
						close(revoked)
					}
					f.runStopped = nil
					if f.show(t, "other").CanPlay {
						t.Fatal("successor played without a stop receipt")
					}
					if action == "switch" {
						original.receive(t, "release")
					} else {
						close(stopped)
					}
				case "quiet":
					f.send(t, "quiet", "", "", proto.Bool(true))
					f.send(t, "quiet", "", "", proto.Bool(false))
				}
			}
			svc.publicChatRuntime().projectCommittedConversationVoice(t.Context(), session, turn, message, ticket)
			if job.cancels != 0 {
				t.Fatal("a display change must not cancel the conversation job")
			}
			if action == "hide-before-submit" {
				if job.submissions != 0 || svc.localAppConversationVoiceForTurn(anchor, turnID) != nil {
					t.Fatal("expired intent submitted a job")
				}
				return
			}
			if job.submissions != 1 || job.beforeResult != nil {
				t.Fatalf("submissions=%d voice=%v", job.submissions, svc.localAppConversationVoiceForTurn(anchor, turnID))
			}
			sidecar := svc.localAppConversationVoiceForTurn(anchor, turnID)
			if sidecar == nil || sidecar.ArtifactID != artifact {
				t.Fatalf("the submitted job lost its actual result: %v", sidecar)
			}
			read := func(r *displayFixture) ([]byte, error) {
				response, err := svc.ReceiveLocalAppDisplay(r.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{Action: "read", DisplayId: r.id, Material: "voice", VoiceId: ticket.id})
				return response.GetData(), err
			}
			poll := f.receive(t, "poll")
			if !poll.CanPlay {
				t.Fatal("future speech remained blocked")
			}
			if action == "switch-during-read" {
				if data, err := read(&original); err != nil || len(data) != presentationAssetStreamChunkBytes {
					t.Fatalf("first authorized audio chunk: %d bytes, %v", len(data), err)
				}
				gate := pausedDisplayVoiceRead{Store: svc.runtimeArtifacts, entered: make(chan struct{}, 1), resume: make(chan struct{})}
				svc.SetRuntimeArtifactStore(gate)
				result := make(chan error, 1)
				go func() {
					response, err := svc.ReceiveLocalAppDisplay(original.receiver, &runtimev1.ReceiveLocalAppDisplayRequest{
						Action: "read", DisplayId: original.id, Material: "voice", VoiceId: ticket.id, Offset: presentationAssetStreamChunkBytes,
					})
					if response != nil {
						t.Errorf("old display received %d bytes after handoff", len(response.Data))
					}
					result <- err
				}()
				select {
				case <-gate.entered:
				case <-time.After(2 * time.Second):
					t.Fatal("voice read did not start")
				}
				f.show(t, "other")
				close(gate.resume)
				if err := <-result; err == nil {
					t.Fatal("blocked voice read delayed the display switch or leaked the next chunk")
				}
				audit, err := svc.auditStore.ListEvents(&runtimev1.ListAuditEventsRequest{Domain: displayAuditDomain, PageSize: 200})
				if err != nil {
					t.Fatal(err)
				}
				var delivered, denied int
				for _, event := range audit.GetEvents() {
					if event.Operation != "display.receive.read" {
						continue
					}
					if event.ReasonCode == runtimev1.ReasonCode_ACTION_EXECUTED {
						delivered++
						if event.Payload.GetFields()["chunk_bytes"].GetNumberValue() != presentationAssetStreamChunkBytes {
							t.Fatal("audit did not match the authorized audio chunk")
						}
					} else {
						denied++
					}
				}
				if delivered != 1 || denied != 1 {
					t.Fatalf("voice read audit: delivered=%d denied=%d", delivered, denied)
				}
				original.receive(t, "release")
			}
			if action == "same" {
				if poll.VoiceId != ticket.id || poll.VoiceTurnRef != turnID {
					t.Fatal("original receipt lost playback")
				}
				if data, err := read(f); err != nil || !bytes.Equal(data, audio) {
					t.Fatalf("eligible read: %v", err)
				}
				caller := localAppConversationDecision(accountservice.LocalAppOperationInterruptConversation, 0x60, "user-1")
				client := authorizedAgentFixtureClient(t, svc, accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), caller))
				stop := func(id string) error {
					_, err := client.InterruptLocalAppConversationTurn(t.Context(), &runtimev1.InterruptLocalAppConversationTurnRequest{
						AgentHandle: mintLocalAppAgentHandle(caller, session.LocalAgentRef), ConversationAnchorId: anchor, ExpectedTurnId: &id,
					})
					return err
				}
				if reason, _ := grpcerr.ExtractReasonCode(stop("stale-turn")); reason != runtimev1.ReasonCode_AGENT_TURN_NOT_ACTIVE {
					t.Fatalf("stale interrupt: %s", reason)
				}
				if f.receive(t, "poll").VoiceId != ticket.id {
					t.Fatal("unrelated interrupt took the current playback")
				}
				if err := stop(turnID); err != nil {
					t.Fatalf("current playback interrupt: %v", err)
				}
			}
			if f.receive(t, "poll").VoiceId != "" {
				t.Fatal("expired audio was transferred or replayed")
			}
			for _, device := range []*displayFixture{&original, f} {
				if data, err := read(device); err == nil || len(data) != 0 {
					t.Fatal("revoked voice remained readable")
				}
			}
		})
	}
}
