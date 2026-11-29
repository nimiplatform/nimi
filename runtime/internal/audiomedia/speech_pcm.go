package audiomedia

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.faster-whisper-sherpa-diarization
// @nimi-authority: rule.nimi.runtime.speaker-representation.sherpa-speaker-encoder

const (
	SpeechMonoSampleRateHz uint32 = 16000
	speechFormatWhitelist         = "wav,mp3,flac,ogg,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,aiff,aac,amr,amrnb,amrwb"
)

// SpeechPCMInput configures single-pass preparation of 16 kHz mono float32 PCM
// (in canonical RIFF/WAVE float32 layout) for speech transcription, diarization,
// and speaker embedding.
type SpeechPCMInput struct {
	// Path is a Runtime-owned immutable audio snapshot, never a public App path.
	Path string
	// MIMEType is optional caller-supplied MIME metadata (empty or
	// application/octet-stream allows bounded container probing by managed ffmpeg).
	MIMEType string
	// SampleRateHz defaults to SpeechMonoSampleRateHz (16000).
	SampleRateHz uint32
	// MaxSeconds bounds decoded audio duration (defaults to 300; capped at MaxSeconds).
	MaxSeconds uint32
}

// PrepareSpeechMonoPCMInto decodes any admitted speech container into a canonical
// mono float32 WAV at input.SampleRateHz (default 16000 Hz) with strict finiteness
// and duration enforcement. If the input is already a canonical mono float32 WAV
// at the target sample rate within MaxSeconds, it copies directly without spawning
// ffmpeg.
func (p *Processor) PrepareSpeechMonoPCMInto(ctx context.Context, input SpeechPCMInput, output CanonicalOutput) (Facts, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return Facts{}, err
	}
	if !filepath.IsAbs(input.Path) || output == nil {
		return Facts{}, fmt.Errorf("speech audio snapshot or destination is invalid")
	}
	info, err := os.Stat(input.Path)
	if err != nil {
		return Facts{}, fmt.Errorf("stat speech audio snapshot: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > MaxInputBytes {
		return Facts{}, fmt.Errorf("%w: speech audio snapshot size or type is invalid", ErrInvalidAudio)
	}
	targetRate := input.SampleRateHz
	if targetRate == 0 {
		targetRate = SpeechMonoSampleRateHz
	}
	if !validFormat(targetRate, 1) {
		return Facts{}, fmt.Errorf("unsupported speech PCM target sample rate %d", targetRate)
	}
	maxSeconds := input.MaxSeconds
	if maxSeconds == 0 {
		maxSeconds = 300
	}
	if maxSeconds > MaxSeconds {
		maxSeconds = MaxSeconds
	}
	if !admittedSpeechInputMIME(input.MIMEType) {
		return Facts{}, fmt.Errorf("%w: unsupported speech audio MIME type %q", ErrInvalidAudio, strings.TrimSpace(input.MIMEType))
	}

	maxFrames := uint64(targetRate) * uint64(maxSeconds)

	// Fast path: already canonical mono float32 WAV at exact target sample rate.
	if canonical, canonicalErr := InspectCanonical(ctx, input.Path); canonicalErr == nil &&
		canonical.SampleRateHz == targetRate && canonical.Channels == 1 {
		if canonical.FrameCount == 0 || canonical.FrameCount > maxFrames {
			return Facts{}, fmt.Errorf("%w: speech audio duration exceeds %d seconds", ErrInvalidAudio, maxSeconds)
		}
		source, openErr := os.Open(input.Path)
		if openErr != nil {
			return Facts{}, fmt.Errorf("open canonical speech snapshot: %w", openErr)
		}
		defer func() { _ = source.Close() }()
		count, copyErr := io.CopyBuffer(output, &contextReader{ctx: ctx, reader: io.LimitReader(source, MaxInputBytes+1)}, make([]byte, bufferBytes))
		if copyErr != nil {
			return Facts{}, fmt.Errorf("copy canonical speech snapshot: %w", copyErr)
		}
		if count != canonical.SizeBytes {
			return Facts{}, fmt.Errorf("copy canonical speech snapshot: copied %d of %d bytes", count, canonical.SizeBytes)
		}
		return canonical, nil
	} else if ctx.Err() != nil {
		return Facts{}, ctx.Err()
	}

	if p != nil && p.resolve != nil {
		ffmpeg, probe, resolveErr := p.resolve(ctx)
		if resolveErr != nil {
			return Facts{}, errors.Join(ErrCodecUnavailable, resolveErr)
		}
		concrete, newErr := New(ffmpeg, probe)
		if newErr != nil {
			return Facts{}, newErr
		}
		return concrete.decodeSpeechMonoPCMInto(ctx, input.Path, targetRate, maxSeconds, output)
	}
	if p == nil || p.ffmpeg == "" || p.ffprobe == "" {
		return Facts{}, ErrCodecUnavailable
	}
	return p.decodeSpeechMonoPCMInto(ctx, input.Path, targetRate, maxSeconds, output)
}

// PrepareSpeechMonoPCM creates a staging canonical mono float32 WAV in stagingDirectory.
func (p *Processor) PrepareSpeechMonoPCM(ctx context.Context, input SpeechPCMInput, stagingDirectory string) (result Prepared, err error) {
	if !filepath.IsAbs(stagingDirectory) {
		return Prepared{}, fmt.Errorf("speech audio staging path must be absolute")
	}
	output, err := os.CreateTemp(stagingDirectory, "speech-mono-16k-*.wav")
	if err != nil {
		return Prepared{}, fmt.Errorf("create speech audio staging file: %w", err)
	}
	defer func() {
		_ = output.Close()
		if err != nil {
			_ = os.Remove(output.Name())
		}
	}()
	if _, err = p.PrepareSpeechMonoPCMInto(ctx, input, output); err != nil {
		return Prepared{}, err
	}
	if err = output.Sync(); err != nil {
		return Prepared{}, fmt.Errorf("sync speech audio staging file: %w", err)
	}
	if err = output.Close(); err != nil {
		return Prepared{}, fmt.Errorf("close speech audio staging file: %w", err)
	}
	facts, err := InspectCanonical(ctx, output.Name())
	if err != nil {
		return Prepared{}, fmt.Errorf("inspect prepared speech audio: %w", err)
	}
	return Prepared{Path: output.Name(), Facts: facts}, nil
}

func (p *Processor) decodeSpeechMonoPCMInto(ctx context.Context, path string, targetRate uint32, maxSeconds uint32, output CanonicalOutput) (Facts, error) {
	if info, err := os.Stat(p.ffmpeg); err != nil || !info.Mode().IsRegular() {
		return Facts{}, ErrCodecUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, PreparationTimeout)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return Facts{}, err
	}
	if _, err := output.Write(make([]byte, pcmHeaderBytes)); err != nil {
		return Facts{}, fmt.Errorf("reserve speech WAV header: %w", err)
	}

	args := speechDecodeArguments(path, targetRate)
	decodeCtx, stopDecode := context.WithCancel(ctx)
	defer stopDecode()
	command := exec.CommandContext(decodeCtx, p.ffmpeg, args...)
	configureCodecCommand(command)
	command.WaitDelay = 3 * time.Second
	diagnostic := &boundedBuffer{limit: 32 << 10}
	command.Stderr = diagnostic
	stdout, pipeErr := command.StdoutPipe()
	if pipeErr != nil {
		return Facts{}, fmt.Errorf("open speech codec output: %w", pipeErr)
	}
	if err := command.Start(); err != nil {
		_ = stdout.Close()
		return Facts{}, fmt.Errorf("%w: start managed speech audio decoder: %w", ErrCodecUnavailable, err)
	}

	limit := int64(targetRate) * 4 * int64(maxSeconds)
	count, copyErr := copyFinitePCM(decodeCtx, output, stdout, limit)
	if copyErr != nil {
		stopDecode()
		_ = stdout.Close()
	}
	waitErr := command.Wait()
	if ctx.Err() != nil {
		return Facts{}, ctx.Err()
	}
	if copyErr != nil {
		return Facts{}, copyErr
	}
	if CodecCouldNotRun(waitErr) {
		return Facts{}, fmt.Errorf("%w: managed speech audio decoder could not run: %w", ErrCodecUnavailable, waitErr)
	}
	if waitErr != nil {
		return Facts{}, fmt.Errorf("%w: managed speech audio decoder failed: %w", ErrInvalidAudio, waitErr)
	}
	if count == 0 || count%4 != 0 {
		return Facts{}, fmt.Errorf("%w: speech decoder returned empty audio or incomplete frames", ErrInvalidAudio)
	}
	if err := writeHeader(output, targetRate, 1, count); err != nil {
		return Facts{}, fmt.Errorf("finish speech canonical WAV header: %w", err)
	}
	return Facts{
		SampleRateHz: targetRate,
		Channels:     1,
		FrameCount:   uint64(count / 4),
		DataOffset:   pcmHeaderBytes,
		SizeBytes:    pcmHeaderBytes + count,
	}, nil
}

func speechDecodeArguments(path string, targetRateHz uint32) []string {
	return []string{
		"-nostdin",
		"-v", "error",
		"-xerror",
		"-protocol_whitelist", "file,pipe",
		"-format_whitelist", speechFormatWhitelist,
		"-i", path,
		"-map", "0:a:0",
		"-vn", "-sn", "-dn",
		"-ac", "1",
		"-ar", strconv.FormatUint(uint64(targetRateHz), 10),
		"-c:a", "pcm_f32le",
		"-f", "f32le",
		"pipe:1",
	}
}

func admittedSpeechInputMIME(raw string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return true
	}
	if mediaType, _, ok := strings.Cut(trimmed, ";"); ok {
		trimmed = strings.TrimSpace(mediaType)
	}
	switch trimmed {
	case "application/octet-stream",
		"audio/wav", "audio/wave", "audio/x-wav", "audio/vnd.wave",
		"audio/mpeg", "audio/mp3", "audio/x-mp3",
		"audio/flac", "audio/x-flac",
		"audio/ogg", "application/ogg", "audio/opus",
		"audio/webm", "video/webm",
		"audio/mp4", "audio/m4a", "audio/x-m4a", "video/mp4",
		"audio/aac", "audio/x-aac", "audio/aacp",
		"audio/3gpp", "video/3gpp", "audio/3gpp2", "video/3gpp2",
		"audio/amr", "audio/amr-wb",
		"audio/aiff", "audio/x-aiff",
		"audio/x-matroska", "video/x-matroska",
		"audio/quicktime", "video/quicktime":
		return true
	default:
		return false
	}
}
