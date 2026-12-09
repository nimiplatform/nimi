package main

import (
	"fmt"
	"os"
)

func printUsage() {
	fmt.Fprintln(os.Stderr, "Nimi - AI Runtime\n\nUsage: nimi <command> [options]\n\nQuick Start:\n  serve       Production daemon entry for the service launcher\n  start       Start the installed Windows Runtime service\n  doctor      Check environment health\n  version     Show version info\n\nRuntime Operations:\n  status      Show installed service status\n  stop        Stop the installed Windows Runtime service\n  logs        Unavailable: protected service logs are not exposed\n  health      Show sanitized service-controller state\n\nService control is unavailable on other OS builds.\n\nAdvanced/Admin:\n  config      Runtime configuration\n\nAuthor tooling:\n  pnpm dlx @nimiplatform/app-tools nimi-app  App author scaffolding\n\nRun 'nimi <command> --help' for details.")
}

func printRuntimeConfigUsage() {
	fmt.Fprintln(os.Stderr, "Usage:\n  nimi config init [--force --json]\n  nimi config get [--json]\n  nimi config set [--stdin|--file PATH] [--set key=value ...] [--unset key ...] [--json]\n  nimi config validate [--json]")
}
