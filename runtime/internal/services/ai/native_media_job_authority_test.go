package ai

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"google.golang.org/grpc/codes"
	"google.golang.org/protobuf/proto"
)

func newNativeMediaWorkAuthorizer(account, app, subject string) *nativeMediaWorkAuthorizer {
	return &nativeMediaWorkAuthorizer{account: account, app: app, subject: subject}
}

// Explicit, revocable engineering authority. Production checks remain enabled;
// an authorized ingress decision alone is not a detached Job work permit.
type nativeMediaWorkAuthorizer struct {
	account, app, subject string
	mu                    sync.Mutex
	revoked               bool
	live                  map[chan struct{}]bool
}

func (a *nativeMediaWorkAuthorizer) AdmitJobWork(_ context.Context, d accountservice.LocalAppCallerDecision) (accountservice.JobWorkAuthority, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	denied := func() error {
		return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_APP_SCOPE_FORBIDDEN)
	}
	if a.revoked || d.AccountID != a.account || d.AppID != a.app || d.RegisteredAppSubject != a.subject {
		return accountservice.JobWorkAuthority{}, denied()
	}
	if a.live == nil {
		a.live = map[chan struct{}]bool{}
	}
	done := make(chan struct{})
	a.live[done] = true
	return accountservice.JobWorkAuthority{Invalidated: done, WithCurrent: func(ctx context.Context, fn func() error) error {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.revoked || !a.live[done] || ctx.Err() != nil {
			return denied()
		}
		return fn()
	}, Release: func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.live[done] {
			delete(a.live, done)
		}
	}}, nil
}

func (a *nativeMediaWorkAuthorizer) revoke() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.revoked = true
	for done := range a.live {
		delete(a.live, done)
		close(done)
	}
}

type deferredNativeBodyRead struct {
	*runtimeartifact.DiskStore
	blocked atomic.Bool
}

func (s *deferredNativeBodyRead) OpenJobBody(ctx context.Context, jobID, id string) (*runtimeartifact.ArtifactSource, bool) {
	if !s.blocked.Swap(true) {
		return nil, false
	}
	return s.DiskStore.OpenJobBody(ctx, jobID, id)
}

func TestCloudJobRechecksOriginalSlotAtEachHandoff(t *testing.T) {
	const app = "app.sound"
	const contract = "audio.sound_effect.generate"
	for _, tighten := range []string{"queued", "before-query", "after-query", "during-download", "retained"} {
		t.Run(tighten, func(t *testing.T) {
			policy := &externalJobTestPolicy{}
			var creates, polls, downloads atomic.Int32
			cdn := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				downloads.Add(1)
				if tighten == "during-download" {
					policy.restricted.Store(true)
				}
				w.Header().Set("Content-Type", "audio/wav")
				_, _ = w.Write(minimalWAVFixture())
			}))
			defer cdn.Close()
			api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				if r.Method == http.MethodPost {
					creates.Add(1)
					_, _ = w.Write([]byte(`{"task_id":"sound-1","state":"created"}`))
					return
				}
				polls.Add(1)
				if tighten == "after-query" {
					policy.restricted.Store(true)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"state": "success", "creations": []map[string]string{{"url": cdn.URL + "/rain.wav"}}})
			}))
			defer api.Close()
			f := newManagedCloudScenarioTestFixture(t, "vidu", "audio1.0", api.URL, Config{AllowLoopbackEndpoint: true})
			svc := f.service
			if tighten == "retained" {
				disk, err := runtimeartifact.NewDiskStore(t.TempDir())
				if err != nil {
					t.Fatal(err)
				}
				svc.SetRuntimeArtifactStore(&deferredNativeBodyRead{DiskStore: disk})
			}
			cfg := appAIConfig(app, &runtimev1.AIConfigCapabilityIntent{CapabilityContract: contract, Route: &runtimev1.AIConfigCapabilityIntent_Cloud{Cloud: &runtimev1.AIConfigCloudIntent{
				ConnectorRef: f.connectorID, Target: cloudModelTargetForDescriptor(f.descriptor, contract),
			}}})
			saved, err := svc.OverwriteAppAIConfig(desktopManagedAppAIConfigContext("user-001", app), &runtimev1.OverwriteAppAIConfigRequest{
				Config: cfg, SlotId: proto.String("render"), ExpectedRevision: "0",
			})
			if err != nil || !saved.GetCommitted() {
				t.Fatalf("configure slot: %v %v", saved, err)
			}
			svc.jobWorkAuthorizer = newNativeMediaWorkAuthorizer("user-001", app, "principal-1")
			svc.requireJobWorkAuthority = true
			svc.SetAppSlotRoutePolicyResolver(policy)
			decision := func(op accountservice.LocalAppOperation, capability string) context.Context {
				return accountservice.ContextWithAuthorizedLocalAppDecision(t.Context(), accountservice.LocalAppCallerDecision{
					AccountID: "user-001", AppID: app, RegisteredAppSubject: "principal-1",
					Operation: op, AuthorityClass: localappop.AuthorityClassAppAccess, OperationCapability: capability,
				})
			}
			var leases []func()
			if tighten == "queued" {
				for range 2 {
					release, _, err := svc.scheduler.Acquire(t.Context(), app)
					if err != nil {
						t.Fatal(err)
					}
					leases = append(leases, release)
					t.Cleanup(release)
				}
			}
			res, err := svc.SubmitLocalAppScenarioJob(decision(accountservice.LocalAppOperationScenarioJobSubmit, localappop.AppOperationIDScenarioJobSubmit), &runtimev1.SubmitLocalAppScenarioJobRequest{
				Selection: &runtimev1.AppAIConfigSelection{SlotId: "render"},
				Spec:      &runtimev1.SubmitLocalAppScenarioJobRequest_SoundEffectGenerate{SoundEffectGenerate: &runtimev1.SoundEffectGenerateScenarioSpec{Prompt: "soft rain on cedar roof"}},
			})
			if err != nil {
				t.Fatal(err)
			}
			id := res.GetJob().GetJobId()
			if tighten == "queued" {
				waitForImageJobStatus(t, svc, id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_QUEUED)
				policy.restricted.Store(true)
				leases[0]()
				job := waitForScenarioJobTerminalForLocalTextTest(t, svc, id)
				if job.GetReasonCode() != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED || creates.Load() != 0 || job.GetSubmissionOutcome() != runtimev1.ScenarioJobSubmissionOutcome_SCENARIO_JOB_SUBMISSION_OUTCOME_NOT_DISPATCHED {
					t.Fatalf("queued job=%v creates=%d", job, creates.Load())
				}
				return
			}
			waitForImageJobStatus(t, svc, id, runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING)
			waitScenarioJobWorkExit(t, svc.scenarioJobs, id)
			get := decision(accountservice.LocalAppOperationScenarioJobGet, localappop.AppOperationIDScenarioJobGet)
			req := &runtimev1.GetLocalAppScenarioJobRequest{JobId: id}
			if tighten == "retained" {
				out, err := svc.GetLocalAppScenarioJob(get, req)
				if err != nil || downloads.Load() != 1 || out.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING || out.GetObservationIssue() == nil {
					t.Fatalf("expected pending local read: %v err=%v", out, err)
				}
			}
			if tighten == "before-query" || tighten == "retained" {
				policy.restricted.Store(true)
			}
			out, err := svc.GetLocalAppScenarioJob(get, req)
			if tighten == "before-query" {
				if err != nil || creates.Load() != 1 || polls.Load() != 0 || downloads.Load() != 0 || out.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED {
					t.Fatalf("denied query: %v err=%v polls=%d", out, err, polls.Load())
				}
				return
			}
			if err != nil || creates.Load() != 1 || polls.Load() != 1 {
				t.Fatalf("observation=%v err=%v creates=%d polls=%d", out, err, creates.Load(), polls.Load())
			}
			if tighten == "after-query" {
				if downloads.Load() != 0 || out.GetObservationIssue().GetReasonCode() != runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED || out.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_RUNNING {
					t.Fatalf("denied download: %v downloads=%d", out, downloads.Load())
				}
			} else if downloads.Load() != 1 || out.GetJob().GetStatus() != runtimev1.ScenarioJobStatus_SCENARIO_JOB_STATUS_COMPLETED || len(out.GetJob().GetArtifacts()) != 1 {
				t.Fatalf("admitted download: %v downloads=%d", out, downloads.Load())
			}
		})
	}
}
