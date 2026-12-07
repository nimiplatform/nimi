package localservice

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func TestRetiredEngineSelectionMatchesOnlyItsVerifiedOwnerPackage(t *testing.T) {
	root := t.TempDir()
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	const platform = "darwin/arm64"
	for _, tc := range []struct{ family, id, version, binary, reference, hashKey string }{
		{localEnvironmentFamilyNativeLlama, "llama.cpp.package", "b12648", "environments/llama/b12648/llama-server", "llama/b12648", "sha256"},
		{localEnvironmentFamilyNativeAudioCPP, "audio.cpp.package", "release-0.9.3@" + strings.Repeat("a", 40), "environments/audio-cpp/0.9.3/audiocpp_cli", "audio-cpp/0.9.3", "archive_sha256"},
	} {
		t.Run(tc.family, func(t *testing.T) {
			path := filepath.Join(root, filepath.FromSlash(tc.binary))
			digest := sha256HexForTest([]byte(tc.id))
			record := localEnvironmentSelectedSourceRecordState{
				DependencyFamily: tc.family, DependencyID: tc.id, Version: tc.version, SourceKind: localEnvironmentSourceManaged,
				CanonicalRoot: path, VerifiedArtifacts: []string{path}, Hashes: map[string]string{tc.hashKey: digest},
				EnvironmentKey: localEnvironmentNativeLlamaKey(tc.version, platform),
			}
			if tc.family == localEnvironmentFamilyNativeAudioCPP {
				record.CanonicalRoot = filepath.Dir(path)
				record.EnvironmentKey = localEnvironmentKey(tc.family, tc.id, "", platform, root)
			}
			row := engine.ManagedEnvironmentCheckResult{Kind: "engine_package", Reference: tc.reference, Locator: tc.binary, Status: "incompatible", Reason: "ENGINE_RELEASE_NOT_ADMITTED", EngineSHA256: digest}
			match := func(rows ...engine.ManagedEnvironmentCheckResult) bool {
				return productControlCheckSyncNativeEngineMaterial(record, rows, root) != nil
			}
			if !match(row) || match(row, row) {
				t.Fatal("expected exactly one matching retired owner")
			}
			if productControlCheckSyncEnvironmentMaterialSupportsRecord(record, []engine.ManagedEnvironmentCheckResult{row}, nil, root) {
				t.Fatal("retired material granted availability")
			}
			other := row
			other.Locator += ".other"
			if match(other) {
				t.Fatal("different file marked as retired")
			}
			other = row
			other.EngineSHA256 = ""
			if match(other) {
				t.Fatal("material without a verified digest matched")
			}
			record.EnvironmentKey = strings.Replace(record.EnvironmentKey, platform, "windows/amd64", 1)
			if match(row) {
				t.Fatal("selected source for another platform matched")
			}
		})
	}
}

func TestCheckSyncCurrentAudioSelectionRequiresExactBuild(t *testing.T) {
	root := t.TempDir()
	setLocalRuntimePlatformForTest(t, "darwin", "arm64")
	const platform = "darwin/arm64"
	dir := filepath.Join(root, "environments", "audio-cpp", engine.AudioCppPackageVersion)
	binary := filepath.Join(dir, engine.AudioCppCLIExecutableForPlatform(platform))
	digest := sha256HexForTest([]byte("current archive"))
	record := localEnvironmentSelectedSourceRecordState{
		DependencyFamily: localEnvironmentFamilyNativeAudioCPP, DependencyID: "audio.cpp.package", SourceKind: localEnvironmentSourceManaged,
		EnvironmentKey: localEnvironmentKey(localEnvironmentFamilyNativeAudioCPP, "audio.cpp.package", "", platform, root),
		Version:        engine.AudioCppSelectedSourceVersion, CanonicalRoot: dir, VerifiedArtifacts: []string{binary}, Hashes: map[string]string{"archive_sha256": digest},
	}
	material := []engine.ManagedEnvironmentCheckResult{{Kind: "engine_package", Reference: "audio-cpp/" + engine.AudioCppPackageVersion,
		Locator: "environments/audio-cpp/" + engine.AudioCppPackageVersion + "/audiocpp_cli", EngineSHA256: digest, Status: "available"}}
	if !productControlCheckSyncEnvironmentMaterialSupportsRecord(record, material, nil, root) {
		t.Fatal("the selected current audio.cpp build should be available")
	}
	record.Version = "release-" + engine.AudioCppPackageVersion + "@" + strings.Repeat("0", 40)
	if productControlCheckSyncEnvironmentMaterialSupportsRecord(record, material, nil, root) {
		t.Fatal("a different commit for the same audio.cpp version was accepted")
	}
}

func TestCheckSyncRetiredAudioSelectionRequiresMatchingArchive(t *testing.T) {
	platform := engine.PlatformString()
	identity, err := engine.AudioCppPackageForPlatform(platform)
	if err != nil {
		t.Skip("audio.cpp is not supported on this platform")
	}
	root := t.TempDir()
	roots := engine.ManagedRoots{Environments: filepath.Join(root, "environments"), Dependencies: filepath.Join(root, "dependencies")}
	manager, err := engine.NewManager(nil, roots, nil)
	if err != nil {
		t.Fatal(err)
	}
	const version = "0.9.3"
	directory := filepath.Join(roots.Environments, string(engine.EngineAudioCPP), version)
	if err := os.MkdirAll(directory, 0755); err != nil {
		t.Fatal(err)
	}
	hashes := make(map[string]string)
	for _, name := range identity.AdmittedFiles {
		if err := os.WriteFile(filepath.Join(directory, name), []byte(name), 0755); err != nil {
			t.Fatal(err)
		}
		hashes[name] = sha256HexForTest([]byte(name))
	}
	entry := &engine.RegistryEntry{
		Engine: engine.EngineAudioCPP, Version: version, Platform: platform, BinaryPath: filepath.Join(directory, identity.ExecutableName),
		AssetName: strings.Replace(identity.AssetName, engine.AudioCppPackageVersion, version, 1), AcceleratorPlane: identity.AcceleratorPlane,
		SHA256: sha256HexForTest([]byte("old archive")), BinarySHA256: hashes[identity.ExecutableName], AudioCppFileSHA256: hashes,
	}
	if err := manager.Registry().Put(entry); err != nil {
		t.Fatal(err)
	}
	service, err := NewWithProductControlDataRoot(slog.Default(), nil, filepath.Join(root, "core", "local-state.json"), 10, filepath.Join(root, "models"), root)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(service.Close)
	service.SetEngineManager(engine.NewServiceAdapter(manager))
	record := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID: "old-audio", SourceKind: localEnvironmentSourceManaged, DependencyFamily: localEnvironmentFamilyNativeAudioCPP, DependencyID: "audio.cpp.package",
		Version: "release-" + version + "@" + strings.Repeat("a", 40), EnvironmentKey: localEnvironmentKey(localEnvironmentFamilyNativeAudioCPP, "audio.cpp.package", "", platform, root),
		CanonicalRoot: directory, VerifiedArtifacts: []string{entry.BinaryPath}, Hashes: map[string]string{"archive_sha256": entry.SHA256}, LastVerifiedAt: nowISO(),
	})
	key := localEnvironmentSelectedSourceRecordKey(record)
	expect := func(status, reason string) {
		t.Helper()
		report := service.reconcileProductControlCheckSyncEnvironments(t.Context(), ProductControlCheckSyncInput{DataRoot: root})
		for _, row := range report.Resources {
			if row.Reference != nil && *row.Reference == record.RecordID {
				if row.Status != status || row.Reason != reason || service.localEnvironmentSelectedSources[key].RepairState != localEnvironmentRepairRequired {
					t.Fatalf("selection: got %+v, want %s/%s and repair required", row, status, reason)
				}
				return
			}
		}
		t.Fatalf("selected source missing from report: %+v", report)
	}
	service.localEnvironmentSelectedSources[key] = record
	expect("incompatible", "ENGINE_RELEASE_NOT_ADMITTED")
	expect("incompatible", "ENGINE_RELEASE_NOT_ADMITTED")
	if err := os.Remove(entry.BinaryPath); err != nil {
		t.Fatal(err)
	}
	expect("unavailable", "ENVIRONMENT_OWNER_ARTIFACT_UNAVAILABLE")
	expect("unavailable", "ENVIRONMENT_OWNER_ARTIFACT_UNAVAILABLE")
	if err := os.WriteFile(entry.BinaryPath, []byte(identity.ExecutableName), 0755); err != nil {
		t.Fatal(err)
	}
	expect("incompatible", "ENGINE_RELEASE_NOT_ADMITTED")
	record.Hashes = map[string]string{"archive_sha256": sha256HexForTest([]byte("different archive"))}
	service.localEnvironmentSelectedSources[key] = record
	expect("unavailable", "ENVIRONMENT_OWNER_MATERIAL_VERIFICATION_REQUIRED")
}

func checkSyncFixedDependencyFixtures(t *testing.T, root string) ([]localEnvironmentSelectedSourceRecordState, []engine.ManagedEnvironmentCheckResult) {
	t.Helper()
	codecRoot := filepath.Join(root, "dependencies", "media-codec", "fixture-codec")
	codec := engine.MediaCodecDependencyStatus{Version: "fixture-version", CanonicalRoot: codecRoot,
		VerifiedArtifacts: []string{filepath.Join(codecRoot, "ffmpeg.exe"), filepath.Join(codecRoot, "ffprobe.exe")}, Hashes: map[string]string{"ffmpeg.exe": "fixture-hash", "ffprobe.exe": "fixture-hash"}}
	espeakRoot := filepath.Join(root, "dependencies", "espeak-ng", engine.ESpeakNGDependencyVersion)
	espeak := engine.ESpeakNGDependencyStatus{
		DependencyID:      engine.ESpeakNGDependencyID,
		Version:           engine.ESpeakNGDependencyVersion,
		CanonicalRoot:     espeakRoot,
		LibraryPath:       filepath.Join(espeakRoot, "espeak-ng.dll"),
		DataPath:          filepath.Join(espeakRoot, "espeak-ng-data"),
		VerifiedArtifacts: []string{filepath.Join(espeakRoot, "espeak-ng.dll"), filepath.Join(espeakRoot, "espeak-ng-data", "phontab")},
		Hashes:            map[string]string{"espeak-ng.dll": "fixture-espeak-dll-hash", "espeak-ng-data/phontab": "fixture-phontab-hash"},
		SourceSHA256:      engine.ESpeakNGWheelSHA256,
		Detail:            "espeakng-loader fixture verified",
	}
	espeakRecordHashes := map[string]string{
		"archive_sha256":         engine.ESpeakNGWheelSHA256,
		"espeak-ng.dll":          "fixture-espeak-dll-hash",
		"espeak-ng-data/phontab": "fixture-phontab-hash",
	}
	sdRoot := filepath.Join(root, "environments", "managed-image-backends", "fixture-sd")
	sd := engine.ManagedImageBackendDependencyStatus{BackendName: "stablediffusion-ggml", PackageSource: "canonical_runtime_wrapper", PackageFormat: "direct_archive", LaunchMode: "runtime_wrapper",
		ReleaseTag: "fixture-release", SourceCommit: strings.Repeat("a", 40), ArchiveURL: "https://example.invalid/sd.zip", ArchiveSHA256: strings.Repeat("b", 64), CanonicalRoot: sdRoot, VerifiedArtifacts: []string{filepath.Join(sdRoot, "sd.exe")}}
	consumer := engine.TextDecisionConsumerID + ".cuda"
	wheel, err := engine.ResolvePythonTorchWheelDependencyIdentity(consumer)
	if err != nil {
		t.Fatal(err)
	}
	profile, err := engine.ResolvePythonDependencyProfileIdentity(engine.TextDecisionConsumerID, "windows/amd64", "cuda")
	if err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(root, "dependencies", "python-package-cache")
	records := []localEnvironmentSelectedSourceRecordState{
		{RecordID: "codec", DependencyFamily: localEnvironmentFamilyMediaCodec, DependencyID: engine.MediaCodecDependencyID, Version: codec.Version, CanonicalRoot: codecRoot,
			EnvironmentKey: localEnvironmentKey(localEnvironmentFamilyMediaCodec, engine.MediaCodecDependencyID, "", "windows/amd64", root), VerifiedArtifacts: codec.VerifiedArtifacts, Hashes: codec.Hashes, SelectedConsumers: []string{"media-codec"}, CompatibilityEvidence: []string{"ffmpeg_ffprobe_verified"}},
		{RecordID: "espeak", DependencyFamily: localEnvironmentFamilyESpeakNG, DependencyID: engine.ESpeakNGDependencyID, Version: espeak.Version, CanonicalRoot: espeakRoot,
			EnvironmentKey: localEnvironmentKey(localEnvironmentFamilyESpeakNG, engine.ESpeakNGDependencyID, "", "windows/amd64", root), VerifiedArtifacts: espeak.VerifiedArtifacts, Hashes: espeakRecordHashes, SelectedConsumers: []string{audioCppInflectTTSConsumerID}, CompatibilityEvidence: []string{espeak.Detail, "wheel=" + engine.ESpeakNGWheelName, "wheel_sha256=" + engine.ESpeakNGWheelSHA256}},
		{RecordID: "sd", DependencyFamily: localEnvironmentFamilyNativeSDCPP, DependencyID: "stable-diffusion.cpp.package", Version: sd.ReleaseTag, CanonicalRoot: sdRoot,
			EnvironmentKey: localEnvironmentKey(localEnvironmentFamilyNativeSDCPP, "stable-diffusion.cpp.package", "", "windows/amd64", root), VerifiedArtifacts: sd.VerifiedArtifacts, Hashes: map[string]string{"archive_sha256": sd.ArchiveSHA256}, SelectedConsumers: []string{"stable-diffusion.cpp.cuda"}, CompatibilityEvidence: []string{"package_source=canonical_runtime_wrapper"}},
		{RecordID: "torch", DependencyFamily: localEnvironmentFamilyPythonTorchWheel, DependencyID: localEnvironmentPythonTorchWheelDependencyID(wheel), Version: wheel.TorchVersion, CanonicalRoot: cache,
			EnvironmentKey: localEnvironmentPythonTorchWheelKey(wheel, "windows/amd64", root), VerifiedArtifacts: []string{cache}, Hashes: map[string]string{"wheel_lock_hash": wheel.WheelLockHash}, SelectedConsumers: []string{consumer},
			CompatibilityEvidence: []string{"wheel_index=" + strings.TrimPrefix(profile.PackageSource, "pypi=https://pypi.org/simple;pytorch="), "accelerator_plane=cuda", "cuda_abi=" + wheel.CUDAABI, "torch_version=" + wheel.TorchVersion, "import_probe=torch"}},
	}
	for i := range records {
		records[i].SourceKind = localEnvironmentSourceManaged
		records[i] = verifiedSelectedSourceRecordForTest(records[i])
		records[i].LastVerifiedAt = nowISO()
		if records[i].DependencyFamily == localEnvironmentFamilyPythonTorchWheel {
			records[i].SelectedConsumers = nil
		}
	}
	return records, []engine.ManagedEnvironmentCheckResult{
		{Kind: "media_codec", Reference: engine.MediaCodecDependencyID + "/" + codec.Version, Locator: "dependencies/media-codec/fixture-codec", Status: "unavailable", Reason: "MEDIA_CODEC_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", MediaCodec: &codec},
		{Kind: "espeak_ng", Reference: engine.ESpeakNGDependencyID + "/" + espeak.Version, Locator: "dependencies/espeak-ng/" + engine.ESpeakNGDependencyVersion, Status: "unavailable", Reason: "ESPEAK_NG_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", ESpeakNG: &espeak},
		{Kind: "managed_image_package", Reference: sd.BackendName + "/" + sd.ReleaseTag, Locator: "environments/managed-image-backends/fixture-sd", Status: "unavailable", Reason: "MANAGED_IMAGE_PACKAGE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", ImageBackend: &sd},
		{Kind: "python_profile", Reference: profile.ProfileDigest, Locator: "environments/python-profiles/" + profile.ProfileDigest, Status: "unavailable", Reason: "PYTHON_PROFILE_OWNER_MATERIAL_VERIFIED_SELECTION_REQUIRED", PythonProfile: &engine.PythonDependencyProfileManifest{ValidationConsumer: engine.TextDecisionConsumerID, Identity: profile}},
	}
}

func TestProductControlCheckSyncPreservesVerifiedFixedDependenciesAcrossRepeatAndRestart(t *testing.T) {
	formerRoot := filepath.Join(t.TempDir(), "former")
	records, _ := checkSyncFixedDependencyFixtures(t, formerRoot)
	statePath := filepath.Join(formerRoot, "accounts", "runtime", "local-state.json")
	s, err := NewWithProductControlDataRoot(slog.Default(), nil, statePath, 10, filepath.Join(formerRoot, "models"), formerRoot)
	if err != nil {
		t.Fatal(err)
	}
	for _, record := range records {
		if record.DependencyFamily == localEnvironmentFamilyPythonTorchWheel {
			if err := os.MkdirAll(record.CanonicalRoot, 0755); err != nil {
				t.Fatal(err)
			}
		} else {
			writeSelectedSourceLocalArtifactsForTest(t, record)
		}
		s.localEnvironmentSelectedSources[localEnvironmentSelectedSourceRecordKey(record)] = record
	}
	s.mu.Lock()
	err = s.persistStateLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	s.Close()
	root := filepath.Join(t.TempDir(), "current")
	if err := os.CopyFS(root, os.DirFS(formerRoot)); err != nil {
		t.Fatal(err)
	}
	_, material := checkSyncFixedDependencyFixtures(t, root)
	for cycle := 0; cycle < 2; cycle++ {
		s, err = NewWithProductControlDataRoot(slog.Default(), nil, filepath.Join(root, "accounts", "runtime", "local-state.json"), 10, filepath.Join(root, "models"), root)
		if err != nil {
			t.Fatal(err)
		}
		s.SetEngineManager(&checkSyncCUDAEngineManager{mockEngineManager: &mockEngineManager{}, material: material})
		for repeat := 0; repeat < 2; repeat++ {
			result := s.reconcileProductControlCheckSyncEnvironments(context.Background(), ProductControlCheckSyncInput{DataRoot: root, RootActivationID: "rootact_test"})
			for _, record := range records {
				available := false
				for _, row := range result.Resources {
					available = available || row.Reference != nil && *row.Reference == record.RecordID && row.Status == "available"
				}
				if !available {
					t.Fatalf("cycle %d repeat %d: %s demoted: %+v", cycle, repeat, record.RecordID, result.Resources)
				}
			}
		}
		s.Close()
	}
}

func TestProductControlCheckSyncFixedDependenciesRejectMismatchedCustody(t *testing.T) {
	root := t.TempDir()
	records, material := checkSyncFixedDependencyFixtures(t, root)
	for _, record := range records {
		t.Run(record.RecordID, func(t *testing.T) {
			if !productControlCheckSyncEnvironmentMaterialSupportsRecord(record, material, nil, root) {
				t.Fatal("matching owner evidence rejected")
			}
			if len(record.VerifiedArtifacts) > 1 {
				reordered := record
				reordered.VerifiedArtifacts = append([]string(nil), record.VerifiedArtifacts...)
				reordered.VerifiedArtifacts[0], reordered.VerifiedArtifacts[1] = reordered.VerifiedArtifacts[1], reordered.VerifiedArtifacts[0]
				if !productControlCheckSyncEnvironmentMaterialSupportsRecord(reordered, material, nil, root) {
					t.Fatal("same verified artifact set rejected after owner map iteration changed order")
				}
			}
			for name, mutate := range map[string]func(*localEnvironmentSelectedSourceRecordState){
				"root":    func(r *localEnvironmentSelectedSourceRecordState) { r.CanonicalRoot = filepath.Join(root, "foreign") },
				"version": func(r *localEnvironmentSelectedSourceRecordState) { r.Version = "wrong" },
				"hash": func(r *localEnvironmentSelectedSourceRecordState) {
					for k := range r.Hashes {
						r.Hashes[k] = "wrong"
					}
				},
				"artifact": func(r *localEnvironmentSelectedSourceRecordState) {
					r.VerifiedArtifacts = []string{filepath.Join(root, "foreign")}
				},
				"source": func(r *localEnvironmentSelectedSourceRecordState) { r.SourceKind = localEnvironmentSourceImported },
			} {
				t.Run(name, func(t *testing.T) {
					altered := record
					altered.Hashes = cloneStringMap(record.Hashes)
					mutate(&altered)
					if productControlCheckSyncEnvironmentMaterialSupportsRecord(altered, material, nil, root) {
						t.Fatal("mismatched selected source promoted")
					}
				})
			}
			if productControlCheckSyncEnvironmentMaterialSupportsRecord(record, nil, nil, root) {
				t.Fatal("absence of owner verification promoted")
			}
			failed := append([]engine.ManagedEnvironmentCheckResult(nil), material...)
			for i := range failed {
				failed[i].Reason = "OWNER_VERIFICATION_FAILED"
			}
			if productControlCheckSyncEnvironmentMaterialSupportsRecord(record, failed, nil, root) {
				t.Fatal("failed/static-only evidence promoted")
			}
			duplicated := append(append([]engine.ManagedEnvironmentCheckResult(nil), material...), material...)
			if productControlCheckSyncEnvironmentMaterialSupportsRecord(record, duplicated, nil, root) {
				t.Fatal("ambiguous evidence promoted")
			}
		})
	}
}

func TestCheckSyncReportsOnlyVerifiedSupersession(t *testing.T) {
	old := localEnvironmentDependencyJobState{EnvironmentKey: "python.venv|profile-a", DependencyFamily: localEnvironmentFamilyPythonVenv, DependencyID: "profile-a", ConsumerScope: "text.spacy.python", State: localEnvironmentStateFailed, CreatedAt: "2026-11-29T05:23:51Z", UpdatedAt: "2026-11-29T05:23:52Z"}
	next := old
	next.CreatedAt = "2026-11-29T06:12:41Z"
	next.UpdatedAt = "2026-11-29T06:12:50Z"
	next.State = localEnvironmentStateReadyManaged
	next.SourceKind = localEnvironmentSourceManaged
	next.CanonicalRoot = filepath.Join(t.TempDir(), "core", "engines", "profile-a")
	next.SelectedSourceRecordID = "ready-source"
	valid := localEnvironmentSelectedSourceRecordState{RecordID: next.SelectedSourceRecordID, SourceKind: next.SourceKind, CanonicalRoot: next.CanonicalRoot, EnvironmentKey: next.EnvironmentKey, DependencyFamily: next.DependencyFamily, DependencyID: next.DependencyID}
	verified := map[string]localEnvironmentSelectedSourceRecordState{valid.RecordID: valid}
	for _, tc := range []struct {
		name   string
		mutate func(*localEnvironmentDependencyJobState)
		want   bool
	}{
		{"later success", func(*localEnvironmentDependencyJobState) {}, true},
		{"other consumer", func(j *localEnvironmentDependencyJobState) { j.ConsumerScope = "other" }, false},
		{"other profile", func(j *localEnvironmentDependencyJobState) { j.EnvironmentKey = "other" }, false},
		{"unverified selection", func(j *localEnvironmentDependencyJobState) { j.SelectedSourceRecordID = "other" }, false},
		{"old success", func(j *localEnvironmentDependencyJobState) { j.CreatedAt = old.CreatedAt }, false},
		{"replaced root", func(j *localEnvironmentDependencyJobState) { j.CanonicalRoot = filepath.Join(t.TempDir(), "other") }, false},
		{"incomplete retry", func(j *localEnvironmentDependencyJobState) { j.State = localEnvironmentStateInstalling }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := next
			tc.mutate(&j)
			if got := verifiedEnvironmentJobSuccesses([]localEnvironmentDependencyJobState{old, j}, verified).supersede(old); got != tc.want {
				t.Fatalf("superseded=%v", got)
			}
		})
	}
	if verifiedEnvironmentJobSuccesses([]localEnvironmentDependencyJobState{next}, nil).supersede(old) {
		t.Fatal("unavailable material suppressed the current failure")
	}
	previous := localEnvironmentSelectedSourceRecordState{RecordID: "old", DependencyFamily: localEnvironmentFamilyNativeLlama, DependencyID: "llama.cpp.package", SourceKind: localEnvironmentSourceManaged, Version: "b12648", EnvironmentKey: localEnvironmentNativeLlamaKey("b12648", "darwin/arm64"), SelectedAt: old.CreatedAt, SelectedConsumers: []string{"llama.cpp.metal"}}
	active := previous
	active.RecordID = "new"
	active.Version = "b12823"
	active.EnvironmentKey = localEnvironmentNativeLlamaKey(active.Version, "darwin/arm64")
	active.SelectedAt = next.CreatedAt
	for _, tc := range []struct {
		name   string
		mutate func(*localEnvironmentSelectedSourceRecordState)
		want   bool
	}{
		{"current version", func(*localEnvironmentSelectedSourceRecordState) {}, true},
		{"different platform", func(r *localEnvironmentSelectedSourceRecordState) {
			r.EnvironmentKey = localEnvironmentNativeLlamaKey(r.Version, "windows/amd64")
		}, false},
		{"different consumer", func(r *localEnvironmentSelectedSourceRecordState) { r.SelectedConsumers = []string{"llama.cpp.cuda"} }, false},
		{"not later", func(r *localEnvironmentSelectedSourceRecordState) { r.SelectedAt = previous.SelectedAt }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := active
			tc.mutate(&r)
			if got := checkSyncLlamaSelectionSuperseded(previous, active.Version, map[string]localEnvironmentSelectedSourceRecordState{r.RecordID: r}); got != tc.want {
				t.Fatalf("superseded=%v", got)
			}
		})
	}
}
