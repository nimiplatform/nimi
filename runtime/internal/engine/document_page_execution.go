package engine

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/aitelemetry"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
	"google.golang.org/protobuf/encoding/protojson"
)

const DocumentConsumerID = capabilitydriver.DocumentConsumerID

const maxDocumentWorkerStderrBytes = 32 << 10

//go:embed assets/document_pages.py
var documentPageScript []byte

// DocumentPageHost executes document.layout via a resident supervised ORT worker
// and document.ocr via the isolated managed Python OCR profile.
type DocumentPageHost struct {
	residentModelAssets

	manager *Manager
	proofs  *verifiedFileProofCache
	lease   speechExecutionLease

	// Optional test overrides for spawning/stopping the ort-worker binary.
	// Production leaves these zero so the current nimi executable and bounded
	// process-tree exit confirmation are used directly.
	ortExecutablePath string
	ortExtraArgs      []string
	ortExtraEnv       []string
	ortWaitTree       func(context.Context, *supervisorProcessLifecycle) error

	ortClient      *ortworker.Client
	ortLibraryPath string
	ortArchiveSHA  string

	retiringORTMu sync.Mutex
	retiringORT   *ortworker.Client
}

var _ localexecution.DocumentExecutionHost = (*DocumentPageHost)(nil)
var _ localexecution.ModelAssetHostRetirer = (*DocumentPageHost)(nil)
var _ managedResidentHost = (*DocumentPageHost)(nil)

func NewDocumentPageHost(manager *Manager) *DocumentPageHost {
	return &DocumentPageHost{
		manager: manager,
		proofs:  manager.fileProofCache(),
	}
}

func (h *DocumentPageHost) fileProofCache() *verifiedFileProofCache {
	if h == nil {
		return nil
	}
	if h.proofs != nil {
		return h.proofs
	}
	return h.manager.fileProofCache()
}

func (h *DocumentPageHost) retainRetiringORT(client *ortworker.Client) {
	if h == nil || client == nil || client.Exited() {
		return
	}
	h.retiringORTMu.Lock()
	h.retiringORT = client
	h.retiringORTMu.Unlock()
	waitDone := client.WaitDone()
	if waitDone == nil {
		return
	}
	select {
	case <-waitDone:
		// Main process already exited; only process-tree exit confirmation
		// remains, which checkRetiringORTClear will verify via client.Close().
		return
	default:
	}
	go func() {
		<-waitDone
		if client.Close() != nil || !client.Exited() {
			return
		}
		h.retiringORTMu.Lock()
		if h.retiringORT == client {
			h.retiringORT = nil
		}
		h.retiringORTMu.Unlock()
	}()
}

func (h *DocumentPageHost) checkRetiringORTClear() error {
	if h == nil {
		return nil
	}
	h.retiringORTMu.Lock()
	client := h.retiringORT
	h.retiringORTMu.Unlock()
	if client == nil {
		return nil
	}
	if err := client.Close(); err == nil && client.Exited() {
		h.retiringORTMu.Lock()
		if h.retiringORT == client {
			h.retiringORT = nil
		}
		h.retiringORTMu.Unlock()
		return nil
	}
	return executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("previous document layout ORT worker is still terminating after forced stop; retry shortly"))
}

func (h *DocumentPageHost) hasRetiringORT() bool {
	if h == nil {
		return false
	}
	h.retiringORTMu.Lock()
	defer h.retiringORTMu.Unlock()
	return h.retiringORT != nil
}

// closeORTWorker closes the active resident ORT client if present. Caller holds h.lease.
func (h *DocumentPageHost) closeORTWorker() error {
	if h == nil {
		return nil
	}
	if h.ortClient != nil {
		client := h.ortClient
		h.ortClient = nil
		h.ortLibraryPath = ""
		h.ortArchiveSHA = ""
		if err := client.Close(); err != nil {
			if !client.Exited() {
				h.retainRetiringORT(client)
				if h.manager != nil && h.manager.logger != nil {
					h.manager.logger.Warn("document layout ORT worker still terminating after forced stop; retaining exit handle until exit", "error", err)
				}
			} else if h.manager != nil && h.manager.logger != nil {
				h.manager.logger.Warn("document layout ORT worker close reported cleanup error after process exit; next call will spawn a fresh worker", "error", err)
			}
			return err
		}
	}
	return h.checkRetiringORTClear()
}

func (h *DocumentPageHost) clearResidentModelAssets() {
	h.residentModelAssets.mu.Lock()
	h.residentModelAssets.ids = nil
	if h.residentModelAssets.idleTimer != nil {
		h.residentModelAssets.idleTimer.Stop()
		h.residentModelAssets.idleTimer = nil
	}
	h.residentModelAssets.mu.Unlock()
}

func (h *DocumentPageHost) RetireModelAsset(id string) (bool, error) {
	return h.releaseResident(id, time.Time{})
}

func (h *DocumentPageHost) releaseResident(id string, idleBefore time.Time) (bool, error) {
	if idleBefore.IsZero() && h != nil {
		h.fileProofCache().invalidateAsset(id)
	}
	if h == nil || (idleBefore.IsZero() && !h.residentModelAssets.uses(id)) {
		return true, nil
	}
	release, ok := h.lease.tryAcquireIdle()
	if !ok {
		return false, nil
	}
	defer release()
	return h.residentModelAssets.retire(id, idleBefore, h.closeORTWorker)
}

func (h *DocumentPageHost) Stop() error {
	if h == nil {
		return nil
	}
	release, err := h.lease.acquire(context.Background())
	if err != nil {
		return err
	}
	defer release()
	err = h.closeORTWorker()
	if err == nil {
		h.clearResidentModelAssets()
	}
	return err
}

// @nimi-authority: rule.nimi.runtime.ai-provider.document-layout
// @nimi-authority: rule.nimi.runtime.ai-provider.document-ocr
func (h *DocumentPageHost) ExecuteDocumentPage(ctx context.Context, p *capabilitydriver.DocumentPlan, onStart func() error) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, error) {
	if h == nil || p == nil {
		return nil, nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("document execution host or captured plan is unavailable"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	switch p.Contract {
	case "document.layout":
		layout, err := h.executeDocumentLayoutORT(ctx, p, onStart)
		return layout, nil, err
	case "document.ocr":
		ocr, err := h.executeDocumentOCRPython(ctx, p, onStart)
		return nil, ocr, err
	default:
		return nil, nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("unsupported document task %q", p.Contract))
	}
}

func (h *DocumentPageHost) executeDocumentLayoutORT(ctx context.Context, p *capabilitydriver.DocumentPlan, onStart func() error) (*runtimev1.DocumentLayoutResult, error) {
	if p == nil || p.ORT == nil {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("missing captured document layout ONNX Runtime plan"))
	}
	release, err := h.lease.acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { release(); h.residentModelAssets.notifyIdle() }()

	if err := h.checkRetiringORTClear(); err != nil {
		return nil, err
	}
	o := p.ORT
	if o.PackageVersion != ONNXRuntimePackageVersion ||
		o.APIVersion != ONNXRuntimeAPIVersion ||
		o.ConsumerID != ONNXRuntimeDocumentConsumerID ||
		strings.TrimSpace(o.SelectedSourceRecordID) == "" ||
		!filepath.IsAbs(o.PackageRoot) ||
		!filepath.IsAbs(o.LibraryPath) ||
		!filepath.IsAbs(o.ModelPath) ||
		!sameManagedPath(p.Binding.AbsolutePath, o.ModelPath) ||
		len(o.ArchiveSHA256) != 64 ||
		len(o.LibrarySHA256) != 64 {
		return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured document layout ORT plan is incomplete"))
	}
	platform := currentGOOS() + "/" + currentGOARCH()
	identity, err := ONNXRuntimePackageForPlatform(platform)
	if err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	verifiedLibPath := filepath.Join(o.PackageRoot, identity.LibraryName)
	if installed := ortworker.BundledORTLibraryPath(); installed != "" && !sameManagedPath(installed, o.LibraryPath) {
		return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured document layout ORT differs from installed package"))
	}
	if !sameManagedPath(verifiedLibPath, o.LibraryPath) ||
		!strings.EqualFold(identity.ArchiveSHA256, o.ArchiveSHA256) ||
		!strings.EqualFold(identity.ExpectedFileSHA256[identity.LibraryName], o.LibrarySHA256) {
		return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("captured document layout ORT identity differs"))
	}
	libraryInfo, err := os.Lstat(verifiedLibPath)
	if err != nil || !libraryInfo.Mode().IsRegular() {
		return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("verify captured ONNX Runtime package: missing regular library"))
	}
	if err := validateInvocationModelContentWithProofs(ctx, h.fileProofCache(), []capabilitydriver.InvocationExactBinding{p.Binding}); err != nil {
		if ctx.Err() != nil {
			return nil, ortContextFailure(ctx.Err())
		}
		return nil, err
	}
	page, err := decodeDocumentPageNRGBA(ctx, p.Image)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ortContextFailure(ctx.Err())
		}
		return nil, executionFailure(localexecution.FailureInference, err)
	}
	if uint32(page.Bounds().Dx()) != p.Width || uint32(page.Bounds().Dy()) != p.Height {
		return nil, executionFailure(localexecution.FailureContentMismatch, fmt.Errorf("decoded document page dimensions differ from captured plan"))
	}
	if onStart != nil {
		if err := onStart(); err != nil {
			return nil, err
		}
	}

	h.residentModelAssets.capture([]capabilitydriver.InvocationExactBinding{p.Binding})
	client, err := h.ensureORTWorker(ctx, o)
	if err != nil {
		if h.ortClient == nil && !h.hasRetiringORT() {
			h.clearResidentModelAssets()
		}
		return nil, err
	}

	aitelemetry.Begin(ctx)
	layout, err := inferDocumentLayout(ctx, client, o.ModelPath, page, p.ArtifactID)
	if err != nil {
		var we *ortworker.WorkerError
		isWE := errors.As(err, &we) && we != nil
		if isWE && we.Code == ortworker.ErrCodeTerminationUnconfirmed {
			if h.ortClient == client {
				_ = h.closeORTWorker()
			}
			return nil, executionFailure(localexecution.FailureProcessCrash, err)
		}
		if client.Poisoned() {
			if closeErr := h.closeORTWorker(); closeErr != nil {
				return nil, executionFailure(localexecution.FailureProcessCrash, closeErr)
			}
			h.clearResidentModelAssets()
		}
		if ctx.Err() != nil {
			if !isWE || we.Code == ortworker.ErrCodeCanceled {
				return nil, ortContextFailure(ctx.Err())
			}
			return nil, executionFailure(localexecution.FailureProcessCrash, err)
		}
		return nil, classifyORTExecutionError(err)
	}
	h.residentModelAssets.replace([]capabilitydriver.InvocationExactBinding{p.Binding})
	if err := ctx.Err(); err != nil {
		return nil, ortContextFailure(err)
	}
	if err := localexecution.ValidateDocumentResults(p, layout, nil); err != nil {
		return nil, executionFailure(localexecution.FailureInference, err)
	}
	return layout, nil
}

// ensureORTWorker returns the resident ORT worker matching o, or spawns a new one.
// Caller holds h.lease.
func (h *DocumentPageHost) ensureORTWorker(ctx context.Context, o *capabilitydriver.ONNXRuntimeInvocationPlan) (*ortworker.Client, error) {
	if err := h.checkRetiringORTClear(); err != nil {
		return nil, err
	}
	if h.ortClient != nil && !h.ortClient.Poisoned() &&
		sameManagedPath(h.ortLibraryPath, o.LibraryPath) &&
		strings.EqualFold(h.ortArchiveSHA, o.ArchiveSHA256) {
		return h.ortClient, nil
	}
	if err := h.closeORTWorker(); err != nil {
		return nil, executionFailure(localexecution.FailureProcessCrash, fmt.Errorf("close previous document layout ort-worker: %w", err))
	}

	execPath := strings.TrimSpace(h.ortExecutablePath)
	if execPath == "" {
		var err error
		execPath, err = os.Executable()
		if err != nil {
			return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("resolve nimi executable for ort-worker: %w", err))
		}
	}

	env := append(os.Environ(), h.ortExtraEnv...)
	client, err := startManagedORTWorker(ctx, execPath, h.ortExtraArgs, env, o, h.ortWaitTree)
	if err != nil {
		if client != nil {
			if !client.Exited() {
				h.retainRetiringORT(client)
			} else {
				_ = client.Close()
			}
		}
		var we *ortworker.WorkerError
		if errors.As(err, &we) && we != nil {
			if we.Code == ortworker.ErrCodeTerminationUnconfirmed {
				return nil, executionFailure(localexecution.FailureProcessCrash, err)
			}
			if ctx.Err() != nil && we.Code == ortworker.ErrCodeCanceled {
				return nil, ortContextFailure(ctx.Err())
			}
		}
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("start supervised document layout ort-worker: %w", err))
	}
	h.ortClient = client
	h.ortLibraryPath = o.LibraryPath
	h.ortArchiveSHA = o.ArchiveSHA256
	return client, nil
}

func (h *DocumentPageHost) executeDocumentOCRPython(ctx context.Context, p *capabilitydriver.DocumentPlan, onStart func() error) (*runtimev1.DocumentOcrResult, error) {
	manifest, err := ReadPythonDependencyProfileManifest(p.ProfileRoot)
	if err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	id := manifest.Identity
	if manifest.ValidationConsumer != DocumentConsumerID || id.PlatformTuple != runtime.GOOS+"/"+runtime.GOARCH || id.AcceleratorPlane != "cpu" || id.ProfileDigest != p.ProfileDigest || id.DriverBundleDigest != p.DriverDigest || id.DriverProtocol != capabilitydriver.DocumentProtocol {
		return nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("captured document profile changed"))
	}
	if err = VerifyPythonDependencyProfileStaticContent(p.ProfileRoot, DocumentConsumerID, id); err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	args := []string{"-I", "-B", filepath.Join(p.ProfileRoot, "document_pages.py"), p.Contract, p.Binding.AbsolutePath, p.ArtifactID}
	args = append(args, p.Languages...)
	processCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(processCtx, managedPythonPath(p.ProfileRoot), args...)
	cmd.Dir = p.ProfileRoot
	// The page worker gets one captured model and the source image; it needs no Runtime credentials.
	for _, key := range []string{"SystemRoot", "WINDIR", "TMP", "TEMP", "TMPDIR", "LANG", "LC_ALL"} {
		if v, ok := os.LookupEnv(key); ok {
			cmd.Env = append(cmd.Env, key+"="+v)
		}
	}
	if len(cmd.Env) == 0 {
		cmd.Env = []string{"LANG=C.UTF-8"}
	}
	cmd.Stdin = bytes.NewReader(p.Image)
	stderr := &boundedDocumentStderr{limit: maxDocumentWorkerStderrBytes}
	cmd.Stderr = stderr
	if onStart != nil {
		if err = onStart(); err != nil {
			return nil, err
		}
	}
	if err = validateInvocationModelContentWithProofs(ctx, h.fileProofCache(), []capabilitydriver.InvocationExactBinding{p.Binding}); err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, executionFailure(localexecution.FailureLoad, err)
	}
	const maxJSON = 4 << 20
	data, readErr := io.ReadAll(io.LimitReader(stdout, maxJSON+1))
	if readErr != nil || len(data) > maxJSON {
		cancel()
		_ = cmd.Wait()
		if diag := strings.TrimSpace(stderr.String()); diag != "" {
			return nil, fmt.Errorf("document worker output exceeds its bound or cannot be read (stderr: %s)", diag)
		}
		return nil, fmt.Errorf("document worker output exceeds its bound or cannot be read")
	}
	if err = cmd.Wait(); err != nil {
		if diag := strings.TrimSpace(stderr.String()); diag != "" {
			return nil, fmt.Errorf("document worker failed: %w (stderr: %s)", err, diag)
		}
		return nil, fmt.Errorf("document worker failed: %w", err)
	}
	ocr := &runtimev1.DocumentOcrResult{}
	if err = (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(data, ocr); err != nil {
		return nil, fmt.Errorf("invalid document worker output: %w", err)
	}
	if err = localexecution.ValidateDocumentResults(p, nil, ocr); err != nil {
		return nil, err
	}
	return ocr, nil
}

type boundedDocumentStderr struct {
	mu    sync.Mutex
	limit int
	buf   bytes.Buffer
}

func (b *boundedDocumentStderr) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	remaining := b.limit - b.buf.Len()
	if remaining > 0 {
		chunk := p
		if len(chunk) > remaining {
			chunk = chunk[:remaining]
		}
		_, _ = b.buf.Write(chunk)
	}
	return len(p), nil
}

func (b *boundedDocumentStderr) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
