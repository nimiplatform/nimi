package localservice

import (
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

const (
	cudaUserSpaceRuntimeDependencyID   = engine.NVIDIACUDAUserSpaceRuntimeDependencyID
	cuda13UserSpaceRuntimeDependencyID = engine.NVIDIACUDA13UserSpaceRuntimeDependencyID
	stableDiffusionCUDAConsumerID      = "stable-diffusion.cpp.cuda"
	audioCppCUDAConsumerID             = "audio.cpp.cuda"
	audioCppMetalConsumerID            = "audio.cpp.metal"
	audioCppVeVo2CPUConsumerID         = "audio.cpp.vevo2.cpu"
	audioCppQwen3TTSCUDAConsumerID     = "audio.cpp.qwen3-tts.cuda"
	audioCppInflectTTSConsumerID       = "audio.cpp.inflect-v2.tts"
)

func audioCppSelectedConsumers() []string {
	consumers := []string{audioCppCUDAConsumerID, audioCppQwen3TTSCUDAConsumerID}
	for _, registration := range capabilitydriver.AudioCppSpeechRegistrations() {
		consumers = append(consumers, registration.ConsumerID)
	}
	for _, registration := range capabilitydriver.AudioCppReferenceVoiceRegistrations() {
		consumers = append(consumers, registration.ConsumerID)
	}
	return normalizeStringSlice(consumers)
}

func audioCppNonCUDASelectedConsumers() []string {
	consumers := []string{audioCppVeVo2CPUConsumerID, audioCppMetalConsumerID, audioCppQwen3TTSCUDAConsumerID}
	for _, registration := range capabilitydriver.AudioCppSpeechRegistrations() {
		consumers = append(consumers, registration.ConsumerID)
	}
	for _, registration := range capabilitydriver.AudioCppReferenceVoiceRegistrations() {
		consumers = append(consumers, registration.ConsumerID)
	}
	return normalizeStringSlice(consumers)
}

func audioCppConsumerIDKnown(consumer string) bool {
	consumer = strings.TrimSpace(consumer)
	if consumer == audioCppVeVo2CPUConsumerID || consumer == audioCppMetalConsumerID {
		return true
	}
	for _, candidate := range audioCppSelectedConsumers() {
		if candidate == consumer {
			return true
		}
	}
	return false
}

func normalizeLocalRuntimeDependencyID(raw string) string {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return cudaUserSpaceRuntimeDependencyID
	}
	return engine.NormalizeSharedAcceleratorDependencyID(trimmed)
}

func audioCppPlatformUsesCUDA(platform string) bool {
	identity, err := engine.AudioCppPackageForPlatform(strings.TrimSpace(platform))
	if err != nil {
		return false
	}
	return strings.Contains(strings.ToLower(strings.TrimSpace(identity.AcceleratorPlane)), "cuda")
}

func audioCppSelectedConsumersForPlatform(platform string) []string {
	identity, err := engine.AudioCppPackageForPlatform(strings.TrimSpace(platform))
	if err != nil {
		return nil
	}
	if strings.Contains(strings.ToLower(strings.TrimSpace(identity.AcceleratorPlane)), "cuda") {
		return audioCppSelectedConsumers()
	}
	return audioCppNonCUDASelectedConsumers()
}
