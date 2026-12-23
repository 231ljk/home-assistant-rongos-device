/**
 * 配置与令牌持久化（无桌面版）
 *
 * 目录约定：
 *  - 便携模式：程序目录下存在 data/ 或 portable.txt 时，数据写 data/（跟文件夹走）
 *  - 安装模式：$XDG_CONFIG_HOME/rongos-ha-headless，未设置则 ~/.config/rongos-ha-headless
 * 配置文件 0600，令牌文件 0600；重启不丢、系统备份/审计可见，不是一次性沙盒。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

function portableRoot() {
  // 打包后运行入口：<安装目录>/runtime/bin/node，源码在 <安装目录>/app/src
  const exeDir = path.dirname(process.execPath);
  const roots = [
    path.join(exeDir, '..', '..'), // 安装根目录（便携版：portable.txt + data/ 在这）
    exeDir,
    path.join(exeDir, '..'),
    path.join(exeDir, '..', 'app'),
  ];
  for (const r of roots) {
    try {
      if (fs.existsSync(path.join(r, 'portable.txt')) || fs.existsSync(path.join(r, 'data'))) {
        return path.join(r, 'data');
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

function configDir() {
  const portable = portableRoot();
  if (portable) return portable;
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'rongos-ha-headless');
}

const CONFIG_PATH = path.join(configDir(), 'config.json');
const TOKENS_PATH = path.join(configDir(), 'tokens.json');

function ensureDir() {
  fs.mkdirSync(configDir(), { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  ensureDir();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function loadConfig() {
  return readJson(CONFIG_PATH, {});
}

function saveConfig(cfg) {
  writeJson(CONFIG_PATH, cfg);
}

function loadTokens() {
  return readJson(TOKENS_PATH, null);
}

function saveTokens(tokens) {
  writeJson(TOKENS_PATH, tokens);
}

function clearTokens() {
  try {
    fs.unlinkSync(TOKENS_PATH);
  } catch {
    /* ignore */
  }
}

/** 稳定设备 ID：主机名 + machine-id 派生，重装/重启不变 */
function stableDeviceId() {
  let seed = os.hostname();
  for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try {
      seed += fs.readFileSync(f, 'utf8').trim();
      break;
    } catch {
      /* 没有就退回主机名 */
    }
  }
  return 'rongos-' + crypto.createHash('sha1').update(seed).digest('hex').slice(0, 12);
}

function slug(text) {
  return String(text || 'server')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'server';
}

module.exports = {
  configDir: configDir(),
  CONFIG_PATH,
  TOKENS_PATH,
  loadConfig,
  saveConfig,
  loadTokens,
  saveTokens,
  clearTokens,
  stableDeviceId,
  slug,
};
