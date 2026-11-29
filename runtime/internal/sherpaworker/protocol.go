package sherpaworker

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	OpPing           = "ping"
	OpSpeakerEmbed   = "speaker.embed"
	OpSpeakerDiarize = "speaker.diarize"
	OpShutdown       = "shutdown"

	// MaxFrameBytes bounds every JSON-line request and response on stdio.
	// Audio PCM and model weights are exchanged via Runtime-owned files, never inline.
	MaxFrameBytes = 256 * 1024
)

// Request is one bounded JSON-line command sent from the parent Host to the supervised worker.
type Request struct {
	ID       string `json:"id"`
	Protocol string `json:"protocol"`
	Op       string `json:"op"`

	Embed   *EmbedRequest   `json:"embed,omitempty"`
	Diarize *DiarizeRequest `json:"diarize,omitempty"`
}

// EmbedRequest describes a native speaker embedding extraction call.
type EmbedRequest struct {
	ModelPath       string `json:"model_path"`
	ExpectedDim     int    `json:"expected_dim"`
	PCMPath         string `json:"pcm_path"`
	RawPCM          bool   `json:"raw_pcm,omitempty"`
	SampleRate      int32  `json:"sample_rate"`
	SampleCount     int    `json:"sample_count,omitempty"`
	NumThreads      int32  `json:"num_threads,omitempty"`
}

// DiarizeRequest describes a native offline speaker diarization call.
type DiarizeRequest struct {
	SegmenterModelPath string `json:"segmenter_model_path"`
	EncoderModelPath   string `json:"encoder_model_path"`
	PCMPath            string `json:"pcm_path"`
	RawPCM             bool   `json:"raw_pcm,omitempty"`
	SampleRate         int32  `json:"sample_rate"`
	SampleCount        int    `json:"sample_count,omitempty"`
	SpeakerCount       int    `json:"speaker_count"`
	NumThreads         int32  `json:"num_threads,omitempty"`
}

// Response is one bounded JSON-line reply written by the supervised worker.
type Response struct {
	ID        string    `json:"id"`
	Protocol  string    `json:"protocol"`
	OK        bool      `json:"ok"`
	ErrorKind ErrorKind `json:"error_kind,omitempty"`
	Error     string    `json:"error,omitempty"`

	Info        *InfoOutput        `json:"info,omitempty"`
	Vector      []float64          `json:"vector,omitempty"`
	Diarization *DiarizationOutput `json:"diarization,omitempty"`
}

// InfoOutput reports the loaded native Sherpa-ONNX and paired ONNX Runtime versions.
type InfoOutput struct {
	SherpaVersion      string `json:"sherpa_version"`
	OnnxRuntimeVersion string `json:"onnxruntime_version"`
}
