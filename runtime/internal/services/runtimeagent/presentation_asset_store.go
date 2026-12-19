package runtimeagent

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"io/fs"
	"path"
	"strings"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/grpcerr"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/encoding/protojson"
)

const (
	maxPresentationAvatarAssetBytes     = 64 << 20
	maxPresentationBackgroundAssetBytes = 16 << 20
	maxPresentationLive2DExpandedBytes  = 128 << 20
	maxPresentationLive2DEntries        = 512
	presentationAssetStreamChunkBytes   = 1 << 20
	maxPresentationImportedAssets       = 3
)

func presentationAssetSizeLimit(role runtimev1.AgentPresentationAssetRole) (int, bool) {
	switch role {
	case runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR:
		return maxPresentationAvatarAssetBytes, true
	case motionRole:
		return 16 << 20, true
	case runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND:
		return maxPresentationBackgroundAssetBytes, true
	case runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK:
		return maxResourcePackArchiveBytes, true
	default:
		return 0, false
	}
}

type validatedPresentationAsset struct {
	ref           string
	role          runtimev1.AgentPresentationAssetRole
	contentFormat runtimev1.AgentPresentationFormat
	targetID      string
	targetVersion uint32
	fileName      string
	mediaType     string
	sha256        string
	content       []byte
	kind          string
}

type presentationAssetRecord struct {
	Ref           string
	LocalAgentRef string
	Role          runtimev1.AgentPresentationAssetRole
	ContentFormat runtimev1.AgentPresentationFormat
	FileName      string
	MediaType     string
	SHA256        string
	ByteLength    int
	Content       []byte
}

func presentationValidationError(reason runtimev1.ReasonCode, category, role, mediaType, contentFormat, message, actionHint string) error {
	metadata := map[string]string{"validation_category": category}
	if role != "" {
		metadata["asset_role"] = role
	}
	if mediaType != "" {
		metadata["media_type"] = mediaType
	}
	if contentFormat != "" {
		metadata["content_format"] = contentFormat
	}
	return grpcerr.WithReasonCodeOptions(codes.InvalidArgument, reason, grpcerr.ReasonOptions{
		ActionHint: actionHint,
		Message:    message,
		Metadata:   metadata,
	})
}

func validateCompletedPresentationAsset(localAgentRef string, role runtimev1.AgentPresentationAssetRole, fileName, mediaType, digestHex string, content []byte) (*validatedPresentationAsset, error) {
	kind, packEnvelope, err := validatePresentationAssetStructure(role, fileName, mediaType, content)
	if err != nil {
		return nil, err
	}
	refSuffix := digestHex[:12]
	if role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND {
		refDigest := sha256.Sum256(append([]byte(localAgentRef+"\x00"+presentationAssetRoleLabel(role)+"\x00"), content...))
		refSuffix = hex.EncodeToString(refDigest[:])[:12]
	}
	asset := &validatedPresentationAsset{
		ref:  presentationOfficialAssetRef(role, kind, refSuffix),
		role: role, fileName: fileName, mediaType: mediaType, sha256: digestHex,
		content: content, kind: kind,
	}
	if packEnvelope != nil {
		asset.targetID = packEnvelope.targetID
		asset.targetVersion = packEnvelope.targetVersion
	}
	return asset, nil
}

func validatePresentationAssetStructure(role runtimev1.AgentPresentationAssetRole, fileName, mediaType string, content []byte) (string, *validatedResourcePackEnvelope, error) {
	roleLabel := presentationAssetRoleLabel(role)
	lowerName := strings.ToLower(fileName)
	if role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK {
		if !strings.HasSuffix(lowerName, ".nimipack") || mediaType != resourcePackMediaType {
			return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_TYPE_INVALID, "type", roleLabel, mediaType, resourcePackTargetID, "Resource Pack material must be a .nimipack ZIP with the admitted media type.", "select_supported_resource_pack")
		}
		envelope, err := validatePresentationResourcePackArchive(content)
		if err != nil {
			return "", nil, err
		}
		return "resource-pack", envelope, nil
	}
	if role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND {
		if err := validatePresentationImage(lowerName, mediaType, content); err != nil {
			return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_TYPE_INVALID, "type", roleLabel, mediaType, "", "Background material must be a structurally valid PNG or JPEG image.", "select_supported_image_asset")
		}
		return "image", nil, nil
	}
	if role == motionRole {
		if strings.HasSuffix(lowerName, ".vrma") && mediaType == "model/gltf-binary" && validateWorkGLB(content, true, "") == nil {
			return "vrma", nil, nil
		}
		return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID, "structure", roleLabel, mediaType, "vrma", "Invalid VRM animation.", "select_valid_vrma")
	}
	if role != bodyRole {
		return "", nil, invalidAgentPresentationProfile()
	}
	if strings.HasSuffix(lowerName, ".glb") {
		if mediaType != "model/gltf-binary" {
			return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_TYPE_INVALID, "type", roleLabel, mediaType, "glb", "GLB requires a binary glTF media type.", "select_animated_glb")
		}
		if err := validateAnimatedGLB(content); err != nil {
			return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID, "structure", roleLabel, mediaType, "glb", err.Error(), "select_animated_glb")
		}
		return "glb", nil, nil
	}
	if strings.HasSuffix(lowerName, ".vrm") && mediaType == "model/gltf-binary" && validateWorkGLB(content, false, "") == nil {
		return "vrm", nil, nil
	}
	if strings.HasSuffix(lowerName, ".zip") && mediaType == "application/zip" {
		if err := validatePresentationLive2DArchive(content); err != nil {
			if err == errPresentationLive2DDependencyMissing {
				return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_DEPENDENCY_MISSING, "dependency", roleLabel, mediaType, "live2d", "Live2D package is missing a required model dependency.", "repair_live2d_package_dependencies")
			}
			return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_STRUCTURE_INVALID, "structure", roleLabel, mediaType, "live2d", "Live2D package structure is invalid.", "select_valid_live2d_package")
		}
		return "live2d", nil, nil
	}
	if err := validatePresentationImage(lowerName, mediaType, content); err == nil {
		return "image", nil, nil
	}
	return "", nil, presentationValidationError(runtimev1.ReasonCode_AGENT_PRESENTATION_ASSET_TYPE_INVALID, "type", roleLabel, mediaType, "", "Avatar material type is not supported by Runtime.", "select_supported_presentation_asset")
}

var errPresentationLive2DDependencyMissing = fmt.Errorf("live2d dependency missing")

func validatePresentationLive2DArchive(content []byte) error {
	reader, err := zip.NewReader(bytes.NewReader(content), int64(len(content)))
	if err != nil || len(reader.File) == 0 || len(reader.File) > maxPresentationLive2DEntries {
		return fmt.Errorf("invalid live2d zip")
	}
	files := make(map[string]*zip.File, len(reader.File))
	var modelPath string
	expanded := uint64(0)
	for _, file := range reader.File {
		name := path.Clean(strings.ReplaceAll(file.Name, `\\`, "/"))
		if name == "." || strings.HasPrefix(name, "/") || name == ".." || strings.HasPrefix(name, "../") || strings.ContainsAny(file.Name, "\\:\x00") || file.Mode()&fs.ModeSymlink != 0 {
			return fmt.Errorf("unsafe live2d archive path")
		}
		if file.FileInfo().IsDir() {
			continue
		}
		if name != file.Name || files[name] != nil {
			return fmt.Errorf("unsafe live2d archive path")
		}
		if file.UncompressedSize64 > maxPresentationLive2DExpandedBytes-expanded {
			return fmt.Errorf("live2d expanded size exceeds limit")
		}
		expanded += file.UncompressedSize64
		files[name] = file
		if strings.HasSuffix(strings.ToLower(name), ".model3.json") {
			if modelPath != "" {
				return fmt.Errorf("multiple live2d manifests")
			}
			modelPath = name
		}
	}
	if modelPath == "" {
		return errPresentationLive2DDependencyMissing
	}
	manifestBytes, err := readBoundedZipFile(files[modelPath], 2<<20)
	if err != nil {
		return err
	}
	var manifest struct {
		Version        int             `json:"Version"`
		FileReferences json.RawMessage `json:"FileReferences"`
	}
	if json.Unmarshal(manifestBytes, &manifest) != nil || manifest.Version < 3 || len(manifest.FileReferences) == 0 {
		return fmt.Errorf("invalid live2d manifest")
	}
	var refs any
	var required struct {
		Moc      string   `json:"Moc"`
		Textures []string `json:"Textures"`
	}
	if json.Unmarshal(manifest.FileReferences, &refs) != nil || json.Unmarshal(manifest.FileReferences, &required) != nil {
		return fmt.Errorf("invalid live2d file references")
	}
	if strings.TrimSpace(required.Moc) == "" || len(required.Textures) == 0 {
		return errPresentationLive2DDependencyMissing
	}
	dependencies := make([]string, 0)
	collectPresentationDependencyStrings(refs, "", &dependencies)
	base := path.Dir(modelPath)
	for _, dependency := range dependencies {
		resolved := path.Clean(path.Join(base, strings.ReplaceAll(dependency, `\\`, "/")))
		if path.IsAbs(dependency) || strings.ContainsAny(dependency, "\\:\x00") || resolved == ".." || strings.HasPrefix(resolved, "../") || files[resolved] == nil {
			return errPresentationLive2DDependencyMissing
		}
	}
	return nil
}

func collectPresentationDependencyStrings(value any, field string, out *[]string) {
	switch typed := value.(type) {
	case string:
		switch strings.ToLower(field) {
		case "moc", "textures", "physics", "pose", "displayinfo", "userdata", "file", "sound":
			if strings.TrimSpace(typed) != "" {
				*out = append(*out, typed)
			}
		}
	case []any:
		for _, item := range typed {
			collectPresentationDependencyStrings(item, field, out)
		}
	case map[string]any:
		for key, item := range typed {
			collectPresentationDependencyStrings(item, key, out)
		}
	}
}

func readBoundedZipFile(file *zip.File, limit int64) ([]byte, error) {
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = reader.Close() }()
	content, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil || int64(len(content)) > limit {
		return nil, fmt.Errorf("read live2d manifest: %w", err)
	}
	return content, nil
}

func validatePresentationImage(fileName, mediaType string, content []byte) error {
	if !((strings.HasSuffix(fileName, ".png") && mediaType == "image/png") ||
		((strings.HasSuffix(fileName, ".jpg") || strings.HasSuffix(fileName, ".jpeg")) && mediaType == "image/jpeg")) {
		return fmt.Errorf("unsupported image type")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(content))
	if err != nil || config.Width <= 0 || config.Height <= 0 || config.Width > 16384 || config.Height > 16384 ||
		(mediaType == "image/png" && format != "png") || (mediaType == "image/jpeg" && format != "jpeg") {
		return fmt.Errorf("invalid image structure")
	}
	return nil
}

func presentationAssetRoleLabel(role runtimev1.AgentPresentationAssetRole) string {
	switch role {
	case runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_AVATAR:
		return "avatar"
	case motionRole:
		return "motion"
	case runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND:
		return "background"
	case runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK:
		return "resource-pack"
	default:
		return ""
	}
}

func presentationOfficialAssetRef(role runtimev1.AgentPresentationAssetRole, kind, suffix string) string {
	if role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND {
		return "bg_" + suffix
	}
	if role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK {
		return "pack_" + suffix
	}
	return kind + "_" + suffix
}

func presentationAssetFormatCompatible(asset *validatedPresentationAsset, backend runtimev1.AgentPresentationFormat) bool {
	if asset != nil && asset.role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK {
		return asset.kind == "resource-pack" && asset.targetID == resourcePackTargetID && asset.targetVersion == resourcePackTargetVersion
	}
	if asset == nil || asset.role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_BACKGROUND {
		return asset != nil && asset.kind == "image"
	}
	switch backend {
	case glbFormat:
		return asset.kind == "glb"
	case vrmaFormat:
		return asset.kind == "vrma"
	case runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_VRM:
		return asset.kind == "vrm"
	case runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_LIVE2D:
		return asset.kind == "live2d"
	case runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_IMAGE:
		return asset.kind == "image"
	default:
		return false
	}
}

func (s *Service) presentationAssetExists(ctx context.Context, localAgentRef, assetRef string) (bool, error) {
	if s == nil || s.backend == nil {
		return false, fmt.Errorf("presentation asset store unavailable")
	}
	var marker int
	err := s.backend.DB().QueryRowContext(ctx, `SELECT 1 FROM runtime_agent_presentation_material WHERE asset_ref = ? AND local_agent_ref = ?`, assetRef, localAgentRef).Scan(&marker)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

func (s *Service) presentationAssetByRef(ctx context.Context, localAgentRef, assetRef string) (*presentationAssetRecord, bool, error) {
	if s == nil || s.backend == nil {
		return nil, false, fmt.Errorf("presentation asset store unavailable")
	}
	return readPresentationMaterial(s.backend.DB().QueryRowContext(ctx, materialQuery, assetRef, localAgentRef))
}

const materialQuery = `SELECT asset_ref, local_agent_ref, asset_role, content_format, file_name, media_type, sha256, byte_length, content FROM runtime_agent_presentation_material WHERE asset_ref = ? AND local_agent_ref = ?`

func readPresentationMaterial(row *sql.Row) (*presentationAssetRecord, bool, error) {
	record := &presentationAssetRecord{}
	var role, format, size any
	if err := row.Scan(&record.Ref, &record.LocalAgentRef, &role, &format, &record.FileName, &record.MediaType, &record.SHA256, &size, &record.Content); err != nil {
		if err == sql.ErrNoRows {
			return nil, false, nil
		}
		return nil, false, fmt.Errorf("query presentation asset: %w", err)
	}
	// SQLite can retain a non-integer value even in an INTEGER column.
	// Treat bad material metadata as an invalid record, not a database outage.
	r, rok := role.(int64)
	f, fok := format.(int64)
	n, nok := size.(int64)
	if rok && fok && nok && r == int64(int32(r)) && f == int64(int32(f)) && n == int64(len(record.Content)) {
		record.Role = runtimev1.AgentPresentationAssetRole(r)
		record.ContentFormat = runtimev1.AgentPresentationFormat(f)
		record.ByteLength = len(record.Content)
	}
	return record, true, nil
}

// Startup has exclusive access to the newly constructed Service. Validate the
// referenced works themselves, including missing rows and animation pairing.
func (s *Service) recoverPresentationAssetStore(ctx context.Context) error {
	if s == nil || s.backend == nil {
		return fmt.Errorf("presentation asset store unavailable")
	}
	for owner, entry := range s.agents {
		profile := entry.Agent.GetPresentationProfile()
		previous := entry.Agent.GetPreviousPresentationProfile()
		for i, p := range []*runtimev1.AgentPresentationProfile{profile, previous} {
			if p == nil {
				continue
			}
			_, _, err := s.validatedWork(ctx, owner, p, nil)
			if err == nil {
				continue
			}
			if status.Code(err) != codes.InvalidArgument {
				return fmt.Errorf("validate stored work: %w", err)
			}
			if i == 0 {
				entry.presentation.damageCurrent = true
			} else {
				raw, err := protojson.Marshal(p)
				if err != nil {
					return err
				}
				entry.presentation.previousRaw = string(raw)
				entry.Agent.PreviousPresentationProfile = nil
			}
		}
	}
	// Visit only known owners. Unattributed materials are never GC candidates.
	return s.backend.WriteTx(ctx, func(tx *sql.Tx) error {
		for owner, entry := range s.agents {
			if err := cleanupPresentationMaterials(tx, owner, entry); err != nil {
				return err
			}
		}
		return nil
	})
}

// Only validated materials are eligible for ordinary garbage collection.
// Replaced or corrupt records must not turn into another owner's resources.
func removableMaterial(record *presentationAssetRecord) bool {
	if !validCommittedAppearanceAsset(record, record.LocalAgentRef, record.Ref, record.Role) {
		return false
	}
	asset, err := validateCompletedPresentationAsset(record.LocalAgentRef, record.Role, record.FileName, record.MediaType, record.SHA256, record.Content)
	if err != nil || asset.ref != record.Ref {
		return false
	}
	if record.Role == backgroundRole {
		return record.ContentFormat == runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_IMAGE
	}
	if record.Role == runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK {
		return record.ContentFormat == runtimev1.AgentPresentationFormat_AGENT_PRESENTATION_FORMAT_UNSPECIFIED
	}
	return presentationAssetFormatCompatible(asset, record.ContentFormat)
}

const maxDamagedPresentationArchivesPerAgent = 1

func cleanupPresentationMaterials(tx *sql.Tx, owner string, entry *agentEntry) error {
	retained := make(map[string]bool)
	for _, p := range []*runtimev1.AgentPresentationProfile{entry.Agent.PresentationProfile, entry.Agent.PreviousPresentationProfile} {
		for _, ref := range presentationProfileAssetRefs(p) {
			retained[ref] = true
		}
	}
	retained[entry.Agent.GetResourcePackSelection().GetAssetRef()] = true
	rows, err := tx.Query(`SELECT asset_ref FROM runtime_agent_presentation_material WHERE local_agent_ref=?`, owner)
	if err != nil {
		return fmt.Errorf("list presentation assets for cleanup: %w", err)
	}
	var candidates []string
	for rows.Next() {
		var ref string
		if err := rows.Scan(&ref); err != nil {
			_ = rows.Close()
			return err
		}
		if !retained[ref] && validateAgentPresentationOpaqueRef(ref) == nil {
			candidates = append(candidates, ref)
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, ref := range candidates {
		record, ok, err := readPresentationMaterial(tx.QueryRow(materialQuery, ref, owner))
		if err != nil {
			return err
		}
		// An unreadable profile can still refer to a body, motion or background.
		// The independent Resource Pack selection has its own explicit reference.
		// Once the profile is readable and this row is owned by the exact Agent
		// and no longer retained, even a damaged row may be reclaimed safely (r166).
		if !ok || (record.Role != runtimev1.AgentPresentationAssetRole_AGENT_PRESENTATION_ASSET_ROLE_RESOURCE_PACK &&
			(entry.presentation.currentRaw != "" || entry.presentation.previousRaw != "")) {
			continue
		}
		if _, err := tx.Exec(`DELETE FROM runtime_agent_presentation_material WHERE local_agent_ref=? AND asset_ref=?`, owner, ref); err != nil {
			return fmt.Errorf("cleanup replaced presentation asset: %w", err)
		}
	}
	// Bound quarantined #damaged/ archives per owned Agent partition without touching unknown owners (r166).
	if _, err := tx.Exec(`DELETE FROM runtime_agent_presentation_material
		WHERE local_agent_ref = ? AND asset_ref LIKE '#damaged/%'
		AND rowid NOT IN (
			SELECT rowid FROM runtime_agent_presentation_material
			WHERE local_agent_ref = ? AND asset_ref LIKE '#damaged/%'
			ORDER BY created_at DESC, rowid DESC
			LIMIT ?
		)`, owner, owner, maxDamagedPresentationArchivesPerAgent); err != nil {
		return fmt.Errorf("bound damaged presentation archives: %w", err)
	}
	return nil
}

func presentationAssetCommitHook(owner string, imported map[runtimev1.AgentPresentationAssetRole]*validatedPresentationAsset, entry *agentEntry) runtimeAgentStateTxHook {
	return func(tx *sql.Tx) error {
		for _, asset := range imported {
			if asset == nil {
				continue
			}
			existing, ok, err := readPresentationMaterial(tx.QueryRow(materialQuery, asset.ref, owner))
			if err != nil {
				return err
			}
			if ok {
				if removableMaterial(existing) {
					if existing.SHA256 != asset.sha256 {
						return fmt.Errorf("presentation material reference collision")
					}
					continue
				}
				// An explicit reimport can repair the exact content-addressed reference.
				// Preserve its damaged bytes under a non-addressable key in this same
				// Agent partition. Rollback also restores the original key.
				if _, err := tx.Exec(`UPDATE runtime_agent_presentation_material SET asset_ref='#damaged/'||hex(randomblob(16))||'/'||asset_ref WHERE local_agent_ref=? AND asset_ref=?`, owner, asset.ref); err != nil {
					return fmt.Errorf("preserve damaged presentation material: %w", err)
				}
			}
			if _, err := tx.Exec(`INSERT INTO runtime_agent_presentation_material(asset_ref, local_agent_ref, asset_role, content_format, file_name, media_type, sha256, byte_length, content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, asset.ref, owner, int32(asset.role), int32(asset.contentFormat), asset.fileName, asset.mediaType, asset.sha256, len(asset.content), asset.content, time.Now().UTC().Format(time.RFC3339)); err != nil {
				return fmt.Errorf("store official presentation asset: %w", err)
			}
		}
		return cleanupPresentationMaterials(tx, owner, entry)
	}
}
