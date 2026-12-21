package entrypoint

import (
	"path/filepath"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/config"
	"github.com/nimiplatform/nimi/runtime/internal/devenv"
	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

// newProtectedRuntimeConfig is the platform-neutral product configuration for
// an OS-verified production Runtime. Platform files supply only their verified
// service root, durable Runtime identity, and canonical Realm authority.
func newProtectedRuntimeConfig(runtimeRoot, runtimeID, realmBaseURL string) config.Config {
	llama := engine.DefaultLlamaConfig()
	// The protected entry points already selected the official Realm or an
	// admitted development profile. Do not read relay overrides from the process.
	official, _ := devenv.ProfileFor("official")
	relayEnvironment := "production"
	if realmBaseURL != official.APIOrigin {
		relayEnvironment = "preview"
	}
	return config.Config{
		// Protected startup never opens these ordinary listeners. Config keeps
		// syntactically valid loopback values for shared service construction.
		ShutdownTimeout:    10 * time.Second,
		LocalStatePath:     filepath.Join(runtimeRoot, "local-state.json"),
		LocalModelsPath:    "",
		EngineLlamaEnabled: true,
		EngineLlamaVersion: llama.Version,
		EngineLlamaPort:    llama.Port,
		EngineSpeechPort:   8330,
		RuntimeID:          runtimeID,
		DataRootRef:        "",
		ManagedRoots:       config.ManagedRootsConfig{},
		LocalService: config.LocalServiceConfig{
			Enabled: true,
			Mode:    config.LocalServiceModeDesktopLocal,
		},
		SessionTTLMinSeconds:                 60,
		SessionTTLMaxSeconds:                 86_400,
		AIHTTPTimeoutSeconds:                 config.DefaultAIHTTPTimeoutSeconds,
		GlobalConcurrencyLimit:               8,
		PerAppConcurrencyLimit:               2,
		IdempotencyCapacity:                  10_000,
		AuditRingBufferSize:                  20_000,
		LocalAuditCapacity:                   5_000,
		LogLevel:                             "info",
		AuthJWTIssuer:                        realmBaseURL,
		AuthJWTAudience:                      "nimi-runtime",
		AuthJWTJWKSURL:                       realmBaseURL + "/api/auth/jwks",
		AuthJWTRevocationURL:                 realmBaseURL + "/api/auth/sessions/introspect",
		AccountRealmBaseURL:                  realmBaseURL,
		AIInputRelayEnvironment:              relayEnvironment,
		AccountRealmRealtimeURL:              protectedRealmRealtimeURL(realmBaseURL),
		Providers:                            map[string]config.RuntimeFileTarget{},
		SchedulingDiskDenialThresholdBytes:   500 * 1024 * 1024,
		SchedulingSlowdownRAMThresholdBytes:  2 * 1024 * 1024 * 1024,
		SchedulingSlowdownVRAMThresholdBytes: 1 * 1024 * 1024 * 1024,
		SchedulingSlowdownDiskThresholdBytes: 2 * 1024 * 1024 * 1024,
		SchedulingPreemptionOccupancyPercent: 75,
	}
}

func protectedRealmRealtimeURL(realmBaseURL string) string {
	if realmBaseURL == "http://127.0.0.1:3002" {
		return "http://127.0.0.1:3003"
	}
	return realmBaseURL
}
