package engine

import (
	"bytes"
	"context"
	_ "embed"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
	"github.com/nimiplatform/nimi/runtime/internal/capabilitydriver"
	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const DocumentConsumerID = capabilitydriver.DocumentConsumerID

//go:embed assets/document_pages.py
var documentPageScript []byte

type DocumentPageHost struct {
	proofs *verifiedFileProofCache
}

func NewDocumentPageHost(manager *Manager) DocumentPageHost {
	return DocumentPageHost{proofs: manager.fileProofCache()}
}

// @nimi-authority: rule.nimi.runtime.ai-provider.document-layout
// @nimi-authority: rule.nimi.runtime.ai-provider.document-ocr
func (h DocumentPageHost) ExecuteDocumentPage(ctx context.Context, p *capabilitydriver.DocumentPlan, onStart func() error) (*runtimev1.DocumentLayoutResult, *runtimev1.DocumentOcrResult, error) {
	manifest, err := ReadPythonDependencyProfileManifest(p.ProfileRoot)
	if err != nil {
		return nil, nil, executionFailure(localexecution.FailureLoad, err)
	}
	id := manifest.Identity
	if manifest.ValidationConsumer != DocumentConsumerID || id.PlatformTuple != runtime.GOOS+"/"+runtime.GOARCH || id.AcceleratorPlane != "cpu" || id.ProfileDigest != p.ProfileDigest || id.DriverBundleDigest != p.DriverDigest || id.DriverProtocol != capabilitydriver.DocumentProtocol {
		return nil, nil, executionFailure(localexecution.FailureLoad, fmt.Errorf("captured document profile changed"))
	}
	if err = VerifyPythonDependencyProfileStaticContent(p.ProfileRoot, DocumentConsumerID, id); err != nil {
		return nil, nil, executionFailure(localexecution.FailureLoad, err)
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
	if err = onStart(); err != nil {
		return nil, nil, err
	}
	if err = validateInvocationModelContentWithProofs(ctx, h.proofs, []capabilitydriver.InvocationExactBinding{p.Binding}); err != nil {
		return nil, nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, nil, executionFailure(localexecution.FailureLoad, err)
	}
	const maxJSON = 4 << 20
	data, readErr := io.ReadAll(io.LimitReader(stdout, maxJSON+1))
	if readErr != nil || len(data) > maxJSON {
		cancel()
		_ = cmd.Wait()
		return nil, nil, fmt.Errorf("document worker output exceeds its bound or cannot be read")
	}
	if err = cmd.Wait(); err != nil {
		return nil, nil, fmt.Errorf("document worker failed: %w", err)
	}
	var layout *runtimev1.DocumentLayoutResult
	var ocr *runtimev1.DocumentOcrResult
	var target proto.Message
	if p.Contract == "document.layout" {
		layout = &runtimev1.DocumentLayoutResult{}
		target = layout
	} else {
		ocr = &runtimev1.DocumentOcrResult{}
		target = ocr
	}
	if err = (protojson.UnmarshalOptions{DiscardUnknown: false}).Unmarshal(data, target); err != nil {
		return nil, nil, fmt.Errorf("invalid document worker output: %w", err)
	}
	if err = localexecution.ValidateDocumentResults(p, layout, ocr); err != nil {
		return nil, nil, err
	}
	return layout, ocr, nil
}
