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
echo "[mlx-build] verifying pure core unit tests..." >&2
(cd "${PACKAGE_DIR}" && swift test --force-resolved-versions --filter NimiMLXRunnerCoreTests)

echo "[mlx-build] building nimi-mlx-runner + Metal shaders via xcodebuild (Release, arm64)..." >&2
(
  cd "${PACKAGE_DIR}"
  xcodebuild build \
    -scheme nimi-mlx-runner \
    -destination "platform=macOS,arch=arm64" \
    -onlyUsePackageVersionsFromResolvedFile \
    -configuration Release \
    -derivedDataPath "${DERIVED_DATA}" \
    MACOSX_DEPLOYMENT_TARGET=26.0 \
    ENABLE_CODE_COVERAGE=NO \
    ONLY_ACTIVE_ARCH=YES \
    ARCHS=arm64 \
    CODE_SIGNING_ALLOWED=NO
)

for pin in \
  "mlx-audio-swift ff174ab2e961aa7516dedecf273be54c24b6426d" \
  "mlx-swift 7ede4fd6d05f63305c1c0ebf4f8c1909a637c574"; do
  read -r package revision <<<"${pin}"
  actual="$(git -C "${DERIVED_DATA}/SourcePackages/checkouts/${package}" rev-parse HEAD)"
  if [[ "${actual}" != "${revision}" ]]; then
    echo "error: ${package} revision mismatch: expected=${revision} actual=${actual}" >&2
    exit 1
  fi
done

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

required_swift_libraries="$(xcrun swift-stdlib-tool --print --platform macosx --scan-executable "${RUNNER_DST}")"
if [[ -n "${required_swift_libraries}" ]]; then
  echo "error: runner requires unbundled Swift libraries: ${required_swift_libraries}" >&2
  exit 1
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
