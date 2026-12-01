package localservice

func (s *Service) engineManagerOrNil() EngineManager {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.engineMgr
}
