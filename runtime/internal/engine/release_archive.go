package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/filedownload"
)

type releaseArchiveDirectoryKey struct{}

func (m *Manager) archiveContext(ctx context.Context) context.Context {
	if ctx == nil {
		ctx = context.Background()
	}
	if m.sharedDepsDir == "" {
		return ctx
	}
	return context.WithValue(ctx, releaseArchiveDirectoryKey{}, filepath.Join(m.sharedDepsDir, "release-archives"))
}

// The extractor always consumes its own staged file. A shared archive is
// reusable only when the copied bytes match the publisher's pinned digest.
func acquireReleaseArchive(ctx context.Context, url, expected, dest string, progress filedownload.ProgressFunc) (string, error) {
	expected = strings.ToLower(strings.TrimSpace(expected))
	dir, _ := ctx.Value(releaseArchiveDirectoryKey{}).(string)
	if dir == "" {
		return downloadURLToFileWithProgress(ctx, url, dest, progress)
	}
	digest, err := hex.DecodeString(expected)
	if err != nil || len(digest) != sha256.Size {
		return "", ErrEngineBinaryHashMismatch
	}
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return "", err
	}
	defer func() { _ = root.Close() }()
	source, err := root.Open(expected)
	if err == nil {
		defer func() { _ = source.Close() }()
		output, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return "", err
		}
		err = copyReleaseArchive(ctx, source, output, expected)
		if err = errors.Join(err, output.Close()); err != nil {
			return "", errors.Join(err, os.Remove(dest))
		}
		return expected, nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return "", err
	}
	observed, err := downloadURLToFileWithProgress(ctx, url, dest, progress)
	if err != nil {
		return "", err
	}
	if observed != expected {
		return "", fmt.Errorf("%w: %s", ErrEngineBinaryHashMismatch, filepath.Base(dest))
	}
	source, err = os.Open(dest)
	if err != nil {
		return "", err
	}
	defer func() { _ = source.Close() }()
	tmp, err := os.CreateTemp(dir, ".archive-*")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	err = copyReleaseArchive(ctx, source, tmp, expected)
	if err == nil {
		err = tmp.Chmod(0644)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		return "", err
	}
	if err = root.Link(filepath.Base(tmp.Name()), expected); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	return observed, nil
}

func copyReleaseArchive(ctx context.Context, source io.Reader, dest io.Writer, expected string) error {
	digest := sha256.New()
	target := io.MultiWriter(dest, digest)
	buffer := make([]byte, 256*1024)
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		n, err := source.Read(buffer)
		if n > 0 {
			if _, writeErr := target.Write(buffer[:n]); writeErr != nil {
				return writeErr
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
	}
	if hex.EncodeToString(digest.Sum(nil)) != expected {
		return ErrEngineBinaryHashMismatch
	}
	return nil
}
