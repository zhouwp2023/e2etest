#!/usr/bin/env bash
#
# Prepare Chromium's shared libraries WITHOUT root.
#
# Why this exists: the CI/local image ships Playwright's Chromium but is missing
# the desktop libraries it links against (ldd reports "not found"), `apt-get`
# cannot be used (empty package index, no sudo). This script fetches only the
# needed .deb files from the Debian mirror and extracts them into a private
# sysroot, then prints the LD_LIBRARY_PATH to export.
#
# Usage:
#   bash scripts/prepare-browser-deps.sh            # install into ./.browser-deps
#   bash scripts/prepare-browser-deps.sh --check    # report only, change nothing
#   eval "$(bash scripts/prepare-browser-deps.sh --export)"   # print export line only
#
# Idempotent: if ldd already resolves everything, it prints nothing to install
# and exits 0.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SYSROOT="${SYSROOT:-$ROOT/.browser-deps}"
DEBIAN_SUITE="${DEBIAN_SUITE:-bookworm}"
DEBIAN_MIRROR="${DEBIAN_MIRROR:-https://deb.debian.org/debian}"
PLAYWRIGHT_CACHE="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"

MODE="install"
case "${1:-}" in
  --check) MODE="check" ;;
  --export) MODE="export" ;;
  "") ;;
  *) echo "unknown option: $1" >&2; exit 2 ;;
esac

case "$(uname -m)" in
  aarch64 | arm64) DEB_ARCH="arm64"; MULTIARCH="aarch64-linux-gnu" ;;
  x86_64 | amd64) DEB_ARCH="amd64"; MULTIARCH="x86_64-linux-gnu" ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 2 ;;
esac

find_browser() {
  local candidate
  for candidate in \
    "$PLAYWRIGHT_CACHE"/chromium_headless_shell-*/chrome-headless-shell-linux-*/chrome-headless-shell \
    "$PLAYWRIGHT_CACHE"/chromium-*/chrome-linux*/chrome; do
    [ -x "$candidate" ] && { echo "$candidate"; return 0; }
  done
  return 1
}

BROWSER="$(find_browser || true)"
if [ -z "${BROWSER:-}" ]; then
  echo "no Playwright Chromium found under $PLAYWRIGHT_CACHE" >&2
  echo "run: npx playwright install chromium" >&2
  exit 1
fi

extra_paths() {
  find "$SYSROOT" -maxdepth 5 -type d \( -name 'aarch64-linux-gnu' -o -name 'x86_64-linux-gnu' \) 2>/dev/null | tr '\n' ':'
}

LDPATH="${SYSROOT}/usr/lib/${MULTIARCH}:${SYSROOT}/lib/${MULTIARCH}:$(extra_paths)"

missing_libs() {
  LD_LIBRARY_PATH="$LDPATH" ldd "$BROWSER" 2>/dev/null | awk '/not found/ {print $1}' | sort -u
}

if [ "$MODE" = "export" ]; then
  echo "export LD_LIBRARY_PATH=\"${LDPATH}\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}\""
  exit 0
fi

# soname -> Debian package. Extend if ldd reports something new.
# Sonames are matched case-insensitively (ldd reports libXcomposite.so.1 etc.).
package_for() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    libnspr4.so) echo libnspr4 ;;
    libnss3.so | libnssutil3.so | libsmime3.so | libssl3.so) echo libnss3 ;;
    libatk-1.0.so.0) echo libatk1.0-0 ;;
    libatk-bridge-2.0.so.0) echo libatk-bridge2.0-0 ;;
    libatspi.so.0) echo libatspi2.0-0 ;;
    libdbus-1.so.3) echo libdbus-1-3 ;;
    libxcomposite.so.1) echo libxcomposite1 ;;
    libxdamage.so.1) echo libxdamage1 ;;
    libxfixes.so.3) echo libxfixes3 ;;
    libxrandr.so.2) echo libxrandr2 ;;
    libxi.so.6) echo libxi6 ;;
    libxkbcommon.so.0) echo libxkbcommon0 ;;
    libgbm.so.1) echo libgbm1 ;;
    libdrm.so.2) echo libdrm2 ;;
    libwayland-server.so.0) echo libwayland-server0 ;;
    libasound.so.2) echo libasound2 ;;
    libpango-1.0.so.0) echo libpango-1.0-0 ;;
    libcairo.so.2) echo libcairo2 ;;
    libcups.so.2) echo libcups2 ;;
    libexpat.so.1) echo libexpat1 ;;
    libxcb.so.1) echo libxcb1 ;;
    libx11.so.6) echo libx11-6 ;;
    libxext.so.6) echo libxext6 ;;
    libxrender.so.1) echo libxrender1 ;;
    libuuid.so.1) echo libuuid1 ;;
    libbrotlidec.so.1) echo libbrotli1 ;;
    libglib-2.0.so.0) echo libglib2.0-0 ;;
    libfontconfig.so.1) echo libfontconfig1 ;;
    libfreetype.so.6) echo libfreetype6 ;;
    libpng16.so.16) echo libpng16-16 ;;
    libudev.so.1) echo libudev1 ;;
    *) return 1 ;;
  esac
}

MISSING="$(missing_libs)"
if [ -z "$MISSING" ]; then
  echo "all shared libraries already resolve for: $BROWSER"
  echo "export LD_LIBRARY_PATH=\"${LDPATH}\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}\""
  exit 0
fi

echo "browser: $BROWSER"
echo "missing libraries:"
echo "$MISSING" | sed 's/^/  - /'

PACKAGES=""
UNKNOWN=""
for soname in $MISSING; do
  if pkg="$(package_for "$soname")"; then
    case " $PACKAGES " in *" $pkg "*) ;; *) PACKAGES="$PACKAGES $pkg" ;; esac
  else
    UNKNOWN="$UNKNOWN $soname"
  fi
done

if [ -n "$UNKNOWN" ]; then
  echo "unmapped sonames (add them to package_for):$UNKNOWN" >&2
fi

if [ "$MODE" = "check" ]; then
  echo "would install:$PACKAGES"
  echo "export LD_LIBRARY_PATH=\"${LDPATH}\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}\""
  exit 0
fi

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

INDEX="$WORKDIR/Packages"
echo "fetching package index (${DEBIAN_SUITE}/${DEB_ARCH})..."
curl -fsSL "${DEBIAN_MIRROR}/dists/${DEBIAN_SUITE}/main/binary-${DEB_ARCH}/Packages.xz" -o "$WORKDIR/Packages.xz" || {
  echo "failed to download the package index" >&2
  exit 1
}
xz -dc "$WORKDIR/Packages.xz" > "$INDEX"

mkdir -p "$SYSROOT"

# Installing one library can reveal new transitive dependencies (e.g. libgbm
# pulls libdrm), so resolve to a fixed point instead of a single pass.
HANDLED=" "
ROUND=0
while :; do
  ROUND=$((ROUND + 1))
  MISSING="$(missing_libs)"
  if [ -z "$MISSING" ]; then
    break
  fi
  if [ "$ROUND" -gt 6 ]; then
    echo "gave up after $ROUND rounds; still missing:" >&2
    echo "$MISSING" | sed 's/^/  - /' >&2
    exit 1
  fi

  BATCH=""
  for soname in $MISSING; do
    if ! pkg="$(package_for "$soname")"; then
      echo "  ! unmapped soname: $soname (add it to package_for)" >&2
      continue
    fi
    case "$HANDLED" in *" $pkg "*) continue ;; esac
    case " $BATCH " in *" $pkg "*) ;; *) BATCH="$BATCH $pkg" ;; esac
  done

  if [ -z "${BATCH// /}" ]; then
    echo "no further packages to install; still missing:" >&2
    echo "$MISSING" | sed 's/^/  - /' >&2
    exit 1
  fi

  for pkg in $BATCH; do
    HANDLED="$HANDLED$pkg "
    filename="$(awk -v pkg="$pkg" '
      /^Package: / { current = $2 }
      current == pkg && /^Filename: / { print $2; exit }
    ' "$INDEX")"
    if [ -z "$filename" ]; then
      echo "  ! $pkg: not found in index" >&2
      continue
    fi
    deb="$WORKDIR/$(basename "$filename")"
    echo "  + $pkg"
    if ! curl -fsSL "${DEBIAN_MIRROR}/${filename}" -o "$deb"; then
      echo "  ! $pkg: download failed" >&2
      continue
    fi
    dpkg -x "$deb" "$SYSROOT" || echo "  ! $pkg: extract failed" >&2
  done
done

echo "browser dependencies ready (${SYSROOT})"
echo "export LD_LIBRARY_PATH=\"${LDPATH}\${LD_LIBRARY_PATH:+:\$LD_LIBRARY_PATH}\""
