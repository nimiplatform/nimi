package ai

import (
	"io"
	"log/slog"
	"testing"

	runtimecfg "github.com/nimiplatform/nimi/runtime/internal/config"
)

func TestServicePublicSettersAndAccessors(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc := newTestService(logger)
	if svc.CloudProvider() == nil {
		t.Fatalf("cloud provider accessor should return non-nil")
	}
	if svc.SpeechCatalogResolver() == nil {
		t.Fatalf("speech catalog resolver should return non-nil")
	}
}

func TestNewInitializesBuiltinCatalogWithoutOverlayDir(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	svc, err := New(logger, nil, nil, runtimecfg.Config{})
	if err != nil {
		t.Fatalf("New with default config failed: %v", err)
	}
	if svc.SpeechCatalogResolver() == nil {
		t.Fatal("expected built-in catalog resolver to be initialized")
	}
}
