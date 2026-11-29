package sherpaworker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"strings"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

// Embedder abstracts a loaded Sherpa speaker embedding extractor for testability.
type Embedder interface {
	Dim() int
	Compute(sampleRate int32, samples []float32) ([]float64, error)
	Close()
}

// Diarizer abstracts a loaded Sherpa offline speaker diarizer for testability.
type Diarizer interface {
	SampleRate() int32
	SetClustering(numClusters int32, threshold float32)
	Process(samples []float32) ([]RawSegment, error)
	Close()
}

// Backend abstracts a loaded Sherpa-ONNX library instance for dependency injection.
type Backend interface {
	SherpaVersion() string
	OnnxRuntimeVersion() string
	NewSpeakerEmbeddingExtractor(modelPath string, numThreads int32, provider string) (Embedder, error)
	NewOfflineSpeakerDiarizer(cfg DiarizerConfig) (Diarizer, error)
	Close() error
}

type nativeBackendAdapter struct {
	lib *Library
}

func (a *nativeBackendAdapter) SherpaVersion() string      { return a.lib.SherpaVersion() }
func (a *nativeBackendAdapter) OnnxRuntimeVersion() string { return a.lib.OnnxRuntimeVersion() }
func (a *nativeBackendAdapter) Close() error               { return a.lib.Close() }

func (a *nativeBackendAdapter) NewSpeakerEmbeddingExtractor(modelPath string, numThreads int32, provider string) (Embedder, error) {
	return a.lib.NewSpeakerEmbeddingExtractor(modelPath, numThreads, provider)
}

func (a *nativeBackendAdapter) NewOfflineSpeakerDiarizer(cfg DiarizerConfig) (Diarizer, error) {
	return a.lib.NewOfflineSpeakerDiarizer(cfg)
}

func openNativeBackend(packageDir string) (Backend, error) {
	lib, err := OpenLibrary(packageDir)
	if err != nil {
		return nil, err
	}
	return &nativeBackendAdapter{lib: lib}, nil
}

// ServerConfig configures the supervised stdio Sherpa worker loop.
type ServerConfig struct {
	PackageDir  string
	OpenBackend func(packageDir string) (Backend, error)
}

type residentWorker struct {
	backend Backend

	embedderKey string
	embedder    Embedder

	diarizerKey      string
	diarizer         Diarizer
	diarizerMetadata PyannoteMetadata
	diarizerClusters int32
}

func (w *residentWorker) close() {
	if w == nil {
		return
	}
	if w.embedder != nil {
		w.embedder.Close()
		w.embedder = nil
		w.embedderKey = ""
	}
	if w.diarizer != nil {
		w.diarizer.Close()
		w.diarizer = nil
		w.diarizerKey = ""
	}
	if w.backend != nil {
		_ = w.backend.Close()
		w.backend = nil
	}
}

// RunServer executes the bounded single-active-call stdio JSON-line Sherpa worker.
// Protocol frames are read from stdin and written exclusively to stdout; diagnostics go to stderr.
func RunServer(ctx context.Context, cfg ServerConfig, stdin io.Reader, stdout io.Writer, stderr io.Writer) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if stdin == nil || stdout == nil {
		return fmt.Errorf("run sherpa worker: stdin and stdout are required")
	}
	if stderr == nil {
		stderr = io.Discard
	}
	openFn := cfg.OpenBackend
	if openFn == nil {
		openFn = openNativeBackend
	}
	backend, err := openFn(cfg.PackageDir)
	if err != nil {
		return fmt.Errorf("run sherpa worker: %w", err)
	}
	worker := &residentWorker{backend: backend}
	defer worker.close()

	scanner := bufio.NewScanner(stdin)
	scanner.Buffer(make([]byte, 4096), MaxFrameBytes)
	writer := bufio.NewWriterSize(stdout, 16*1024)

	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return nil
		}
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		var req Request
		dec := json.NewDecoder(bytes.NewReader(line))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&req); err != nil {
			resp := errorResponse("", wrapError(ErrorKindInputInvalid, fmt.Errorf("decode worker request: %w", err)))
			if writeErr := writeJSONLine(writer, resp); writeErr != nil {
				return fmt.Errorf("write decode error response: %w", writeErr)
			}
			continue
		}
		if req.Protocol != WorkerProtocol {
			resp := errorResponse(req.ID, wrapError(ErrorKindInputInvalid, fmt.Errorf("unsupported worker protocol %q", req.Protocol)))
			if writeErr := writeJSONLine(writer, resp); writeErr != nil {
				return fmt.Errorf("write protocol error response: %w", writeErr)
			}
			continue
		}

		if req.Op == OpShutdown {
			resp := Response{ID: req.ID, Protocol: WorkerProtocol, OK: true}
			_ = writeJSONLine(writer, resp)
			return nil
		}

		resp := worker.handle(ctx, req)
		if writeErr := writeJSONLine(writer, resp); writeErr != nil {
			_, _ = fmt.Fprintf(stderr, "sherpa-worker write response failed: %v\n", writeErr)
			return fmt.Errorf("write worker response: %w", writeErr)
		}
	}
	if err := scanner.Err(); err != nil {
		return fmt.Errorf("read sherpa worker stdin: %w", err)
	}
	return nil
}

func (w *residentWorker) handle(ctx context.Context, req Request) Response {
	switch req.Op {
	case OpPing:
		return Response{
			ID:       req.ID,
			Protocol: WorkerProtocol,
			OK:       true,
			Info: &InfoOutput{
				SherpaVersion:      w.backend.SherpaVersion(),
				OnnxRuntimeVersion: w.backend.OnnxRuntimeVersion(),
			},
		}
	case OpSpeakerEmbed:
		if req.Embed == nil {
			return errorResponse(req.ID, wrapError(ErrorKindInputInvalid, fmt.Errorf("speaker.embed payload is missing")))
		}
		vector, err := w.handleEmbed(ctx, req.Embed)
		if err != nil {
			return errorResponse(req.ID, err)
		}
		return Response{ID: req.ID, Protocol: WorkerProtocol, OK: true, Vector: vector}
	case OpSpeakerDiarize:
		if req.Diarize == nil {
			return errorResponse(req.ID, wrapError(ErrorKindInputInvalid, fmt.Errorf("speaker.diarize payload is missing")))
		}
		out, err := w.handleDiarize(ctx, req.Diarize)
		if err != nil {
			return errorResponse(req.ID, err)
		}
		return Response{ID: req.ID, Protocol: WorkerProtocol, OK: true, Diarization: &out}
	default:
		return errorResponse(req.ID, wrapError(ErrorKindInputInvalid, fmt.Errorf("unsupported worker op %q", req.Op)))
	}
}

func (w *residentWorker) handleEmbed(ctx context.Context, req *EmbedRequest) ([]float64, error) {
	if req.ExpectedDim < 1 || req.ExpectedDim > MaxEmbeddingDimension {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("captured speaker embedding dimension %d is invalid", req.ExpectedDim))
	}
	sampleRate := req.SampleRate
	if sampleRate == 0 {
		sampleRate = SampleRateHz
	}
	if sampleRate != SampleRateHz {
		return nil, wrapError(ErrorKindInputInvalid, fmt.Errorf("speaker embedding requires %d Hz audio", SampleRateHz))
	}
	numThreads := req.NumThreads
	if numThreads <= 0 {
		numThreads = 1
	}

	// Read and validate audio before or alongside extractor load.
	samples, err := ReadMono16kFloat32PCM(ctx, req.PCMPath, req.RawPCM, req.SampleCount, MaxSpeakerEmbedFrames)
	if err != nil {
		return nil, err
	}

	key := fmt.Sprintf("%s\x00%d\x00cpu", strings.TrimSpace(req.ModelPath), numThreads)
	if w.embedder == nil || w.embedderKey != key {
		if w.embedder != nil {
			w.embedder.Close()
			w.embedder = nil
			w.embedderKey = ""
		}
		extractor, err := w.backend.NewSpeakerEmbeddingExtractor(req.ModelPath, numThreads, "cpu")
		if err != nil {
			return nil, err
		}
		w.embedder = extractor
		w.embedderKey = key
	}

	if w.embedder.Dim() != req.ExpectedDim {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("speaker extractor dimension %d disagrees with captured dimension %d", w.embedder.Dim(), req.ExpectedDim))
	}

	vector, err := w.embedder.Compute(sampleRate, samples)
	if err != nil {
		return nil, err
	}
	if len(vector) != req.ExpectedDim {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("speaker extractor returned %d values, expected %d", len(vector), req.ExpectedDim))
	}
	nonzero := false
	for _, v := range vector {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, wrapError(ErrorKindInference, fmt.Errorf("speaker extractor returned non-finite value"))
		}
		if v != 0 {
			nonzero = true
		}
	}
	if !nonzero {
		return nil, wrapError(ErrorKindInference, fmt.Errorf("speaker extractor returned zero vector"))
	}
	return vector, nil
}

func (w *residentWorker) handleDiarize(ctx context.Context, req *DiarizeRequest) (DiarizationOutput, error) {
	sampleRate := req.SampleRate
	if sampleRate == 0 {
		sampleRate = SampleRateHz
	}
	if sampleRate != SampleRateHz {
		return DiarizationOutput{}, wrapError(ErrorKindInputInvalid, fmt.Errorf("speaker diarization requires %d Hz audio", SampleRateHz))
	}
	numThreads := req.NumThreads
	if numThreads <= 0 {
		numThreads = 1
	}

	samples, err := ReadMono16kFloat32PCM(ctx, req.PCMPath, req.RawPCM, req.SampleCount, MaxDiarizationFrames)
	if err != nil {
		return DiarizationOutput{}, err
	}

	key := fmt.Sprintf("%s\x00%s\x00%d\x00cpu", strings.TrimSpace(req.SegmenterModelPath), strings.TrimSpace(req.EncoderModelPath), numThreads)
	var meta PyannoteMetadata
	if w.diarizer != nil && w.diarizerKey == key {
		meta = w.diarizerMetadata
	} else {
		var metaErr error
		meta, metaErr = ReadPyannoteMetadata(req.SegmenterModelPath)
		if metaErr != nil {
			return DiarizationOutput{}, metaErr
		}
	}

	// Enforce speaker_count bounds and short-window explicit speaker_count rejection
	// before loading or running the native diarizer.
	if err := ValidateDiarizationRequest(len(samples), req.SpeakerCount, meta); err != nil {
		return DiarizationOutput{}, err
	}

	numClusters := int32(-1)
	if req.SpeakerCount > 0 {
		numClusters = int32(req.SpeakerCount)
	}

	if w.diarizer == nil || w.diarizerKey != key {
		if w.diarizer != nil {
			w.diarizer.Close()
			w.diarizer = nil
			w.diarizerKey = ""
		}
		diarizer, err := w.backend.NewOfflineSpeakerDiarizer(DiarizerConfig{
			SegmenterModelPath: req.SegmenterModelPath,
			EncoderModelPath:   req.EncoderModelPath,
			Provider:           "cpu",
			NumThreads:         numThreads,
			WindowShiftRatio:   DefaultWindowShiftRatio,
			NumClusters:        numClusters,
			Threshold:          DefaultClusterThreshold,
			MinDurationOn:      DefaultMinDurationOn,
			MinDurationOff:     DefaultMinDurationOff,
		})
		if err != nil {
			return DiarizationOutput{}, err
		}
		w.diarizer = diarizer
		w.diarizerKey = key
		w.diarizerMetadata = meta
		w.diarizerClusters = numClusters
	} else if w.diarizerClusters != numClusters {
		w.diarizer.SetClustering(numClusters, DefaultClusterThreshold)
		w.diarizerClusters = numClusters
	}

	raw, err := w.diarizer.Process(samples)
	if err != nil {
		return DiarizationOutput{}, err
	}
	return NormalizeIntervals(raw, len(samples), meta)
}

func errorResponse(id string, err error) Response {
	kind := KindOf(err)
	if kind == "" {
		kind = ErrorKindInference
	}
	msg := ""
	if err != nil {
		msg = err.Error()
	}
	return Response{
		ID:        id,
		Protocol:  WorkerProtocol,
		OK:        false,
		ErrorKind: kind,
		Error:     msg,
	}
}

func writeJSONLine(writer *bufio.Writer, resp Response) error {
	payload, err := json.Marshal(resp)
	if err != nil {
		return fmt.Errorf("marshal worker response: %w", err)
	}
	if len(payload) > MaxFrameBytes {
		return fmt.Errorf("worker response exceeds frame bound (%d > %d)", len(payload), MaxFrameBytes)
	}
	if _, err := writer.Write(payload); err != nil {
		return err
	}
	if err := writer.WriteByte('\n'); err != nil {
		return err
	}
	return writer.Flush()
}
