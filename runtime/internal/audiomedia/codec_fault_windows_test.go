//go:build windows

package audiomedia

import (
	"context"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestIsWindowsNTStatusFailureCode(t *testing.T) {
	tests := []struct {
		name string
		code uint32
		want bool
	}{
		{name: "STATUS_ACCESS_VIOLATION", code: 0xC0000005, want: true},
		{name: "STATUS_INVALID_IMAGE_FORMAT", code: 0xC000007B, want: true},
		{name: "STATUS_DLL_NOT_FOUND", code: 0xC0000135, want: true},
		{name: "STATUS_DLL_INIT_FAILED", code: 0xC0000142, want: true},
		{name: "STATUS_STACK_BUFFER_OVERRUN", code: 0xC0000409, want: true},
		{name: "range_lower_bound", code: 0xC0000000, want: true},
		{name: "range_upper_bound", code: 0xCFFFFFFF, want: true},
		{name: "exit_zero", code: 0, want: false},
		{name: "exit_one", code: 1, want: false},
		{name: "below_ntstatus_range", code: 0xBFFFFFFF, want: false},
		{name: "AVERROR_INVALIDDATA", code: 0xBEBBB1B7, want: false},
		{name: "above_ntstatus_range", code: 0xD0000000, want: false},
		{name: "AVERROR_EOF", code: 0xDFB9B0BB, want: false},
		{name: "AVERROR_EINVAL", code: 0xFFFFFFEA, want: false},
		{name: "exit_minus_one", code: 0xFFFFFFFF, want: false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := isWindowsNTStatusFailureCode(int(tc.code)); got != tc.want {
				t.Fatalf("isWindowsNTStatusFailureCode(0x%08X) = %v, want %v", tc.code, got, tc.want)
			}
		})
	}

	// Signed negative exit codes (e.g. -22 / -1) must also map cleanly to false.
	for _, signed := range []int{-22, -1} {
		if isWindowsNTStatusFailureCode(signed) {
			t.Fatalf("isWindowsNTStatusFailureCode(%d) = true, want false", signed)
		}
	}

	// Non-ExitError launch failures must still report CodecCouldNotRun=true, nil=false.
	if CodecCouldNotRun(nil) {
		t.Fatal("CodecCouldNotRun(nil) = true, want false")
	}
	missingErr := exec.Command(filepath.Join(t.TempDir(), "absent-ffmpeg.exe")).Run()
	if !CodecCouldNotRun(missingErr) {
		t.Fatalf("CodecCouldNotRun(missing executable) = false, want true (err=%v)", missingErr)
	}
}

func TestPrepareSpeechMonoPCMLiveASFWMAFailsAsInvalidAudioNotCodecUnavailable(t *testing.T) {
	ffmpeg := os.Getenv("NIMI_AUDIO_TEST_FFMPEG")
	ffprobe := os.Getenv("NIMI_AUDIO_TEST_FFPROBE")
	if ffmpeg == "" || ffprobe == "" {
		ffmpeg = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffmpeg.exe`
		ffprobe = `D:\DataNimi\dependencies\media-codec\ffmpeg-9.0.2-windows-amd64\bin\ffprobe.exe`
	}
	for _, p := range []string{ffmpeg, ffprobe} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("local managed ffmpeg absent (%s): %v", p, err)
		}
	}
	proc, err := New(ffmpeg, ffprobe)
	if err != nil {
		t.Fatal(err)
	}

	// Generate a tiny valid ASF/WMA audio file via managed ffmpeg.
	samples := make([]float32, 8000)
	for i := range samples {
		samples[i] = float32(0.35 * math.Sin(2*math.Pi*440*float64(i)/16000))
	}
	srcWAV := writeRateTestWAV(t, "tone-16k.wav", 16000, 1, samples)
	sampleWMA := filepath.Join(t.TempDir(), "sample.wma")
	encodeCmd := exec.Command(ffmpeg, "-nostdin", "-v", "error", "-y", "-i", srcWAV, "-c:a", "wmav2", "-b:a", "64k", "-f", "asf", sampleWMA)
	if out, err := encodeCmd.CombinedOutput(); err != nil {
		t.Fatalf("encode ASF/WMA sample with managed ffmpeg: %v (%s)", err, string(out))
	}

	// Probed as application/octet-stream, managed ffmpeg rejects the non-whitelisted
	// ASF container with a negative AVERROR exit code (e.g. -EINVAL = 0xFFFFFFEA).
	// That must classify as ErrInvalidAudio, NEVER ErrCodecUnavailable.
	_, err = proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       sampleWMA,
		MIMEType:   "application/octet-stream",
		MaxSeconds: 30,
	}, t.TempDir())
	if !errors.Is(err, ErrInvalidAudio) {
		t.Fatalf("PrepareSpeechMonoPCM(ASF/WMA, application/octet-stream) error = %v, want ErrInvalidAudio", err)
	}
	if errors.Is(err, ErrCodecUnavailable) {
		t.Fatalf("PrepareSpeechMonoPCM(ASF/WMA, application/octet-stream) erroneously wrapped ErrCodecUnavailable: %v", err)
	}
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("expected underlying *exec.ExitError from managed ffmpeg, got %v", err)
	}
	t.Logf("managed ffmpeg rejected ASF/WMA with exit code 0x%08X (classified as ErrInvalidAudio)", uint32(exitErr.ExitCode()))

	// Explicit audio/x-ms-wma MIME must also reject cleanly as ErrInvalidAudio.
	_, err = proc.PrepareSpeechMonoPCM(context.Background(), SpeechPCMInput{
		Path:       sampleWMA,
		MIMEType:   "audio/x-ms-wma",
		MaxSeconds: 30,
	}, t.TempDir())
	if !errors.Is(err, ErrInvalidAudio) {
		t.Fatalf("PrepareSpeechMonoPCM(ASF/WMA, audio/x-ms-wma) error = %v, want ErrInvalidAudio", err)
	}
	if errors.Is(err, ErrCodecUnavailable) {
		t.Fatalf("PrepareSpeechMonoPCM(ASF/WMA, audio/x-ms-wma) erroneously wrapped ErrCodecUnavailable: %v", err)
	}
}
