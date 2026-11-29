package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/sherpaworker"
)

// @nimi-authority: rule.nimi.runtime.local-compute.supervised-inference-engines
func runSherpaWorker(args []string) error {
	fs := flag.NewFlagSet("sherpa-worker", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	packageDir := fs.String("package-dir", "", "managed Sherpa-ONNX package directory")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		return fmt.Errorf("unexpected positional arguments: %v", fs.Args())
	}
	dir := strings.TrimSpace(*packageDir)
	if dir == "" {
		return fmt.Errorf("--package-dir is required")
	}

	protoOut, err := sherpaworker.IsolateProtocolStdout()
	if err != nil {
		return fmt.Errorf("isolate sherpa worker protocol stdout: %w", err)
	}
	defer func() { _ = protoOut.Close() }()

	return sherpaworker.RunServer(context.Background(), sherpaworker.ServerConfig{
		PackageDir: dir,
	}, os.Stdin, protoOut, os.Stderr)
}
