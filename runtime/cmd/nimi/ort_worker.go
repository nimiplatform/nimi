// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/nimiplatform/nimi/runtime/internal/ortworker"
)

func runORTWorker(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("ort-worker subcommand is required")
	}
	switch strings.ToLower(strings.TrimSpace(args[0])) {
	case "serve":
		return runORTWorkerServe(args[1:])
	default:
		return fmt.Errorf("unsupported ort-worker subcommand %q", args[0])
	}
}

func runORTWorkerServe(args []string) error {
	fs := flag.NewFlagSet("nimi ort-worker serve", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	library := fs.String("library", "", "verified managed ONNX Runtime library path")
	expectedLibSHA := fs.String("expected-library-sha256", "", "optional expected SHA-256 of the managed ORT library")
	expectedArchiveSHA := fs.String("expected-archive-sha256", "", "optional expected SHA-256 of the upstream ORT archive")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if strings.TrimSpace(*library) == "" {
		return fmt.Errorf("--library is required")
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected extra ort-worker args: %s", strings.Join(fs.Args(), " "))
	}

	// Isolate OS-level stdout (FD 1 / Windows STD_OUTPUT_HANDLE) and Go os.Stdout
	// onto stderr before loading any native ORT library so neither Go nor C/C++
	// writes can pollute the binary-framed protocol stream.
	protoStdout, err := isolateProtocolStdout()
	if err != nil {
		return fmt.Errorf("isolate ort-worker protocol stdout: %w", err)
	}
	defer func() { _ = protoStdout.Close() }()

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()

	err = ortworker.RunServer(ctx, ortworker.ServerConfig{
		LibraryPath:           strings.TrimSpace(*library),
		ExpectedLibrarySHA256: strings.TrimSpace(*expectedLibSHA),
		ExpectedArchiveSHA256: strings.TrimSpace(*expectedArchiveSHA),
	}, os.Stdin, protoStdout, os.Stderr)
	if err == nil || errors.Is(err, context.Canceled) {
		return nil
	}
	return err
}
