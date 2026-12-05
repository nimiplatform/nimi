package localservice

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ProductControlDataRootBinding is the read-only startup view of the fixed
// Product Control record. ProgramData state may prove and consume this
// selection, but it cannot supply a different data root.
type ProductControlDataRootBinding struct {
	RecordExists bool
	DataRoot     string
	InstallID    string
}

// ProductControlDataRootSecurityBinding carries the already-verified
// principal identities needed for independent platform access validation. An
// empty binding is admitted only on non-protected/unit surfaces.
type ProductControlDataRootSecurityBinding struct {
	InteractiveUserSID   string
	RuntimeServiceSID    string
	ProductionServiceSID string
	InteractiveUserUID   uint32
	RuntimeServiceUID    uint32
	PerUserRuntime       bool
}

// PrepareEnvironmentStateDirectory creates a private leaf slot directory
// (<dataRoot>/core, <dataRoot>/dev/local, <dataRoot>/dev/official) for the
// verified Runtime identity while keeping intermediate parent containers
// (<dataRoot>/dev) traversable across principals so sibling slots can inspect
// slot existence without EACCES. It never grants access to an existing private
// leaf directory.
func PrepareEnvironmentStateDirectory(root, directory string, security ProductControlDataRootSecurityBinding) error {
	relative, err := filepath.Rel(root, directory)
	if err != nil || relative == "." || !filepath.IsLocal(relative) {
		return fmt.Errorf("private Runtime state must be beneath the selected data root")
	}
	parts := strings.Split(relative, string(filepath.Separator))
	path := root
	for i, part := range parts {
		path = filepath.Join(path, part)
		isLeaf := i == len(parts)-1
		if !isLeaf {
			if err := prepareTraversableEnvironmentContainer(path, security); err != nil {
				return fmt.Errorf("prepare Runtime state container %q: %w", path, err)
			}
			continue
		}
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			if err := createPrivateEnvironmentDirectory(path, security); err != nil {
				return fmt.Errorf("create private Runtime state %q: %w", path, err)
			}
			info, err = os.Lstat(path)
		}
		if err != nil {
			return fmt.Errorf("inspect Runtime state %q: %w", path, err)
		}
		if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			return fmt.Errorf("Runtime state %q must be a direct directory", path)
		}
		if err := validatePrivateEnvironmentDirectory(path, info, security); err != nil {
			return fmt.Errorf("validate private Runtime state %q: %w", path, err)
		}
	}
	return nil
}

// ProductControlDataRootRepairError reports a selected root which Product
// Control has classified as repair_required. It grants no binding to that root.
type ProductControlDataRootRepairError struct{ detail string }

func (e *ProductControlDataRootRepairError) Error() string { return e.detail }

type productControlUsability struct {
	Selected       bool
	RepairRequired bool
}

func evaluateProductControlUsability(record *productControlRecord) productControlUsability {
	if record == nil {
		return productControlUsability{}
	}
	dataRootPath := selectedProductDataRootPath(record)
	selected := dataRootPath != "" &&
		record.DataRoot != nil &&
		(record.DataRoot.Status == productDataRootStatusSelected ||
			record.DataRoot.Status == productDataRootStatusReady)
	repairRequired := record.Repair.Required ||
		record.State == productControlStateRepairRequired ||
		record.State == productControlStateBlocked ||
		(record.DataRoot != nil &&
			record.DataRoot.Status == productDataRootStatusRepairRequired)
	return productControlUsability{
		Selected:       selected,
		RepairRequired: repairRequired,
	}
}

// LoadProductControlDataRootBinding reads and independently verifies the
// fixed <interactive-profile>/.nimi/nimi.json authority without creating,
// repairing, or selecting a path.
func LoadProductControlDataRootBinding(productControlRoot string, security ProductControlDataRootSecurityBinding) (ProductControlDataRootBinding, error) {
	root := filepath.Clean(strings.TrimSpace(productControlRoot))
	validRoot := root != "." && filepath.IsAbs(root) &&
		root != filepath.VolumeName(root)+string(filepath.Separator)
	if security.PerUserRuntime {
		validRoot = validRoot && sourceProductControlRoot(root)
	} else {
		validRoot = validRoot && filepath.Base(root) == ".nimi"
	}
	if !validRoot {
		return ProductControlDataRootBinding{}, fmt.Errorf("Product Control root does not match the active Runtime custody profile")
	}
	if err := validateProductControlRootPlatform(root, security); err != nil {
		return ProductControlDataRootBinding{}, fmt.Errorf("fixed Product Control root security validation failed: %w", err)
	}
	record, err := readProductControlRecord(filepath.Join(root, "nimi.json"))
	if err != nil {
		return ProductControlDataRootBinding{}, err
	}
	if record == nil {
		return ProductControlDataRootBinding{}, nil
	}
	if err := validateProductControlDataRootBindingRecord(record); err != nil {
		return ProductControlDataRootBinding{}, err
	}
	selectedRoot := selectedProductDataRootPath(record)
	if selectedRoot != "" {
		if err := validateProductControlDataRootBoundary(selectedRoot, root); err != nil {
			return ProductControlDataRootBinding{}, err
		}
	}
	if state, failure := verifyProductControlSelectedDataRoot(record, security); failure != "" {
		if state == productControlStateRepairRequired {
			return ProductControlDataRootBinding{}, &ProductControlDataRootRepairError{
				detail: fmt.Sprintf("Product Control data-root verification failed (%s): %s", state, failure),
			}
		}
		return ProductControlDataRootBinding{}, fmt.Errorf("Product Control data-root verification failed (%s): %s", state, failure)
	}
	return ProductControlDataRootBinding{
		RecordExists: true,
		DataRoot:     selectedRoot,
		InstallID:    record.InstallID,
	}, nil
}

func validateProductControlDataRootBoundary(dataRoot string, productControlRoot string) error {
	selected := filepath.Clean(strings.TrimSpace(dataRoot))
	control := filepath.Clean(strings.TrimSpace(productControlRoot))
	home := filepath.Dir(control)
	if productControlPathIsWithin(home, selected) || productControlPathsEqual(selected, home) ||
		productControlPathsEqual(selected, control) ||
		productControlPathIsWithin(selected, control) {
		return fmt.Errorf("Product Control data root must not overlap the interactive-user home or fixed .nimi boundary")
	}
	return nil
}

func sourceProductControlRoot(root string) bool {
	name := filepath.Base(filepath.Dir(root))
	return filepath.Base(root) == ".nimi" && (name == "official" || name == "local") &&
		filepath.Base(filepath.Dir(filepath.Dir(root))) == "RuntimeLocalDevelopment"
}

func productControlPathsEqual(left string, right string) bool {
	if filepath.Separator == '\\' {
		return strings.EqualFold(left, right)
	}
	return left == right
}

func productControlPathIsWithin(candidate string, root string) bool {
	relative, err := filepath.Rel(root, candidate)
	if err != nil || filepath.IsAbs(relative) {
		return false
	}
	return relative != "." &&
		relative != ".." &&
		!strings.HasPrefix(relative, ".."+string(filepath.Separator))
}

func validateProductControlDataRootBindingRecord(record *productControlRecord) error {
	switch record.State {
	case productControlStateRepairRequired, productControlStateBlocked:
		return fmt.Errorf("Product Control state %q forbids data-root binding", record.State)
	case productControlStateConfigMissing, productControlStateDataRootMissing:
		if selectedProductDataRootPath(record) != "" {
			return fmt.Errorf("Product Control state %q cannot carry a usable dataRoot.path", record.State)
		}
	}
	if record.Repair.Required {
		return fmt.Errorf("Product Control requires repair; data-root binding is unavailable")
	}
	if record.DataRoot != nil && record.DataRoot.Status == productDataRootStatusRepairRequired {
		return fmt.Errorf("Product Control dataRoot.status %q forbids data-root binding", record.DataRoot.Status)
	}
	return nil
}
