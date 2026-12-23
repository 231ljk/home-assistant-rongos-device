const { app, BrowserWindow, ipcMain, Menu, globalShortcut, Tray, nativeImage, powerSaveBlocker, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { URL } = require('url');

// ---------------------------------------------------------------------------
// 配置与令牌存储
// ---------------------------------------------------------------------------
const userData = app.getPath('userData');
const CONFIG_PATH = path.join(userData, 'rongos-config.json');
const TOKENS_PATH = path.join(userData, 'rongos-tokens.json');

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
function request(method, url, body, timeout = 20000) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('地址格式不正确：' + url));
    }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = body ? JSON.stringify(body) : null;
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        timeout,
        headers: {
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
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
    handler: ['homeassistant', null],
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
  if (step.status !== 200 || !step.body || step.body.type !== 'create_entry') {
    const msg = step.body && step.body.errors ? JSON.stringify(step.body.errors) : '用户名或密码不正确';
    throw new Error(msg.replace(/[{}"\[\]]/g, ' ').trim());
  }
  const token = await request('POST', server + '/auth/token', {
    grant_type: 'authorization_code',
    code: step.body.result,
    client_id: clientId,
  });
  if (token.status !== 200 || !token.body || !token.body.access_token) {
    throw new Error('换取访问令牌失败');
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
    const res = await request('POST', server + '/auth/token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: tokens.clientId || server + '/',
    });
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

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
let mainWindow = null;
let loginWindow = null;
let tray = null;
let blockerId = null;

const ASSIST_SCRIPT = fs.readFileSync(path.join(__dirname, 'assist-layer.js'), 'utf8');

function createLoginWindow(message) {
  if (loginWindow) {
    loginWindow.focus();
    return;
  }
  loginWindow = new BrowserWindow({
    width: 880,
    height: 620,
    resizable: false,
    fullscreenable: false,
    backgroundColor: '#0b0f14',
    title: 'RongOS · Home Assistant 登录',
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
  if (mainWindow) {
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    show: false,
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    title: 'RongOS · Home Assistant',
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
    const icon = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAWklEQVR42mNgGAWjYBSMglEwCkbBK' +
        'BgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFIyCUTAKRsEoAAB' +
        '2ZgF/8kQ0BwAAAABJRU5ErkJggg==',
    );
    tray = new Tray(icon);
    tray.setToolTip('RongOS · Home Assistant');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '打开面板', click: () => mainWindow && mainWindow.show() },
        { label: '语音助手 (Alt+Space)', click: openAssist },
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

function applyAutostart(enabled) {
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
// IPC
// ---------------------------------------------------------------------------
ipcMain.handle('rongos:login', async (event, payload) => {
  try {
    const server = normalizeServer(payload.server);
    const tokens = await loginWithPassword(server, payload.username, payload.password);
    writeJson(TOKENS_PATH, tokens);
    writeJson(CONFIG_PATH, {
      server,
      username: payload.username,
      autostart: !!payload.autostart,
      fullscreen: true,
    });
    applyAutostart(payload.autostart);
    if (loginWindow) {
      loginWindow.destroy();
      loginWindow = null;
    }
    createMainWindow(server, tokens);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

ipcMain.handle('rongos:quit', () => app.quit());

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
    const config = readJson(CONFIG_PATH, null);
    const tokens = readJson(TOKENS_PATH, null);

    if (config && config.server) {
      const fresh = await refreshIfNeeded(config.server, tokens);
      if (fresh) {
        writeJson(TOKENS_PATH, fresh);
        createMainWindow(config.server, fresh);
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
