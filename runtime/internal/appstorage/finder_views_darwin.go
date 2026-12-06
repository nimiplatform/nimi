//go:build darwin && cgo

package appstorage

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"golang.org/x/sys/unix"
)

// The private journal is independent of the selected data volume. It is
// synced before granting access and recovered before accepting another
// protected session. No renderer-supplied path or uid reaches this owner.
type FinderViews struct {
	mu          sync.Mutex
	journal     *os.File
	deferredDir string
	sessions    map[string]*finderView
	views       map[*finderView]struct{}
	closed      bool
	recovered   bool
}
type finderViewKey struct {
	File finderIdentity
	UID  uint32
}
type finderRecord struct {
	Key       finderViewKey
	Base      finderIdentity
	Directory finderIdentity
	Path      string
	Source    string
	AddRead   bool
}
type finderView struct {
	record          finderRecord
	base, dir, file *os.File
	active          bool
}

func openFinderItem(path string, flags int) (*os.File, error) {
	fd, err := unix.Open(path, flags|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(fd), path), nil
}

// Recovered reports that launchd's journal activation was serviced. An
// already pending Desktop socket remains queued for the next activation.
func (v *FinderViews) Recovered() bool { return v.recovered }

func NewFinderViews(stateRoot string) (*FinderViews, error) {
	if !filepath.IsAbs(stateRoot) {
		return nil, ErrAssetUnavailable
	}
	path := filepath.Join(stateRoot, "finder-reveal-journal")
	if err := os.Mkdir(path, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, err
	}
	dir, err := openFinderItem(path, unix.O_RDONLY|unix.O_DIRECTORY)
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		if !ok {
			_ = dir.Close()
		}
	}()
	_, st, err := finderStat(dir)
	if err != nil || st.Uid != uint32(os.Geteuid()) || st.Mode&0o777 != 0o700 {
		return nil, ErrAssetUnavailable
	}
	if err := unix.Flock(int(dir.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return nil, fmt.Errorf("lock Finder recovery journal: %w", err)
	}
	v := &FinderViews{
		journal:     dir,
		deferredDir: filepath.Join(stateRoot, "finder-reveal-deferred"),
		sessions:    make(map[string]*finderView),
		views:       make(map[*finderView]struct{}),
	}
	if swept, sweepErr := v.sweepDeferred(nil, nil); sweepErr != nil {
		slog.Warn("Finder deferred recovery sweep reported warnings", "error", sweepErr)
	} else if swept {
		v.recovered = true
	}
	items, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	journalHadItems := len(items) != 0
	if journalHadItems {
		v.recovered = true
	}
	for _, item := range items {
		entryPath := filepath.Join(path, item.Name())
		if strings.HasPrefix(item.Name(), ".base-") && item.IsDir() {
			if err := unix.Unlinkat(int(dir.Fd()), item.Name(), unix.AT_REMOVEDIR); err != nil {
				if removeErr := os.RemoveAll(entryPath); removeErr != nil {
					slog.Warn("Finder preview journal staging directory cleanup failed", "entry", item.Name(), "error", removeErr)
				}
			}
			continue
		}
		if !item.Type().IsRegular() {
			slog.Warn("removing unexpected Finder preview journal entry", "entry", item.Name(), "mode", item.Type().String())
			if err := os.RemoveAll(entryPath); err != nil {
				slog.Warn("failed to remove unexpected Finder preview journal entry", "entry", item.Name(), "error", err)
			}
			continue
		}
		if strings.HasPrefix(item.Name(), ".prepare-") {
			if err := os.Remove(entryPath); err != nil && !errors.Is(err, os.ErrNotExist) {
				slog.Warn("failed to remove stale Finder preview prepare file", "entry", item.Name(), "error", err)
			}
			continue
		}
		var record finderRecord
		raw, err := os.ReadFile(entryPath)
		if err != nil {
			if !errors.Is(err, os.ErrNotExist) {
				slog.Warn("failed to read Finder preview journal record; retaining entry for retry", "entry", item.Name(), "error", err)
			}
			continue
		}
		if err = json.Unmarshal(raw, &record); err != nil {
			slog.Warn("corrupt Finder preview journal record; removing stale entry", "entry", item.Name(), "error", err)
			_ = os.Remove(entryPath)
			continue
		}
		if !isValidFinderRecord(item.Name(), record) {
			slog.Warn("malformed Finder preview journal record; removing stale entry", "entry", item.Name())
			_ = os.Remove(entryPath)
			continue
		}
		if _, err := v.recoverRecord(record, dir, false, nil); err != nil {
			slog.Warn("Finder preview recovery reported warnings", "entry", item.Name(), "path", record.Path, "error", err)
		}
	}
	if journalHadItems {
		_ = dir.Sync()
	}
	ok = true
	return v, nil
}

func isValidFinderRecord(entryName string, record finderRecord) bool {
	return record.Key.UID != 0 &&
		filepath.IsAbs(record.Source) &&
		filepath.IsAbs(record.Path) &&
		entryName == filepath.Base(record.Path)+".json" &&
		strings.HasPrefix(filepath.Base(record.Path), "Nimi Finder ")
}

func writeRecordToDir(dir *os.File, r finderRecord) error {
	raw, err := json.Marshal(r)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir.Name(), ".prepare-")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, err = tmp.Write(raw)
	if err == nil {
		err = tmp.Sync()
	}
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	if err = os.Rename(tmp.Name(), filepath.Join(dir.Name(), filepath.Base(r.Path)+".json")); err != nil {
		return err
	}
	return dir.Sync()
}

func forgetRecordInDir(dir *os.File, r finderRecord) error {
	if err := os.Remove(filepath.Join(dir.Name(), filepath.Base(r.Path)+".json")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return dir.Sync()
}

func (v *FinderViews) openDeferredDir(create bool) (*os.File, error) {
	if create {
		if err := os.Mkdir(v.deferredDir, 0o700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
	}
	dir, err := openFinderItem(v.deferredDir, unix.O_RDONLY|unix.O_DIRECTORY)
	if err != nil {
		return nil, err
	}
	_, st, statErr := finderStat(dir)
	if statErr != nil || st.Uid != uint32(os.Geteuid()) || st.Mode&0o777 != 0o700 {
		_ = dir.Close()
		return nil, ErrAssetUnavailable
	}
	return dir, nil
}

func (v *FinderViews) deferRecord(r finderRecord) error {
	dir, err := v.openDeferredDir(true)
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	if err := writeRecordToDir(dir, r); err != nil {
		return err
	}
	return v.forget(r)
}

func (v *FinderViews) writeRecord(r finderRecord) error {
	return writeRecordToDir(v.journal, r)
}
func (v *FinderViews) recordPath(r finderRecord) string {
	return filepath.Join(v.journal.Name(), filepath.Base(r.Path)+".json")
}
func (v *FinderViews) forget(r finderRecord) error {
	return forgetRecordInDir(v.journal, r)
}

// @nimi-authority: rule.nimi.platform.app-ecosystem.p-napp-027b
func (v *FinderViews) publish(session string, uid uint32, dataRoot string, source *os.File) (string, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed || uid == 0 || session == "" {
		return "", ErrAssetUnavailable
	}
	id, st, err := finderStat(source)
	if err != nil {
		return "", err
	}
	if st.Mode&unix.S_IFMT != unix.S_IFREG {
		return "", ErrAssetCorrupt
	}
	for pending := range v.views {
		if !pending.active {
			if err := v.discard(pending); err != nil {
				return "", err
			}
		}
	}
	key := finderViewKey{id, uid}
	if current := v.sessions[session]; current != nil && current.record.Key == key && current.record.Source == source.Name() {
		if err := current.verifyName(); err != nil {
			return "", errors.Join(err, v.discard(current))
		}
		return current.target(), nil
	}
	if err := v.release(session); err != nil {
		return "", err
	}
	if st.Uid != uint32(os.Geteuid()) || st.Mode&0o077 != 0 {
		return "", ErrAssetUnavailable
	}
	linkedViews := 0
	addRead := false
	for existing := range v.views {
		if existing.record.Key.File != id {
			continue
		}
		if existing.record.Key != key || existing.record.Source != source.Name() {
			return "", ErrAssetCorrupt
		}
		linkedViews++
		addRead = existing.record.AddRead
	}
	if swept, err := v.sweepDeferred(&id.Volume, source); err != nil {
		return "", err
	} else if swept {
		id, st, err = finderStat(source)
		if err != nil {
			return "", err
		}
		if st.Mode&unix.S_IFMT != unix.S_IFREG {
			return "", ErrAssetCorrupt
		}
		if st.Uid != uint32(os.Geteuid()) || st.Mode&0o077 != 0 {
			return "", ErrAssetUnavailable
		}
	}
	if int(st.Nlink) != linkedViews+1 {
		return "", ErrAssetCorrupt
	}
	if err := checkFinderMutationACL(source, uid); err != nil {
		return "", err
	}
	if linkedViews == 0 {
		hasRead, err := finderReadACE(source, uid, 0)
		if err != nil {
			return "", err
		}
		addRead = !hasRead
	}
	base, err := v.openBase(dataRoot, source, id)
	if err != nil {
		return "", err
	}
	keep := false
	defer func() {
		if !keep {
			_ = base.Close()
		}
	}()
	bid, _, err := finderStat(base)
	if err != nil {
		return "", err
	}
	nonce, err := finderNonce()
	if err != nil {
		return "", err
	}
	child := "Nimi Finder " + nonce
	if err = unix.Mkdirat(int(base.Fd()), child, 0o700); err != nil {
		return "", err
	}
	defer func() {
		if !keep {
			_ = unix.Unlinkat(int(base.Fd()), child, unix.AT_REMOVEDIR)
		}
	}()
	dir, err := openFinderDirectoryAt(base, child)
	if err != nil {
		return "", err
	}
	defer func() {
		if !keep {
			_ = dir.Close()
		}
	}()
	did, ds, err := finderStat(dir)
	if err != nil || ds.Uid != uint32(os.Geteuid()) || ds.Mode&0o777 != 0o700 {
		return "", ErrAssetUnavailable
	}
	r := finderRecord{Key: key, Base: bid, Directory: did, Path: dir.Name(), Source: source.Name(), AddRead: addRead}
	if err = base.Sync(); err != nil {
		return "", err
	}
	if err = v.writeRecord(r); err != nil {
		return "", err
	}
	// Duplicate the verified descriptor, not a second open of a pathname.
	fd, err := unix.FcntlInt(source.Fd(), unix.F_DUPFD_CLOEXEC, 0)
	if err != nil {
		return "", errors.Join(err, v.forget(r))
	}
	file := os.NewFile(uintptr(fd), source.Name())
	view := &finderView{record: r, base: base, dir: dir, file: file}
	keep = true
	v.views[view] = struct{}{}
	name := filepath.Base(r.Source)
	err = unix.Linkat(unix.AT_FDCWD, r.Source, int(dir.Fd()), name, 0)
	if err == nil {
		var link unix.Stat_t
		err = unix.Fstatat(int(dir.Fd()), name, &link, unix.AT_SYMLINK_NOFOLLOW)
		if err == nil && (link.Dev != st.Dev || link.Ino != st.Ino || link.Mode&unix.S_IFMT != unix.S_IFREG || int(link.Nlink) != linkedViews+2) {
			err = ErrAssetCorrupt
		}
	}
	if err == nil {
		err = dir.Sync()
	}
	if err == nil && r.AddRead && linkedViews == 0 {
		_, err = finderReadACE(file, uid, 1)
	}
	if err == nil {
		err = setFinderDirectory(dir, uid)
	}
	if err == nil {
		err = view.verifyName()
	}
	if err != nil {
		return "", errors.Join(err, v.discard(view))
	}
	view.active = true
	v.sessions[session] = view
	return view.target(), nil
}
func (v *finderView) target() string {
	return filepath.Join(v.record.Path, filepath.Base(v.record.Source))
}
func (v *finderView) verifyName() error {
	a, e := v.file.Stat()
	if e != nil {
		return e
	}
	b, e := os.Lstat(v.target())
	if e != nil {
		return e
	}
	if !os.SameFile(a, b) {
		return ErrAssetCorrupt
	}
	return nil
}
func (v *FinderViews) Release(session string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.release(session)
}
func (v *FinderViews) release(session string) error {
	x := v.sessions[session]
	if x == nil {
		return nil
	}
	delete(v.sessions, session)
	return v.discard(x)
}
func (v *FinderViews) invalidate(path string) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	var failure error
	for x := range v.views {
		if x.record.Source == path {
			failure = errors.Join(failure, v.discard(x))
		}
	}
	return failure
}
func (v *FinderViews) Close() error {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closed {
		return nil
	}
	v.closed = true
	var failure error
	for x := range v.views {
		failure = errors.Join(failure, v.discard(x))
	}
	return errors.Join(failure, v.journal.Close())
}
func (v *FinderViews) discard(x *finderView) error {
	for k, entry := range v.sessions {
		if entry == x {
			delete(v.sessions, k)
		}
	}
	x.active = false
	if err := v.revoke(x); err != nil {
		return err
	}
	delete(v.views, x)
	return errors.Join(x.dir.Close(), x.file.Close(), x.base.Close())
}
func (v *FinderViews) revoke(x *finderView) error {
	// Kill the visible pathname and the file permission independently. Keep
	// the private record and descriptor on any error, so cleanup can retry.
	dirErr := setFinderDirectory(x.dir, 0)
	var fileErr error
	last := true
	for other := range v.views {
		if other.active && other.record.Key == x.record.Key {
			last = false
			break
		}
	}
	if last && x.record.AddRead {
		_, fileErr = finderReadACE(x.file, x.record.Key.UID, -1)
	}
	unlinkErr := unix.Unlinkat(int(x.dir.Fd()), filepath.Base(x.record.Source), 0)
	if errors.Is(unlinkErr, unix.ENOENT) {
		unlinkErr = nil
	}
	if err := errors.Join(dirErr, fileErr, unlinkErr, x.file.Sync(), x.dir.Sync()); err != nil {
		return err
	}
	if err := unix.Unlinkat(int(x.base.Fd()), filepath.Base(x.record.Path), unix.AT_REMOVEDIR); err != nil && !errors.Is(err, unix.ENOENT) {
		return err
	}
	if err := x.base.Sync(); err != nil {
		return err
	}
	return v.forget(x.record)
}
func isPermanentFinderStaleness(err error) bool {
	return err == nil ||
		errors.Is(err, unix.ENOENT) ||
		errors.Is(err, os.ErrNotExist) ||
		errors.Is(err, unix.ESTALE) ||
		errors.Is(err, unix.ENOTDIR) ||
		errors.Is(err, unix.ELOOP) ||
		errors.Is(err, ErrAssetCorrupt)
}

func (v *FinderViews) hasActiveKey(key finderViewKey) bool {
	for other := range v.views {
		if other.active && other.record.Key == key {
			return true
		}
	}
	return false
}

func (v *FinderViews) sweepDeferred(filterVol *[16]byte, volumeHint *os.File) (bool, error) {
	dir, err := v.openDeferredDir(false)
	if err != nil {
		if errors.Is(err, unix.ENOENT) || errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, err
	}
	defer func() { _ = dir.Close() }()
	items, err := dir.ReadDir(-1)
	if err != nil {
		return false, err
	}
	swept := false
	for _, item := range items {
		entryPath := filepath.Join(v.deferredDir, item.Name())
		if !item.Type().IsRegular() {
			slog.Warn("removing unexpected Finder deferred recovery entry", "entry", item.Name(), "mode", item.Type().String())
			if rmErr := os.RemoveAll(entryPath); rmErr != nil {
				slog.Warn("failed to remove unexpected Finder deferred recovery entry", "entry", item.Name(), "error", rmErr)
			}
			continue
		}
		if strings.HasPrefix(item.Name(), ".prepare-") {
			if rmErr := os.Remove(entryPath); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
				slog.Warn("failed to remove stale Finder deferred prepare file", "entry", item.Name(), "error", rmErr)
			}
			continue
		}
		var record finderRecord
		raw, readErr := os.ReadFile(entryPath)
		if readErr != nil {
			if !errors.Is(readErr, os.ErrNotExist) {
				slog.Warn("failed to read Finder deferred recovery record; retaining entry for retry", "entry", item.Name(), "error", readErr)
			}
			continue
		}
		if unmarshalErr := json.Unmarshal(raw, &record); unmarshalErr != nil {
			slog.Warn("corrupt Finder deferred recovery record; removing stale entry", "entry", item.Name(), "error", unmarshalErr)
			_ = os.Remove(entryPath)
			continue
		}
		if !isValidFinderRecord(item.Name(), record) {
			slog.Warn("malformed Finder deferred recovery record; removing stale entry", "entry", item.Name())
			_ = os.Remove(entryPath)
			continue
		}
		if filterVol != nil && record.Base.Volume != *filterVol && record.Key.File.Volume != *filterVol {
			continue
		}
		recovered, recErr := v.recoverRecord(record, dir, true, volumeHint)
		if recErr != nil {
			slog.Warn("Finder deferred recovery reported warnings", "entry", item.Name(), "path", record.Path, "error", recErr)
		}
		if recovered {
			swept = true
		}
	}
	if swept {
		_ = dir.Sync()
	}
	return swept, nil
}

func (v *FinderViews) recoverRecord(r finderRecord, recordDir *os.File, deferred bool, volumeHint *os.File) (bool, error) {
	var warnings []error
	cleanupFailed := false
	baseNotExist := false
	sourceNotExist := false
	var base *os.File
	var dir *os.File
	var f *os.File
	if candidateBase, err := v.recordedBase(r, volumeHint); err == nil {
		if valErr := validateFinderBase(candidateBase, r.Key.File.Volume); valErr == nil {
			base = candidateBase
			defer func() { _ = base.Close() }()
		} else {
			_ = candidateBase.Close()
			cleanupFailed = true
			warnings = append(warnings, valErr)
		}
	} else {
		baseNotExist = errors.Is(err, unix.ENOENT) || errors.Is(err, os.ErrNotExist)
		if !isPermanentFinderStaleness(err) {
			cleanupFailed = true
		}
		warnings = append(warnings, err)
	}
	if base != nil {
		candidateDir, err := openFinderDirectoryAt(base, filepath.Base(r.Path))
		if err != nil {
			if !isPermanentFinderStaleness(err) {
				cleanupFailed = true
			}
			if !errors.Is(err, unix.ENOENT) {
				warnings = append(warnings, err)
			}
		} else if candidateDir != nil {
			id, _, statErr := finderStat(candidateDir)
			if statErr != nil {
				_ = candidateDir.Close()
				if !isPermanentFinderStaleness(statErr) {
					cleanupFailed = true
				}
				warnings = append(warnings, statErr)
			} else if id != r.Directory {
				_ = candidateDir.Close()
				warnings = append(warnings, ErrAssetCorrupt)
			} else {
				dir = candidateDir
				defer func() { _ = dir.Close() }()
				if err := setFinderDirectory(dir, 0); err != nil {
					cleanupFailed = true
					warnings = append(warnings, err)
				}
				fd, openErr := unix.Openat(int(dir.Fd()), filepath.Base(r.Source), unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
				if openErr != nil {
					if !isPermanentFinderStaleness(openErr) {
						cleanupFailed = true
					}
					if !errors.Is(openErr, unix.ENOENT) {
						warnings = append(warnings, openErr)
					}
				} else {
					f = os.NewFile(uintptr(fd), r.Source)
				}
			}
		}
	}
	if f == nil {
		sourceFile, openErr := openFinderItem(r.Source, unix.O_RDONLY)
		if openErr != nil {
			sourceNotExist = errors.Is(openErr, unix.ENOENT) || errors.Is(openErr, os.ErrNotExist)
			if !isPermanentFinderStaleness(openErr) {
				cleanupFailed = true
			}
			if !errors.Is(openErr, unix.ENOENT) {
				warnings = append(warnings, openErr)
			}
		} else {
			f = sourceFile
		}
	}
	if f != nil {
		defer func() { _ = f.Close() }()
		id, st, statErr := finderStat(f)
		if statErr != nil {
			if !isPermanentFinderStaleness(statErr) {
				cleanupFailed = true
			}
			warnings = append(warnings, statErr)
		} else if id == r.Key.File && st.Uid == uint32(os.Geteuid()) {
			if r.AddRead && !v.hasActiveKey(r.Key) {
				if _, aceErr := finderReadACE(f, r.Key.UID, -1); aceErr != nil {
					cleanupFailed = true
					warnings = append(warnings, aceErr)
				}
			}
			if syncErr := f.Sync(); syncErr != nil {
				cleanupFailed = true
				warnings = append(warnings, syncErr)
			}
		} else {
			warnings = append(warnings, ErrAssetCorrupt)
		}
	}
	if dir != nil {
		if err := unix.Unlinkat(int(dir.Fd()), filepath.Base(r.Source), 0); err != nil && !errors.Is(err, unix.ENOENT) {
			cleanupFailed = true
			warnings = append(warnings, err)
		}
		if err := dir.Sync(); err != nil {
			cleanupFailed = true
			warnings = append(warnings, err)
		}
		if err := unix.Unlinkat(int(base.Fd()), filepath.Base(r.Path), unix.AT_REMOVEDIR); err != nil && !errors.Is(err, unix.ENOENT) {
			cleanupFailed = true
			warnings = append(warnings, err)
		}
		if err := base.Sync(); err != nil {
			cleanupFailed = true
			warnings = append(warnings, err)
		}
	}
	if !cleanupFailed {
		if base == nil && f == nil && baseNotExist && sourceNotExist && !v.volumeOnline(r, volumeHint) {
			if deferred {
				return false, nil
			}
			if err := v.deferRecord(r); err != nil {
				warnings = append(warnings, err)
				return false, errors.Join(warnings...)
			}
			slog.Info("deferred Finder preview recovery for offline volume", "path", r.Path)
			return false, nil
		}
		if err := forgetRecordInDir(recordDir, r); err != nil {
			warnings = append(warnings, err)
			return false, errors.Join(warnings...)
		}
		return true, errors.Join(warnings...)
	}
	return false, errors.Join(warnings...)
}

func (v *FinderViews) findOnlineVolume(r finderRecord, volumeHint *os.File) (*os.File, bool) {
	if volumeHint != nil {
		if id, _, err := finderStat(volumeHint); err == nil && id.Volume == r.Base.Volume {
			return volumeHint, false
		}
	}
	if jid, _, err := finderStat(v.journal); err == nil && jid.Volume == r.Base.Volume {
		return v.journal, false
	}
	seen := make(map[string]struct{})
	for _, start := range []string{filepath.Dir(r.Path), filepath.Dir(r.Source)} {
		for dir := filepath.Clean(start); dir != "" && filepath.IsAbs(dir); {
			if _, ok := seen[dir]; ok {
				break
			}
			seen[dir] = struct{}{}
			f, err := openFinderItem(dir, unix.O_RDONLY|unix.O_DIRECTORY)
			if err == nil {
				id, _, statErr := finderStat(f)
				if statErr == nil && id.Volume == r.Base.Volume {
					return f, true
				}
				_ = f.Close()
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
	}
	return nil, false
}

func (v *FinderViews) volumeOnline(r finderRecord, volumeHint *os.File) bool {
	var zeroVol [16]byte
	if r.Base.Volume == zeroVol {
		return true
	}
	vol, shouldClose := v.findOnlineVolume(r, volumeHint)
	if vol == nil {
		return false
	}
	if shouldClose {
		_ = vol.Close()
	}
	return true
}

func (v *FinderViews) recordedBase(r finderRecord, volumeHint *os.File) (*os.File, error) {
	open := func(path string) (*os.File, error) {
		f, err := openFinderItem(path, unix.O_RDONLY|unix.O_DIRECTORY)
		if err != nil {
			return nil, err
		}
		id, _, err := finderStat(f)
		if err != nil {
			return nil, errors.Join(err, f.Close())
		}
		if id == r.Base {
			return f, nil
		}
		return nil, errors.Join(ErrAssetCorrupt, f.Close())
	}
	base, directErr := open(filepath.Dir(r.Path))
	if directErr == nil {
		return base, nil
	}
	var zeroVol [16]byte
	if r.Base.Volume != zeroVol {
		if volume, shouldClose := v.findOnlineVolume(r, volumeHint); volume != nil {
			path, pathErr := recordedFinderPath(volume, r.Base)
			if shouldClose {
				_ = volume.Close()
			}
			if pathErr == nil {
				return open(path)
			}
			return nil, pathErr
		}
	}
	return nil, directErr
}
