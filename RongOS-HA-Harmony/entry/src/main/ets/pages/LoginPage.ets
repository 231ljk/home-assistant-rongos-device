/**
 * 登录 / 设置页：服务器地址、用户名、密码，可选填 RongOS 设备集成的接入密钥。
 * 和手机版一致的输入方式，只是换成了鸿蒙的原生控件。
 */
import router from '@ohos.router';
import common from '@ohos.app.ability.common';
import promptAction from '@ohos.promptAction';
import { HaClient, HassTokens } from '../common/HaClient';

@Entry
@Component
struct LoginPage {
  @State server: string = '';
  @State username: string = '';
  @State password: string = '';
  @State webhookId: string = '';
  @State busy: boolean = false;
  @State message: string = '';

  aboutToAppear(): void {
    const ctx = getContext(this) as common.UIAbilityContext;
    HaClient.load(ctx).then((tokens: HassTokens | null) => {
      if (tokens) {
        this.server = tokens.hassUrl;
        // 已经登录过就直接进面板，不用再输密码
        router.replaceUrl({ url: 'pages/WebPage' }).catch(() => {});
      }
    });
    HaClient.loadWebhook(ctx).then((id: string) => {
      this.webhookId = id;
    });
  }

  async submit(): Promise<void> {
    if (this.busy) {
      return;
    }
    if (!this.server || !this.username || !this.password) {
      this.message = '服务器地址、用户名、密码都要填';
      return;
    }
    this.busy = true;
    this.message = '正在连接…';
    try {
      const tokens: HassTokens = await HaClient.login(this.server, this.username, this.password);
      const ctx = getContext(this) as common.UIAbilityContext;
      let webhook: string = this.webhookId.trim();
      if (!webhook) {
        webhook = await HaClient.register(tokens);
      }
      await HaClient.save(ctx, tokens, webhook);
      router.replaceUrl({ url: 'pages/WebPage' }).catch(() => {});
    } catch (e) {
      this.message = (e as Error).message || '登录失败';
    } finally {
      this.busy = false;
    }
  }

  build() {
    Column({ space: 14 }) {
      Text('Home Assistant')
        .fontSize(28)
        .fontWeight(FontWeight.Medium)
        .fontColor('#E1E1E1')
      Text('鸿蒙客户端 · 服务器地址 + 用户名 + 密码')
        .fontSize(13)
        .fontColor('#9B9B9B')
        .margin({ bottom: 18 })

      TextInput({ placeholder: 'http://homeassistant.local:8123', text: this.server })
        .type(InputType.Normal)
        .height(48)
        .backgroundColor('#1C1C1C')
        .fontColor('#E1E1E1')
        .placeholderColor('#6B6B6B')
        .borderRadius(8)
        .onChange((v: string) => { this.server = v; })

      TextInput({ placeholder: '用户名', text: this.username })
        .height(48)
        .backgroundColor('#1C1C1C')
        .fontColor('#E1E1E1')
        .placeholderColor('#6B6B6B')
        .borderRadius(8)
        .onChange((v: string) => { this.username = v; })

      TextInput({ placeholder: '密码', text: this.password })
        .type(InputType.Password)
        .height(48)
        .backgroundColor('#1C1C1C')
        .fontColor('#E1E1E1')
        .placeholderColor('#6B6B6B')
        .borderRadius(8)
        .onChange((v: string) => { this.password = v; })

      TextInput({ placeholder: '设备接入密钥（可选 · 留空自动配对）', text: this.webhookId })
        .height(48)
        .backgroundColor('#1C1C1C')
        .fontColor('#E1E1E1')
        .placeholderColor('#6B6B6B')
        .borderRadius(8)
        .onChange((v: string) => { this.webhookId = v; })

      Button(this.busy ? '正在连接…' : '登录')
        .width('100%')
        .height(46)
        .backgroundColor('#41BDF5')
        .fontColor('#06222E')
        .fontWeight(FontWeight.Medium)
        .borderRadius(8)
        .enabled(!this.busy)
        .onClick(() => { this.submit(); })

      Text(this.message)
        .fontSize(13)
        .fontColor('#FF7A7A')
        .height(20)
    }
    .width('100%')
    .height('100%')
    .padding({ left: 28, right: 28, top: 80 })
    .backgroundColor('#111111')
    .alignItems(HorizontalAlign.Center)
  }
}
