package localservice

import (
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/engine"
)

func (s *Service) resolveSharedCUDADependencyStatus(consumerID string) engine.SharedAcceleratorDependencyStatus {
	return s.resolveSharedCUDADependencyStatusForID(cudaUserSpaceRuntimeDependencyID, consumerID)
}

func (s *Service) resolveSharedCUDADependencyStatusForID(dependencyID string, consumerID string) engine.SharedAcceleratorDependencyStatus {
	mgr := s.engineManagerOrNil()
	if mgr == nil {
		return engine.SharedAcceleratorDependencyStatus{
			DependencyID: strings.TrimSpace(dependencyID),
			ConsumerID:   strings.TrimSpace(consumerID),
			State:        engine.SharedAcceleratorDependencyUnsupported,
			Source:       "unavailable",
			Detail:       "runtime engine manager unavailable",
		}
	}
	return mgr.ResolveSharedAcceleratorDependency(strings.TrimSpace(dependencyID), strings.TrimSpace(consumerID))
}
