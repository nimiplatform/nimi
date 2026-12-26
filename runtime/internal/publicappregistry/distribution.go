package publicappregistry

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
)

const catalogOrigin = "https://registry.nimi.ai/desktop/v1/"
const maxPointerBytes = 16 << 10
const maxSignedLifetime = 30 * 24 * time.Hour

// Set only by the release linker. No renderer, App or environment override.
var registryPublicKey string

//go:embed schema/*.schema.json
var embeddedSchemas embed.FS

type signedEnvelope struct {
	KeyID     string `json:"kid"`
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}
type indexPointer struct {
	Schema     string `json:"schema"`
	Repository string `json:"repository"`
	Generation uint64 `json:"generation"`
	Commit     string `json:"commit"`
	Issued     int64  `json:"issued"`
	Expires    int64  `json:"expires"`
	Targets    struct {
		SHA256 string `json:"sha256"`
		Size   int64  `json:"size"`
	} `json:"targets"`
}

// SignedCatalogStore is scoped to the Runtime data root. A head without
// its index is a high-water mark, never a grant to use an earlier head.
type SignedCatalogStore interface {
	ReadSignedCatalog(context.Context) (head []byte, etag string, index []byte, err error)
	SaveSignedCatalog(context.Context, []byte, string, []byte) error
}

// InstalledPolicy applies the signed index and checks the effective local
// decision for a single subject before selecting or acting on it.
type InstalledPolicy interface {
	RetryPendingDenials(context.Context)
	ObserveIndex(context.Context, *Snapshot) error
	CheckInstalledDenial(context.Context, string) error
}

type Client struct {
	httpClient      *http.Client
	key             ed25519.PublicKey
	now             func() time.Time
	schemas         registrySchemas
	schemaErr       error
	active          *Snapshot
	store           SignedCatalogStore
	policy          InstalledPolicy
	cache           snapshotCache
	mu              sync.Mutex
	initialized     bool
	head            indexPointer
	signed          []byte
	etag            string
	indexBytes      []byte
	appliedIndex    string
	descriptors     map[string][]byte
	descriptorBytes int
}

func NewCanonicalClient() *Client {
	key, err := base64.StdEncoding.Strict().DecodeString(registryPublicKey)
	if err != nil {
		key = nil
	}
	return NewSignedClient(key)
}

// NewSignedClient takes a platform trust anchor, never a caller-selected URL.
func NewSignedClient(key ed25519.PublicKey) *Client {
	t := http.DefaultTransport
	if tr, ok := t.(*http.Transport); ok {
		t = tr.Clone()
	}
	c := &Client{key: append(ed25519.PublicKey(nil), key...), now: time.Now,
		httpClient: &http.Client{Transport: t, Timeout: canonicalRequestTimeout,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
	c.schemas, c.schemaErr = loadSchemas(embeddedSchemas)
	return c
}

// BindLifecycle connects the coordinator before the client is exposed.
func (c *Client) BindLifecycle(store SignedCatalogStore, policy InstalledPolicy) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.store, c.policy = store, policy
	c.initialized = false
	c.active = nil
	c.head = indexPointer{}
	c.signed = nil
	c.etag = ""
	c.indexBytes = nil
	c.appliedIndex = ""
}

func digest(raw []byte) string {
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (c *Client) verify(raw []byte) (indexPointer, error) {
	var env signedEnvelope
	var h indexPointer
	if len(raw) > maxPointerBytes || jsonstrict.Decode(raw, &env) != nil || env.KeyID != "registry-v1" || len(c.key) != ed25519.PublicKeySize {
		return h, ErrInvalidRegistrySnapshot
	}
	b, err := base64.StdEncoding.Strict().DecodeString(env.Payload)
	if err != nil {
		return h, ErrInvalidRegistrySnapshot
	}
	sig, err := base64.StdEncoding.Strict().DecodeString(env.Signature)
	if err != nil || !ed25519.Verify(c.key, b, sig) || jsonstrict.Decode(b, &h) != nil ||
		h.Schema != "nimi-desktop/v1" || h.Repository != canonicalRepository || h.Generation == 0 || h.Generation > 1<<53-1 ||
		!commitSHAPattern.MatchString(h.Commit) || h.Issued <= 0 || h.Expires <= h.Issued ||
		h.Expires-h.Issued > int64(maxSignedLifetime/time.Second) || !sha256Text(h.Targets.SHA256) || h.Targets.Size <= 0 || h.Targets.Size > maxIndexDocumentBytes {
		return h, ErrInvalidRegistrySnapshot
	}
	return h, nil
}

func (c *Client) restore(ctx context.Context) error {
	if c.initialized || c.store == nil {
		return nil
	}
	raw, tag, index, err := c.store.ReadSignedCatalog(ctx)
	if err != nil {
		return err
	}
	if len(raw) > 0 {
		// An expired, previously signed generation still prevents rollback.
		h, err := c.verify(raw)
		if err != nil {
			return fmt.Errorf("invalid persisted Registry head: %w", err)
		}
		c.head, c.signed, c.etag = h, raw, tag
		if int64(len(index)) == h.Targets.Size && digest(index) == h.Targets.SHA256 {
			c.indexBytes = index
		} else {
			c.indexBytes = nil
		}
	}
	c.initialized = true
	return nil
}

func (c *Client) Load(ctx context.Context) (*Snapshot, error) {
	if c == nil || len(c.key) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("Registry signing key not configured: %w", ErrRegistryUnavailable)
	}
	if c.schemaErr != nil {
		return nil, c.schemaErr
	}
	c.mu.Lock()
	if c.policy != nil {
		c.policy.RetryPendingDenials(ctx)
	}
	if err := c.restore(ctx); err != nil {
		c.mu.Unlock()
		return nil, err
	}
	tag, prev := c.etag, c.signed
	c.mu.Unlock()
	raw, etag, err := c.get(ctx, "current.json", maxPointerBytes, tag)
	if err != nil {
		return nil, err
	}
	if raw == nil {
		raw, etag = prev, tag
	}
	h, err := c.verify(raw)
	if err != nil {
		return nil, err
	}
	now := c.now().Unix()
	if h.Issued > now+300 {
		return nil, fmt.Errorf("Registry issuance in the future, check system clock: %w", ErrInvalidRegistrySnapshot)
	}
	if h.Expires <= now {
		return nil, fmt.Errorf("Registry signature expired: %w", ErrRegistryUnavailable)
	}
	c.mu.Lock()
	if h.Generation < c.head.Generation || h.Generation == c.head.Generation && digest(c.signed) != digest(raw) {
		c.mu.Unlock()
		return nil, fmt.Errorf("stale or conflicting Registry generation: %w", ErrInvalidRegistrySnapshot)
	}
	same := h.Targets == c.head.Targets
	if !same {
		c.indexBytes = nil
	}
	if c.head.Generation != h.Generation || c.etag != etag {
		c.head, c.signed, c.etag = h, raw, etag
		c.active = nil
		if c.store != nil {
			if err := c.store.SaveSignedCatalog(ctx, raw, etag, c.indexBytes); err != nil {
				c.etag = ""
				c.mu.Unlock()
				return nil, err
			}
		}
	}
	body := c.indexBytes
	c.mu.Unlock()
	snap, err := c.cache.load(ctx, h.Targets.SHA256, func() (*Snapshot, error) {
		if len(body) == 0 {
			b, _, err := c.get(ctx, "indexes/"+h.Targets.SHA256+".json", h.Targets.Size, "")
			if err != nil {
				return nil, err
			}
			if int64(len(b)) != h.Targets.Size || digest(b) != h.Targets.SHA256 {
				return nil, ErrInvalidRegistrySnapshot
			}
			body = b
		}
		var index registryIndexDocument
		if err := validateSchemaDocument(c.schemas.index, body); err != nil {
			return nil, err
		}
		if err := jsonstrict.Decode(body, &index); err != nil {
			return nil, errors.Join(ErrInvalidRegistrySnapshot, err)
		}
		if err := validateIndex(index); err != nil {
			return nil, err
		}
		return &Snapshot{client: c, index: index, raw: body}, nil
	})
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.head.Generation != h.Generation || int64(len(snap.raw)) != h.Targets.Size || c.now().Unix() >= h.Expires {
		return nil, ErrInvalidRegistrySnapshot
	}
	view := *snap
	view.revision = h.Commit
	// Weekly signature renewal is not an application policy change.
	if c.appliedIndex != h.Targets.SHA256 && c.policy != nil {
		if err := c.policy.ObserveIndex(context.WithoutCancel(ctx), &view); err != nil {
			return nil, err
		}
		c.appliedIndex = h.Targets.SHA256
	}
	if len(c.indexBytes) == 0 {
		if c.store != nil {
			if err := c.store.SaveSignedCatalog(ctx, raw, etag, snap.raw); err != nil {
				return nil, err
			}
		}
		c.indexBytes = snap.raw
	}
	c.active = &view
	return &view, nil
}

func (c *Client) get(ctx context.Context, path string, limit int64, etag string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, catalogOrigin+path, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Accept", "application/json")
	if etag != "" {
		req.Header.Set("If-None-Match", etag)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, "", errors.Join(ErrRegistryUnavailable, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotModified && etag != "" && (resp.Header.Get("ETag") == "" || resp.Header.Get("ETag") == etag) {
		return nil, etag, nil
	}
	if resp.StatusCode != http.StatusOK {
		kind := ErrRegistryUnavailable
		if resp.StatusCode < 400 || resp.StatusCode == 404 || resp.StatusCode == 410 {
			kind = ErrInvalidRegistrySnapshot
		}
		return nil, "", fmt.Errorf("read Registry %s: HTTP %d: %w", path, resp.StatusCode, kind)
	}
	if resp.ContentLength > limit {
		return nil, "", ErrInvalidRegistrySnapshot
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, "", errors.Join(ErrRegistryUnavailable, err)
	}
	if len(raw) == 0 || int64(len(raw)) > limit {
		return nil, "", ErrInvalidRegistrySnapshot
	}
	return raw, resp.Header.Get("ETag"), nil
}

func (c *Client) descriptor(ctx context.Context, ptr descriptorPointer) (approvedDescriptorDocument, error) {
	var d approvedDescriptorDocument
	c.mu.Lock()
	raw := c.descriptors[ptr.SHA256]
	c.mu.Unlock()
	if raw == nil {
		b, _, err := c.get(ctx, "descriptors/"+ptr.SHA256+".json", ptr.Bytes, "")
		if err != nil {
			return d, err
		}
		if int64(len(b)) != ptr.Bytes || digest(b) != ptr.SHA256 {
			return d, ErrInvalidRegistrySnapshot
		}
		if err := validateSchemaDocument(c.schemas.descriptor, b); err != nil {
			return d, err
		}
		c.mu.Lock()
		if c.descriptors == nil {
			c.descriptors = make(map[string][]byte)
		}
		if c.descriptors[ptr.SHA256] == nil && c.descriptorBytes+len(b) <= 8<<20 {
			c.descriptors[ptr.SHA256] = b
			c.descriptorBytes += len(b)
		}
		c.mu.Unlock()
		raw = b
	}
	if int64(len(raw)) != ptr.Bytes {
		return d, ErrInvalidRegistrySnapshot
	}
	if err := jsonstrict.Decode(raw, &d); err != nil {
		return d, errors.Join(ErrInvalidRegistrySnapshot, err)
	}
	return d, nil
}

// WithCurrentTarget commits a short local transition against the latest
// observed index. Network and file I/O complete outside this section.
func (c *Client) WithCurrentTarget(ctx context.Context, target ResolvedApprovedTarget, repair bool, commit func() error) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.currentTargetLocked(ctx, target, repair, nil); err != nil {
		return err
	}
	return commit()
}

func (c *Client) currentTargetLocked(ctx context.Context, target ResolvedApprovedTarget, repair bool, checked *Snapshot) error {
	if c.active == nil || c.now().Unix() >= c.head.Expires {
		return ErrRegistryUnavailable
	}
	row, ok := c.active.index.Apps[target.AppID]
	if !ok {
		return ErrCatalogAppNotFound
	}
	if row.KillSwitch.Active {
		return blockedError(row.KillSwitch)
	}
	// Recheck a descriptor read only if the active view changed during I/O.
	if c.policy != nil && c.active != checked {
		if err := c.policy.CheckInstalledDenial(ctx, target.AppID); err != nil {
			return err
		}
	}
	if target.KillSwitch.Revision != row.KillSwitch.Revision {
		return ErrStaleSelection
	}
	if !repair {
		ptr, ok := row.Targets[target.Target.TargetID]
		if !ok || row.Visibility != "public" || ptr.Version != target.Version || ptr.SHA256 != target.DescriptorSHA256 || ptr.Bytes != target.DescriptorBytes {
			return ErrStaleSelection
		}
	}
	return nil
}
