package integration

import (
	"bytes"
	"context"
	"io"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/protobuf/proto"
)

const (
	assetToProvider = "input"
	assetToConsumer = "output"
)

func testFileContract(mode string) *runtimev1.IntegrationFileContract {
	if mode == assetToConsumer {
		return &runtimev1.IntegrationFileContract{OutputMediaType: "*/*"}
	}
	return &runtimev1.IntegrationFileContract{MinInputs: 1, MaxInputs: 2, InputMediaType: "application/octet-stream"}
}

type transferFixture struct {
	s             *Service
	assets        *publicationAssets
	c, p          accountservice.LocalAppCallerDecision
	target        string
	send, receive appstorage.ManagedOwner
	endpoint      *runtimev1.IntegrationAssetEndpoint
	destination   *runtimev1.IntegrationAssetEndpoint
	payload       []byte
	mode          string
}

func assetFixture(t *testing.T, mode string) *transferFixture {
	t.Helper()
	svc := newIntegrationTestService(t, nil)
	store, err := appstorage.NewAssetStore(t.TempDir(), appstorage.AssetPolicy{MinFreeBytes: 1})
	if err != nil {
		t.Fatal(err)
	}
	assets := &publicationAssets{store: store, prepared: make(chan struct{}), release: make(chan struct{})}
	svc.assets = assets
	f := &transferFixture{s: svc, assets: assets, c: testDecision("consumer", 3), p: testDecision("provider", 4), mode: mode}
	op := testOperation("write")
	op.Name = "session.file"
	op.Files = testFileContract(mode)
	target, err := svc.RegisterIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderRegister), &runtimev1.RegisterIntegrationProviderRequest{
		IntegrationId: "app-files", DisplayName: "App files", Operations: []*runtimev1.IntegrationOperation{op},
	})
	if err != nil {
		t.Fatal(err)
	}
	f.target = target.Target.TargetRef
	f.send = appstorage.ManagedOwner{AccountID: f.c.AccountID, RegisteredAppSubject: f.c.RegisteredAppSubject}
	f.receive = appstorage.ManagedOwner{AccountID: f.p.AccountID, RegisteredAppSubject: f.p.RegisteredAppSubject}
	if mode == assetToConsumer {
		f.send, f.receive = f.receive, f.send
	}
	f.payload = bytes.Repeat([]byte("managed file contents\n"), 65536)
	rec, err := store.Write(context.Background(), f.send, "original/document", "application/octet-stream", false, io.NopCloser(bytes.NewReader(f.payload)))
	if err != nil {
		t.Fatal(err)
	}
	f.endpoint = &runtimev1.IntegrationAssetEndpoint{RelativePath: rec.RelativePath, Source: &runtimev1.IntegrationAssetInfo{SizeBytes: uint32(rec.SizeBytes), Sha256: rec.SHA256, MediaType: rec.MediaType}}
	f.destination = &runtimev1.IntegrationAssetEndpoint{RelativePath: "received/document"}
	return f
}

func (f *transferFixture) invoke(asset *runtimev1.IntegrationAssetEndpoint) (*runtimev1.InvokeIntegrationCallResponse, error) {
	var files *runtimev1.IntegrationCallFiles
	if asset != nil {
		files = &runtimev1.IntegrationCallFiles{}
		if f.mode == assetToConsumer {
			files.OutputPath = asset.RelativePath
		} else {
			files.Inputs = []*runtimev1.IntegrationAssetEndpoint{asset}
		}
	}
	return f.s.InvokeIntegrationCall(testContext(f.c, localappop.OperationIntegrationCallInvoke), &runtimev1.InvokeIntegrationCallRequest{
		TargetRef: f.target, Operation: "session.file", InputJson: `{"session":"s"}`, Files: files,
	})
}
func (f *transferFixture) offer(t *testing.T) string {
	t.Helper()
	caller := f.endpoint
	if f.mode == assetToConsumer {
		caller = f.destination
	}
	if _, err := f.invoke(caller); err == nil {
		t.Fatal("transfer admitted before its operation grant")
	}
	grantTestTarget(t, f.s, f.c, f.target, "session.file")
	if _, err := f.invoke(nil); err == nil {
		t.Fatal("transfer admitted without owner's endpoint")
	}
	result, err := f.invoke(caller)
	if err != nil {
		t.Fatal(err)
	}
	polled, err := f.s.PollIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderPoll), &runtimev1.PollIntegrationProviderRequest{})
	if err != nil || len(polled.Calls) != 1 {
		t.Fatal(polled, err)
	}
	call := polled.Calls[0]
	if call.InputJson != `{"session":"s"}` || call.CallId != result.Call.CallId {
		t.Fatal(call)
	}
	if f.mode == assetToProvider && (len(call.InputAssets) != 1 || !proto.Equal(call.InputAssets[0], f.endpoint.Source)) || f.mode == assetToConsumer && len(call.InputAssets) != 0 {
		t.Fatal("unexpected offered metadata", call)
	}
	return call.CallId
}
func (f *transferFixture) complete(id string, endpoint *runtimev1.IntegrationAssetEndpoint) (*runtimev1.CompleteIntegrationProviderResponse, error) {
	if f.mode == assetToProvider {
		r, err := f.s.CompleteIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderComplete), &runtimev1.CompleteIntegrationProviderRequest{
			CallId: id, ReceiveInputs: &runtimev1.IntegrationInputReceipt{Destinations: []string{endpoint.RelativePath}},
		})
		if err != nil || !r.Accepted {
			return r, err
		}
		endpoint = nil
	}
	return f.s.CompleteIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderComplete), &runtimev1.CompleteIntegrationProviderRequest{
		CallId: id, ResultJson: `{"receipt":"opaque-id"}`, Output: endpoint,
	})
}

func TestAppProviderAssetTransferAcrossPartitions(t *testing.T) {
	for _, mode := range []string{assetToProvider, assetToConsumer} {
		t.Run(mode, func(t *testing.T) {
			f := assetFixture(t, mode)
			close(f.assets.release)
			id := f.offer(t)
			provider := f.destination
			if mode == assetToConsumer {
				provider = f.endpoint
			}
			result, err := f.complete(id, provider)
			if err != nil || !result.Accepted {
				t.Fatal(result, err)
			}
			fact := waitTestCall(t, f.s, f.c, id)
			if fact.Status != "completed" || fact.ResultJson != `{"receipt":"opaque-id"}` {
				t.Fatal(fact)
			}
			received, err := f.assets.store.Open(context.Background(), f.receive, f.destination.RelativePath)
			if err != nil {
				t.Fatal(err)
			}
			contents, err := io.ReadAll(received.Body)
			_ = received.Body.Close()
			if err != nil || !bytes.Equal(contents, f.payload) || received.Record.SHA256 != f.endpoint.Source.Sha256 {
				t.Fatal("transferred bytes changed", err)
			}
			if _, err = f.assets.store.Open(context.Background(), f.receive, f.endpoint.RelativePath); err == nil {
				t.Fatal("receiver can open private source path")
			}
			repeat, err := f.complete(id, provider)
			if err != nil || repeat.Accepted {
				t.Fatal("terminal completion repeated", repeat, err)
			}
			// A second accepted invocation cannot overwrite the first destination.
			caller := f.endpoint
			if mode == assetToConsumer {
				caller = f.destination
			}
			again, err := f.invoke(caller)
			if err != nil {
				t.Fatal(err)
			}
			_, err = f.s.PollIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderPoll), &runtimev1.PollIntegrationProviderRequest{})
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.complete(again.Call.CallId, provider); err == nil {
				t.Fatal("overwrote occupied destination")
			}
			failed := waitTestCall(t, f.s, f.c, again.Call.CallId)
			if failed.Status == "completed" || failed.ResultJson != "" {
				t.Fatal(failed)
			}
		})
	}
}

func TestAppProviderRevocationBeforeAssetPublication(t *testing.T) {
	f := assetFixture(t, assetToProvider)
	id := f.offer(t)
	done := make(chan struct{})
	go func() {
		r, err := f.complete(id, f.destination)
		if err == nil && r.Accepted {
			t.Error("accepted after revocation")
		}
		close(done)
	}()
	select {
	case <-f.assets.prepared:
	case <-time.After(3 * time.Second):
		t.Fatal("asset not prepared")
	}
	grantTestTarget(t, f.s, f.c, f.target)
	close(f.assets.release)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("publication did not settle")
	}
	fact := waitTestCall(t, f.s, f.c, id)
	if fact.Status != "unconfirmed" {
		t.Fatal(fact)
	}
	if _, err := f.assets.store.Open(context.Background(), f.receive, f.destination.RelativePath); err == nil {
		t.Fatal("revoked bytes published")
	}
}

func TestAppProviderRejectsChangedAssetAndOperationContract(t *testing.T) {
	f := assetFixture(t, assetToProvider)
	close(f.assets.release)
	id := f.offer(t)
	if _, err := f.assets.store.Write(context.Background(), f.send, f.endpoint.RelativePath, "application/octet-stream", true, io.NopCloser(bytes.NewReader([]byte("changed")))); err != nil {
		t.Fatal(err)
	}
	if _, err := f.complete(id, f.destination); err == nil {
		t.Fatal("source change was ignored")
	}
	fact := waitTestCall(t, f.s, f.c, id)
	if fact.ErrorCode != "INTEGRATION_MEDIA_INTEGRITY_INVALID" {
		t.Fatal(fact)
	}
	mode := assetToConsumer
	op := testOperation("write")
	op.Name = "session.file"
	op.Files = testFileContract(mode)
	if _, err := f.s.RegisterIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderRegister), &runtimev1.RegisterIntegrationProviderRequest{IntegrationId: "app-files", DisplayName: "App files", Operations: []*runtimev1.IntegrationOperation{op}}); err != nil || f.s.permitted(context.Background(), f.c.AccountID, f.c.RegisteredAppSubject, f.target, op.Name) {
		t.Fatal("changed direction failed or kept existing grant", err)
	}
}

func TestAppProviderAssetRejectsForeignSourceAndInvalidOffer(t *testing.T) {
	f := assetFixture(t, assetToProvider)
	close(f.assets.release)
	grantTestTarget(t, f.s, f.c, f.target, "session.file")
	for _, modify := range []func(*runtimev1.IntegrationAssetEndpoint){
		func(v *runtimev1.IntegrationAssetEndpoint) { v.RelativePath = "../other/document" },
		func(v *runtimev1.IntegrationAssetEndpoint) { v.Source.SizeBytes = maxMediaBytes + 1 },
		func(v *runtimev1.IntegrationAssetEndpoint) { v.Source.Sha256 = "invalid" },
		func(v *runtimev1.IntegrationAssetEndpoint) { v.Source = nil },
	} {
		candidate := proto.Clone(f.endpoint).(*runtimev1.IntegrationAssetEndpoint)
		modify(candidate)
		if _, err := f.invoke(candidate); err == nil {
			t.Fatal("invalid source was accepted")
		}
	}
	foreign := proto.Clone(f.endpoint).(*runtimev1.IntegrationAssetEndpoint)
	foreign.RelativePath = "private/another-source"
	if _, err := f.assets.store.Write(context.Background(), f.receive, foreign.RelativePath, foreign.Source.MediaType, false, io.NopCloser(bytes.NewReader(f.payload))); err != nil {
		t.Fatal(err)
	}
	request, err := f.invoke(foreign)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.s.PollIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderPoll), &runtimev1.PollIntegrationProviderRequest{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.complete(request.Call.CallId, f.destination); err == nil {
		t.Fatal("copied a source in a different partition")
	}
	if _, err = f.assets.store.Open(context.Background(), f.receive, f.destination.RelativePath); err == nil {
		t.Fatal("published a foreign source")
	}
}

type revokeSecond struct {
	*publicationAssets
	revoke func()
}

func (a *revokeSecond) AdoptOwnedIntegrationMedia(ctx context.Context, owner appstorage.ManagedOwner, path string, input appstorage.VerifiedAssetInput, guard appstorage.AssetCommitGuard) (appstorage.AssetRecord, error) {
	return a.publicationAssets.AdoptOwnedIntegrationMedia(ctx, owner, path, input, func(rec appstorage.AssetRecord, publish func() error) error {
		if path == "in/b" {
			a.revoke()
		}
		return guard(rec, publish)
	})
}

func TestReceiveOrderedInputsThenDeliverResult(t *testing.T) {
	for _, scenario := range []string{"success", "second-input-changed", "revoke-before-second-publication"} {
		t.Run(scenario, func(t *testing.T) {
			f := assetFixture(t, assetToProvider)
			close(f.assets.release)
			if scenario == "revoke-before-second-publication" {
				f.s.assets = &revokeSecond{f.assets, func() { grantTestTarget(t, f.s, f.c, f.target) }}
			}
			op := testOperation("write")
			op.Name = "compare"
			op.Files = testFileContract(assetToProvider)
			op.Files.OutputMediaType = "text/plain"
			op.Files.MinInputs = 2
			if _, err := f.s.RegisterIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderRegister), &runtimev1.RegisterIntegrationProviderRequest{IntegrationId: "app-files", DisplayName: "Compare", Operations: []*runtimev1.IntegrationOperation{op}}); err != nil {
				t.Fatal(err)
			}
			grantTestTarget(t, f.s, f.c, f.target, op.Name)
			put := func(owner appstorage.ManagedOwner, path, media, value string) *runtimev1.IntegrationAssetEndpoint {
				t.Helper()
				rec, err := f.assets.store.Write(context.Background(), owner, path, media, true, io.NopCloser(bytes.NewBufferString(value)))
				if err != nil {
					t.Fatal(err)
				}
				return &runtimev1.IntegrationAssetEndpoint{RelativePath: path, Source: &runtimev1.IntegrationAssetInfo{Sha256: rec.SHA256, SizeBytes: uint32(rec.SizeBytes), MediaType: media}}
			}
			second := put(f.send, "original/b", op.Files.InputMediaType, "second")
			files := &runtimev1.IntegrationCallFiles{Inputs: []*runtimev1.IntegrationAssetEndpoint{f.endpoint, second}, OutputPath: "my/report"}
			invoke := func() (*runtimev1.InvokeIntegrationCallResponse, error) {
				return f.s.InvokeIntegrationCall(testContext(f.c, localappop.OperationIntegrationCallInvoke), &runtimev1.InvokeIntegrationCallRequest{TargetRef: f.target, Operation: op.Name, InputJson: "{}", Files: files})
			}
			second.Source.MediaType = "text/plain"
			if _, err := invoke(); err == nil {
				t.Fatal("accepted wrong input type")
			}
			second.Source.MediaType = op.Files.InputMediaType
			r, err := invoke()
			if err != nil {
				t.Fatal(err)
			}
			call := pollTestProvider(t, f.s, f.p).Calls[0]
			if len(call.InputAssets) != 2 || !proto.Equal(call.InputAssets[1], second.Source) {
				t.Fatal(call)
			}
			if scenario == "second-input-changed" {
				put(f.send, "original/b", op.Files.InputMediaType, "tampered")
			}
			complete := func(req *runtimev1.CompleteIntegrationProviderRequest) (*runtimev1.CompleteIntegrationProviderResponse, error) {
				req.CallId = r.Call.CallId
				return f.s.CompleteIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderComplete), req)
			}
			output := put(f.receive, "answer", "text/plain", "result")
			done := &runtimev1.CompleteIntegrationProviderRequest{Output: output, ResultJson: "{}"}
			if _, err := complete(done); err == nil {
				t.Fatal("success before receipt")
			}
			accept := &runtimev1.CompleteIntegrationProviderRequest{ReceiveInputs: &runtimev1.IntegrationInputReceipt{Destinations: []string{"in/a", "in/b"}}}
			accepted, err := complete(accept)
			if scenario != "success" {
				if err == nil || accepted.GetAccepted() {
					t.Fatal("second disclosure succeeded")
				}
				want := "failed"
				if scenario == "revoke-before-second-publication" {
					want = "unconfirmed"
				}
				first, err := f.assets.store.Open(context.Background(), f.receive, "in/a")
				if err != nil {
					t.Fatal(err)
				}
				_ = first.Body.Close()
				if _, err := f.assets.store.Open(context.Background(), f.receive, "in/b"); err == nil {
					t.Fatal("second file published")
				}
				fact := waitTestCall(t, f.s, f.c, r.Call.CallId)
				if fact.GetReceivedInputs() != 1 || fact.Status != want || fact.ResultJson != "" {
					t.Fatal(fact)
				}
				return
			}
			if err != nil || !accepted.Accepted {
				t.Fatal(accepted, err)
			}
			for idx, path := range accept.ReceiveInputs.Destinations {
				got, err := f.assets.store.Open(context.Background(), f.receive, path)
				if err != nil {
					t.Fatal(err)
				}
				_ = got.Body.Close()
				if got.Record.SHA256 != files.Inputs[idx].Source.Sha256 {
					t.Fatal("input order changed")
				}
			}
			if dup, _ := complete(accept); dup.GetAccepted() {
				t.Fatal("twice accepted")
			}
			if _, err := complete(&runtimev1.CompleteIntegrationProviderRequest{ResultJson: "{}"}); err == nil {
				t.Fatal("missing output accepted")
			}
			if result, err := complete(done); err != nil || !result.Accepted {
				t.Fatal(result, err)
			}
			fact := waitTestCall(t, f.s, f.c, r.Call.CallId)
			if fact.GetReceivedInputs() != 2 || fact.Status != "completed" {
				t.Fatal(fact)
			}
			got, err := f.assets.store.Open(context.Background(), f.send, files.OutputPath)
			if err != nil {
				t.Fatal(err)
			}
			_ = got.Body.Close()
			if got.Record.SHA256 != output.Source.Sha256 {
				t.Fatal("output mismatch")
			}
		})
	}
}

func TestInputReceiptSurvivesCancellationAndHistoryDoesNotInventAZeroAfterRestart(t *testing.T) {
	f := assetFixture(t, assetToProvider)
	close(f.assets.release)
	id := f.offer(t)
	receipt, err := f.s.CompleteIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderComplete),
		&runtimev1.CompleteIntegrationProviderRequest{CallId: id, ReceiveInputs: &runtimev1.IntegrationInputReceipt{Destinations: []string{"in/a"}}})
	if err != nil || !receipt.GetAccepted() {
		t.Fatalf("input receipt: %v %v", receipt, err)
	}
	if _, err := f.s.CancelIntegrationCall(testContext(f.c, localappop.OperationIntegrationCallCancel), &runtimev1.CancelIntegrationCallRequest{CallId: id}); err != nil {
		t.Fatal(err)
	}
	fact := waitTestCall(t, f.s, f.c, id)
	if fact.GetReceivedInputs() != 1 || fact.Status != "unconfirmed" || fact.ResultJson != "" {
		t.Fatalf("cancellation changed a confirmed disclosure: %v", fact)
	}
	if err := f.s.Close(); err != nil {
		t.Fatal(err)
	}
	fresh, err := New(Options{Backend: f.s.backend, Audit: f.s.audit, Revalidator: f.s.revalidator})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = fresh.Close() }()
	result, err := fresh.GetIntegrationCall(testContext(f.c, localappop.OperationIntegrationCallGet), &runtimev1.GetIntegrationCallRequest{CallId: id})
	if err != nil || result.Call.Status != "unconfirmed" || result.Call.ReceivedInputs != nil || result.Call.ResultJson != "" {
		t.Fatalf("history must preserve uncertainty without replay: %v %v", result, err)
	}
	copy, err := f.assets.store.Open(t.Context(), f.receive, "in/a")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = copy.Body.Close() }()
	if copy.Record.SHA256 != f.endpoint.Source.Sha256 {
		t.Fatal("the previously disclosed input changed")
	}
}

func TestZeroInputNoOutputFileContractAllowsNilFiles(t *testing.T) {
	f := assetFixture(t, assetToProvider)
	close(f.assets.release)
	op := testOperation("write")
	op.Name = "optional_attach"
	op.Files = &runtimev1.IntegrationFileContract{
		MinInputs:       0,
		MaxInputs:       4,
		InputMediaType:  "image/png",
		OutputMediaType: "",
	}
	if _, err := f.s.RegisterIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderRegister), &runtimev1.RegisterIntegrationProviderRequest{
		IntegrationId: "app-files", DisplayName: "Optional Attach", Operations: []*runtimev1.IntegrationOperation{op},
	}); err != nil {
		t.Fatal(err)
	}
	grantTestTarget(t, f.s, f.c, f.target, op.Name)
	r, err := f.s.InvokeIntegrationCall(testContext(f.c, localappop.OperationIntegrationCallInvoke), &runtimev1.InvokeIntegrationCallRequest{
		TargetRef: f.target, Operation: op.Name, InputJson: "{}", Files: nil,
	})
	if err != nil {
		t.Fatalf("expected 0-input/no-output contract with nil Files to succeed, got %v", err)
	}
	call := pollTestProvider(t, f.s, f.p).Calls[0]
	if len(call.InputAssets) != 0 {
		t.Fatalf("expected 0 input assets, got %d", len(call.InputAssets))
	}
	done, err := f.s.CompleteIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderComplete), &runtimev1.CompleteIntegrationProviderRequest{
		CallId: r.Call.CallId, ResultJson: `{"ok":true}`,
	})
	if err != nil || !done.GetAccepted() {
		t.Fatalf("complete 0-file call = (%+v, %v), want accepted", done, err)
	}
	fact := waitTestCall(t, f.s, f.c, r.Call.CallId)
	if fact.Status != "completed" || fact.ResultJson != `{"ok":true}` {
		t.Fatalf("unexpected terminal fact: %+v", fact)
	}
}

func TestReceiveInputsReturnsNotAcceptedWhenProviderEndsDuringCopy(t *testing.T) {
	f := assetFixture(t, assetToProvider)
	callID := f.offer(t)
	resCh := make(chan struct {
		resp *runtimev1.CompleteIntegrationProviderResponse
		err  error
	}, 1)
	go func() {
		resp, err := f.s.CompleteIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderComplete), &runtimev1.CompleteIntegrationProviderRequest{
			CallId:        callID,
			ReceiveInputs: &runtimev1.IntegrationInputReceipt{Destinations: []string{"in/a"}},
		})
		resCh <- struct {
			resp *runtimev1.CompleteIntegrationProviderResponse
			err  error
		}{resp, err}
	}()
	select {
	case <-f.assets.prepared:
	case <-time.After(3 * time.Second):
		t.Fatal("asset not prepared")
	}
	// Unregister provider while receiveInputs is blocked before commit guard -> must return {Accepted: false}, nil (NOT INTEGRATION_MEDIA_UNAVAILABLE).
	f.s.mu.Lock()
	if p := f.s.providers[f.target]; p != nil {
		p.cancel()
		delete(f.s.providers, f.target)
	}
	f.s.mu.Unlock()
	close(f.assets.release)
	out := <-resCh
	if out.err != nil || out.resp == nil || out.resp.GetAccepted() {
		t.Fatalf("receiveInputs after provider end = (%+v, %v), want (Accepted:false, nil)", out.resp, out.err)
	}
}

type blockingOpenAssets struct {
	*publicationAssets
	opened chan struct{}
}

func (a *blockingOpenAssets) OpenOwnedIntegrationAsset(ctx context.Context, owner appstorage.ManagedOwner, path string) (*appstorage.AssetSource, error) {
	select {
	case <-a.opened:
	default:
		close(a.opened)
	}
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestCompleteProviderReturnsNotAcceptedWhenProviderEndsMidCopyBeforeGuard(t *testing.T) {
	for _, mode := range []string{assetToProvider, assetToConsumer} {
		t.Run(mode, func(t *testing.T) {
			f := assetFixture(t, mode)
			blocking := &blockingOpenAssets{publicationAssets: f.assets, opened: make(chan struct{})}
			f.s.assets = blocking
			callID := f.offer(t)

			resCh := make(chan struct {
				resp *runtimev1.CompleteIntegrationProviderResponse
				err  error
			}, 1)
			go func() {
				endpoint := f.destination
				if mode == assetToConsumer {
					endpoint = f.endpoint
				}
				resp, err := f.complete(callID, endpoint)
				resCh <- struct {
					resp *runtimev1.CompleteIntegrationProviderResponse
					err  error
				}{resp, err}
			}()
			select {
			case <-blocking.opened:
			case <-time.After(3 * time.Second):
				t.Fatal("copy did not enter OpenOwnedIntegrationAsset")
			}
			// Unregister provider while copyCtx is blocked in OpenOwnedIntegrationAsset -> cancels copyCtx before AdoptOwnedIntegrationMedia.
			if _, err := f.s.UnregisterIntegrationProvider(testContext(f.p, localappop.OperationIntegrationProviderUnregister), &runtimev1.UnregisterIntegrationProviderRequest{
				TargetRef: f.target,
			}); err != nil {
				t.Fatalf("UnregisterIntegrationProvider: %v", err)
			}

			out := <-resCh
			if out.err != nil || out.resp == nil || out.resp.GetAccepted() {
				t.Fatalf("complete(%s) after mid-copy provider end = (%+v, %v), want (Accepted:false, nil)", mode, out.resp, out.err)
			}
		})
	}
}
