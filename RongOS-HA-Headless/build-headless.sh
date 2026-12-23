#!/bin/bash
# Home Assistant 无桌面主机（headless）客户端打包脚本
# 原则：不污染系统。整棵运行时落在一个独立目录；系统侧仅软链 + systemd 单元；
# 不写 /etc 配置（系统模式 XDG 指向 /etc/rongos-ha-headless，卸载可保留）、不装系统库。
# 产物：deb（amd64/arm64）、.run 通用安装器、portable.tar.gz，x64/arm64。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_SRC="$ROOT/app"
OUT="${OUT_DIR:-$ROOT/dist}"
WORK="${WORK_DIR:-/tmp/headless-build}"
VER="2026.1.5"
NODE_VER="v22.24.0"
NODE_MIRROR="https://registry.npmmirror.com/-/binary/node/${NODE_VER}"
PKG="home-assistant-headless"
DIRNAME="rongos-ha-headless"

mkdir -p "$OUT" "$WORK"

declare -A DEB_ARCH=( [x64]=amd64 [arm64]=arm64 )
declare -A NODE_ARCH=( [x64]=x64 [arm64]=arm64 )

fetch_node() {
  local a="$1"
  local tar="$WORK/node-$a.tar.xz"
  if [ ! -f "$tar" ]; then
    echo ">> 下载 Node 运行时 ($a)…"
    curl -sL -A "Mozilla/5.0" -o "$tar" "$NODE_MIRROR/node-${NODE_VER}-linux-${NODE_ARCH[$a]}.tar.xz"
  fi
  rm -rf "$WORK/node-$a" && mkdir -p "$WORK/node-$a"
  tar -xJf "$tar" -C "$WORK/node-$a" --strip-components=1
}

stage_tree() {
  local a="$1"
  local stage="$WORK/stage-$a"
  rm -rf "$stage"
  mkdir -p "$stage/runtime/bin" "$stage/app/src" "$stage/bin"

  cp "$WORK/node-$a/bin/node" "$stage/runtime/bin/node"
  chmod 755 "$stage/runtime/bin/node"
  cp -a "$ROOT/src/." "$stage/app/src/"
  cp "$ROOT/package.json" "$stage/app/"

  cat > "$stage/bin/hactl" <<'WRAP'
#!/bin/sh
HERE=$(cd "$(dirname "$0")" && pwd)
exec "$HERE/../runtime/bin/node" "$HERE/../app/src/cli.js" "$@"
WRAP
  chmod 755 "$stage/bin/hactl"

  cp "$ROOT/systemd/rongos-ha-headless.service" "$stage/systemd-rongos-ha-headless.service"
}

# 生成 systemd 单元：system / user 两种模式
render_service() {
  local install_dir="$1" xdg="$2" wanted="$3" out="$4"
  sed -e "s|@@INSTALL_DIR@@|$install_dir|g" \
      -e "s|@@XDG_CONFIG@@|$xdg|g" \
      "$ROOT/systemd/rongos-ha-headless.service" > "$out"
  # user 单元不走 multi-user.target
  if [ "$wanted" = "user" ]; then
    sed -i 's|WantedBy=multi-user.target|WantedBy=default.target|' "$out"
  fi
}

build_deb() {
  local a="$1" stage="$WORK/stage-$a"
  local pkgroot="$WORK/deb-$a"
  rm -rf "$pkgroot" && mkdir -p "$pkgroot/DEBIAN" "$pkgroot/opt/$DIRNAME" "$pkgroot/usr/bin" "$pkgroot/lib/systemd/system"

  cp -a "$stage/." "$pkgroot/opt/$DIRNAME/"
  ln -s "/opt/$DIRNAME/bin/hactl" "$pkgroot/usr/bin/hactl"
  render_service "/opt/$DIRNAME" "/etc/$DIRNAME" "system" "$pkgroot/lib/systemd/system/$DIRNAME.service"

  local size
  size=$(du -sk "$pkgroot" | cut -f1)

  cat > "$pkgroot/DEBIAN/control" <<CONTROL
Package: ${PKG}
Version: ${VER}-1
Section: utils
Priority: optional
Architecture: ${DEB_ARCH[$a]}
Installed-Size: ${size}
Depends: libc6, libstdc++6
Maintainer: RongOS Build <build@rongos.local>
Description: Home Assistant headless agent (server / NAS / gateway)
 Self-contained no-desktop HA agent: reports local metrics over webhook,
 subscribes rongos_command events with a safe-action whitelist.
 Everything installs under /opt/${DIRNAME}; removable cleanly.
CONTROL

  cat > "$pkgroot/DEBIAN/postinst" <<POST
#!/bin/sh
set -e
systemctl daemon-reload 2>/dev/null || true
exit 0
POST

  cat > "$pkgroot/DEBIAN/prerm" <<PRERM
#!/bin/sh
set -e
systemctl stop $DIRNAME.service 2>/dev/null || true
systemctl disable $DIRNAME.service 2>/dev/null || true
exit 0
PRERM

  cat > "$pkgroot/DEBIAN/postrm" <<POSTRM
#!/bin/sh
set -e
systemctl daemon-reload 2>/dev/null || true
if [ -d /opt/$DIRNAME ]; then rm -rf /opt/$DIRNAME; fi
exit 0
POSTRM

  chmod 755 "$pkgroot/DEBIAN/postinst" "$pkgroot/DEBIAN/prerm" "$pkgroot/DEBIAN/postrm"
  dpkg-deb --root-owner-group -Zxz --build "$pkgroot" "$OUT/${PKG}_${VER}-1_${DEB_ARCH[$a]}.deb" >/dev/null 2>&1
  echo ">> deb 完成: ${PKG}_${VER}-1_${DEB_ARCH[$a]}.deb"
}

build_portable() {
  local a="$1" stage="$WORK/stage-$a"
  local pdir="$WORK/portable-$a/HomeAssistant-Headless"
  rm -rf "$WORK/portable-$a" && mkdir -p "$pdir"
  cp -a "$stage/." "$pdir/"
  printf 'portable\n' > "$pdir/portable.txt"
  mkdir -p "$pdir/data"

  cat > "$pdir/使用说明.txt" <<README
Home Assistant 无桌面主机便携版 ${VER}
=====================================
1. 登录：./bin/hactl login http://<HA地址>:8123 <用户名> <密码> [webhookId]
2. 前台运行：./runtime/bin/node ./app/src/daemon.js
3. 状态：./bin/hactl status；上报一次：./bin/hactl report；退出登录：./bin/hactl logout
4. 配置和令牌存在本文件夹 data/ 目录，不写系统目录；删掉文件夹即完全清理。
README

  tar -C "$WORK/portable-$a" -czf "$OUT/HomeAssistant-Headless-${VER}-${a}-portable.tar.gz" HomeAssistant-Headless
  echo ">> 便携版完成: HomeAssistant-Headless-${VER}-${a}-portable.tar.gz"
}

build_run() {
  local a="$1" stage="$WORK/stage-$a"
  local tarball="$WORK/headless-payload-$a.tar.gz"
  tar -C "$stage" -czf "$tarball" .

  local out="$OUT/HomeAssistant-Headless-${VER}-${a}.run"
  cat > "$out" <<HEAD
#!/bin/sh
# Home Assistant 无桌面主机客户端 · 通用安装器
#  --system      安装到 /opt/${DIRNAME}（需 root，注册系统服务）
#  --user        安装到 ~/.local/opt/${DIRNAME}（免 root，注册用户服务）
#  --uninstall   卸载
set -e

MODE="user"
case "\${1:-}" in
  --system) MODE="system" ;;
  --user) MODE="user" ;;
  --uninstall) MODE="uninstall" ;;
  "") ;;
  *) echo "未知参数：\$1（可用 --system / --user / --uninstall）"; exit 1 ;;
esac

SELF="\$0"
PAYLOAD_LINE=\$(awk '/^__PAYLOAD_BELOW__\$/{print NR + 1; exit 0;}' "\$SELF")

if [ "\$MODE" = "uninstall" ]; then
  if [ "\$(id -u)" -eq 0 ]; then
    systemctl stop ${DIRNAME}.service 2>/dev/null || true
    systemctl disable ${DIRNAME}.service 2>/dev/null || true
    rm -rf /opt/${DIRNAME} /usr/bin/hactl /lib/systemd/system/${DIRNAME}.service
  fi
  rm -rf "\$HOME/.local/opt/${DIRNAME}" "\$HOME/.local/bin/hactl" "\$HOME/.config/systemd/user/${DIRNAME}.service"
  echo "已卸载。用户配置保留在 ~/.config/${DIRNAME}（系统模式在 /etc/${DIRNAME}）。"
  exit 0
fi

TMP=\$(mktemp -d); trap 'rm -rf "\$TMP"' EXIT
tail -n +"\$PAYLOAD_LINE" "\$SELF" | tar -xz -C "\$TMP"

if [ "\$MODE" = "system" ]; then
  if [ "\$(id -u)" -ne 0 ]; then echo "系统模式需要 root，请用 sudo 运行"; exit 1; fi
  DEST="/opt/${DIRNAME}"
  rm -rf "\$DEST"; mkdir -p "\$DEST"
  cp -a "\$TMP/." "\$DEST/"
  ln -sf "\$DEST/bin/hactl" /usr/bin/hactl
  sed -e "s|@@INSTALL_DIR@@|\$DEST|g" -e "s|@@XDG_CONFIG@@|/etc/${DIRNAME}|g" \\
      "\$DEST/systemd-rongos-ha-headless.service" > /lib/systemd/system/${DIRNAME}.service
  mkdir -p /etc/${DIRNAME}
  systemctl daemon-reload 2>/dev/null || true
  echo "安装完成（系统模式）。"
  echo "  启用并启动：sudo systemctl enable --now ${DIRNAME}.service"
  echo "  登录配置：hactl login http://<HA地址>:8123 <用户名> <密码> [webhookId]"
else
  DEST="\$HOME/.local/opt/${DIRNAME}"
  rm -rf "\$DEST"; mkdir -p "\$DEST"
  cp -a "\$TMP/." "\$DEST/"
  mkdir -p "\$HOME/.local/bin" "\$HOME/.config/systemd/user"
  ln -sf "\$DEST/bin/hactl" "\$HOME/.local/bin/hactl"
  sed -e "s|@@INSTALL_DIR@@|\$DEST|g" -e "s|@@XDG_CONFIG@@|\$HOME/.config|g" \\
      -e "s|WantedBy=multi-user.target|WantedBy=default.target|" \\
      "\$DEST/systemd-rongos-ha-headless.service" > "\$HOME/.config/systemd/user/${DIRNAME}.service"
  systemctl --user daemon-reload 2>/dev/null || true
  echo "安装完成（用户模式，未碰系统目录）。"
  echo "  启用并启动：systemctl --user enable --now ${DIRNAME}.service"
  echo "  登录配置：hactl login http://<HA地址>:8123 <用户名> <密码> [webhookId]"
fi
exit 0
__PAYLOAD_BELOW__
HEAD
  cat "$tarball" >> "$out"
  chmod 755 "$out"
  echo ">> run 安装器完成: $(basename "$out")"
}

REQUESTED="${1:-all}"
[ "$REQUESTED" = "all" ] && REQUESTED="x64 arm64"
for a in $REQUESTED; do
  echo "==== 构建 $a ===="
  fetch_node "$a"
  stage_tree "$a"
  build_deb "$a"
  build_portable "$a"
  build_run "$a"
done
echo "全部产物：$OUT"
