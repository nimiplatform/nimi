package connector

import (
	"encoding/json"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	"google.golang.org/grpc/codes"
)

type ResolvedCredential struct {
	MediaStorage *ossmedia.Credentials
	APIKey       string
}

func storedConnectorAuthAdmitted(record ConnectorRecord) bool {
	switch normalizeAuthKind(record.AuthKind) {
	case runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_API_KEY:
		return record.ProviderAuthProfile == "" && !IsChatGPTPlanRecord(record)
	case runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED:
		return admitsOAuthProfile(record.ProviderAuthProfile, record.Provider)
	default:
		return false
	}
}

func ResolveCredential(record ConnectorRecord, payload string) (ResolvedCredential, error) {
	if !storedConnectorAuthAdmitted(record) {
		return ResolvedCredential{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_INVALID)
	}
	if IsChatGPTPlanRecord(record) {
		token, err := ChatGPTPlanRequestAccessToken(payload, time.Now().UTC())
		return ResolvedCredential{APIKey: token}, err
	}
	if record.AuthKind == runtimev1.ConnectorAuthKind_CONNECTOR_AUTH_KIND_OAUTH_MANAGED {
		return resolveManagedOAuthCredential(payload)
	}
	stored, err := decodeMediaCredential(record, payload)
	if err != nil {
		return ResolvedCredential{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
	}
	return ResolvedCredential{APIKey: stored.APIKey, MediaStorage: stored.MediaStorage}, nil
}

// Managed-token connectors accept a pasted token or a credential document.
// The registered auth profile has already selected the protocol.
func resolveManagedOAuthCredential(payload string) (ResolvedCredential, error) {
	token := strings.TrimSpace(payload)
	if !strings.HasPrefix(token, "{") {
		return ResolvedCredential{APIKey: token}, nil
	}
	var fields map[string]any
	if err := json.Unmarshal([]byte(token), &fields); err == nil {
		for _, name := range []string{"api_key", "access_token", "token"} {
			if value, ok := fields[name].(string); ok && strings.TrimSpace(value) != "" {
				return ResolvedCredential{APIKey: strings.TrimSpace(value)}, nil
			}
		}
	}
	return ResolvedCredential{}, grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_AI_CONNECTOR_CREDENTIAL_MISSING)
}
