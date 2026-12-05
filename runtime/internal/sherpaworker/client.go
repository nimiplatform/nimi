package sherpaworker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines

const (
	defaultStartupTimeout  = 30 * time.Second
	defaultShutdownTimeout = 3 * time.Second
	maxStderrBufferBytes   = 32 * 1024
)

// ClientConfig configures a supervised resident stdio Sherpa worker client.
type ClientConfig struct {
	// ExecutablePath is the absolute path to the `nimi` executable (defaults to os.Executable()).
	ExecutablePath string
	// CommandArgsPrefix precedes `--package-dir <dir>` (defaults to ["sherpa-worker"]).
	CommandArgsPrefix []string
	// ExtraEnv appends additional environment variables (intended only for test helper hooks).
	ExtraEnv []string
	// StartupTimeout bounds initial worker startup and ping handshake.
	StartupTimeout time.Duration
	// Logger receives structured diagnostics (optional).
	Logger *slog.Logger
}

type workerProcess struct {
	packageDir string
	cmd        *exec.Cmd
	guard      *workerProcessGuard
	stdin      io.WriteCloser
	stdout     *bufio.Scanner
	stderr     *boundedTailBuffer
	waitDone   chan struct{}
}

// Client supervises one private resident Sherpa-ONNX stdio worker process with
// strict single-active-call isolation, resident reuse for identical package identity,
// confirmed hard process termination on cancellation, and automatic respawn self-healing
// after crash or forced-termination failures.
type Client struct {
	cfg                  ClientConfig
	sem                  chan struct{}
	proc                 *workerProcess
	retiringMu           sync.Mutex
	retiring             *workerProcess
	nextID               atomic.Uint64
	forceKillWaitTimeout time.Duration
}

// NewClient constructs a supervised Sherpa worker client.
func NewClient(cfg ClientConfig) *Client {
	if cfg.StartupTimeout <= 0 {
		cfg.StartupTimeout = defaultStartupTimeout
	}
	if len(cfg.CommandArgsPrefix) == 0 {
		cfg.CommandArgsPrefix = []string{"sherpa-worker"}
	} else {
		cfg.CommandArgsPrefix = append([]string(nil), cfg.CommandArgsPrefix...)
	}
	if len(cfg.ExtraEnv) > 0 {
		cfg.ExtraEnv = append([]string(nil), cfg.ExtraEnv...)
	}
	return &Client{
		cfg:                  cfg,
		sem:                  make(chan struct{}, 1),
		forceKillWaitTimeout: 5 * time.Second,
	}
}

func (c *Client) acquire(ctx context.Context) (func(), error) {
	if c == nil {
		return nil, wrapError(ErrorKindLoad, fmt.Errorf("sherpa worker client is unavailable"))
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	select {
	case c.sem <- struct{}{}:
		if err := ctx.Err(); err != nil {
			<-c.sem
			return nil, err
		}
		var once sync.Once
		return func() {
			once.Do(func() { <-c.sem })
		}, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

// Ping ensures the worker is running for packageDir and returns its verified native versions.
func (c *Client) Ping(ctx context.Context, packageDir string) (InfoOutput, error) {
	release, err := c.acquire(ctx)
	if err != nil {
		return InfoOutput{}, err
	}
	defer release()

	resp, err := c.callLocked(ctx, packageDir, Request{Op: OpPing})
	if err != nil {
		return InfoOutput{}, err
	}
	if resp.Info == nil {
		return InfoOutput{}, wrapError(ErrorKindInference, fmt.Errorf("sherpa worker ping returned empty info"))
	}
	return *resp.Info, nil
}

// Embed extracts a speaker embedding vector using the supervised Sherpa worker.
func (c *Client) Embed(ctx context.Context, packageDir string, req EmbedRequest) ([]float64, error) {
	release, err := c.acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer release()

	resp, err := c.callLocked(ctx, packageDir, Request{Op: OpSpeakerEmbed, Embed: &req})
	if err != nil {
		return nil, err
	}
	return resp.Vector, nil
}

// Diarize executes offline speaker diarization and interval normalization in the supervised Sherpa worker.
func (c *Client) Diarize(ctx context.Context, packageDir string, req DiarizeRequest) (DiarizationOutput, error) {
	release, err := c.acquire(ctx)
	if err != nil {
		return DiarizationOutput{}, err
	}
	defer release()

	resp, err := c.callLocked(ctx, packageDir, Request{Op: OpSpeakerDiarize, Diarize: &req})
	if err != nil {
		return DiarizationOutput{}, err
	}
	if resp.Diarization == nil {
		return DiarizationOutput{}, wrapError(ErrorKindInference, fmt.Errorf("sherpa worker diarization returned empty payload"))
	}
	return *resp.Diarization, nil
}

// Close terminates any resident worker process cleanly.
func (c *Client) Close() error {
	if c == nil {
		return nil
	}
	c.sem <- struct{}{}
	defer func() { <-c.sem }()
	if err := c.stopLocked(true); err != nil {
		return err
	}
	return c.checkRetiringClear()
}

func (c *Client) callLocked(ctx context.Context, packageDir string, req Request) (Response, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return Response{}, err
	}

	cleanedDir := filepath.Clean(strings.TrimSpace(packageDir))
	if cleanedDir == "" || !filepath.IsAbs(cleanedDir) {
		return Response{}, wrapError(ErrorKindLoad, fmt.Errorf("sherpa worker package directory must be absolute"))
	}
	if err := c.ensureRunningLocked(ctx, cleanedDir); err != nil {
		return Response{}, err
	}

	req.ID = strconv.FormatUint(c.nextID.Add(1), 10)
	req.Protocol = WorkerProtocol
	resp, err := c.roundTripLocked(ctx, req)
	if err != nil {
		return Response{}, err
	}
	if !resp.OK {
		kind := resp.ErrorKind
		if kind == "" {
			kind = ErrorKindInference
		}
		detail := strings.TrimSpace(resp.Error)
		if detail == "" {
			detail = "sherpa worker request failed"
		}
		return Response{}, wrapError(kind, errors.New(detail))
	}
	return resp, nil
}

func workerProcessExited(proc *workerProcess) bool {
	if proc == nil || proc.waitDone == nil {
		return true
	}
	select {
	case <-proc.waitDone:
		return true
	default:
		return false
	}
}

func (c *Client) retainRetiring(proc *workerProcess) {
	if proc == nil || workerProcessExited(proc) {
		if proc != nil {
			proc.guard.close()
		}
		return
	}
	c.retiringMu.Lock()
	c.retiring = proc
	c.retiringMu.Unlock()
	go func() {
		<-proc.waitDone
		proc.guard.close()
		c.retiringMu.Lock()
		if c.retiring == proc {
			c.retiring = nil
		}
		c.retiringMu.Unlock()
	}()
}

func (c *Client) checkRetiringClear() error {
	c.retiringMu.Lock()
	proc := c.retiring
	if proc != nil && workerProcessExited(proc) {
		c.retiring = nil
		proc = nil
	}
	c.retiringMu.Unlock()
	if proc == nil {
		return nil
	}
	if proc.guard != nil && !workerProcessExited(proc) {
		_ = proc.guard.terminate()
	}
	if proc.cmd != nil && proc.cmd.Process != nil && !workerProcessExited(proc) {
		_ = proc.cmd.Process.Kill()
	}
	return wrapError(ErrorKindProcessCrash, fmt.Errorf("previous sherpa worker process is still terminating after forced stop; retry shortly"))
}

func (c *Client) ensureRunningLocked(ctx context.Context, packageDir string) error {
	if err := c.checkRetiringClear(); err != nil {
		return err
	}
	if c.proc != nil {
		alive := false
		select {
		case <-c.proc.waitDone:
			// Process already exited.
		default:
			alive = true
		}
		if alive && c.proc.packageDir == packageDir {
			return nil
		}
		if err := c.stopLocked(true); err != nil {
			return err
		}
	}

	exePath := strings.TrimSpace(c.cfg.ExecutablePath)
	if exePath == "" {
		resolved, err := os.Executable()
		if err != nil {
			return wrapError(ErrorKindLoad, fmt.Errorf("resolve runtime executable for sherpa worker: %w", err))
		}
		exePath = resolved
	}
	if !filepath.IsAbs(exePath) {
		return wrapError(ErrorKindLoad, fmt.Errorf("sherpa worker executable path must be absolute"))
	}

	args := make([]string, 0, len(c.cfg.CommandArgsPrefix)+2)
	args = append(args, c.cfg.CommandArgsPrefix...)
	args = append(args, "--package-dir", packageDir)

	cmd := exec.Command(exePath, args...)
	configureWorkerCommand(cmd)
	if len(c.cfg.ExtraEnv) > 0 {
		cmd.Env = append(cmd.Env, c.cfg.ExtraEnv...)
	}
	cmd.Dir = packageDir

	stdin, err := cmd.StdinPipe()
	if err != nil {
		return wrapError(ErrorKindLoad, fmt.Errorf("open sherpa worker stdin: %w", err))
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return wrapError(ErrorKindLoad, fmt.Errorf("open sherpa worker stdout: %w", err))
	}
	stderrBuf := &boundedTailBuffer{limit: maxStderrBufferBytes}
	cmd.Stderr = stderrBuf

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = stdoutPipe.Close()
		return wrapError(ErrorKindLoad, fmt.Errorf("start sherpa worker: %w", err))
	}

	guard, guardErr := bindWorkerProcessGuard(cmd)
	if guardErr != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = stdin.Close()
		_ = stdoutPipe.Close()
		return wrapError(ErrorKindLoad, fmt.Errorf("bind sherpa worker lifecycle: %w", guardErr))
	}

	waitDone := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		guard.close()
		close(waitDone)
	}()

	scanner := bufio.NewScanner(stdoutPipe)
	scanner.Buffer(make([]byte, 4096), MaxFrameBytes)

	c.proc = &workerProcess{
		packageDir: packageDir,
		cmd:        cmd,
		guard:      guard,
		stdin:      stdin,
		stdout:     scanner,
		stderr:     stderrBuf,
		waitDone:   waitDone,
	}

	pingCtx, cancel := context.WithTimeout(ctx, c.cfg.StartupTimeout)
	defer cancel()
	pingReq := Request{
		ID:       strconv.FormatUint(c.nextID.Add(1), 10),
		Protocol: WorkerProtocol,
		Op:       OpPing,
	}
	resp, err := c.roundTripLocked(pingCtx, pingReq)
	if err != nil {
		if stopErr := c.stopLocked(false); stopErr != nil {
			return stopErr
		}
		if KindOf(err) == ErrorKindProcessCrash {
			return err
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return wrapError(ErrorKindLoad, fmt.Errorf("sherpa worker startup handshake failed: %w", err))
	}
	if !resp.OK || resp.Info == nil {
		if stopErr := c.stopLocked(false); stopErr != nil {
			return stopErr
		}
		return wrapError(ErrorKindLoad, fmt.Errorf("sherpa worker startup handshake rejected: %s", resp.Error))
	}
	if c.cfg.Logger != nil {
		c.cfg.Logger.Info("sherpa native worker ready",
			"sherpa_version", resp.Info.SherpaVersion,
			"onnxruntime_version", resp.Info.OnnxRuntimeVersion,
		)
	}
	return nil
}

func (c *Client) roundTripLocked(ctx context.Context, req Request) (Response, error) {
	proc := c.proc
	if proc == nil {
		return Response{}, wrapError(ErrorKindProcessCrash, fmt.Errorf("sherpa worker process is not running"))
	}
	payload, err := json.Marshal(req)
	if err != nil {
		return Response{}, wrapError(ErrorKindInputInvalid, fmt.Errorf("marshal sherpa worker request: %w", err))
	}
	if len(payload) > MaxFrameBytes {
		return Response{}, wrapError(ErrorKindInputInvalid, fmt.Errorf("sherpa worker request exceeds frame bound"))
	}
	payload = append(payload, '\n')

	type ioResult struct {
		resp Response
		err  error
	}
	replyCh := make(chan ioResult, 1)
	go func() {
		if _, writeErr := proc.stdin.Write(payload); writeErr != nil {
			replyCh <- ioResult{err: fmt.Errorf("write sherpa worker request: %w", writeErr)}
			return
		}
		if !proc.stdout.Scan() {
			scanErr := proc.stdout.Err()
			if scanErr == nil {
				scanErr = io.EOF
			}
			replyCh <- ioResult{err: fmt.Errorf("read sherpa worker response: %w", scanErr)}
			return
		}
		var resp Response
		dec := json.NewDecoder(bytes.NewReader(proc.stdout.Bytes()))
		dec.DisallowUnknownFields()
		if decodeErr := dec.Decode(&resp); decodeErr != nil {
			replyCh <- ioResult{err: fmt.Errorf("decode sherpa worker response: %w", decodeErr)}
			return
		}
		if resp.Protocol != WorkerProtocol || resp.ID != req.ID {
			replyCh <- ioResult{err: fmt.Errorf("sherpa worker response identity mismatch (id=%q want=%q)", resp.ID, req.ID)}
			return
		}
		replyCh <- ioResult{resp: resp}
	}()

	select {
	case result := <-replyCh:
		if result.err != nil {
			stderrDetail := proc.stderr.String()
			if stopErr := c.stopLocked(false); stopErr != nil {
				return Response{}, stopErr
			}
			if ctx.Err() != nil {
				return Response{}, ctx.Err()
			}
			if stderrDetail != "" {
				return Response{}, wrapError(ErrorKindProcessCrash, fmt.Errorf("%w (stderr: %s)", result.err, stderrDetail))
			}
			return Response{}, wrapError(ErrorKindProcessCrash, result.err)
		}
		return result.resp, nil
	case <-ctx.Done():
		// Hard-terminate the worker tree so the blocking C call ends and confirm exit
		// before releasing the caller's single-active-call lease.
		stopErr := c.stopLocked(false)
		if stopErr != nil {
			return Response{}, stopErr
		}
		<-replyCh
		return Response{}, ctx.Err()
	}
}

func (c *Client) stopLocked(graceful bool) error {
	proc := c.proc
	if proc == nil {
		return nil
	}
	c.proc = nil

	if proc.stdin != nil {
		_ = proc.stdin.Close()
	}
	if graceful {
		select {
		case <-proc.waitDone:
			proc.guard.close()
			return nil
		case <-time.After(defaultShutdownTimeout):
		}
	}

	if err := proc.guard.terminate(); err != nil && proc.cmd != nil && proc.cmd.Process != nil {
		_ = proc.cmd.Process.Kill()
	}
	killWait := c.forceKillWaitTimeout
	if killWait <= 0 {
		killWait = 5 * time.Second
	}
	select {
	case <-proc.waitDone:
		proc.guard.close()
		return nil
	case <-time.After(killWait):
		if proc.cmd != nil && proc.cmd.Process != nil {
			_ = proc.cmd.Process.Kill()
		}
		if workerProcessExited(proc) {
			proc.guard.close()
			return nil
		}
		c.retainRetiring(proc)
		err := fmt.Errorf("sherpa worker process is still terminating after forced stop; retry shortly")
		if c.cfg.Logger != nil {
			c.cfg.Logger.Warn("sherpa worker forced termination reap timed out; retaining exit handle until process exits")
		}
		return wrapError(ErrorKindProcessCrash, err)
	}
}

type boundedTailBuffer struct {
	mu    sync.Mutex
	limit int
	data  []byte
}

func (b *boundedTailBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	n := len(p)
	if b.limit <= 0 {
		return n, nil
	}
	if len(p) >= b.limit {
		b.data = append(b.data[:0], p[len(p)-b.limit:]...)
		return n, nil
	}
	excess := len(b.data) + len(p) - b.limit
	if excess > 0 {
		copy(b.data, b.data[excess:])
		b.data = b.data[:len(b.data)-excess]
	}
	b.data = append(b.data, p...)
	return n, nil
}

func (b *boundedTailBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.TrimSpace(string(b.data))
}
