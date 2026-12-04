//go:build darwin && arm64

package sherpaworker

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOpenLibraryDarwinRejectsInvalidPackageLayouts(t *testing.T) {
	if _, err := OpenLibrary("relative/path"); KindOf(err) != ErrorKindLoad {
		t.Fatalf("relative path: got kind=%q err=%v, want load", KindOf(err), err)
	}
	emptyDir := t.TempDir()
	if _, err := OpenLibrary(emptyDir); KindOf(err) != ErrorKindLoad {
		t.Fatalf("missing dylibs: got kind=%q err=%v, want load", KindOf(err), err)
	}

	// Reject symlinks in place of regular managed dylibs.
	symDir := t.TempDir()
	realFile := filepath.Join(t.TempDir(), "real.bin")
	if err := os.WriteFile(realFile, []byte("not-a-dylib"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(realFile, filepath.Join(symDir, DarwinPairedORTLibraryName)); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(symDir, DarwinPrimaryLibraryName), []byte("not-a-dylib"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenLibrary(symDir); KindOf(err) != ErrorKindLoad {
		t.Fatalf("symlink dylib: got kind=%q err=%v, want load", KindOf(err), err)
	}

	// Reject invalid Mach-O payloads cleanly via dlopen error.
	corruptDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(corruptDir, DarwinPairedORTLibraryName), []byte("corrupt-ort"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(corruptDir, DarwinPrimaryLibraryName), []byte("corrupt-sherpa"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenLibrary(corruptDir); KindOf(err) != ErrorKindLoad {
		t.Fatalf("corrupt dylibs: got kind=%q err=%v, want load", KindOf(err), err)
	}
}

func requireDarwinSherpaLiveArchives(t *testing.T) (string, string) {
	t.Helper()
	sherpaArchive := strings.TrimSpace(os.Getenv("NIMI_LIVE_SHERPA_ARCHIVE_PATH"))
	if sherpaArchive == "" {
		t.Skip("live fixture env NIMI_LIVE_SHERPA_ARCHIVE_PATH is unset")
	}
	if _, err := os.Stat(sherpaArchive); err != nil {
		t.Skipf("live sherpa archive absent at %s: %v", sherpaArchive, err)
	}
	ortWheel := strings.TrimSpace(os.Getenv("NIMI_LIVE_ORT_WHEEL_PATH"))
	if ortWheel == "" {
		t.Skip("live fixture env NIMI_LIVE_ORT_WHEEL_PATH is unset")
	}
	if _, err := os.Stat(ortWheel); err != nil {
		t.Skipf("live ORT wheel absent at %s: %v", ortWheel, err)
	}
	return sherpaArchive, ortWheel
}

func extractDarwinSherpaDylibsForTest(t *testing.T, sherpaArchive, ortWheel string) string {
	t.Helper()
	dest := t.TempDir()

	f, err := os.Open(sherpaArchive)
	if err != nil {
		t.Fatalf("open sherpa archive: %v", err)
	}
	defer func() { _ = f.Close() }()

	tr := tar.NewReader(bzip2.NewReader(f))
	foundSherpa := false
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("read sherpa tar: %v", err)
		}
		if filepath.Base(hdr.Name) != DarwinPrimaryLibraryName {
			continue
		}
		out, err := os.OpenFile(filepath.Join(dest, DarwinPrimaryLibraryName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
		if err != nil {
			t.Fatalf("create %s: %v", DarwinPrimaryLibraryName, err)
		}
		if _, err := io.Copy(out, tr); err != nil {
			_ = out.Close()
			t.Fatalf("extract %s: %v", DarwinPrimaryLibraryName, err)
		}
		if err := out.Close(); err != nil {
			t.Fatalf("close %s: %v", DarwinPrimaryLibraryName, err)
		}
		foundSherpa = true
		break
	}
	if !foundSherpa {
		t.Fatalf("%s not found in %s", DarwinPrimaryLibraryName, sherpaArchive)
	}

	zr, err := zip.OpenReader(ortWheel)
	if err != nil {
		t.Fatalf("open ORT wheel: %v", err)
	}
	defer func() { _ = zr.Close() }()
	foundORT := false
	for _, file := range zr.File {
		if file.Name != "onnxruntime/capi/libonnxruntime.1.31.0.dylib" {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			t.Fatalf("open ORT wheel member: %v", err)
		}
		out, err := os.OpenFile(filepath.Join(dest, DarwinPairedORTLibraryName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o755)
		if err != nil {
			_ = rc.Close()
			t.Fatalf("create %s: %v", DarwinPairedORTLibraryName, err)
		}
		if _, err := io.Copy(out, rc); err != nil {
			_ = out.Close()
			_ = rc.Close()
			t.Fatalf("extract %s: %v", DarwinPairedORTLibraryName, err)
		}
		_ = rc.Close()
		if err := out.Close(); err != nil {
			t.Fatalf("close %s: %v", DarwinPairedORTLibraryName, err)
		}
		foundORT = true
		break
	}
	if !foundORT {
		t.Fatalf("libonnxruntime.1.31.0.dylib not found in %s", ortWheel)
	}
	return dest
}

func TestLiveSherpaDarwinDylibPuregoLoadAndWorkerPing(t *testing.T) {
	sherpaArchive, ortWheel := requireDarwinSherpaLiveArchives(t)
	pkgDir := extractDarwinSherpaDylibsForTest(t, sherpaArchive, ortWheel)

	lib, err := OpenLibrary(pkgDir)
	if err != nil {
		t.Fatalf("OpenLibrary(darwin/arm64) failed: %v", err)
	}
	defer func() {
		if closeErr := lib.Close(); closeErr != nil {
			t.Errorf("Close failed: %v", closeErr)
		}
	}()

	if lib.SherpaVersion() != PackageVersion {
		t.Fatalf("SherpaVersion = %q, want %q", lib.SherpaVersion(), PackageVersion)
	}
	if !strings.HasPrefix(lib.OnnxRuntimeVersion(), PairedORTVersion) {
		t.Fatalf("OnnxRuntimeVersion = %q, want prefix %q", lib.OnnxRuntimeVersion(), PairedORTVersion)
	}

	probeFile := filepath.Join(t.TempDir(), "中文测试_probe.txt")
	if err := os.WriteFile(probeFile, []byte("ok"), 0o600); err != nil {
		t.Fatal(err)
	}
	if !lib.FileExists(probeFile) {
		t.Fatalf("SherpaOnnxFileExists returned false for existing UTF-8 file %q", probeFile)
	}
	if lib.FileExists(filepath.Join(t.TempDir(), "does-not-exist.onnx")) {
		t.Fatal("SherpaOnnxFileExists returned true for absent file")
	}

	// Verify Go-boundary guards reject invalid provider and missing model paths cleanly.
	if _, err := lib.NewSpeakerEmbeddingExtractor(probeFile, 1, "coreml"); KindOf(err) != ErrorKindLoad {
		t.Fatalf("unadmitted provider: got kind=%q err=%v, want load", KindOf(err), err)
	}
	if _, err := lib.NewSpeakerEmbeddingExtractor(filepath.Join(t.TempDir(), "missing.onnx"), 1, "cpu"); KindOf(err) != ErrorKindLoad {
		t.Fatalf("missing model for embedder: got kind=%q err=%v, want load", KindOf(err), err)
	}
	if _, err := lib.NewOfflineSpeakerDiarizer(DiarizerConfig{
		SegmenterModelPath: filepath.Join(t.TempDir(), "missing-seg.onnx"),
		EncoderModelPath:   probeFile,
		Provider:           "cpu",
		NumThreads:         1,
	}); KindOf(err) != ErrorKindLoad {
		t.Fatalf("missing segmenter model for diarizer: got kind=%q err=%v, want load", KindOf(err), err)
	}

	// Verify full subprocess nimi sherpa-worker handshake, crash isolation, and self-healing on darwin/arm64.
	nimiBin := filepath.Join(t.TempDir(), "nimi")
	buildCmd := exec.Command("go", "build", "-buildvcs=false", "-o", nimiBin, "../../cmd/nimi")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("go build cmd/nimi: %v (%s)", err, string(out))
	}
	client := NewClient(ClientConfig{
		ExecutablePath:    nimiBin,
		CommandArgsPrefix: []string{"sherpa-worker"},
		StartupTimeout:    15 * time.Second,
	})
	defer func() {
		if closeErr := client.Close(); closeErr != nil {
			t.Errorf("client.Close: %v", closeErr)
		}
	}()
	info, err := client.Ping(context.Background(), pkgDir)
	if err != nil {
		t.Fatalf("live nimi sherpa-worker Ping failed: %v", err)
	}
	if info.SherpaVersion != PackageVersion || !strings.HasPrefix(info.OnnxRuntimeVersion, PairedORTVersion) {
		t.Fatalf("live Ping info = %+v, want sherpa=%s ort=%s", info, PackageVersion, PairedORTVersion)
	}

	// Passing a corrupt ONNX file aborts the child worker (uncaught Ort::Exception in C++);
	// Client must isolate the crash, report ErrorKindProcessCrash, and self-heal on next Ping.
	pcmPath := writeTestRawPCM(t, t.TempDir(), "sample.pcm", make([]float32, SampleRateHz))
	_, embedErr := client.Embed(context.Background(), pkgDir, EmbedRequest{
		ModelPath:   probeFile,
		ExpectedDim: 512,
		PCMPath:     pcmPath,
		RawPCM:      true,
		SampleRate:  SampleRateHz,
		SampleCount: SampleRateHz,
		NumThreads:  1,
	})
	if KindOf(embedErr) != ErrorKindProcessCrash {
		t.Fatalf("corrupt ONNX in worker: got kind=%q err=%v, want process_crash", KindOf(embedErr), embedErr)
	}
	infoAfterCrash, err := client.Ping(context.Background(), pkgDir)
	if err != nil {
		t.Fatalf("live nimi sherpa-worker failed to self-heal after C++ abort: %v", err)
	}
	if infoAfterCrash.SherpaVersion != PackageVersion {
		t.Fatalf("post-crash Ping info = %+v, want sherpa=%s", infoAfterCrash, PackageVersion)
	}
}
