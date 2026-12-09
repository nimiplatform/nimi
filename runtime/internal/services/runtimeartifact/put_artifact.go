package runtimeartifact

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"strings"

	"github.com/oklog/ulid/v2"
	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"github.com/nimiplatform/nimi/runtime/internal/protectedprincipal"
)

// MaxPutArtifactBytes is the admitted per-file bound for user attachment
// uploads (4 MiB raw bytes; rule.nimi.runtime.agent-participation.r170).
const MaxPutArtifactBytes = 4 * 1024 * 1024

// PutArtifact uploads bounded user attachment material into the runtime
// artifact store so that a conversation turn can later reference it by
// artifact_id. Admission order is fail closed:
//  1. caller identity (protected principal or authorized local app)
//  2. raw byte length bound (before any derived allocation)
//  3. declared image mime whitelist
//  4. payload signature vs declared mime (corrupt payloads count as mismatch)
//
// The stored record carries Runtime-owned owner metadata (subject_user_id +
// calling app identity); the artifact_id is never an authorization credential.
func (s *Service) PutArtifact(
	ctx context.Context,
	req *runtimev1.PutArtifactRequest,
) (*runtimev1.PutArtifactResponse, error) {
	if s == nil || s.store == nil {
		return nil, grpcerr.WithReasonCode(codes.Internal, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED)
	}
	owner, err := s.putArtifactCallerOwner(ctx)
	if err != nil {
		return nil, err
	}
	data := req.GetData()
	mimeType, reason := ValidateImageUpload(req.GetMimeType(), data)
	if reason != runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED {
		code := codes.InvalidArgument
		if reason == runtimev1.ReasonCode_ARTIFACT_UPLOAD_TOO_LARGE {
			code = codes.ResourceExhausted
		}
		return nil, grpcerr.WithReasonCode(code, reason)
	}
	artifact, err := CommitUpload(ctx, s.store, owner, mimeType, data)
	if err != nil {
		return nil, grpcerr.WrapWithReasonCode(codes.Internal, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED, err, grpcerr.ReasonOptions{Message: "uploaded attachment artifact could not be stored"})
	}
	return &runtimev1.PutArtifactResponse{ArtifactId: artifact.ArtifactId}, nil
}

// CommitUpload publishes accepted bytes once under their authorized owner. The
// public projection is built from the owner's committed integrity metadata.
func CommitUpload(ctx context.Context, store Store, owner *ArtifactOwner, mimeType string, payload []byte) (*runtimev1.ScenarioArtifact, error) {
	id := "artifact_" + ulid.Make().String()
	if err := store.PutStream(ctx, id, ArtifactRecord{MimeType: mimeType, SizeBytes: int64(len(payload)), Owner: owner}, io.NopCloser(bytes.NewReader(payload))); err != nil {
		return nil, err
	}
	record, ok := store.Stat(id)
	if !ok {
		return nil, errors.Join(ErrInvalidArtifactRecord, store.Delete(id))
	}
	return &runtimev1.ScenarioArtifact{ArtifactId: id, MimeType: record.MimeType, SizeBytes: record.SizeBytes, Sha256: strings.TrimPrefix(record.ContentSHA256, "sha256:")}, nil
}

// ValidateImageUpload applies the single Runtime image-upload byte, MIME, and
// signature contract and returns the normalized MIME on success.
func ValidateImageUpload(declaredMime string, data []byte) (string, runtimev1.ReasonCode) {
	if len(data) > MaxPutArtifactBytes {
		return "", runtimev1.ReasonCode_ARTIFACT_UPLOAD_TOO_LARGE
	}
	mimeType := strings.ToLower(strings.TrimSpace(declaredMime))
	switch mimeType {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		return "", runtimev1.ReasonCode_ARTIFACT_UPLOAD_MIME_UNSUPPORTED
	}
	if !UploadContentMatches(mimeType, data) {
		return "", runtimev1.ReasonCode_ARTIFACT_UPLOAD_CONTENT_MISMATCH
	}
	return mimeType, runtimev1.ReasonCode_REASON_CODE_UNSPECIFIED
}

// putArtifactCallerOwner resolves the protected Runtime principal that becomes
// the artifact owner. Third-party Local App attachment upload is not exposed.
func (s *Service) putArtifactCallerOwner(ctx context.Context) (*ArtifactOwner, error) {
	principal, protectedCaller := protectedprincipal.AttachedToContext(ctx)
	if !protectedCaller || !principal.Valid() {
		return nil, grpcerr.WithReasonCode(codes.PermissionDenied, runtimev1.ReasonCode_ARTIFACT_FORBIDDEN)
	}
	return &ArtifactOwner{
		SubjectUserID: strings.TrimSpace(principal.AccountID),
		AppID:         strings.TrimSpace(principal.AppID),
	}, nil
}

// UploadContentMatches verifies the declared MIME type and its container
// signature fail-closed.
func UploadContentMatches(declaredMime string, data []byte) bool {
	normalized := strings.ToLower(strings.TrimSpace(declaredMime))
	switch normalized {
	case "image/png":
		return bytes.HasPrefix(data, []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}) && decodesImageHeaderAs(data, "png")
	case "image/jpeg":
		return bytes.HasPrefix(data, []byte{0xFF, 0xD8, 0xFF}) && decodesImageHeaderAs(data, "jpeg")
	case "image/gif":
		return (bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a"))) && decodesImageHeaderAs(data, "gif")
	case "image/webp":
		return len(data) >= 12 && bytes.Equal(data[0:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP"))
	case "application/pdf":
		return bytes.HasPrefix(data, []byte("%PDF-")) && bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF"))
	case "video/mp4":
		return validUploadedMP4(data)
	case "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave",
		"audio/mpeg", "audio/mp3", "audio/x-mpeg",
		"audio/flac", "audio/x-flac",
		"audio/ogg", "audio/x-ogg",
		"audio/webm", "audio/mp4",
		"audio/midi", "audio/x-midi", "audio/mid":
		_, err := mediacustody.SniffAudioBytes(data, normalized)
		return err == nil
	default:
		return false
	}
}

func decodesImageHeaderAs(data []byte, expectedFormat string) bool {
	_, format, err := image.DecodeConfig(bytes.NewReader(data))
	return err == nil && format == expectedFormat
}

// Container admission is independent of a model configuration. The selected
// video Driver subsequently validates codecs and decodes the entire timeline.
func validUploadedMP4(data []byte) bool {
	ftyp, moov, mdat := false, false, false
	for offset := 0; offset < len(data); {
		if len(data)-offset < 8 {
			return false
		}
		size, header := uint64(binary.BigEndian.Uint32(data[offset:])), 8
		kind := string(data[offset+4 : offset+8])
		if size == 1 {
			if len(data)-offset < 16 {
				return false
			}
			size, header = binary.BigEndian.Uint64(data[offset+8:]), 16
		} else if size == 0 {
			size = uint64(len(data) - offset)
		}
		if size < uint64(header) || size > uint64(len(data)-offset) {
			return false
		}
		switch kind {
		case "ftyp":
			if size < uint64(header+8) {
				return false
			}
			for index := offset + header; index+4 <= offset+int(size); index += 4 {
				switch string(data[index : index+4]) {
				case "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ":
					ftyp = true
				}
			}
		case "moov":
			moov = size > uint64(header)
		case "mdat":
			mdat = size > uint64(header)
		}
		offset += int(size)
	}
	return ftyp && moov && mdat
}
