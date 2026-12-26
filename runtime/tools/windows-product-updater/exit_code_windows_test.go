//go:build windows

package main

import (
	"errors"
	"fmt"
	"testing"
)

func TestUpdaterExitCodeMapsActionableFailures(t *testing.T) {
	cases := []struct {
		name string
		err  error
		want int
	}{
		{"current owner", errCompleteCurrentOwner, 10},
		{"service stop", fmt.Errorf("UPDATE_SERVICE_STOP_FAILED: timeout"), 30},
		{"service start", fmt.Errorf("UPDATE_SERVICE_START_FAILED"), 31},
		{"expired metadata", fmt.Errorf("UPDATE_METADATA_EXPIRED"), 32},
		{"disk space", fmt.Errorf("UPDATE_DISK_SPACE_INSUFFICIENT: required=10 available=5"), 33},
		{"uninstall busy", errUninstallBusy, 34},
		{"destination in use", fmt.Errorf("UPDATE_DESTINATION_IN_USE"), 34},
		{"service removal pending", errServiceRemovalPending, 35},
		{"unadmitted prior service", fmt.Errorf("%w: unadmitted prior service root", errPriorServiceUnadmitted), 38},
		{"compatibility invalid", fmt.Errorf("UPDATE_COMPATIBILITY_INVALID"), 39},
		{"destination untrusted", fmt.Errorf("UPDATE_DESTINATION_UNTRUSTED"), 39},
		{"active candidate repair", fmt.Errorf("UPDATE_ACTIVE_CANDIDATE_REPAIR_REQUIRED"), 39},
		{"generic fallback", errors.New("unexpected failure"), 5},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := updaterExitCode(tc.err); got != tc.want {
				t.Fatalf("updaterExitCode(%v) = %d, want %d", tc.err, got, tc.want)
			}
		})
	}
}

func TestClassifyPriorServiceErrorSeparatesUnadmittedServiceFromVersionConflict(t *testing.T) {
	if err := classifyPriorServiceError(nil); err != nil {
		t.Fatalf("nil error became %v", err)
	}
	compat := fmt.Errorf("UPDATE_COMPATIBILITY_INVALID")
	if got := classifyPriorServiceError(compat); errors.Is(got, errPriorServiceUnadmitted) || updaterExitCode(got) != 39 {
		t.Fatalf("version conflict misclassified: err=%v code=%d", got, updaterExitCode(got))
	}
	legacyRoot := fmt.Errorf("unadmitted prior service root: product path outside fixed root")
	if got := classifyPriorServiceError(legacyRoot); !errors.Is(got, errPriorServiceUnadmitted) || updaterExitCode(got) != 38 {
		t.Fatalf("legacy prior service misclassified: err=%v code=%d", got, updaterExitCode(got))
	}
	legacySchema := fmt.Errorf("invalid product inventory")
	if got := classifyPriorServiceError(legacySchema); !errors.Is(got, errPriorServiceUnadmitted) || updaterExitCode(got) != 38 {
		t.Fatalf("legacy schema misclassified: err=%v code=%d", got, updaterExitCode(got))
	}
}
