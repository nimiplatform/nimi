package runtimeagent

import (
	"github.com/nimiplatform/nimi/runtime/internal/authn"
	"github.com/nimiplatform/nimi/runtime/internal/services/runtimeartifact"
	"testing"
)

func TestGeneratedVoiceCleanupRequiresTheSelectorOwner(t *testing.T) {
	svc, agent, _, _ := prepareSharedLifeTest(t)
	selector := runtimeartifact.GeneratedVoiceArtifactSelector{AgentID: agent}
	if svc.AuthorizeGeneratedVoiceCleanup(t.Context(), selector) {
		t.Fatal("anonymous cleanup admitted")
	}
	if svc.AuthorizeGeneratedVoiceCleanup(authn.WithIdentity(t.Context(), &authn.Identity{SubjectUserID: "other"}), selector) {
		t.Fatal("foreign cleanup admitted")
	}
	if !svc.AuthorizeGeneratedVoiceCleanup(authn.WithIdentity(t.Context(), &authn.Identity{SubjectUserID: "user-1"}), selector) {
		t.Fatal("authenticated owner denied")
	}
}
