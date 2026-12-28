//go:build windows

package main

import (
	"errors"
	"fmt"
	"testing"

	"golang.org/x/sys/windows"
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
		{"active candidate repair", fmt.Errorf("UPDATE_ACTIVE_CANDIDATE_REPAIR_REQUIRED"), 43},
		{"generic fallback", errors.New("unexpected failure"), 5},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := updaterExitCode(tc.err, false); got != tc.want {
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
	if got := classifyPriorServiceError(compat); errors.Is(got, errPriorServiceUnadmitted) || updaterExitCode(got, true) != 42 {
		t.Fatalf("version conflict misclassified: err=%v code=%d", got, updaterExitCode(got, true))
	}
	legacyRoot := fmt.Errorf("unadmitted prior service root: product path outside fixed root")
	if got := classifyPriorServiceError(legacyRoot); !errors.Is(got, errPriorServiceUnadmitted) || updaterExitCode(got, true) != 38 {
		t.Fatalf("legacy prior service misclassified: err=%v code=%d", got, updaterExitCode(got, true))
	}
	legacySchema := fmt.Errorf("invalid product inventory")
	if got := classifyPriorServiceError(legacySchema); !errors.Is(got, errPriorServiceUnadmitted) || updaterExitCode(got, true) != 38 {
		t.Fatalf("legacy schema misclassified: err=%v code=%d", got, updaterExitCode(got, true))
	}
}

func TestInstallerResultSeparatesPreflightFromRepair(t *testing.T) {
	conflict := errors.New("UPDATE_COMPATIBILITY_INVALID")
	repair := fmt.Errorf("UPDATE_ACTIVE_CANDIDATE_REPAIR_REQUIRED: %w", errors.New("UPDATE_DESTINATION_IN_USE"))
	for _, tc := range []struct {
		code          uint32
		err           error
		phase, reason string
	}{
		{0, nil, "installer-exited", ""},
		{0, windows.ERROR_CANCELLED, "failed", "UPDATE_AUTHORIZATION_CANCELED"},
		{0, errElevatedResultUnknown, "recovery-required", "UPDATE_HANDOFF_FAILED"},
		{30, nil, "recovery-required", "UPDATE_SERVICE_STOP_FAILED"},
		{31, nil, "recovery-required", "UPDATE_SERVICE_START_FAILED"},
		{32, nil, "failed", "UPDATE_METADATA_EXPIRED"},
		{33, nil, "failed", "UPDATE_DISK_SPACE_INSUFFICIENT"},
		{34, nil, "failed", "UPDATE_DESTINATION_IN_USE"},
		{36, nil, "failed", "UPDATE_TARGET_UNSUPPORTED"},
		{37, nil, "failed", "UPDATE_HANDOFF_IN_PROGRESS"},
		{38, nil, "recovery-required", "UPDATE_PRIOR_SERVICE_UNADMITTED"},
		{39, nil, "recovery-required", "UPDATE_INSTALL_FAILED"},
		{uint32(updaterExitCode(conflict, true)), nil, "failed", "UPDATE_COMPATIBILITY_INVALID"},
		{uint32(updaterExitCode(conflict, false)), nil, "recovery-required", "UPDATE_INSTALL_FAILED"},
		{uint32(updaterExitCode(repair, true)), nil, "recovery-required", "UPDATE_ACTIVE_CANDIDATE_REPAIR_REQUIRED"},
		{5, nil, "recovery-required", "UPDATE_INSTALL_FAILED"},
	} {
		if phase, reason := installerResult(tc.code, tc.err); phase != tc.phase || reason != tc.reason {
			t.Errorf("installerResult(%d, %v) = %s %s, want %s %s", tc.code, tc.err, phase, reason, tc.phase, tc.reason)
		}
	}
}
