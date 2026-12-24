#!/usr/bin/env bash
# Nimi Runtime CLI Quick Start (macOS, Linux, and Windows)
#
# Prerequisites: installed `nimi` binary on PATH.
# Run: bash examples/runtime/cli-quickstart.sh
# Optional explicit non-production config validation:
#   NIMI_RUNTIME_CONFIG_PATH=/path/to/dev-config.json bash examples/runtime/cli-quickstart.sh

set -euo pipefail

if ! command -v nimi >/dev/null 2>&1; then
  echo "Error: 'nimi' CLI not found on PATH." >&2
  echo "Build the Runtime CLI with pnpm build:runtime at the repository root and add dist to PATH." >&2
  exit 1
fi

echo "=== 1. Version (cross-platform) ==="
nimi version

echo ""
echo "=== 2. Portable Config Check (explicit non-production path only) ==="
if [ -n "${NIMI_RUNTIME_CONFIG_PATH:-}" ]; then
  echo "Validating NIMI_RUNTIME_CONFIG_PATH=${NIMI_RUNTIME_CONFIG_PATH}"
  nimi config validate
  echo ""
  echo "=== 3. Effective Config JSON ==="
  nimi config get --json
else
  echo "Skipped: NIMI_RUNTIME_CONFIG_PATH is unset."
  echo "Portable Runtime config commands require an explicit non-production path, for example:"
  echo "  export NIMI_RUNTIME_CONFIG_PATH=\"\$HOME/.nimi-dev/runtime-config.json\""
  echo "  nimi config init && nimi config validate"
  echo "(Skipping config validation does not verify Runtime configuration or health.)"
fi

echo ""
echo "=== 4. Service Control Posture ==="
OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
case "$OS_NAME" in
  MINGW*|MSYS*|CYGWIN*|Windows_NT)
    echo "Detected Windows ($OS_NAME): checking installed Windows Runtime service."
    echo "--- nimi status ---"
    if ! nimi status; then
      echo "(Windows Runtime service is not running; start it with 'nimi start' or open Nimi Desktop.)" >&2
      exit 1
    fi
    echo "--- nimi health --json ---"
    nimi health --json
    echo "--- nimi doctor ---"
    nimi doctor
    ;;
  *)
    echo "Detected $OS_NAME: service control commands (nimi start|stop|status|health|doctor)"
    echo "apply only to the installed Windows Runtime service."
    echo "For macOS, use Nimi Home to manage the installed Runtime. Linux has no public Home installer."
    echo "Note: exiting 0 here confirms CLI version (and config validation if NIMI_RUNTIME_CONFIG_PATH was set), not live Runtime health."
    ;;
esac

echo ""
echo "Done. Connector credentials and model custody are managed through Nimi Desktop / Home."
