#!/usr/bin/env bash
# Build and stage the macOS arm64 MLX Swift runner + compiled mlx.metallib.
# Uses xcodebuild because SwiftPM CLI alone cannot compile MLX Metal shaders.
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "error: nimi-mlx-runner must be built natively on Apple Silicon macOS (darwin/arm64)" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PACKAGE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${PACKAGE_DIR}/../../.." && pwd)"

OUT_DIR_RAW="${1:-${REPO_ROOT}/.nimi/local/mlx-runner-arm64}"
mkdir -p "${OUT_DIR_RAW}"
OUT_DIR="$(cd "${OUT_DIR_RAW}" && pwd)"
DERIVED_DATA="${OUT_DIR}/.derived-data"
SIGN_IDENTITY="${NIMI_MACOS_APPLICATION_SIGNING_IDENTITY:-}"
TEAM_ID="${NIMI_MACOS_TEAM_ID:-}"
SIGNING_IDENTIFIER="ai.nimi.runtime.mlx-runner"
RUNTIME_ENTITLEMENTS="${REPO_ROOT}/apps/desktop/macos/entitlements/runtime.plist"

echo "[mlx-build] verifying pure core unit tests..." >&2
(cd "${PACKAGE_DIR}" && swift test --filter NimiMLXRunnerCoreTests)

echo "[mlx-build] building nimi-mlx-runner + Metal shaders via xcodebuild (Release, arm64)..." >&2
(
  cd "${PACKAGE_DIR}"
  xcodebuild build \
    -scheme nimi-mlx-runner \
    -destination "platform=macOS,arch=arm64" \
    -configuration Release \
    -derivedDataPath "${DERIVED_DATA}" \
    ONLY_ACTIVE_ARCH=YES \
    ARCHS=arm64 \
    CODE_SIGNING_ALLOWED=NO
)

BUILD_PRODUCTS="${DERIVED_DATA}/Build/Products/Release"
RUNNER_SRC="${BUILD_PRODUCTS}/nimi-mlx-runner"
if [[ ! -f "${RUNNER_SRC}" ]]; then
  echo "error: built binary missing at ${RUNNER_SRC}" >&2
  exit 1
fi

METALLIB_SRC=""
for candidate in \
  "${BUILD_PRODUCTS}/mlx-swift_Cmlx.bundle/Contents/Resources/default.metallib" \
  "${BUILD_PRODUCTS}/mlx-swift_Cmlx.bundle/Resources/default.metallib" \
  "${BUILD_PRODUCTS}/mlx.metallib" \
  "${BUILD_PRODUCTS}/default.metallib"; do
  if [[ -f "${candidate}" ]]; then
    METALLIB_SRC="${candidate}"
    break
  fi
done
if [[ -z "${METALLIB_SRC}" ]]; then
  METALLIB_SRC="$(find "${BUILD_PRODUCTS}" -maxdepth 5 -type f \( -name 'mlx.metallib' -o -name 'default.metallib' \) | head -n 1 || true)"
fi
if [[ -z "${METALLIB_SRC}" || ! -f "${METALLIB_SRC}" ]]; then
  echo "error: compiled MLX metallib not found under ${BUILD_PRODUCTS}" >&2
  exit 1
fi

RUNNER_DST="${OUT_DIR}/nimi-mlx-runner"
METALLIB_DST="${OUT_DIR}/mlx.metallib"
cp -f "${RUNNER_SRC}" "${RUNNER_DST}"
chmod 0755 "${RUNNER_DST}"
cp -f "${METALLIB_SRC}" "${METALLIB_DST}"
chmod 0644 "${METALLIB_DST}"

ARCHS="$(/usr/bin/lipo -archs "${RUNNER_DST}")"
if [[ "${ARCHS}" != "arm64" ]]; then
  echo "error: expected single-arch arm64 Mach-O, got: ${ARCHS}" >&2
  exit 1
fi

if [[ -n "${SIGN_IDENTITY}" ]]; then
  echo "[mlx-build] signing nimi-mlx-runner with Hardened Runtime + Library Validation..." >&2
  /usr/bin/codesign --force --sign "${SIGN_IDENTITY}" --timestamp \
    --options runtime \
    --identifier "${SIGNING_IDENTIFIER}" \
    --entitlements "${RUNTIME_ENTITLEMENTS}" \
    "${RUNNER_DST}"
  /usr/bin/codesign --verify --strict --verbose=4 "${RUNNER_DST}"
  if [[ -n "${TEAM_ID}" ]]; then
    DETAIL="$(/usr/bin/codesign --display --verbose=4 "${RUNNER_DST}" 2>&1)"
    echo "${DETAIL}" | grep -q "^Identifier=${SIGNING_IDENTIFIER}$"
    echo "${DETAIL}" | grep -q "^TeamIdentifier=${TEAM_ID}$"
  fi
  ENTITLEMENTS_OUT="$(/usr/bin/codesign --display --entitlements :- "${RUNNER_DST}" 2>&1)"
  if echo "${ENTITLEMENTS_OUT}" | grep -q "disable-library-validation"; then
    echo "error: forbidden disable-library-validation entitlement detected" >&2
    exit 1
  fi
fi

RUNNER_SHA="$(/usr/bin/shasum -a 256 "${RUNNER_DST}" | awk '{print $1}')"
METALLIB_SHA="$(/usr/bin/shasum -a 256 "${METALLIB_DST}" | awk '{print $1}')"

echo "[mlx-build] verified Package.resolved pins:" >&2
if [[ -f "${PACKAGE_DIR}/Package.resolved" ]]; then
  grep -E '"identity"|"revision"|"version"' "${PACKAGE_DIR}/Package.resolved" >&2 || true
fi

cat <<EOF
runner_path=${RUNNER_DST}
runner_sha256=${RUNNER_SHA}
metallib_path=${METALLIB_DST}
metallib_sha256=${METALLIB_SHA}
archs=${ARCHS}
EOF
