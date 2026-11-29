// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package ortworker

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
)

// RunServer executes the bounded single-active-call stdio framed ONNX Runtime
// worker loop. All protocol frames use stdin/stdout exclusively; diagnostics
// are emitted only to stderr.
func RunServer(ctx context.Context, cfg ServerConfig, stdin io.Reader, stdout io.Writer, stderr io.Writer) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if stdin == nil || stdout == nil {
		return fmt.Errorf("ort worker stdio streams are required")
	}
	if stderr == nil {
		stderr = io.Discard
	}
	logger := slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelWarn}))

	eng, err := NewEngine(cfg)
	if err != nil {
		logger.Error("ort engine initialization failed", "error", err)
		return err
	}
	defer func() {
		if closeErr := eng.Close(); closeErr != nil {
			logger.Warn("ort engine close failed", "error", closeErr)
		}
	}()

	reader := bufio.NewReaderSize(stdin, 64<<10)
	writer := bufio.NewWriterSize(stdout, 64<<10)

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		var req wireRequest
		inputs, err := readFramedMessage(reader, &req, func() []wireTensorMeta { return req.Inputs })
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			// A framing error breaks stream synchronization; report and exit closed.
			_ = writeServerResponse(writer, wireResponse{
				OK:    false,
				Error: asWorkerError(ErrCodeInvalidRequest, err),
			}, nil)
			return fmt.Errorf("read ort worker request: %w", err)
		}

		resp, outputs, stop := handleRequest(eng, req, inputs)
		if writeErr := writeServerResponse(writer, resp, outputs); writeErr != nil {
			return fmt.Errorf("write ort worker response: %w", writeErr)
		}
		if stop {
			return nil
		}
	}
}

func handleRequest(eng *Engine, req wireRequest, inputs []TensorValue) (wireResponse, []TensorValue, bool) {
	switch req.Op {
	case opProbe:
		res, err := eng.Probe()
		if err != nil {
			return wireResponse{OK: false, Error: asWorkerError(ErrCodeLibraryLoad, err)}, nil, false
		}
		return wireResponse{OK: true, Probe: &res}, nil, false

	case opLoad:
		if req.Load == nil {
			return wireResponse{OK: false, Error: asWorkerError(ErrCodeInvalidRequest, fmt.Errorf("load request payload is missing"))}, nil, false
		}
		res, err := eng.Load(*req.Load)
		if err != nil {
			return wireResponse{OK: false, Error: asWorkerError(ErrCodeModelLoad, err)}, nil, false
		}
		return wireResponse{OK: true, Load: &res}, nil, false

	case opRun:
		res, err := eng.Run(RunRequest{Inputs: inputs, OutputNames: req.OutputNames})
		if err != nil {
			return wireResponse{OK: false, Error: asWorkerError(ErrCodeInference, err)}, nil, false
		}
		metas, err := tensorMetasFromValues(res.Outputs)
		if err != nil {
			return wireResponse{OK: false, Error: asWorkerError(ErrCodeInference, err)}, nil, false
		}
		return wireResponse{OK: true, Outputs: metas}, res.Outputs, false

	case opUnload:
		if err := eng.Unload(); err != nil {
			return wireResponse{OK: false, Error: asWorkerError(ErrCodeModelLoad, err)}, nil, false
		}
		return wireResponse{OK: true}, nil, false

	case opShutdown:
		_ = eng.Unload()
		return wireResponse{OK: true}, nil, true

	default:
		return wireResponse{
			OK:    false,
			Error: asWorkerError(ErrCodeInvalidRequest, fmt.Errorf("unsupported ort worker op %q", req.Op)),
		}, nil, false
	}
}

func writeServerResponse(w *bufio.Writer, resp wireResponse, outputs []TensorValue) error {
	if err := writeFramedMessage(w, resp, outputs); err != nil {
		return err
	}
	return w.Flush()
}

func asWorkerError(fallback ErrorCode, err error) *WorkerError {
	if err == nil {
		return nil
	}
	var we *WorkerError
	if errors.As(err, &we) && we != nil {
		return we
	}
	return &WorkerError{Code: fallback, Msg: err.Error()}
}
