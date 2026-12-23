/**
 * 深度控制层：比面板能做的更多，但卡死一条红线 —— 不碰电脑的系统底层。
 *
 * 能做的：
 *   · 读全部实体、属性、房间/设备注册表（比面板更细）
 *   · 直接调用 HA 服务（灯、开关、空调、窗帘、扫地机、媒体…）
 *   · 一键跑脚本 / 激活场景 / 触发自动化
 *   · 渲染模板（只读计算）
 *   · 查某个实体的历史曲线数据
 *
 * 绝对不做的：
 *   · 本机不执行任何 shell / powershell / systemctl（这个文件里没有 child_process）
 *   · 不调用 shell_command、command_line、python_script、pyscript 这类“能在主机上执行命令”的 HA 服务
 *   · 不调用 hassio.* / host.* / supervisor.* （这些能重启、关机、动加载项）
 *   · 不调用 homeassistant.restart / homeassistant.stop
 * 也就是说：即便有人在面板里配了 shell_command，控制台这一层也打不出去。
 */
const http = require('http');
const https = require('https');

// 允许调用的域（白名单）。不在表里的域，控制台直接拒绝，连请求都不发。
const ALLOWED_DOMAINS = new Set([
  'light', 'switch', 'fan', 'climate', 'cover', 'media_player', 'vacuum',
  'humidifier', 'water_heater', 'siren', 'lock', 'alarm_control_panel',
  'camera', 'button', 'number', 'select', 'text', 'input_boolean',
  'input_number', 'input_select', 'input_text', 'input_button', 'input_datetime',
  'counter', 'timer', 'schedule', 'scene', 'script', 'automation',
  'notify', 'persistent_notification', 'logbook', 'calendar', 'todo',
  'group', 'zone', 'weather', 'update', 'assist_satellite', 'conversation',
]);

// 明确拉黑：能在主机上执行东西、或能重启/关机整个系统的
const BLOCKED_DOMAINS = new Set([
  'shell_command', 'command_line', 'python_script', 'pyscript', 'hassio',
  'host', 'supervisor', 'systemd', 'rest_command',
]);

const BLOCKED_SERVICES = new Set([
  'homeassistant.restart',
  'homeassistant.stop',
  'homeassistant.reload_all',
  'recorder.purge',
  'recorder.purge_entities',
  'recorder.disable',
]);

function isAllowed(domain, service) {
  const d = String(domain || '').toLowerCase();
  const full = `${d}.${String(service || '').toLowerCase()}`;
  if (BLOCKED_DOMAINS.has(d)) return { ok: false, reason: `「${d}」属于主机级操作，控制台不开放` };
  if (BLOCKED_SERVICES.has(full)) return { ok: false, reason: `「${full}」会重启或清空系统，控制台不开放` };
  if (!ALLOWED_DOMAINS.has(d)) return { ok: false, reason: `「${d}」不在允许的域里` };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
function call(method, url, token, body, timeout = 20000) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error('地址不正确'));
    }
    const lib = u.protocol === 'https:' ? https : http;
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = lib.request(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        timeout,
        rejectUnauthorized: false,
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          if (res.statusCode >= 400) {
            let msg = raw || 'HTTP ' + res.statusCode;
            try {
              msg = JSON.parse(raw).message || msg;
            } catch {
              /* ignore */
            }
            return reject(new Error(String(msg).slice(0, 300)));
          }
          try {
            resolve(raw ? JSON.parse(raw) : null);
          } catch {
            resolve(raw);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', (e) => reject(new Error(e.message || String(e))));
    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// WebSocket：只用来读注册表（房间/设备/实体归属），不用于下发任何命令
// ---------------------------------------------------------------------------
class Socket {
  constructor(server, token) {
    this.server = server;
    this.token = token;
    this.ws = null;
    this.id = 1;
    this.pending = new Map();
  }

  open() {
    return new Promise((resolve, reject) => {
      if (typeof WebSocket === 'undefined') return reject(new Error('运行时无 WebSocket'));
      const url = this.server.replace(/^http/, 'ws') + '/api/websocket';
      let ws;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        return reject(e);
      }
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('注册表读取超时')), 8000);
      ws.addEventListener('open', () => {
        /* 等 auth_required */
      });
      ws.addEventListener('message', (ev) => {
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.type === 'auth_required') {
          ws.send(JSON.stringify({ type: 'auth', access_token: this.token }));
        } else if (msg.type === 'auth_ok') {
          clearTimeout(timer);
          resolve(true);
        } else if (msg.type === 'auth_invalid') {
          clearTimeout(timer);
          reject(new Error('令牌无效'));
        } else if (msg.type === 'result' && this.pending.has(msg.id)) {
          const { resolve: ok, reject: bad } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          msg.success ? ok(msg.result) : bad(new Error(msg.error && msg.error.message));
        }
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('WebSocket 连接失败'));
      });
    });
  }

  request(type) {
    return new Promise((resolve, reject) => {
      const id = this.id++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, type }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('超时'));
        }
      }, 8000);
    });
  }

  close() {
    try {
      this.ws && this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

// ---------------------------------------------------------------------------
// 对外 API
// ---------------------------------------------------------------------------
class HaControl {
  constructor({ server, token }) {
    this.server = server;
    this.token = token;
  }

  async overview() {
    const [states, config] = await Promise.all([
      call('GET', this.server + '/api/states', this.token),
      call('GET', this.server + '/api/config', this.token).catch(() => null),
    ]);
    const byDomain = {};
    for (const s of states || []) {
      const d = s.entity_id.split('.')[0];
      byDomain[d] = (byDomain[d] || 0) + 1;
    }
    return {
      version: config && config.version,
      location: config && config.location_name,
      timezone: config && config.time_zone,
      units: config && config.unit_system,
      stateCount: (states || []).length,
      byDomain,
    };
  }

  async states() {
    const states = await call('GET', this.server + '/api/states', this.token);
    // 精简：只保留界面要用的字段，避免几百个实体全塞给渲染进程
    return (states || []).map((s) => ({
      entity_id: s.entity_id,
      state: s.state,
      name:
        (s.attributes && (s.attributes.friendly_name || s.attributes.name)) || s.entity_id,
      unit: s.attributes && s.attributes.unit_of_measurement,
      domain: s.entity_id.split('.')[0],
      last_changed: s.last_changed,
      attributes: s.attributes || {},
    }));
  }

  async services() {
    const list = await call('GET', this.server + '/api/services', this.token);
    const out = [];
    for (const group of list || []) {
      const domain = group.domain;
      if (BLOCKED_DOMAINS.has(domain)) continue;
      if (!ALLOWED_DOMAINS.has(domain)) continue;
      out.push({
        domain,
        services: (group.services || []).map((s) => {
          const meta = Object.values(s)[0] || {};
          return {
            service: meta.service || Object.keys(s)[0],
            name: meta.name || Object.keys(s)[0],
            description: meta.description || '',
            fields: meta.fields ? Object.keys(meta.fields) : [],
          };
        }),
      });
    }
    return out;
  }

  async callService(domain, service, data) {
    const check = isAllowed(domain, service);
    if (!check.ok) throw new Error(check.reason);
    const body = data && typeof data === 'object' ? data : {};
    const res = await call(
      'POST',
      `${this.server}/api/services/${domain}/${service}`,
      this.token,
      body,
    );
    return { ok: true, affected: Array.isArray(res) ? res.length : 0, result: res };
  }

  async renderTemplate(template) {
    const res = await call('POST', this.server + '/api/template', this.token, { template });
    return String(res || '');
  }

  async history(entityId, hours = 24) {
    const start = new Date(Date.now() - hours * 3600 * 1000).toISOString();
    const url = `${this.server}/api/history/period/${encodeURIComponent(start)}?filter_entity_id=${encodeURIComponent(
      entityId,
    )}&minimal_response`;
    const res = await call('GET', url, this.token);
    const series = Array.isArray(res) && res[0] ? res[0] : [];
    return series.map((p) => ({ t: p.last_changed || p.last_updated, v: p.state }));
  }

  /** 实体 → 房间/设备 归属（靠注册表，面板上不直观的东西） */
  async registry() {
    const sock = new Socket(this.server, this.token);
    await sock.open();
    try {
      const [entities, devices, areas] = await Promise.all([
        sock.request('config/entity_registry/list').catch(() => []),
        sock.request('config/device_registry/list').catch(() => []),
        sock.request('config/area_registry/list').catch(() => []),
      ]);
      const areaName = new Map((areas || []).map((a) => [a.area_id, a.name]));
      const deviceArea = new Map((devices || []).map((d) => [d.id, d.area_id]));
      const deviceName = new Map((devices || []).map((d) => [d.id, d.name_by_user || d.name]));
      const out = {};
      for (const e of entities || []) {
        const areaId = e.area_id || deviceArea.get(e.device_id) || '';
        out[e.entity_id] = {
          area: areaName.get(areaId) || '',
          device: deviceName.get(e.device_id) || '',
          disabled: !!e.disabled_by,
          hidden: !!e.hidden_by,
        };
      }
      return out;
    } finally {
      sock.close();
    }
  }

  /** 一键：所有脚本、场景、自动化（控制台首页的快捷区） */
  async shortcuts() {
    const states = await this.states();
    const pick = (domain) =>
      states
        .filter((s) => s.domain === domain)
        .map((s) => ({ entity_id: s.entity_id, name: s.name, state: s.state }));
    return {
      scripts: pick('script'),
      scenes: pick('scene'),
      automations: pick('automation'),
    };
  }
}

module.exports = { HaControl, isAllowed, ALLOWED_DOMAINS, BLOCKED_DOMAINS };
