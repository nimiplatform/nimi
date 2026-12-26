package publicappregistry

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"regexp"
	goruntime "runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/dlclark/regexp2"
	"github.com/nimiplatform/nimi/runtime/internal/appidentity"
	"github.com/nimiplatform/nimi/runtime/internal/appsafety"
	"github.com/nimiplatform/nimi/runtime/internal/jsonstrict"
	jsonschema "github.com/santhosh-tekuri/jsonschema/v6"
	"golang.org/x/mod/semver"
)

const (
	ManagedWebTargetID            = "desktop-universal"
	ManagedWebExecutionProfileRef = "nimi-managed-web-v1"
	ManagedWebRuntimeEntry        = "payload/index.html"
)

const (
	canonicalRepository      = "nimiplatform/nimi-app-registry"
	canonicalSchemaDraftID   = "https://json-schema.org/draft/2020-12/schema"
	canonicalCommonSchemaID  = "https://registry.nimi.ai/schema/common.schema.json"
	canonicalIndexSchemaID   = "https://registry.nimi.ai/schema/index.schema.json"
	canonicalDescriptorID    = "https://registry.nimi.ai/schema/approved-descriptor.schema.json"
	commonSchemaPath         = "schema/common.schema.json"
	indexSchemaPath          = "schema/index.schema.json"
	descriptorSchemaPath     = "schema/approved-descriptor.schema.json"
	indexDocumentPath        = "index.json"
	maxIndexDocumentBytes    = int64(4 * 1024 * 1024)
	maxDescriptorDocumentLen = int64(1024 * 1024)
	canonicalRequestTimeout  = 15 * time.Second
	approvedSelectorPrefix   = "nats_v1_"
)

var (
	ErrInvalidRegistrySnapshot = errors.New("invalid public App Registry snapshot")
	ErrCatalogAppNotFound      = errors.New("public App Registry entry not found")
	ErrCatalogTargetNotFound   = errors.New("public App Registry target not found")
	ErrInvalidSelector         = errors.New("invalid approved target selector")
	ErrStaleSelection          = errors.New("approved target selection is stale")
	ErrPolicyBlocked           = errors.New("public App Registry target is policy blocked")
	ErrRegistryUnavailable     = errors.New("public App Registry is unavailable")

	commitSHAPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)
	versionPattern   = regexp.MustCompile(`^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$`)
	targetIDPattern  = regexp.MustCompile(`^[a-z0-9]+(?:[_-][a-z0-9]+)*$`)
)

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-eco-002b
// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-014a

type denySchemaLoader struct{}

func (denySchemaLoader) Load(rawURL string) (any, error) {
	return nil, fmt.Errorf("load undeclared public App Registry schema %s: %w", rawURL, ErrInvalidRegistrySnapshot)
}

type ecmaRegexp regexp2.Regexp

func (re *ecmaRegexp) MatchString(value string) bool {
	matched, err := (*regexp2.Regexp)(re).MatchString(value)
	return err == nil && matched
}

func (re *ecmaRegexp) String() string {
	return (*regexp2.Regexp)(re).String()
}

func compileECMARegexp(expression string) (jsonschema.Regexp, error) {
	re, err := regexp2.Compile(expression, regexp2.ECMAScript)
	if err != nil {
		return nil, err
	}
	re.MatchTimeout = 100 * time.Millisecond
	return (*ecmaRegexp)(re), nil
}

func (c *Client) ListCurrentPlatformTargets(ctx context.Context) ([]BrowseTarget, error) {
	host, os, arch, err := CurrentPlatformTarget()
	if err != nil {
		return nil, err
	}
	snapshot, err := c.Load(ctx)
	if err != nil {
		return nil, err
	}
	return snapshot.ListVisible(ctx, host, os, arch)
}

// CurrentPlatformTarget exposes this Runtime's implemented target to its own
// package lifecycle. It accepts no caller-selected platform override.
func CurrentPlatformTarget() (string, string, string, error) {
	return currentPlatformTarget(goruntime.GOOS, goruntime.GOARCH)
}

func currentPlatformTarget(goos, goarch string) (string, string, string, error) {
	if goos == "windows" && goarch == "amd64" {
		return "windows-x86_64", "windows", "x86_64", nil
	}
	if goos == "darwin" && goarch == "arm64" {
		return "macos-aarch64", "macos", "arm64", nil
	}
	return "", "", "", fmt.Errorf("public App Catalog is unavailable for %s/%s: %w", goos, goarch, ErrCatalogTargetNotFound)
}

// Snapshot contains only the signed approval index. No descriptor I/O while browsing.
type Snapshot struct {
	client   *Client
	revision string
	index    registryIndexDocument
	raw      []byte
}

// Policy distinguishes absence in the complete index from presentation filters.
func (s *Snapshot) Policy(appID string) (KillSwitch, bool) {
	row, ok := s.index.Apps[appID]
	return cloneKillSwitch(row.KillSwitch), ok
}

func (s *Snapshot) Revision() string {
	if s == nil {
		return ""
	}
	return s.revision
}

// TargetCompatibleWithPlatform reports whether an admitted Registry target can
// run on the given host platform (exact platform-native match or managed-web
// desktop-universal on any supported desktop host).
func TargetCompatibleWithPlatform(target Target, expectedOS, expectedArch string) bool {
	if !validTargetPlatform(expectedOS, expectedArch) {
		return false
	}
	if target.OS == expectedOS && target.Arch == expectedArch {
		return true
	}
	return target.TargetID == ManagedWebTargetID && target.OS == "any" && target.Arch == "any" &&
		target.ExecutionProfileRef == ManagedWebExecutionProfileRef
}

func (s *Snapshot) selectTarget(row registryAppRow, host string) (string, descriptorPointer) {
	id := host
	ptr := row.Targets[host]
	if web, ok := row.Targets[ManagedWebTargetID]; ok && (ptr.Version == "" || semver.Compare("v"+web.Version, "v"+ptr.Version) >= 0) {
		id, ptr = ManagedWebTargetID, web
	}
	return id, ptr
}

// ListVisible returns discovery facts only. Selectors require a verified descriptor.
func (s *Snapshot) ListVisible(ctx context.Context, host, os, arch string) ([]BrowseTarget, error) {
	if !validTargetPlatform(os, arch) || !targetIDPattern.MatchString(host) {
		return nil, ErrInvalidRegistrySnapshot
	}
	result := make([]BrowseTarget, 0, len(s.index.Apps))
	for appID, row := range s.index.Apps {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		id, ptr := s.selectTarget(row, host)
		if (row.Visibility != "public" || ptr.Version == "") && !row.KillSwitch.Active {
			continue
		}
		t := BrowseTarget{AppID: appID, Version: ptr.Version, TargetID: id, OS: os, Arch: arch,
			ObservedRegistryRevision: s.revision, Origin: row.Origin, Upstream: cloneProductUpstream(row.Upstream), KillSwitch: cloneKillSwitch(row.KillSwitch)}
		if id == ManagedWebTargetID {
			t.OS, t.Arch = "any", "any"
		}
		if ptr.Version != "" {
			t.DescriptorID = appID + "@" + ptr.Version
		}
		result = append(result, t)
	}
	sort.Slice(result, func(i, j int) bool { return result[i].AppID < result[j].AppID })
	return result, nil
}

type ApprovedTargetSelector struct {
	descriptorID           string
	targetID               string
	observedRegistryCommit string
	descriptorSHA256       string
	descriptorBytes        int64
	storedIdentity         bool
}

func (s ApprovedTargetSelector) DescriptorID() string           { return s.descriptorID }
func (s ApprovedTargetSelector) TargetID() string               { return s.targetID }
func (s ApprovedTargetSelector) ObservedRegistryCommit() string { return s.observedRegistryCommit }

// NeedsDescriptorPin identifies a local release identity that predates signed
// objects. It is never selectable by an external request.
func (s ApprovedTargetSelector) NeedsDescriptorPin() bool {
	return s.storedIdentity && s.descriptorSHA256 == ""
}

func (s ApprovedTargetSelector) WithCommittedPin(hash string, size int64) (ApprovedTargetSelector, error) {
	if !s.NeedsDescriptorPin() || !sha256Text(hash) || size <= 0 || size > maxDescriptorDocumentLen {
		return ApprovedTargetSelector{}, ErrInvalidSelector
	}
	s.descriptorSHA256, s.descriptorBytes = hash, size
	return s, nil
}

func (s ApprovedTargetSelector) Encode() (string, error) {
	if !s.valid() {
		return "", ErrInvalidSelector
	}
	encode := base64.RawURLEncoding.EncodeToString
	identity := approvedSelectorPrefix + encode([]byte(s.descriptorID)) + "." + encode([]byte(s.targetID)) + "." + encode([]byte(s.observedRegistryCommit))
	if s.storedIdentity {
		return identity, nil
	}
	return identity + "." + s.descriptorSHA256 + "." + strconv.FormatInt(s.descriptorBytes, 10), nil
}

func ParseApprovedTargetSelector(value string) (ApprovedTargetSelector, error) {
	return parseReference(value, false)
}

// ParseCommittedReference reads only installation-owned release and queue identities.
// A stored identity is never accepted on an action RPC or used as an asset locator.
func ParseCommittedReference(value string) (ApprovedTargetSelector, error) {
	return parseReference(value, true)
}

func parseReference(value string, committed bool) (ApprovedTargetSelector, error) {
	if !strings.HasPrefix(value, approvedSelectorPrefix) || value != strings.TrimSpace(value) {
		return ApprovedTargetSelector{}, ErrInvalidSelector
	}
	parts := strings.Split(strings.TrimPrefix(value, approvedSelectorPrefix), ".")
	if len(parts) != 5 && !(committed && len(parts) == 3) {
		return ApprovedTargetSelector{}, ErrInvalidSelector
	}
	decode := func(part string) (string, error) {
		raw, err := base64.RawURLEncoding.DecodeString(part)
		if err != nil || len(raw) == 0 {
			return "", ErrInvalidSelector
		}
		return string(raw), nil
	}
	descriptorID, err := decode(parts[0])
	if err != nil {
		return ApprovedTargetSelector{}, err
	}
	targetID, err := decode(parts[1])
	if err != nil {
		return ApprovedTargetSelector{}, err
	}
	revision, err := decode(parts[2])
	if err != nil {
		return ApprovedTargetSelector{}, err
	}
	selector := ApprovedTargetSelector{descriptorID: descriptorID, targetID: targetID, observedRegistryCommit: revision, storedIdentity: len(parts) == 3}
	if !selector.storedIdentity {
		selector.descriptorSHA256 = parts[3]
		selector.descriptorBytes, err = strconv.ParseInt(parts[4], 10, 64)
		if err != nil {
			return ApprovedTargetSelector{}, ErrInvalidSelector
		}
	}
	canonical, err := selector.Encode()
	if err != nil || canonical != value {
		return ApprovedTargetSelector{}, ErrInvalidSelector
	}
	return selector, nil
}

func (s ApprovedTargetSelector) valid() bool {
	return validDescriptorID(s.descriptorID) && targetIDPattern.MatchString(s.targetID) &&
		commitSHAPattern.MatchString(s.observedRegistryCommit) && (s.storedIdentity || sha256Text(s.descriptorSHA256) && s.descriptorBytes > 0 && s.descriptorBytes <= maxDescriptorDocumentLen)
}

type KillSwitch struct {
	Active   bool    `json:"active"`
	Reason   *string `json:"reason"`
	Revision uint64  `json:"revision"`
}

type PolicyBlockedError struct {
	Reason   string
	Revision uint64
}

func (e *PolicyBlockedError) Error() string {
	return fmt.Sprintf("%s: revision=%d reason=%s", ErrPolicyBlocked, e.Revision, e.Reason)
}

func (e *PolicyBlockedError) Unwrap() error { return ErrPolicyBlocked }

type Publisher struct {
	GitHubNamespace string  `json:"github_namespace"`
	NamespaceKind   string  `json:"namespace_kind"`
	Assurance       string  `json:"assurance"`
	VerifiedDomain  *string `json:"verified_domain_ref"`
	KYCRef          *string `json:"kyc_ref"`
}

type LicenseFile struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

type SourceLicense struct {
	SPDXExpression string        `json:"spdx_expression"`
	Files          []LicenseFile `json:"files"`
}

type Source struct {
	Repository string        `json:"repository"`
	License    SourceLicense `json:"license"`
}

type Release struct {
	Tag              string `json:"tag"`
	TagProtectionRef string `json:"tag_protection_ref"`
	CommitSHA        string `json:"commit_sha"`
	ReleaseID        int64  `json:"release_id"`
	ReleaseURL       string `json:"release_url"`
	ReleaseNotesURL  string `json:"release_notes_url"`
	Immutable        bool   `json:"immutable"`
	Prerelease       bool   `json:"prerelease"`
}

type Package struct {
	Kind             string `json:"kind"`
	RuntimeKind      string `json:"runtime_kind"`
	RegistrationMode string `json:"registration_mode"`
	SandboxRef       string `json:"sandbox_ref"`
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-028a
type StorageDisclosure struct {
	PathPattern      string `json:"path_pattern"`
	Purpose          string `json:"purpose"`
	ExpectedSizeBand string `json:"expected_size_band"`
}

type StoragePolicy struct {
	Kind                string              `json:"kind"`
	OSStorageDisclosure []StorageDisclosure `json:"os_storage_disclosure"`
}

type Support struct {
	DiagnosticsBundleFields []string `json:"diagnostics_bundle_fields"`
	RedactionRules          []string `json:"redaction_rules"`
	IssueCategories         []string `json:"issue_categories"`
	EscalationURL           string   `json:"escalation_url"`
	KillSwitchVisibility    string   `json:"kill_switch_visibility"`
	RecoveryInstructions    string   `json:"recovery_instructions"`
}

type NativeTrust struct {
	SigningSubject          *string `json:"signing_subject"`
	ObservedSubject         *string `json:"observed_subject"`
	EntitlementsRef         *string `json:"entitlements_ref"`
	WindowsCodeSigning      string  `json:"windows_code_signing"`
	MacOSNotarization       string  `json:"macos_notarization"`
	MacOSDeveloperIDSubject *string `json:"macos_developer_id_subject"`
}

type AppInfoAsset struct {
	AssetID   int64  `json:"asset_id"`
	AssetName string `json:"asset_name"`
	AssetURL  string `json:"asset_url"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
}

type Target struct {
	AppInfo                   AppInfoAsset `json:"app_info"`
	TargetID                  string       `json:"target_id"`
	OS                        string       `json:"os"`
	Arch                      string       `json:"arch"`
	AssetID                   int64        `json:"asset_id"`
	AssetName                 string       `json:"asset_name"`
	AssetURL                  string       `json:"asset_url"`
	Size                      int64        `json:"size"`
	SHA256                    string       `json:"sha256"`
	RuntimeEntry              string       `json:"runtime_entry"`
	PayloadRootDigest         string       `json:"payload_root_digest,omitempty"`
	ProvenanceAttestationRefs []string     `json:"provenance_attestation_refs"`
	ExecutionProfileRef       string       `json:"execution_profile_ref"`
	NativeTrust               NativeTrust  `json:"native_trust"`
}

type Review struct {
	Decision           string `json:"decision"`
	AdjudicatorLogin   string `json:"adjudicator_login"`
	AdjudicatorActorID int64  `json:"adjudicator_actor_id"`
	ReasonCode         string `json:"reason_code"`
	DecidedAt          string `json:"decided_at"`
}

type DependencyAssurance struct {
	LockfileReviewed bool    `json:"lockfile_reviewed"`
	SBOMRef          *string `json:"sbom_ref"`
}

type Admission struct {
	OrdinaryReleaseProof bool                `json:"ordinary_release_proof"`
	TrustTier            string              `json:"trust_tier"`
	BuildAssurance       string              `json:"build_assurance"`
	DependencyAssurance  DependencyAssurance `json:"dependency_assurance"`
	Review               Review              `json:"review"`
}

type ProductUpstream struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

type ResolvedApprovedTarget struct {
	DescriptorSHA256       string
	DescriptorBytes        int64
	Selector               ApprovedTargetSelector
	RegistryRevision       string
	DescriptorID           string
	AppID                  string
	DisplayName            string
	Version                string
	Visibility             string
	Origin                 string
	Upstream               *ProductUpstream
	KillSwitch             KillSwitch
	Publisher              Publisher
	Source                 Source
	Release                Release
	Package                Package
	Admission              Admission
	AppAccess              []string
	CapabilityContractRefs []string
	StoragePolicy          StoragePolicy
	UpdateChannel          string
	RollbackMarker         string
	Support                Support
	Target                 Target
	// Publisher safety declaration as admitted; nil means undeclared.
	SafetyProfile *appsafety.Profile
}

type registryIndexDocument struct {
	SchemaVersion int                       `json:"schema"`
	Apps          map[string]registryAppRow `json:"apps"`
}
type registryAppRow struct {
	Visibility string                       `json:"visibility"`
	Origin     string                       `json:"origin"`
	Upstream   *ProductUpstream             `json:"upstream,omitempty"`
	KillSwitch KillSwitch                   `json:"kill_switch"`
	Targets    map[string]descriptorPointer `json:"targets"`
}
type descriptorPointer struct {
	Version string `json:"version"`
	SHA256  string `json:"descriptor_sha256"`
	Bytes   int64  `json:"descriptor_bytes"`
}

type publisherSubmission struct {
	PullNumber int64  `json:"pull_number"`
	Path       string `json:"path"`
	HeadSHA    string `json:"head_sha"`
}

type aggregateAsset struct {
	AssetID   int64  `json:"asset_id"`
	AssetName string `json:"asset_name"`
	AssetURL  string `json:"asset_url"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
}

type approvedCandidate struct {
	AppID                  string         `json:"app_id"`
	DisplayName            string         `json:"display_name"`
	Version                string         `json:"version"`
	Publisher              Publisher      `json:"publisher"`
	Source                 Source         `json:"source"`
	Release                Release        `json:"release"`
	Aggregate              aggregateAsset `json:"aggregate"`
	Package                Package        `json:"package"`
	AppAccess              []string       `json:"app_access"`
	CapabilityContractRefs []string       `json:"capability_contract_refs"`
	StoragePolicy          StoragePolicy  `json:"storage_policy"`
	UpdateChannel          string         `json:"update_channel"`
	RollbackMarker         string         `json:"rollback_marker"`
	Support                Support        `json:"support"`
	Targets                []Target       `json:"targets"`
	// Optional in the shared schema_version 1 descriptor; historical descriptors omit it.
	SafetyProfile *appsafety.Profile `json:"safety_profile,omitempty"`
}

type approvedDescriptorDocument struct {
	SchemaVersion       int                 `json:"schema_version"`
	DescriptorID        string              `json:"descriptor_id"`
	PublisherSubmission publisherSubmission `json:"publisher_submission"`
	Admission           Admission           `json:"admission"`
	Candidate           approvedCandidate   `json:"candidate"`
}

type registrySchemas struct {
	index      *jsonschema.Schema
	descriptor *jsonschema.Schema
}

func (s *Snapshot) Resolve(ctx context.Context, appID, targetID, os, arch string) (ResolvedApprovedTarget, error) {
	row, ok := s.index.Apps[appID]
	if !ok {
		return ResolvedApprovedTarget{}, ErrCatalogAppNotFound
	}
	if row.KillSwitch.Active {
		return ResolvedApprovedTarget{}, blockedError(row.KillSwitch)
	}
	if row.Visibility != "public" {
		return ResolvedApprovedTarget{}, ErrCatalogAppNotFound
	}
	ptr, ok := row.Targets[targetID]
	if !ok {
		return ResolvedApprovedTarget{}, ErrCatalogTargetNotFound
	}
	sel := ApprovedTargetSelector{descriptorID: appID + "@" + ptr.Version, targetID: targetID, observedRegistryCommit: s.revision, descriptorSHA256: ptr.SHA256, descriptorBytes: ptr.Bytes}
	resolved, err := s.readTarget(ctx, sel, appID, row, ptr, false)
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	if !TargetCompatibleWithPlatform(resolved.Target, os, arch) {
		return ResolvedApprovedTarget{}, ErrCatalogTargetNotFound
	}
	return resolved, nil
}

func blockedError(k KillSwitch) error {
	reason := ""
	if k.Reason != nil {
		reason = *k.Reason
	}
	return &PolicyBlockedError{Reason: reason, Revision: k.Revision}
}

func (s *Snapshot) readTarget(ctx context.Context, sel ApprovedTargetSelector, appID string, row registryAppRow, ptr descriptorPointer, repair bool) (ResolvedApprovedTarget, error) {
	if s.client.policy != nil {
		if err := s.client.policy.CheckInstalledDenial(ctx, appID); err != nil {
			return ResolvedApprovedTarget{}, err
		}
	}
	d, err := s.client.descriptor(ctx, ptr)
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	if d.DescriptorID != sel.descriptorID {
		return ResolvedApprovedTarget{}, ErrInvalidRegistrySnapshot
	}
	t, err := validateDescriptor(d, expectedDescriptorPath(appID, ptr.Version), appID, sel.targetID)
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	result := resolvedApprovedTarget(sel, d, t, row, sel.observedRegistryCommit)
	result.DescriptorSHA256 = ptr.SHA256
	result.DescriptorBytes = ptr.Bytes
	// A concurrent policy check may have superseded us while the descriptor was in flight.
	s.client.mu.Lock()
	defer s.client.mu.Unlock()
	if err := s.client.currentTargetLocked(ctx, result, repair, s); err != nil {
		return ResolvedApprovedTarget{}, err
	}
	return result, nil
}

func (c *Client) ResolveApproved(ctx context.Context, appID, targetID, version string) (ResolvedApprovedTarget, error) {
	host, os, arch, err := CurrentPlatformTarget()
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	if !appidentity.Valid(appID) || !versionPattern.MatchString(version) || (targetID != host && targetID != ManagedWebTargetID) {
		return ResolvedApprovedTarget{}, ErrInvalidSelector
	}
	s, err := c.Load(ctx)
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	row, ok := s.index.Apps[appID]
	if !ok {
		return ResolvedApprovedTarget{}, ErrCatalogAppNotFound
	}
	if row.KillSwitch.Active {
		return ResolvedApprovedTarget{}, blockedError(row.KillSwitch)
	}
	id, ptr := s.selectTarget(row, host)
	if row.Visibility != "public" || id != targetID || ptr.Version != version {
		return ResolvedApprovedTarget{}, ErrStaleSelection
	}
	return s.Resolve(ctx, appID, id, os, arch)
}

// Revalidate never substitutes a newer pointer for the user's selection.
func (c *Client) Revalidate(ctx context.Context, sel ApprovedTargetSelector) (ResolvedApprovedTarget, error) {
	if !sel.valid() {
		return ResolvedApprovedTarget{}, ErrInvalidSelector
	}
	appID, _ := descriptorAppID(sel.descriptorID)
	s, err := c.Load(ctx)
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	row, ok := s.index.Apps[appID]
	if !ok {
		return ResolvedApprovedTarget{}, ErrCatalogAppNotFound
	}
	if row.KillSwitch.Active {
		return ResolvedApprovedTarget{}, blockedError(row.KillSwitch)
	}
	ptr, ok := row.Targets[sel.targetID]
	if !ok || row.Visibility != "public" || appID+"@"+ptr.Version != sel.descriptorID || (!sel.storedIdentity && (ptr.SHA256 != sel.descriptorSHA256 || ptr.Bytes != sel.descriptorBytes)) {
		return ResolvedApprovedTarget{}, ErrStaleSelection
	}
	return s.readTarget(ctx, sel, appID, row, ptr, false)
}

// CheckInstalled checks application policy, not whether the original version is still latest.
func (c *Client) CheckInstalled(ctx context.Context, sel ApprovedTargetSelector) (KillSwitch, *Snapshot, error) {
	appID, ok := descriptorAppID(sel.descriptorID)
	if !ok {
		return KillSwitch{}, nil, ErrInvalidSelector
	}
	s, err := c.Load(ctx)
	if err != nil {
		return KillSwitch{}, nil, err
	}
	policy, present := s.Policy(appID)
	if !present {
		return KillSwitch{}, s, ErrCatalogAppNotFound
	}
	if policy.Active {
		return policy, s, blockedError(policy)
	}
	return policy, s, nil
}

// RevalidateInstalled is only for a repair of an already committed, exact subject.
func (c *Client) RevalidateInstalled(ctx context.Context, sel ApprovedTargetSelector) (ResolvedApprovedTarget, error) {
	if !sel.valid() {
		return ResolvedApprovedTarget{}, ErrInvalidSelector
	}
	s, err := c.Load(ctx)
	if err != nil {
		return ResolvedApprovedTarget{}, err
	}
	return s.InstalledTarget(ctx, sel)
}

// InstalledTarget resolves an existing installation against this same policy view.
func (s *Snapshot) InstalledTarget(ctx context.Context, sel ApprovedTargetSelector) (ResolvedApprovedTarget, error) {
	appID, _ := descriptorAppID(sel.descriptorID)
	row, ok := s.index.Apps[appID]
	if !ok {
		return ResolvedApprovedTarget{}, ErrCatalogAppNotFound
	}
	if row.KillSwitch.Active {
		return ResolvedApprovedTarget{}, blockedError(row.KillSwitch)
	}
	ptr := descriptorPointer{Version: strings.TrimPrefix(sel.descriptorID, appID+"@"), SHA256: sel.descriptorSHA256, Bytes: sel.descriptorBytes}
	if sel.NeedsDescriptorPin() {
		// Only an identical, still-approved immutable release can supply a missing pin.
		var found bool
		for _, active := range row.Targets {
			if active.Version == ptr.Version {
				ptr = active
				found = true
				break
			}
		}
		if !found {
			return ResolvedApprovedTarget{}, ErrStaleSelection
		}
	}
	return s.readTarget(ctx, sel, appID, row, ptr, true)
}

func resolvedApprovedTarget(selector ApprovedTargetSelector, descriptor approvedDescriptorDocument, target Target, row registryAppRow, revision string) ResolvedApprovedTarget {
	candidate := descriptor.Candidate
	return ResolvedApprovedTarget{
		Selector: selector, RegistryRevision: revision, DescriptorID: descriptor.DescriptorID,
		AppID: candidate.AppID, DisplayName: candidate.DisplayName, Version: candidate.Version,
		Visibility: row.Visibility, Origin: row.Origin, Upstream: cloneProductUpstream(row.Upstream),
		KillSwitch: cloneKillSwitch(row.KillSwitch),
		Publisher:  candidate.Publisher, Source: cloneSource(candidate.Source), Release: candidate.Release,
		Package: candidate.Package, Admission: descriptor.Admission,
		AppAccess:              append([]string(nil), candidate.AppAccess...),
		CapabilityContractRefs: append([]string(nil), candidate.CapabilityContractRefs...),
		StoragePolicy:          cloneStoragePolicy(candidate.StoragePolicy), UpdateChannel: candidate.UpdateChannel,
		RollbackMarker: candidate.RollbackMarker, Support: cloneSupport(candidate.Support), Target: cloneTarget(target),
		SafetyProfile: appsafety.Clone(candidate.SafetyProfile),
	}
}

func cloneProductUpstream(value *ProductUpstream) *ProductUpstream {
	if value == nil {
		return nil
	}
	copied := *value
	return &copied
}

func cloneKillSwitch(value KillSwitch) KillSwitch {
	result := value
	if value.Reason != nil {
		reason := *value.Reason
		result.Reason = &reason
	}
	return result
}

func cloneSource(value Source) Source {
	result := value
	result.License.Files = append([]LicenseFile(nil), value.License.Files...)
	return result
}

func cloneStoragePolicy(value StoragePolicy) StoragePolicy {
	result := value
	result.OSStorageDisclosure = append([]StorageDisclosure(nil), value.OSStorageDisclosure...)
	return result
}

func cloneSupport(value Support) Support {
	result := value
	result.DiagnosticsBundleFields = append([]string(nil), value.DiagnosticsBundleFields...)
	result.RedactionRules = append([]string(nil), value.RedactionRules...)
	result.IssueCategories = append([]string(nil), value.IssueCategories...)
	return result
}

func cloneTarget(value Target) Target {
	result := value
	result.ProvenanceAttestationRefs = append([]string(nil), value.ProvenanceAttestationRefs...)
	return result
}

func loadSchemas(source fs.FS) (registrySchemas, error) {
	documents := []struct {
		path string
		id   string
	}{
		{path: commonSchemaPath, id: canonicalCommonSchemaID},
		{path: indexSchemaPath, id: canonicalIndexSchemaID},
		{path: descriptorSchemaPath, id: canonicalDescriptorID},
	}
	compiler := jsonschema.NewCompiler()
	compiler.DefaultDraft(jsonschema.Draft2020)
	compiler.AssertFormat()
	compiler.UseRegexpEngine(compileECMARegexp)
	compiler.UseLoader(denySchemaLoader{})
	for _, document := range documents {
		raw, err := fs.ReadFile(source, document.path)
		if err != nil {
			return registrySchemas{}, fmt.Errorf("read public App Registry schema %s: %w", document.path, err)
		}
		value, err := decodeSchemaResource(raw, document.id)
		if err != nil {
			return registrySchemas{}, fmt.Errorf("decode public App Registry schema %s: %w", document.path, err)
		}
		if err := compiler.AddResource(document.id, value); err != nil {
			return registrySchemas{}, fmt.Errorf("add public App Registry schema %s: %w", document.path, err)
		}
	}
	indexSchema, err := compiler.Compile(canonicalIndexSchemaID)
	if err != nil {
		return registrySchemas{}, fmt.Errorf("compile public App Registry index schema: %w", errors.Join(ErrInvalidRegistrySnapshot, err))
	}
	descriptorSchema, err := compiler.Compile(canonicalDescriptorID)
	if err != nil {
		return registrySchemas{}, fmt.Errorf("compile public App Registry descriptor schema: %w", errors.Join(ErrInvalidRegistrySnapshot, err))
	}
	return registrySchemas{index: indexSchema, descriptor: descriptorSchema}, nil
}

func decodeSchemaResource(raw []byte, expectedID string) (any, error) {
	if err := jsonstrict.RejectDuplicateKeys(raw); err != nil {
		return nil, errors.Join(ErrInvalidRegistrySnapshot, err)
	}
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return nil, errors.Join(ErrInvalidRegistrySnapshot, err)
	}
	object, ok := value.(map[string]any)
	if !ok || object["$schema"] != canonicalSchemaDraftID || object["$id"] != expectedID {
		return nil, ErrInvalidRegistrySnapshot
	}
	return value, nil
}

func validateSchemaDocument(schema *jsonschema.Schema, raw []byte) error {
	if schema == nil {
		return ErrInvalidRegistrySnapshot
	}
	if err := jsonstrict.RejectDuplicateKeys(raw); err != nil {
		return errors.Join(ErrInvalidRegistrySnapshot, err)
	}
	value, err := jsonschema.UnmarshalJSON(bytes.NewReader(raw))
	if err != nil {
		return errors.Join(ErrInvalidRegistrySnapshot, err)
	}
	if err := schema.Validate(value); err != nil {
		return errors.Join(ErrInvalidRegistrySnapshot, err)
	}
	return nil
}

func descriptorAppID(descriptorID string) (string, bool) {
	separator := strings.LastIndexByte(descriptorID, '@')
	if separator <= 0 || separator == len(descriptorID)-1 {
		return "", false
	}
	appID := descriptorID[:separator]
	return appID, appidentity.Valid(appID)
}

func validDescriptorID(value string) bool {
	appID, ok := descriptorAppID(value)
	if !ok || len(value) > 200 {
		return false
	}
	return versionPattern.MatchString(value[len(appID)+1:])
}

func validTargetPlatform(osName, arch string) bool {
	return (osName == "windows" || osName == "macos") && (arch == "x86_64" || arch == "arm64")
}

func expectedDescriptorPath(appID, version string) string {
	return "descriptors/" + appID + "/" + version + ".json"
}
