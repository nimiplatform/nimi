package publicappregistry

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/publicappregistry/registrytest"
)

const testRevisionA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const testRevisionB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
const testRevisionC = "cccccccccccccccccccccccccccccccccccccccc"

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return fn(request)
}

type memoryDocumentSource struct {
	revision  string
	documents map[string][]byte
	reads     []string
}

func (src *memoryDocumentSource) client() *Client {
	c := NewSignedClient(registrytest.PublicKey())
	c.httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host != "registry.nimi.ai" {
			return nil, ErrInvalidRegistrySnapshot
		}
		b := src.documents[indexDocumentPath]
		if req.URL.String() == registrytest.Current {
			return registrytest.Response(req, registrytest.Head(src.revision, b)), nil
		}
		src.reads = append(src.reads, req.URL.String())
		for k, v := range src.documents {
			prefix := "descriptors/"
			if k == indexDocumentPath {
				prefix = "indexes/"
			}
			if req.URL.String() == registrytest.Root+prefix+registrytest.Hash(v)+".json" {
				return registrytest.Response(req, v), nil
			}
		}
		return registrytest.Response(req, nil), nil
	})
	return c
}

func TestDiscoveryDoesNotReadDescriptorsAndSelectionStaysExact(t *testing.T) {
	ctx := context.Background()
	d := validDescriptorDocument()
	src := validMemorySource(t, testRevisionA, d)
	c := src.client()
	s, err := c.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	listed, err := s.ListVisible(ctx, "windows-x86_64", "windows", "x86_64")
	if err != nil || len(listed) != 1 || len(src.reads) != 1 {
		t.Fatalf("discovery %v, reads %v", err, src.reads)
	}
	target, err := s.Resolve(ctx, d.Candidate.AppID, "windows-x86_64", "windows", "x86_64")
	if err != nil || len(src.reads) != 2 {
		t.Fatalf("resolve %v %v", err, src.reads)
	}
	text, err := target.Selector.Encode()
	if err != nil {
		t.Fatal(err)
	}
	sel, err := ParseApprovedTargetSelector(text)
	if err != nil || sel != target.Selector {
		t.Fatal("selector round trip", err)
	}
	if _, err := ParseApprovedTargetSelector(text + ".extra"); err == nil {
		t.Fatal("invalid selector accepted")
	}
	if _, err := s.Resolve(ctx, d.Candidate.AppID, "windows-x86_64", "macos", "arm64"); !errors.Is(err, ErrCatalogTargetNotFound) {
		t.Fatal(err)
	}
	src.revision = testRevisionB
	same, err := c.Revalidate(ctx, sel)
	if err != nil || same.RegistryRevision != testRevisionA || len(src.reads) != 2 {
		t.Fatalf("unrelated commit: %v, %v", err, src.reads)
	}
	index := validIndexDocument(d)
	row := index.Apps[d.Candidate.AppID]
	ptr := row.Targets["windows-x86_64"]
	ptr.SHA256 = strings.Repeat("b", 64)
	row.Targets["windows-x86_64"] = ptr
	src.documents[indexDocumentPath] = mustJSON(t, index)
	if _, err := c.Revalidate(ctx, sel); !errors.Is(err, ErrStaleSelection) {
		t.Fatal("digest drift", err)
	}
	row.Visibility = "hidden"
	index.Apps[d.Candidate.AppID] = row
	src.documents[indexDocumentPath] = mustJSON(t, index)
	if _, err := c.Revalidate(ctx, sel); !errors.Is(err, ErrStaleSelection) {
		t.Fatal("hidden", err)
	}
	if _, err := c.RevalidateInstalled(ctx, sel); err != nil {
		t.Fatal("exact repair after change", err)
	}
	delete(index.Apps, d.Candidate.AppID)
	src.documents[indexDocumentPath] = mustJSON(t, index)
	if _, err := c.Revalidate(ctx, sel); !errors.Is(err, ErrCatalogAppNotFound) {
		t.Fatal("missing row", err)
	}
}

type testStore struct {
	raw, index []byte
	etag       string
}

func (s *testStore) ReadSignedCatalog(context.Context) ([]byte, string, []byte, error) {
	return s.raw, s.etag, s.index, nil
}
func (s *testStore) SaveSignedCatalog(_ context.Context, raw []byte, tag string, index []byte) error {
	s.raw, s.etag, s.index = raw, tag, index
	return nil
}

func TestSignedCatalogRevalidationAndGenerationFloor(t *testing.T) {
	ctx := context.Background()
	store := new(testStore)
	idx := mustJSON(t, validIndexDocument(validDescriptorDocument()))
	h := indexPointer{Schema: "nimi-desktop/v1", Repository: canonicalRepository, Commit: testRevisionA, Generation: 1, Issued: 1000, Expires: 2000}
	h.Targets.SHA256 = digest(idx)
	h.Targets.Size = int64(len(idx))
	now := int64(1500)
	makeClient := func() *Client {
		c := NewSignedClient(registrytest.PublicKey())
		c.now = func() time.Time { return time.Unix(now, 0) }
		c.BindLifecycle(store, nil)
		return c
	}
	c := makeClient()
	load := func(body, index []byte, expected error) {
		t.Helper()
		c.httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.URL.String() != registrytest.Current {
				return registrytest.Response(r, index), nil
			}
			if body == nil {
				if r.Header.Get("If-None-Match") != "tag" {
					t.Fatal("missing conditional header")
				}
				res := response(304, "")
				return res, nil
			}
			res := responseBytes(200, body)
			res.Header.Set("ETag", "tag")
			return res, nil
		})
		if _, err := c.Load(ctx); !errors.Is(err, expected) {
			t.Fatalf("got %v want %v", err, expected)
		}
	}
	first := registrytest.Sign(h)
	load(first, idx, nil)
	c = makeClient()
	load(nil, nil, nil)
	now = h.Expires
	load(nil, nil, ErrRegistryUnavailable)
	now = 1500
	load([]byte("{}"), nil, ErrInvalidRegistrySnapshot)
	h.Generation = 2
	h.Targets.SHA256 = strings.Repeat("0", 64)
	load(registrytest.Sign(h), idx, ErrInvalidRegistrySnapshot)
	c = makeClient()
	load(first, nil, ErrInvalidRegistrySnapshot)
	h.Targets.SHA256 = digest(idx)
	load(registrytest.Sign(h), idx, ErrInvalidRegistrySnapshot)
	h.Generation = 3
	load(registrytest.Sign(h), idx, nil)
	h.Generation = 4
	h.Expires = h.Issued + 30*86400 + 1
	load(registrytest.Sign(h), idx, ErrInvalidRegistrySnapshot)
}

func TestSignedRootAndObjectBounds(t *testing.T) {
	c := NewSignedClient(registrytest.PublicKey())
	for _, code := range []int{302, 404, 410, 503, 200} {
		c.httpClient.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			res := response(code, strings.Repeat("x", maxPointerBytes+1))
			res.ContentLength = -1
			return res, nil
		})
		if _, e := c.Load(context.Background()); e == nil {
			t.Fatalf("unsafe status/oversize accepted %d", code)
		}
	}
}

func TestCurrentPlatformTargetIsClosedToImplementedCatalogTargets(t *testing.T) {
	targetID, expectedOS, expectedArch, err := currentPlatformTarget("windows", "amd64")
	if err != nil || targetID != "windows-x86_64" || expectedOS != "windows" || expectedArch != "x86_64" {
		t.Fatalf("windows target = %q %q %q err=%v", targetID, expectedOS, expectedArch, err)
	}
	targetID, expectedOS, expectedArch, err = currentPlatformTarget("darwin", "arm64")
	if err != nil || targetID != "macos-aarch64" || expectedOS != "macos" || expectedArch != "arm64" {
		t.Fatalf("macOS target = %q %q %q err=%v", targetID, expectedOS, expectedArch, err)
	}
	for _, unsupported := range [][2]string{{"windows", "386"}, {"darwin", "amd64"}, {"linux", "amd64"}} {
		if _, _, _, err := currentPlatformTarget(unsupported[0], unsupported[1]); !errors.Is(err, ErrCatalogTargetNotFound) {
			t.Fatalf("unsupported %s/%s error = %v", unsupported[0], unsupported[1], err)
		}
	}
}

func TestReleaseAssetURLMustIdentifyOneExactTaggedAsset(t *testing.T) {
	mutations := []struct {
		name  string
		apply func(*approvedDescriptorDocument)
	}{
		{
			name: "target escapes tag",
			apply: func(value *approvedDescriptorDocument) {
				value.Candidate.Targets[0].AssetName = "evil.nimiapp"
				value.Candidate.Targets[0].AssetURL = value.Candidate.Source.Repository + "/releases/download/" + value.Candidate.Release.Tag + "/../v9.9.9/evil.nimiapp"
			},
		},
		{
			name: "target adds directory",
			apply: func(value *approvedDescriptorDocument) {
				value.Candidate.Targets[0].AssetName = "evil.nimiapp"
				value.Candidate.Targets[0].AssetURL = value.Candidate.Source.Repository + "/releases/download/" + value.Candidate.Release.Tag + "/nested/evil.nimiapp"
			},
		},
		{
			name: "aggregate encoded slash",
			apply: func(value *approvedDescriptorDocument) {
				value.Candidate.Aggregate.AssetName = "nested/aggregate.json"
				value.Candidate.Aggregate.AssetURL = value.Candidate.Source.Repository + "/releases/download/" + value.Candidate.Release.Tag + "/nested%2Faggregate.json"
			},
		},
	}
	for _, mutation := range mutations {
		t.Run(mutation.name, func(t *testing.T) {
			changed := validDescriptorDocument()
			changed.Candidate.Targets = append([]Target(nil), changed.Candidate.Targets...)
			mutation.apply(&changed)
			source := validMemorySource(t, testRevisionA, changed)
			client := source.client()
			snapshot, err := client.Load(context.Background())
			if err == nil {
				_, err = snapshot.Resolve(context.Background(), changed.Candidate.AppID, "windows-x86_64", "windows", "x86_64")
			}
			if !errors.Is(err, ErrInvalidRegistrySnapshot) {
				t.Fatalf("noncanonical Release asset URL error = %v", err)
			}
		})
	}
}

func TestSchemaCompilerRejectsUnregisteredRemoteReference(t *testing.T) {
	descriptor := validDescriptorDocument()
	source := validMemorySource(t, testRevisionA, descriptor)
	source.documents[descriptorSchemaPath] = []byte(`{
      "$schema":"https://json-schema.org/draft/2020-12/schema",
      "$id":"https://registry.nimi.ai/schema/approved-descriptor.schema.json",
      "$ref":"https://attacker.invalid/schema.json"
    }`)
	if _, err := loadSchemas(source.schemaFS()); err == nil || !errors.Is(err, ErrInvalidRegistrySnapshot) {
		t.Fatalf("remote schema reference error = %v", err)
	}
}

func TestSchemaCompilerUsesECMAPatternRelativeReferenceAndFormatAssertions(t *testing.T) {
	source := &memoryDocumentSource{revision: testRevisionA, documents: map[string][]byte{
		commonSchemaPath: []byte(`{
      "$schema":"https://json-schema.org/draft/2020-12/schema",
      "$id":"https://registry.nimi.ai/schema/common.schema.json",
      "$defs":{
        "relativePath":{"type":"string","pattern":"^(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*\\\\)(?!.*//)[A-Za-z0-9._@+/-]+$"},
        "httpsUri":{"type":"string","format":"uri","pattern":"^https://"},
        "dateTime":{"type":"string","format":"date-time"}
      }
    }`),
		indexSchemaPath: []byte(`{
      "$schema":"https://json-schema.org/draft/2020-12/schema",
      "$id":"https://registry.nimi.ai/schema/index.schema.json",
      "type":"object",
      "additionalProperties":false,
      "required":["path","url","at"],
      "properties":{
        "path":{"$ref":"common.schema.json#/$defs/relativePath"},
        "url":{"$ref":"common.schema.json#/$defs/httpsUri"},
        "at":{"$ref":"common.schema.json#/$defs/dateTime"}
      }
    }`),
		descriptorSchemaPath: mustJSON(t, minimalSchema(canonicalDescriptorID)),
	}}
	schemas, err := loadSchemas(source.schemaFS())
	if err != nil {
		t.Fatal(err)
	}
	valid := []byte(`{"path":"descriptors/publisher.app/1.0.0.json","url":"https://github.com/publisher/app","at":"2026-09-04T00:00:00Z"}`)
	if err := validateSchemaDocument(schemas.index, valid); err != nil {
		t.Fatalf("representative Registry schema rejected valid input: %v", err)
	}
	for _, invalid := range [][]byte{
		[]byte(`{"path":"../escape","url":"https://github.com/publisher/app","at":"2026-09-04T00:00:00Z"}`),
		[]byte(`{"path":"descriptor.json","url":"not-a-uri","at":"2026-09-04T00:00:00Z"}`),
		[]byte(`{"path":"descriptor.json","url":"https://github.com/publisher/app","at":"not-a-date"}`),
		[]byte(`{"path":"descriptor.json","url":"https://github.com/publisher/app","at":"2026-09-04T00:00:00Z","extra":true}`),
	} {
		if err := validateSchemaDocument(schemas.index, invalid); !errors.Is(err, ErrInvalidRegistrySnapshot) {
			t.Fatalf("representative invalid Registry schema input passed: %s err=%v", invalid, err)
		}
	}
}

func (s *memoryDocumentSource) schemaFS() fstest.MapFS {
	files := fstest.MapFS{}
	for name, b := range s.documents {
		files[name] = &fstest.MapFile{Data: b}
	}
	return files
}

func validMemorySource(t *testing.T, revision string, descriptor approvedDescriptorDocument) *memoryDocumentSource {
	t.Helper()
	return &memoryDocumentSource{revision: revision, documents: validDocuments(t, descriptor)}
}

func validDocuments(t *testing.T, descriptor approvedDescriptorDocument) map[string][]byte {
	t.Helper()
	return map[string][]byte{
		commonSchemaPath:     mustJSON(t, minimalSchema(canonicalCommonSchemaID)),
		indexSchemaPath:      mustJSON(t, minimalSchema(canonicalIndexSchemaID)),
		descriptorSchemaPath: mustJSON(t, minimalSchema(canonicalDescriptorID)),
		indexDocumentPath:    mustJSON(t, validIndexDocument(descriptor)),
		expectedDescriptorPath(descriptor.Candidate.AppID, descriptor.Candidate.Version): mustJSON(t, descriptor),
	}
}

func minimalSchema(id string) map[string]any {
	return map[string]any{
		"$schema": canonicalSchemaDraftID,
		"$id":     id,
		"type":    "object",
	}
}

func validIndexDocument(d approvedDescriptorDocument) registryIndexDocument {
	b := registrytest.JSON(d)
	return registryIndexDocument{SchemaVersion: 1, Apps: map[string]registryAppRow{d.Candidate.AppID: {Visibility: "public", Origin: "community", Targets: map[string]descriptorPointer{d.Candidate.Targets[0].TargetID: {Version: d.Candidate.Version, SHA256: digest(b), Bytes: int64(len(b))}}}}}
}

func validDescriptorDocument() approvedDescriptorDocument {
	appID := "publisher.example-app"
	version := "1.2.3"
	repository := "https://github.com/publisher/example-app"
	tag := "v" + version
	return approvedDescriptorDocument{
		SchemaVersion:       1,
		DescriptorID:        appID + "@" + version,
		PublisherSubmission: publisherSubmission{PullNumber: 7, Path: "submissions/publisher/" + appID + "/" + version + ".json", HeadSHA: testRevisionB},
		Admission: Admission{
			OrdinaryReleaseProof: true,
			TrustTier:            "community",
			BuildAssurance:       "developer-attested",
			DependencyAssurance:  DependencyAssurance{LockfileReviewed: true, SBOMRef: nil},
			Review:               Review{Decision: "approved", AdjudicatorLogin: "maintainer", AdjudicatorActorID: 42, ReasonCode: "approved-review", DecidedAt: "2026-09-04T00:00:00Z"},
		},
		Candidate: approvedCandidate{
			AppID: appID, DisplayName: "Example App", Version: version,
			Publisher: Publisher{GitHubNamespace: "publisher", NamespaceKind: "organization", Assurance: "pseudonymous"},
			Source:    Source{Repository: repository, License: SourceLicense{SPDXExpression: "MIT", Files: []LicenseFile{{Path: "LICENSE", SHA256: strings.Repeat("a", 64)}}}},
			Release:   Release{Tag: tag, TagProtectionRef: "https://api.github.com/repos/publisher/example-app/rulesets/100", CommitSHA: testRevisionB, ReleaseID: 21, ReleaseURL: repository + "/releases/tag/" + tag, ReleaseNotesURL: repository + "/releases/tag/" + tag, Immutable: true, Prerelease: false},
			Aggregate: aggregateAsset{AssetID: 100, AssetName: appID + "-" + version + ".candidate.json", AssetURL: repository + "/releases/download/" + tag + "/" + appID + "-" + version + ".candidate.json", Size: 1000, SHA256: strings.Repeat("c", 64)},
			Package:   Package{Kind: "nimiapp", RuntimeKind: "native", RegistrationMode: "app-managed", SandboxRef: "windows-current-user-v1"},
			AppAccess: []string{"runtime.consume"}, CapabilityContractRefs: []string{},
			StoragePolicy: StoragePolicy{Kind: "nimi-mediated-default", OSStorageDisclosure: nil},
			UpdateChannel: "stable", RollbackMarker: "none",
			Support: Support{DiagnosticsBundleFields: []string{}, RedactionRules: []string{}, IssueCategories: []string{}, EscalationURL: repository + "/issues", KillSwitchVisibility: "visible", RecoveryInstructions: "Reinstall the approved release."},
			Targets: []Target{{
				AppInfo:  AppInfoAsset{AssetID: 102, AssetName: appID + "-" + version + "-windows-x86_64.app-info.json", AssetURL: repository + "/releases/download/" + tag + "/" + appID + "-" + version + "-windows-x86_64.app-info.json", Size: 1024, SHA256: strings.Repeat("d", 64)},
				TargetID: "windows-x86_64", OS: "windows", Arch: "x86_64", AssetID: 101,
				AssetName: appID + "-" + version + "-windows-x86_64.nimiapp",
				AssetURL:  repository + "/releases/download/" + tag + "/" + appID + "-" + version + "-windows-x86_64.nimiapp",
				Size:      2000, SHA256: strings.Repeat("d", 64), RuntimeEntry: "payload/example-app.exe",
				ProvenanceAttestationRefs: []string{"https://api.github.com/repos/publisher/example-app/attestations/sha256:" + strings.Repeat("d", 64)},
				ExecutionProfileRef:       "windows-user-mode-as-invoker-v1",
				NativeTrust:               NativeTrust{WindowsCodeSigning: "unsigned", MacOSNotarization: "not-applicable"},
			}},
		},
	}
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func response(status int, body string) *http.Response {
	return responseBytes(status, []byte(body))
}

func responseBytes(status int, body []byte) *http.Response {
	return &http.Response{
		StatusCode:    status,
		Header:        make(http.Header),
		Body:          io.NopCloser(strings.NewReader(string(body))),
		ContentLength: int64(len(body)),
	}
}

func TestDenialObservedAfterValidationPreventsLocalCommit(t *testing.T) {
	ctx := context.Background()
	d := validDescriptorDocument()
	src := validMemorySource(t, testRevisionA, d)
	c := src.client()
	s, err := c.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	approved, err := s.Resolve(ctx, d.Candidate.AppID, "windows-x86_64", "windows", "x86_64")
	if err != nil {
		t.Fatal(err)
	}
	approved, err = c.Revalidate(ctx, approved.Selector)
	if err != nil {
		t.Fatal(err)
	}
	idx := validIndexDocument(d)
	row := idx.Apps[d.Candidate.AppID]
	reason := "stopped"
	row.KillSwitch = KillSwitch{Active: true, Revision: 1, Reason: &reason}
	idx.Apps[d.Candidate.AppID] = row
	src.revision = testRevisionB
	src.documents[indexDocumentPath] = mustJSON(t, idx)
	if _, err = c.Load(ctx); err != nil {
		t.Fatal(err)
	}
	if err = c.WithCurrentTarget(ctx, approved, false, func() error { t.Fatal("committed a stale allow"); return nil }); !errors.Is(err, ErrPolicyBlocked) {
		t.Fatal(err)
	}
}

func TestPolicyChangeWhileResolvingDescriptor(t *testing.T) {
	ctx := context.Background()
	d := validDescriptorDocument()
	src := validMemorySource(t, testRevisionA, d)
	client := src.client()
	feed := client.httpClient.Transport
	client.httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if strings.Contains(r.URL.Path, "/descriptors/") {
			index := validIndexDocument(d)
			row := index.Apps[d.Candidate.AppID]
			reason := "verified policy change"
			row.KillSwitch = KillSwitch{Active: true, Revision: 1, Reason: &reason}
			index.Apps[d.Candidate.AppID] = row
			src.documents[indexDocumentPath] = mustJSON(t, index)
			src.revision = testRevisionB
			if _, err := client.Load(ctx); err != nil {
				t.Fatal(err)
			}
		}
		return feed.RoundTrip(r)
	})
	snapshot, err := client.Load(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = snapshot.Resolve(ctx, d.Candidate.AppID, "windows-x86_64", "windows", "x86_64"); !errors.Is(err, ErrPolicyBlocked) {
		t.Fatalf("issued stale choice after observed denial: %v", err)
	}
}
