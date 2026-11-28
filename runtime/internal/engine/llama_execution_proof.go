package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// @nimi-authority: rule.nimi.runtime.local-compute.r037
// The release pins cover the server and its loadable siblings from the already
// pinned upstream archive. Names are sorted by ReadDir; each record is
// name NUL ("f:" + lowercase SHA256, or "l:" + relative target) NUL.
const cuda12ExecutionSHA256 = "1abbffb97fb1fc11a173e0f800f8ff29fa8ed78c20392a7c16614de97362fb09" // pragma: allowlist secret -- public CUDA release checksum

type llamaExecutionProof struct {
	workRoot     string
	bundleSHA256 string
	cudaRoot     string
}

func llamaLaunchFile(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	return name == llamaBinaryName() || ext == ".dll" || ext == ".dylib" || ext == ".metal" || ext == ".metallib"
}

// A private launch directory keeps new entries out of the loader search path.
// APFS clones share blocks, and NTFS links share the original read-locked file.
func (proof *llamaExecutionProof) prepare(ctx context.Context, binary string) (string, func(), error) {
	if err := os.MkdirAll(proof.workRoot, 0700); err != nil {
		return "", nil, err
	}
	dir, err := os.MkdirTemp(proof.workRoot, "llama-run-")
	if err != nil {
		return "", nil, err
	}
	var held []*os.File
	cleanup := func() {
		for _, file := range held {
			_ = file.Close()
		}
		_ = os.RemoveAll(dir)
	}
	stage := func(root string, include func(string) bool, expected string) error {
		entries, err := os.ReadDir(root)
		if err != nil {
			return err
		}
		hash := sha256.New()
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return err
			}
			name := entry.Name()
			if !include(name) {
				continue
			}
			source, target := filepath.Join(root, name), filepath.Join(dir, name)
			var record string
			switch {
			case entry.Type().IsRegular():
				file, err := pinLlamaExecutionFile(source, target)
				if err != nil {
					return err
				}
				if file != nil {
					held = append(held, file)
				}
				sum, err := sha256File(target)
				if err != nil {
					return err
				}
				record = "f:" + sum
			case entry.Type()&os.ModeSymlink != 0:
				link, err := os.Readlink(source)
				if err != nil {
					return err
				}
				if filepath.Base(link) != link || !llamaLaunchFile(link) {
					return fmt.Errorf("invalid llama library link %q", name)
				}
				if err := os.Symlink(link, target); err != nil {
					return err
				}
				record = "l:" + link
			default:
				return fmt.Errorf("invalid llama release entry %q", name)
			}
			fmt.Fprintf(hash, "%s\x00%s\x00", name, record)
		}
		if hex.EncodeToString(hash.Sum(nil)) != expected {
			return fmt.Errorf("%w: executable or libraries differ from the pinned release", ErrEngineBinaryHashMismatch)
		}
		return nil
	}
	if err := stage(filepath.Dir(binary), llamaLaunchFile, proof.bundleSHA256); err != nil {
		cleanup()
		return "", nil, err
	}
	if proof.cudaRoot != "" {
		required := func(name string) bool {
			for _, dll := range nvidiaCUDAUserSpaceRuntimeRequiredArtifacts {
				if name == dll {
					return true
				}
			}
			return false
		}
		if err := stage(proof.cudaRoot, required, cuda12ExecutionSHA256); err != nil {
			cleanup()
			return "", nil, err
		}
	}
	return filepath.Join(dir, filepath.Base(binary)), cleanup, nil
}
