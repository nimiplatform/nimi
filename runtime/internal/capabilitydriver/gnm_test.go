package capabilitydriver

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"google.golang.org/protobuf/types/known/structpb"
)

func TestGNMHeadRecipe(t *testing.T) {
	d := GNMHeadDriver{}
	desc, driver, ok := NewProductionRegistry().ResolveRecipe(GNMHeadRecipeID)
	if !ok || driver != d || desc.Identity != d.Identity() || desc.CapabilityContract != GNMHeadContract {
		t.Fatal("missing registered head driver")
	}
	reqs, reason := d.ProjectRecipeForHost(desc.RecipeID, nil, nil, "windows/amd64")
	if reason != 0 || len(reqs) != 4 {
		t.Fatal(reason)
	}
	ctx := ProfileContext{RecipeID: desc.RecipeID, CapabilityContract: GNMHeadContract}
	p, state, reason := d.ProjectCapabilityProfile(ctx)
	if reason != 0 || state != VerificationStateUnverified || len(p.InputRoles) != 1 {
		t.Fatal(reason, state)
	}
	role := p.InputRoles[0]
	if role.MediaKind != MediaKindImage || role.Role != MediaInputRoleSource || role.CarrierMode != MediaCarrierModeArtifactOnly ||
		role.MinItems != 1 || *role.MaxItems != 1 || *role.MaxItemBytes != 32<<20 || !slices.Equal(role.AcceptedMIMETypes, []string{"image/png", "image/jpeg"}) {
		t.Fatalf("unexpected source profile %+v", role)
	}
	for i, id := range []string{"glr", "gmr", "head", "openxr_head"} {
		if reqs[i].GetRequirementId() != id || reqs[i].GetPolicy() != LocalCapabilityRequirementPolicySubstitutable || desc.SlotDisplayLabel(reqs[i]) == "" {
			t.Fatal("incorrect model slot", id)
		}
		ctx.Bindings = append(ctx.Bindings, ProfileBindingFacts{RequirementID: id, ModelAssetID: id, VerifiedContentID: "verified-" + id})
	}
	if _, state, reason := d.ProjectCapabilityProfile(ctx); reason != 0 || state != VerificationStateVerified {
		t.Fatal(reason, state)
	}
	if _, reason := d.ProjectRecipeForHost(desc.RecipeID, nil, nil, "darwin/arm64"); reason == 0 {
		t.Fatal("accepted unsupported platform")
	}
	options, _ := structpb.NewStruct(map[string]any{"backend": "alternate"})
	if _, reason := d.ProjectRecipe(desc.RecipeID, options, nil); reason == 0 {
		t.Fatal("accepted backend override")
	}
	if _, reason := d.ProjectRecipe(desc.RecipeID, nil, []string{"texture"}); reason == 0 {
		t.Fatal("accepted unknown feature")
	}
}

func TestGNMHeadPlan(t *testing.T) {
	root := t.TempDir()
	var bindings []InvocationExactBinding
	for _, id := range []string{"gmr", "openxr_head", "head", "glr"} {
		files := []string{"nested/shape.npz"}
		if id == "glr" || id == "gmr" {
			files = []string{"nested/network.tflite", "nested/signature.json"}
		}
		folder := filepath.Join(root, id)
		bindings = append(bindings, InvocationExactBinding{RequirementID: id, ModelAssetID: id, VerifiedContentID: "content-" + id, EntrySHA256: "entry-" + id,
			BundleDir: folder, AbsolutePath: filepath.Join(folder, filepath.FromSlash(files[0])), DeclaredFiles: files})
	}
	dep := InvocationExactDependencySource{
		DependencyFamily: "python.package-set", ConsumerScope: GNMHeadConsumerID, CanonicalRoot: filepath.Join(root, "cpu"), SelectedSourceRecordID: "source",
		Version: "profile", Hashes: map[string]string{"profile_digest": "profile", "driver_bundle_sha256": "bundle"},
	}
	plan := func(src []byte, mime string, b []InvocationExactBinding, sources ...InvocationExactDependencySource) (*GNMHeadPlan, error) {
		return (GNMHeadDriver{}).Plan(GNMHeadRecipeID, "windows/amd64", "owned", src, mime, b, sources)
	}
	var pngData, jpegData bytes.Buffer
	if err := png.Encode(&pngData, image.NewRGBA(image.Rect(0, 0, 4, 1))); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&jpegData, image.NewRGBA(image.Rect(0, 0, 1, 4)), nil); err != nil {
		t.Fatal(err)
	}
	// The 1x4 JPEG has EXIF orientation 6 (90 degrees clockwise).
	oriented := append([]byte("\xff\xd8\xff\xe1\x00\x22Exif\x00\x00II\x2a\x00\x08\x00\x00\x00"+
		"\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00"), jpegData.Bytes()[2:]...)
	for mime, src := range map[string][]byte{"image/png": pngData.Bytes(), "image/jpeg": oriented} {
		body := bytes.Clone(src)
		captured := cloneInvocationExactBindings(bindings)
		p, err := plan(body, mime, captured, dep)
		if err != nil {
			t.Fatal(err)
		}
		captured[0].DeclaredFiles[0] = "changed"
		body[0] = 0
		if p.ImageArtifactID != "owned" || !bytes.Equal(p.Source, src) || p.Width != 4 || p.Height != 1 || p.ProfileRoot != dep.CanonicalRoot ||
			p.DriverBundleDigest != "bundle" || p.ProfileDigest != "profile" || p.Bindings[0].DeclaredFiles[0] == "changed" ||
			p.GLRPath != bindings[3].AbsolutePath || p.GMRPath != bindings[0].AbsolutePath || p.HeadPath != bindings[2].AbsolutePath || p.OpenXRHeadPath != bindings[1].AbsolutePath ||
			p.GMRMetadataPath != filepath.Join(root, "gmr", "nested", "signature.json") || p.GLRMetadataPath != filepath.Join(root, "glr", "nested", "signature.json") {
			t.Fatal("incorrect captured model, profile or image")
		}
	}
	rehydrated, err := (GNMHeadDriver{}).Rehydrate(GNMHeadRecipeID, "windows/amd64", "owned", pngData.Bytes(), 4, 1, bindings, []InvocationExactDependencySource{dep})
	if err != nil || rehydrated.Width != 4 || rehydrated.Height != 1 || &rehydrated.Source[0] != &pngData.Bytes()[0] {
		t.Fatal("rehydrate captured portrait", err)
	}
	var strip bytes.Buffer
	if err := png.Encode(&strip, image.NewRGBA(image.Rect(0, 0, 1, 5))); err != nil {
		t.Fatal(err)
	}
	oversized := bytes.Clone(pngData.Bytes())
	binary.BigEndian.PutUint32(oversized[16:], 4001)
	binary.BigEndian.PutUint32(oversized[20:], 4000)
	binary.BigEndian.PutUint32(oversized[29:], crc32.ChecksumIEEE(oversized[12:29]))
	large := make([]byte, (32<<20)+1)
	copy(large, pngData.Bytes())
	for _, mime := range []string{"image/jpeg", "image/webp", ""} {
		if _, err := plan(pngData.Bytes(), mime, bindings, dep); !errors.Is(err, ErrGNMHeadMIME) {
			t.Fatalf("expected MIME mismatch for %q, got %v", mime, err)
		}
	}
	if _, err := plan(jpegData.Bytes()[:jpegData.Len()-10], "image/jpeg", bindings, dep); err == nil {
		t.Fatal("accepted truncated JPEG body")
	}
	// Insert an animation control chunk after IHDR, retaining the decodable raster.
	control := []byte("\x00\x00\x00\x08acTL\x00\x00\x00\x02\x00\x00\x00\x00")
	control = binary.BigEndian.AppendUint32(control, crc32.ChecksumIEEE(control[4:]))
	animated := bytes.Join([][]byte{pngData.Bytes()[:33], control, pngData.Bytes()[33:]}, nil)
	for _, src := range [][]byte{nil, strip.Bytes(), animated, oversized, large} {
		if _, err := plan(src, "image/png", bindings, dep); err == nil {
			t.Fatal("accepted invalid image")
		}
	}
	for _, deps := range [][]InvocationExactDependencySource{nil, {dep, dep}, {{DependencyFamily: dep.DependencyFamily, ConsumerScope: "other"}}} {
		if _, err := plan(pngData.Bytes(), "image/png", bindings, deps...); err == nil {
			t.Fatal("accepted invalid profile")
		}
	}
	for _, bad := range [][]string{{"nested/network.tflite"}, {"nested/network.tflite", "metadata.json"}, {"nested/network.tflite", "nested/a.json", "nested/b.json"}} {
		captured := cloneInvocationExactBindings(bindings)
		captured[0].DeclaredFiles = bad
		if _, err := plan(pngData.Bytes(), "image/png", captured, dep); err == nil {
			t.Fatal("accepted missing or ambiguous metadata")
		}
	}
	if _, err := plan(pngData.Bytes(), "image/png", bindings[:3], dep); err == nil {
		t.Fatal("accepted missing model")
	}
}

func TestGNMTrackRecipeAndPlan(t *testing.T) {
	d := GNMTrackDriver{}
	desc, driver, ok := NewProductionRegistry().ResolveRecipe(GNMTrackRecipeID)
	if !ok || driver != d || desc.Identity != d.Identity() || desc.CapabilityContract != GNMTrackContract {
		t.Fatal("missing face track recipe")
	}
	reqs, reason := d.ProjectRecipeForHost(desc.RecipeID, nil, nil, "windows/amd64")
	if reason != 0 || len(reqs) != 4 {
		t.Fatal(reason)
	}
	if _, reason := d.ProjectRecipe(GNMHeadRecipeID, nil, nil); reason == 0 {
		t.Fatal("tracking accepted the portrait recipe")
	}
	ctx := ProfileContext{CapabilityContract: GNMTrackContract, RecipeID: GNMTrackRecipeID}
	root := t.TempDir()
	var bindings []InvocationExactBinding
	for i, id := range []string{"glr", "gmr", "head", "mapper"} {
		if reqs[i].GetRequirementId() != id || reqs[i].GetPolicy() != LocalCapabilityRequirementPolicySubstitutable {
			t.Fatal("wrong slot", id)
		}
		ctx.Bindings = append(ctx.Bindings, ProfileBindingFacts{RequirementID: id, ModelAssetID: id, VerifiedContentID: "verified-" + id})
		files := []string{"network.tflite", "metadata.json"}
		if id == "head" {
			files = []string{"model.npz"}
		}
		dir := filepath.Join(root, id)
		bindings = append(bindings, InvocationExactBinding{RequirementID: id, ModelAssetID: id, VerifiedContentID: "verified-" + id, EntrySHA256: "entry-" + id, BundleDir: dir, AbsolutePath: filepath.Join(dir, files[0]), DeclaredFiles: files})
	}
	profile, state, reason := d.ProjectCapabilityProfile(ctx)
	if reason != 0 || state != VerificationStateVerified || len(profile.InputRoles) != 1 {
		t.Fatal("tracking profile", reason, state)
	}
	role := profile.InputRoles[0]
	if role.MediaKind != MediaKindVideo || role.Role != MediaInputRoleSource || role.MinItems != 1 || *role.MaxItems != 1 || *role.MaxItemBytes != 256<<20 || role.CarrierMode != MediaCarrierModeArtifactOnly || !slices.Equal(role.AcceptedMIMETypes, []string{"video/mp4"}) {
		t.Fatalf("unexpected tracking source %+v", role)
	}
	dep := InvocationExactDependencySource{DependencyFamily: "python.package-set", ConsumerScope: GNMTrackConsumerID, CanonicalRoot: filepath.Join(root, "gpu"), SelectedSourceRecordID: "selected", Version: "frozen", Hashes: map[string]string{"profile_digest": "frozen", "driver_bundle_sha256": "bundle"}}
	body := []byte("\x00\x00\x00\x14ftypisom\x00\x00\x02\x00isom")
	plan := func(source []byte) (*GNMTrackPlan, error) {
		return d.Plan(GNMTrackRecipeID, "windows/amd64", "owned", source, bindings, []InvocationExactDependencySource{dep})
	}
	p, err := plan(body)
	if err != nil {
		t.Fatal(err)
	}
	if p.VideoArtifactID != "owned" || p.ProfileConsumerID != GNMTrackConsumerID || p.DriverProtocol != GNMTrackProtocol || &p.Source[0] != &body[0] ||
		p.MapperPath != bindings[3].AbsolutePath || p.MapperMetadataPath != filepath.Join(root, "mapper", "metadata.json") || p.HeadPath != bindings[2].AbsolutePath {
		t.Fatal("inconsistent tracking capture")
	}
	if _, err := plan(nil); err == nil {
		t.Fatal("accepted empty source")
	}
	dep.ConsumerScope = GNMHeadConsumerID
	if _, err := plan(body); err == nil {
		t.Fatal("accepted CPU portrait environment")
	}
	dep.ConsumerScope = GNMTrackConsumerID
	bindings[3].RequirementID = "openxr_head"
	if _, err := plan(body); err == nil {
		t.Fatal("accepted portrait model in place of mapper")
	}
}

type gnmMeasuredReader struct {
	io.ReaderAt
	read int64
}

func (r *gnmMeasuredReader) ReadAt(b []byte, off int64) (int, error) {
	n, err := r.ReaderAt.ReadAt(b, off)
	r.read += int64(n)
	return n, err
}

func TestGNMHeadLiveModelAssets(t *testing.T) {
	checkGNMModels(t, GNMHeadDriver{}, GNMHeadRecipeID, "gnm-v4/v4_0/gnm_openxr_head.npz")
}

func TestGNMTrackLiveModelAssets(t *testing.T) {
	checkGNMModels(t, GNMTrackDriver{}, GNMTrackRecipeID, "gnm-expression-mapper-v4/v4_0/tflite/gnm_head_pca_to_openxr/model.tflite")
}

func checkGNMModels(t *testing.T, d interface {
	RecipeDriver
	ModelAssetStructuredProbeDriver
}, recipe, last string) {
	t.Helper()
	root := os.Getenv("NIMI_GNM_TEST_MODELS")
	if root == "" {
		t.Skip("set NIMI_GNM_TEST_MODELS to a local GNM v4 model collection")
	}
	reqs, reason := d.ProjectRecipe(recipe, nil, nil)
	if reason != 0 {
		t.Fatal(reason)
	}
	var bindings []*ModelAssetExactBinding
	var assets []ModelAssetDescriptor
	for i, file := range []string{"glr-v4/v4_0/tflite/glr_head_small/model.tflite", "gmr-v4/v4_0/tflite/gmr_head/model.tflite", "gnm-v4/v4_0/gnm_head.npz", last} {
		id := reqs[i].RequirementId
		path := filepath.Join(root, filepath.FromSlash(file))
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = f.Close() }()
		stat, err := f.Stat()
		if err != nil {
			t.Fatal(err)
		}
		input := ModelAssetFormatProbeInput{RecipeID: recipe, RequirementID: id, RelativePath: "changed" + filepath.Ext(file), Entry: true}
		reader := &gnmMeasuredReader{ReaderAt: f}
		probe, err := d.ProbeModelAsset(input, reader, stat.Size())
		if err != nil {
			t.Fatalf("%s after %d bytes: %v", id, reader.read, err)
		}
		if reader.read > MaxAssetFormatProbeBytes {
			t.Fatal("unbounded probe")
		}
		t.Logf("%s read %d of %d bytes", id, reader.read, stat.Size())
		binding := &ModelAssetExactBinding{RequirementId: id, ModelAssetId: "substitute-" + id, VerifiedContentId: "verified-" + id, EntrySha256: "hash-" + id}
		in := ModelAssetBindingInput{RecipeID: recipe, Requirement: reqs[i], Binding: binding, Entry: ModelAssetFileFact{RelativePath: input.RelativePath, SizeBytes: stat.Size(), FormatProbe: probe}}
		if filepath.Ext(file) == ".tflite" {
			raw, err := os.ReadFile(filepath.Join(filepath.Dir(path), "metadata.json"))
			if err != nil {
				t.Fatal(err)
			}
			meta := ModelAssetFormatProbeInput{RecipeID: recipe, RequirementID: id, RelativePath: "companion.json"}
			data, err := d.ProbeModelAsset(meta, bytes.NewReader(raw), int64(len(raw)))
			if err != nil {
				t.Fatal(err)
			}
			in.Files = []ModelAssetFileFact{in.Entry, {RelativePath: meta.RelativePath, SizeBytes: int64(len(data))}}
			tokens := []string{"image"}
			if id == "mapper" {
				tokens = []string{"left_eye_region_000", "eyes_look_down_l", "output_dimension"}
			}
			for _, token := range tokens {
				in.Files[1].FormatProbe = bytes.ReplaceAll(data, []byte(token), bytes.Repeat([]byte("X"), len(token)))
				if _, reason := d.ProjectModelAssetBinding(in); reason == 0 {
					t.Fatal("accepted incorrect metadata", id, token)
				}
			}
			in.Files[1].FormatProbe = data
		}
		p, reason := d.ProjectModelAssetBinding(in)
		if reason != 0 {
			t.Fatal(id, "projection", reason)
		}
		bindings = append(bindings, binding)
		assets = append(assets, p.Descriptor)
		if _, err := d.ProbeModelAsset(input, f, stat.Size()/2); err == nil {
			t.Fatal("accepted truncated model", id)
		}
		other := input
		other.RequirementID = reqs[i^1].RequirementId
		if _, err := d.ProbeModelAsset(other, f, stat.Size()); err == nil {
			t.Fatal("accepted wrong model slot", id)
		}
		if id == "glr" || id == "mapper" {
			// Keep the TFL3 header and signature names but change the real
			// input's NHWC extent. A search for labels cannot catch this.
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			shape := []byte{4, 0, 0, 0, 1, 0, 0, 0, 192, 1, 0, 0, 192, 1, 0, 0, 3, 0, 0, 0}
			if id == "mapper" {
				shape = []byte{2, 0, 0, 0, 1, 0, 0, 0, 127, 1, 0, 0}
			}
			bad := bytes.Clone(shape)
			bad[8]++
			raw = bytes.ReplaceAll(raw, shape, bad)
			if _, err := d.ProbeModelAsset(input, bytes.NewReader(raw), stat.Size()); err == nil {
				t.Fatal("accepted wrong network input dimensions", id)
			}
		}
	}
	if reason := d.ValidateCombination(reqs, bindings, assets); reason != 0 {
		t.Fatal(reason)
	}
	if recipe == GNMTrackRecipeID {
		return
	}
	// A valid NPZ whose triangles have the same dimensions but a different
	// winding must fail the combination, even with a recomputed archive CRC.
	modified := editGNMShape(t, filepath.Join(root, last), "triangles.npy", func(data []byte) []byte {
		for i := len(data) - 8; i < len(data)-4; i++ {
			data[i], data[i+4] = data[i+4], data[i]
		}
		return data
	})
	probe, err := d.ProbeModelAsset(ModelAssetFormatProbeInput{RecipeID: GNMHeadRecipeID, RequirementID: "openxr_head", Entry: true}, modified, modified.Size())
	if err != nil {
		t.Fatal(err)
	}
	assets[3].FormatProbe = probe
	if reason := d.ValidateCombination(reqs, bindings, assets); reason == 0 {
		t.Fatal("accepted inconsistent topology")
	}
}

func TestGNMHeadCoefficientOrder(t *testing.T) {
	root := os.Getenv("NIMI_GNM_TEST_MODELS")
	if root == "" {
		t.Skip("set NIMI_GNM_TEST_MODELS to a local GNM v4 model collection")
	}
	path := filepath.Join(root, "gnm-v4/v4_0/gnm_head.npz")
	for key, rows := range map[string]int{"identity_names": 253, "expression_names": 383} {
		// Swap two labels without changing dimensions, types or the set of names.
		shape := editGNMShape(t, path, key+".npy", func(data []byte) []byte {
			values := data[10+int(binary.LittleEndian.Uint16(data[8:])):]
			width := len(values) / rows
			for i := range width {
				values[i], values[i+width] = values[i+width], values[i]
			}
			return data
		})
		for recipe, driver := range map[string]ModelAssetStructuredProbeDriver{
			GNMHeadRecipeID: GNMHeadDriver{}, GNMTrackRecipeID: GNMTrackDriver{},
		} {
			req := ModelAssetFormatProbeInput{RecipeID: recipe, RequirementID: "head", Entry: true}
			if _, err := driver.ProbeModelAsset(req, shape, shape.Size()); err == nil || !strings.Contains(err.Error(), key) {
				t.Fatalf("%s with reordered %s: %v", recipe, key, err)
			}
		}
	}
}

func TestGNMModelGroupsByConsumer(t *testing.T) {
	root := os.Getenv("NIMI_GNM_TEST_MODELS")
	if root == "" {
		t.Skip("set NIMI_GNM_TEST_MODELS to a local GNM v4 model collection")
	}
	// Remove the same row from both tables in the reference v4 models.
	for _, tc := range []struct {
		slot, group string
		row         int
	}{
		{"openxr_head", "skin", 0},
		{"head", "skin", 0},
		{"head", "left", 2},
		{"head", "right_cheek_region", 42},
		{"head", "upper_lip_region", 43},
	} {
		path := filepath.Join(root, "gnm-v4/v4_0/gnm_"+tc.slot+".npz")
		shape := editGNMShape(t, path, "vertex_group", func(data []byte) []byte {
			header := 10 + int(binary.LittleEndian.Uint16(data[8:]))
			copy(data, bytes.Replace(data[:header], []byte("(46,"), []byte("(45,"), 1))
			width := (len(data) - header) / 46
			start := header + tc.row*width
			return append(data[:start], data[start+width:]...)
		})
		req := ModelAssetFormatProbeInput{RecipeID: GNMHeadRecipeID, RequirementID: tc.slot, Entry: true}
		check := func(driver ModelAssetStructuredProbeDriver, allowed bool) {
			t.Helper()
			_, err := driver.ProbeModelAsset(req, shape, shape.Size())
			if (err == nil) != allowed || (err != nil && !strings.Contains(err.Error(), tc.group)) {
				t.Fatalf("%s %s without %s: %v", req.RecipeID, tc.slot, tc.group, err)
			}
		}
		check(GNMHeadDriver{}, tc.slot == "openxr_head")
		if tc.slot == "head" {
			req.RecipeID = GNMTrackRecipeID
			check(GNMTrackDriver{}, tc.group == "skin")
		}
	}
}

func editGNMShape(t *testing.T, path, prefix string, edit func([]byte) []byte) *bytes.Reader {
	t.Helper()
	archive, err := zip.OpenReader(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = archive.Close() }()
	var modified bytes.Buffer
	writer := zip.NewWriter(&modified)
	for _, f := range archive.File {
		if !strings.HasPrefix(f.Name, prefix) {
			if err := writer.Copy(f); err != nil {
				t.Fatal(err)
			}
			continue
		}
		reader, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		data, err := io.ReadAll(reader)
		_ = reader.Close()
		if err != nil {
			t.Fatal(err)
		}
		dest, err := writer.Create(f.Name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := dest.Write(edit(data)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(modified.Bytes())
}

func TestGNMTensorDeclaredShape(t *testing.T) {
	// A LiteRT TensorT packed by schema_py_generated. Allocated [1,448,448,3],
	// declared [-1,448,448,3]. WebGPU needs static input and output signatures.
	raw, err := hex.DecodeString("180000001400140010000f00000008000000000000000400140000001000000020000000000000032400000004000000ffffffffc0010000c00100000300000005000000696d6167650000000400000001000000c0010000c001000003000000")
	if err != nil {
		t.Fatal(err)
	}
	for _, gpu := range []bool{false, true} {
		r := gnmFlatReader{source: bytes.NewReader(raw), size: int64(len(raw)), gpu: gpu}
		if got := r.tensorMatches(int64(binary.LittleEndian.Uint32(raw)), gnmNetwork("glr").inputs[0]); got == gpu || r.err != nil {
			t.Fatalf("dynamic GLR input gpu=%t accepted=%t error=%v", gpu, got, r.err)
		}
	}
}

func TestGNMRotationFrame(t *testing.T) {
	root := os.Getenv("NIMI_GNM_TEST_MODELS")
	if root == "" {
		t.Skip("requires GNM v4 models")
	}
	src, err := zip.OpenReader(filepath.Join(root, "gnm-v4/v4_0/gnm_head.npz"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = src.Close() }()
	for _, frame := range []string{"world_aligned", "bone_aligned"} {
		var shape bytes.Buffer
		w := zip.NewWriter(&shape)
		for _, f := range src.File {
			if err := w.Copy(f); err != nil {
				t.Fatal(err)
			}
		}
		field, err := w.Create("rotation_frame.npy")
		if err != nil {
			t.Fatal(err)
		}
		header := fmt.Sprintf("{'descr': '<U%d', 'fortran_order': False, 'shape': (), }", len(frame))
		header += strings.Repeat(" ", 128-11-len(header)) + "\n"
		if _, err := fmt.Fprintf(field, "\x93NUMPY\x01\x00%c\x00%s", len(header), header); err != nil {
			t.Fatal(err)
		}
		if err := binary.Write(field, binary.LittleEndian, []rune(frame)); err != nil {
			t.Fatal(err)
		}
		if err := w.Close(); err != nil {
			t.Fatal(err)
		}
		_, err = probeGNMShape(bytes.NewReader(shape.Bytes()), int64(shape.Len()), "head", false)
		if (err == nil) != (frame == "world_aligned") {
			t.Fatalf("rotation_frame=%s: %v", frame, err)
		}
	}
}

func TestGNMHeadRejectsMalformedArraysAndGraphs(t *testing.T) {
	d := GNMHeadDriver{}
	for _, s := range []string{"glr", "gmr"} {
		bad := []byte("\x08\x00\x00\x00TFL3serving_default inference_with_camera_to_image")
		if _, err := d.ProbeModelAsset(ModelAssetFormatProbeInput{RecipeID: GNMHeadRecipeID, RequirementID: s, Entry: true}, bytes.NewReader(bad), int64(len(bad))); err == nil {
			t.Fatal("accepted signature strings outside a graph")
		}
	}
	for _, dtype := range []string{"|O", "<f8", "<i4"} {
		var archive bytes.Buffer
		z := zip.NewWriter(&archive)
		for key := range gnmShapeSchema("head") {
			w, err := z.Create(key + ".npy")
			if err != nil {
				t.Fatal(err)
			}
			header := fmt.Sprintf("{'descr': '%s', 'fortran_order': False, 'shape': (3,), }\n", dtype)
			if _, err := fmt.Fprintf(w, "\x93NUMPY\x01\x00%c\x00%s%s", len(header), header, strings.Repeat("\x00", 12)); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		if _, err := d.ProbeModelAsset(ModelAssetFormatProbeInput{RecipeID: GNMHeadRecipeID, RequirementID: "head", Entry: true}, bytes.NewReader(archive.Bytes()), int64(archive.Len())); err == nil {
			t.Fatal("accepted invalid NPY schema", dtype)
		}
	}
}
