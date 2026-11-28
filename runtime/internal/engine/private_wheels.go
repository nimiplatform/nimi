package engine

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

//go:embed assets/private-wheel-material.py
var privateWheelMaterial string

// @nimi-authority: rule.nimi.runtime.local-compute.r069
// The pinned uv exports its frozen lock; local transport may change only for
// an exact wheel in that lock. Expanded shared uv caches are never imported.
func (m *Manager) privateWheelLock(ctx context.Context, run pythonDependencyProfileCommandRunner, uv, python, project, cache string, env map[string]string) (string, error) {
	if !m.fixedService {
		return "", nil
	}
	shared := filepath.Join(m.sharedDepsDir, "wheels")
	info, err := os.Lstat(shared)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return "", errors.New("invalid shared wheel directory")
	}
	lock := filepath.Join(project, "pylock.toml")
	if _, err = run(ctx, project, env, uv, "export", "--frozen", "--offline", "--no-dev", "--no-emit-project", "--no-python-downloads", "--format", "pylock.toml", "--python", python, "--output-file", lock); err != nil {
		return "", fmt.Errorf("export frozen wheel lock: %w", err)
	}
	raw, err := run(ctx, project, env, python, "-I", "-c", privateWheelMaterial, lock, shared, cache)
	if err != nil {
		return "", fmt.Errorf("verify shared Python wheels: %w", err)
	}
	n, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || n < 0 {
		return "", errors.New("invalid verified wheel result")
	}
	if n == 0 {
		return "", nil
	}
	return lock, nil
}
