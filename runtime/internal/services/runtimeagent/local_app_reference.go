package runtimeagent

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"net"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/localappop"
	"github.com/nimiplatform/nimi/runtime/internal/protocol/envelope"
	accountservice "github.com/nimiplatform/nimi/runtime/internal/services/account"
	"github.com/nimiplatform/nimi/runtime/internal/services/appactivity"
	"golang.org/x/net/idna"
	"google.golang.org/grpc/codes"
)

const localAppAgentHandlePrefix = "agent_ref_"

type localAppIngressCommitter interface {
	CommitLocalAppIngress(context.Context, localappop.Ingress, func(context.Context) error) error
}

func (s *Service) persistLocalAppConversationCommitLocked(ctx context.Context, ingress localappop.Ingress, initial accountservice.LocalAppCallerDecision, anchorID string, hooks ...runtimeAgentStateTxHook) error {
	snapshot, err := s.capturePublicChatSurfaceSnapshotLocked(anchorID)
	if err != nil {
		return err
	}
	err = s.commitLocalAppOwnerMutation(ctx, ingress, initial, func(current context.Context) error {
		return s.backend.WriteTx(current, func(tx *sql.Tx) error {
			if err := persistPublicChatSurfaceStateTx(tx, snapshot); err != nil {
				return err
			}
			for _, hook := range hooks {
				if hook != nil {
					if err := hook(tx); err != nil {
						return err
					}
				}
			}
			return nil
		})
	})
	if err == nil {
		s.markPersistedTranscriptLocked(snapshot)
	}
	return err
}

// The owner lock precedes the persistence writer and existing Account /
// registration / session fence. Keep the reserved context through SQL commit.
// @nimi-authority: rule.nimi.runtime.integration.final-publication
func (s *Service) commitLocalAppOwnerMutation(ctx context.Context, ingress localappop.Ingress, initial accountservice.LocalAppCallerDecision, persist func(context.Context) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	committer, ok := s.localAppIngressRevalidator.(localAppIngressCommitter)
	if !ok || s.backend == nil || s.isClosed() {
		return localAppConversationOwnerUnavailable()
	}
	return s.backend.WithSerializedWriter(ctx, func(writerCtx context.Context) error {
		return committer.CommitLocalAppIngress(writerCtx, ingress, func(current context.Context) error {
			decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(current)
			if !ok || current.Err() != nil || decision.SessionID != initial.SessionID || decision.AccountID != initial.AccountID || decision.AppID != initial.AppID || decision.RegisteredAppSubject != initial.RegisteredAppSubject {
				return localAppAgentAccessDenied()
			}
			return persist(current)
		})
	})
}

// @nimi-authority: rule.nimi.runtime.agent-participation.r197
func (s *Service) ResolveDesktopAgentReference(ctx context.Context, req *runtimev1.ResolveDesktopAgentReferenceRequest) (*runtimev1.ResolveDesktopAgentReferenceResponse, error) {
	decision, ok := authorizedLocalAppAgentDecision(ctx, accountservice.LocalAppOperationReferenceList)
	if !ok || decision.AppID != envelope.ProtectedDesktopAppID || decision.TrustClass != accountservice.LocalAppTrustClassBuiltIn ||
		req == nil || req.GetLocalAgentRef() == "" || strings.TrimSpace(req.GetLocalAgentRef()) != req.GetLocalAgentRef() {
		return nil, localAppAgentAccessDenied()
	}
	s.mu.RLock()
	if s.accountTerminationFencedLocked(decision.AccountID) {
		s.mu.RUnlock()
		return nil, localAppAgentAccessDenied()
	}
	item, err := ownedLocalAgentProjection(s.agents[req.GetLocalAgentRef()], decision.AccountID, false)
	s.mu.RUnlock()
	if err != nil {
		return nil, grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_LOCAL_APP_OWNER_UNAVAILABLE)
	}
	if item.LocalAgentID != req.GetLocalAgentRef() {
		return nil, localAppAgentAccessDenied()
	}
	item.AvatarURL = s.partnerAvatar(ctx, item.LocalAgentID)
	references, valid := projectLocalAppAgentReferences(decision, []accountservice.LocalAgentOwnerProjection{item})
	if !valid {
		return nil, localAppAgentAccessDenied()
	}
	return &runtimev1.ResolveDesktopAgentReferenceResponse{Reference: references[0]}, nil
}

// @nimi-authority: definition.nimi.runtime.agent-participation.app-consume-plane
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-agid-009a
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-agid-009b
// ListLocalAppAgentReferences projects active partners by default. Only the
// personal inventory includes inactive partners and the account's pin.
func (s *Service) ListLocalAppAgentReferences(
	ctx context.Context,
	req *runtimev1.ListLocalAppAgentReferencesRequest,
) (*runtimev1.ListLocalAppAgentReferencesResponse, error) {
	decision, ok := authorizedLocalAppAgentDecision(ctx, accountservice.LocalAppOperationReferenceList)
	personal := req.GetPersonalOnly()
	if !ok || (personal && !hasPersonalAgentScope(decision)) {
		return nil, localAppAgentAccessDenied()
	}
	inventory, err := s.listOwnedLocalAgents(ctx, decision.AccountID, personal)
	if err != nil {
		return nil, localAppConversationOwnerUnavailable()
	}
	references, ok := projectLocalAppAgentReferences(decision, inventory)
	if !ok {
		return nil, localAppConversationOwnerUnavailable()
	}
	response := &runtimev1.ListLocalAppAgentReferencesResponse{References: references}
	if personal {
		if err := s.populatePersonalAgentInventory(ctx, decision, inventory, response); err != nil {
			return nil, err
		}
	}
	return response, nil
}

func authorizedLocalAppAgentDecision(
	ctx context.Context,
	operation accountservice.LocalAppOperation,
) (accountservice.LocalAppCallerDecision, bool) {
	decision, ok := accountservice.AuthorizedLocalAppDecisionFromContext(ctx)
	return decision, ok && decision.Operation == operation &&
		decision.AuthorityClass == localappop.AuthorityClassAppAccess &&
		hasLocalAppSessionID(decision.SessionID[:]) &&
		strings.TrimSpace(decision.AccountID) != "" &&
		strings.TrimSpace(decision.AppID) != "" &&
		strings.TrimSpace(decision.RegisteredAppSubject) != ""
}

func (s *Service) revalidateLocalAppAgentScope(ctx context.Context, ingress localappop.Ingress, initial accountservice.LocalAppCallerDecision) (accountservice.LocalAppCallerDecision, error) {
	if s.localAppIngressRevalidator == nil {
		return accountservice.LocalAppCallerDecision{}, localAppConversationOwnerUnavailable()
	}
	current, err := s.localAppIngressRevalidator.AuthorizeLocalAppIngress(ctx, ingress)
	if err != nil {
		return accountservice.LocalAppCallerDecision{}, err
	}
	decision, ok := authorizedLocalAppAgentDecision(current, initial.Operation)
	if !ok || decision.SessionID != initial.SessionID || decision.AccountID != initial.AccountID || decision.RegisteredAppSubject != initial.RegisteredAppSubject || decision.AccountGeneration != initial.AccountGeneration {
		return accountservice.LocalAppCallerDecision{}, localAppAgentAccessDenied()
	}
	return decision, nil
}

func projectLocalAppAgentReferences(
	decision accountservice.LocalAppCallerDecision,
	inventory []accountservice.LocalAgentOwnerProjection,
) ([]*runtimev1.LocalAppAgentReference, bool) {
	return projectLocalAppAgentReferencesForOperation(decision, inventory, accountservice.LocalAppOperationReferenceList)
}

func projectLocalAppAgentReferencesForOperation(decision accountservice.LocalAppCallerDecision, inventory []accountservice.LocalAgentOwnerProjection, operation accountservice.LocalAppOperation) ([]*runtimev1.LocalAppAgentReference, bool) {
	if operation != accountservice.LocalAppOperationReferenceList && operation != localappop.OperationAgentWorkReferenceList && operation != localappop.OperationCharacterSourceList && operation != localappop.OperationCharacterSourceConnect {
		return nil, false
	}
	classification, err := localappop.ClassifyOperation(operation)
	if err != nil || decision.OperationCapability != string(classification.Domain) {
		return nil, false
	}
	if _, ok := authorizedLocalAppAgentDecision(
		accountservice.ContextWithAuthorizedLocalAppDecision(context.Background(), decision), operation,
	); !ok {
		return nil, false
	}
	seenIDs := make(map[string]struct{}, len(inventory))
	seenHandles := make(map[string]struct{}, len(inventory))
	references := make([]*runtimev1.LocalAppAgentReference, 0, len(inventory))
	for _, item := range inventory {
		localAgentID := strings.TrimSpace(item.LocalAgentID)
		displayName := strings.TrimSpace(item.DisplayName)
		if localAgentID == "" || localAgentID != item.LocalAgentID ||
			!safeLocalAppAgentDisplayName(displayName) || displayName != item.DisplayName {
			return nil, false
		}
		if _, duplicate := seenIDs[localAgentID]; duplicate {
			return nil, false
		}
		seenIDs[localAgentID] = struct{}{}
		handle := mintLocalAppAgentHandle(decision, localAgentID)
		if handle == "" {
			return nil, false
		}
		if _, duplicate := seenHandles[handle]; duplicate {
			return nil, false
		}
		seenHandles[handle] = struct{}{}
		reference := &runtimev1.LocalAppAgentReference{
			AgentHandle:      handle,
			AgentBinding:     MintLocalAppAgentBinding(decision, localAgentID),
			ActivityAgentRef: appactivity.AgentAssociationRef(decision.AccountID, localAgentID),
			DisplayName:      displayName,
		}
		if item.AvatarURL != nil && (safeLocalAppAgentAvatarURL(*item.AvatarURL) || localPartnerImage(*item.AvatarURL)) {
			avatarURL := *item.AvatarURL
			reference.AvatarUrl = &avatarURL
		}
		references = append(references, reference)
	}
	return references, true
}

// MintLocalAppAgentBinding provides stable correlation within an account and
// registered App. It never grants access or replaces the current handle.
func MintLocalAppAgentBinding(decision accountservice.LocalAppCallerDecision, localAgentID string) string {
	mac := hmac.New(sha256.New, []byte(localAgentID))
	_, _ = mac.Write([]byte("nimi.runtime.app-agent-binding/v1\x00" + decision.AccountID + "\x00" + decision.RegisteredAppSubject))
	return "agent_binding_" + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func mintLocalAppAgentHandle(decision accountservice.LocalAppCallerDecision, localAgentID string) string {
	localAgentID = strings.TrimSpace(localAgentID)
	if !hasLocalAppSessionID(decision.SessionID[:]) || localAgentID == "" {
		return ""
	}
	mac := hmac.New(sha256.New, decision.SessionID[:])
	_, _ = mac.Write([]byte("nimi.runtime.local-app-agent-reference/v1\x00"))
	_, _ = mac.Write([]byte(strings.TrimSpace(decision.RegisteredAppSubject)))
	_, _ = mac.Write([]byte{0})
	_, _ = mac.Write([]byte(strings.TrimSpace(decision.AccountID)))
	_, _ = mac.Write([]byte{0})
	_, _ = mac.Write([]byte(localAgentID))
	return localAppAgentHandlePrefix + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func hasLocalAppSessionID(value []byte) bool {
	for _, item := range value {
		if item != 0 {
			return true
		}
	}
	return false
}

func safeLocalAppAgentDisplayName(value string) bool {
	return value != "" && value == strings.TrimSpace(value) && utf8.ValidString(value) &&
		len([]byte(value)) <= 256 && !strings.ContainsAny(value, "\x00\r\n")
}

func safeLocalAppAgentAvatarURL(value string) bool {
	if value == "" || value != strings.TrimSpace(value) || len(value) > 2048 ||
		strings.ContainsFunc(value, unicode.IsControl) {
		return false
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.Opaque != "" ||
		parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" ||
		parsed.Hostname() == "" || (parsed.Port() != "" && parsed.Port() != "443") {
		return false
	}
	// Media is interpreted by browsers. Normalize IDNA separators and names
	// before checking locality, and reject browser IPv4 number spellings too.
	asciiHost, err := idna.Lookup.ToASCII(parsed.Hostname())
	if err != nil || strings.ContainsAny(parsed.Host, "[]") {
		return false
	}
	host := strings.ToLower(strings.TrimRight(asciiHost, "."))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") ||
		strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return false
	}
	lastLabel := host[strings.LastIndex(host, ".")+1:]
	numericHost := lastLabel != "" && strings.IndexFunc(lastLabel, func(r rune) bool { return r < '0' || r > '9' }) < 0
	if strings.HasPrefix(lastLabel, "0x") {
		numericHost = strings.IndexFunc(lastLabel[2:], func(r rune) bool { return !(r >= '0' && r <= '9' || r >= 'a' && r <= 'f') }) < 0
	}
	if host == "" || numericHost || net.ParseIP(host) != nil {
		return false
	}
	return parsed.Path == "" || strings.HasPrefix(parsed.Path, "/")
}

func localAppAgentAccessDenied() error {
	return grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_LOCAL_APP_ACCESS_DENIED)
}

func localPartnerImage(value string) bool {
	for _, prefix := range []string{"data:image/webp;base64,", "data:image/png;base64,", "data:image/jpeg;base64,"} {
		if strings.HasPrefix(value, prefix) {
			raw, err := base64.StdEncoding.DecodeString(value[len(prefix):])
			return err == nil && len(raw) > 0 && len(raw) <= 8<<20
		}
	}
	return false
}
