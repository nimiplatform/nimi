//go:build windows

package runtimeartifact

import "github.com/nimiplatform/nimi/runtime/internal/fileio"

func replaceJobBodyRecord(source, target string) error { return fileio.Replace(source, target) }
