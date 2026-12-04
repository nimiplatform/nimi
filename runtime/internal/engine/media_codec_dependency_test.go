package engine

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/audiomedia"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/videomedia"
)

func TestMediaCodecRequiresLivePrivateState(t *testing.T) {
	manager := &Manager{fixedService: true}
	if _, err := manager.EnsureMediaCodecDependency(context.Background()); !errors.Is(err, ErrEngineManagerStopped) {
		t.Fatalf("preparing a codec without service custody: %v", err)
	}
	if _, _, err := manager.ResolveMediaCodecDependency(context.Background()); !errors.Is(err, ErrEngineManagerStopped) {
		t.Fatalf("probing a codec without service custody: %v", err)
	}
}

func TestMediaCodecPinsAndIncompleteArchives(t *testing.T) {
	for _, tuple := range [][2]string{{"windows", "amd64"}, {"darwin", "arm64"}} {
		spec, err := mediaCodecSpecFor(tuple[0], tuple[1])
		if err != nil || len(spec.hashes) != 2 || len(spec.archives) == 0 {
			t.Fatalf("missing tuple: %v %v", spec, err)
		}
		for _, archive := range spec.archives {
			if len(archive.sha256) != 64 || archive.bytes <= 0 {
				t.Fatal("unbound archive")
			}
		}
	}
	if MediaCodecSupported("linux", "amd64") {
		t.Fatal("unsupported platform admitted")
	}
	file := filepath.Join(t.TempDir(), "incomplete.zip")
	f, err := os.Create(file)
	if err != nil {
		t.Fatal(err)
	}
	writer := zip.NewWriter(f)
	entry, err := writer.Create("ffmpeg")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte("incomplete")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if err := extractMediaCodecArchive(file, t.TempDir(), map[string]string{"ffmpeg": "bin/ffmpeg", "ffprobe": "bin/ffprobe"}); err == nil {
		t.Fatal("partial supply accepted")
	}
}

func TestMediaCodecHotPathAvoidsPerCallRehashAndRejectsTampering(t *testing.T) {
	root := t.TempDir()
	binDir := filepath.Join(root, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	ffmpegBytes := []byte("managed-ffmpeg-binary-fixture")
	ffprobeBytes := []byte("managed-ffprobe-binary-fixture")
	ffmpegPath := filepath.Join(binDir, "ffmpeg")
	ffprobePath := filepath.Join(binDir, "ffprobe")
	if err := os.WriteFile(ffmpegPath, ffmpegBytes, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ffprobePath, ffprobeBytes, 0o755); err != nil {
		t.Fatal(err)
	}
	ffmpegSum := sha256.Sum256(ffmpegBytes)
	ffprobeSum := sha256.Sum256(ffprobeBytes)
	ffmpegHash := hex.EncodeToString(ffmpegSum[:])
	ffprobeHash := hex.EncodeToString(ffprobeSum[:])

	spec := mediaCodecSpec{
		version:   "test-codec",
		directory: "test-codec",
		hashes: map[string]string{
			"bin/ffmpeg":  ffmpegHash,
			"bin/ffprobe": ffprobeHash,
		},
	}

	var cache mediaCodecHotCache
	statusHashes := 0
	hashFile := func(path string) (string, error) {
		statusHashes++
		return sha256File(path)
	}
	// First hot check hashes once; repeated hot checks reuse file-identity proofs (0 rehashes).
	if _, err := verifyHotMediaCodecStatusWithHasher(root, spec, &cache, hashFile); err != nil {
		t.Fatalf("cold hot status: %v", err)
	}
	if statusHashes != 2 {
		t.Fatalf("cold hot status hashes = %d, want 2", statusHashes)
	}
	for range 3 {
		if _, err := verifyHotMediaCodecStatusWithHasher(root, spec, &cache, hashFile); err != nil {
			t.Fatalf("warm hot status: %v", err)
		}
	}
	if statusHashes != 2 {
		t.Fatalf("warm hot status hashes = %d, want 2 (0 per-call rehash)", statusHashes)
	}

	// Audio execution calls reuse the verified ffmpeg proof without per-call SHA-256 rehashing.
	plan := &capabilitydriver.MediaCodecInvocationPlan{
		SelectedSourceRecordID: "source-test-codec",
		CanonicalRoot:          root,
		Version:                spec.version,
		FFmpegPath:             ffmpegPath,
		FFprobePath:            ffprobePath,
		FFmpegSHA256:           ffmpegHash,
		FFprobeSHA256:          ffprobeHash,
	}
	audioHashes := 0
	hashAudio := func(ctx context.Context, path string) (string, error) {
		audioHashes++
		return hashInvocationContentFileContext(ctx, path)
	}
	for range 4 {
		if _, err := verifyCapturedMediaCodecProcessorWithHasher(context.Background(), plan, &cache, hashAudio); err != nil {
			t.Fatalf("warm captured media codec processor: %v", err)
		}
	}
	if audioHashes != 0 {
		t.Fatalf("warm audio calls hashed ffmpeg %d times, want 0", audioHashes)
	}

	// Tampering with ffmpeg on disk changes its file identity and fails closed.
	if err := os.WriteFile(ffmpegPath, []byte("tampered"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyCapturedMediaCodecProcessorWithHasher(context.Background(), plan, &cache, hashAudio); err == nil {
		t.Fatal("tampered ffmpeg accepted on audio hot path")
	}
	if audioHashes != 1 {
		t.Fatalf("tampered ffmpeg hash count = %d, want 1", audioHashes)
	}
	if _, err := verifyHotMediaCodecStatusWithHasher(root, spec, &cache, hashFile); err == nil {
		t.Fatal("tampered ffmpeg accepted by hot status check")
	}
}

// Explicit network test. All downloads and outputs belong to this test root.
func TestMediaCodecCleanAcquisition(t *testing.T) {
	if os.Getenv("NIMI_TEST_MEDIA_CODEC_DOWNLOAD") != "1" {
		t.Skip("explicit network materialization")
	}
	root := t.TempDir()
	manager, err := NewManager(testLogger(), ManagedRoots{Environments: filepath.Join(root, "environments"), Dependencies: filepath.Join(root, "dependencies")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := manager.ResolveMediaCodecDependency(context.Background()); err == nil {
		t.Fatal("read-only resolution invented supply")
	}
	supply, err := manager.EnsureMediaCodecDependency(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(supply.VerifiedArtifacts) != 2 {
		t.Fatal(supply)
	}
	spec, err := mediaCodecSpecFor(currentGOOS(), currentGOARCH())
	if err != nil {
		t.Fatal(err)
	}
	for _, archive := range spec.archives {
		info, err := os.Stat(filepath.Join(root, "dependencies", "release-archives", archive.sha256))
		if err != nil || info.Size() != archive.bytes {
			t.Fatalf("pinned codec archive was not published for reuse: %v", err)
		}
	}
	ffmpeg, probe, err := manager.ResolveMediaCodecDependency(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := videomedia.VerifyCodecRuns(context.Background(), ffmpeg, probe); err != nil {
		t.Fatal(err)
	}
	processor, err := audiomedia.New(ffmpeg, probe)
	if err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(root, "source.mp3")
	command := exec.CommandContext(context.Background(), ffmpeg, "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=0.1", "-c:a", "libmp3lame", source)
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("fixture encode: %v %s", err, output)
	}
	output, err := processor.Prepare(context.Background(), audiomedia.Input{Path: source, MIMEType: "audio/mpeg"}, root)
	if err != nil {
		t.Fatal(err)
	}
	if output.Facts.FrameCount == 0 || output.Facts.SampleRateHz != 44100 {
		t.Fatal(output.Facts)
	}
	if _, err := os.Stat(filepath.Join(supply.CanonicalRoot, "LICENSE.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ffmpeg, []byte("damaged"), 0755); err != nil {
		t.Fatal(err)
	}
	if _, _, err := manager.ResolveMediaCodecDependency(context.Background()); err == nil {
		t.Fatal("damaged supply accepted")
	}
}
