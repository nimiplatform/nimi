package integration

import (
	"context"
	"errors"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/auditlog"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"

	"google.golang.org/protobuf/proto"
)

// @nimi-authority: rule.nimi.runtime.integration.provider-lifetime
func (s *Service) RegisterIntegrationProvider(ctx context.Context, req *runtimev1.RegisterIntegrationProviderRequest) (_ *runtimev1.RegisterIntegrationProviderResponse, err error) {
	record := s.beginAudit(ctx, "integration.provider.register")
	defer func() { record.finish(err) }()
	d, err := s.decision(ctx, localappop.OperationIntegrationProviderRegister)
	if err != nil {
		return nil, err
	}
	record.bind(d)
	if req == nil || len(req.IntegrationId) == 0 || len(req.IntegrationId) > 128 || len(req.DisplayName) == 0 || len(req.DisplayName) > 256 || len(req.Skill) > 16384 {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_PROVIDER_INPUT_INVALID")
	}
	if err := validateOperations(req.Operations); err != nil {
		return nil, err
	}
	// This first provider surface supports bounded local handlers, not nested
	// delegated execution. Do not claim cancellation/retry absent a handler contract.
	for _, op := range req.Operations {
		if (op.SnapshotRead != nil && (!op.GetSnapshotRead() || op.Effect != "read" || op.Files != nil)) || op.SupportsCancel || op.RetryPolicy != "none" ||
			len(op.ProtoReflect().GetUnknown()) != 0 || (op.Files != nil && (op.Effect != "write" || !validFileContract(op.Files))) {
			return nil, failure(codes.InvalidArgument, "INTEGRATION_PROVIDER_BEHAVIOR_UNSUPPORTED")
		}
	}
	id := ref("iap_", d.AccountID, d.RegisteredAppSubject, req.IntegrationId)
	record.set("target_ref", id)
	record.set("integration_id", req.IntegrationId)
	operationNames := make([]string, 0, len(req.Operations))
	for _, op := range req.Operations {
		operationNames = append(operationNames, op.Name)
	}
	record.set("operations", auditStrings(operationNames))
	t := target{Account: d.AccountID, Subject: d.RegisteredAppSubject, Public: &runtimev1.IntegrationTarget{TargetRef: id, IntegrationId: req.IntegrationId, DisplayName: req.DisplayName, Kind: "app", Available: true, Operations: req.Operations, Skill: req.Skill}}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.quiesced.Load() {
		return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
	}
	if previous := s.providers[id]; previous != nil && !sameScope(previous.decision, d) {
		return nil, failure(codes.AlreadyExists, "INTEGRATION_PROVIDER_ALREADY_ACTIVE")
	}
	// The provider target and its audit result commit together before the
	// provider becomes reachable in memory.
	if err := s.saveTargetRecorded(ctx, t, record); err != nil {
		if errors.Is(err, auditlog.ErrUnrecorded) {
			return nil, s.auditUnavailable(err)
		}
		return nil, err
	}
	if previous := s.providers[id]; previous != nil {
		previous.cancel()
		for _, c := range s.calls {
			if c.target.Public.TargetRef == id && c.fact.Status == "accepted" {
				s.cancelInvocationLocked(c)
			}
		}
	}
	providerCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	p := &provider{target: t, decision: d, ctx: providerCtx, cancel: cancel}
	s.providers[id] = p
	s.workers.Add(1)
	go func() {
		defer s.workers.Done()
		defer cancel()
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		defer s.removeProvider(id, p)
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-providerCtx.Done():
				return
			case <-d.SessionInvalidated:
				return
			case <-ticker.C:
				if !s.scopeLive(providerCtx, d, localappop.IngressIntegrationProviderPoll) {
					return
				}
			}
		}
	}()
	return &runtimev1.RegisterIntegrationProviderResponse{Target: proto.Clone(t.Public).(*runtimev1.IntegrationTarget)}, nil
}
func (s *Service) removeProvider(id string, p *provider) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.providers[id] != p {
		return
	}
	delete(s.providers, id)
	for _, c := range s.calls {
		if c.target.Public.TargetRef == id && c.providerSession == p.decision.SessionID {
			s.cancelInvocationLocked(c)
		}
	}
}
func (s *Service) UnregisterIntegrationProvider(ctx context.Context, req *runtimev1.UnregisterIntegrationProviderRequest) (_ *runtimev1.UnregisterIntegrationProviderResponse, err error) {
	record := s.beginAudit(ctx, "integration.provider.unregister")
	defer func() { record.finish(err) }()
	d, err := s.decision(ctx, localappop.OperationIntegrationProviderUnregister)
	if err != nil {
		return nil, err
	}
	record.bind(d)
	record.set("target_ref", req.GetTargetRef())
	s.mu.Lock()
	p := s.providers[req.GetTargetRef()]
	if p == nil || !sameScope(p.decision, d) {
		s.mu.Unlock()
		return nil, failure(codes.NotFound, "INTEGRATION_PROVIDER_NOT_FOUND")
	}
	// The removal is in-memory only: its result is durably recorded first, and
	// an unrecordable removal leaves the provider registered.
	if err := record.recordBeforeEffect(); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	p.cancel()
	s.mu.Unlock()
	s.removeProvider(req.GetTargetRef(), p)
	return &runtimev1.UnregisterIntegrationProviderResponse{Removed: true}, nil
}
func (s *Service) PollIntegrationProvider(ctx context.Context, req *runtimev1.PollIntegrationProviderRequest) (*runtimev1.PollIntegrationProviderResponse, error) {
	d, err := s.decision(ctx, localappop.OperationIntegrationProviderPoll)
	if err != nil {
		return nil, err
	}
	wait := req.GetWaitMs()
	if wait > 25000 {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_WAIT_LIMIT")
	}
	deadline := time.NewTimer(time.Duration(wait) * time.Millisecond)
	defer deadline.Stop()
	// A document may be replaced without ending its Host session. The old
	// poll must not hold the next registration or take its deliveries.
	poll, finish := context.WithCancel(ctx)
	defer finish()
	s.mu.Lock()
	for _, p := range s.providers {
		if sameScope(p.decision, d) {
			defer context.AfterFunc(p.ctx, finish)()
		}
	}
	s.mu.Unlock()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		if !s.scopeLive(ctx, d, localappop.IngressIntegrationProviderPoll) {
			return nil, failure(codes.PermissionDenied, "INTEGRATION_SCOPE_ENDED")
		}
		result := &runtimev1.PollIntegrationProviderResponse{}
		s.mu.Lock()
		if poll.Err() != nil {
			s.mu.Unlock()
			return result, ctx.Err()
		}
		for _, c := range s.calls {
			if c.target.Subject != d.RegisteredAppSubject || c.target.Account != d.AccountID || c.providerSession != d.SessionID {
				continue
			}
			if c.delivered && !c.cancelNotified && c.cancelRequested {
				c.cancelNotified = true
				result.CanceledCallIds = append(result.CanceledCallIds, c.fact.CallId)
				continue
			}
			if c.fact.Status != "accepted" || c.delivered || c.ctx.Err() != nil {
				continue
			}
			if !s.scopeLive(c.ctx, c.decision, localappop.IngressIntegrationCallInvoke) || !s.permitted(ctx, c.decision.AccountID, c.decision.RegisteredAppSubject, c.target.Public.TargetRef, c.op.Name) {
				s.cancelInvocationLocked(c)
				continue
			}
			c.delivered = true
			offered := &runtimev1.IntegrationProviderCall{CallId: c.fact.CallId, TargetRef: c.target.Public.TargetRef, Operation: c.op.Name, InputJson: c.input, ConsumerDisplayName: c.fact.ConsumerDisplayName, ConsumerRef: ref("icons_", c.decision.AccountID, c.decision.RegisteredAppSubject)}
			for _, input := range c.files.GetInputs() {
				offered.InputAssets = append(offered.InputAssets, proto.Clone(input.Source).(*runtimev1.IntegrationAssetInfo))
			}
			result.Calls = append(result.Calls, offered)
			if len(result.Calls) == 16 {
				break
			}
		}
		s.pollSnapshotReadsLocked(d, result)
		s.mu.Unlock()
		if len(result.Calls) > 0 || len(result.CanceledCallIds) > 0 || wait == 0 {
			return result, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-poll.Done():
			return result, ctx.Err()
		case <-d.SessionInvalidated:
			return nil, failure(codes.PermissionDenied, "INTEGRATION_SCOPE_ENDED")
		case <-s.ctx.Done():
			return nil, failure(codes.Unavailable, "INTEGRATION_UNAVAILABLE")
		case <-deadline.C:
			return result, nil
		case <-tick.C:
		}
	}
}
func (s *Service) CompleteIntegrationProvider(ctx context.Context, req *runtimev1.CompleteIntegrationProviderRequest) (_ *runtimev1.CompleteIntegrationProviderResponse, err error) {
	if req != nil && len(req.ProtoReflect().GetUnknown()) != 0 {
		return nil, invalidFiles()
	}
	if isSnapshotRead(req.GetCallId()) {
		return s.completeSnapshotRead(ctx, req)
	}
	record := s.beginAudit(ctx, "integration.provider.complete")
	defer func() { record.finish(err) }()
	d, err := s.decision(ctx, localappop.OperationIntegrationProviderComplete)
	if err != nil {
		return nil, err
	}
	record.bind(d)
	if req == nil {
		return nil, failure(codes.InvalidArgument, "INTEGRATION_INPUT_INVALID")
	}
	record.set("call_id", req.CallId)
	s.mu.Lock()
	c := s.calls[req.CallId]
	if c == nil || c.target.Account != d.AccountID || c.target.Subject != d.RegisteredAppSubject || c.providerSession != d.SessionID || !c.delivered || c.preparingAsset || c.fact.Status != "accepted" || c.ctx.Err() != nil {
		s.mu.Unlock()
		return record.notAccepted(), nil
	}
	files, received := c.files, c.fact.GetReceivedInputs()
	s.mu.Unlock()
	record.set("target_ref", c.target.Public.TargetRef)
	record.set("integration_operation", c.op.Name)
	if !s.scopeLive(c.ctx, c.decision, localappop.IngressIntegrationCallInvoke) || !s.permitted(ctx, c.decision.AccountID, c.decision.RegisteredAppSubject, c.target.Public.TargetRef, c.op.Name) {
		s.cancelInvocation(c)
		return record.notAccepted(), nil
	}
	if req.ReceiveInputs != nil {
		if req.ErrorCode != "" || req.ResultJson != "" || req.Output != nil {
			return nil, invalidFiles()
		}
		return s.receiveInputs(ctx, c, d, files.GetInputs(), req.ReceiveInputs.Destinations, record)
	}
	if req.ErrorCode != "" {
		if len(req.ErrorCode) > 128 || req.Output != nil || req.ResultJson != "" {
			return nil, failure(codes.InvalidArgument, "INTEGRATION_ERROR_BOUNDS")
		}
		record.set("call_state", "failed")
		return record.completion(s.finishProvider(ctx, c, d, "failed", "", "PROVIDER_FAILED", record)), nil
	}
	if int(received) != len(files.GetInputs()) || (req.Output != nil) != (files.GetOutputPath() != "") {
		return nil, invalidFiles()
	}
	if req.Output != nil && !validSource(req.Output, c.op.Files.OutputMediaType) {
		return nil, invalidFiles()
	}
	value, err := decodeJSON(req.ResultJson, maxOutput)
	if err != nil {
		return nil, err
	}
	if err := validateSchema(c.op.OutputSchemaJson, value); err != nil {
		return nil, err
	}
	if req.Output != nil {
		return s.completeAsset(ctx, c, d, files.OutputPath, req.Output, req.ResultJson, record)
	}
	record.set("call_state", "completed")
	return record.completion(s.finishProvider(ctx, c, d, "completed", req.ResultJson, "", record)), nil
}

// The final result acceptance and cancellation mutation share one boundary;
// validation outside the mutex cannot grant a late result a second chance.
// The accepted terminal fact and its audit result commit in one transaction.
// @nimi-authority: rule.nimi.runtime.integration.provider-lifetime
func (s *Service) finishProvider(providerCtx context.Context, c *invocation, completing accountservice.LocalAppCallerDecision, state, result, reason string, record *operationAudit) bool {
	return s.finishProviderGuarded(providerCtx, c, completing, state, result, reason, record, nil)
}

func (s *Service) finishProviderGuarded(providerCtx context.Context, c *invocation, completing accountservice.LocalAppCallerDecision, state, result, reason string, record *operationAudit, publish func() error) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.quiesced.Load() || c.ctx.Err() != nil || closed(c.decision.SessionInvalidated) || c.fact.Status != "accepted" {
		return false
	}
	p := s.providers[c.target.Public.TargetRef]
	if p == nil || p.decision.SessionID != c.providerSession || !sameScope(p.decision, completing) || p.ctx.Err() != nil || closed(p.decision.SessionInvalidated) {
		return false
	}
	accepted := false
	// The provider and consumer belong to the same Account. Reserve the common
	// writer and both current registration/session fences before the
	// result is made visible; an earlier validation does not authorize this commit.
	err := s.withCallScopesLocked(c, providerCtx, func(commitCtx context.Context) error {
		// Current expiry is checked by the App owner for both participants.
		if p.ctx.Err() != nil || closed(completing.SessionInvalidated) {
			return adapterError("INTEGRATION_SCOPE_ENDED")
		}
		if publish != nil {
			if err := publish(); err != nil {
				record.set("call_state", "failed")
				s.finishLockedInContext(commitCtx, c, "failed", "", "INTEGRATION_MEDIA_UNAVAILABLE", record)
				return nil
			}
		}
		if record != nil {
			record.set("call_state", state)
		}
		accepted = s.finishLockedInContext(commitCtx, c, state, result, reason, record)
		return nil
	})
	if err == nil {
		return accepted
	}
	s.cancelInvocationLocked(c)
	// A delivered write may already have happened. Losing publication authority
	// cannot rewrite that uncertainty as a claim that no effect occurred.
	terminal := "canceled"
	if c.delivered && c.op.Effect == "write" {
		terminal = "unconfirmed"
	}
	s.finishLocked(c, terminal, "", "INTEGRATION_SCOPE_ENDED", record)
	return false
}
