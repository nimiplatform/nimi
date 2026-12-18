package app

import (
	"errors"
	"testing"

	"github.com/nimiplatform/nimi/runtime/internal/localappop"
)

func TestFormalDisplayOperationCoverage(t *testing.T) {
	b := localappop.SnapshotBinding{LaunchCorrelation: [32]byte{1}, RegistrationHandle: "receiver", RegisteredAppSubject: "subject", SourceGeneration: 1, DeclarationGeneration: 1, AccountID: "account", AccountGeneration: 1, RuntimeGeneration: 1}
	for _, tc := range []struct {
		domain    string
		operation localappop.Ingress
		allowed   bool
	}{
		{"agent.embodiment", localappop.IngressAgentDisplayReceive, true},
		{"agent.embodiment", localappop.IngressAgentDisplayRequest, false},
		{"agent.embodiment", localappop.IngressAgentReferenceList, false},
		{"agent.embodiment", localappop.IngressConversationTurnSend, false},
		{"agent.embodiment", localappop.IngressConversationArtifactRead, false},
		{"agent.embodiment", localappop.IngressAgentPresentationSnapshotGet, false},
		{"agent.embodiment", localappop.IngressAgentPresentationCommit, false},
		{"agent.embodiment", localappop.IngressAgentMemoryInspect, false},
		{"agent.local", localappop.IngressAgentDisplayRequest, true},
		{"agent.local", localappop.IngressAgentDisplayReceive, false},
	} {
		snapshot, err := localappop.NewEffectiveAppAccessSnapshot(b, []string{tc.domain})
		if err != nil {
			t.Fatal(err)
		}
		admitted, err := localappop.Admit(localappop.AdmissionInput{Ingress: tc.operation, Snapshot: snapshot, Current: localappop.CurrentBinding(b)})
		if !tc.allowed {
			if !errors.Is(err, localappop.ErrDomainUncovered) {
				t.Fatalf("unexpected admission %v %v: %v", tc.domain, tc.operation, err)
			}
			continue
		}
		capability, supported := appOperationCapability(admitted)
		if err != nil || !supported || capability != tc.domain {
			t.Fatalf("unavailable %v %v: %v", tc.domain, tc.operation, err)
		}
	}
}
