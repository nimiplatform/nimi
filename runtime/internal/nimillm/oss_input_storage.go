package nimillm

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/ossmedia"
	"google.golang.org/grpc/codes"
)

type OSSInputClient struct {
	client *oss.Client
	config ossmedia.Config
	close  func()
}

func (c *OSSInputClient) Cleanup(ctx context.Context, objects []OSSInputObject) InputCleanupResult {
	result := InputCleanupResult{ReasonCode: runtimev1.ReasonCode_ACTION_EXECUTED}
	var states []string
	for _, object := range objects {
		attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
		state, err := c.Delete(attempt, object)
		cancel()
		states = append(states, state)
		switch state {
		case "deleted":
			result.Deleted++
		case "absent":
			result.Absent++
		case "failed":
			result.Failed++
		default:
			result.Unconfirmed++
		}
		if err != nil {
			result.ReasonCode = runtimev1.ReasonCode_AI_PROVIDER_INTERNAL
			if reason, ok := grpcerr.ExtractReasonCode(err); ok {
				result.ReasonCode = reason
			}
		}
	}
	result.State = OSSInputCleanupSummary(states)
	return result
}

// OSSInputObject identifies only a captured Job's upload, never a user filename
// or an arbitrary caller-supplied bucket/key. It is safe to reconstruct before IO.
type OSSInputObject struct {
	Key    string
	JobID  string
	SHA256 string
}

var ossJobIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
var ossDigestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

func OSSObjectForInput(config ossmedia.Config, jobID string, index int, sha256 string) (OSSInputObject, error) {
	if !ossJobIDPattern.MatchString(jobID) || index < 0 || index > 50 || !ossDigestPattern.MatchString(sha256) {
		return OSSInputObject{}, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	return OSSInputObject{Key: config.KeyPrefix + "job-" + jobID + "/input-" + strconv.Itoa(index), JobID: jobID, SHA256: sha256}, nil
}

// @nimi-authority: rule.nimi.runtime.ai-provider.oss-input-storage
func NewOSSInputClient(ctx context.Context, captured *ossmedia.Credentials) (*OSSInputClient, error) {
	if captured == nil {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_NOT_CONFIGURED, grpcerr.ReasonOptions{Message: "This video input requires configured OSS media storage", ActionHint: "configure_oss_media_storage"})
	}
	origin := "https://" + captured.Config.Bucket + ".oss-" + captured.Config.Region + ".aliyuncs.com"
	httpClient, err := newSecuredHTTPClient(ctx, origin, false)
	if err != nil {
		return nil, mapOSSError(err)
	}
	httpClient.Timeout = 60 * time.Second
	httpClient.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return newOSSInputClient(captured, httpClient), nil
}

func newOSSInputClient(captured *ossmedia.Credentials, httpClient *http.Client) *OSSInputClient {
	// Do not inherit SDK logging, proxy or credentials from process environment.
	config := (&oss.Config{}).WithRegion(captured.Config.Region).WithEndpoint(captured.Config.Endpoint()).WithHttpClient(httpClient).WithRetryMaxAttempts(1).WithCredentialsProvider(credentials.NewStaticCredentialsProvider(captured.AccessKeyID, captured.AccessKeySecret, captured.SecurityToken))
	config.SignatureVersion = oss.Ptr(oss.SignatureVersionV4)
	config.LogLevel = oss.Ptr(oss.LogOff)
	return &OSSInputClient{client: oss.NewClient(config), config: captured.Config, close: httpClient.CloseIdleConnections}
}

// NewOSSInputClientWithHTTPClient builds an OSSInputClient backed by an explicit
// HTTP client (for deterministic TLS test harnesses without weakening production
// NewOSSInputClient SSRF checks).
func NewOSSInputClientWithHTTPClient(captured *ossmedia.Credentials, httpClient *http.Client) (*OSSInputClient, error) {
	if captured == nil {
		return nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_NOT_CONFIGURED, grpcerr.ReasonOptions{Message: "This video input requires configured OSS media storage", ActionHint: "configure_oss_media_storage"})
	}
	if httpClient == nil {
		return nil, grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, grpcerr.ReasonOptions{Message: "OSS media storage HTTP client is unavailable", ActionHint: "check_oss_media_storage"})
	}
	return newOSSInputClient(captured, httpClient), nil
}

func (c *OSSInputClient) Close() {
	if c != nil && c.close != nil {
		c.close()
	}
}

func (c *OSSInputClient) RequireUnversionedBucket(ctx context.Context) error {
	result, err := c.client.GetBucketVersioning(ctx, &oss.GetBucketVersioningRequest{Bucket: oss.Ptr(c.config.Bucket)})
	if err != nil {
		return mapOSSError(err)
	}
	if result == nil || oss.ToString(result.VersionStatus) != "" {
		return grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{Message: "OSS media input requires a bucket with versioning never enabled", ActionHint: "configure_unversioned_oss_bucket"})
	}
	return nil
}

func (c *OSSInputClient) Upload(ctx context.Context, object OSSInputObject, body []byte, mimeType string) (string, error) {
	result, err := c.client.PutObject(ctx, &oss.PutObjectRequest{
		Bucket: oss.Ptr(c.config.Bucket), Key: oss.Ptr(object.Key), Body: bytes.NewReader(body), ContentType: oss.Ptr(mimeType), ContentLength: oss.Ptr(int64(len(body))),
		ForbidOverwrite: oss.Ptr("true"), Acl: oss.ObjectACLPrivate,
		Metadata: map[string]string{"nimi-input-job": object.JobID, "nimi-input-sha256": object.SHA256},
	})
	if err != nil {
		return "", mapOSSError(err)
	}
	if result == nil || oss.ToString(result.VersionId) != "" {
		return "", grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_OPTION_UNSUPPORTED, grpcerr.ReasonOptions{Message: "OSS bucket versioning changed during upload", ActionHint: "configure_unversioned_oss_bucket"})
	}
	url, err := c.client.Presign(ctx, &oss.GetObjectRequest{Bucket: oss.Ptr(c.config.Bucket), Key: oss.Ptr(object.Key)}, func(options *oss.PresignOptions) { options.Expires = 48 * time.Hour })
	if err != nil {
		return "", mapOSSError(err)
	}
	if url == nil || url.Method != http.MethodGet {
		return "", grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_AI_OUTPUT_INVALID)
	}
	return url.URL, nil
}

// Delete first checks exact ownership on the storage boundary, including when
// the upload response was interrupted. A collision is never an authorization to
// delete the already existing object. No list or prefix-delete API is used.
func (c *OSSInputClient) Delete(ctx context.Context, object OSSInputObject) (string, error) {
	head, err := c.client.HeadObject(ctx, &oss.HeadObjectRequest{Bucket: oss.Ptr(c.config.Bucket), Key: oss.Ptr(object.Key)})
	if err != nil {
		var serviceError *oss.ServiceError
		if errors.As(err, &serviceError) && serviceError.StatusCode == http.StatusNotFound {
			return "absent", nil
		}
		return "failed", mapOSSError(err)
	}
	if head == nil || head.Metadata["nimi-input-job"] != object.JobID || head.Metadata["nimi-input-sha256"] != object.SHA256 {
		return "unconfirmed", grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED, grpcerr.ReasonOptions{Message: "OSS object ownership does not match this task", ActionHint: "inspect_oss_media_cleanup"})
	}
	result, err := c.client.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: oss.Ptr(c.config.Bucket), Key: oss.Ptr(object.Key), VersionId: head.VersionId})
	if err != nil {
		return "failed", mapOSSError(err)
	}
	if result == nil || result.DeleteMarker {
		return "unconfirmed", grpcerr.WithReasonCode(codes.Unavailable, runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED)
	}
	return "deleted", nil
}

func mapOSSError(err error) error {
	var serviceError *oss.ServiceError
	if errors.As(err, &serviceError) {
		if serviceError.StatusCode == 401 || serviceError.StatusCode == 403 {
			return grpcerr.WithReasonCodeOptions(codes.Unauthenticated, runtimev1.ReasonCode_AI_MEDIA_STORAGE_AUTH_FAILED, grpcerr.ReasonOptions{Message: "OSS media storage authorization failed", ActionHint: "update_oss_media_storage_credentials"})
		}
		if serviceError.StatusCode == 409 {
			return grpcerr.WithReasonCodeOptions(codes.AlreadyExists, runtimev1.ReasonCode_AI_MEDIA_STORAGE_CLEANUP_UNCONFIRMED, grpcerr.ReasonOptions{Message: "OSS input object already exists; upload was not repeated", ActionHint: "inspect_oss_media_cleanup"})
		}
	}
	// SDK error strings can contain signed URLs and native request details.
	// Preserve no such strings in the caller-facing error or Job audit.
	return grpcerr.WithReasonCodeOptions(codes.Unavailable, runtimev1.ReasonCode_AI_MEDIA_STORAGE_UNAVAILABLE, grpcerr.ReasonOptions{Message: "OSS media storage request failed", ActionHint: "check_oss_media_storage"})
}

func OSSInputCleanupSummary(states []string) string {
	for _, state := range states {
		if state == "failed" {
			return "failed"
		}
	}
	for _, state := range states {
		if state != "deleted" && state != "absent" {
			return "unconfirmed"
		}
	}
	if len(states) == 0 {
		return "not_required"
	}
	return "deleted"
}

// Avoid storing or logging presigned URLs: they are transient provider inputs.
func (o OSSInputObject) String() string {
	return fmt.Sprintf("OSS input for task %s", strings.TrimSpace(o.JobID))
}

// CapturedMediaReference records immutable owned media artifact metadata for OSS cleanup.
type CapturedMediaReference struct {
	ArtifactID string `json:"artifact_id"`
	MIMEType   string `json:"mime_type"`
	SHA256     string `json:"sha256"`
	Bytes      []byte `json:"bytes"`
}

// CloudVideoMediaReference binds one video content index to a captured media reference.
type CloudVideoMediaReference struct {
	ContentIndex int                    `json:"content_index"`
	Reference    CapturedMediaReference `json:"reference"`
}

// OSSObjectsForMedia derives the private OSS cleanup object descriptors for owned audio/video refs.
func OSSObjectsForMedia(config ossmedia.Config, jobID string, references []CloudVideoMediaReference) ([]OSSInputObject, error) {
	var objects []OSSInputObject
	for _, reference := range references {
		if !strings.HasPrefix(reference.Reference.MIMEType, "audio/") && !strings.HasPrefix(reference.Reference.MIMEType, "video/") {
			continue
		}
		object, err := OSSObjectForInput(config, jobID, reference.ContentIndex, reference.Reference.SHA256)
		if err != nil {
			return nil, err
		}
		objects = append(objects, object)
	}
	return objects, nil
}

// AlibabaVideoRequiresOSS reports whether a DashScope video spec carries audio/video artifact refs needing OSS storage.
func AlibabaVideoRequiresOSS(spec *runtimev1.VideoGenerateScenarioSpec) bool {
	for _, item := range spec.GetInputs() {
		if item == nil || item.GetRef() == nil || strings.TrimSpace(item.GetRef().GetArtifactId()) == "" {
			continue
		}
		if item.GetRole() == runtimev1.MediaInputRole_MEDIA_INPUT_ROLE_REFERENCE &&
			(item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_AUDIO ||
				item.GetMediaKind() == runtimev1.MediaKind_MEDIA_KIND_VIDEO) {
			return true
		}
	}
	return false
}

func isOSSMediaItem(item mediacustody.CapturedInput) bool {
	if item.MediaKind == mediacustody.MediaKindAudio || item.MediaKind == mediacustody.MediaKindVideo {
		return true
	}
	mime := strings.ToLower(strings.TrimSpace(item.MIMEType))
	return strings.HasPrefix(mime, "audio/") || strings.HasPrefix(mime, "video/")
}

func videoInputContentIndex(item mediacustody.CapturedInput) int {
	if item.Attributes != nil {
		if rawIdx, ok := item.Attributes["content_index"]; ok {
			if parsed, err := strconv.Atoi(strings.TrimSpace(rawIdx)); err == nil && parsed >= 0 {
				return parsed
			}
		}
	}
	return item.Ordinal
}

func dashScopeOSSOwnedItems(media mediacustody.ResolvedMedia) []mediacustody.CapturedInput {
	if media == nil {
		return nil
	}
	var owned []mediacustody.CapturedInput
	for _, role := range []mediacustody.Role{
		mediacustody.RoleFirstFrame,
		mediacustody.RoleLastFrame,
		mediacustody.RoleReference,
		mediacustody.RoleSource,
	} {
		for _, item := range orderedMediaByRole(media, role) {
			if item.SourceKind == mediacustody.SourceKindHTTPSURL || !isOSSMediaItem(item) {
				continue
			}
			owned = append(owned, item)
		}
	}
	sort.SliceStable(owned, func(i, j int) bool {
		return videoInputContentIndex(owned[i]) < videoInputContentIndex(owned[j])
	})
	return owned
}

// DashScopeVideoMediaRequiresOSS reports whether resolved media carries any
// owned (non-HTTPS) audio or video input that must be uploaded to OSS.
func DashScopeVideoMediaRequiresOSS(media mediacustody.ResolvedMedia) bool {
	return len(dashScopeOSSOwnedItems(media)) > 0
}

// PrepareDashScopeOSSInputs verifies the OSS bucket is unversioned, uploads each
// owned audio/video item under its deterministic job-scoped key, and returns
// presigned GET URLs keyed by content index alongside the attempted OSS objects
// for cleanup (even on partial/interrupted upload failure).
//
// @nimi-authority: rule.nimi.runtime.ai-provider.oss-input-storage
func PrepareDashScopeOSSInputs(
	ctx context.Context,
	client *OSSInputClient,
	jobID string,
	media mediacustody.ResolvedMedia,
) (map[int]string, []OSSInputObject, error) {
	owned := dashScopeOSSOwnedItems(media)
	if len(owned) == 0 {
		return nil, nil, nil
	}
	if client == nil {
		return nil, nil, grpcerr.WithReasonCodeOptions(codes.FailedPrecondition, runtimev1.ReasonCode_AI_MEDIA_STORAGE_NOT_CONFIGURED, grpcerr.ReasonOptions{
			Message:    "This video input requires configured OSS media storage",
			ActionHint: "configure_oss_media_storage",
		})
	}
	if err := client.RequireUnversionedBucket(ctx); err != nil {
		return nil, nil, err
	}
	const maxOSSMediaBytes = 64 << 20
	urls := map[int]string{}
	var attempted []OSSInputObject
	for _, item := range owned {
		rc, err := media.Open(ctx, item)
		if err != nil {
			return nil, attempted, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		body, readErr := io.ReadAll(io.LimitReader(rc, maxOSSMediaBytes+1))
		_ = rc.Close()
		if readErr != nil || len(body) == 0 {
			return nil, attempted, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		if len(body) > maxOSSMediaBytes {
			return nil, attempted, grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
		}
		digest := sha256.Sum256(body)
		computedSHA := hex.EncodeToString(digest[:])
		shaHex := strings.ToLower(strings.TrimSpace(item.SHA256))
		if shaHex == "" {
			shaHex = computedSHA
		} else if shaHex != computedSHA {
			return nil, attempted, grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
		}
		contentIndex := videoInputContentIndex(item)
		object, err := OSSObjectForInput(client.config, jobID, contentIndex, shaHex)
		if err != nil {
			return nil, attempted, err
		}
		attempted = append(attempted, object)
		mimeType := strings.TrimSpace(item.MIMEType)
		if mimeType == "" {
			if item.MediaKind == mediacustody.MediaKindVideo {
				mimeType = "video/mp4"
			} else {
				mimeType = "audio/wav"
			}
		}
		location, err := client.Upload(ctx, object, body, mimeType)
		if err != nil {
			return nil, attempted, err
		}
		urls[contentIndex] = location
	}
	return urls, attempted, nil
}

// ValidateImageReference checks captured artifact identity, SHA-256 digest, size, and decoded raster MIME.
func ValidateImageReference(reference *CapturedMediaReference, artifactID string) error {
	if reference == nil || artifactID == "" || reference.ArtifactID != artifactID || len(reference.Bytes) == 0 {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	if len(reference.Bytes) > 32<<20 {
		return grpcerr.WithReasonCode(codes.ResourceExhausted, runtimev1.ReasonCode_ARTIFACT_TOO_LARGE)
	}
	digest := sha256.Sum256(reference.Bytes)
	if reference.SHA256 != hex.EncodeToString(digest[:]) {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_AI_MEDIA_SPEC_INVALID)
	}
	_, format, valid := decodedMediaImageConfig(reference.Bytes)
	if !valid || reference.MIMEType != "image/"+format {
		return grpcerr.WithReasonCode(codes.InvalidArgument, runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH)
	}
	return nil
}
