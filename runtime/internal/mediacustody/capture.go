package mediacustody

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"hash"
	"io"
	"maps"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"google.golang.org/grpc/codes"
)

var errBudgetExceeded = errors.New("mediacustody: byte budget exceeded")

type roleKindKey struct {
	role Role
	kind MediaKind
}

// Capture runs the unified L1 media custody pipeline for a request:
//   - Validates each input's role against CustodyBudget.MaxItemsPerRole
//     (0 or missing => DialectSurface; > 0 exceeded => CustodyOrInput).
//   - For artifact_id inputs: performs single-point AuthZ (=> ARTIFACT_FORBIDDEN),
//     streaming magic-byte container sniffing, declared/allowed MIME verification
//     (=> ARTIFACT_MIME_MISMATCH), byte budget enforcement (=> ARTIFACT_TOO_LARGE),
//     SHA-256 & image dimension extraction, canonical WAV verification when required,
//     deterministic (role, media_kind) ordinal assignment (0..N-1), and async staging
//     into BodyStager (or sync/stream retention in CapturedSet).
//   - For https_url inputs (D-05): requires AllowRemoteHTTPS[role] == true,
//     performs pure syntax validation ONLY (zero HTTP GET/HEAD or DNS lookup),
//     and records the frozen locator with deterministic ordinal assignment.
//
// On any failure, any already-staged async bodies and sync temp files are
// automatically rolled back before returning.
func Capture(ctx context.Context, deps CaptureDeps, req CaptureRequest) (*CapturedSet, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	dialect := strings.TrimSpace(req.Dialect)
	jobID := strings.TrimSpace(req.JobID)
	if deps.Stager != nil && jobID == "" {
		return nil, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   "job_id",
			},
			"async media custody staging requires non-empty job_id",
		)
	}

	authz := deps.Authz
	if authz == nil {
		authz = DefaultAuthzChecker{}
	}
	maxTotalBytes := req.Budget.MaxTotalBytes
	if maxTotalBytes <= 0 {
		maxTotalBytes = DefaultMaxTotalBytes
	}

	set := newCapturedSet(jobID, dialect, deps.JobBodyReader, deps.TempDir)
	stagedBodyIDs := make([]string, 0, len(req.Inputs))
	rollback := func() {
		_ = set.Close()
		if deps.Stager != nil && len(stagedBodyIDs) > 0 {
			cleanupCtx := context.WithoutCancel(ctx)
			for _, bodyID := range stagedBodyIDs {
				_ = deps.Stager.DeleteBody(cleanupCtx, jobID, bodyID)
			}
		}
	}

	roleCounts := make(map[Role]int, len(req.Inputs))
	roleBytes := make(map[Role]int64, len(req.Inputs))
	ordinals := make(map[roleKindKey]int, len(req.Inputs))
	var totalBytes int64

	for idx, item := range req.Inputs {
		if err := ctx.Err(); err != nil {
			rollback()
			return nil, err
		}
		field := fmt.Sprintf("inputs[%d]", idx)
		if !item.Role.IsValid() {
			rollback()
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: dialect,
					Field:   field,
				},
				fmt.Sprintf("unsupported media role %q", item.Role),
			)
		}

		// MaxItemsPerRole: 0 or missing => DialectSurface; > 0 exceeded => CustodyOrInput; < 0 => unlimited.
		maxItems, supported := req.Budget.MaxItemsPerRole[item.Role]
		if !supported || maxItems == 0 {
			rollback()
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.DialectSurface,
					Dialect: dialect,
					Field:   field,
				},
				fmt.Sprintf("dialect does not accept media role %q", item.Role),
			)
		}
		if maxItems > 0 && roleCounts[item.Role] >= maxItems {
			rollback()
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: dialect,
					Field:   field,
				},
				fmt.Sprintf("media role %q exceeds maximum item count %d", item.Role, maxItems),
			)
		}

		artifactID := strings.TrimSpace(item.ArtifactID)
		remoteURL := item.RemoteURL // Keep raw for control-character validation.
		hasArtifact := artifactID != ""
		hasRemote := remoteURL != ""
		if hasArtifact == hasRemote {
			rollback()
			return nil, aidiagnostic.New(
				codes.InvalidArgument,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: dialect,
					Field:   field,
				},
				"media input must specify exactly one of artifact_id or https_url",
			)
		}

		if hasRemote {
			captured, err := captureRemoteHTTPS(dialect, field, item, req.Budget, ordinals)
			if err != nil {
				rollback()
				return nil, err
			}
			roleCounts[item.Role]++
			set.add(&capturedEntry{input: captured})
			continue
		}

		itemLimit := maxTotalBytes - totalBytes
		if roleMax := req.Budget.MaxBytesPerRole[item.Role]; roleMax > 0 {
			roleRem := roleMax - roleBytes[item.Role]
			if roleRem < itemLimit {
				itemLimit = roleRem
			}
		}
		entry, stagedID, err := captureArtifact(
			ctx,
			deps,
			authz,
			req.Caller,
			dialect,
			jobID,
			field,
			item,
			artifactID,
			req.Budget,
			itemLimit,
			ordinals,
		)
		if err != nil {
			if stagedID != "" {
				stagedBodyIDs = append(stagedBodyIDs, stagedID)
			}
			rollback()
			return nil, err
		}
		if stagedID != "" {
			stagedBodyIDs = append(stagedBodyIDs, stagedID)
		}
		roleCounts[item.Role]++
		roleBytes[item.Role] += entry.input.SizeBytes
		totalBytes += entry.input.SizeBytes
		set.add(entry)
	}

	return set, nil
}

func captureRemoteHTTPS(
	dialect string,
	field string,
	item CaptureInput,
	budget CustodyBudget,
	ordinals map[roleKindKey]int,
) (CapturedInput, error) {
	if !budget.AllowRemoteHTTPS[item.Role] {
		return CapturedInput{}, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_MEDIA_OPTION_UNSUPPORTED,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			fmt.Sprintf("remote https_url input is not permitted for role %q", item.Role),
		)
	}
	if budget.RequireCanonicalWAV[item.Role] {
		return CapturedInput{}, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			"remote https_url cannot satisfy canonical WAV custody requirement",
		)
	}
	normalizedURL, derivedMIME, err := ValidateRemoteHTTPSURL(item.RemoteURL, item.MediaKind)
	if err != nil {
		return CapturedInput{}, aidiagnostic.Wrap(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			"invalid remote https_url media input",
			err,
		)
	}
	if !mimeAllowed(budget.AllowedMIMEsByRole[item.Role], derivedMIME, item.MediaKind) {
		return CapturedInput{}, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			fmt.Sprintf("remote media type %q is not allowed for role %q", derivedMIME, item.Role),
		)
	}
	key := roleKindKey{role: item.Role, kind: item.MediaKind}
	ord := ordinals[key]
	ordinals[key] = ord + 1
	return CapturedInput{
		Role:       item.Role,
		MediaKind:  item.MediaKind,
		Ordinal:    ord,
		SourceKind: SourceKindHTTPSURL,
		RemoteURL:  normalizedURL,
		MIMEType:   derivedMIME,
		Attributes: cloneAttributes(item.Attributes),
	}, nil
}

func captureArtifact(
	ctx context.Context,
	deps CaptureDeps,
	authz AuthzChecker,
	caller Caller,
	dialect string,
	jobID string,
	field string,
	item CaptureInput,
	artifactID string,
	budget CustodyBudget,
	itemLimit int64,
	ordinals map[roleKindKey]int,
) (*capturedEntry, string, error) {
	if deps.Opener == nil {
		return nil, "", forbiddenError(dialect, field, fmt.Errorf("artifact opener not configured"))
	}

	authzChecked := false
	var authzErr error
	opened, openErr := deps.Opener.OpenArtifact(ctx, artifactID, func(meta ArtifactMeta) error {
		authzChecked = true
		if err := authz.CheckArtifactAccess(ctx, caller, meta); err != nil {
			authzErr = err
			return err
		}
		return nil
	})
	if err := ctx.Err(); err != nil {
		if opened != nil && opened.Body != nil {
			_ = opened.Body.Close()
		}
		return nil, "", err
	}
	if openErr != nil || opened == nil || opened.Body == nil {
		if opened != nil && opened.Body != nil {
			_ = opened.Body.Close()
		}
		cause := authzErr
		if cause == nil {
			cause = openErr
		}
		return nil, "", forbiddenError(dialect, field, cause)
	}
	defer func() { _ = opened.Body.Close() }()

	if !authzChecked {
		if err := authz.CheckArtifactAccess(ctx, caller, opened.Meta); err != nil {
			return nil, "", forbiddenError(dialect, field, err)
		}
	}

	if itemLimit <= 0 || (opened.Meta.SizeBytes > 0 && opened.Meta.SizeBytes > itemLimit) {
		return nil, "", tooLargeError(dialect, field, item.Role)
	}

	headLimit := min(int64(sniffWindowBytes), itemLimit+1)
	head, headErr := readUpTo(ctx, opened.Body, int(headLimit))
	if headErr != nil {
		if errors.Is(headErr, context.Canceled) || errors.Is(headErr, context.DeadlineExceeded) {
			return nil, "", headErr
		}
		return nil, "", aidiagnostic.Wrap(
			codes.Internal,
			runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			"failed to read artifact header",
			headErr,
		)
	}
	if len(head) == 0 {
		return nil, "", mimeMismatchError(dialect, field, "artifact payload is empty")
	}
	if int64(len(head)) > itemLimit {
		return nil, "", tooLargeError(dialect, field, item.Role)
	}

	sniffedMIME, ok := sniffContainerMIME(head, opened.Meta.MIMEType, item.Role, item.MediaKind)
	if !ok {
		return nil, "", mimeMismatchError(dialect, field, "unrecognized media container signature")
	}
	if !mimeEquivalent(opened.Meta.MIMEType, sniffedMIME) {
		return nil, "", mimeMismatchError(dialect, field, fmt.Sprintf("declared MIME %q mismatches sniffed container %q", opened.Meta.MIMEType, sniffedMIME))
	}
	mediaKind := mediaKindFromMIME(sniffedMIME, item.Role)
	if kindLimit := budget.MaxBytesByRoleKind[item.Role][mediaKind]; kindLimit > 0 && kindLimit < itemLimit {
		itemLimit = kindLimit
		if opened.Meta.SizeBytes > itemLimit || int64(len(head)) > itemLimit {
			return nil, "", tooLargeError(dialect, field, item.Role)
		}
	}
	if !mediaKind.IsValid() {
		return nil, "", mimeMismatchError(dialect, field, fmt.Sprintf("unsupported media kind for %q", sniffedMIME))
	}
	if item.MediaKind != "" && item.MediaKind != mediaKind {
		return nil, "", mimeMismatchError(dialect, field, fmt.Sprintf("declared media_kind %q mismatches sniffed kind %q", item.MediaKind, mediaKind))
	}
	if !mimeAllowed(budget.AllowedMIMEsByRole[item.Role], sniffedMIME, mediaKind) {
		return nil, "", mimeMismatchError(dialect, field, fmt.Sprintf("MIME type %q is not allowed for role %q", sniffedMIME, item.Role))
	}
	requireCanonicalWAV := budget.RequireCanonicalWAV[item.Role]
	if requireCanonicalWAV && sniffedMIME != "audio/wav" {
		return nil, "", mimeMismatchError(dialect, field, "role requires canonical audio/wav input")
	}

	key := roleKindKey{role: item.Role, kind: mediaKind}
	ord := ordinals[key]
	fullStream := io.MultiReader(bytes.NewReader(head), opened.Body)

	// Path 1: Images require full container decode & dimension extraction.
	if mediaKind == MediaKindImage {
		payload, sumHex, readErr := readBoundedAndHash(ctx, fullStream, itemLimit)
		if readErr != nil {
			return nil, "", mapStreamCaptureError(dialect, field, item.Role, readErr)
		}
		if err := verifyMetaIntegrity(opened.Meta, int64(len(payload)), sumHex, dialect, field); err != nil {
			return nil, "", err
		}
		width, height, imgErr := inspectImageBytes(payload, sniffedMIME)
		if imgErr != nil {
			return nil, "", mimeMismatchError(dialect, field, "image container integrity verification failed")
		}
		captured := CapturedInput{
			Role:       item.Role,
			MediaKind:  mediaKind,
			Ordinal:    ord,
			SourceKind: SourceKindArtifact,
			ArtifactID: artifactID,
			MIMEType:   sniffedMIME,
			SHA256:     sumHex,
			SizeBytes:  int64(len(payload)),
			Width:      width,
			Height:     height,
			Attributes: cloneAttributes(item.Attributes),
		}
		if deps.Stager != nil {
			bodyID, stageErr := deps.Stager.StageBody(ctx, StageBodyRequest{
				JobID:            jobID,
				SourceArtifactID: artifactID,
				Role:             item.Role,
				MediaKind:        mediaKind,
				Ordinal:          ord,
				MIMEType:         sniffedMIME,
				SizeBytes:        captured.SizeBytes,
				SHA256:           sumHex,
				Body:             bytes.NewReader(payload),
			})
			if stageErr != nil {
				return nil, bodyID, mapStageError(dialect, field, item.Role, stageErr)
			}
			captured.CustodyBodyID = bodyID
			ordinals[key] = ord + 1
			return &capturedEntry{input: captured}, bodyID, nil
		}
		ordinals[key] = ord + 1
		return &capturedEntry{input: captured, data: payload}, "", nil
	}

	// Path 2: Canonical WAV verification when required and not already pre-verified,
	// or async/sync streaming for non-image containers.
	if requireCanonicalWAV {
		return captureCanonicalWAVArtifact(
			ctx, deps, dialect, jobID, field, item, artifactID, opened.Meta,
			sniffedMIME, mediaKind, ord, key, fullStream, itemLimit, ordinals,
		)
	}

	var canonicalAudio *CanonicalAudio
	if opened.Meta.CanonicalAudio != nil && sniffedMIME == "audio/wav" {
		copied := *opened.Meta.CanonicalAudio
		canonicalAudio = &copied
	}

	// Async streaming directly into BodyStager with zero whole-file RAM buffering.
	if deps.Stager != nil {
		lhr := newLimitedHashReader(ctx, fullStream, itemLimit)
		bodyID, stageErr := deps.Stager.StageBody(ctx, StageBodyRequest{
			JobID:            jobID,
			SourceArtifactID: artifactID,
			Role:             item.Role,
			MediaKind:        mediaKind,
			Ordinal:          ord,
			MIMEType:         sniffedMIME,
			SizeBytes:        opened.Meta.SizeBytes,
			SHA256:           normalizeSHA256Hex(opened.Meta.ContentSHA256),
			CanonicalAudio:   canonicalAudio,
			Body:             lhr,
		})
		if stageErr != nil {
			return nil, bodyID, mapStageError(dialect, field, item.Role, stageErr)
		}
		// Ensure complete stream was consumed and within budget even if stager stopped early.
		if !lhr.eof {
			if _, drainErr := io.Copy(io.Discard, lhr); drainErr != nil {
				return nil, bodyID, mapStreamCaptureError(dialect, field, item.Role, drainErr)
			}
		}
		sumHex := lhr.sumHex()
		if err := verifyMetaIntegrity(opened.Meta, lhr.n, sumHex, dialect, field); err != nil {
			return nil, bodyID, err
		}
		if canonicalAudio != nil && !validCanonicalAudio(canonicalAudio, lhr.n) {
			canonicalAudio = nil
		}
		captured := CapturedInput{
			Role:           item.Role,
			MediaKind:      mediaKind,
			Ordinal:        ord,
			SourceKind:     SourceKindArtifact,
			ArtifactID:     artifactID,
			CustodyBodyID:  bodyID,
			MIMEType:       sniffedMIME,
			SHA256:         sumHex,
			SizeBytes:      lhr.n,
			CanonicalAudio: canonicalAudio,
			Attributes:     cloneAttributes(item.Attributes),
		}
		ordinals[key] = ord + 1
		return &capturedEntry{input: captured}, bodyID, nil
	}

	// Sync/stream retention: strictly bounded in memory by itemLimit/MaxTotalBytes;
	// temp files are NEVER written automatically during Capture (only on explicit BorrowFile).
	data, sumHex, streamErr := readBoundedAndHash(ctx, fullStream, itemLimit)
	if streamErr != nil {
		return nil, "", mapStreamCaptureError(dialect, field, item.Role, streamErr)
	}
	sizeBytes := int64(len(data))
	if err := verifyMetaIntegrity(opened.Meta, sizeBytes, sumHex, dialect, field); err != nil {
		return nil, "", err
	}
	if canonicalAudio != nil && !validCanonicalAudio(canonicalAudio, sizeBytes) {
		canonicalAudio = nil
	}
	captured := CapturedInput{
		Role:           item.Role,
		MediaKind:      mediaKind,
		Ordinal:        ord,
		SourceKind:     SourceKindArtifact,
		ArtifactID:     artifactID,
		MIMEType:       sniffedMIME,
		SHA256:         sumHex,
		SizeBytes:      sizeBytes,
		CanonicalAudio: canonicalAudio,
		Attributes:     cloneAttributes(item.Attributes),
	}
	ordinals[key] = ord + 1
	return &capturedEntry{input: captured, data: data}, "", nil
}

func captureCanonicalWAVArtifact(
	ctx context.Context,
	deps CaptureDeps,
	dialect string,
	jobID string,
	field string,
	item CaptureInput,
	artifactID string,
	meta ArtifactMeta,
	sniffedMIME string,
	mediaKind MediaKind,
	ord int,
	key roleKindKey,
	fullStream io.Reader,
	itemLimit int64,
	ordinals map[roleKindKey]int,
) (*capturedEntry, string, error) {
	data, sumHex, streamErr := readBoundedAndHash(ctx, fullStream, itemLimit)
	if streamErr != nil {
		return nil, "", mapStreamCaptureError(dialect, field, item.Role, streamErr)
	}
	sizeBytes := int64(len(data))
	if err := verifyMetaIntegrity(meta, sizeBytes, sumHex, dialect, field); err != nil {
		return nil, "", err
	}

	canonical, wavErr := inspectCanonicalWAV(bytes.NewReader(data), sizeBytes)
	if wavErr != nil {
		return nil, "", mimeMismatchError(dialect, field, "audio/wav input does not satisfy canonical float32 PCM WAV contract")
	}

	captured := CapturedInput{
		Role:           item.Role,
		MediaKind:      mediaKind,
		Ordinal:        ord,
		SourceKind:     SourceKindArtifact,
		ArtifactID:     artifactID,
		MIMEType:       sniffedMIME,
		SHA256:         sumHex,
		SizeBytes:      sizeBytes,
		CanonicalAudio: canonical,
		Attributes:     cloneAttributes(item.Attributes),
	}

	if deps.Stager != nil {
		bodyID, stageErr := deps.Stager.StageBody(ctx, StageBodyRequest{
			JobID:            jobID,
			SourceArtifactID: artifactID,
			Role:             item.Role,
			MediaKind:        mediaKind,
			Ordinal:          ord,
			MIMEType:         sniffedMIME,
			SizeBytes:        sizeBytes,
			SHA256:           sumHex,
			CanonicalAudio:   canonical,
			Body:             bytes.NewReader(data),
		})
		if stageErr != nil {
			return nil, bodyID, mapStageError(dialect, field, item.Role, stageErr)
		}
		captured.CustodyBodyID = bodyID
		ordinals[key] = ord + 1
		return &capturedEntry{input: captured}, bodyID, nil
	}

	ordinals[key] = ord + 1
	return &capturedEntry{input: captured, data: data}, "", nil
}

type limitedHashReader struct {
	ctx   context.Context
	r     io.Reader
	limit int64
	n     int64
	eof   bool
	hash  hash.Hash
}

func newLimitedHashReader(ctx context.Context, r io.Reader, limit int64) *limitedHashReader {
	return &limitedHashReader{
		ctx:   ctx,
		r:     r,
		limit: limit,
		hash:  sha256.New(),
	}
}

func (l *limitedHashReader) Read(p []byte) (int, error) {
	if l.ctx != nil {
		if err := l.ctx.Err(); err != nil {
			return 0, err
		}
	}
	remaining := l.limit - l.n
	if remaining < 0 {
		return 0, errBudgetExceeded
	}
	readCap := int64(len(p))
	if readCap > remaining+1 {
		readCap = remaining + 1
	}
	n, err := l.r.Read(p[:readCap])
	if n > 0 {
		if int64(n) > remaining {
			l.n += int64(n)
			return 0, errBudgetExceeded
		}
		l.n += int64(n)
		_, _ = l.hash.Write(p[:n])
	}
	if errors.Is(err, io.EOF) {
		l.eof = true
	}
	return n, err
}

func (l *limitedHashReader) sumHex() string {
	return hex.EncodeToString(l.hash.Sum(nil))
}

func readUpTo(ctx context.Context, r io.Reader, max int) ([]byte, error) {
	buf := make([]byte, max)
	var total int
	for total < max {
		if ctx != nil {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		n, err := r.Read(buf[total:])
		total += n
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return nil, err
		}
	}
	return buf[:total], nil
}

func readBoundedAndHash(ctx context.Context, r io.Reader, limit int64) ([]byte, string, error) {
	lhr := newLimitedHashReader(ctx, r, limit)
	var out bytes.Buffer
	buf := make([]byte, 32<<10)
	for {
		n, err := lhr.Read(buf)
		if n > 0 {
			_, _ = out.Write(buf[:n])
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return nil, "", err
		}
	}
	return out.Bytes(), lhr.sumHex(), nil
}

func verifyMetaIntegrity(meta ArtifactMeta, observedSize int64, observedSHA, dialect, field string) error {
	if meta.SizeBytes > 0 && meta.SizeBytes != observedSize {
		return aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			"artifact stream size does not match stored metadata",
		)
	}
	if strings.TrimSpace(meta.ContentSHA256) != "" && !sha256Equal(meta.ContentSHA256, observedSHA) {
		return aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: dialect,
				Field:   field,
			},
			"artifact stream digest does not match stored metadata",
		)
	}
	return nil
}

func mapStreamCaptureError(dialect, field string, role Role, err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	if errors.Is(err, errBudgetExceeded) {
		return tooLargeError(dialect, field, role)
	}
	if _, ok := aidiagnostic.FromError(err); ok {
		return err
	}
	return aidiagnostic.Wrap(
		codes.Internal,
		runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: dialect,
			Field:   field,
		},
		"failed to stream artifact payload",
		err,
	)
}

func mapStageError(dialect, field string, role Role, err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	if errors.Is(err, errBudgetExceeded) {
		return tooLargeError(dialect, field, role)
	}
	if _, ok := aidiagnostic.FromError(err); ok {
		return err
	}
	return aidiagnostic.Wrap(
		codes.Internal,
		runtimev1.ReasonCode_AI_PROVIDER_INTERNAL,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: dialect,
			Field:   field,
		},
		"failed to stage artifact into job custody store",
		err,
	)
}

func forbiddenError(dialect, field string, cause error) error {
	return aidiagnostic.Wrap(
		codes.PermissionDenied,
		runtimev1.ReasonCode_ARTIFACT_FORBIDDEN,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: dialect,
			Field:   field,
		},
		"artifact access forbidden",
		cause,
	)
}

func mimeMismatchError(dialect, field, message string) error {
	return aidiagnostic.New(
		codes.InvalidArgument,
		runtimev1.ReasonCode_ARTIFACT_MIME_MISMATCH,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: dialect,
			Field:   field,
		},
		message,
	)
}

func tooLargeError(dialect, field string, role Role) error {
	return aidiagnostic.New(
		codes.ResourceExhausted,
		runtimev1.ReasonCode_ARTIFACT_TOO_LARGE,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: dialect,
			Field:   field,
		},
		fmt.Sprintf("media input for role %q exceeds custody byte budget", role),
	)
}

func cloneAttributes(attrs map[string]string) map[string]string {
	if len(attrs) == 0 {
		return nil
	}
	return maps.Clone(attrs)
}
