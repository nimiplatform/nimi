package integration

import (
	"context"
	"encoding/hex"
	"errors"
	"mime"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/appstorage"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"google.golang.org/grpc/codes"
)

func invalidFiles() error {
	return failure(codes.InvalidArgument, "INTEGRATION_MEDIA_INVALID")
}

func validFileContract(f *runtimev1.IntegrationFileContract) bool {
	if f.MaxInputs > 8 || f.MinInputs > f.MaxInputs || (f.MaxInputs > 0) != (f.InputMediaType != "") ||
		f.MaxInputs == 0 && f.OutputMediaType == "" || len(f.ProtoReflect().GetUnknown()) != 0 {
		return false
	}
	for _, v := range []string{f.InputMediaType, f.OutputMediaType} {
		if v == "" || v == "*/*" {
			continue
		}
		mt, _, err := mime.ParseMediaType(v)
		if err != nil || mt != v || !strings.Contains(v, "/") || strings.Contains(v, "*") || len(v) > 255 {
			return false
		}
	}
	return true
}

func validDestination(path string) bool {
	normalized, err := appstorage.NormalizeAssetRelativePath(path)
	return err == nil && normalized == path && path != ""
}

func validSource(e *runtimev1.IntegrationAssetEndpoint, expected string) bool {
	if e == nil || !validDestination(e.RelativePath) || e.Source == nil {
		return false
	}
	info := e.Source
	if info.SizeBytes == 0 || info.SizeBytes > maxMediaBytes || len(info.MediaType) > 255 ||
		strings.TrimSpace(info.MediaType) != info.MediaType || info.MediaType == "" ||
		(expected != "*/*" && info.MediaType != expected) {
		return false
	}
	digest, ok := strings.CutPrefix(info.Sha256, "sha256:")
	if !ok || len(digest) != 64 || strings.ToLower(digest) != digest {
		return false
	}
	_, err := hex.DecodeString(digest)
	return err == nil
}

// @nimi-authority: rule.nimi.runtime.integration.app-provider-asset-transfer
func validateFiles(contract *runtimev1.IntegrationFileContract, files *runtimev1.IntegrationCallFiles) error {
	if contract == nil && files == nil {
		return nil
	}
	if contract != nil && files == nil {
		if contract.MinInputs == 0 && contract.OutputMediaType == "" {
			return nil
		}
		return invalidFiles()
	}
	if contract == nil || len(files.Inputs) < int(contract.MinInputs) ||
		len(files.Inputs) > int(contract.MaxInputs) || (files.OutputPath != "") != (contract.OutputMediaType != "") ||
		files.OutputPath != "" && !validDestination(files.OutputPath) {
		return invalidFiles()
	}
	total := uint64(0)
	for _, input := range files.Inputs {
		if !validSource(input, contract.InputMediaType) {
			return invalidFiles()
		}
		total += uint64(input.Source.SizeBytes)
	}
	if total > 64<<20 {
		return invalidFiles()
	}
	return nil
}

// Each copy is visible independently. Refusing or stopping the second copy
// must never erase the receipt for the first one.
func (s *Service) receiveInputs(ctx context.Context, c *invocation, d accountservice.LocalAppCallerDecision, inputs []*runtimev1.IntegrationAssetEndpoint, paths []string, record *operationAudit) (*runtimev1.CompleteIntegrationProviderResponse, error) {
	if len(paths) == 0 || len(inputs) != len(paths) {
		return nil, invalidFiles()
	}
	used := make(map[string]bool, len(paths))
	for _, path := range paths {
		if !validDestination(path) || used[path] {
			return nil, invalidFiles()
		}
		used[path] = true
	}
	s.mu.Lock()
	if c.preparingAsset || c.fact.GetReceivedInputs() != 0 || c.fact.Status != "accepted" || c.ctx.Err() != nil {
		s.mu.Unlock()
		return record.notAccepted(), nil
	}
	c.preparingAsset = true
	s.mu.Unlock()

	sender := appstorage.ManagedOwner{AccountID: c.decision.AccountID, RegisteredAppSubject: c.decision.RegisteredAppSubject}
	receiver := appstorage.ManagedOwner{AccountID: d.AccountID, RegisteredAppSubject: d.RegisteredAppSubject}
	copyCtx, cancel := context.WithCancel(c.ctx)
	unwatch := context.AfterFunc(ctx, cancel)
	defer func() { unwatch(); cancel() }()
	for i, input := range inputs {
		err := s.copyProviderAsset(copyCtx, sender, receiver, input, paths[i], func(_ appstorage.AssetRecord, publish func() error) error {
			s.mu.Lock()
			defer s.mu.Unlock()
			p := s.providers[c.target.Public.TargetRef]
			if p == nil || !sameScope(p.decision, d) || p.ctx.Err() != nil {
				return errAssetCompletionEnded
			}
			return s.withCallScopesLocked(c, ctx, func(commit context.Context) error {
				if err := publish(); err != nil {
					return err
				}
				*c.fact.ReceivedInputs = uint32(i + 1)
				if i+1 == len(inputs) {
					record.set("call_state", "accepted")
					record.set("received_inputs", i+1)
					if err := s.saveFact(commit, c.decision, c.fact, record); err != nil {
						return adapterError("INTEGRATION_RESULT_RECORD_UNAVAILABLE")
					}
					record.committed()
				}
				return nil
			})
		})
		if errors.Is(err, errAssetCompletionEnded) {
			s.mu.Lock()
			c.preparingAsset = false
			s.mu.Unlock()
			return record.notAccepted(), nil
		}
		if err != nil {
			s.mu.Lock()
			c.preparingAsset = false
			p := s.providers[c.target.Public.TargetRef]
			providerGone := p == nil || !sameScope(p.decision, d) || p.ctx.Err() != nil
			s.mu.Unlock()
			if providerGone {
				return record.notAccepted(), nil
			}
			return s.assetFailure(ctx, c, d, record, err)
		}
	}
	s.mu.Lock()
	c.preparingAsset = false
	s.mu.Unlock()
	return &runtimev1.CompleteIntegrationProviderResponse{Accepted: true}, nil
}

func (s *Service) assetFailure(ctx context.Context, c *invocation, d accountservice.LocalAppCallerDecision, record *operationAudit, err error) (*runtimev1.CompleteIntegrationProviderResponse, error) {
	reason := "INTEGRATION_MEDIA_UNAVAILABLE"
	var ownerError adapterError
	if errors.As(err, &ownerError) {
		reason = string(ownerError)
	}
	state := "failed"
	if reason == "INTEGRATION_RESULT_RECORD_UNAVAILABLE" {
		state = "unconfirmed"
	}
	s.finishProvider(ctx, c, d, state, "", reason, record)
	return nil, failure(codes.FailedPrecondition, reason)
}

var errAssetCompletionEnded = errors.New("provider completion is no longer current")

// A provider can only send from or receive into its own partition. The peer's
// relative path comes from that peer's authenticated request, never from the sender.
func (s *Service) completeAsset(providerCtx context.Context, c *invocation, provider accountservice.LocalAppCallerDecision,
	destination string, source *runtimev1.IntegrationAssetEndpoint, result string, record *operationAudit) (*runtimev1.CompleteIntegrationProviderResponse, error) {
	s.mu.Lock()
	if c.preparingAsset || c.fact.Status != "accepted" || c.ctx.Err() != nil {
		s.mu.Unlock()
		return record.notAccepted(), nil
	}
	c.preparingAsset = true
	s.mu.Unlock()

	consumerOwner := appstorage.ManagedOwner{AccountID: c.decision.AccountID, RegisteredAppSubject: c.decision.RegisteredAppSubject}
	providerOwner := appstorage.ManagedOwner{AccountID: provider.AccountID, RegisteredAppSubject: provider.RegisteredAppSubject}
	ctx, cancel := context.WithCancel(c.ctx)
	unwatch := context.AfterFunc(providerCtx, cancel)
	defer func() { unwatch(); cancel() }()
	var accepted bool
	err := s.copyProviderAsset(ctx, providerOwner, consumerOwner, source, destination,
		func(_ appstorage.AssetRecord, publish func() error) error {
			var publicationError error
			published := false
			accepted = s.finishProviderGuarded(providerCtx, c, provider, "completed", result, "", record, func() error {
				publicationError = publish()
				published = publicationError == nil
				return publicationError
			})
			if publicationError != nil {
				return publicationError
			}
			if !published {
				return errAssetCompletionEnded
			}
			if !accepted {
				return adapterError("INTEGRATION_RESULT_RECORD_UNAVAILABLE")
			}
			return nil
		})
	if errors.Is(err, errAssetCompletionEnded) {
		s.mu.Lock()
		c.preparingAsset = false
		s.mu.Unlock()
		return record.notAccepted(), nil
	}
	if err != nil {
		s.mu.Lock()
		c.preparingAsset = false
		p := s.providers[c.target.Public.TargetRef]
		providerGone := p == nil || !sameScope(p.decision, provider) || p.ctx.Err() != nil
		s.mu.Unlock()
		if providerGone {
			return record.notAccepted(), nil
		}
		// The consumer must not see the provider's success JSON if its attachment did not commit.
		return s.assetFailure(providerCtx, c, provider, record, err)
	}
	return record.completion(accepted), nil
}

func (s *Service) copyProviderAsset(ctx context.Context, sender, receiver appstorage.ManagedOwner,
	source *runtimev1.IntegrationAssetEndpoint, destination string, guard appstorage.AssetCommitGuard) error {
	if s.assets == nil {
		return adapterError("INTEGRATION_MEDIA_UNAVAILABLE")
	}
	owned, err := s.assets.OpenOwnedIntegrationAsset(ctx, sender, source.RelativePath)
	if err != nil {
		return adapterError("INTEGRATION_MEDIA_UNAVAILABLE")
	}
	info := source.Source
	if owned.Record.SizeBytes != int64(info.SizeBytes) || owned.Record.MediaType != info.MediaType || owned.Record.SHA256 != info.Sha256 {
		_ = owned.Body.Close()
		return adapterError("INTEGRATION_MEDIA_INTEGRITY_INVALID")
	}
	_, err = s.assets.AdoptOwnedIntegrationMedia(ctx, receiver, destination, appstorage.VerifiedAssetInput{
		MediaType: info.MediaType, SizeBytes: int64(info.SizeBytes), SHA256: info.Sha256, Body: owned.Body,
	}, guard)
	return err
}
