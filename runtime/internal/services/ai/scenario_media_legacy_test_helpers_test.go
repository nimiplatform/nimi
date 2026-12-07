package ai

import (
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	catalog "github.com/nimiplatform/nimi/runtime/internal/aicatalog"
	"github.com/nimiplatform/nimi/runtime/internal/nimillm"
)

const (
	adapterOpenAICompat     = nimillm.DialectOpenAIImages
	adapterBytedanceARKTask = nimillm.DialectVolcengineArkVideo
	adapterAlibabaNative    = nimillm.DialectDashScopeImages
	adapterGeminiOperation  = nimillm.DialectGeminiImages
	adapterDashScopeChatSTT = nimillm.DialectDashScopeASR
	adapterGeminiChatSTT    = nimillm.DialectGeminiTranscribe
	adapterMiniMaxTask      = nimillm.DialectMiniMaxVideo
	adapterGLMTask          = nimillm.DialectGLMAsyncVideo
	adapterGLMNative        = nimillm.DialectOpenAIImagesJSON
	adapterKlingTask        = nimillm.DialectKlingAsync
	adapterLumaTask         = nimillm.DialectLumaAgents
	adapterPikaTask         = nimillm.DialectPikaVideo
	adapterRunwayTask       = nimillm.DialectRunwayVideo
	adapterStabilityMusic   = nimillm.DialectStabilityAudio
	adapterSoundverseMusic  = nimillm.DialectSoundverseMusic
	adapterMubertMusic      = nimillm.DialectMubertMusic
	adapterLoudlyMusic      = nimillm.DialectLoudlyMusic
	adapterWorldLabsNative  = nimillm.DialectWorldLabsWorlds
)

func findProbeModelID(models []nimillm.ProbeModel, targetModelID string) (string, bool) {
	target := strings.TrimSpace(targetModelID)
	if target == "" || target != targetModelID {
		return "", false
	}
	for _, model := range models {
		if id := strings.TrimSpace(model.ModelID); id == target && id == model.ModelID {
			return id, true
		}
	}
	return "", false
}

func resolveConnectorTTSModelID(models []nimillm.ProbeModel, targetModelID string, providerType string, voiceCatalog *catalog.Resolver) (string, bool) {
	if resolved, ok := findProbeModelID(models, targetModelID); ok {
		return resolved, true
	}
	target := strings.TrimSpace(targetModelID)
	if target == "" || voiceCatalog == nil {
		return "", false
	}
	if _, err := voiceCatalog.ResolveModelEntry(strings.TrimSpace(providerType), target); err == nil {
		return target, true
	}
	return "", false
}

func supportsTTSCapability(capabilities []string) bool {
	for _, capability := range capabilities {
		normalized, err := aicapabilities.NormalizeCatalogCapability(capability)
		if err == nil && normalized == aicapabilities.AudioSynthesize {
			return true
		}
	}
	return false
}

func stringSliceToAny(values []string) []any {
	output := make([]any, 0, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			output = append(output, trimmed)
		}
	}
	if len(output) == 0 {
		return nil
	}
	return output
}
