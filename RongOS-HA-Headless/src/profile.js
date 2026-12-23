/**
 * 设备画像构造：登录后自动配对（/api/rongos/register）时上报。
 * 类型由编译目标自报（本端为无桌面主机 server），集成侧只做兜底推断。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { collectMetrics } = require('./metrics');

function appVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}

/**
 * @param {object} extra 覆盖字段（如 sensors 上报时附加）
 * @returns {object} 登记/上报画像
 */
function buildProfile(extra = {}) {
  const m = collectMetrics();
  return {
    device_id: config.stableDeviceId(),
    name: m.hostname,
    type: 'server',
    manufacturer: 'RongOS',
    model: `${m.osType} ${m.arch}`,
    sw_version: `${appVersion()} / ${m.release}`,
    os: m.osName,
    arch: m.arch,
    ip: m.ip,
    has_display: m.hasDisplay,
    app_version: appVersion(),
    ts: new Date().toISOString(),
    ...extra,
  };
}

module.exports = { buildProfile, appVersion };
