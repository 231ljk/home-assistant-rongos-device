/**
 * 无桌面（headless）守护进程
 *
 * 职责：
 *  1. 定时把本机指标上报给 HA（有 webhook_id 走 RongOS 集成，没有就写裸 sensor）；
 *  2. 长连接订阅 rongos_command 事件，只执行白名单动作；
 *  3. 断线自动重连，令牌临期自动续。
 *
 * 边界：本进程不引入 child_process，不下发任何系统级/主机级操作；
 * 白名单之外的动作（锁屏、休眠、音量、截图、脚本、shell 等）一律本地拦截。
 */
const config = require('./config');
const { collectMetrics } = require('./metrics');
const { buildProfile, appVersion } = require('./profile');
const client = require('./ha-client');

const REPORT_MS = 30_000;
const RECONNECT_MS = 5_000;

/** 无桌面主机允许的命令动作（与自定义集成 const.py 的 server 类型一致） */
const ALLOWED_ACTIONS = ['notify', 'ping', 'reconnect'];

class HeadlessDaemon {
  constructor() {
    this.cfg = config.loadConfig();
    this.tokens = config.loadTokens();
    this.timer = null;
    this.ws = null;
    this.retry = null;
    this.stopped = false;
    this.state = {
      wsState: 'idle',
      lastReportAt: null,
      lastError: '',
      online: false,
    };
    this.deviceId = config.stableDeviceId();
    this.slug = config.slug(require('os').hostname());
  }

  ensureConfig() {
    if (!this.cfg.server) throw new Error('未配置服务器，请先运行：hactl login <HA地址> <用户名> <密码>');
    if (!this.tokens || !this.tokens.access_token) throw new Error('登录已过期，请重新运行：hactl login <HA地址> <用户名> <密码>');
  }

  /** 未配对（无 webhookId）时，启动后自动登记一次；失败不阻断，降级裸 sensor */
  async ensureRegistered() {
    if (this.cfg.webhookId) return;
    try {
      const profile = buildProfile();
      const reg = await client.registerDevice(this.tokens, profile);
      if (reg && reg.webhook_id) {
        this.cfg.webhookId = reg.webhook_id;
        this.cfg.deviceType = reg.type || profile.type;
        this.cfg.deviceName = reg.name || profile.name;
        this.cfg.registeredAt = new Date().toISOString();
        config.saveConfig(this.cfg);
        console.log('[配对] 已自动登记到 HA');
      }
    } catch (e) {
      this.state.lastError = '自动配对失败：' + (e.message || String(e));
      console.error('[配对失败]', this.state.lastError);
    }
  }

  async report() {
    this.ensureConfig();
    const m = collectMetrics();
    const sensors = {
      cpu: { value: m.cpu, unit: '%' },
      memory: { value: m.memory, unit: '%', free_gb: m.memoryFreeGb },
      disk: { value: m.disk, unit: '%', free_gb: m.diskFreeGb },
      uptime: { value: m.uptimeHours, unit: 'h' },
      ip: { value: m.ip },
      online: { value: 'online' },
    };

    const payload = buildProfile({ sensors });

    try {
      if (this.cfg.webhookId) {
        await client.reportWebhook(this.tokens, this.cfg.webhookId, payload);
      } else {
        await this.reportAsStates(m);
      }
      this.state.lastReportAt = new Date().toISOString();
      this.state.lastError = '';
      this.state.online = true;
    } catch (e) {
      this.state.lastError = String(e && e.message ? e.message : e);
      this.state.online = false;
      console.error('[上报失败]', this.state.lastError);
    }
  }

  /** 兼容模式：没装自定义集成时，直接写裸 sensor 实体 */
  async reportAsStates(m) {
    const p = 'sensor.' + this.slug + '_';
    const tag = { source: 'rongos_headless_agent' };
    const states = [
      [p + 'cpu', m.cpu, { ...tag, friendly_name: m.hostname + ' CPU', unit_of_measurement: '%', state_class: 'measurement' }],
      [p + 'memory', m.memory, { ...tag, friendly_name: m.hostname + ' 内存', unit_of_measurement: '%', state_class: 'measurement', free_gb: m.memoryFreeGb }],
      [p + 'disk', m.disk, { ...tag, friendly_name: m.hostname + ' 磁盘', unit_of_measurement: '%', state_class: 'measurement', free_gb: m.diskFreeGb }],
      [p + 'uptime', m.uptimeHours, { ...tag, friendly_name: m.hostname + ' 已运行', unit_of_measurement: 'h', state_class: 'measurement' }],
    ];
    for (const [entityId, state, attrs] of states) {
      await client.apiCall('POST', '/api/states/' + entityId, this.tokens, { state, attributes: attrs });
    }
    await client.apiCall('POST', '/api/states/' + p + 'agent', this.tokens, {
      state: 'online',
      attributes: {
        ...tag,
        friendly_name: m.hostname,
        hostname: m.hostname,
        ip_address: m.ip,
        os: m.platform + ' ' + m.release,
        device_model: m.osType + ' ' + m.arch,
        app: 'Home Assistant Headless',
        last_seen: new Date().toISOString(),
        last_error: this.state.lastError,
      },
    });
  }

  handleCommand(data) {
    const target = String(data.target || '').toLowerCase();
    if (target && target !== collectMetrics().hostname.toLowerCase() && target !== this.slug) return;
    const action = String(data.action || '').trim();
    if (!ALLOWED_ACTIONS.includes(action)) {
      this.state.lastError = '未授权动作已拦截：' + action;
      console.error('[命令拦截]', this.state.lastError);
      return;
    }
    switch (action) {
      case 'notify':
        console.log(`[notify] ${data.title || 'Home Assistant'}: ${data.message || ''}`);
        break;
      case 'ping':
        console.log('[ping] pong @', new Date().toISOString());
        this.report();
        break;
      case 'reconnect':
        console.log('[reconnect] 按命令重连长连接');
        this.reconnect();
        break;
      default:
        break;
    }
  }

  connect() {
    if (this.stopped) return;
    this.ws = client.connectWs(this.cfg.server, this.tokens, {
      onCommand: (data) => this.handleCommand(data),
      onAuthState: (s) => {
        this.state.wsState = s;
        if (s === 'auth_invalid') {
          this.state.lastError = 'WebSocket 认证失败，需要重新登录';
          console.error(this.state.lastError);
        }
        if (s === 'closed' || s === 'error' || s === 'error:auth_invalid') {
          this.scheduleReconnect();
        }
      },
    });
  }

  reconnect() {
    try {
      this.ws && this.ws.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.connect();
    }, RECONNECT_MS);
  }

  start() {
    this.ensureConfig();
    console.log(`[启动] 设备 ${this.deviceId} → ${this.cfg.server}（type=server）`);
    this.ensureRegistered().then(() => this.report());
    this.timer = setInterval(() => this.report(), REPORT_MS);
    this.connect();

    const stop = () => this.stop();
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.retry) clearTimeout(this.retry);
    try {
      this.ws && this.ws.close();
    } catch {
      /* ignore */
    }
    console.log('[停止] 已退出');
  }
}

module.exports = { HeadlessDaemon, ALLOWED_ACTIONS };

// 直接以守护进程方式运行
if (require.main === module) {
  const daemon = new HeadlessDaemon();
  try {
    daemon.start();
  } catch (e) {
    console.error(e.message || String(e));
    process.exit(1);
  }
}
