package runtimeartifact

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	_ "golang.org/x/image/webp"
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
	return CommitUploadedStream(ctx, store, ArtifactRecord{MimeType: mimeType, SizeBytes: int64(len(payload)), Owner: owner}, bytes.NewReader(payload))
}

// CommitUploadedStream publishes a checked, rewound source; the caller owns its handle.
func CommitUploadedStream(ctx context.Context, store Store, metadata ArtifactRecord, source io.Reader) (*runtimev1.ScenarioArtifact, error) {
	id := "artifact_" + ulid.Make().String()
	if err := store.PutStream(ctx, id, metadata, io.NopCloser(source)); err != nil {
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
	mimeType := mediacustody.NormalizeMIME(declaredMime)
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

// SupportsMediaUploadMIME lists the containers validated by ValidateUploadedStream.
func SupportsMediaUploadMIME(mime string) bool {
	switch mime {
	case "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp",
		"audio/wav", "audio/mpeg", "audio/flac", "audio/ogg", "audio/webm", "audio/mp4", "audio/aac", "audio/midi",
		"video/mp4", "video/webm", "video/quicktime":
		return true
	}
	return false
}

// UploadContentMatches verifies the declared MIME type and its container
// signature fail-closed.
func UploadContentMatches(declaredMime string, data []byte) bool {
	normalized := mediacustody.NormalizeMIME(declaredMime)
	switch normalized {
	case "image/png":
		return bytes.HasPrefix(data, []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}) && decodesImageHeaderAs(data, "png")
	case "image/jpeg":
		return bytes.HasPrefix(data, []byte{0xFF, 0xD8, 0xFF}) && decodesImageHeaderAs(data, "jpeg")
	case "image/gif":
		return (bytes.HasPrefix(data, []byte("GIF87a")) || bytes.HasPrefix(data, []byte("GIF89a"))) && decodesImageHeaderAs(data, "gif")
	case "image/webp":
		return decodesImageHeaderAs(data, "webp")
	case "application/pdf":
		return bytes.HasPrefix(data, []byte("%PDF-")) && bytes.HasSuffix(bytes.TrimSpace(data), []byte("%%EOF"))
	case "video/mp4", "video/quicktime":
		return validUploadedBMFF(bytes.NewReader(data), int64(len(data)), normalized)
	case "video/webm":
		return mediacustody.IsWebMVideo(data)
	case "audio/wav", "audio/mpeg", "audio/flac", "audio/ogg", "audio/webm", "audio/mp4", "audio/midi", "audio/aac":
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
func validUploadedBMFF(source io.ReadSeeker, size int64, mime string) bool {
	var head [8]byte
	var ftyp, moov, mdat bool
	for offset := int64(0); offset < size; {
		if size-offset < 8 {
			return false
		}
		if _, err := source.Seek(offset, io.SeekStart); err != nil {
			return false
		}
		if _, err := io.ReadFull(source, head[:]); err != nil {
			return false
		}
		boxSize, header := uint64(binary.BigEndian.Uint32(head[:4])), uint64(8)
		kind := string(head[4:])
		switch boxSize {
		case 0:
			boxSize = uint64(size - offset)
		case 1:
			if _, err := io.ReadFull(source, head[:]); err != nil {
				return false
			}
			boxSize, header = binary.BigEndian.Uint64(head[:]), 16
		}
		if boxSize < header || boxSize > uint64(size-offset) {
			return false
		}
		switch kind {
		case "ftyp":
			if boxSize < header+8 {
				return false
			}
			brands := bufio.NewReader(io.LimitReader(source, int64(boxSize-header)))
			for !ftyp {
				if _, err := io.ReadFull(brands, head[:4]); err != nil {
					break
				}
				switch string(head[:4]) {
				case "qt  ":
					ftyp = mime == "video/quicktime"
				case "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ":
					ftyp = mime == "video/mp4"
				}
			}
		case "moov":
			moov = boxSize > header
		case "mdat":
			mdat = boxSize > header
		}
		offset += int64(boxSize)
	}
	return ftyp && moov && mdat
}

func MediaUploadLimit(mime string) int64 {
	switch {
	case strings.HasPrefix(mime, "video/"):
		return 256 << 20
	case strings.HasPrefix(mime, "audio/"):
		return 64 << 20
	default:
		return 32 << 20
	}
}

// ValidateUploadedStream checks the media container and rewinds the same immutable source.
func ValidateUploadedStream(mime string, source io.ReadSeeker, size int64) bool {
	mime = mediacustody.NormalizeMIME(mime)
	if size <= 0 || size > MediaUploadLimit(mime) {
		return false
	}
	actual, err := source.Seek(0, io.SeekEnd)
	if err != nil || actual != size {
		return false
	}
	if _, err := source.Seek(0, io.SeekStart); err != nil {
		return false
	}
	var valid bool
	switch mime {
	case "video/mp4", "video/quicktime":
		valid = validUploadedBMFF(source, size, mime)
	case "application/pdf":
		var head [5]byte
		if _, err := io.ReadFull(source, head[:]); err == nil && string(head[:]) == "%PDF-" {
			var trailer [1024]byte
			tail := trailer[:min(size, int64(len(trailer)))]
			if _, err := source.Seek(-int64(len(tail)), io.SeekEnd); err == nil {
				_, err := io.ReadFull(source, tail)
				valid = err == nil && bytes.HasSuffix(bytes.TrimSpace(tail), []byte("%%EOF"))
			}
		}
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		_, format, err := image.DecodeConfig(source)
		valid = err == nil && "image/"+format == mime
	default:
		var head [512]byte
		n, err := io.ReadFull(source, head[:min(size, int64(len(head)))])
		valid = err == nil && UploadContentMatches(mime, head[:n])
	}
	_, err = source.Seek(0, io.SeekStart)
	return valid && err == nil
}
