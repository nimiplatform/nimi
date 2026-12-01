package audiomedia

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestAdmittedSpeechInputMIME(t *testing.T) {
	admitted := []string{
		"",
		"audio/3gpp",
		"audio/3gpp; codecs=mp4a.40.2",
		"audio/3gpp2",
		"video/3gpp",
		"video/3gpp2",
		"audio/amr",
		"audio/amr-wb",
		"audio/opus",
		"audio/wav",
		"audio/wave",
		"audio/x-wav",
		"audio/vnd.wave",
		"audio/mpeg",
		"audio/mp3",
		"audio/x-mp3",
		"audio/flac",
		"audio/x-flac",
		"audio/ogg",
		"audio/ogg; codecs=opus",
		"application/ogg",
		"audio/webm",
		"audio/webm; codecs=opus",
		"video/webm",
		"audio/mp4",
		"audio/m4a",
		"audio/x-m4a",
		"video/mp4",
		"audio/aac",
		"audio/x-aac",
		"audio/aacp",
		"audio/aiff",
		"audio/x-aiff",
		"audio/x-matroska",
		"audio/quicktime",
		"application/octet-stream",
		"AUDIO/3GPP; CODECS=MP4A.40.2",
	}
	for _, mime := range admitted {
		if !admittedSpeechInputMIME(mime) {
			t.Fatalf("expected speech MIME %q to be admitted", mime)
		}
	}
	rejected := []string{"image/png", "text/plain", "application/pdf", "application/json", "; codecs=opus", "audio/unknown"}
	for _, mime := range rejected {
		if admittedSpeechInputMIME(mime) {
			t.Fatalf("expected non-audio MIME %q to be rejected", mime)
		}
	}
}

func TestPrepareSpeechMonoPCMFastPathAndDurationCap(t *testing.T) {
	// Fast path does not invoke ffmpeg at all when input is already canonical 16 kHz mono float32 WAV.
	proc := &Processor{}
	samples := make([]float32, 16000)
	for i := range samples {
		samples[i] = float32(0.25 * math.Sin(2*math.Pi*440*float64(i)/16000))
	}
	src := writeRateTestWAV(t, "canonical16k.wav", 16000, 1, samples)

	prepared, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       src,
		MIMEType:   "audio/wav",
		MaxSeconds: 30,
	}, t.TempDir())
	if err != nil {
		t.Fatalf("fast-path PrepareSpeechMonoPCM failed: %v", err)
	}
	if prepared.Facts.SampleRateHz != 16000 || prepared.Facts.Channels != 1 || prepared.Facts.FrameCount != 16000 {
		t.Fatalf("unexpected prepared facts: %+v", prepared.Facts)
	}
	origBytes, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	gotBytes, err := os.ReadFile(prepared.Path)
	if err != nil || !bytes.Equal(origBytes, gotBytes) {
		t.Fatalf("fast-path altered canonical bytes: err=%v", err)
	}

	// Exceeding MaxSeconds (e.g., 2s audio with MaxSeconds=1) must fail as ErrInvalidAudio.
	twoSec := writeRateTestWAV(t, "canonical2s.wav", 16000, 1, make([]float32, 32000))
	_, err = proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       twoSec,
		MIMEType:   "audio/wav",
		MaxSeconds: 1,
	}, t.TempDir())
	if !errors.Is(err, ErrInvalidAudio) {
		t.Fatalf("expected ErrInvalidAudio for >MaxSeconds, got %v", err)
	}
}

func TestPrepareSpeechMonoPCMLiveManagedFFmpeg(t *testing.T) {
	ffmpeg := strings.TrimSpace(os.Getenv("NIMI_LIVE_FFMPEG_PATH"))
	ffprobe := strings.TrimSpace(os.Getenv("NIMI_LIVE_FFPROBE_PATH"))
	goldenDir := strings.TrimSpace(os.Getenv("NIMI_LIVE_GOLDEN_DIR"))
	if ffmpeg == "" || ffprobe == "" || goldenDir == "" {
		t.Skip("live managed ffmpeg / golden fixture env vars (NIMI_LIVE_FFMPEG_PATH, NIMI_LIVE_FFPROBE_PATH, NIMI_LIVE_GOLDEN_DIR) unset")
	}
	wav44k := filepath.Join(goldenDir, "speaker-embedding", "speaker-a-full.wav")
	mp3Src := filepath.Join(goldenDir, "speaker-embedding", "speaker-a-full.mp3")
	pyavRef := filepath.Join(goldenDir, "speaker-embedding", "speaker-a-full-pyav-16k.f32")
	for _, p := range []string{ffmpeg, ffprobe, wav44k, mp3Src, pyavRef} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("local managed ffmpeg / golden fixture absent (%s): %v", p, err)
		}
	}
	proc, err := New(ffmpeg, ffprobe)
	if err != nil {
		t.Fatal(err)
	}

	// 1. 44.1 kHz WAV -> 16 kHz mono float32 WAV must match PyAV golden reference bit-exact.
	preparedWAV, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       wav44k,
		MIMEType:   "audio/x-wav",
		MaxSeconds: 30,
	}, t.TempDir())
	if err != nil {
		t.Fatalf("PrepareSpeechMonoPCM(44.1k wav) failed: %v", err)
	}
	facts, gotSamples := readTestPCM(t, preparedWAV.Path)
	if facts.SampleRateHz != 16000 || facts.Channels != 1 || facts.FrameCount != 121856 {
		t.Fatalf("unexpected 44.1k->16k facts: %+v", facts)
	}
	refRaw, err := os.ReadFile(pyavRef)
	if err != nil {
		t.Fatal(err)
	}
	if len(refRaw) != len(gotSamples)*4 {
		t.Fatalf("sample count mismatch vs PyAV ref: got %d want %d", len(gotSamples), len(refRaw)/4)
	}
	maxDiff := 0.0
	for i, s := range gotSamples {
		ref := math.Float32frombits(binary.LittleEndian.Uint32(refRaw[i*4 : i*4+4]))
		if d := math.Abs(float64(s - ref)); d > maxDiff {
			maxDiff = d
		}
	}
	if maxDiff > 1e-6 {
		t.Fatalf("44.1k->16k PCM diverged from PyAV reference: maxDiff=%g", maxDiff)
	}

	// 2. MP3 -> 16 kHz mono float32 WAV must succeed and produce valid finite samples.
	preparedMP3, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       mp3Src,
		MIMEType:   "audio/mpeg",
		MaxSeconds: 30,
	}, t.TempDir())
	if err != nil {
		t.Fatalf("PrepareSpeechMonoPCM(mp3) failed: %v", err)
	}
	if preparedMP3.Facts.SampleRateHz != 16000 || preparedMP3.Facts.Channels != 1 || preparedMP3.Facts.FrameCount == 0 {
		t.Fatalf("unexpected mp3 facts: %+v", preparedMP3.Facts)
	}

	// 3. Duration cap (MaxSeconds=2 on 7.6s recording) must reject as ErrInvalidAudio.
	if _, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       wav44k,
		MIMEType:   "audio/wav",
		MaxSeconds: 2,
	}, t.TempDir()); !errors.Is(err, ErrInvalidAudio) {
		t.Fatalf("expected ErrInvalidAudio when ffmpeg output exceeds MaxSeconds, got %v", err)
	}

	// 4. Corrupt bytes must reject as ErrInvalidAudio.
	badPath := filepath.Join(t.TempDir(), "corrupt.mp3")
	if err := os.WriteFile(badPath, []byte("not-audio-at-all"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       badPath,
		MIMEType:   "audio/mpeg",
		MaxSeconds: 30,
	}, t.TempDir()); !errors.Is(err, ErrInvalidAudio) {
		t.Fatalf("expected ErrInvalidAudio on corrupt input, got %v", err)
	}
}

func TestPrepareSpeechMonoPCM3GPAACMatchesOctetStream(t *testing.T) {
	const (
		ffmpeg  = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffmpeg.exe`
		ffprobe = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffprobe.exe`
	)
	for _, p := range []string{ffmpeg, ffprobe} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("local managed ffmpeg absent (%s): %v", p, err)
		}
	}
	proc, err := New(ffmpeg, ffprobe)
	if err != nil {
		t.Fatal(err)
	}

	// Generate an actual valid 3GP/AAC audio sample with managed ffmpeg.
	samples := make([]float32, 16000)
	for i := range samples {
		samples[i] = float32(0.35 * math.Sin(2*math.Pi*440*float64(i)/16000))
	}
	srcWAV := writeRateTestWAV(t, "tone-16k.wav", 16000, 1, samples)
	sample3GP := filepath.Join(t.TempDir(), "sample.3gp")
	cmd := exec.Command(ffmpeg, "-nostdin", "-v", "error", "-y", "-i", srcWAV, "-c:a", "aac", "-b:a", "64k", "-f", "3gp", sample3GP)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("encode 3GP/AAC sample with managed ffmpeg: %v (%s)", err, string(out))
	}

	prepared3GP, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       sample3GP,
		MIMEType:   "audio/3gpp",
		MaxSeconds: 30,
	}, t.TempDir())
	if err != nil {
		t.Fatalf("PrepareSpeechMonoPCM(audio/3gpp) failed: %v", err)
	}
	prepared3GPParam, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       sample3GP,
		MIMEType:   "audio/3gpp; codecs=mp4a.40.2",
		MaxSeconds: 30,
	}, t.TempDir())
	if err != nil {
		t.Fatalf("PrepareSpeechMonoPCM(audio/3gpp; codecs=...) failed: %v", err)
	}
	preparedOctet, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       sample3GP,
		MIMEType:   "application/octet-stream",
		MaxSeconds: 30,
	}, t.TempDir())
	if err != nil {
		t.Fatalf("PrepareSpeechMonoPCM(application/octet-stream) failed: %v", err)
	}

	if prepared3GP.Facts != preparedOctet.Facts || prepared3GP.Facts != prepared3GPParam.Facts {
		t.Fatalf("3GP facts mismatch: audio/3gpp=%+v param=%+v octet=%+v", prepared3GP.Facts, prepared3GPParam.Facts, preparedOctet.Facts)
	}
	if prepared3GP.Facts.SampleRateHz != 16000 || prepared3GP.Facts.Channels != 1 || prepared3GP.Facts.FrameCount == 0 {
		t.Fatalf("unexpected 3GP decoded facts: %+v", prepared3GP.Facts)
	}
	raw3GP, err := os.ReadFile(prepared3GP.Path)
	if err != nil {
		t.Fatal(err)
	}
	raw3GPParam, err := os.ReadFile(prepared3GPParam.Path)
	if err != nil {
		t.Fatal(err)
	}
	rawOctet, err := os.ReadFile(preparedOctet.Path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(raw3GP, rawOctet) || !bytes.Equal(raw3GP, raw3GPParam) {
		t.Fatal("decoded PCM WAV differed between audio/3gpp, parameterized audio/3gpp, and application/octet-stream")
	}

	// Non-audio MIME types must still fail closed before ffmpeg.
	for _, rejectedMIME := range []string{"text/plain", "image/png"} {
		if _, err := proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
			Path:       sample3GP,
			MIMEType:   rejectedMIME,
			MaxSeconds: 30,
		}, t.TempDir()); !errors.Is(err, ErrInvalidAudio) {
			t.Fatalf("expected ErrInvalidAudio for %q, got %v", rejectedMIME, err)
		}
	}
}
