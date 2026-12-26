package engine

import (
	"embed"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
)

// @nimi-authority: rule.nimi.runtime.local-compute.r116
const VisionLocateConsumerID = capabilitydriver.LocateAnythingConsumerID
const GroundingDinoConsumerID = capabilitydriver.GroundingDinoConsumerID
const GNMHeadConsumerID = capabilitydriver.GNMHeadConsumerID
const GNMTrackConsumerID = capabilitydriver.GNMTrackConsumerID
const visionDriverProtocolVersion = capabilitydriver.LocateAnythingProtocol

//go:embed assets/vision_server.py assets/vision_locate.py assets/grounding_dino_locator.py assets/model_loading_security.py assets/locateanything_loader/*.py assets/locateanything_loader/LICENSE* assets/locateanything_loader/NOTICE.md
var visionDriverBundle embed.FS

// Python packages require their __init__.py files.
//
//go:embed all:assets/gnm all:assets/gnm-head all:assets/gnm-track
var gnmDriverBundle embed.FS

func visionPythonBackend(platformTuple, acceleratorPlane string) (string, error) {
	switch platformTuple {
	case "windows/amd64":
		if acceleratorPlane == "cuda" {
			return "transformers", nil
		}
	case "darwin/arm64":
		if acceleratorPlane == "cpu" {
			return "mlx", nil
		}
	}
	return "", fmt.Errorf("Locate profile is not admitted for %s/%s", platformTuple, acceleratorPlane)
}

func visionPythonBackendForConsumer(consumerID, platformTuple, acceleratorPlane string) (string, error) {
	if consumerID == GroundingDinoConsumerID {
		if platformTuple == "windows/amd64" && acceleratorPlane == "cuda" {
			return capabilitydriver.GroundingDinoBackend, nil
		}
		return "", fmt.Errorf("Grounding DINO profile is not admitted for %s/%s", platformTuple, acceleratorPlane)
	}
	if consumerID != VisionLocateConsumerID {
		return "", fmt.Errorf("Vision profile consumer is not admitted: %s", consumerID)
	}
	return visionPythonBackend(platformTuple, acceleratorPlane)
}

func visionDriverStaticFiles(consumer string) ([]PythonDependencyProfileStaticFile, error) {
	var task string
	switch strings.TrimSpace(consumer) {
	case GNMHeadConsumerID:
		task = "assets/gnm-head"
	case GNMTrackConsumerID:
		task = "assets/gnm-track"
	default:
		return embeddedVisionDriverFiles(visionDriverBundle, "assets")
	}
	shared, err := embeddedVisionDriverFiles(gnmDriverBundle, "assets/gnm")
	if err != nil {
		return nil, err
	}
	files, err := embeddedVisionDriverFiles(gnmDriverBundle, task)
	if err != nil {
		return nil, err
	}
	return append(shared, files...), nil
}

func embeddedVisionDriverFiles(bundle embed.FS, base string) ([]PythonDependencyProfileStaticFile, error) {
	var files []PythonDependencyProfileStaticFile
	err := fs.WalkDir(bundle, base, func(name string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() {
			return nil
		}
		content, err := bundle.ReadFile(name)
		if err != nil {
			return err
		}
		files = append(files, PythonDependencyProfileStaticFile{
			RelativePath: strings.TrimPrefix(name, base+"/"), Content: content,
		})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("read embedded Vision Driver bundle: %w", err)
	}
	return files, nil
}

func materializeVisionDriverBundle(root, consumer string) error {
	files, err := visionDriverStaticFiles(consumer)
	if err != nil {
		return err
	}
	for _, file := range files {
		path := filepath.Join(root, file.RelativePath)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return fmt.Errorf("create Vision Driver directory: %w", err)
		}
		if err := os.WriteFile(path, file.Content, 0o444); err != nil {
			return fmt.Errorf("write Vision Driver file %s: %w", file.RelativePath, err)
		}
	}
	if strings.TrimSpace(consumer) == GNMTrackConsumerID {
		return gnmTrackDXC(root, true)
	}
	return nil
}

// The pinned litert-lm-api wheel supplies Microsoft's matching signed x64 pair.
// Dawn resolves these next to libLiteRtWebGpuAccelerator.dll. Preparation is
// the only writer; use the profile's own wheel files, never a machine SDK.
func gnmTrackDXC(root string, prepare bool) error {
	packages := filepath.Join(root, "Lib", "site-packages")
	for _, dll := range []struct {
		name, digest string
		size         int64
	}{
		{"dxcompiler.dll", "b86a738ece4c05dbe2d9bbb29668a2ccb28a0740773c9b027cdc61e8d07b4d75", 17951808},
		{"dxil.dll", "058f2f52a680c38b223a5615b7df969def21f77e577562e5099d971dede992de", 1503304},
	} {
		dst := filepath.Join(packages, "ai_edge_litert", dll.name)
		if prepare {
			if err := os.Link(filepath.Join(packages, "litert_lm", dll.name), dst); err != nil {
				return fmt.Errorf("prepare WebGPU %s: %w", dll.name, err)
			}
		}
		info, err := os.Lstat(dst)
		if err != nil || !info.Mode().IsRegular() || info.Size() != dll.size {
			return fmt.Errorf("missing or invalid WebGPU %s", dll.name)
		}
		payload, err := os.ReadFile(dst)
		if err != nil || sha256Hex(payload) != dll.digest {
			return fmt.Errorf("WebGPU %s differs from the selected wheel", dll.name)
		}
	}
	return nil
}

func verifyVisionDriverBundle(root string) error {
	files, err := visionDriverStaticFiles(VisionLocateConsumerID)
	if err != nil {
		return err
	}
	for _, file := range files {
		if err := verifyRegularEmbeddedFile(filepath.Join(root, file.RelativePath), file.Content, "Locate Driver bundle"); err != nil {
			return err
		}
	}
	return nil
}
