package localservice

import "github.com/nimiplatform/nimi/runtime/internal/localexecution"

// Daemon injects the private process owners before they accept execution.
// Removal can then wait for actual Host exit, including resident mappings on
// platforms where an unlinked file would otherwise remain silently in use.
func (s *Service) SetModelAssetHostRetirers(hosts ...localexecution.ModelAssetHostRetirer) {
	s.modelAssetMutationMu.Lock()
	defer s.modelAssetMutationMu.Unlock()
	s.modelAssetHosts = append([]localexecution.ModelAssetHostRetirer(nil), hosts...)
	s.mu.Lock()
	s.residentMLXModel = nil
	for _, host := range hosts {
		if mlx, ok := host.(interface{ HasVerifiedResidentMLXModel(string, string) bool }); ok {
			s.residentMLXModel = mlx.HasVerifiedResidentMLXModel
		}
	}
	s.mu.Unlock()
	for _, host := range s.modelAssetHosts {
		host.SetModelAssetCleanupCallback(s.retryModelAssetCleanupObligations)
	}
}

// Called after a supervised process reports exit, outside its callback locks.
func (s *Service) RetryModelAssetCleanupAfterHostExit() { s.retryModelAssetCleanupObligations() }

type modelAssetVerificationInvalidator interface {
	InvalidateModelAssetVerification()
}

// invalidateHostModelAssetVerificationsLocked invalidates cached load-boundary
// verification tokens on registered Hosts whenever a managed ModelAsset
// mutation begins. Caller holds modelAssetMutationMu.
func (s *Service) invalidateHostModelAssetVerificationsLocked() {
	for _, host := range s.modelAssetHosts {
		if invalidator, ok := host.(modelAssetVerificationInvalidator); ok && invalidator != nil {
			invalidator.InvalidateModelAssetVerification()
		}
	}
}
