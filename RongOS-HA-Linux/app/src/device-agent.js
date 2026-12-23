/**
 * 设备代理：让这台电脑在 Home Assistant 里"存在"
 *
 * 两件事：
 *  1. 采集本机状态（CPU / 内存 / 磁盘 / 电池 / 在线时长），写成 sensor.*，HA 面板可直接看；
 *  2. 订阅 HA 的 rongos_command 事件，执行锁屏、休眠、音量、截图、弹通知、白名单脚本。
 *
 * 为什么用事件而不是轮询：HA 的 WebSocket 一连接就能实时推送，按一下按钮立刻响应，
 * 不用在 HA 里装任何自定义集成，也不需要 MQTT。
 */
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const POLL_MS = 30_000;
const EVENT_TYPE = 'rongos_command';

/** 默认允许的动作。脚本执行默认关闭，必须在配置文件里显式写进 allowScripts 才生效。 */
const SAFE_ACTIONS = ['lock', 'sleep', 'volume_up', 'volume_down', 'mute', 'screenshot', 'notify', 'open_url'];

function stableDeviceId() {
  const crypto = require('crypto');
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
  return String(text || 'pc')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'pc';
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000 }, (err, stdout) => resolve(err ? '' : String(stdout || '')));
  });
}

function percent(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

async function collectMetrics() {
  const cpus = os.cpus();
  const load = os.loadavg()[0];
  const cpuPercent = cpus.length ? Math.min(100, Math.round((load / cpus.length) * 1000) / 10) : 0;
  const total = os.totalmem();
  const free = os.freemem();

  // 磁盘：取根分区（Windows 取系统盘）
  let diskPercent = 0;
  let diskFreeGb = 0;
  if (process.platform === 'win32') {
    const out = await run('powershell', [
      '-NoProfile',
      '-Command',
      "(Get-PSDrive -Name ($env:SystemDrive[0])).Free",
    ]);
    const freeBytes = parseInt(out.trim(), 10);
    if (!Number.isNaN(freeBytes)) diskFreeGb = Math.round((freeBytes / 1024 ** 3) * 10) / 10;
  } else {
    const out = await run('df', ['-kP', '/']);
    const line = out.split('\n')[1] || '';
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 4) {
      const usedKb = parseInt(cols[2], 10);
      const availKb = parseInt(cols[3], 10);
      if (usedKb && availKb) {
        diskPercent = percent(usedKb, usedKb + availKb);
        diskFreeGb = Math.round((availKb / 1024 / 1024) * 10) / 10;
      }
    }
  }

  // 电池：台式机没有就跳过
  let battery = null;
  if (process.platform === 'linux' && fs.existsSync('/sys/class/power_supply')) {
    try {
      const dirs = fs.readdirSync('/sys/class/power_supply').filter((d) => d.startsWith('BAT'));
      if (dirs.length) {
        const base = path.join('/sys/class/power_supply', dirs[0]);
        const cap = parseInt(fs.readFileSync(path.join(base, 'capacity'), 'utf8').trim(), 10);
        const status = fs.readFileSync(path.join(base, 'status'), 'utf8').trim();
        battery = { level: cap, charging: /Charging|Full/i.test(status) };
      }
    } catch {
      battery = null;
    }
  }

  const nets = os.networkInterfaces();
  let ip = '';
  for (const name of Object.keys(nets)) {
    for (const item of nets[name] || []) {
      if (item.family === 'IPv4' && !item.internal) ip = item.address;
    }
  }

  return {
    cpu: cpuPercent,
    memory: percent(total - free, total),
    memoryFreeGb: Math.round((free / 1024 ** 3) * 10) / 10,
    disk: diskPercent,
    diskFreeGb,
    battery,
    uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
    ip,
  };
}

class DeviceAgent {
  constructor({ server, getTokens, refresh, onCommand }) {
    this.server = server;
    this.getTokens = getTokens;
    this.refresh = refresh;
    this.onCommand = onCommand;
    this.timer = null;
    this.ws = null;
    this.wsRetry = null;
    this.stopped = true;
    this.host = os.hostname() || 'computer';
    this.deviceId = stableDeviceId();
    this.slug = slug(this.host);
    this.lastError = '';
  }

  configPath() {
    let base;
    try {
      base = require('electron').app.getPath('userData');
    } catch {
      // 纯 Node 环境下（自检脚本）退回到标准配置目录
      base = path.join(os.homedir(), '.config', 'home-assistant-pc');
    }
    return path.join(base, 'agent-config.json');
  }

  loadConfig() {
    try {
      return JSON.parse(fs.readFileSync(this.configPath(), 'utf8'));
    } catch {
      return { enabled: true, allowScripts: [] };
    }
  }

  async token() {
    let t = this.getTokens();
    if (!t || !t.access_token) return null;
    t = (await this.refresh(this.server, t)) || t;
    return t.access_token;
  }

  async postState(entityId, state, attributes) {
    const token = await this.token();
    if (!token) return;
    const body = JSON.stringify({
      state,
      attributes: { ...attributes, friendly_name: attributes.friendly_name },
    });
    try {
      await fetch(this.server + '/api/states/' + entityId, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body,
      });
      this.lastError = '';
    } catch (e) {
      this.lastError = String(e && e.message ? e.message : e);
    }
  }

  /** 上报一次：有 webhook_id 就交给 RongOS 自定义集成（能建独立设备），没有就退回裸 states */
  async report() {
    const cfg = this.loadConfig();
    if (!cfg.enabled) return;
    const m = await collectMetrics();
    const sensors = {
      cpu: { value: m.cpu, unit: '%' },
      memory: { value: m.memory, unit: '%', free_gb: m.memoryFreeGb },
      disk: { value: m.disk, unit: '%', free_gb: m.diskFreeGb },
      uptime: { value: m.uptimeHours, unit: 'h' },
      ip: { value: m.ip },
      online: { value: 'online' },
    };
    if (m.battery) sensors.battery = { value: m.battery.level, unit: '%', charging: m.battery.charging };

    if (cfg.webhookId) {
      const token = await this.token();
      if (!token) return;
      try {
        const res = await fetch(this.server + '/api/webhook/' + cfg.webhookId, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            device_id: this.deviceId,
            name: this.host,
            type: 'pc',
            manufacturer: process.platform === 'win32' ? 'Microsoft' : 'PC',
            model: os.type() + ' ' + os.arch() + ' · ' + (os.version ? os.version() : ''),
            sw_version: require('../package.json').version + ' / ' + os.release(),
            os: process.platform,
            arch: os.arch(),
            ip: m.ip || '',
            has_display: true,
            app_version: require('../package.json').version,
            ts: new Date().toISOString(),
            sensors,
          }),
        });
        if (!res.ok) this.lastError = 'webhook ' + res.status;
        else this.lastError = '';
      } catch (e) {
        this.lastError = String(e && e.message ? e.message : e);
      }
      return;
    }

    // 兼容模式：没配 webhook 时仍然写裸 sensor
    await this.reportAsStates(m);
  }

  async reportAsStates(m) {
    const p = 'sensor.' + this.slug + '_';
    const tag = { source: 'rongos_desktop_agent' };

    await this.postState(p + 'cpu', m.cpu, {
      ...tag,
      friendly_name: this.host + ' CPU',
      unit_of_measurement: '%',
      state_class: 'measurement',
    });
    await this.postState(p + 'memory', m.memory, {
      ...tag,
      friendly_name: this.host + ' 内存',
      unit_of_measurement: '%',
      state_class: 'measurement',
      free_gb: m.memoryFreeGb,
    });
    await this.postState(p + 'disk', m.disk, {
      ...tag,
      friendly_name: this.host + ' 磁盘',
      unit_of_measurement: '%',
      state_class: 'measurement',
      free_gb: m.diskFreeGb,
    });
    if (m.battery) {
      await this.postState(p + 'battery', m.battery.level, {
        ...tag,
        friendly_name: this.host + ' 电池',
        unit_of_measurement: '%',
        device_class: 'battery',
        state_class: 'measurement',
        charging: m.battery.charging,
      });
    }
    await this.postState(p + 'uptime', m.uptimeHours, {
      ...tag,
      friendly_name: this.host + ' 已运行',
      unit_of_measurement: 'h',
      state_class: 'measurement',
    });
    // 一个聚合实体，附带主机信息，方便在 HA 里认机器
    await this.postState(p + 'agent', 'online', {
      ...tag,
      friendly_name: this.host,
      hostname: this.host,
      ip_address: m.ip,
      os: process.platform + ' ' + os.release(),
      device_model: os.type() + ' ' + os.arch(),
      app: 'Home Assistant Desktop',
      last_seen: new Date().toISOString(),
      last_error: this.lastError,
    });
  }

  connect() {
    if (this.stopped) return;
    if (typeof WebSocket === 'undefined') {
      // 极老运行时没有内置 WebSocket：只保留上报，不反复重连
      this.lastError = '当前运行时不支持 WebSocket，仅上报状态';
      return;
    }
    const httpUrl = this.server.replace(/^http/, 'ws');
    const url = httpUrl + '/api/websocket';
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      return this.scheduleReconnect();
    }
    this.ws = ws;
    let id = 1;

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ type: 'auth_required' }));
    });

    ws.addEventListener('message', async (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'auth_required') {
        const token = await this.token();
        ws.send(JSON.stringify({ type: 'auth', access_token: token }));
        return;
      }
      if (msg.type === 'auth_invalid') {
        this.lastError = 'WebSocket 认证失败';
        ws.close();
        return;
      }
      if (msg.type === 'auth_ok') {
        ws.send(
          JSON.stringify({
            id: id++,
            type: 'subscribe_events',
            event_type: EVENT_TYPE,
          }),
        );
        return;
      }
      if (msg.type === 'event' && msg.event && msg.event.event_type === EVENT_TYPE) {
        this.handleCommand(msg.event.data || {});
      }
    });

    ws.addEventListener('close', () => {
      this.ws = null;
      this.scheduleReconnect();
    });
    ws.addEventListener('error', () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    });
  }

  scheduleReconnect() {
    if (this.stopped || this.wsRetry) return;
    this.wsRetry = setTimeout(() => {
      this.wsRetry = null;
      this.connect();
    }, 5000);
  }

  async handleCommand(data) {
    const target = String(data.target || '').toLowerCase();
    // target 为空视为广播；填了就只认本机，避免多台电脑一起锁屏
    if (target && target !== this.host.toLowerCase() && target !== this.slug) return;
    const action = String(data.action || '').trim();
    try {
      if (SAFE_ACTIONS.includes(action)) {
        await this.execute(action, data);
        this.report();
      } else if (action.startsWith('script:')) {
        const name = action.slice(7);
        const allow = this.loadConfig().allowScripts || [];
        if (allow.includes(name)) {
          await this.execute('script', { ...data, name });
          this.report();
        } else {
          this.lastError = '脚本未授权：' + name;
        }
      }
    } catch (e) {
      this.lastError = String(e && e.message ? e.message : e);
    }
  }

  execute(action, data) {
    const platform = process.platform;
    switch (action) {
      case 'lock':
        if (platform === 'win32') return run('rundll32.exe', ['user32.dll,LockWorkStation']);
        return run('loginctl', ['lock-session']).then((out) =>
          out ? out : run('xdg-screensaver', ['lock']).then(() => run('gnome-screensaver-command', ['-l'])),
        );
      case 'sleep':
        if (platform === 'win32') return run('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0']);
        return run('systemctl', ['suspend']);
      case 'volume_up':
        if (platform === 'win32') return Promise.resolve();
        return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '+5%']);
      case 'volume_down':
        if (platform === 'win32') return Promise.resolve();
        return run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', '-5%']);
      case 'mute':
        if (platform === 'win32') return Promise.resolve();
        return run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']);
      case 'screenshot': {
        const dir = path.join(require('electron').app.getPath('pictures'), 'HomeAssistant');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'shot-' + Date.now() + '.png');
        if (platform === 'win32') {
          return run('powershell', [
            '-NoProfile',
            '-Command',
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $bmp.Save('" +
              file +
              "')",
          ]);
        }
        return run('sh', ['-c', `(gnome-screenshot -f "${file}" || spectacle -b -n -o "${file}" || import -window root "${file}") 2>/dev/null`]);
      }
      case 'notify':
        this.onCommand && this.onCommand({ kind: 'notify', title: data.title || 'Home Assistant', message: data.message || '' });
        return Promise.resolve();
      case 'open_url':
        this.onCommand && this.onCommand({ kind: 'open_url', url: data.url });
        return Promise.resolve();
      case 'script':
        return run(data.name, []);
      default:
        return Promise.resolve();
    }
  }

  start() {
    this.stopped = false;
    this.report();
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => this.report(), POLL_MS);
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.wsRetry) clearTimeout(this.wsRetry);
    this.wsRetry = null;
    try {
      this.ws && this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

module.exports = { DeviceAgent, collectMetrics, stableDeviceId };
