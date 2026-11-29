package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

const (
	cmdTestUpstreamWinWheelPath = `D:\nimi-realm\nimi\.nimi\local\acceptance\2026-11-29-supervised-engines\upstream\onnxruntime-1.31.0-cp312-cp312-win_amd64.whl`
	cmdTestBasicPitchONNXPath   = `D:\DataNimi\models\resolved\model_01m43yr6j9hfc9dmnhg4qkq3aw\basic_pitch\saved_models\icassp_2022\nmp.onnx`
	cmdTestSileroVADONNXPath    = `D:\DataNimi\models\resolved\model_01m2k2399dypxtr4np7yd6d567\onnx\model.onnx`
	cmdTestWinORTDLLSHA256      = "aa7737cc5c987286f09f6f12304fa786ea697b11b4ca7ab59a027ff4ce343a9c" // pragma: allowlist secret -- public ORT 1.31.0 win_amd64 DLL checksum
)

func TestRunORTWorkerValidationErrors(t *testing.T) {
	if err := runORTWorker(nil); err == nil {
		t.Fatal("expected error when ort-worker subcommand is missing")
	}
	if err := runORTWorker([]string{"unknown"}); err == nil {
		t.Fatal("expected error for unsupported ort-worker subcommand")
	}
	if err := runORTWorker([]string{"serve"}); err == nil {
		t.Fatal("expected error when --library is missing")
	}
	if err := runORTWorker([]string{"serve", "--library", "C:\\x.dll", "extra"}); err == nil {
		t.Fatal("expected error for extra positional args")
	}
}

func TestLiveNimiBinaryORTWorkerServeBasicPitchAndSileroVAD(t *testing.T) {
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		t.Skip("Windows amd64 live nimi ort-worker binary test")
	}
	for _, p := range []string{cmdTestUpstreamWinWheelPath, cmdTestBasicPitchONNXPath, cmdTestSileroVADONNXPath} {
		if _, err := os.Stat(p); err != nil {
			t.Skipf("prerequisite missing (%s): %v", p, err)
		}
	}

	tmpDir := t.TempDir()
	dllPath := filepath.Join(tmpDir, "onnxruntime.dll")
	zr, err := zip.OpenReader(cmdTestUpstreamWinWheelPath)
	if err != nil {
		t.Fatalf("open wheel: %v", err)
	}
	defer func() { _ = zr.Close() }()
	extracted := false
	for _, f := range zr.File {
		if f.Name != "onnxruntime/capi/onnxruntime.dll" {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			t.Fatalf("open dll entry: %v", err)
		}
		out, err := os.OpenFile(dllPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err != nil {
			_ = rc.Close()
			t.Fatalf("create dll: %v", err)
		}
		h := sha256.New()
		_, copyErr := io.Copy(io.MultiWriter(out, h), rc)
		closeOut := out.Close()
		closeRC := rc.Close()
		if copyErr != nil || closeOut != nil || closeRC != nil {
			t.Fatalf("extract dll failed: copy=%v out=%v rc=%v", copyErr, closeOut, closeRC)
		}
		if got := hex.EncodeToString(h.Sum(nil)); got != cmdTestWinORTDLLSHA256 {
			t.Fatalf("extracted dll sha256=%s want=%s", got, cmdTestWinORTDLLSHA256)
		}
		extracted = true
		break
	}
	if !extracted {
		t.Fatal("onnxruntime.dll missing from wheel")
	}

	// Build the actual `nimi` binary and run `nimi ort-worker serve` over stdio.
	nimiBin := filepath.Join(tmpDir, "nimi.exe")
	buildCmd := exec.Command("go", "build", "-o", nimiBin, ".")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("go build nimi binary failed: %v\n%s", err, string(out))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	client, err := ortworker.StartClient(ctx, ortworker.ClientConfig{
		ExecutablePath:        nimiBin,
		LibraryPath:           dllPath,
		ExpectedLibrarySHA256: cmdTestWinORTDLLSHA256,
	})
	if err != nil {
		t.Fatalf("StartClient(nimi ort-worker serve): %v", err)
	}
	defer func() { _ = client.Close() }()

	probe, err := client.Probe(ctx)
	if err != nil {
		t.Fatalf("Probe: %v", err)
	}
	if probe.ORTVersion != ortworker.ExpectedORTVersion || probe.APIVersion != ortworker.ORTAPIVersion {
		t.Fatalf("unexpected probe result: %+v", probe)
	}

	// 1. Run Basic Pitch on the real nimi ort-worker binary.
	if _, err := client.Load(ctx, ortworker.LoadRequest{
		ModelPath:      cmdTestBasicPitchONNXPath,
		IntraOpThreads: 2,
		InterOpThreads: 1,
	}); err != nil {
		t.Fatalf("Load Basic Pitch: %v", err)
	}
	bpSamples := make([]float32, 43844)
	for i := range bpSamples {
		bpSamples[i] = float32(0.4 * math.Sin(2*math.Pi*440.0*float64(i)/22050.0))
	}
	bpIn, err := ortworker.Float32Tensor("serving_default_input_2:0", []int64{1, 43844, 1}, bpSamples)
	if err != nil {
		t.Fatal(err)
	}
	bpRes, err := client.Run(ctx, ortworker.RunRequest{
		Inputs:      []ortworker.TensorValue{bpIn},
		OutputNames: []string{"StatefulPartitionedCall:1", "StatefulPartitionedCall:2", "StatefulPartitionedCall:0"},
	})
	if err != nil {
		t.Fatalf("Run Basic Pitch: %v", err)
	}
	if len(bpRes.Outputs) != 3 {
		t.Fatalf("Basic Pitch outputs=%d want=3", len(bpRes.Outputs))
	}

	// 2. Switch to Silero VAD on the EXACT SAME real nimi ort-worker binary.
	if _, err := client.Load(ctx, ortworker.LoadRequest{
		ModelPath:      cmdTestSileroVADONNXPath,
		IntraOpThreads: 1,
		InterOpThreads: 1,
	}); err != nil {
		t.Fatalf("Load Silero VAD on same nimi binary: %v", err)
	}
	vadIn, err := ortworker.Float32Tensor("input", []int64{1, 512}, make([]float32, 512))
	if err != nil {
		t.Fatal(err)
	}
	vadState, err := ortworker.Float32Tensor("state", []int64{2, 1, 128}, make([]float32, 2*1*128))
	if err != nil {
		t.Fatal(err)
	}
	vadSR, err := ortworker.Int64Tensor("sr", []int64{}, []int64{16000})
	if err != nil {
		t.Fatal(err)
	}
	vadRes, err := client.Run(ctx, ortworker.RunRequest{
		Inputs:      []ortworker.TensorValue{vadIn, vadState, vadSR},
		OutputNames: []string{"output", "stateN"},
	})
	if err != nil {
		t.Fatalf("Run Silero VAD on same nimi binary: %v", err)
	}
	if len(vadRes.Outputs) != 2 {
		t.Fatalf("Silero VAD outputs=%d want=2", len(vadRes.Outputs))
	}
	if err := client.Close(); err != nil {
		t.Fatalf("Close nimi ort-worker: %v", err)
	}
}
