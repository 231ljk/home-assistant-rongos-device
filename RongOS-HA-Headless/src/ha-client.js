/**
 * Home Assistant 鉴权与接口客户端（纯 Node 内置模块，无第三方依赖）
 *
 * 鉴权流程与 HA 官方一致：
 *   /auth/login_flow（JSON）→ /auth/login_flow/<id>（JSON）→ /auth/token（表单编码）
 * 注意：/auth/token 必须是 application/x-www-form-urlencoded，发 JSON 会被 HA 判 400。
 */
const http = require('http');
const https = require('https');
const { URL } = require('url');

function normalizeServer(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('请填写 Home Assistant 地址');
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

function humanError(e) {
  const m = String(e && e.message ? e.message : e);
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return '找不到这个地址，请检查是否写错';
  if (/ECONNREFUSED/.test(m)) return '对方拒绝连接，确认端口（通常 8123）是否开放';
  if (/timeout/i.test(m)) return '连接超时，检查网络与 HA 是否在线';
  return m;
}

/**
 * 极简 HTTP 请求
 * @param {string} method
 * @param {string} url
 * @param {object} body
 * @param {{form?:boolean, token?:string, timeout?:number}} opts
 */
function request(method, url, body, opts = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('地址格式不正确：' + url));
    }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = opts.form
      ? new URLSearchParams(body || {}).toString()
      : body ? JSON.stringify(body) : null;
    const contentType = opts.form ? 'application/x-www-form-urlencoded' : 'application/json';
    const headers = {
      'Content-Type': contentType,
      ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}),
    };
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        timeout: opts.timeout || 20000,
        rejectUnauthorized: false, // 家用 HA 多为自签名证书
        headers,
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

function tokenError(body, fallback) {
  if (!body || typeof body !== 'object') return fallback;
  const desc = body.error_description || body.error || '';
  if (/invalid client id/i.test(desc)) return '客户端标识不一致，请重新登录';
  if (/invalid code/i.test(desc)) return '登录码已失效，请重新登录';
  if (/invalid_request|invalid_grant/i.test(desc)) return '认证请求被拒绝：' + desc;
  if (body.errors) return JSON.stringify(body.errors);
  return desc || fallback;
}

async function loginWithPassword(server, username, password) {
  const base = normalizeServer(server);
  const clientId = base + '/';

  const start = await request('POST', base + '/auth/login_flow', {
    client_id: clientId,
    handler: ['homeassistant', {}],
    redirect_uri: base + '/?auth_callback=1',
  });
  if (start.status !== 200 || !start.body || !start.body.flow_id) {
    throw new Error('服务器没有返回登录流程，确认地址指向 Home Assistant 本体');
  }

  const step = await request('POST', base + '/auth/login_flow/' + start.body.flow_id, {
    client_id: clientId,
    username,
    password,
  });
  if (step.status !== 200 || !step.body) {
    throw new Error(tokenError(step.body, '登录流程被拒绝，请检查地址和账号'));
  }
  if (step.body.type === 'mfa') {
    throw new Error('该账号开启了二次验证（MFA），请先在浏览器登录一次，或在 HA 设置里临时关闭 MFA 后重试');
  }
  if (step.body.type !== 'create_entry') {
    const msg = step.body.errors ? JSON.stringify(step.body.errors) : '用户名或密码不正确';
    throw new Error(msg.replace(/[{}"\[\]]/g, ' ').trim());
  }

  const token = await request(
    'POST',
    base + '/auth/token',
    {
      grant_type: 'authorization_code',
      code: step.body.result,
      client_id: clientId,
    },
    { form: true },
  );
  if (token.status !== 200 || !token.body || !token.body.access_token) {
    throw new Error(tokenError(token.body, '换取访问令牌失败'));
  }

  return {
    access_token: token.body.access_token,
    refresh_token: token.body.refresh_token,
    expires_in: token.body.expires_in || 1800,
    obtained_at: Date.now(),
    hassUrl: base,
    clientId,
  };
}

/** 令牌临期自动续；续不上返回 null（调用方转登录态） */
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
      { form: true },
    );
    if (res.status === 200 && res.body && res.body.access_token) {
      return {
        ...tokens,
        access_token: res.body.access_token,
        refresh_token: res.body.refresh_token || tokens.refresh_token,
        expires_in: res.body.expires_in || 1800,
        obtained_at: Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function apiCall(method, path, tokens, body) {
  const fresh = await refreshIfNeeded(tokens.hassUrl, tokens);
  if (!fresh) throw new Error('登录已过期，请重新运行 hactl login');
  const res = await request(method, fresh.hassUrl + path, body, { token: fresh.access_token });
  return res;
}

/** 通过 RongOS 自定义集成的 webhook 上报设备状态（能在 HA 里建成独立设备） */
async function reportWebhook(tokens, webhookId, payload) {
  const fresh = await refreshIfNeeded(tokens.hassUrl, tokens);
  if (!fresh) throw new Error('登录已过期，请重新运行 hactl login');
  const res = await request('POST', fresh.hassUrl + '/api/webhook/' + webhookId, payload, {
    token: fresh.access_token,
  });
  if (res.status !== 200) throw new Error('webhook 上报失败：HTTP ' + res.status);
  return res.body;
}

/**
 * 登录后自动配对：把设备画像登记到 RongOS 集成，回传 webhookId。
 * 未安装集成（404）返回 null，调用方降级为裸 sensor 模式；其余错误抛出。
 */
async function registerDevice(tokens, profile) {
  const fresh = await refreshIfNeeded(tokens.hassUrl, tokens);
  if (!fresh) throw new Error('登录已过期，请重新运行 hactl login');
  const res = await request('POST', fresh.hassUrl + '/api/rongos/register', profile, {
    token: fresh.access_token,
  });
  if (res.status === 404) return null;
  if (res.status === 401) throw new Error('登记未授权（令牌失效），请重新登录');
  if (res.status !== 200) throw new Error('自动配对失败：HTTP ' + res.status);
  return res.body;
}

/**
 * 长连接订阅 HA 事件。
 * @returns {{close: () => void, send: (obj:object) => void}}
 */
function connectWs(server, tokens, { onCommand, onAuthState }) {
  const httpUrl = server.replace(/^http/, 'ws');
  const url = httpUrl + '/api/websocket';
  let ws;
  let closed = false;
  let id = 1;

  const handle = {
    close() {
      closed = true;
      try {
        ws && ws.close();
      } catch {
        /* ignore */
      }
    },
    send(obj) {
      try {
        ws && ws.send(JSON.stringify(obj));
      } catch {
        /* ignore */
      }
    },
  };

  if (typeof WebSocket === 'undefined') {
    onAuthState && onAuthState('unsupported');
    return handle;
  }

  try {
    ws = new WebSocket(url);
  } catch (e) {
    onAuthState && onAuthState('error:' + humanError(e));
    return handle;
  }

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'auth_required' }));
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === 'auth_required') {
      refreshIfNeeded(tokens.hassUrl, tokens).then((fresh) => {
        if (fresh) ws.send(JSON.stringify({ type: 'auth', access_token: fresh.access_token }));
      });
      return;
    }
    if (msg.type === 'auth_invalid') {
      onAuthState && onAuthState('auth_invalid');
      return;
    }
    if (msg.type === 'auth_ok') {
      onAuthState && onAuthState('auth_ok');
      ws.send(JSON.stringify({ id: id++, type: 'subscribe_events', event_type: 'rongos_command' }));
      return;
    }
    if (msg.type === 'event' && msg.event && msg.event.event_type === 'rongos_command') {
      onCommand && onCommand(msg.event.data || {});
    }
  });

  ws.addEventListener('close', () => {
    if (!closed) onAuthState && onAuthState('closed');
  });
  ws.addEventListener('error', () => {
    onAuthState && onAuthState('error');
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  });

  return handle;
}

module.exports = {
  normalizeServer,
  request,
  loginWithPassword,
  refreshIfNeeded,
  apiCall,
  registerDevice,
  reportWebhook,
  connectWs,
};
