package connector

import (
	"slices"
	"strings"
)

func admitsOAuthProfile(id, provider string) bool {
	profile, ok := GeneratedProviderAuthProfiles[strings.ToLower(strings.TrimSpace(id))]
	return ok && slices.Contains(profile.AllowedProviders, strings.ToLower(strings.TrimSpace(provider)))
}
