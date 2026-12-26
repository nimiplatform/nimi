package engine

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

func TestGNMTrackProfileIsolatedFromHead(t *testing.T) {
	track, err := ResolvePythonDependencyProfileIdentity(GNMTrackConsumerID, "windows/amd64", "cuda")
	if err != nil {
		t.Fatal(err)
	}
	if track.TorchVersion == "" || track.CUDAABI != "cu130" || track.TorchWheelLockHash == "" || track.DriverProtocol != capabilitydriver.GNMTrackProtocol {
		t.Fatalf("incomplete CUDA profile: %+v", track)
	}
	for _, platform := range []struct{ host, device string }{{"windows/amd64", "cpu"}, {"darwin/arm64", "cpu"}, {"linux/amd64", "cuda"}} {
		if _, err := ResolvePythonDependencyProfileIdentity(GNMTrackConsumerID, platform.host, platform.device); err == nil {
			t.Fatalf("admitted unsupported %v", platform)
		}
	}
	for _, consumer := range []string{GNMTrackConsumerID, GNMHeadConsumerID} {
		files, err := visionDriverStaticFiles(consumer)
		if err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for _, file := range files {
			if seen[file.RelativePath] {
				t.Fatalf("duplicate %s file %s", consumer, file.RelativePath)
			}
			seen[file.RelativePath] = true
		}
		if !seen["detector.py"] || !seen["gnm/prediction/__init__.py"] || !seen["LICENSE"] {
			t.Fatal("missing shared GNM files")
		}
		for _, file := range []string{"track.py", "video.py", "motion.py", "solver.py", "face_torch.py", "MFM-LICENSE", "gnm/prediction/predictors/trackers/landmark_tracker.py"} {
			if seen[file] != (consumer == GNMTrackConsumerID) {
				t.Fatalf("wrong ownership for %s in %s", file, consumer)
			}
		}
		for _, file := range []string{"worker.py", "rig.py", "gnm/prediction/fitter/optimizer.py", "gnm/prediction/fitter/losses/face_losses.py"} {
			if seen[file] != (consumer == GNMHeadConsumerID) {
				t.Fatalf("wrong ownership for %s in %s", file, consumer)
			}
		}
	}
	root := t.TempDir()
	if err := gnmTrackDXC(root, false); err == nil {
		t.Fatal("missing WebGPU shader compiler accepted")
	}
	path := filepath.Join(root, "Lib", "site-packages", "ai_edge_litert", "dxcompiler.dll")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := gnmTrackDXC(root, false); err == nil {
		t.Fatal("unverified WebGPU compiler accepted")
	}
}

func TestGNMTrackTimelineAndInvalidObservations(t *testing.T) {
	weights := strings.Repeat("0,", 67) + "1"
	tracked := `{"pts":30720,"status":"tracked","weights":[` + weights + `],"headRotVec":[-0.2,0,0],"leftEyeRotVec":[0,0,0],"rightEyeRotVec":[0,0,0]}`
	valid := `{"version":1,"timeBase":{"num":1,"den":10240},"durationTicks":3072,"frames":[` + tracked + `,{"pts":31488,"status":"untracked"},` + strings.Replace(tracked, "30720", "32768", 1) + `]}`
	result, err := decodeGNMTrack([]byte(valid))
	if err != nil || result.FrameCount != 3 || result.TrackedCount != 2 || result.DurationMs != 300 || !bytes.Equal(result.JSON, []byte(valid)) {
		t.Fatalf("timebase or counts lost: %v %+v", err, result)
	}
	for name, replacement := range map[string][2]string{
		"timestamp removed":      {`"pts":30720,`, ""},
		"duplicate timestamp":    {"31488", "30720"},
		"negative interval":      {"31488", "29999"},
		"invalid denominator":    {"10240", "0"},
		"missing final duration": {`"durationTicks":3072`, `"durationTicks":2048`},
		"unknown status":         {`"untracked"`, `"unknown"`},
		"invented neutral pose":  {`"untracked"`, `"untracked","headRotVec":[0,0,0]`},
		"null measurements":      {`"untracked"`, `"untracked","weights":null`},
		"missing eye":            {`,"leftEyeRotVec":[0,0,0]`, ""},
		"wrong channel count":    {weights, "0,1"},
		"out of range":           {weights, weights + ".1"},
		"null element":           {`[-0.2,0,0]`, `[null,0,0]`},
		"rotation overflow":      {`[-0.2,0,0]`, `[1e999,0,0]`},
		"extra property":         {`"version":1`, `"version":1,"provider":"x"`},
		"no tracked frame":       {tracked, `{"pts":30720,"status":"untracked"}`},
	} {
		t.Run(name, func(t *testing.T) {
			bad := strings.Replace(valid, replacement[0], replacement[1], 1)
			if name == "no tracked frame" {
				bad = strings.Replace(bad, strings.Replace(tracked, "30720", "32768", 1), `{"pts":32768,"status":"untracked"}`, 1)
			}
			if _, err := decodeGNMTrack([]byte(bad)); err == nil {
				t.Fatal("malformed observation accepted")
			}
		})
	}
	if _, err := decodeGNMTrack([]byte(valid + "{}")); err == nil {
		t.Fatal("trailing JSON accepted")
	}
	path := filepath.Join(t.TempDir(), "motion.json")
	if err := os.WriteFile(path, []byte(valid), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(path, capabilitydriver.GNMTrackMaxJSONBytes+1); err != nil {
		t.Fatal(err)
	}
	if _, err := readGNMOutput(path, capabilitydriver.GNMTrackMaxJSONBytes); err == nil {
		t.Fatal("oversize response accepted")
	}
}
