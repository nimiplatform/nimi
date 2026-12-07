package mediacustody

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
	"google.golang.org/grpc/codes"
)

type entryKey struct {
	role    Role
	kind    MediaKind
	ordinal int
}

type capturedEntry struct {
	input CapturedInput
	data  []byte // populated for in-memory sync/stream entries
}

// CapturedSet implements ResolvedMedia for sync/stream invocations (and wraps
// staged metadata for async invocations). Callers MUST invoke Close() when the
// execution or streaming loop terminates to release any temporary files.
type CapturedSet struct {
	mu            sync.Mutex
	jobID         string
	dialect       string
	jobReader     JobBodyReader
	tempDir       string
	closed        bool
	order         []entryKey
	entries       map[entryKey]*capturedEntry
	borrowedFiles map[string]struct{}
}

func newCapturedSet(jobID, dialect string, jobReader JobBodyReader, tempDir string) *CapturedSet {
	return &CapturedSet{
		jobID:         strings.TrimSpace(jobID),
		dialect:       strings.TrimSpace(dialect),
		jobReader:     jobReader,
		tempDir:       tempDir,
		entries:       make(map[entryKey]*capturedEntry),
		borrowedFiles: make(map[string]struct{}),
	}
}

// NewEmptyCapturedSet returns an empty ResolvedMedia backed by CapturedSet.
func NewEmptyCapturedSet() *CapturedSet {
	return newCapturedSet("", "", nil, "")
}

func (s *CapturedSet) add(entry *capturedEntry) {
	key := entryKey{
		role:    entry.input.Role,
		kind:    entry.input.MediaKind,
		ordinal: entry.input.Ordinal,
	}
	s.order = append(s.order, key)
	s.entries[key] = entry
}

// Len returns the number of captured inputs in the set.
func (s *CapturedSet) Len() int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.order)
}

// Inputs returns deep-cloned CapturedInput records in capture order.
func (s *CapturedSet) Inputs() []CapturedInput {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]CapturedInput, 0, len(s.order))
	for _, key := range s.order {
		if entry := s.entries[key]; entry != nil {
			out = append(out, entry.input.Clone())
		}
	}
	return out
}

// ByRole returns deep-cloned CapturedInput records matching role in deterministic
// capture/ordinal order.
func (s *CapturedSet) ByRole(role Role) []CapturedInput {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []CapturedInput
	for _, key := range s.order {
		if key.role != role {
			continue
		}
		if entry := s.entries[key]; entry != nil {
			out = append(out, entry.input.Clone())
		}
	}
	return out
}

// Open opens a read stream for input. Calling Open on a remote https_url input
// always fails closed because Runtime never fetches caller https_url inputs.
func (s *CapturedSet) Open(ctx context.Context, input CapturedInput) (io.ReadCloser, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	if input.SourceKind == SourceKindHTTPSURL {
		return nil, remoteURLNotReadableError(s.dialect, input.Role)
	}
	if s == nil {
		return nil, ErrClosed
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, ErrClosed
	}
	entry, err := s.lookupLocked(input)
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	if entry.input.CustodyBodyID != "" {
		reader := s.jobReader
		jobID := s.jobID
		bodyID := entry.input.CustodyBodyID
		s.mu.Unlock()
		if reader == nil {
			return nil, aidiagnostic.New(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: s.dialect,
					Field:   string(input.Role),
				},
				"staged job body reader is not configured",
			)
		}
		return reader.OpenJobBody(ctx, jobID, bodyID)
	}
	data := entry.data
	s.mu.Unlock()
	return io.NopCloser(bytes.NewReader(data)), nil
}

// Bytes returns an immutable defensive copy of input's captured bytes.
func (s *CapturedSet) Bytes(ctx context.Context, input CapturedInput) ([]byte, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	if input.SourceKind == SourceKindHTTPSURL {
		return nil, remoteURLNotReadableError(s.dialect, input.Role)
	}
	if s == nil {
		return nil, ErrClosed
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, ErrClosed
	}
	entry, err := s.lookupLocked(input)
	if err != nil {
		s.mu.Unlock()
		return nil, err
	}
	if entry.input.CustodyBodyID == "" {
		cloned := bytes.Clone(entry.data)
		s.mu.Unlock()
		return cloned, nil
	}
	expectedSize := entry.input.SizeBytes
	expectedSHA := entry.input.SHA256
	s.mu.Unlock()

	rc, err := s.Open(ctx, input)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rc.Close() }()
	return readVerifiedBytes(ctx, rc, expectedSize, expectedSHA)
}

// BorrowFile returns a readable filesystem path containing input's frozen bytes
// along with a release function. For memory-backed sync entries, a temporary
// file is materialized on demand and deleted on release() or Close().
func (s *CapturedSet) BorrowFile(ctx context.Context, input CapturedInput) (string, func(), error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return "", nil, err
		}
	}
	if input.SourceKind == SourceKindHTTPSURL {
		return "", nil, remoteURLNotReadableError(s.dialect, input.Role)
	}
	if s == nil {
		return "", nil, ErrClosed
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return "", nil, ErrClosed
	}
	entry, err := s.lookupLocked(input)
	if err != nil {
		s.mu.Unlock()
		return "", nil, err
	}
	if entry.input.CustodyBodyID != "" {
		reader := s.jobReader
		jobID := s.jobID
		bodyID := entry.input.CustodyBodyID
		s.mu.Unlock()
		if reader == nil {
			return "", nil, aidiagnostic.New(
				codes.FailedPrecondition,
				runtimev1.ReasonCode_AI_INPUT_INVALID,
				aidiagnostic.ExecutionDiagnostic{
					Layer:   aidiagnostic.CustodyOrInput,
					Dialect: s.dialect,
					Field:   string(input.Role),
				},
				"staged job body reader is not configured",
			)
		}
		return reader.BorrowJobBodyFile(ctx, jobID, bodyID)
	}
	data := entry.data
	mimeType := entry.input.MIMEType
	tempDir := s.tempDir
	s.mu.Unlock()

	path, writeErr := writeTempMediaFile(tempDir, mimeType, data)
	if writeErr != nil {
		return "", nil, writeErr
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		_ = os.Remove(path)
		return "", nil, ErrClosed
	}
	s.borrowedFiles[path] = struct{}{}
	s.mu.Unlock()

	var once sync.Once
	release := func() {
		once.Do(func() {
			s.mu.Lock()
			delete(s.borrowedFiles, path)
			s.mu.Unlock()
			_ = os.Remove(path)
		})
	}
	return path, release, nil
}

// Close releases all temporary files materialized or spooled by this set.
// Close is idempotent and safe for concurrent calls.
func (s *CapturedSet) Close() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	toRemove := make([]string, 0, len(s.borrowedFiles))
	for path := range s.borrowedFiles {
		toRemove = append(toRemove, path)
	}
	clear(s.borrowedFiles)
	s.mu.Unlock()

	var errs []error
	for _, path := range toRemove {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func (s *CapturedSet) lookupLocked(input CapturedInput) (*capturedEntry, error) {
	key := entryKey{
		role:    input.Role,
		kind:    input.MediaKind,
		ordinal: input.Ordinal,
	}
	entry, ok := s.entries[key]
	if !ok || entry == nil {
		return nil, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: s.dialect,
				Field:   string(input.Role),
			},
			"captured media input is not present in resolved set",
		)
	}
	if !capturedInputIdentityMatches(entry.input, input) {
		return nil, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: s.dialect,
				Field:   string(input.Role),
			},
			"captured media input identity mismatch",
		)
	}
	return entry, nil
}

// JobBodyMedia implements ResolvedMedia over frozen async CapturedInput records
// backed by a durable JobBodyReader (used for async execution & crash recovery).
type JobBodyMedia struct {
	mu      sync.Mutex
	jobID   string
	dialect string
	reader  JobBodyReader
	closed  bool
	inputs  []CapturedInput
	byKey   map[entryKey]CapturedInput
}

// NewJobBodyMedia builds a durable ResolvedMedia backed by JobBodyReader.
func NewJobBodyMedia(jobID, dialect string, inputs []CapturedInput, reader JobBodyReader) *JobBodyMedia {
	m := &JobBodyMedia{
		jobID:   strings.TrimSpace(jobID),
		dialect: strings.TrimSpace(dialect),
		reader:  reader,
		inputs:  make([]CapturedInput, 0, len(inputs)),
		byKey:   make(map[entryKey]CapturedInput, len(inputs)),
	}
	for _, in := range inputs {
		cloned := in.Clone()
		m.inputs = append(m.inputs, cloned)
		m.byKey[entryKey{role: cloned.Role, kind: cloned.MediaKind, ordinal: cloned.Ordinal}] = cloned
	}
	return m
}

func (m *JobBodyMedia) ByRole(role Role) []CapturedInput {
	if m == nil {
		return nil
	}
	var out []CapturedInput
	for _, in := range m.inputs {
		if in.Role == role {
			out = append(out, in.Clone())
		}
	}
	return out
}

func (m *JobBodyMedia) Open(ctx context.Context, input CapturedInput) (io.ReadCloser, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	if input.SourceKind == SourceKindHTTPSURL {
		return nil, remoteURLNotReadableError(m.dialect, input.Role)
	}
	frozen, err := m.lookup(input)
	if err != nil {
		return nil, err
	}
	if m.reader == nil || frozen.CustodyBodyID == "" {
		return nil, aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: m.dialect,
				Field:   string(input.Role),
			},
			"job body custody handle or reader is missing",
		)
	}
	return m.reader.OpenJobBody(ctx, m.jobID, frozen.CustodyBodyID)
}

func (m *JobBodyMedia) Bytes(ctx context.Context, input CapturedInput) ([]byte, error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
	}
	if input.SourceKind == SourceKindHTTPSURL {
		return nil, remoteURLNotReadableError(m.dialect, input.Role)
	}
	frozen, err := m.lookup(input)
	if err != nil {
		return nil, err
	}
	rc, err := m.Open(ctx, frozen)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rc.Close() }()
	return readVerifiedBytes(ctx, rc, frozen.SizeBytes, frozen.SHA256)
}

func (m *JobBodyMedia) BorrowFile(ctx context.Context, input CapturedInput) (string, func(), error) {
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			return "", nil, err
		}
	}
	if input.SourceKind == SourceKindHTTPSURL {
		return "", nil, remoteURLNotReadableError(m.dialect, input.Role)
	}
	frozen, err := m.lookup(input)
	if err != nil {
		return "", nil, err
	}
	if m.reader == nil || frozen.CustodyBodyID == "" {
		return "", nil, aidiagnostic.New(
			codes.FailedPrecondition,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: m.dialect,
				Field:   string(input.Role),
			},
			"job body custody handle or reader is missing",
		)
	}
	return m.reader.BorrowJobBodyFile(ctx, m.jobID, frozen.CustodyBodyID)
}

func (m *JobBodyMedia) Close() error {
	if m == nil {
		return nil
	}
	m.mu.Lock()
	m.closed = true
	m.mu.Unlock()
	return nil
}

func (m *JobBodyMedia) lookup(input CapturedInput) (CapturedInput, error) {
	if m == nil {
		return CapturedInput{}, ErrClosed
	}
	m.mu.Lock()
	closed := m.closed
	m.mu.Unlock()
	if closed {
		return CapturedInput{}, ErrClosed
	}
	key := entryKey{role: input.Role, kind: input.MediaKind, ordinal: input.Ordinal}
	frozen, ok := m.byKey[key]
	if !ok || !capturedInputIdentityMatches(frozen, input) {
		return CapturedInput{}, aidiagnostic.New(
			codes.InvalidArgument,
			runtimev1.ReasonCode_AI_INPUT_INVALID,
			aidiagnostic.ExecutionDiagnostic{
				Layer:   aidiagnostic.CustodyOrInput,
				Dialect: m.dialect,
				Field:   string(input.Role),
			},
			"captured media input is not present in job custody set",
		)
	}
	return frozen, nil
}

func capturedInputIdentityMatches(expected, candidate CapturedInput) bool {
	return expected.Role == candidate.Role &&
		expected.MediaKind == candidate.MediaKind &&
		expected.Ordinal == candidate.Ordinal &&
		expected.SourceKind == candidate.SourceKind &&
		expected.ArtifactID == candidate.ArtifactID &&
		expected.CustodyBodyID == candidate.CustodyBodyID &&
		expected.RemoteURL == candidate.RemoteURL &&
		sha256Equal(expected.SHA256, candidate.SHA256)
}

func remoteURLNotReadableError(dialect string, role Role) error {
	return aidiagnostic.New(
		codes.InvalidArgument,
		runtimev1.ReasonCode_AI_INPUT_INVALID,
		aidiagnostic.ExecutionDiagnostic{
			Layer:   aidiagnostic.CustodyOrInput,
			Dialect: dialect,
			Field:   string(role),
		},
		"remote https_url media input is pass-through only and cannot be read by Runtime",
	)
}

func writeTempMediaFile(tempDir, mimeType string, data []byte) (string, error) {
	file, err := os.CreateTemp(tempDir, "nimi-custody-*"+extensionForMIME(mimeType))
	if err != nil {
		return "", fmt.Errorf("mediacustody: create temp borrow file: %w", err)
	}
	path := file.Name()
	if _, err := file.Write(data); err != nil {
		_ = file.Close()
		_ = os.Remove(path)
		return "", fmt.Errorf("mediacustody: write temp borrow file: %w", err)
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(path)
		return "", fmt.Errorf("mediacustody: close temp borrow file: %w", err)
	}
	return path, nil
}

func readVerifiedBytes(ctx context.Context, r io.Reader, expectedSize int64, expectedSHA string) ([]byte, error) {
	limit := expectedSize
	if limit <= 0 {
		limit = DefaultMaxTotalBytes
	}
	var buf bytes.Buffer
	if expectedSize > 0 && expectedSize <= 4<<20 {
		buf.Grow(int(expectedSize))
	}
	hash := sha256.New()
	chunk := make([]byte, 32<<10)
	var total int64
	for {
		if ctx != nil {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
		}
		n, readErr := r.Read(chunk)
		if n > 0 {
			total += int64(n)
			if total > limit {
				return nil, fmt.Errorf("mediacustody: stored body exceeds expected size %d", limit)
			}
			_, _ = buf.Write(chunk[:n])
			_, _ = hash.Write(chunk[:n])
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return nil, fmt.Errorf("mediacustody: read body: %w", readErr)
		}
	}
	if expectedSize > 0 && total != expectedSize {
		return nil, fmt.Errorf("mediacustody: stored body size mismatch: got %d want %d", total, expectedSize)
	}
	if expectedSHA != "" {
		observed := hex.EncodeToString(hash.Sum(nil))
		if !sha256Equal(observed, expectedSHA) {
			return nil, fmt.Errorf("mediacustody: stored body digest mismatch")
		}
	}
	return buf.Bytes(), nil
}

func normalizeSHA256Hex(raw string) string {
	return strings.TrimPrefix(strings.ToLower(strings.TrimSpace(raw)), "sha256:")
}

func sha256Equal(a, b string) bool {
	return normalizeSHA256Hex(a) == normalizeSHA256Hex(b)
}
