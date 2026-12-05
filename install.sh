#!/usr/bin/env bash
set -euo pipefail

REPO="liyaomeng202114981-ops/appgrid-uninstaller-plus"
UUID="appgrid-uninstaller-plus@lym.local"
ZIP_URL="https://github.com/${REPO}/releases/latest/download/uninstall-hub.zip"

if ! command -v gnome-extensions >/dev/null 2>&1; then
  echo "找不到 gnome-extensions。请确认这是 GNOME 桌面，并已安装 gnome-shell。" >&2
  exit 1
fi

tmpdir="$(mktemp -d)"
trap 'rm -rf "${tmpdir}"' EXIT

echo "正在下载 ${ZIP_URL}"
curl -fL --retry 2 -o "${tmpdir}/uninstall-hub.zip" "${ZIP_URL}"

echo "正在安装扩展"
gnome-extensions install --force "${tmpdir}/uninstall-hub.zip"

gnome-extensions enable "${UUID}" 2>/dev/null || true

cat <<EOF
已安装 Uninstall Hub。

如果右键菜单没有立即出现，请注销并重新登录 GNOME，
然后运行：
  gnome-extensions enable ${UUID}

卸载扩展：
  gnome-extensions uninstall ${UUID}
EOF
