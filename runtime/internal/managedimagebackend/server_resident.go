package managedimagebackend

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/nimiplatform/nimi/runtime/internal/localexecution"
)

var managedImageBackendGOOS = runtime.GOOS

var stableDiffusionCPPCUDARequiredArtifacts = []string{
	"cudart64_12.dll",
	"cublas64_12.dll",
	"cublasLt64_12.dll",
}

type managedImageCommand interface {
	Start() error
	Wait() error
	Interrupt() error
	Kill() error
}

type managedImageCommandFactory func(ctx context.Context, executablePath string, args []string, workingDir string, env []string) (managedImageCommand, io.ReadCloser, io.ReadCloser, error)
type managedImageReadinessProbe func(ctx context.Context, client *http.Client, endpoint string) error
type managedImageGenerateRequester func(ctx context.Context, client *http.Client, endpoint string, loaded loadModelState, req imageGenerateState, onProgress func(imageGenerateProgress) error) ([]byte, error)

type execManagedImageCommand struct {
	cmd *exec.Cmd
}

func (c *execManagedImageCommand) Start() error {
	if c == nil || c.cmd == nil {
		return fmt.Errorf("managed image command is unavailable")
	}
	return c.cmd.Start()
}

func (c *execManagedImageCommand) Wait() error {
	if c == nil || c.cmd == nil {
		return fmt.Errorf("managed image command is unavailable")
	}
	return c.cmd.Wait()
}

func (c *execManagedImageCommand) Interrupt() error {
	if c == nil || c.cmd == nil || c.cmd.Process == nil {
		return nil
	}
	return c.cmd.Process.Signal(os.Interrupt)
}

func (c *execManagedImageCommand) Kill() error {
	if c == nil || c.cmd == nil || c.cmd.Process == nil {
		return nil
	}
	return c.cmd.Process.Kill()
}

type residentAuthTransport struct{ origin, key string }

func (auth residentAuthTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	if request.URL.Scheme != "http" || "http://"+request.URL.Host != auth.origin {
		return nil, fmt.Errorf("unexpected image resident endpoint")
	}
	request = request.Clone(request.Context())
	request.Header.Set("Authorization", "Bearer "+auth.key)
	return http.DefaultTransport.RoundTrip(request)
}

type stableDiffusionCPPResident struct {
	client         *http.Client
	fingerprint    string
	endpoint       string
	startupArgs    []string
	startupSummary string
	command        managedImageCommand
	cancel         context.CancelFunc
	logCapture     *managedImageLogCapture

	done chan struct{}

	mu      sync.RWMutex
	exited  bool
	exitErr error
}

type managedImageLogCapture struct {
	mu          sync.Mutex
	builder     strings.Builder
	outOfMemory bool
}

func streamManagedImageCommandOutput(reader io.ReadCloser, stream string, label string, capture *managedImageLogCapture, wg *sync.WaitGroup) {
	defer wg.Done()
	if reader == nil {
		return
	}
	defer func() { _ = reader.Close() }()
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	scanner.Split(splitManagedImageLogToken)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if capture != nil {
			capture.Append(line)
		}
		log.Printf("%s output stream=%s line=%s", defaultManagedImageString(strings.TrimSpace(label), "managed image resident"), stream, line)
	}
	if err := scanner.Err(); err != nil {
		log.Printf("%s output read failed stream=%s error=%v", defaultManagedImageString(strings.TrimSpace(label), "managed image resident"), stream, err)
	}
}

func splitManagedImageLogToken(data []byte, atEOF bool) (advance int, token []byte, err error) {
	for i := 0; i < len(data); i++ {
		switch data[i] {
		case '\n':
			return i + 1, data[:i], nil
		case '\r':
			if i+1 < len(data) && data[i+1] == '\n' {
				return i + 2, data[:i], nil
			}
			return i + 1, data[:i], nil
		}
	}
	if atEOF && len(data) > 0 {
		return len(data), data, nil
	}
	return 0, nil, nil
}

func stableDiffusionCPPEnvironment(executablePath string, base []string, cudaRuntimeDir string) ([]string, error) {
	env := append([]string(nil), base...)
	mutated := false
	if managedImageBackendGOOS == "darwin" {
		executableDir := strings.TrimSpace(path.Dir(strings.TrimSpace(executablePath)))
		if executableDir != "" && executableDir != "." {
			env = upsertPathListEnv(env, "DYLD_LIBRARY_PATH", executableDir, ":")
			env = upsertPathListEnv(env, "DYLD_FALLBACK_LIBRARY_PATH", executableDir, ":")
			mutated = true
		}
	}
	if managedImageBackendGOOS == "windows" && strings.TrimSpace(cudaRuntimeDir) != "" {
		canonicalDir, err := validateStableDiffusionCPPCUDARuntimeDir(cudaRuntimeDir)
		if err != nil {
			return nil, err
		}
		env = upsertPathListEnv(env, "PATH", canonicalDir, string(os.PathListSeparator))
		mutated = true
	}
	if !mutated {
		return nil, nil
	}
	return env, nil
}

func upsertPathListEnv(env []string, key string, value string, separator string) []string {
	trimmedKey := strings.TrimSpace(key)
	trimmedValue := strings.TrimSpace(value)
	if trimmedKey == "" || trimmedValue == "" {
		return env
	}
	prefix := trimmedKey + "="
	for index, entry := range env {
		name, current, ok := strings.Cut(entry, "=")
		if !ok || !managedImageEnvKeyEqual(name, trimmedKey) {
			continue
		}
		env[index] = prefix + prependPathListValue(current, trimmedValue, separator)
		return env
	}
	return append(env, prefix+trimmedValue)
}

func prependPathListValue(current string, prepend string, separator string) string {
	trimmedPrepend := strings.TrimSpace(prepend)
	if trimmedPrepend == "" {
		return strings.TrimSpace(current)
	}
	trimmedCurrent := strings.TrimSpace(current)
	if trimmedCurrent == "" {
		return trimmedPrepend
	}
	if separator == "" {
		separator = string(os.PathListSeparator)
	}
	for _, candidate := range strings.Split(trimmedCurrent, separator) {
		if managedImagePathValueEqual(strings.TrimSpace(candidate), trimmedPrepend) {
			return trimmedCurrent
		}
	}
	return trimmedPrepend + separator + trimmedCurrent
}

func managedImageEnvKeyEqual(left string, right string) bool {
	if managedImageBackendGOOS == "windows" {
		return strings.EqualFold(strings.TrimSpace(left), strings.TrimSpace(right))
	}
	return strings.TrimSpace(left) == strings.TrimSpace(right)
}

func managedImagePathValueEqual(left string, right string) bool {
	if managedImageBackendGOOS == "windows" {
		return strings.EqualFold(strings.TrimSpace(left), strings.TrimSpace(right))
	}
	return strings.TrimSpace(left) == strings.TrimSpace(right)
}

func validateStableDiffusionCPPCUDARuntimeDir(rawDir string) (string, error) {
	trimmed := strings.TrimSpace(rawDir)
	if trimmed == "" {
		return "", fmt.Errorf("managed image CUDA runtime dir is required")
	}
	canonicalDir, err := filepath.Abs(filepath.Clean(trimmed))
	if err != nil {
		return "", fmt.Errorf("canonicalize shared CUDA dependency path: %w", err)
	}
	for _, artifact := range stableDiffusionCPPCUDARequiredArtifacts {
		if ok, err := stableDiffusionCPPArtifactExistsCaseInsensitive(canonicalDir, artifact); err != nil {
			return "", fmt.Errorf("read shared CUDA dependency path: %w", err)
		} else if !ok {
			return "", fmt.Errorf("shared CUDA dependency DLL set is incomplete: missing %s", artifact)
		}
	}
	return canonicalDir, nil
}

func stableDiffusionCPPArtifactExistsCaseInsensitive(root string, artifactName string) (bool, error) {
	entries, err := os.ReadDir(root)
	if err != nil {
		return false, err
	}
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(entry.Name()), strings.TrimSpace(artifactName)) {
			return true, nil
		}
	}
	return false, nil
}

func (c *managedImageLogCapture) Append(line string) {
	if c == nil {
		return
	}
	trimmed := strings.TrimSpace(line)
	if trimmed == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if localexecution.IsMemoryAllocationFailure(trimmed) {
		c.outOfMemory = true
	}
	const limit = 4096
	if len(trimmed) >= limit {
		trimmed = trimmed[len(trimmed)-limit:]
	}
	if c.builder.Len()+len(trimmed)+1 > limit {
		previous := c.builder.String()
		keep := limit - len(trimmed) - 1
		c.builder.Reset()
		if keep > 0 {
			c.builder.WriteString(previous[len(previous)-keep:])
		}
	}
	if c.builder.Len() > 0 {
		c.builder.WriteString("\n")
	}
	c.builder.WriteString(trimmed)
}

func (c *managedImageLogCapture) takeAllocationFailure() bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	failed := c.outOfMemory
	c.outOfMemory = false
	return failed
}

func (c *managedImageLogCapture) String() string {
	if c == nil {
		return ""
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return strings.TrimSpace(c.builder.String())
}

func (r *stableDiffusionCPPResident) markExited(err error) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.exited = true
	r.exitErr = err
	r.mu.Unlock()
	close(r.done)
}

func (r *stableDiffusionCPPResident) hasExited() bool {
	if r == nil {
		return true
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.exited
}

func (r *stableDiffusionCPPResident) wait(timeout time.Duration) bool {
	if r == nil {
		return true
	}
	if timeout <= 0 {
		<-r.done
		return true
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-r.done:
		return true
	case <-timer.C:
		return false
	}
}

func (r *stableDiffusionCPPResident) stop(timeout time.Duration) error {
	if r == nil {
		return nil
	}
	if r.cancel != nil {
		r.cancel()
	}
	if r.command != nil {
		_ = r.command.Interrupt()
	}
	if r.wait(timeout) {
		return nil
	}
	if r.command != nil {
		_ = r.command.Kill()
	}
	if r.wait(timeout) {
		return nil
	}
	return fmt.Errorf("timed out stopping managed image resident process")
}

func defaultManagedImageCommandFactory(ctx context.Context, executablePath string, args []string, workingDir string, env []string) (managedImageCommand, io.ReadCloser, io.ReadCloser, error) {
	command := exec.CommandContext(ctx, executablePath, args...)
	command.Dir = workingDir
	if len(env) > 0 {
		command.Env = env
	}
	stdoutPipe, err := command.StdoutPipe()
	if err != nil {
		return nil, nil, nil, fmt.Errorf("capture stable-diffusion.cpp stdout: %w", err)
	}
	stderrPipe, err := command.StderrPipe()
	if err != nil {
		return nil, nil, nil, fmt.Errorf("capture stable-diffusion.cpp stderr: %w", err)
	}
	return &execManagedImageCommand{cmd: command}, stdoutPipe, stderrPipe, nil
}

func (d *stableDiffusionCPPDriver) startResidentLocked(config stableDiffusionCPPResidentConfig, fingerprint string) (result *stableDiffusionCPPResident, returnErr error) {
	if d == nil {
		return nil, fmt.Errorf("managed image backend driver unavailable")
	}
	port, err := reserveManagedImageLoopbackPort()
	if err != nil {
		return nil, err
	}
	endpoint := fmt.Sprintf("http://127.0.0.1:%d", port)
	startupArgs, err := stableDiffusionCPPResidentStartupArgs(config, port)
	if err != nil {
		return nil, err
	}
	startupSummary := stableDiffusionCPPResidentStartupSummary(config)
	env, err := stableDiffusionCPPEnvironment(d.serverExecutablePath, os.Environ(), d.cudaRuntimeDir)
	if err != nil {
		return nil, err
	}
	// The native server reads the key at startup. Keep it off argv and
	// remove its private temporary file as soon as readiness completes.
	token := NewWorkerToken()
	keyFile, err := os.CreateTemp("", "nimi-sd-key-*")
	if err != nil {
		return nil, fmt.Errorf("prepare image resident authentication: %w", err)
	}
	defer func() {
		if err := os.Remove(keyFile.Name()); err != nil && !errors.Is(err, os.ErrNotExist) {
			returnErr = errors.Join(returnErr, fmt.Errorf("remove image resident authentication file: %w", err))
			if result != nil {
				returnErr = errors.Join(returnErr, result.stop(5*time.Second))
				result = nil
			}
		}
	}()
	_, writeErr := keyFile.WriteString(token + "\n")
	closeErr := keyFile.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return nil, fmt.Errorf("write image resident authentication: %w", err)
	}
	startupArgs = append(startupArgs, "--api-key-file", keyFile.Name())
	client := &http.Client{Transport: residentAuthTransport{origin: endpoint, key: token}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	processCtx, cancel := context.WithCancel(context.Background())
	command, stdoutPipe, stderrPipe, err := d.commandFactory(processCtx, d.serverExecutablePath, startupArgs, d.workingDir, env)
	if err != nil {
		cancel()
		return nil, err
	}
	startedAt := time.Now()
	log.Printf("managed image resident process start executable=%s endpoint=%s fingerprint=%s startup_flags=%s",
		strings.TrimSpace(d.serverExecutablePath),
		endpoint,
		fingerprint,
		startupSummary,
	)
	if err := command.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("start stable-diffusion.cpp resident server: %w", err)
	}
	resident := &stableDiffusionCPPResident{
		client:         client,
		fingerprint:    fingerprint,
		endpoint:       endpoint,
		startupArgs:    append([]string(nil), startupArgs...),
		startupSummary: startupSummary,
		command:        command,
		cancel:         cancel,
		logCapture:     &managedImageLogCapture{},
		done:           make(chan struct{}),
	}
	var streamWG sync.WaitGroup
	streamWG.Add(2)
	go streamManagedImageCommandOutput(stdoutPipe, "stdout", "managed image resident", resident.logCapture, &streamWG)
	go streamManagedImageCommandOutput(stderrPipe, "stderr", "managed image resident", resident.logCapture, &streamWG)
	go func() {
		err := command.Wait()
		streamWG.Wait()
		resident.markExited(err)
		if err != nil {
			log.Printf("managed image resident process exited endpoint=%s fingerprint=%s error=%v",
				endpoint,
				fingerprint,
				err,
			)
			return
		}
		log.Printf("managed image resident process exited endpoint=%s fingerprint=%s", endpoint, fingerprint)
	}()

	readyCtx, readyCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer readyCancel()
	if err := d.readinessProbe(readyCtx, client, endpoint); err != nil {
		_ = resident.stop(5 * time.Second)
		message := strings.TrimSpace(resident.logCapture.String())
		if message == "" {
			return nil, fmt.Errorf("wait for stable-diffusion.cpp resident server: %w", err)
		}
		return nil, fmt.Errorf("wait for stable-diffusion.cpp resident server: %w: %s", err, message)
	}
	log.Printf("managed image resident process ready endpoint=%s fingerprint=%s duration_ms=%d startup_flags=%s",
		endpoint,
		fingerprint,
		time.Since(startedAt).Milliseconds(),
		startupSummary,
	)
	return resident, nil
}

func (d *stableDiffusionCPPDriver) stopResidentLocked(reason string) error {
	if d == nil || d.resident == nil {
		return nil
	}
	resident := d.resident
	d.resident = nil
	startedAt := time.Now()
	log.Printf("managed image resident process stop endpoint=%s fingerprint=%s reason=%s",
		resident.endpoint,
		resident.fingerprint,
		defaultManagedImageString(strings.TrimSpace(reason), "unspecified"),
	)
	if err := resident.stop(5 * time.Second); err != nil {
		log.Printf("managed image resident process stop failed endpoint=%s fingerprint=%s duration_ms=%d error=%v",
			resident.endpoint,
			resident.fingerprint,
			time.Since(startedAt).Milliseconds(),
			err,
		)
		return err
	}
	log.Printf("managed image resident process stopped endpoint=%s fingerprint=%s duration_ms=%d",
		resident.endpoint,
		resident.fingerprint,
		time.Since(startedAt).Milliseconds(),
	)
	return nil
}

func reserveManagedImageLoopbackPort() (int, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, fmt.Errorf("reserve managed image loopback port: %w", err)
	}
	defer func() { _ = listener.Close() }()
	address, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		return 0, fmt.Errorf("resolve managed image loopback port: unexpected address type %T", listener.Addr())
	}
	return address.Port, nil
}

func defaultStableDiffusionCPPReadinessProbe(ctx context.Context, client *http.Client, endpoint string) error {
	if client == nil {
		client = &http.Client{}
	}
	target := strings.TrimRight(strings.TrimSpace(endpoint), "/") + "/v1/models"
	for {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			return fmt.Errorf("create readiness request: %w", err)
		}
		resp, err := client.Do(req)
		if err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			if err != nil {
				return fmt.Errorf("probe resident readiness: %w", err)
			}
			return fmt.Errorf("probe resident readiness: status %d", resp.StatusCode)
		case <-time.After(200 * time.Millisecond):
		}
	}
}
