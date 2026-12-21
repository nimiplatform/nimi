//go:build windows

package main

import (
	"errors"
	"testing"
	"testing/synctest"
	"time"

	"golang.org/x/sys/windows"
)

func TestWaitForServiceRemoval(t *testing.T) {
	for _, test := range []struct {
		name    string
		probes  []error
		want    error
		elapsed time.Duration
	}{
		{"absent", []error{windows.ERROR_SERVICE_DOES_NOT_EXIST}, nil, 0},
		{"released", []error{nil, windows.ERROR_SERVICE_MARKED_FOR_DELETE, windows.ERROR_SERVICE_DOES_NOT_EXIST}, nil, 200 * time.Millisecond},
		{"still open", []error{nil}, errServiceRemovalPending, 5 * time.Second},
		{"still marked", []error{windows.ERROR_SERVICE_MARKED_FOR_DELETE}, errServiceRemovalPending, 5 * time.Second},
		{"cannot confirm", []error{nil, windows.ERROR_ACCESS_DENIED}, windows.ERROR_ACCESS_DENIED, 100 * time.Millisecond},
	} {
		t.Run(test.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				start := time.Now()
				calls := 0
				err := waitForServiceRemoval(func() error {
					if calls >= 51 {
						t.Fatal("service observation exceeded its deadline")
					}
					result := test.probes[min(calls, len(test.probes)-1)]
					calls++
					return result
				})
				if !errors.Is(err, test.want) || errors.Is(err, errUninstallBusy) {
					t.Fatalf("got %v, want %v", err, test.want)
				}
				if elapsed := time.Since(start); elapsed != test.elapsed {
					t.Fatalf("waited %v, want %v", elapsed, test.elapsed)
				}
			})
		})
	}
}
