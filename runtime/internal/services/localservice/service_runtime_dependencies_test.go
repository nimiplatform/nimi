package localservice

import (
	"path/filepath"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func TestAudioCppNonCUDAPlatformDependencySelection(t *testing.T) {
	if audioCppPlatformUsesCUDA("darwin/arm64") {
		t.Fatal("expected darwin/arm64 audio.cpp platform not to require CUDA")
	}
	if !audioCppPlatformUsesCUDA("windows/amd64") {
		t.Fatal("expected windows/amd64 audio.cpp platform to require CUDA")
	}

	macConsumers := audioCppSelectedConsumersForPlatform("darwin/arm64")
	if !stringSliceContains(macConsumers, audioCppMetalConsumerID) {
		t.Fatalf("darwin/arm64 consumers missing metal consumer: %v", macConsumers)
	}
	if !stringSliceContains(macConsumers, audioCppVeVo2CPUConsumerID) {
		t.Fatalf("darwin/arm64 consumers missing VeVo2 CPU consumer: %v", macConsumers)
	}
	if !stringSliceContains(macConsumers, audioCppQwen3TTSCUDAConsumerID) {
		t.Fatalf("darwin/arm64 consumers missing Qwen3-TTS audio.cpp consumer: %v", macConsumers)
	}
	if stringSliceContains(macConsumers, audioCppCUDAConsumerID) {
		t.Fatalf("darwin/arm64 consumers must not advertise CUDA music consumer: %v", macConsumers)
	}
	for _, registration := range capabilitydriver.AudioCppSpeechRegistrations() {
		if !stringSliceContains(macConsumers, registration.ConsumerID) {
			t.Fatalf("darwin/arm64 consumers missing speech registration %q: %v", registration.ConsumerID, macConsumers)
		}
	}

	svc := newLocalEnvironmentTestService(t)
	defer svc.Close()
	manager := &mockEngineManager{}
	svc.SetEngineManager(manager)

	profile := localEnvironmentAppleSilicon128GBProfile()
	root := filepath.Join(t.TempDir(), "audio-cpp-mac")
	record := verifiedSelectedSourceRecordForTest(localEnvironmentSelectedSourceRecordState{
		RecordID:          "mac-audio-cpp-ready",
		EnvironmentKey:    localEnvironmentFamilyNativeAudioCPP + "|audio.cpp.package|darwin/arm64",
		DependencyFamily:  localEnvironmentFamilyNativeAudioCPP,
		DependencyID:      "audio.cpp.package",
		CanonicalRoot:     root,
		Version:           engine.AudioCppSelectedSourceVersion,
		VerifiedArtifacts: []string{engine.AudioCppCLIExecutableForPlatform("darwin/arm64")},
		SelectedConsumers: macConsumers,
	})
	writeSelectedSourceLocalArtifactsForTest(t, record)
	svc.upsertLocalEnvironmentSelectedSourceRecord(record)

	// 1. MiniMaxMusic3 on Apple Silicon uses Metal consumer with NO CUDA13 dependency.
	musicIdentity := (&capabilitydriver.Identity{
		ImplementationID: capabilitydriver.MiniMaxMusic3ImplementationID,
		DriverID:         capabilitydriver.MiniMaxMusic3DriverID,
		DriverDialect:    capabilitydriver.MiniMaxMusic3DriverDialect,
	}).Proto()
	musicSources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithProfile(
		capabilitydriver.MiniMaxMusic3CapabilityContract,
		nil,
		musicIdentity,
		profile,
	)
	if err != nil {
		t.Fatalf("macOS MiniMaxMusic3 dependency selection failed: %v", err)
	}
	if len(musicSources) != 1 || musicSources[0].DependencyFamily != localEnvironmentFamilyNativeAudioCPP || musicSources[0].ConsumerScope != audioCppMetalConsumerID {
		t.Fatalf("unexpected macOS MiniMaxMusic3 sources: %+v", musicSources)
	}

	// 2. Qwen3-TTS audio.cpp on Apple Silicon succeeds with NO CUDA13 dependency.
	qwenIdentity := (&capabilitydriver.Identity{
		ImplementationID: capabilitydriver.Qwen3TTSAudioCppImplementationID,
		DriverID:         capabilitydriver.Qwen3TTSAudioCppDriverID,
		DriverDialect:    capabilitydriver.Qwen3TTSAudioCppDriverDialect,
	}).Proto()
	qwenSources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithProfile(
		capabilitydriver.AudioSynthesizeContract,
		nil,
		qwenIdentity,
		profile,
	)
	if err != nil {
		t.Fatalf("macOS Qwen3-TTS audio.cpp dependency selection failed: %v", err)
	}
	if len(qwenSources) != 1 || qwenSources[0].DependencyFamily != localEnvironmentFamilyNativeAudioCPP || qwenSources[0].ConsumerScope != audioCppQwen3TTSCUDAConsumerID {
		t.Fatalf("unexpected macOS Qwen3-TTS sources: %+v", qwenSources)
	}

	// 3. Registered audio.cpp speech (TTS/ASR) route on Apple Silicon succeeds with NO CUDA13/eSpeak-ng dependency.
	speechRegs := capabilitydriver.AudioCppSpeechRegistrations()
	if len(speechRegs) == 0 {
		t.Fatal("expected at least one audio.cpp speech registration")
	}
	reg := speechRegs[0]
	speechSources, err := svc.resolveSelectedLocalExecutionDependencySourcesWithProfile(
		reg.CapabilityContract,
		nil,
		reg.Identity.Proto(),
		profile,
	)
	if err != nil {
		t.Fatalf("macOS audio.cpp speech dependency selection (%s) failed: %v", reg.ConsumerID, err)
	}
	if len(speechSources) != 1 || speechSources[0].DependencyFamily != localEnvironmentFamilyNativeAudioCPP || speechSources[0].ConsumerScope != reg.ConsumerID {
		t.Fatalf("unexpected macOS speech sources: %+v", speechSources)
	}
}
