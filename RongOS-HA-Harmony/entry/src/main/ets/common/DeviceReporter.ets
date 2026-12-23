/**
 * 设备上报：把鸿蒙设备作为一台独立设备交给 HA 的 “RongOS 设备” 自定义集成。
 *
 * 走集成给的 webhook（/api/webhook/<密钥>），集成会为它单独建一个 device，
 * 和电视、电脑互不干扰；命令由集成发 rongos_command 事件，WebPage 里订阅执行。
 */
import http from '@ohos.net.http';
import deviceInfo from '@ohos.deviceInfo';
import { HaClient, HassTokens } from './HaClient';

export interface ReportedSensors {
  battery?: number;
  volume?: number;
  screen?: string;
  app?: string;
}

export class DeviceReporter {
  private timer: number = -1;
  private tokens: HassTokens;
  private webhookId: string;
  private sensors: ReportedSensors = {};

  constructor(tokens: HassTokens, webhookId: string) {
    this.tokens = tokens;
    this.webhookId = webhookId;
  }

  /** device_id 用设备序列号，重装 App 也不会变成新设备 */
  deviceId(): string {
    const sn: string = deviceInfo.serial || deviceInfo.udid || 'harmony-device';
    return 'rongos-harmony-' + sn.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toLowerCase();
  }

  setSensor(key: string, value: number | string): void {
    if (key === 'battery') {
      this.sensors.battery = value as number;
    } else if (key === 'volume') {
      this.sensors.volume = value as number;
    } else if (key === 'screen') {
      this.sensors.screen = value as string;
    } else if (key === 'app') {
      this.sensors.app = value as string;
    }
  }

  async report(): Promise<void> {
    if (!this.webhookId) {
      return;
    }
    const fresh = await HaClient.refresh(this.tokens);
    if (!fresh) {
      return;
    }
    this.tokens = fresh;

    const payload: Record<string, Object> = {
      device_id: this.deviceId(),
      name: deviceInfo.marketName || 'HarmonyOS 设备',
      type: 'harmony',
      manufacturer: deviceInfo.manufacture || 'Huawei',
      model: deviceInfo.productModel || deviceInfo.marketName,
      sw_version: 'HarmonyOS ' + deviceInfo.osFullName,
      ts: new Date().toISOString(),
      sensors: {
        battery: { value: this.sensors.battery ?? 0, unit: '%' },
        volume: { value: this.sensors.volume ?? 0, unit: '%' },
        screen: { value: this.sensors.screen ?? 'on' },
        app: { value: this.sensors.app ?? 'Home Assistant' },
        online: { value: 'online' }
      }
    };

    const req = http.createHttp();
    try {
      await req.request(this.tokens.hassUrl + '/api/webhook/' + this.webhookId, {
        method: http.RequestMethod.POST,
        header: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + this.tokens.access_token
        },
        extraData: JSON.stringify(payload),
        connectTimeout: 10000,
        readTimeout: 10000
      });
    } catch (e) {
      // 上报失败只影响状态显示，绝不打断前台使用
    } finally {
      req.destroy();
    }
  }

  start(): void {
    if (this.timer !== -1) {
      return;
    }
    this.report();
    this.timer = setInterval(() => {
      this.report();
    }, 30000);
  }

  stop(): void {
    if (this.timer !== -1) {
      clearInterval(this.timer);
      this.timer = -1;
    }
  }
}
