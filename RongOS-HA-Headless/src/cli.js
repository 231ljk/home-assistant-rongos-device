#!/usr/bin/env node
/**
 * hactl — 无桌面客户端命令行入口
 *
 * 用法：
 *   hactl login <HA地址> <用户名> <密码> [webhookId]
 *   hactl status
 *   hactl logout [--all]
 *   hactl report        # 立即上报一次本机指标
 *   hactl daemon        # 前台运行守护进程（systemd 调用）
 *   hactl help
 */
const config = require('./config');
const client = require('./ha-client');
const { buildProfile } = require('./profile');
const { HeadlessDaemon } = require('./daemon');

const TYPE_LABELS = { tv: '电视', pc: '电脑', harmony: '鸿蒙设备', server: '无桌面主机' };

function printUsage() {
  console.log(`hactl — Home Assistant 无桌面主机客户端

用法：
  hactl login <HA地址> <用户名> <密码> [webhookId]  登录；自动配对并识别设备类型，webhookId 仅作高级覆盖
  hactl status                                      查看当前配置、配对状态与令牌状态
  hactl logout [--all]                              清除令牌（--all 连配置一起清）
  hactl report                                      立即上报一次本机指标
  hactl daemon                                      前台运行守护进程
  hactl help                                        显示本帮助`);
}

function fmtAge(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return s + ' 秒';
  return Math.round(s / 60) + ' 分钟';
}

async function cmdLogin(argv) {
  const [server, username, password, webhookIdOverride] = argv;
  if (!server || !username || !password) {
    throw new Error('参数不足：hactl login <HA地址> <用户名> <密码> [webhookId]');
  }
  const base = client.normalizeServer(server);
  console.log('正在登录', base, '…');
  const tokens = await client.loginWithPassword(base, username, password);

  const cfg = { server: base, username, webhookId: webhookIdOverride || '' };

  // 未手动指定 webhookId 时，登录后自动配对：登记画像、拿回 webhookId，无需手填密钥
  if (!webhookIdOverride) {
    const profile = buildProfile();
    console.log('正在自动配对设备…');
    try {
      const reg = await client.registerDevice(tokens, profile);
      if (reg && reg.webhook_id) {
        cfg.webhookId = reg.webhook_id;
        cfg.deviceType = reg.type || profile.type;
        cfg.deviceName = reg.name || profile.name;
        cfg.registeredAt = new Date().toISOString();
        console.log('配对成功，识别类型：', TYPE_LABELS[cfg.deviceType] || cfg.deviceType);
      } else {
        console.log('未检测到 RongOS 设备集成，将以裸传感器模式运行；安装集成后重新登录即可自动配对。');
      }
    } catch (e) {
      console.log('自动配对未成功：', e.message || String(e), '；将以裸传感器模式运行。');
    }
  }

  config.saveConfig(cfg);
  config.saveTokens(tokens);
  console.log('登录成功。');
  console.log('  服务器：', base);
  console.log('  设备 ID：', config.stableDeviceId());
  console.log('  配置目录：', config.configDir);
  if (cfg.deviceType) console.log('  设备类型：', TYPE_LABELS[cfg.deviceType] || cfg.deviceType);
  if (cfg.webhookId) console.log('  Webhook：', cfg.webhookId);
}

function cmdStatus() {
  const cfg = config.loadConfig();
  const tokens = config.loadTokens();
  console.log('配置目录：', config.configDir);
  console.log('设备 ID：', config.stableDeviceId());
  if (!cfg.server) {
    console.log('状态：未配置（请先 hactl login）');
    return;
  }
  console.log('服务器：', cfg.server);
  console.log('用户名：', cfg.username || '（未记录）');
  if (cfg.deviceType) console.log('设备类型：', TYPE_LABELS[cfg.deviceType] || cfg.deviceType);
  if (cfg.registeredAt) console.log('配对时间：', cfg.registeredAt);
  console.log('Webhook：', cfg.webhookId || '（未配置，将写裸 sensor 实体）');
  if (!tokens || !tokens.access_token) {
    console.log('令牌：缺失或已失效，请重新 hactl login');
    return;
  }
  const age = (Date.now() - (tokens.obtained_at || 0)) / 1000;
  const remain = Math.max(0, (tokens.expires_in || 1800) - 120 - age);
  console.log('令牌：有效（已用 ' + fmtAge(Date.now() - (tokens.obtained_at || 0)) + '，约剩 ' + Math.round(remain) + ' 秒）');
}

function cmdLogout(all) {
  config.clearTokens();
  if (all) {
    try {
      require('fs').unlinkSync(config.CONFIG_PATH);
    } catch {
      /* ignore */
    }
    console.log('已清除令牌与配置。');
  } else {
    console.log('已清除令牌，保留服务器配置。');
  }
}

async function cmdReport() {
  const daemon = new HeadlessDaemon();
  await daemon.report();
  if (daemon.state.lastError) {
    console.error('上报未成功：', daemon.state.lastError);
    process.exit(1);
  }
  console.log('上报完成：', daemon.state.lastReportAt);
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  switch (cmd) {
    case 'login':
      await cmdLogin(argv);
      break;
    case 'status':
      cmdStatus();
      break;
    case 'logout':
      cmdLogout(argv.includes('--all'));
      break;
    case 'report':
      await cmdReport();
      break;
    case 'daemon': {
      const daemon = new HeadlessDaemon();
      daemon.start();
      break;
    }
    case 'help':
    case undefined:
      printUsage();
      break;
    default:
      printUsage();
      throw new Error('未知命令：' + cmd);
  }
}

main().catch((e) => {
  console.error('错误：', e.message || String(e));
  process.exit(1);
});
