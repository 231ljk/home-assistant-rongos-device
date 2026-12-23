#!/bin/bash
# Home Assistant 桌面客户端（Linux）打包脚本
# 设计原则：不污染系统。整棵运行时只落在「一个独立目录」里，
#  系统侧仅新增 1 个软链 + 1 个菜单项 + 图标，卸载即全清；不覆盖任何系统文件、不装依赖、不改系统库。
# 产物：
#   home-assistant-client_<ver>_amd64.deb / _arm64.deb   （/opt/home-assistant）
#   HomeAssistant-<ver>-<arch>.run                       通用安装器，支持 --system / --user / --uninstall
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_SRC="$ROOT/app"
OUT="${OUT_DIR:-$ROOT/dist}"
WORK="${WORK_DIR:-/tmp/rongos-build}"
VER="2026.1.5"
REL="1"
ARCH_LIST="${1:-all}"
ELEC_VER="39.8.10"
MIRROR="https://registry.npmmirror.com/-/binary/electron/$ELEC_VER"
PKG="home-assistant-client"
DIRNAME="home-assistant"

mkdir -p "$OUT" "$WORK"

declare -A DEB_ARCH=( [x64]=amd64 [arm64]=arm64 )
declare -A EL_ARCH=( [x64]=x64 [arm64]=arm64 )

fetch_runtime() {
  local a="$1"
  if [ ! -f "$WORK/el-$a.zip" ]; then
    echo ">> 下载 Electron 运行时 ($a)…"
    curl -sL -A "Mozilla/5.0" -o "$WORK/el-$a.zip" "$MIRROR/electron-v$ELEC_VER-linux-${EL_ARCH[$a]}.zip"
  fi
  rm -rf "$WORK/rt-$a" && mkdir -p "$WORK/rt-$a"
  unzip -q "$WORK/el-$a.zip" -d "$WORK/rt-$a"
}

make_icons() {
  local dst="$1"
  mkdir -p "$dst"
  python3 - "$APP_SRC/src/icon.png" "$dst" <<'PY'
import sys
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGBA')
for size in (48, 64, 128, 256, 512):
    im.resize((size, size), Image.LANCZOS).save(f"{dst}/{size}.png")
PY
}

stage_tree() {
  local a="$1"
  local stage="$WORK/stage-$a"
  rm -rf "$stage"
  mkdir -p "$stage/opt/$DIRNAME" "$stage/usr/bin" "$stage/usr/share/applications"

  cp -a "$WORK/rt-$a/." "$stage/opt/$DIRNAME/"
  rm -f "$stage/opt/$DIRNAME/resources/default_app.asar"
  mkdir -p "$stage/opt/$DIRNAME/resources/app"
  cp -a "$APP_SRC/src" "$stage/opt/$DIRNAME/resources/app/"
  cp "$APP_SRC/package.json" "$stage/opt/$DIRNAME/resources/app/"
  mv "$stage/opt/$DIRNAME/electron" "$stage/opt/$DIRNAME/$DIRNAME" 2>/dev/null || true
  chmod 755 "$stage/opt/$DIRNAME/$DIRNAME"

  cat > "$stage/opt/$DIRNAME/uninstall.sh" <<'UNINST'
#!/bin/sh
# 一键卸载：只删除本应用自己的目录与软链，绝不触碰系统其它文件
set -e
echo "正在卸载 Home Assistant 桌面客户端…"
if [ "$(id -u)" -ne 0 ]; then SUDO="sudo"; else SUDO=""; fi
$SUDO rm -f /usr/bin/home-assistant
$SUDO rm -f /usr/share/applications/home-assistant.desktop
for s in 48 64 128 256 512; do $SUDO rm -f /usr/share/icons/hicolor/${s}x${s}/apps/home-assistant.png; done
$SUDO rm -rf /opt/home-assistant
echo "已卸载。用户数据仍保留在 ~/.config/home-assistant-pc（如需彻底清理可自行删除）。"
UNINST
  chmod 755 "$stage/opt/$DIRNAME/uninstall.sh"

  make_icons "$stage/icons"
}

build_deb() {
  local a="$1" stage="$WORK/stage-$a"
  local pkgroot="$WORK/deb-$a"
  rm -rf "$pkgroot" && mkdir -p "$pkgroot/DEBIAN"
  cp -a "$stage/opt" "$pkgroot/"
  mkdir -p "$pkgroot/usr/bin" "$pkgroot/usr/share/applications"

  ln -s "/opt/$DIRNAME/$DIRNAME" "$pkgroot/usr/bin/home-assistant"

  local s
  for s in 48 64 128 256 512; do
    mkdir -p "$pkgroot/usr/share/icons/hicolor/${s}x${s}/apps"
    cp "$stage/icons/${s}.png" "$pkgroot/usr/share/icons/hicolor/${s}x${s}/apps/home-assistant.png"
  done

  cat > "$pkgroot/usr/share/applications/home-assistant.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Home Assistant
GenericName=Smart Home Dashboard
Comment=Full-screen Home Assistant desktop client
Comment[zh_CN]=Home Assistant 全屏桌面客户端
Exec=/opt/$DIRNAME/$DIRNAME %U
Icon=home-assistant
Terminal=false
Categories=Utility;Network;
StartupWMClass=Home Assistant
StartupNotify=true
DESKTOP

  local size
  size=$(du -sk "$pkgroot" | cut -f1)

  cat > "$pkgroot/DEBIAN/control" <<CONTROL
Package: ${PKG}
Version: ${VER}-${REL}
Section: utils
Priority: optional
Architecture: ${DEB_ARCH[$a]}
Installed-Size: ${size}
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3
Recommends: libnotify4, xdg-utils
Maintainer: RongOS Build <build@rongos.local>
Description: Home Assistant desktop client
 Self-contained Home Assistant desktop client with full-screen kiosk,
 voice assistant hotkey and autostart. Everything installs under
 /opt/home-assistant and removes cleanly without touching system files.
CONTROL

  cat > "$pkgroot/DEBIAN/postinst" <<'POST'
#!/bin/sh
set -e
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache   >/dev/null 2>&1 && gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
exit 0
POST

  cat > "$pkgroot/DEBIAN/prerm" <<'PRERM'
#!/bin/sh
set -e
rm -f /usr/bin/home-assistant || true
rm -f /usr/share/applications/home-assistant.desktop || true
exit 0
PRERM

  cat > "$pkgroot/DEBIAN/postrm" <<'POSTRM'
#!/bin/sh
set -e
# 仅在本包自己的目录确实残留时才清理，确保不误删系统目录
if [ -d /opt/home-assistant ]; then rm -rf /opt/home-assistant; fi
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache   >/dev/null 2>&1 && gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true
exit 0
POSTRM

  chmod 755 "$pkgroot/DEBIAN/postinst" "$pkgroot/DEBIAN/prerm" "$pkgroot/DEBIAN/postrm"
  dpkg-deb --root-owner-group -Zxz --build "$pkgroot" "$OUT/${PKG}_${VER}-${REL}_${DEB_ARCH[$a]}.deb" >/dev/null 2>&1
  echo ">> deb 完成: ${PKG}_${VER}-${REL}_${DEB_ARCH[$a]}.deb"
}

# 便携版：解压即用，数据跟着文件夹走（不写 ~/.config），适合放 U 盘 / 随身携带
build_portable() {
  local a="$1" stage="$WORK/stage-$a"
  local pdir="$WORK/portable-$a"
  rm -rf "$pdir" && mkdir -p "$pdir/HomeAssistant"
  cp -a "$stage/opt/$DIRNAME/." "$pdir/HomeAssistant/"
  # portable 标记：主进程看到它就把配置写到 data/ 里，而不是 ~/.config
  printf 'portable\n' > "$pdir/HomeAssistant/portable.txt"
  mkdir -p "$pdir/HomeAssistant/data"

  cat > "$pdir/HomeAssistant/HomeAssistant.sh" <<'LAUNCH'
#!/bin/sh
# 便携版启动脚本：配置保存在同目录 data/，删掉文件夹即可完全清理
HERE=$(cd "$(dirname "$0")" && pwd)
exec "$HERE/home-assistant" --no-sandbox "$@"
LAUNCH
  chmod 755 "$pdir/HomeAssistant/HomeAssistant.sh" "$pdir/HomeAssistant/home-assistant"

  cat > "$pdir/HomeAssistant/使用说明.txt" <<'README'
Home Assistant 便携版
=====================
1. 双击 HomeAssistant.sh（或在终端里 ./HomeAssistant.sh）即可启动。
2. 所有配置和登录信息都存在本文件夹的 data/ 里，不写系统目录。
3. 换电脑只要把整个 HomeAssistant 文件夹拷走，登录状态一起带走。
4. 不想要了：直接删掉整个文件夹，系统里不留任何东西。
README

  mkdir -p "$OUT"
  tar -C "$pdir" -czf "$OUT/HomeAssistant-${VER}-${a}-portable.tar.gz" HomeAssistant
  echo ">> 便携版完成: HomeAssistant-${VER}-${a}-portable.tar.gz"
}

build_run() {
  local a="$1" stage="$WORK/stage-$a"
  local tarball="$WORK/payload-$a.tar.gz"
  rm -rf "$WORK/runpack-$a" && mkdir -p "$WORK/runpack-$a"
  cp -a "$stage/opt/$DIRNAME" "$WORK/runpack-$a/"
  cp -a "$stage/icons" "$WORK/runpack-$a/icons"
  tar -C "$WORK/runpack-$a" -czf "$tarball" .

  local out="$OUT/HomeAssistant-${VER}-${a}.run"
  cat > "$out" <<'HEAD'
#!/bin/sh
# Home Assistant 桌面客户端 · 通用安装器
#  --system      安装到 /opt/home-assistant（默认，需 sudo）
#  --user        安装到 ~/.local/opt/home-assistant（不需要 root，绝不碰系统目录）
#  --uninstall   卸载
set -e

MODE="system"
case "${1:-}" in
  --user) MODE="user" ;;
  --system) MODE="system" ;;
  --uninstall) MODE="uninstall" ;;
  "") ;;
  *) echo "未知参数：$1（可用 --system / --user / --uninstall）"; exit 1 ;;
esac

SELF="$0"
PAYLOAD_LINE=$(awk '/^__PAYLOAD_BELOW__$/{print NR + 1; exit 0;}' "$SELF")

if [ "$MODE" = "uninstall" ]; then
  if [ -d /opt/home-assistant/uninstall.sh ]; then
    if [ "$(id -u)" -ne 0 ]; then sudo sh /opt/home-assistant/uninstall.sh; else sh /opt/home-assistant/uninstall.sh; fi
  fi
  rm -rf "$HOME/.local/opt/home-assistant" "$HOME/.local/bin/home-assistant" "$HOME/.local/share/applications/home-assistant.desktop" 2>/dev/null || true
  echo "已卸载。"
  exit 0
fi

TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
tail -n +"$PAYLOAD_LINE" "$SELF" | tar -xz -C "$TMP"

if [ "$MODE" = "user" ]; then
  DEST="$HOME/.local/opt/home-assistant"
  rm -rf "$DEST"; mkdir -p "$DEST"
  cp -a "$TMP/home-assistant/." "$DEST/"
  mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications"
  printf '#!/bin/sh\nexec "%s/home-assistant" "$@"\n' "$DEST" > "$HOME/.local/bin/home-assistant"
  chmod 755 "$HOME/.local/bin/home-assistant"
  cat > "$HOME/.local/share/applications/home-assistant.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Home Assistant
GenericName=Smart Home Dashboard
Comment=Full-screen Home Assistant desktop client
Exec=$DEST/home-assistant
Icon=$DEST/resources/app/src/icon.png
Terminal=false
Categories=Utility;Network;
StartupWMClass=Home Assistant
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$HOME/.local/share/applications" || true
  echo "安装完成（用户级，未改动任何系统目录）。"
  echo "  启动：~/.local/bin/home-assistant，或在应用菜单搜索 Home Assistant"
  echo "  卸载：$SELF --uninstall"
  exit 0
fi

SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
DEST=/opt/home-assistant
echo "正在安装到 $DEST …"
$SUDO rm -rf "$DEST"
$SUDO cp -a "$TMP/home-assistant" /opt/
$SUDO chmod 755 "$DEST/home-assistant"
$SUDO mkdir -p /usr/bin /usr/share/applications
$SUDO ln -sf "$DEST/home-assistant" /usr/bin/home-assistant
for s in 48 64 128 256 512; do
  [ -f "$TMP/icons/$s.png" ] || continue
  $SUDO mkdir -p /usr/share/icons/hicolor/${s}x${s}/apps
  $SUDO cp "$TMP/icons/$s.png" /usr/share/icons/hicolor/${s}x${s}/apps/home-assistant.png
done
$SUDO tee /usr/share/applications/home-assistant.desktop >/dev/null <<EOF
[Desktop Entry]
Type=Application
Name=Home Assistant
GenericName=Smart Home Dashboard
Comment=Full-screen Home Assistant desktop client
Exec=$DEST/home-assistant %U
Icon=home-assistant
Terminal=false
Categories=Utility;Network;
StartupWMClass=Home Assistant
EOF
command -v update-desktop-database >/dev/null 2>&1 && $SUDO update-desktop-database -q /usr/share/applications || true
command -v gtk-update-icon-cache   >/dev/null 2>&1 && $SUDO gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true

echo "安装完成。"
echo "  启动：应用菜单搜索 Home Assistant，或命令行 home-assistant"
echo "  卸载：sudo $DEST/uninstall.sh"
echo "  说明：所有文件只落在 $DEST，外加 1 个软链 / 1 个菜单项 / 图标，未覆盖任何系统文件。"
exit 0
__PAYLOAD_BELOW__
HEAD
  cat "$tarball" >> "$out"
  chmod 755 "$out"
  echo ">> run 安装器完成: $(basename "$out")"
}

for a in $( [ "$ARCH_LIST" = "all" ] && echo "x64 arm64" || echo "$ARCH_LIST" ); do
  echo "==== 构建 $a ===="
  fetch_runtime "$a"
  stage_tree "$a"
  build_deb "$a"
  build_portable "$a"
  build_run "$a"
done
echo "全部产物：$OUT"
