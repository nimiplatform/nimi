package main

import (
	"fmt"
	"os"
)

func printUsage() {
	fmt.Fprintln(os.Stderr, `Nimi - AI Runtime

Usage: nimi <command> [options]

Quick Start:
  version     Show version info
  serve       Production daemon entry for the service launcher

Runtime Operations:
  start       Start the installed Windows Runtime service
  status      Show installed service status
  doctor      Check the installed service and environment
  stop        Stop the installed Windows Runtime service
  health      Show sanitized service-controller state

Service control and diagnostics require the installed Windows service.
The logs command cannot expose protected service logs on any platform.

Advanced/Admin:
  config      Manage explicit non-production portable configuration

Author tooling:
  pnpm dlx --package=@nimiplatform/app-tools@latest nimi-app --help`)
}

func printRuntimeConfigUsage() {
	fmt.Fprintln(os.Stderr, "Usage:\n  nimi config init [--force --json]\n  nimi config get [--json]\n  nimi config set [--stdin|--file PATH] [--set key=value ...] [--unset key ...] [--json]\n  nimi config validate [--json]")
}
