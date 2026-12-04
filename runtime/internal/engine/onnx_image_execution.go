package engine

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

// @nimi-authority: rule.nimi.runtime.ai-provider.material-normal-map-job
// @nimi-authority: rule.nimi.runtime.ai-provider.hand-landmarks-job
func (h *VisionExecutionHost) ExecuteImageAnalysis(ctx context.Context, plan *capabilitydriver.ONNXImagePlan, onStart func() error) (result localexecution.ImageAnalysisResult, err error) {
	if h == nil || plan == nil || plan.ORT == nil {
		return result, executionFailure(localexecution.FailureLoad, fmt.Errorf("missing captured image analysis plan"))
	}
	release, err := h.lease.acquire(ctx)
	if err != nil {
		return result, err
	}
	defer release()
	o := plan.ORT
	identity, err := ONNXRuntimePackageForPlatform(runtime.GOOS + "/" + runtime.GOARCH)
	if err != nil {
		return result, err
	}
	if !sameManagedPath(filepath.Join(o.PackageRoot, identity.LibraryName), o.LibraryPath) || !strings.EqualFold(identity.ArchiveSHA256, o.ArchiveSHA256) || !strings.EqualFold(identity.ExpectedFileSHA256[identity.LibraryName], o.LibrarySHA256) {
		return result, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured image analysis ORT identity differs"))
	}
	if installed := ortworker.BundledORTLibraryPath(); installed != "" && !sameManagedPath(installed, o.LibraryPath) {
		return result, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured ORT differs from installed package"))
	}
	if err = validateInvocationModelContentContext(ctx, plan.Bindings); err != nil {
		return result, err
	}
	raster, err := visionRaster(ctx, plan.Source)
	if err != nil {
		return result, executionFailure(localexecution.FailureInference, err)
	}
	if err = onStart(); err != nil {
		return result, err
	}
	exe, err := os.Executable()
	if err != nil {
		return result, err
	}
	client, err := startManagedORTWorker(ctx, exe, nil, os.Environ(), o, nil)
	if client != nil {
		defer func() {
			if closeErr := client.Close(); closeErr != nil {
				if h.manager != nil && h.manager.logger != nil {
					h.manager.logger.Warn("image analysis ORT worker close failed; next call will spawn a fresh worker", "error", closeErr)
				}
				result = localexecution.ImageAnalysisResult{}
				err = executionFailure(localexecution.FailureProcessCrash, closeErr)
			}
		}()
	}
	if err != nil {
		return result, executionFailure(localexecution.FailureLoad, err)
	}
	result.Width, result.Height = uint32(raster.Bounds().Dx()), uint32(raster.Bounds().Dy())
	if plan.Driver.Hand {
		result.Hands, err = inferHandLandmarks(ctx, client, plan.Models[0], plan.Models[1], raster, plan.ImageArtifactID)
	} else {
		result.PNG, err = inferMaterialNormals(ctx, client, plan.Models[0], raster, plan.Spec)
	}
	if err != nil {
		return localexecution.ImageAnalysisResult{}, executionFailure(localexecution.FailureInference, err)
	}
	return result, ctx.Err()
}
