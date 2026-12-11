package nimillm

import (
	"errors"
	"fmt"
	"sort"
	"sync"

	"google.golang.org/grpc/codes"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aicapabilities"
	"github.com/nimiplatform/nimi/runtime/internal/aidiagnostic"
)

// Sentinel errors returned by DialectRegistry operations.
var (
	ErrNilDialectRegistry       = errors.New("nimillm: dialect registry is nil")
	ErrNilDialect               = errors.New("nimillm: dialect is nil")
	ErrInvalidDialectCapability = errors.New("nimillm: invalid canonical capability token")
	ErrDuplicateDialect         = errors.New("nimillm: duplicate dialect registration")
	ErrDialectNotFound          = errors.New("nimillm: dialect not found")
	ErrDialectFamilyMismatch    = errors.New("nimillm: dialect does not implement requested family interface")
)

type dialectRegistryKey struct {
	id         string
	capability string
}

// DialectRegistry is a thread-safe, constructor-injected registry of L2 Cloud
// wire dialects keyed strictly by (dialect_id, canonical_capability).
//
// Invariants (D-02, D-10, D-15):
//   - Enforces D-02 <protocol>.<wire_surface> syntax and canonical capability
//     tokens on registration and lookup.
//   - Rejects duplicate (id, capability) registrations while allowing shared
//     async dialects (e.g. flux.async, luma.agents, kling.async) across
//     distinct capabilities.
//   - Never inspects, stores, or allowlists model_id.
type DialectRegistry struct {
	mu       sync.RWMutex
	dialects map[dialectRegistryKey]BaseDialect
}

// NewDialectRegistry creates an empty, thread-safe DialectRegistry.
func NewDialectRegistry() *DialectRegistry {
	return &DialectRegistry{
		dialects: make(map[dialectRegistryKey]BaseDialect),
	}
}

// Register validates and stores dialect under its (ID(), Capability()) key.
// Duplicate registrations for the same (id, capability) pair fail closed.
func (r *DialectRegistry) Register(dialect BaseDialect) error {
	if r == nil {
		return ErrNilDialectRegistry
	}
	if dialect == nil {
		return ErrNilDialect
	}
	id := dialect.ID()
	if err := ValidateDialectID(id); err != nil {
		return fmt.Errorf("register dialect: %w", err)
	}
	capability := dialect.Capability()
	if !aicapabilities.IsCanonicalCatalogCapability(capability) {
		return fmt.Errorf("register dialect %q: %w %q", id, ErrInvalidDialectCapability, capability)
	}

	key := dialectRegistryKey{id: id, capability: capability}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.dialects == nil {
		r.dialects = make(map[dialectRegistryKey]BaseDialect)
	}
	if _, exists := r.dialects[key]; exists {
		return fmt.Errorf("register dialect (%q, %q): %w", id, capability, ErrDuplicateDialect)
	}
	r.dialects[key] = dialect
	return nil
}

// Resolve looks up the registered BaseDialect for (id, capability).
func (r *DialectRegistry) Resolve(id, capability string) (BaseDialect, error) {
	if r == nil {
		return nil, dialectRoutingError(id, "dialect registry is unavailable", ErrNilDialectRegistry)
	}
	if err := ValidateDialectID(id); err != nil {
		return nil, dialectRoutingError(id, "wire dialect id is invalid", err)
	}
	if !aicapabilities.IsCanonicalCatalogCapability(capability) {
		return nil, dialectRoutingError(id, "capability token is not canonical", fmt.Errorf("%w: %q", ErrInvalidDialectCapability, capability))
	}

	key := dialectRegistryKey{id: id, capability: capability}
	r.mu.RLock()
	dialect, ok := r.dialects[key]
	r.mu.RUnlock()
	if !ok {
		return nil, dialectRoutingError(id, fmt.Sprintf("wire dialect %q is not registered for capability %q", id, capability), fmt.Errorf("%w: (%q, %q)", ErrDialectNotFound, id, capability))
	}
	return dialect, nil
}

// Has reports whether (id, capability) is currently registered.
func (r *DialectRegistry) Has(id, capability string) bool {
	if r == nil || ValidateDialectID(id) != nil || !aicapabilities.IsCanonicalCatalogCapability(capability) {
		return false
	}
	r.mu.RLock()
	_, ok := r.dialects[dialectRegistryKey{id: id, capability: capability}]
	r.mu.RUnlock()
	return ok
}

// HasDialectID reports whether id is registered under any canonical capability.
func (r *DialectRegistry) HasDialectID(id string) bool {
	if r == nil || ValidateDialectID(id) != nil {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	for key := range r.dialects {
		if key.id == id {
			return true
		}
	}
	return false
}

// ListByCapability returns all dialects registered for canonical capability,
// ordered deterministically by ID() ascending.
func (r *DialectRegistry) ListByCapability(capability string) []BaseDialect {
	if r == nil || !aicapabilities.IsCanonicalCatalogCapability(capability) {
		return nil
	}
	r.mu.RLock()
	var out []BaseDialect
	for key, dialect := range r.dialects {
		if key.capability == capability {
			out = append(out, dialect)
		}
	}
	r.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		return out[i].ID() < out[j].ID()
	})
	return out
}

// ListIDsByCapability returns the sorted dialect IDs registered for capability.
func (r *DialectRegistry) ListIDsByCapability(capability string) []string {
	dialects := r.ListByCapability(capability)
	if len(dialects) == 0 {
		return nil
	}
	ids := make([]string, len(dialects))
	for i, d := range dialects {
		ids[i] = d.ID()
	}
	return ids
}

// ---------------------------------------------------------------------------
// Concrete typed family lookup helpers (D-15: zero generics, zero any casts).
// ---------------------------------------------------------------------------

// ResolveAsyncTask resolves an AsyncTaskDialect registered for (id, capability).
func (r *DialectRegistry) ResolveAsyncTask(id, capability string) (AsyncTaskDialect, error) {
	base, err := r.Resolve(id, capability)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(AsyncTaskDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, capability, "AsyncTaskDialect")
	}
	return typed, nil
}

// ResolveAsyncTaskByID resolves a registered AsyncTaskDialect by dialect ID
// alone, ordering matching capabilities deterministically.
func (r *DialectRegistry) ResolveAsyncTaskByID(id string) (AsyncTaskDialect, error) {
	if r == nil {
		return nil, dialectRoutingError(id, "dialect registry is unavailable", ErrNilDialectRegistry)
	}
	if err := ValidateDialectID(id); err != nil {
		return nil, dialectRoutingError(id, "wire dialect id is invalid", err)
	}
	r.mu.RLock()
	var matches []AsyncTaskDialect
	for key, dialect := range r.dialects {
		if key.id != id {
			continue
		}
		if typed, ok := dialect.(AsyncTaskDialect); ok {
			matches = append(matches, typed)
		}
	}
	r.mu.RUnlock()
	if len(matches) == 0 {
		return nil, dialectRoutingError(id, fmt.Sprintf("async wire dialect %q is not registered", id), fmt.Errorf("%w: %q", ErrDialectNotFound, id))
	}
	sort.Slice(matches, func(i, j int) bool {
		return matches[i].Capability() < matches[j].Capability()
	})
	return matches[0], nil
}

// ResolveText resolves a TextDialect registered for text.generate.
func (r *DialectRegistry) ResolveText(id string) (TextDialect, error) {
	base, err := r.Resolve(id, aicapabilities.TextGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(TextDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.TextGenerate, "TextDialect")
	}
	return typed, nil
}

// ResolveDecide resolves a DecideDialect registered for text.decide.
func (r *DialectRegistry) ResolveDecide(id string) (DecideDialect, error) {
	base, err := r.Resolve(id, aicapabilities.TextDecide)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(DecideDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.TextDecide, "DecideDialect")
	}
	return typed, nil
}

// ResolveEmbed resolves an EmbedDialect registered for text.embed.
func (r *DialectRegistry) ResolveEmbed(id string) (EmbedDialect, error) {
	base, err := r.Resolve(id, aicapabilities.TextEmbed)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(EmbedDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.TextEmbed, "EmbedDialect")
	}
	return typed, nil
}

// ResolveRerank resolves a RerankDialect registered for text.rerank.
func (r *DialectRegistry) ResolveRerank(id string) (RerankDialect, error) {
	base, err := r.Resolve(id, aicapabilities.TextRerank)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(RerankDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.TextRerank, "RerankDialect")
	}
	return typed, nil
}

// ResolveImage resolves a synchronous ImageDialect registered for image.generate.
func (r *DialectRegistry) ResolveImage(id string) (ImageDialect, error) {
	base, err := r.Resolve(id, aicapabilities.ImageGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(ImageDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.ImageGenerate, "ImageDialect")
	}
	return typed, nil
}

// ResolveAsyncImage resolves an AsyncImageDialect registered for image.generate.
func (r *DialectRegistry) ResolveAsyncImage(id string) (AsyncImageDialect, error) {
	base, err := r.Resolve(id, aicapabilities.ImageGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(AsyncImageDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.ImageGenerate, "AsyncImageDialect")
	}
	return typed, nil
}

// ResolveSpeech resolves a SpeechDialect registered for audio.synthesize.
func (r *DialectRegistry) ResolveSpeech(id string) (SpeechDialect, error) {
	base, err := r.Resolve(id, aicapabilities.AudioSynthesize)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(SpeechDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.AudioSynthesize, "SpeechDialect")
	}
	return typed, nil
}

// ResolveTranscribe resolves a TranscribeDialect registered for audio.transcribe.
func (r *DialectRegistry) ResolveTranscribe(id string) (TranscribeDialect, error) {
	base, err := r.Resolve(id, aicapabilities.AudioTranscribe)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(TranscribeDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.AudioTranscribe, "TranscribeDialect")
	}
	return typed, nil
}

// ResolveVoice resolves a VoiceDialect registered for voice.create.
func (r *DialectRegistry) ResolveVoice(id string) (VoiceDialect, error) {
	base, err := r.Resolve(id, aicapabilities.VoiceCreate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(VoiceDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.VoiceCreate, "VoiceDialect")
	}
	return typed, nil
}

// ResolveMusic resolves a synchronous MusicDialect registered for music.generate.
func (r *DialectRegistry) ResolveMusic(id string) (MusicDialect, error) {
	base, err := r.Resolve(id, aicapabilities.MusicGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(MusicDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.MusicGenerate, "MusicDialect")
	}
	return typed, nil
}

// ResolveAsyncMusic resolves an AsyncMusicDialect registered for music.generate.
func (r *DialectRegistry) ResolveAsyncMusic(id string) (AsyncMusicDialect, error) {
	base, err := r.Resolve(id, aicapabilities.MusicGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(AsyncMusicDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.MusicGenerate, "AsyncMusicDialect")
	}
	return typed, nil
}

// ResolveSoundEffect resolves a SoundEffectDialect registered for audio.sound_effect.generate.
func (r *DialectRegistry) ResolveSoundEffect(id string) (SoundEffectDialect, error) {
	base, err := r.Resolve(id, aicapabilities.SoundEffectGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(SoundEffectDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.SoundEffectGenerate, "SoundEffectDialect")
	}
	return typed, nil
}

func (r *DialectRegistry) ResolveAsyncSoundEffect(id string) (AsyncSoundEffectDialect, error) {
	base, err := r.Resolve(id, aicapabilities.SoundEffectGenerate)
	if err != nil {
		return nil, err
	}
	dialect, ok := base.(AsyncSoundEffectDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.SoundEffectGenerate, "AsyncSoundEffectDialect")
	}
	return dialect, nil
}

// ResolveVideo resolves a VideoDialect registered for video.generate.
func (r *DialectRegistry) ResolveVideo(id string) (VideoDialect, error) {
	base, err := r.Resolve(id, aicapabilities.VideoGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(VideoDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.VideoGenerate, "VideoDialect")
	}
	return typed, nil
}

// ResolveWorld resolves a WorldDialect registered for world.generate.
func (r *DialectRegistry) ResolveWorld(id string) (WorldDialect, error) {
	base, err := r.Resolve(id, aicapabilities.WorldGenerate)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(WorldDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.WorldGenerate, "WorldDialect")
	}
	return typed, nil
}

// ResolveRealtime resolves a RealtimeDialect registered for realtime.interact.
func (r *DialectRegistry) ResolveRealtime(id string) (RealtimeDialect, error) {
	base, err := r.Resolve(id, aicapabilities.RealtimeInteract)
	if err != nil {
		return nil, err
	}
	typed, ok := base.(RealtimeDialect)
	if !ok {
		return nil, dialectFamilyMismatchError(id, aicapabilities.RealtimeInteract, "RealtimeDialect")
	}
	return typed, nil
}

func dialectRoutingError(dialectID, message string, cause error) *aidiagnostic.Error {
	return aidiagnostic.Wrap(
		codes.FailedPrecondition,
		runtimev1.ReasonCode_AI_ROUTE_UNSUPPORTED,
		aidiagnostic.ExecutionDiagnostic{
			Layer:     aidiagnostic.ConfigOrRouting,
			Dialect:   dialectID,
			Retryable: false,
		},
		message,
		cause,
	)
}

func dialectFamilyMismatchError(dialectID, capability, family string) *aidiagnostic.Error {
	return dialectRoutingError(
		dialectID,
		fmt.Sprintf("wire dialect %q for capability %q does not implement %s", dialectID, capability, family),
		fmt.Errorf("%w: (%q, %q) expected %s", ErrDialectFamilyMismatch, dialectID, capability, family),
	)
}
