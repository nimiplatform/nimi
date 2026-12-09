package ai

import (
	"fmt"
	"testing"
	"time"

	runtimev1 "github.com/nimiplatform/nimi/runtime/gen/runtime/v1"
)

// @nimi-authority: rule.nimi.runtime.service-operations.scenario-job-retention
func TestScenarioJobRetentionExactClassCrossings(t *testing.T) {
	for _, mode := range []runtimev1.ExecutionMode{runtimev1.ExecutionMode_EXECUTION_MODE_SYNC, runtimev1.ExecutionMode_EXECUTION_MODE_STREAM, runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB} {
		t.Run(mode.String(), func(t *testing.T) {
			store := newScenarioJobStore()
			now := time.Now().UTC()
			otherMode := runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB
			if mode == otherMode {
				otherMode = runtimev1.ExecutionMode_EXECUTION_MODE_SYNC
			}
			// Both complete delivery classes retain their own 1024 slots.
			for i := 0; i < maxRetainedTerminalScenarioJobs; i++ {
				id := fmt.Sprintf("other-%04d", i)
				store.jobs[id] = terminalScenarioJobForEvictionTest(id, "app.other", otherMode, now.Add(-20*time.Minute).Add(time.Duration(i)*time.Millisecond))
			}
			for i := 0; i < maxRetainedTerminalScenarioJobs-1; i++ {
				id := fmt.Sprintf("selected-%04d", i)
				selectedMode := mode
				if mode != runtimev1.ExecutionMode_EXECUTION_MODE_ASYNC_JOB && i%2 == 0 {
					selectedMode = runtimev1.ExecutionMode_EXECUTION_MODE_STREAM
				}
				store.jobs[id] = terminalScenarioJobForEvictionTest(id, "app.selected", selectedMode, now.Add(-10*time.Minute).Add(time.Duration(i)*time.Millisecond))
			}
			count := func(prefix string) int {
				result := 0
				for id := range store.jobs {
					if len(id) >= len(prefix) && id[:len(prefix)] == prefix {
						result++
					}
				}
				return result
			}
			if count("selected-") != 1023 {
				t.Fatal("fixture must start at exactly 1023")
			}
			for i := 1023; i < 1028; i++ {
				id := fmt.Sprintf("selected-%04d", i)
				store.jobs[id] = terminalScenarioJobForEvictionTest(id, "app.selected", mode, now.Add(-10*time.Minute).Add(time.Duration(i)*time.Millisecond))
				wantBefore := 1025
				if i == 1023 {
					wantBefore = 1024
				}
				if count("selected-") != wantBefore {
					t.Fatalf("pre-prune selected=%d want %d", count("selected-"), wantBefore)
				}
				store.pruneJobsLocked(now)
				if count("selected-") != 1024 || count("other-") != 1024 {
					t.Fatalf("after crossing: selected=%d other=%d", count("selected-"), count("other-"))
				}
				oldestRetained := i - 1023
				for n := 0; n <= oldestRetained; n++ {
					_, present := store.jobs[fmt.Sprintf("selected-%04d", n)]
					if present != (n == oldestRetained) {
						t.Fatalf("entry %d present=%v at crossing %d", n, present, i)
					}
				}
			}
		})
	}
}

// This is a real-file writer measurement, not a provider or App acceptance.
// It reports writer row encoding separately from successful content writes.
