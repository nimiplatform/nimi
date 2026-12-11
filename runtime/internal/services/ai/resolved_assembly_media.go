package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash"
	"io"
	"strings"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/mediacustody"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
)

type jobBodyStoreReader struct {
	store         runtimeartifact.JobBodyStore
	expectedOwner *runtimeartifact.ArtifactOwner
}

func (r *jobBodyStoreReader) OpenJobBody(ctx context.Context, jobID, custodyBodyID string) (io.ReadCloser, error) {
	if r == nil || r.store == nil {
		return nil, fmt.Errorf("JobBodyStore is unavailable")
	}
	source, ok := r.store.OpenJobBody(ctx, jobID, custodyBodyID)
	if !ok || source == nil || source.Body == nil {
		return nil, fmt.Errorf("staged job input body %q for job %q is unavailable", custodyBodyID, jobID)
	}
	if strings.TrimSpace(source.Record.ProducerJobID) != strings.TrimSpace(jobID) {
		_ = source.Body.Close()
		return nil, fmt.Errorf("staged job input body %q producer job mismatch", custodyBodyID)
	}
	if r.expectedOwner != nil && !artifactOwnersMatch(source.Record.Owner, r.expectedOwner) {
		_ = source.Body.Close()
		return nil, fmt.Errorf("staged job input body %q owner mismatch", custodyBodyID)
	}
	return source.Body, nil
}

func (r *jobBodyStoreReader) BorrowJobBodyFile(ctx context.Context, jobID, custodyBodyID string) (string, func(), error) {
	if r == nil || r.store == nil {
		return "", nil, fmt.Errorf("JobBodyStore is unavailable")
	}
	if r.expectedOwner != nil {
		meta, ok := r.store.JobBodyStat(jobID, custodyBodyID)
		if !ok || strings.TrimSpace(meta.ProducerJobID) != strings.TrimSpace(jobID) || !artifactOwnersMatch(meta.Owner, r.expectedOwner) {
			return "", nil, fmt.Errorf("staged job input body %q ownership could not be verified", custodyBodyID)
		}
	}
	return r.store.BorrowJobBodyFile(ctx, jobID, custodyBodyID)
}

func artifactOwnersMatch(a, b *runtimeartifact.ArtifactOwner) bool {
	if a == nil || b == nil {
		return false
	}
	return strings.TrimSpace(a.SubjectUserID) == strings.TrimSpace(b.SubjectUserID) &&
		strings.TrimSpace(a.RegisteredAppSubject) == strings.TrimSpace(b.RegisteredAppSubject) &&
		strings.TrimSpace(a.AppID) == strings.TrimSpace(b.AppID)
}

// pendingJobBodyInput holds transient input payload bytes or stream opener
// during submission capture before staging into JobBodyStore. It is never
// serialized into ResolvedAssembly JSON.
type pendingJobBodyInput struct {
	close func()
	input mediacustody.CapturedInput
	bytes []byte
	open  func(context.Context) (io.ReadCloser, error)
}

func (p *pendingJobBodyInput) release() {
	if p == nil {
		return
	}
	if p.close != nil {
		p.close()
		p.close = nil
	}
	p.bytes = nil
	p.open = nil
}

func releasePendingJobBodyInputs(items []pendingJobBodyInput) {
	for i := range items {
		items[i].release()
	}
}

func cloneCapturedInputs(inputs []mediacustody.CapturedInput) []mediacustody.CapturedInput {
	if len(inputs) == 0 {
		return nil
	}
	out := make([]mediacustody.CapturedInput, len(inputs))
	for i, in := range inputs {
		out[i] = in.Clone()
	}
	return out
}

func sha256HexOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func normalizeHexSHA256(raw string) string {
	trimmed := strings.TrimSpace(strings.ToLower(raw))
	return strings.TrimPrefix(trimmed, "sha256:")
}

func isValidHexSHA256(raw string) bool {
	if len(raw) != 64 {
		return false
	}
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func newPendingBytesInput(
	role mediacustody.Role,
	kind mediacustody.MediaKind,
	ordinal int,
	artifactID string,
	mimeType string,
	data []byte,
	width int32,
	height int32,
	attrs map[string]string,
) pendingJobBodyInput {
	in := mediacustody.CapturedInput{
		Role:       role,
		MediaKind:  kind,
		Ordinal:    ordinal,
		SourceKind: mediacustody.SourceKindArtifact,
		ArtifactID: strings.TrimSpace(artifactID),
		MIMEType:   strings.TrimSpace(mimeType),
		SHA256:     sha256HexOf(data),
		SizeBytes:  int64(len(data)),
		Width:      width,
		Height:     height,
	}
	if len(attrs) > 0 {
		in.Attributes = make(map[string]string, len(attrs))
		for k, v := range attrs {
			in.Attributes[k] = v
		}
	}
	return pendingJobBodyInput{
		input: in,
		bytes: bytes.Clone(data),
	}
}

func assignJobInputCustodyIDs(jobID string, items []pendingJobBodyInput) ([]mediacustody.CapturedInput, []runtimeartifact.JobBodySlot, error) {
	if len(items) == 0 {
		return nil, nil, nil
	}
	trimmedJobID := strings.TrimSpace(jobID)
	if trimmedJobID == "" {
		return nil, nil, fmt.Errorf("Job ID is required to assign input custody bodies")
	}
	inputs := make([]mediacustody.CapturedInput, 0, len(items))
	slots := make([]runtimeartifact.JobBodySlot, 0, len(items))
	for i := range items {
		in := items[i].input.Clone()
		in.SHA256 = normalizeHexSHA256(in.SHA256)
		switch in.SourceKind {
		case mediacustody.SourceKindArtifact:
			if in.SizeBytes <= 0 && len(items[i].bytes) > 0 {
				in.SizeBytes = int64(len(items[i].bytes))
			}
			if in.SizeBytes <= 0 || in.SizeBytes > runtimeartifact.MaxCustodyBytes {
				return nil, nil, fmt.Errorf("captured input %d has invalid size %d", i, in.SizeBytes)
			}
			if in.SHA256 == "" && len(items[i].bytes) > 0 {
				in.SHA256 = sha256HexOf(items[i].bytes)
			}
			if strings.TrimSpace(in.CustodyBodyID) == "" {
				in.CustodyBodyID = fmt.Sprintf("%s-in-%d", trimmedJobID, i)
			}
			slots = append(slots, runtimeartifact.JobBodySlot{
				ArtifactID: in.CustodyBodyID,
				MaxBytes:   in.SizeBytes,
			})
		case mediacustody.SourceKindHTTPSURL:
			in.CustodyBodyID = ""
		default:
			return nil, nil, fmt.Errorf("captured input %d has unsupported source kind %q", i, in.SourceKind)
		}
		items[i].input = in
		inputs = append(inputs, in)
	}
	if len(slots) > maxScenarioInputBodySlots {
		return nil, nil, fmt.Errorf("Job input body set exceeds maximum of %d slots", maxScenarioInputBodySlots)
	}
	if err := validateCapturedInputsMetadata(inputs, true); err != nil {
		return nil, nil, err
	}
	return inputs, slots, nil
}

func (s *Service) stagePendingJobInputBodies(ctx context.Context, jobID string, owner *runtimeartifact.ArtifactOwner, items []pendingJobBodyInput) error {
	if len(items) == 0 {
		return nil
	}
	hasCustodyBody := false
	for _, item := range items {
		if strings.TrimSpace(item.input.CustodyBodyID) != "" {
			hasCustodyBody = true
			break
		}
	}
	if !hasCustodyBody {
		return nil
	}
	store, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
	if !ok {
		return fmt.Errorf("Runtime artifact store cannot stage private input bodies")
	}
	if owner == nil {
		s.scenarioJobs.mu.RLock()
		if capture := s.scenarioJobs.captureRows[jobID]; capture != nil {
			owner = s.runtimeArtifactOwnerForJobRecord(capture)
		}
		s.scenarioJobs.mu.RUnlock()
	}
	if owner == nil {
		return fmt.Errorf("Job input custody owner is unavailable")
	}
	for _, item := range items {
		bodyID := strings.TrimSpace(item.input.CustodyBodyID)
		if bodyID == "" {
			continue
		}
		var rc io.ReadCloser
		var err error
		if item.open != nil {
			rc, err = item.open(ctx)
			if err != nil {
				return err
			}
		} else if len(item.bytes) > 0 {
			rc = io.NopCloser(bytes.NewReader(item.bytes))
		} else {
			return fmt.Errorf("staged input body %q has no payload source", bodyID)
		}
		record := runtimeartifact.ArtifactRecord{
			ProducerJobID: jobID,
			Owner:         owner,
			MimeType:      strings.TrimSpace(item.input.MIMEType),
			SizeBytes:     item.input.SizeBytes,
		}
		if item.input.SHA256 != "" {
			record.ContentSHA256 = "sha256:" + normalizeHexSHA256(item.input.SHA256)
		}
		if item.input.CanonicalAudio != nil {
			record.CanonicalAudio = &runtimeartifact.CanonicalAudioInfo{
				SampleRateHz: item.input.CanonicalAudio.SampleRateHz,
				Channels:     item.input.CanonicalAudio.Channels,
				FrameCount:   item.input.CanonicalAudio.FrameCount,
				DataOffset:   item.input.CanonicalAudio.DataOffset,
			}
		}
		if err := store.StageJobBody(ctx, bodyID, record, rc); err != nil {
			return fmt.Errorf("stage input body %q: %w", bodyID, err)
		}
		meta, complete := store.JobBodyStat(jobID, bodyID)
		if !complete {
			return fmt.Errorf("staged input body %q completion was not retained", bodyID)
		}
		if item.input.SizeBytes > 0 && meta.SizeBytes != item.input.SizeBytes {
			return fmt.Errorf("staged input body %q size mismatch: got %d want %d", bodyID, meta.SizeBytes, item.input.SizeBytes)
		}
		if item.input.SHA256 != "" && normalizeHexSHA256(meta.ContentSHA256) != normalizeHexSHA256(item.input.SHA256) {
			return fmt.Errorf("staged input body %q digest mismatch", bodyID)
		}
	}
	return nil
}

func (s *Service) openResolvedAssemblyMedia(jobID, dialect string, inputs []mediacustody.CapturedInput, owner *runtimeartifact.ArtifactOwner) (*mediacustody.JobBodyMedia, error) {
	var reader mediacustody.JobBodyReader
	needsStore := false
	for _, in := range inputs {
		if strings.TrimSpace(in.CustodyBodyID) != "" {
			needsStore = true
			break
		}
	}
	if needsStore {
		store, ok := s.runtimeArtifacts.(runtimeartifact.JobBodyStore)
		if !ok {
			return nil, fmt.Errorf("JobBodyStore is unavailable to rehydrate captured inputs")
		}
		reader = &jobBodyStoreReader{
			store:         store,
			expectedOwner: owner,
		}
	}
	return mediacustody.NewJobBodyMedia(jobID, dialect, inputs, reader), nil
}

func findCapturedInputsByRole(inputs []mediacustody.CapturedInput, role mediacustody.Role) []mediacustody.CapturedInput {
	var out []mediacustody.CapturedInput
	for _, in := range inputs {
		if in.Role == role {
			out = append(out, in.Clone())
		}
	}
	return out
}

func findCapturedInputByRoleKindOrdinal(inputs []mediacustody.CapturedInput, role mediacustody.Role, kind mediacustody.MediaKind, ordinal int) (mediacustody.CapturedInput, bool) {
	for _, in := range inputs {
		if in.Role == role && in.MediaKind == kind && in.Ordinal == ordinal {
			return in.Clone(), true
		}
	}
	return mediacustody.CapturedInput{}, false
}

func validateCapturedInputsMetadata(inputs []mediacustody.CapturedInput, requireCustodyBodyID bool) error {
	if len(inputs) == 0 {
		return nil
	}
	type inputKey struct {
		role    mediacustody.Role
		kind    mediacustody.MediaKind
		ordinal int
	}
	seenKeys := make(map[inputKey]struct{}, len(inputs))
	seenCustodyIDs := make(map[string]struct{}, len(inputs))
	custodyCount := 0
	for i, in := range inputs {
		if !in.Role.IsValid() {
			return fmt.Errorf("captured input %d has invalid role %q", i, in.Role)
		}
		if !in.MediaKind.IsValid() {
			return fmt.Errorf("captured input %d has invalid media kind %q", i, in.MediaKind)
		}
		if in.Ordinal < 0 {
			return fmt.Errorf("captured input %d has negative ordinal %d", i, in.Ordinal)
		}
		key := inputKey{role: in.Role, kind: in.MediaKind, ordinal: in.Ordinal}
		if _, dup := seenKeys[key]; dup {
			return fmt.Errorf("captured input %d duplicates (%s, %s, %d)", i, in.Role, in.MediaKind, in.Ordinal)
		}
		seenKeys[key] = struct{}{}
		if in.Width < 0 || in.Height < 0 {
			return fmt.Errorf("captured input %d has negative dimensions", i)
		}
		if len(in.Attributes) > 32 {
			return fmt.Errorf("captured input %d has too many attributes", i)
		}
		for k, v := range in.Attributes {
			if strings.TrimSpace(k) == "" || len(k) > 128 || len(v) > 512 {
				return fmt.Errorf("captured input %d attribute %q exceeds metadata bounds", i, k)
			}
		}
		switch in.SourceKind {
		case mediacustody.SourceKindArtifact:
			if strings.TrimSpace(in.RemoteURL) != "" {
				return fmt.Errorf("captured artifact input %d cannot carry remote_url", i)
			}
			if strings.TrimSpace(in.MIMEType) == "" {
				return fmt.Errorf("captured artifact input %d requires mime_type", i)
			}
			if in.SizeBytes <= 0 || in.SizeBytes > runtimeartifact.MaxCustodyBytes {
				return fmt.Errorf("captured artifact input %d has invalid size %d", i, in.SizeBytes)
			}
			if !isValidHexSHA256(in.SHA256) {
				return fmt.Errorf("captured artifact input %d requires canonical lowercase sha256", i)
			}
			if in.CustodyBodyID != "" {
				if in.CustodyBodyID != strings.TrimSpace(in.CustodyBodyID) || len(in.CustodyBodyID) > 160 {
					return fmt.Errorf("captured artifact input %d has invalid custody_body_id", i)
				}
				if _, dup := seenCustodyIDs[in.CustodyBodyID]; dup {
					return fmt.Errorf("captured artifact input %d duplicates custody_body_id %q", i, in.CustodyBodyID)
				}
				seenCustodyIDs[in.CustodyBodyID] = struct{}{}
				custodyCount++
			} else if requireCustodyBodyID {
				return fmt.Errorf("captured artifact input %d requires custody_body_id", i)
			}
		case mediacustody.SourceKindHTTPSURL:
			if strings.TrimSpace(in.RemoteURL) == "" {
				return fmt.Errorf("captured https_url input %d requires remote_url", i)
			}
			if strings.TrimSpace(in.ArtifactID) != "" || strings.TrimSpace(in.CustodyBodyID) != "" {
				return fmt.Errorf("captured https_url input %d cannot carry artifact or custody body ids", i)
			}
		default:
			return fmt.Errorf("captured input %d has invalid source_kind %q", i, in.SourceKind)
		}
	}
	if custodyCount > maxScenarioInputBodySlots {
		return fmt.Errorf("captured inputs exceed %d input custody body slots", maxScenarioInputBodySlots)
	}
	return nil
}

func scenarioJobRecordCapturedInputs(record *scenarioJobRecord) []mediacustody.CapturedInput {
	if record == nil {
		return nil
	}
	if record.cloudAssembly != nil {
		return record.cloudAssembly.Inputs
	}
	if record.resolvedAssembly != nil {
		return record.resolvedAssembly.Inputs
	}
	if record.externalAssembly != nil {
		return record.externalAssembly.Inputs
	}
	return nil
}

func validateRecordInputBodyLedgerBindings(record *scenarioJobRecord) error {
	if record == nil || record.job == nil {
		return nil
	}
	if isTerminalScenarioJobStatus(record.job.GetStatus()) {
		return nil
	}
	inputs := scenarioJobRecordCapturedInputs(record)
	if len(inputs) == 0 {
		return nil
	}
	if record.job.GetExecutionMode() != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB {
		for _, in := range inputs {
			if strings.TrimSpace(in.CustodyBodyID) != "" {
				return fmt.Errorf("non-async Job cannot bind custody_body_id %q", in.CustodyBodyID)
			}
		}
		return nil
	}
	owned := make(map[string]struct{}, len(record.inputBodyArtifactIDs))
	for _, id := range record.inputBodyArtifactIDs {
		owned[id] = struct{}{}
	}
	for _, in := range inputs {
		bodyID := strings.TrimSpace(in.CustodyBodyID)
		if bodyID == "" {
			if in.SourceKind == mediacustody.SourceKindArtifact {
				return fmt.Errorf("async Job captured artifact input is missing custody_body_id")
			}
			continue
		}
		if _, ok := owned[bodyID]; !ok {
			return fmt.Errorf("async Job captured input custody_body_id %q is missing from inputBodyArtifactIDs ledger", bodyID)
		}
	}
	return nil
}

func peekAssemblyJSONVersion(raw json.RawMessage) (version int, hasVersion bool, ok bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return 0, false, false
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(trimmed, &fields); err != nil {
		return 0, false, false
	}
	rawVer, exists := fields["version"]
	if !exists {
		return 0, false, true
	}
	var parsed int
	if err := json.Unmarshal(rawVer, &parsed); err != nil {
		return 0, true, false
	}
	return parsed, true, true
}

func metadataCapturedInputsFromPending(items []pendingJobBodyInput) []mediacustody.CapturedInput {
	if len(items) == 0 {
		return nil
	}
	out := make([]mediacustody.CapturedInput, 0, len(items))
	for _, item := range items {
		out = append(out, item.input.Clone())
	}
	return out
}

func (s *Service) admitAndStageLocalJobInputs(
	ctx context.Context,
	job *runtimev1.ScenarioJob,
	assembly *localResolvedAssembly,
	pending []pendingJobBodyInput,
) (func(), error) {
	if len(pending) == 0 {
		return func() {}, nil
	}
	if job == nil || assembly == nil {
		return nil, fmt.Errorf("Local Job and assembly are required to stage captured inputs")
	}
	inputs, inputSlots, err := assignJobInputCustodyIDs(job.GetJobId(), pending)
	if err != nil {
		return nil, err
	}
	assembly.Inputs = inputs
	_, release := s.scenarioJobs.captureRowScope(ctx, job)
	record := &scenarioJobRecord{
		job:              cloneScenarioJob(job),
		resolvedAssembly: assembly,
		localAppOwner:    cloneLocalAppJobOwner(localAppJobOwnerFromContext(ctx)),
		musicSubmission:  cloneLocalAppMusicSubmission(localAppMusicSubmissionFromContext(ctx)),
		createdAt:        job.GetCreatedAt().AsTime(),
		updatedAt:        job.GetUpdatedAt().AsTime(),
	}
	if err := s.admitScenarioCaptureRow(record, inputSlots); err != nil {
		release()
		return nil, err
	}
	if err := s.stagePendingJobInputBodies(ctx, job.GetJobId(), nil, pending); err != nil {
		release()
		return nil, err
	}
	return release, nil
}

func (s *Service) rehydrateLocalInputBytes(
	ctx context.Context,
	jobID string,
	assembly *localResolvedAssembly,
	in mediacustody.CapturedInput,
	ephemeral ...[]pendingJobBodyInput,
) ([]byte, error) {
	if len(ephemeral) > 0 && len(ephemeral[0]) > 0 {
		for _, item := range ephemeral[0] {
			if item.input.Role == in.Role && item.input.MediaKind == in.MediaKind && item.input.Ordinal == in.Ordinal {
				return bytes.Clone(item.bytes), nil
			}
		}
		return nil, fmt.Errorf("ephemeral captured input (%s, %s, %d) is missing", in.Role, in.MediaKind, in.Ordinal)
	}
	if strings.TrimSpace(jobID) == "" {
		return nil, fmt.Errorf("Job ID is required to rehydrate local captured input from JobBodyStore")
	}
	var head *runtimev1.ScenarioRequestHead
	if job, ok := s.scenarioJobs.get(jobID); ok {
		head = job.GetHead()
	}
	owner := s.runtimeArtifactOwnerForJob(jobID, head)
	media, err := s.openResolvedAssemblyMedia(jobID, assembly.DriverIdentity.DriverDialect, assembly.Inputs, owner)
	if err != nil {
		return nil, err
	}
	defer func() { _ = media.Close() }()
	return media.Bytes(ctx, in)
}

type verifiedStreamReadCloser struct {
	inner          io.ReadCloser
	hasher         hash.Hash
	expectedSHA256 string
	expectedSize   int64
	readBytes      int64
	verified       bool
}

func newVerifiedStreamReadCloser(inner io.ReadCloser, expectedSize int64, expectedSHA256 string) io.ReadCloser {
	if inner == nil {
		return nil
	}
	return &verifiedStreamReadCloser{
		inner:          inner,
		hasher:         sha256.New(),
		expectedSHA256: normalizeHexSHA256(expectedSHA256),
		expectedSize:   expectedSize,
	}
}

func (v *verifiedStreamReadCloser) Read(p []byte) (int, error) {
	n, err := v.inner.Read(p)
	if n > 0 {
		v.readBytes += int64(n)
		_, _ = v.hasher.Write(p[:n])
		if v.expectedSize > 0 && v.readBytes > v.expectedSize {
			return n, fmt.Errorf("staged input body exceeded declared size %d", v.expectedSize)
		}
	}
	if err == io.EOF && !v.verified {
		v.verified = true
		if v.expectedSize > 0 && v.readBytes != v.expectedSize {
			return n, fmt.Errorf("staged input body size mismatch: read %d want %d", v.readBytes, v.expectedSize)
		}
		if v.expectedSHA256 != "" {
			if got := hex.EncodeToString(v.hasher.Sum(nil)); got != v.expectedSHA256 {
				return n, fmt.Errorf("staged input body sha256 mismatch")
			}
		}
	}
	return n, err
}

func (v *verifiedStreamReadCloser) Close() error {
	return v.inner.Close()
}
