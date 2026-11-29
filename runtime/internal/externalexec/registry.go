package externalexec

import (
	"fmt"
	"sync"
)

// Registry maps AdapterKind values to their narrow responsibility-scoped
// ExternalExecutor implementations (EndpointInspector, TextEmbedExecutor, and
// MediaJobExecutor). Instances are constructor-injected without global state.
type Registry struct {
	mu         sync.RWMutex
	inspectors map[AdapterKind]EndpointInspector
	textEmbed  map[AdapterKind]TextEmbedExecutor
	mediaJobs  map[AdapterKind]MediaJobExecutor
}

// NewRegistry creates an empty adapter registry.
func NewRegistry() *Registry {
	return &Registry{
		inspectors: make(map[AdapterKind]EndpointInspector),
		textEmbed:  make(map[AdapterKind]TextEmbedExecutor),
		mediaJobs:  make(map[AdapterKind]MediaJobExecutor),
	}
}

// RegisterInspector registers an EndpointInspector for its declared Kind.
func (r *Registry) RegisterInspector(inspector EndpointInspector) error {
	if r == nil {
		return fmt.Errorf("register inspector: registry is nil")
	}
	if inspector == nil {
		return fmt.Errorf("register inspector: inspector is nil")
	}
	kind := inspector.Kind()
	if !kind.Valid() {
		return fmt.Errorf("register inspector: invalid adapter kind %q", kind)
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.inspectors[kind]; exists {
		return fmt.Errorf("register inspector: adapter %q already registered", kind)
	}
	r.inspectors[kind] = inspector
	return nil
}

// RegisterTextEmbed registers a TextEmbedExecutor for the given AdapterKind.
func (r *Registry) RegisterTextEmbed(kind AdapterKind, executor TextEmbedExecutor) error {
	if r == nil {
		return fmt.Errorf("register text/embed executor: registry is nil")
	}
	if !kind.Valid() {
		return fmt.Errorf("register text/embed executor: invalid adapter kind %q", kind)
	}
	if executor == nil {
		return fmt.Errorf("register text/embed executor: executor is nil")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.textEmbed[kind]; exists {
		return fmt.Errorf("register text/embed executor: adapter %q already registered", kind)
	}
	r.textEmbed[kind] = executor
	return nil
}

// RegisterMediaJob registers a MediaJobExecutor for the given AdapterKind.
func (r *Registry) RegisterMediaJob(kind AdapterKind, executor MediaJobExecutor) error {
	if r == nil {
		return fmt.Errorf("register media job executor: registry is nil")
	}
	if !kind.Valid() {
		return fmt.Errorf("register media job executor: invalid adapter kind %q", kind)
	}
	if executor == nil {
		return fmt.Errorf("register media job executor: executor is nil")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, exists := r.mediaJobs[kind]; exists {
		return fmt.Errorf("register media job executor: adapter %q already registered", kind)
	}
	r.mediaJobs[kind] = executor
	return nil
}

// Inspector returns the EndpointInspector registered for kind.
func (r *Registry) Inspector(kind AdapterKind) (EndpointInspector, bool) {
	if r == nil {
		return nil, false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	inspector, ok := r.inspectors[kind]
	return inspector, ok
}

// TextEmbed returns the TextEmbedExecutor registered for kind.
func (r *Registry) TextEmbed(kind AdapterKind) (TextEmbedExecutor, bool) {
	if r == nil {
		return nil, false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	executor, ok := r.textEmbed[kind]
	return executor, ok
}

// MediaJob returns the MediaJobExecutor registered for kind.
func (r *Registry) MediaJob(kind AdapterKind) (MediaJobExecutor, bool) {
	if r == nil {
		return nil, false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	executor, ok := r.mediaJobs[kind]
	return executor, ok
}
