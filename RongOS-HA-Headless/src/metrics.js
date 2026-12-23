/**
 * 本机只读指标采集（无桌面主机）
 * 全部走 Node 内置 fs/os，不调用任何外部命令；只读采集，不执行系统操作。
 */
const os = require('os');
const fs = require('fs');

function percent(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

function diskUsage() {
  try {
    const s = fs.statfsSync('/');
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    const used = (s.blocks - s.bfree) * s.bsize;
    return {
      disk: total ? percent(used, total) : 0,
      diskFreeGb: Math.round((free / 1024 ** 3) * 10) / 10,
    };
  } catch {
    return { disk: 0, diskFreeGb: 0 };
  }
}

function primaryIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const item of nets[name] || []) {
      if (item.family === 'IPv4' && !item.internal) return item.address;
    }
  }
  return '';
}

function collectMetrics() {
  const cpus = os.cpus();
  const load = os.loadavg()[0];
  const cpu = cpus.length ? Math.min(100, Math.round((load / cpus.length) * 1000) / 10) : 0;
  const total = os.totalmem();
  const free = os.freemem();
  const disk = diskUsage();

  return {
    cpu,
    memory: percent(total - free, total),
    memoryFreeGb: Math.round((free / 1024 ** 3) * 10) / 10,
    disk: disk.disk,
    diskFreeGb: disk.diskFreeGb,
    uptimeHours: Math.round((os.uptime() / 3600) * 10) / 10,
    ip: primaryIp(),
    hostname: os.hostname(),
    platform: process.platform,
    arch: os.arch(),
    release: os.release(),
    osType: os.type(),
    // 画像：供集成识别设备类型（有无桌面环境）
    hasDisplay: Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY),
    osName: process.platform,
  };
}

module.exports = { collectMetrics };
