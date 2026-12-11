package account

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	realmv1 "github.com/nimiplatform/nimi/runtime/gen/realm/v1"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
)

func relayContractError() error {
	return grpcerr.WithReasonCode(codes.FailedPrecondition, runtimev1.ReasonCode_REALM_CONTRACT_INVALID)
}
func relayAuthError() error {
	return aidiagnostic.New(codes.PermissionDenied, runtimev1.ReasonCode_AI_MEDIA_STORAGE_AUTH_FAILED, aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.ConfigOrRouting, Field: "account"}, "Sign in to Nimi to stage cloud reference media")
}
func (s *Service) relayCall(ctx context.Context, accountID string, operation realmv1.OperationDescriptor, input, output any) error {
	principal, generation, current := s.AuthenticatedRuntimeSecurityContext(ctx)
	if !current || principal.GetAccountId() != accountID {
		return relayAuthError()
	}
	data, err := json.Marshal(input)
	if err != nil {
		return relayContractError()
	}
	client := *s.realmHTTP
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	for attempt := 0; attempt < 2; attempt++ {
		token, gen, _, ok, err := s.realmUnaryCredential(ctx)
		if err != nil || !ok || generation != gen {
			return relayAuthError()
		}
		request, err := http.NewRequestWithContext(ctx, operation.Method(), operation.ResolveBaseURL(s.realmBaseURL), bytes.NewReader(data))
		if err != nil {
			return relayContractError()
		}
		request.Header.Set("Content-Type", operation.RequestContentType())
		request.Header.Set("Authorization", "Bearer "+token)
		response, err := client.Do(request)
		if err != nil {
			return aidiagnostic.New(codes.Unavailable, runtimev1.ReasonCode_REALM_UNAVAILABLE, aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.ConfigOrRouting, Field: "account", Retryable: true}, "Realm is unavailable")
		}
		body, err := io.ReadAll(io.LimitReader(response.Body, 65537))
		_ = response.Body.Close()
		if err != nil || len(body) > 65536 {
			return relayContractError()
		}
		switch response.StatusCode {
		case operation.SuccessStatus():
			decoder := json.NewDecoder(bytes.NewReader(body))
			decoder.DisallowUnknownFields()
			if decoder.Decode(output) != nil || decoder.Decode(new(any)) != io.EOF {
				return relayContractError()
			}
			p, g, ok := s.AuthenticatedRuntimeSecurityContext(ctx)
			if !ok || g != generation || p.GetAccountId() != accountID {
				return relayAuthError()
			}
			return nil
		case http.StatusUnauthorized:
			if attempt == 0 {
				refreshed, err := s.refreshAccountSessionAfterUnauthorized(ctx, token, generation)
				if err == nil && refreshed != nil && refreshed.accepted {
					continue
				}
			}
			return relayAuthError()
		case http.StatusForbidden:
			return relayAuthError()
		case http.StatusTooManyRequests:
			return aidiagnostic.New(codes.ResourceExhausted, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.Transport, Field: "inputs", Retryable: true}, "Reference media quota exhausted")
		case http.StatusUnprocessableEntity, http.StatusBadRequest:
			return aidiagnostic.New(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_STORAGE_OPTION_UNSUPPORTED, aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.CustodyOrInput, Field: "inputs"}, "Reference media does not match the admitted size or format")
		default:
			return aidiagnostic.New(codes.Unavailable, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, aidiagnostic.ExecutionDiagnostic{Layer: aidiagnostic.Transport, Field: "inputs", Retryable: true}, "Reference media storage is unavailable")
		}
	}
	return relayAuthError()
}

func relayEnvironment() string {
	if env := os.Getenv("NIMI_AI_RELAY_ENVIRONMENT"); env != "" {
		return env
	}
	if os.Getenv("NIMI_DEV_REALM") == "local" {
		return "preview"
	}
	return "production"
}

func validateRelayPUT(item realmv1.AiInputItemDto, prepared realmv1.PreparedAiInputDto) bool {
	env := relayEnvironment()
	if env != "preview" && env != "production" {
		return false
	}
	id, err := uuid.Parse(prepared.LeaseId)
	if err != nil || id.Version() != 4 || id.String() != prepared.LeaseId {
		return false
	}
	u, err := url.Parse(prepared.UploadUrl)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Host != u.Hostname() || u.RawPath != "" {
		return false
	}
	host, ok := strings.CutSuffix(u.Hostname(), ".r2.cloudflarestorage.com")
	if !ok || !mediaHex32.MatchString(host) || u.Path != "/nimi-ai-input-relay-"+env+"/staging/"+env+"/"+prepared.LeaseId {
		return false
	}
	q := u.Query()
	issued, err := time.Parse("20060102T150405Z", q.Get("X-Amz-Date"))
	ttl, e := strconv.Atoi(q.Get("X-Amz-Expires"))
	exp, expErr := time.Parse(time.RFC3339Nano, prepared.PutExpiresAt)
	deadline := issued.Add(time.Duration(ttl) * time.Second)
	if err != nil || e != nil || expErr != nil || ttl < 1 || ttl > 600 || time.Now().Before(issued.Add(-30*time.Second)) || !time.Now().Before(deadline) || deadline.After(exp) || exp.Sub(deadline) > 2*time.Second {
		return false
	}
	digest, err := hex.DecodeString(item.Sha256)
	return err == nil && q.Get("X-Amz-Algorithm") == "AWS4-HMAC-SHA256" && q.Get("X-Amz-Credential") != "" && mediaHex64.MatchString(q.Get("X-Amz-Signature")) &&
		q.Get("X-Amz-SignedHeaders") == "content-length;content-type;host;x-amz-checksum-sha256" && len(prepared.RequiredHeaders) == 3 &&
		prepared.RequiredHeaders["content-type"] == item.MimeType && prepared.RequiredHeaders["content-length"] == strconv.FormatInt(item.SizeBytes, 10) &&
		prepared.RequiredHeaders["x-amz-checksum-sha256"] == base64.StdEncoding.EncodeToString(digest)
}
func (s *Service) PrepareAIInputStaging(ctx context.Context, accountID string, in realmv1.PrepareAiInputStagingDto) (realmv1.PreparedAiInputsDto, error) {
	var out realmv1.PreparedAiInputsDto
	if err := s.relayCall(ctx, accountID, realmv1.PrepareAiInputStagingOperation, in, &out); err != nil {
		return out, err
	}
	if len(out.Items) != len(in.Items) {
		return out, relayContractError()
	}
	seen := map[string]bool{}
	for i, item := range out.Items {
		if item.ContentIndex != in.Items[i].ContentIndex || seen[item.LeaseId] || !validateRelayPUT(in.Items[i], item) {
			return realmv1.PreparedAiInputsDto{}, relayContractError()
		}
		seen[item.LeaseId] = true
	}
	return out, nil
}

func (s *Service) FinalizeAIInputStaging(ctx context.Context, accountID string, in realmv1.AiInputLeaseSetDto) (realmv1.ReadyAiInputsDto, error) {
	var out realmv1.ReadyAiInputsDto
	if err := s.relayCall(ctx, accountID, realmv1.FinalizeAiInputStagingOperation, in, &out); err != nil {
		return out, err
	}
	origin := os.Getenv("NIMI_AI_RELAY_DOWNLOAD_ORIGIN")
	if origin == "" {
		origin = "https://relay-in.nimi.ai"
		if relayEnvironment() == "preview" {
			origin = "https://relay-in-preview.nimi.ai"
		}
	}
	if len(out.Items) != len(in.LeaseIds) {
		return out, relayContractError()
	}
	for i, item := range out.Items {
		u, err := url.Parse(item.DownloadUrl)
		expires, e := time.Parse(time.RFC3339Nano, item.DownloadExpiresAt)
		if err != nil || e != nil || !time.Now().Before(expires) || len(item.DownloadUrl) > 2048 || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Host != u.Hostname() || u.RawPath != "" || "https://"+u.Host != origin || item.LeaseId != in.LeaseIds[i] || !strings.HasPrefix(u.Path, "/v1/"+item.LeaseId+".") {
			return realmv1.ReadyAiInputsDto{}, relayContractError()
		}
		switch strings.TrimPrefix(u.Path, "/v1/"+item.LeaseId+".") {
		case "png", "jpg", "webp", "wav", "mp3", "flac", "ogg", "m4a", "aac", "mp4", "webm", "mov":
		default:
			return realmv1.ReadyAiInputsDto{}, relayContractError()
		}
		q := u.Query()
		if q.Get("exp") != strconv.FormatInt(expires.Unix(), 10) || q.Get("kid") == "" || q.Get("sig") == "" || q.Get("e") == "" {
			return realmv1.ReadyAiInputsDto{}, relayContractError()
		}
	}
	return out, nil
}
func (s *Service) ReleaseAIInputStaging(ctx context.Context, accountID string, in realmv1.AiInputLeaseSetDto) (realmv1.ReleasedAiInputsDto, error) {
	var out realmv1.ReleasedAiInputsDto
	if err := s.relayCall(ctx, accountID, realmv1.ReleaseAiInputStagingOperation, in, &out); err != nil {
		return out, err
	}
	if len(out.Items) != len(in.LeaseIds) {
		return out, relayContractError()
	}
	for i, item := range out.Items {
		if item.LeaseId != in.LeaseIds[i] || (item.State != "deleted" && item.State != "absent" && item.State != "failed") {
			return realmv1.ReleasedAiInputsDto{}, relayContractError()
		}
	}
	return out, nil
}
