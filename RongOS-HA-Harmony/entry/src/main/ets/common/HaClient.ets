/**
 * Home Assistant 鸿蒙客户端 —— 网络层
 *
 * 登录流程和官方 App 完全相同：/auth/login_flow 起步 → 提交用户名密码 → 拿 code 换 access_token。
 * 换到的 token 塞进 WebView 的 localStorage（hassTokens），页面就直接是已登录状态，
 * 不需要用户在被嵌的网页里再登一次。
 */
import http from '@ohos.net.http';
import preferences from '@ohos.data.preferences';
import common from '@ohos.app.ability.common';
import deviceInfo from '@ohos.deviceInfo';

export interface HassTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  obtained_at: number;
  hassUrl: string;
  clientId: string;
}

const PREF_NAME = 'rongos_ha';
const KEY_TOKENS = 'tokens';
const KEY_SERVER = 'server';
const KEY_WEBHOOK = 'webhook';

export class HaClient {
  static normalize(server: string): string {
    let s: string = (server || '').trim();
    if (!s) {
      throw new Error('请填写 Home Assistant 地址');
    }
    if (!/^https?:\/\//i.test(s)) {
      s = 'http://' + s;
    }
    return s.replace(/\/+$/, '');
  }

  static async request(method: string, url: string, body?: object): Promise<Object> {
    const req = http.createHttp();
    try {
      const res = await req.request(url, {
        method: method === 'POST' ? http.RequestMethod.POST : http.RequestMethod.GET,
        header: { 'Content-Type': 'application/json' },
        extraData: body ? JSON.stringify(body) : undefined,
        connectTimeout: 15000,
        readTimeout: 20000
      });
      const text: string = res.result as string;
      return text ? JSON.parse(text) as Object : {};
    } finally {
      req.destroy();
    }
  }

  /** /auth/token 必须是 application/x-www-form-urlencoded，JSON 会被 HA 判 400 */
  static async requestForm(method: string, url: string, fields: Record<string, string>): Promise<Object> {
    const req = http.createHttp();
    const parts: string[] = [];
    Object.keys(fields).forEach((k) => {
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]));
    });
    try {
      const res = await req.request(url, {
        method: method === 'POST' ? http.RequestMethod.POST : http.RequestMethod.GET,
        header: { 'Content-Type': 'application/x-www-form-urlencoded' },
        extraData: parts.join('&'),
        connectTimeout: 15000,
        readTimeout: 20000
      });
      const text: string = res.result as string;
      return text ? JSON.parse(text) as Object : {};
    } finally {
      req.destroy();
    }
  }

  static async login(server: string, username: string, password: string): Promise<HassTokens> {
    const base: string = HaClient.normalize(server);
    const clientId: string = base + '/';

    const start: Record<string, Object> = await HaClient.request('POST', base + '/auth/login_flow', {
      client_id: clientId,
      handler: ['homeassistant', {}],
      redirect_uri: base + '/?auth_callback=1'
    }) as Record<string, Object>;

    const flowId: string = start.flow_id as string;
    if (!flowId) {
      throw new Error('这个地址不是 Home Assistant，或者版本太老');
    }

    const step: Record<string, Object> = await HaClient.request(
      'POST',
      base + '/auth/login_flow/' + flowId,
      { client_id: clientId, username: username, password: password }
    ) as Record<string, Object>;

    if (step.type === 'mfa') {
      throw new Error('账号开启了二次验证（MFA），请先在浏览器登录一次，或在 HA 设置里临时关闭 MFA 后重试');
    }
    if (step.type !== 'create_entry') {
      throw new Error('用户名或密码不对');
    }

    const token: Record<string, Object> = await HaClient.requestForm('POST', base + '/auth/token', {
      grant_type: 'authorization_code',
      code: step.result as string,
      client_id: clientId
    }) as Record<string, Object>;

    if (!token.access_token) {
      const desc: string = (token.error_description as string) || (token.error as string) || '没换到访问令牌';
      throw new Error(desc);
    }

    return {
      access_token: token.access_token as string,
      refresh_token: token.refresh_token as string,
      expires_in: (token.expires_in as number) || 1800,
      obtained_at: Date.now(),
      hassUrl: base,
      clientId: clientId
    };
  }

  static async refresh(tokens: HassTokens): Promise<HassTokens | null> {
    if (!tokens || !tokens.refresh_token) {
      return null;
    }
    const age: number = (Date.now() - tokens.obtained_at) / 1000;
    if (age < tokens.expires_in - 120) {
      return tokens;
    }
    try {
      const res: Record<string, Object> = await HaClient.requestForm('POST', tokens.hassUrl + '/auth/token', {
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: tokens.clientId
      }) as Record<string, Object>;
      if (!res.access_token) {
        return null;
      }
      tokens.access_token = res.access_token as string;
      tokens.refresh_token = (res.refresh_token as string) || tokens.refresh_token;
      tokens.expires_in = (res.expires_in as number) || 1800;
      tokens.obtained_at = Date.now();
      return tokens;
    } catch (e) {
      return null;
    }
  }

  /** 登录后自动配对：登记画像到 RongOS 集成，回传 webhookId；未装集成返回空串 */
  static async register(tokens: HassTokens): Promise<string> {
    const sn: string = deviceInfo.serial || deviceInfo.udid || 'device';
    const profile: Record<string, Object> = {
      device_id: 'rongos-harmony-' + sn.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toLowerCase(),
      name: deviceInfo.marketName || 'HarmonyOS 设备',
      type: 'harmony',
      manufacturer: deviceInfo.manufacture || 'Huawei',
      model: deviceInfo.productModel || deviceInfo.marketName,
      sw_version: 'HarmonyOS ' + deviceInfo.osFullName,
      os: 'harmony',
      arch: deviceInfo.cpuAbi || 'arm64',
      has_display: true,
      app_version: '2026.1.5',
      ts: new Date().toISOString()
    };
    const req = http.createHttp();
    try {
      const res = await req.request(tokens.hassUrl + '/api/rongos/register', {
        method: http.RequestMethod.POST,
        header: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tokens.access_token },
        extraData: JSON.stringify(profile),
        connectTimeout: 15000,
        readTimeout: 20000
      });
      if (res.responseCode === 404) {
        return '';
      }
      const text: string = res.result as string;
      const obj = text ? JSON.parse(text) as Record<string, Object> : {};
      return (obj.webhook_id as string) || '';
    } catch (e) {
      return '';
    } finally {
      req.destroy();
    }
  }

  static async save(ctx: common.UIAbilityContext, tokens: HassTokens, webhook: string): Promise<void> {
    const pref = await preferences.getPreferences(ctx, PREF_NAME);
    await pref.put(KEY_TOKENS, JSON.stringify(tokens));
    await pref.put(KEY_SERVER, tokens.hassUrl);
    await pref.put(KEY_WEBHOOK, webhook || '');
    await pref.flush();
  }

  static async load(ctx: common.UIAbilityContext): Promise<HassTokens | null> {
    const pref = await preferences.getPreferences(ctx, PREF_NAME);
    const raw = await pref.get(KEY_TOKENS, '') as string;
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as HassTokens;
    } catch (e) {
      return null;
    }
  }

  static async loadWebhook(ctx: common.UIAbilityContext): Promise<string> {
    const pref = await preferences.getPreferences(ctx, PREF_NAME);
    return await pref.get(KEY_WEBHOOK, '') as string;
  }

  static async clear(ctx: common.UIAbilityContext): Promise<void> {
    const pref = await preferences.getPreferences(ctx, PREF_NAME);
    await pref.delete(KEY_TOKENS);
    await pref.flush();
  }
}
