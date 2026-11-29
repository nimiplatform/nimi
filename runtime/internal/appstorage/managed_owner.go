package appstorage

import (
	"context"
	"encoding/base32"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// @nimi-authority: rule.nimi.runtime.app-surface.r051
func InspectManagedOwner(dataRootRef string, owner ManagedOwner) (bool, error) {
	root, err := managedOwnerPath(dataRootRef, owner)
	if err != nil {
		return false, err
	}
	info, err := os.Lstat(root)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return false, ErrManagedOwnerInvalid
	}
	return true, nil
}

// InspectManagedOwnerJSON performs the existing bounded owner-visible JSON
// validation without materializing a missing partition.
func InspectManagedOwnerJSON(dataRootRef string, owner ManagedOwner) error {
	root, err := managedOwnerPath(dataRootRef, owner)
	if err != nil {
		return err
	}
	objectsRoot := filepath.Join(root, "json", "objects")
	info, err := os.Lstat(objectsRoot)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ErrManagedOwnerInvalid
	}
	if _, err := localAppJSONPartitionUsage(objectsRoot); err != nil {
		return err
	}
	return nil
}

const managedStorageDirectory = "managed-app-storage"

var ErrManagedOwnerInvalid = errors.New("managed App storage owner is invalid")

// ManagedOwner names an account and an opaque subject. At the storage boundary
// the active registration resolves to its retained on-disk save subject.
// This value never authorizes a session or an operation.
type ManagedOwner struct {
	AccountID            string
	RegisteredAppSubject string
}

// HasCommittedSave inspects one previously registered partition for one account.
// Empty directories left by reads, staging files and metadata alone are not saves.
func HasCommittedSave(ctx context.Context, dataRoot string, owner ManagedOwner) (bool, error) {
	root, err := managedOwnerPath(dataRoot, owner)
	if err != nil {
		return false, err
	}
	for _, kind := range []string{"json", "assets"} {
		objects := filepath.Join(root, kind, "objects")
		exists, err := ensureManagedParent(dataRoot, filepath.Join(objects, "entry"), false)
		if err != nil {
			return false, err
		}
		if !exists {
			continue
		}
		found := false
		err = filepath.WalkDir(objects, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if err := ctx.Err(); err != nil {
				return err
			}
			if entry.IsDir() {
				return nil
			}
			if !entry.Type().IsRegular() {
				return ErrManagedOwnerInvalid
			}
			if kind == "json" {
				found = entry.Name() == "document.json"
			} else {
				segments := encodeManagedComponent(entry.Name())
				found = filepath.Base(filepath.Dir(path)) == segments[len(segments)-1]
			}
			if found {
				return filepath.SkipAll
			}
			return nil
		})
		if err != nil || found {
			return found, err
		}
	}
	return false, nil
}

func (owner ManagedOwner) normalized() (ManagedOwner, error) {
	owner.AccountID = strings.TrimSpace(owner.AccountID)
	owner.RegisteredAppSubject = strings.TrimSpace(owner.RegisteredAppSubject)
	if owner.AccountID == "" || owner.RegisteredAppSubject == "" ||
		len([]byte(owner.AccountID)) > 1024 || len([]byte(owner.RegisteredAppSubject)) > 1024 ||
		!utf8.ValidString(owner.AccountID) || !utf8.ValidString(owner.RegisteredAppSubject) ||
		!norm.NFC.IsNormalString(owner.AccountID) || !norm.NFC.IsNormalString(owner.RegisteredAppSubject) ||
		strings.ContainsRune(owner.AccountID, '\x00') || strings.ContainsRune(owner.RegisteredAppSubject, '\x00') {
		return ManagedOwner{}, ErrManagedOwnerInvalid
	}
	return owner, nil
}

func managedOwnerRoot(dataRootRef string, owner ManagedOwner) (string, ManagedOwner, error) {
	root, normalized, err := managedOwnerPathWithIdentity(dataRootRef, owner)
	if err != nil {
		return "", ManagedOwner{}, err
	}
	if err := materializeRoot(dataRootRef, root); err != nil {
		return "", ManagedOwner{}, ErrManagedOwnerInvalid
	}
	return root, normalized, nil
}

func managedOwnerPath(dataRootRef string, owner ManagedOwner) (string, error) {
	root, _, err := managedOwnerPathWithIdentity(dataRootRef, owner)
	return root, err
}

func managedOwnerPathWithIdentity(dataRootRef string, owner ManagedOwner) (string, ManagedOwner, error) {
	dataRootRef = filepath.Clean(strings.TrimSpace(dataRootRef))
	if dataRootRef == "." || dataRootRef == "" || !filepath.IsAbs(dataRootRef) {
		return "", ManagedOwner{}, ErrManagedOwnerInvalid
	}
	normalized, err := owner.normalized()
	if err != nil {
		return "", ManagedOwner{}, err
	}
	segments := []string{dataRootRef, managedStorageDirectory, "v1", "accounts"}
	segments = append(segments, encodeManagedComponent(normalized.AccountID)...)
	segments = append(segments, "subjects")
	segments = append(segments, encodeManagedComponent(normalized.RegisteredAppSubject)...)
	root := filepath.Join(segments...)
	if !within(dataRootRef, root) {
		return "", ManagedOwner{}, ErrManagedOwnerInvalid
	}
	return root, normalized, nil
}

var managedBase32 = base32.StdEncoding.WithPadding(base32.NoPadding)

// encodeManagedComponent is injective and host case/normalization independent.
// Chunking keeps every physical component below common 255-byte limits.
func encodeManagedComponent(value string) []string {
	raw := []byte(value)
	segments := make([]string, 0, (len(raw)+119)/120)
	for len(raw) > 120 {
		segments = append(segments, "c"+managedBase32.EncodeToString(raw[:120]))
		raw = raw[120:]
	}
	segments = append(segments, "f"+managedBase32.EncodeToString(raw))
	return segments
}
