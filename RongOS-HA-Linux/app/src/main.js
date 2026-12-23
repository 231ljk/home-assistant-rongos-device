const { app, BrowserWindow, ipcMain, Menu, globalShortcut, Tray, nativeImage, powerSaveBlocker, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { URL } = require('url');
const { Notification } = require('electron');
const { DeviceAgent, stableDeviceId } = require('./device-agent');
const { discover } = require('./discovery');
const { HaControl } = require('./ha-control');

app.setName('Home Assistant'); // 决定 WM_CLASS / 端口名，桌面图标才能正确归组
app.commandLine.appendSwitch('class', 'Home Assistant');

// ---------------------------------------------------------------------------
// 配置与令牌存储
// ---------------------------------------------------------------------------
// 便携模式：程序目录里放一个 portable.txt（或 data 目录）就认定是便携版，
// 所有配置跟着 U 盘/文件夹走；否则走系统标准目录，重装不丢、系统能访问。
function portableRoot() {
  const exeDir = path.dirname(process.execPath);
  const roots = [exeDir, path.join(exeDir, '..')];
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
const PORTABLE_DIR = portableRoot();
if (PORTABLE_DIR) {
  try {
    fs.mkdirSync(PORTABLE_DIR, { recursive: true });
    app.setPath('userData', PORTABLE_DIR);
  } catch {
    /* 只读介质上失败就退回默认目录 */
  }
}

const userData = app.getPath('userData');
let CONFIG_PATH = path.join(userData, 'rongos-config.json');
let TOKENS_PATH = path.join(userData, 'rongos-tokens.json');
// 系统级预置：装机时由 /etc/rongos-ha/config.json 指定默认服务器（门店、酒店、批量部署用）
// 系统级预置配置：Linux 走 /etc，Windows 走 ProgramData（不存在就跳过，不影响启动）
const SYSTEM_CONFIG_PATH = process.platform === 'win32'
  ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'home-assistant-pc', 'config.json')
  : '/etc/rongos-ha/config.json';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function normalizeServer(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('请填写 Home Assistant 地址');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

// 极简 HTTP 客户端：不依赖 Node 22 的 fetch 行为差异，错误信息更可控
function request(method, url, body, timeout = 20000, form = false, token = null) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('地址格式不正确：' + url));
    }
    const lib = u.protocol === 'https:' ? https : http;
    // /auth/token 是 OAuth 风格端点，必须用 application/x-www-form-urlencoded；
    // 登录流程接口用 JSON。混在一起发会被 HA 判成 400 invalid_request。
    const payload = form
      ? new URLSearchParams(body || {}).toString()
      : body ? JSON.stringify(body) : null;
    const contentType = form ? 'application/x-www-form-urlencoded' : 'application/json';
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        timeout,
        headers: {
          'Content-Type': contentType,
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        rejectUnauthorized: false, // 家用 HA 多为自签名证书
      },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('连接超时，请检查地址和网络')));
    req.on('error', (e) => reject(new Error(humanError(e))));
    if (payload) req.write(payload);
    req.end();
  });
}

/** 把 HA 的 400/403 错误转成可读中文，而不是笼统的“令牌失败” */
function tokenError(body, fallback) {
  if (!body || typeof body !== 'object') return fallback;
  const desc = body.error_description || body.error || '';
  if (/invalid client id/i.test(desc)) return '客户端标识不一致，请重新输入地址后再登录';
  if (/invalid code/i.test(desc)) return '登录码已失效，请重新登录';
  if (/invalid_request|invalid_grant/i.test(desc)) return '认证请求被拒绝：' + desc;
  if (body.errors) return JSON.stringify(body.errors);
  return desc || fallback;
}

function humanError(e) {
  const m = String(e && e.message ? e.message : e);
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return '找不到这个地址，请检查是否写错';
  if (/ECONNREFUSED/.test(m)) return '对方拒绝连接，确认端口（通常 8123）是否开放';
  if (/CERT|self.signed|UNABLE_TO_VERIFY/i.test(m)) return '证书校验失败（已尝试忽略自签名证书）';
  if (/timeout/i.test(m)) return '连接超时，检查电视/电脑是否在同一网络';
  return m;
}

// 用 HA 的登录流程换 token：和手机端 App 完全一样（账号密码 → access_token）
async function loginWithPassword(server, username, password) {
  const clientId = server + '/';
  const start = await request('POST', server + '/auth/login_flow', {
    client_id: clientId,
    handler: ['homeassistant', {}],
    redirect_uri: server + '/?auth_callback=1',
  });
  if (start.status !== 200 || !start.body || !start.body.flow_id) {
    throw new Error('服务器没有返回登录流程，确认地址指向 Home Assistant 本体');
  }
  const step = await request('POST', server + '/auth/login_flow/' + start.body.flow_id, {
    client_id: clientId,
    username,
    password,
  });
  if (step.status !== 200 || !step.body) {
    throw new Error(tokenError(step.body, '登录流程被拒绝，请检查地址和账号'));
  }
  if (step.body.type === 'mfa') {
    throw new Error('该账号开启了二次验证（MFA），当前版本请先在浏览器登录一次，或在 HA 设置里临时关闭 MFA 后重试');
  }
  if (step.body.type !== 'create_entry') {
    const msg = step.body.errors ? JSON.stringify(step.body.errors) : '用户名或密码不正确';
    throw new Error(msg.replace(/[{}"\[\]]/g, ' ').trim());
  }
  const token = await request(
    'POST',
    server + '/auth/token',
    {
      grant_type: 'authorization_code',
      code: step.body.result,
      client_id: clientId,
    },
    20000,
    true, // form-urlencoded
  );
  if (token.status !== 200 || !token.body || !token.body.access_token) {
    throw new Error(tokenError(token.body, '换取访问令牌失败'));
  }
  return {
    access_token: token.body.access_token,
    refresh_token: token.body.refresh_token,
    expires_in: token.body.expires_in || 1800,
    obtained_at: Date.now(),
    hassUrl: server,
    clientId,
  };
}

async function refreshIfNeeded(server, tokens) {
  if (!tokens || !tokens.access_token) return null;
  const age = (Date.now() - (tokens.obtained_at || 0)) / 1000;
  if (age < (tokens.expires_in || 1800) - 120) return tokens;
  if (!tokens.refresh_token) return null;
  try {
    const res = await request(
      'POST',
      server + '/auth/token',
      {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: tokens.clientId || server + '/',
      },
      20000,
      true, // form-urlencoded
    );
    if (res.status === 200 && res.body && res.body.access_token) {
      const next = {
        ...tokens,
        access_token: res.body.access_token,
        refresh_token: res.body.refresh_token || tokens.refresh_token,
        expires_in: res.body.expires_in || 1800,
        obtained_at: Date.now(),
      };
      writeJson(TOKENS_PATH, next);
      return next;
    }
  } catch {
    /* 退回重新登录 */
  }
  return null;
}

/**
 * 登录后自动配对：登记设备画像到 RongOS 集成，回传 webhookId。
 * 未安装集成（404）返回 null，调用方降级为裸 sensor；其余错误抛出。
 */
async function registerDevice(server, tokens, profile) {
  const res = await request('POST', server + '/api/rongos/register', profile, 20000, false, tokens.access_token);
  if (res.status === 404) return null;
  if (res.status === 401) throw new Error('登记未授权（令牌失效），请重新登录');
  if (res.status !== 200) throw new Error('自动配对失败：HTTP ' + res.status);
  return res.body;
}

function buildPcProfile() {
  const os = require('os');
  let pkgVersion = 'unknown';
  try {
    pkgVersion = require('../package.json').version;
  } catch {
    /* ignore */
  }
  const nets = os.networkInterfaces();
  let ip = '';
  for (const name of Object.keys(nets)) {
    for (const item of nets[name] || []) {
      if (item.family === 'IPv4' && !item.internal) { ip = item.address; break; }
    }
    if (ip) break;
  }
  return {
    device_id: stableDeviceId(),
    name: os.hostname(),
    type: 'pc',
    manufacturer: process.platform === 'win32' ? 'Microsoft' : 'PC',
    model: os.type() + ' ' + os.arch(),
    sw_version: pkgVersion + ' / ' + os.release(),
    os: process.platform,
    arch: os.arch(),
    ip,
    has_display: true,
    app_version: pkgVersion,
    ts: new Date().toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
let mainWindow = null;
let loginWindow = null;
let consoleWindow = null;
let activeServer = '';
let activeTokens = null;
let tray = null;
let blockerId = null;
let deviceAgent = null;

const ASSIST_SCRIPT = fs.readFileSync(path.join(__dirname, 'assist-layer.js'), 'utf8');

function createLoginWindow(message) {
  if (loginWindow) {
    loginWindow.focus();
    return;
  }
  loginWindow = new BrowserWindow({
    width: 900,
    height: 720,
    resizable: false,
    fullscreenable: false,
    backgroundColor: '#0b0f14',
    title: 'Home Assistant 登录',
    webPreferences: {
      preload: path.join(__dirname, 'login-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  Menu.setApplicationMenu(null);
  loginWindow.loadFile(path.join(__dirname, 'login.html'), { query: { message: message || '' } });
  loginWindow.on('closed', () => (loginWindow = null));
}

function createMainWindow(server, tokens) {
  activeServer = server;
  activeTokens = tokens;
  if (mainWindow) {
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    show: false,
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    title: 'Home Assistant',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: false, // 预加载脚本需要在页面上下文里写入 localStorage
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: ['--rongos-tokens=' + TOKENS_PATH],
      webSecurity: true,
    },
  });
  Menu.setApplicationMenu(null);

  mainWindow.once('ready-to-show', () => {
    mainWindow.setFullScreen(true);
    mainWindow.show();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    try {
      mainWindow.webContents.executeJavaScript(ASSIST_SCRIPT);
    } catch {
      /* ignore */
    }
  });

  mainWindow.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    const html = `<!doctype html><meta charset="utf-8"><body style="background:#0b0f14;color:#e6edf3;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center">
      <div><h2 style="font-weight:600">连不上 Home Assistant</h2>
      <p style="color:#8b949e">${server}</p><p>${desc} (${code})</p>
      <p style="color:#8b949e">按 Ctrl+R 重试，或按 F2 重新登录</p></div></body>`;
    mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  });

  // 键盘快捷键：全屏切换 / 重载 / 重新登录
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      mainWindow.setFullScreen(!mainWindow.isFullScreen());
      event.preventDefault();
    } else if (input.key === 'F2') {
      mainWindow.destroy();
      mainWindow = null;
      createLoginWindow();
      event.preventDefault();
    } else if (input.control && input.key.toLowerCase() === 'k') {
      openConsole();
      event.preventDefault();
    } else if (input.key === 'F3') {
      openConsole();
      event.preventDefault();
    } else if (input.control && input.key.toLowerCase() === 'r') {
      mainWindow.reload();
      event.preventDefault();
    } else if (input.key === 'F5') {
      mainWindow.reload();
      event.preventDefault();
    }
  });

  mainWindow.loadURL(server + '/?kiosk');
  mainWindow.on('closed', () => (mainWindow = null));

  // 电视/大屏场景：不要睡眠
  try {
    if (blockerId === null) blockerId = powerSaveBlocker.start('prevent-display-sleep');
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------------------
// 控制台窗口：深一层的能力都在这里，和面板互不干扰
// ---------------------------------------------------------------------------
function openConsole() {
  if (!activeServer || !activeTokens) {
    dialog.showMessageBox({ message: '还没有登录，先登录再打开控制台。', type: 'info' });
    return;
  }
  if (consoleWindow) {
    consoleWindow.show();
    consoleWindow.focus();
    return;
  }
  consoleWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: '#111214',
    title: '控制台 · Home Assistant',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'console-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  consoleWindow.loadFile(path.join(__dirname, 'console.html'));
  consoleWindow.on('closed', () => (consoleWindow = null));
}

async function control() {
  const tokens = await refreshIfNeeded(activeServer, readJson(TOKENS_PATH, activeTokens));
  if (!tokens || !tokens.access_token) throw new Error('登录已过期，请回到面板按 F2 重新登录');
  activeTokens = tokens;
  return new HaControl({ server: activeServer, token: tokens.access_token });
}

function openAssist() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  mainWindow.webContents
    .executeJavaScript('window.__rongosOpenAssist && window.__rongosOpenAssist()')
    .catch(() => {});
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  // Alt+Space：任何程序在前台都能唤起语音助手（PC 版的“长按 OK”）
  globalShortcut.register('Alt+Space', openAssist);
  globalShortcut.register('CommandOrControl+Alt+Space', openAssist);
}

function buildTray() {
  try {
    let icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png'));
    if (icon.isEmpty()) icon = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWklEQVR42mNgGAWjYBSMglEwCkbBK' +
        'BgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoAAB' +
        '2ZgF/8kQ0BwAAAABJRU5ErkJggg==',
    );
    tray = new Tray(icon);
    tray.setToolTip('Home Assistant');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开面板', click: () => mainWindow && mainWindow.show() },
        { label: '语音助手 (Alt+Space)', click: openAssist },
        { label: '控制台 (Ctrl+K)', click: openConsole },
        { type: 'separator' },
        {
          label: '重新登录…',
          click: () => {
            if (mainWindow) {
              mainWindow.destroy();
              mainWindow = null;
            }
            createLoginWindow();
          },
        },
        { label: '退出', click: () => app.quit() },
      ]),
    );
    tray.on('double-click', () => mainWindow && mainWindow.show());
  } catch {
    /* tray 在部分精简系统上不可用，忽略 */
  }
}

function linuxAutostartExec() {
  // AppImage 运行时用 APPIMAGE 指向本身；源码运行则用 electron 可执行文件
  if (process.env.APPIMAGE) return '"' + process.env.APPIMAGE + '" --no-sandbox';
  return '"' + process.execPath + '" "' + app.getAppPath() + '"';
}

function applyLinuxAutostart(enabled) {
  const dir = path.join(app.getPath('home'), '.config', 'autostart');
  const file = path.join(dir, 'rongos-ha.desktop');
  try {
    if (!enabled) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      file,
      [
        '[Desktop Entry]',
        'Type=Application',
        'Name=Home Assistant',
        'Comment=开机自动进入 Home Assistant 面板',
        'Exec=' + linuxAutostartExec(),
        'Icon=rongos-ha',
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        'OnlyShowIn=',
        '',
      ].join('\n'),
    );
  } catch {
    /* 无权限或只读家目录时忽略 */
  }
}

function applyAutostart(enabled) {
  if (process.platform === 'linux') {
    applyLinuxAutostart(!!enabled);
    return;
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      openAsHidden: false,
      args: [],
    });
  } catch {
    /* 非 Windows 或权限不足时忽略 */
  }
}

// ---------------------------------------------------------------------------
// 设备代理：把本机状态上报给 HA，并接收 HA 下发的命令
// ---------------------------------------------------------------------------
function startDeviceAgent(server) {
  try {
    if (deviceAgent) deviceAgent.stop();
    deviceAgent = new DeviceAgent({
      server,
      getTokens: () => readJson(TOKENS_PATH, null),
      refresh: (srv, tk) => refreshIfNeeded(srv, tk),
      onCommand: (cmd) => {
        if (cmd.kind === 'notify') {
          try {
            new Notification({ title: cmd.title, body: cmd.message }).show();
          } catch {
            /* 没通知服务时忽略 */
          }
        } else if (cmd.kind === 'open_url' && cmd.url && mainWindow) {
          mainWindow.loadURL(String(cmd.url));
        }
      },
    });
    deviceAgent.start();
  } catch (e) {
    // 代理只是附加能力，绝不能因为它导致客户端起不来
    console.error('设备代理启动失败', e);
  }
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
ipcMain.handle('rongos:login', async (event, payload) => {
  try {
    const server = normalizeServer(payload.server);
    const tokens = await loginWithPassword(server, payload.username, payload.password);
    writeJson(TOKENS_PATH, tokens);

    // 自动配对：未手动填写密钥时，登录后登记设备画像，自动拿回 webhookId
    let webhookId = (payload.webhookId || '').trim();
    let deviceType = 'pc';
    let deviceName = '';
    if (!webhookId) {
      try {
        const reg = await registerDevice(server, tokens, buildPcProfile());
        if (reg && reg.webhook_id) {
          webhookId = reg.webhook_id;
          deviceType = reg.type || 'pc';
          deviceName = reg.name || '';
        }
      } catch (e) {
        // 集成未安装/配对失败不阻断登录，降级为裸传感器模式
        console.error('自动配对未成功：', e.message || e);
      }
    }

    writeJson(CONFIG_PATH, {
      server,
      username: payload.username,
      autostart: !!payload.autostart,
      fullscreen: true,
      deviceType,
      deviceName,
    });
    applyAutostart(payload.autostart);
    if (loginWindow) {
      loginWindow.destroy();
      loginWindow = null;
    }
    createMainWindow(server, tokens);
    writeJson(path.join(app.getPath('userData'), 'agent-config.json'), {
      enabled: true,
      webhookId,
      deviceType,
      deviceName,
      allowScripts: [],
    });
    startDeviceAgent(server);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('rongos:quit', () => app.quit());

// ---------------------------------------------------------------------------
// 自动发现
// ---------------------------------------------------------------------------
ipcMain.handle('discovery:scan', async (event, opts) => {
  try {
    const list = await discover({
      deep: !opts || opts.deep !== false,
      onProgress: (p) => {
        try {
          event.sender.send('discovery:progress', p);
        } catch {
          /* 窗口已关闭 */
        }
      },
    });
    return { ok: true, list };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('discovery:probe', async (event, target) => {
  const { probe } = require('./discovery');
  try {
    const host = String(target || '').replace(/^https?:\/\//, '').split(':')[0];
    const port = Number((String(target).match(/:(\d+)/) || [])[1] || 8123);
    const hit = await probe(host, port, 'manual');
    return hit ? { ok: true, hit } : { ok: false, error: '这个地址上没找到 Home Assistant' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ---------------------------------------------------------------------------
// 控制台
// ---------------------------------------------------------------------------
const guard = (fn) => async (event, arg) => {
  try {
    const ctl = await control();
    return await fn(ctl, arg);
  } catch (e) {
    throw new Error(e.message || String(e));
  }
};

ipcMain.handle('control:overview', guard((c) => c.overview()));
ipcMain.handle('control:states', guard((c) => c.states()));
ipcMain.handle('control:services', guard((c) => c.services()));
ipcMain.handle('control:shortcuts', guard((c) => c.shortcuts()));
ipcMain.handle('control:registry', guard((c) => c.registry()));
ipcMain.handle('control:history', guard((c, a) => c.history(a.entityId, a.hours || 24)));
ipcMain.handle('control:template', guard((c, a) => c.renderTemplate(a.template)));
ipcMain.handle('control:call', guard((c, a) => c.callService(a.domain, a.service, a.data)));
ipcMain.handle('control:open-panel', () => {
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
});
ipcMain.handle('control:close', () => {
  if (consoleWindow) consoleWindow.close();
});

// 系统预置：/etc/rongos-ha/config.json 里的服务器地址直接带进登录框
ipcMain.handle('rongos:defaults', () => {
  const sys = readJson(SYSTEM_CONFIG_PATH, null) || {};
  return { server: sys.server || '', username: sys.username || '' };
});

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // 数据落在 ~/.config/rongos-ha-pc（XDG 规范），系统备份、迁移、审计都能读到
    // 数据放 XDG 目录（不是一次性沙盒）：重启不丢、系统备份/审计/迁移都能直接读到
    // Windows 用 %APPDATA%（Roaming），Linux 用 XDG 的 ~/.config，都是系统可见的持久目录
    const cfgHome =
      process.platform === 'win32'
        ? app.getPath('appData')
        : process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config');
    const dataDir = path.join(cfgHome, 'home-assistant-pc');
    const legacyDir = path.join(cfgHome, 'rongos-ha-pc');
    try {
      if (!fs.existsSync(dataDir) && fs.existsSync(legacyDir)) fs.renameSync(legacyDir, dataDir); // 老版本数据平滑迁移
    } catch { /* 迁移失败就继续用新目录 */ }
    app.setPath('userData', dataDir);
    // 目录定下来之后，配置/令牌路径必须跟着改，否则会写回默认目录（多用户机器上会串）
    CONFIG_PATH = path.join(dataDir, 'rongos-config.json');
    TOKENS_PATH = path.join(dataDir, 'rongos-tokens.json');
    const userConfig = readJson(CONFIG_PATH, null);
    const systemConfig = readJson(SYSTEM_CONFIG_PATH, null);
    const config = userConfig || (systemConfig && systemConfig.server ? systemConfig : null);
    const tokens = readJson(TOKENS_PATH, null);

    if (config && config.server) {
      const fresh = await refreshIfNeeded(config.server, tokens);
      if (fresh) {
        writeJson(TOKENS_PATH, fresh);
        createMainWindow(config.server, fresh);
        startDeviceAgent(config.server);
      } else {
        createLoginWindow('登录已过期，请重新输入密码');
      }
    } else {
      createLoginWindow();
    }

    registerShortcuts();
    buildTray();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (blockerId !== null) {
      try {
        powerSaveBlocker.stop(blockerId);
      } catch {
        /* ignore */
      }
    }
  });
}
