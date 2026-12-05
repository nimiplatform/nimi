// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxWorkerDiagnosticBytes = 32 << 10
	workerShutdownGrace      = 2 * time.Second
	workerForceKillTimeout   = 15 * time.Second
)

// ClientConfig configures a Runtime-owned private ORT worker child process.
// ExecutablePath is normally the current `nimi` binary invoked with `ort-worker serve`.
type ClientConfig struct {
	ExecutablePath        string
	ExtraArgsPrefix       []string
	LibraryPath           string
	ExpectedLibrarySHA256 string
	ExpectedArchiveSHA256 string
	WorkingDir            string
	Env                   []string
	ConfigureCommand      func(*exec.Cmd) error
	BindLifecycle         func(*exec.Cmd) (terminate func() error, waitTree func(context.Context) error, err error)
	AfterStart            func()
	ReleaseOwnerGuard     func()
}

// Client communicates with one isolated ORT worker subprocess over private
// binary-framed stdin/stdout. It enforces single-active-call isolation and
// hard-terminates the worker on cancellation before releasing the lease.
type Client struct {
	mu                sync.Mutex
	cmd               *exec.Cmd
	stdin             io.WriteCloser
	stdout            io.ReadCloser
	reader            *bufio.Reader
	stderr            *boundedDiagBuffer
	waitDone          chan struct{}
	terminate         func() error
	waitTree          func(context.Context) error
	release           func()
	releaseOnce       sync.Once
	forceKillTimeout  time.Duration
	closed            bool
	poisoned          bool
	retiring          bool
	retiringWatchOnce sync.Once
	closeErr          error
}

func StartClient(ctx context.Context, cfg ClientConfig) (*Client, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, workerError(ErrCodeCanceled, err)
	}
	if !filepath.IsAbs(strings.TrimSpace(cfg.ExecutablePath)) {
		return nil, workerError(ErrCodeInvalidRequest, fmt.Errorf("ort worker executable path must be absolute"))
	}
	if !filepath.IsAbs(strings.TrimSpace(cfg.LibraryPath)) {
		return nil, workerError(ErrCodeInvalidRequest, fmt.Errorf("ort worker library path must be absolute"))
	}

	args := make([]string, 0, len(cfg.ExtraArgsPrefix)+8)
	args = append(args, cfg.ExtraArgsPrefix...)
	args = append(args, "ort-worker", "serve", "--library", cfg.LibraryPath)
	if sha := strings.TrimSpace(cfg.ExpectedLibrarySHA256); sha != "" {
		args = append(args, "--expected-library-sha256", sha)
	}
	if archiveSHA := strings.TrimSpace(cfg.ExpectedArchiveSHA256); archiveSHA != "" {
		args = append(args, "--expected-archive-sha256", archiveSHA)
	}

	cmd := exec.Command(cfg.ExecutablePath, args...)
	if strings.TrimSpace(cfg.WorkingDir) != "" {
		cmd.Dir = cfg.WorkingDir
	} else {
		cmd.Dir = filepath.Dir(cfg.LibraryPath)
	}
	if len(cfg.Env) > 0 {
		cmd.Env = append([]string(nil), cfg.Env...)
	}
	if cfg.ConfigureCommand != nil {
		if err := cfg.ConfigureCommand(cmd); err != nil {
			if cfg.ReleaseOwnerGuard != nil {
				cfg.ReleaseOwnerGuard()
			}
			return nil, workerError(ErrCodeLibraryLoad, fmt.Errorf("configure ort worker command: %w", err))
		}
	}

	stdin, err := cmd.StdinPipe()
	if err != nil {
		if cfg.ReleaseOwnerGuard != nil {
			cfg.ReleaseOwnerGuard()
		}
		return nil, workerError(ErrCodeLibraryLoad, fmt.Errorf("open ort worker stdin: %w", err))
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		if cfg.ReleaseOwnerGuard != nil {
			cfg.ReleaseOwnerGuard()
		}
		return nil, workerError(ErrCodeLibraryLoad, fmt.Errorf("open ort worker stdout: %w", err))
	}
	stderr := &boundedDiagBuffer{limit: maxWorkerDiagnosticBytes}
	cmd.Stderr = stderr

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		_ = stdout.Close()
		if cfg.ReleaseOwnerGuard != nil {
			cfg.ReleaseOwnerGuard()
		}
		return nil, workerError(ErrCodeLibraryLoad, fmt.Errorf("start ort worker: %w", err))
	}
	if cfg.AfterStart != nil {
		cfg.AfterStart()
	}

	var terminateFn func() error
	var waitTreeFn func(context.Context) error
	if cfg.BindLifecycle != nil {
		terminateFn, waitTreeFn, err = cfg.BindLifecycle(cmd)
		if err != nil {
			_ = stdin.Close()
			_ = stdout.Close()
			_ = cmd.Process.Kill()
			bindWaitDone := make(chan struct{})
			go func() {
				_ = cmd.Wait()
				close(bindWaitDone)
			}()
			bindTimer := time.NewTimer(workerForceKillTimeout)
			exited := false
			select {
			case <-bindWaitDone:
				exited = true
			case <-bindTimer.C:
			}
			bindTimer.Stop()
			if !exited {
				retiringErr := fmt.Errorf("bind ort worker lifecycle (%w) and process exit timed out after %s; retry shortly", err, workerForceKillTimeout)
				retiringClient := &Client{
					cmd:      cmd,
					waitDone: bindWaitDone,
					release:  cfg.ReleaseOwnerGuard,
					closed:   true,
					poisoned: true,
					retiring: true,
					closeErr: retiringErr,
				}
				retiringClient.watchRetiringExitLocked()
				return retiringClient, workerError(ErrCodeTerminationUnconfirmed, retiringErr)
			}
			if cfg.ReleaseOwnerGuard != nil {
				cfg.ReleaseOwnerGuard()
			}
			return nil, workerError(ErrCodeLibraryLoad, fmt.Errorf("bind ort worker lifecycle: %w", err))
		}
	}

	waitDone := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(waitDone)
	}()

	client := &Client{
		cmd:       cmd,
		stdin:     stdin,
		stdout:    stdout,
		reader:    bufio.NewReaderSize(stdout, 64<<10),
		stderr:    stderr,
		waitDone:  waitDone,
		terminate: terminateFn,
		waitTree:  waitTreeFn,
		release:   cfg.ReleaseOwnerGuard,
	}

	// Verify startup immediately via Probe so library/ABI mismatch fails fast.
	if _, err := client.Probe(ctx); err != nil {
		var stopErr *WorkerError
		if errors.As(err, &stopErr) && stopErr.Code == ErrCodeTerminationUnconfirmed {
			return client, err
		}
		if closeErr := client.Close(); closeErr != nil {
			return client, workerError(ErrCodeTerminationUnconfirmed, fmt.Errorf("ort worker startup failed (%v) and termination unconfirmed: %w", err, closeErr))
		}
		return nil, err
	}
	return client, nil
}

func (c *Client) Probe(ctx context.Context) (ProbeResult, error) {
	resp, _, err := c.call(ctx, wireRequest{Op: opProbe}, nil)
	if err != nil {
		return ProbeResult{}, err
	}
	if resp.Probe == nil {
		return ProbeResult{}, workerError(ErrCodeLibraryLoad, fmt.Errorf("ort worker probe returned empty body"))
	}
	return *resp.Probe, nil
}

func (c *Client) Load(ctx context.Context, req LoadRequest) (LoadResult, error) {
	copyReq := req
	resp, _, err := c.call(ctx, wireRequest{Op: opLoad, Load: &copyReq}, nil)
	if err != nil {
		return LoadResult{}, err
	}
	if resp.Load == nil {
		return LoadResult{}, workerError(ErrCodeModelLoad, fmt.Errorf("ort worker load returned empty body"))
	}
	return *resp.Load, nil
}

func (c *Client) Run(ctx context.Context, req RunRequest) (RunResult, error) {
	metas, err := tensorMetasFromValues(req.Inputs)
	if err != nil {
		return RunResult{}, workerError(ErrCodeInvalidRequest, err)
	}
	resp, outputs, err := c.call(ctx, wireRequest{
		Op:          opRun,
		Inputs:      metas,
		OutputNames: append([]string(nil), req.OutputNames...),
	}, req.Inputs)
	if err != nil {
		return RunResult{}, err
	}
	if len(outputs) != len(resp.Outputs) {
		return RunResult{}, workerError(ErrCodeInference, fmt.Errorf("ort worker output count mismatch"))
	}
	return RunResult{Outputs: outputs}, nil
}

func (c *Client) Unload(ctx context.Context) error {
	_, _, err := c.call(ctx, wireRequest{Op: opUnload}, nil)
	return err
}

// Poisoned reports whether the worker process suffered cancellation, framing
// failure, or exit and must not be reused.
func (c *Client) Poisoned() bool {
	if c == nil {
		return true
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed || c.poisoned
}

// WaitDone returns the channel closed when the worker process has exited, or
// nil if no worker process is attached.
func (c *Client) WaitDone() <-chan struct{} {
	if c == nil {
		return nil
	}
	return c.waitDone
}

func (c *Client) processExited() bool {
	if c == nil || c.waitDone == nil {
		return true
	}
	select {
	case <-c.waitDone:
		return true
	default:
		return false
	}
}

// Exited reports non-blockingly whether the underlying worker process and any
// bound process-tree exit handle have both completed.
func (c *Client) Exited() bool {
	if c == nil {
		return true
	}
	if !c.processExited() {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.waitTree == nil
}

func (c *Client) Close() error {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closeLocked(true)
}

func (c *Client) call(ctx context.Context, req wireRequest, tensors []TensorValue) (wireResponse, []TensorValue, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || c.poisoned {
		return wireResponse{}, nil, workerError(ErrCodeCanceled, fmt.Errorf("ort worker client is closed"))
	}
	if err := ctx.Err(); err != nil {
		return wireResponse{}, nil, workerError(ErrCodeCanceled, err)
	}

	type callOutcome struct {
		resp    wireResponse
		outputs []TensorValue
		err     error
	}
	stdin := c.stdin
	reader := c.reader
	done := make(chan callOutcome, 1)
	go func() {
		if err := writeFramedMessage(stdin, req, tensors); err != nil {
			done <- callOutcome{err: fmt.Errorf("send ort worker request: %w", err)}
			return
		}
		var resp wireResponse
		outputs, err := readFramedMessage(reader, &resp, func() []wireTensorMeta { return resp.Outputs })
		if err != nil {
			done <- callOutcome{err: fmt.Errorf("read ort worker response: %w", err)}
			return
		}
		done <- callOutcome{resp: resp, outputs: outputs}
	}()

	select {
	case outcome := <-done:
		if outcome.err != nil {
			diag := strings.TrimSpace(c.stderr.String())
			closeErr := c.closeLocked(false)
			if closeErr != nil {
				if diag != "" {
					return wireResponse{}, nil, workerError(ErrCodeTerminationUnconfirmed, fmt.Errorf("%w (stderr: %s); termination unconfirmed: %v", outcome.err, diag, closeErr))
				}
				return wireResponse{}, nil, workerError(ErrCodeTerminationUnconfirmed, fmt.Errorf("%w; termination unconfirmed: %v", outcome.err, closeErr))
			}
			if diag != "" {
				return wireResponse{}, nil, workerError(ErrCodeInference, fmt.Errorf("%w (stderr: %s)", outcome.err, diag))
			}
			return wireResponse{}, nil, workerError(ErrCodeInference, outcome.err)
		}
		if !outcome.resp.OK {
			if outcome.resp.Error != nil {
				return wireResponse{}, nil, outcome.resp.Error
			}
			return wireResponse{}, nil, workerError(ErrCodeInference, fmt.Errorf("ort worker returned unspecified error"))
		}
		return outcome.resp, outcome.outputs, nil

	case <-ctx.Done():
		// Hard-terminate the worker on in-flight cancellation and confirm exit
		// before returning so no late output or live native call survives.
		closeErr := c.closeLocked(false)
		if closeErr != nil {
			return wireResponse{}, nil, workerError(ErrCodeTerminationUnconfirmed, fmt.Errorf("ort worker cancel termination unconfirmed: %w", closeErr))
		}
		<-done
		return wireResponse{}, nil, workerError(ErrCodeCanceled, ctx.Err())
	}
}

func (c *Client) effectiveForceKillTimeout() time.Duration {
	if c != nil && c.forceKillTimeout > 0 {
		return c.forceKillTimeout
	}
	return workerForceKillTimeout
}

func (c *Client) releaseGuardOnce() {
	if c == nil {
		return
	}
	c.releaseOnce.Do(func() {
		if c.release != nil {
			c.release()
			c.release = nil
		}
	})
}

func (c *Client) watchRetiringExitLocked() {
	waitDone := c.waitDone
	if waitDone == nil {
		return
	}
	c.retiringWatchOnce.Do(func() {
		go func() {
			<-waitDone
			c.mu.Lock()
			defer c.mu.Unlock()
			c.retiring = false
			if c.waitTree != nil {
				waitCtx, cancelWait := context.WithTimeout(context.Background(), c.effectiveForceKillTimeout())
				treeErr := c.waitTree(waitCtx)
				cancelWait()
				if treeErr != nil {
					c.closeErr = treeErr
					return
				}
				c.waitTree = nil
			}
			c.closeErr = nil
			c.releaseGuardOnce()
		}()
	})
}

func (c *Client) closeLocked(graceful bool) error {
	if c.closed && c.closeErr == nil {
		return nil
	}
	c.closed = true
	c.poisoned = true

	if graceful && c.stdin != nil {
		_ = writeFramedMessage(c.stdin, wireRequest{Op: opShutdown}, nil)
	}
	if c.stdin != nil {
		_ = c.stdin.Close()
		c.stdin = nil
	}

	exited := c.processExited()
	killTimeout := c.effectiveForceKillTimeout()
	if c.retiring && !exited {
		// Previous forced termination already timed out and the process is
		// still alive: re-signal and fail fast with a retryable error rather
		// than blocking another full force-kill timeout.
		c.forceKillLocked()
		c.closeErr = fmt.Errorf("ort worker process is still terminating after forced stop (%s); retry shortly", killTimeout)
		return c.closeErr
	}
	if graceful && !exited {
		timer := time.NewTimer(workerShutdownGrace)
		select {
		case <-c.waitDone:
			exited = true
		case <-timer.C:
		}
		timer.Stop()
	}
	if !exited {
		c.forceKillLocked()
		killTimer := time.NewTimer(killTimeout)
		select {
		case <-c.waitDone:
			exited = true
		case <-killTimer.C:
		}
		killTimer.Stop()
	}

	var treeErr error
	if !exited {
		c.retiring = true
		c.watchRetiringExitLocked()
		treeErr = fmt.Errorf("ort worker process is still terminating after forced stop (%s); retry shortly", killTimeout)
	} else {
		c.retiring = false
		if c.waitTree != nil {
			if c.closeErr != nil {
				c.forceKillLocked()
			}
			waitCtx, cancelWait := context.WithTimeout(context.Background(), killTimeout)
			treeErr = c.waitTree(waitCtx)
			cancelWait()
			if treeErr == nil {
				c.waitTree = nil
			}
		}
	}
	if c.stdout != nil {
		_ = c.stdout.Close()
		c.stdout = nil
	}
	if treeErr == nil {
		c.releaseGuardOnce()
	}
	c.closeErr = treeErr
	return treeErr
}

func (c *Client) forceKillLocked() {
	if c.terminate != nil {
		_ = c.terminate()
	}
	if c.cmd != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
	}
}

type boundedDiagBuffer struct {
	mu    sync.Mutex
	limit int
	buf   bytes.Buffer
}

func (b *boundedDiagBuffer) Write(p []byte) (int, error) {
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

func (b *boundedDiagBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}
