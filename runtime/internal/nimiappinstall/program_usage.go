package nimiappinstall

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/nimiplatform/nimi/runtime/internal/nimiapppackage"
)

const cleanupPending = "program-cleanup-pending"
const programRetained = "program-retained"

// @nimi-authority: rule.nimi.runtime.app-surface.r045
// The existing package commit lock serializes reservations, registration commits,
// snapshot publication and deletion. Only the currently bound slot writes.
func (c *Coordinator) publishUsage(ctx context.Context, reserve string) (map[string]bool, error) {
	used, err := c.lifecycle.InstalledProgramDigests(ctx)
	if err != nil {
		return nil, err
	}
	for _, digest := range c.reservedPrograms {
		used[digest] = true
	}
	if reserve != "" {
		used[reserve] = true
	}
	names := slices.AppendSeq(make([]string, 0, len(used)), maps.Keys(used))
	slices.Sort(names)
	payload, err := json.Marshal(names)
	if err != nil {
		return nil, err
	}
	path := filepath.Join("leases", c.usageSlot+".json")
	previous, err := c.packagesRoot.ReadFile(path)
	if err == nil && bytes.Equal(payload, previous) {
		return used, nil
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	tmp := filepath.Join("leases", "."+c.usageSlot+"-"+rand.Text())
	f, err := c.packagesRoot.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return nil, err
	}
	defer func() { _ = c.packagesRoot.Remove(tmp) }()
	if _, err = f.Write(payload); err == nil {
		err = f.Chmod(0644)
	}
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return nil, err
	}
	if err = replaceUsageFile(c.packagesRoot, tmp, path); err != nil {
		return nil, err
	}
	return used, nil
}

func (c *Coordinator) lockSharedPackages() (func(), error) {
	c.sharedPackagesMu.Lock()
	unlockFile, err := acquireSharedPackagesFileLock(c.packagesPath)
	if err != nil {
		c.sharedPackagesMu.Unlock()
		return nil, err
	}
	return func() {
		unlockFile()
		c.sharedPackagesMu.Unlock()
	}, nil
}

func (c *Coordinator) reserveSharedProgram(ctx context.Context, jobID, digest, directory string) (bool, error) {
	unlock, err := c.lockSharedPackages()
	if err != nil {
		return false, err
	}
	defer unlock()
	if _, err := os.Lstat(directory); errors.Is(err, fs.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	c.reservedPrograms[jobID] = digest
	if _, err := c.publishUsage(ctx, ""); err != nil {
		delete(c.reservedPrograms, jobID)
		return false, err
	}
	return true, nil
}

func (c *Coordinator) releaseReservation(jobID string) {
	unlock, err := c.lockSharedPackages()
	if err != nil {
		c.sharedPackagesMu.Lock()
		delete(c.reservedPrograms, jobID)
		c.sharedPackagesMu.Unlock()
		if c.logger != nil {
			c.logger.Warn("pending App program usage recovery", "error", err)
		}
		return
	}
	defer unlock()
	delete(c.reservedPrograms, jobID)
	ctx, cancel := context.WithTimeout(context.Background(), installCommitTimeout)
	defer cancel()
	if _, err := c.publishUsage(ctx, ""); err != nil && c.logger != nil {
		c.logger.Warn("pending App program usage recovery", "error", err)
	}
}

func (c *Coordinator) readUsage(slot string) ([]string, error) {
	data, err := c.packagesRoot.ReadFile(filepath.Join("leases", slot+".json"))
	if err != nil {
		return nil, err
	}
	var values []string
	if err := json.Unmarshal(data, &values); err != nil || values == nil {
		return nil, fmt.Errorf("invalid App program use in %s", slot)
	}
	for _, digest := range values {
		if _, err := sharedProgramName(digest); err != nil {
			return nil, err
		}
	}
	return values, nil
}

type programRecovery struct {
	candidates       map[string]bool
	absentSlotLeases map[string]string // private slot directory to observed lease file
}

func (c *Coordinator) usedProgramDigests(ctx context.Context, recovery *programRecovery) (map[string]bool, error) {
	// Capture an interrupted reservation before replacing our slot's projection.
	if recovery != nil {
		before, err := c.readUsage(c.usageSlot)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		for _, digest := range before {
			recovery.candidates[digest] = true
		}
	}
	used, err := c.publishUsage(ctx, "")
	if err != nil {
		return nil, err
	}
	for _, slot := range []string{"core", "dev-local", "dev-official"} {
		if slot == c.usageSlot {
			continue
		}
		state := filepath.Join(c.kernel.DataRoot(), strings.Replace(slot, "-", string(filepath.Separator), 1))
		info, statErr := os.Lstat(state)
		absent := errors.Is(statErr, fs.ErrNotExist)
		if statErr != nil && !absent {
			return nil, fmt.Errorf("inspect App environment %s: %w", slot, statErr)
		}
		if absent && recovery == nil {
			continue
		}
		if statErr == nil && (!info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0) {
			return nil, fmt.Errorf("invalid App environment %s", slot)
		}
		values, err := c.readUsage(slot)
		if absent && errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("App program use in %s is unknown: %w", slot, err)
		}
		dest := used
		if absent {
			dest = recovery.candidates
			recovery.absentSlotLeases[state] = filepath.Join("leases", slot+".json")
		}
		for _, digest := range values {
			dest[digest] = true
		}
	}
	return used, nil
}

// A single rename withdraws the release. A busy file or interrupted removal
// leaves either the original publication or the existing recoverable trash.
func (c *Coordinator) removeUnusedProgram(digest string) error {
	name, err := sharedProgramName(digest)
	if err != nil {
		return err
	}
	trash := removedSharedProgramPrefix + name
	if err = c.programsRoot.RemoveAll(trash); err != nil {
		return err
	}
	if err = c.programsRoot.Rename(name, trash); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return c.programsRoot.RemoveAll(trash)
}

func (c *Coordinator) finishUsage(ctx context.Context, digest string) (string, error) {
	used, err := c.usedProgramDigests(ctx, nil)
	if err != nil {
		return cleanupPending, err
	}
	if used[digest] {
		return programRetained, nil
	}
	if err = c.removeUnusedProgram(digest); err != nil {
		return cleanupPending, err
	}
	return "", nil
}

// @nimi-authority: rule.nimi.platform.product-lifecycle.p-mig-006b
func (c *Coordinator) CheckSharedPrograms(ctx context.Context) error {
	c.operations.RLock()
	defer c.operations.RUnlock()
	if c.isClosing() {
		return ErrInstallQuiescing
	}
	unlock, err := c.lockSharedPackages()
	if err != nil {
		return err
	}
	defer unlock()
	if c.isClosing() {
		return ErrInstallQuiescing
	}
	return c.reconcileUnusedPrograms(ctx)
}

func (c *Coordinator) reconcileUnusedPrograms(ctx context.Context) error {
	recovery := programRecovery{candidates: make(map[string]bool), absentSlotLeases: make(map[string]string)}
	used, err := c.usedProgramDigests(ctx, &recovery)
	if err != nil {
		return err
	}
	jobs, err := c.lifecycle.ListJobs(ctx)
	if err != nil {
		return err
	}
	hasActiveJob := false
	for _, job := range jobs {
		if !terminalPackagePhase(job.Phase) {
			hasActiveJob = true
			if job.PreviousRelease != nil {
				used[job.PreviousRelease.PayloadRootDigest] = true
			}
			continue
		}
		if job.PreviousRelease != nil {
			recovery.candidates[job.PreviousRelease.PayloadRootDigest] = true
		}
	}
	var pending error
	if err := c.recoverRemovedSharedPrograms(ctx); err != nil {
		pending = err
	}
	for digest := range recovery.candidates {
		if used[digest] {
			continue
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		name, err := sharedProgramName(digest)
		if err != nil {
			return err
		}
		dir := filepath.Join(c.programsRoot.Name(), name)
		info, err := c.programsRoot.Lstat(name)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err == nil && (!info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0) {
			err = ErrReleasePublication
		}
		// Require both owner evidence and matching bytes before orphan recovery.
		if err == nil {
			err = nimiapppackage.VerifyUnclaimedProgram(ctx, dir, digest)
		}
		if err == nil {
			err = c.removeUnusedProgram(digest)
		}
		if err != nil {
			pending = errors.Join(pending, fmt.Errorf("clean shared App %s: %w", digest, err))
		}
	}
	// When every existing slot has a known readable lease (zero unknown slots)
	// and no active/pending package job is in flight, also sweep unreferenced
	// verified release directories under apps/packages/releases/sha256-*.
	if !hasActiveJob {
		if entries, readErr := fs.ReadDir(c.programsRoot.FS(), "."); readErr != nil {
			pending = errors.Join(pending, fmt.Errorf("enumerate shared App releases: %w", readErr))
		} else {
			for _, entry := range entries {
				if err = ctx.Err(); err != nil {
					return err
				}
				suffix, ok := strings.CutPrefix(entry.Name(), "sha256-")
				if !ok {
					continue
				}
				digest := "sha256:" + suffix
				name, nameErr := sharedProgramName(digest)
				if nameErr != nil || used[digest] || recovery.candidates[digest] {
					continue
				}
				info, statErr := c.programsRoot.Lstat(name)
				if statErr != nil || !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
					continue
				}
				dir := filepath.Join(c.programsRoot.Name(), name)
				if verifyErr := nimiapppackage.VerifyUnclaimedProgram(ctx, dir, digest); verifyErr != nil {
					continue
				}
				if removeErr := c.removeUnusedProgram(digest); removeErr != nil {
					pending = errors.Join(pending, fmt.Errorf("clean orphaned shared App %s: %w", digest, removeErr))
				}
			}
		}
	}
	if pending != nil {
		return pending
	}
	for state, lease := range recovery.absentSlotLeases {
		if _, err := os.Lstat(state); errors.Is(err, fs.ErrNotExist) {
			if err := c.packagesRoot.Remove(lease); err != nil && !errors.Is(err, fs.ErrNotExist) {
				return fmt.Errorf("remove stale App use %s: %w", lease, err)
			}
		}
	}
	for _, job := range jobs {
		if job.ReasonCode == cleanupPending && job.PreviousRelease != nil {
			reason := ""
			if used[job.PreviousRelease.PayloadRootDigest] {
				reason = programRetained
			}
			if _, err = c.lifecycle.SetUninstallCleanup(ctx, job.JobID, reason); err != nil {
				return err
			}
		}
	}
	return nil
}
