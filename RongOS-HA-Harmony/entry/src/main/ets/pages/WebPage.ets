/**
 * 主界面：全屏 WebView 跑真正的 Home Assistant 前端（界面就是原生 HA，不做二次换皮），
 * 登录态通过注入 localStorage 带进去；底部一个浮动语音按钮直达 Assist。
 */
import router from '@ohos.router';
import web_webview from '@ohos.web.webview';
import common from '@ohos.app.ability.common';
import promptAction from '@ohos.promptAction';
import { HaClient, HassTokens } from '../common/HaClient';
import { DeviceReporter } from '../common/DeviceReporter';

@Entry
@Component
struct WebPage {
  @State ready: boolean = false;
  @State loadError: string = '';
  private controller: web_webview.WebviewController = new web_webview.WebviewController();
  private tokens: HassTokens | null = null;
  private reporter: DeviceReporter | null = null;
  private url: string = '';

  aboutToAppear(): void {
    const ctx = getContext(this) as common.UIAbilityContext;
    HaClient.load(ctx).then(async (tokens: HassTokens | null) => {
      if (!tokens) {
        router.replaceUrl({ url: 'pages/LoginPage' }).catch(() => {});
        return;
      }
      const fresh = await HaClient.refresh(tokens);
      this.tokens = fresh || tokens;
      this.url = this.tokens.hassUrl + '/lovelace/0?kiosk';
      this.ready = true;

      const webhook = await HaClient.loadWebhook(ctx);
      if (webhook) {
        this.reporter = new DeviceReporter(this.tokens, webhook);
        this.reporter.start();
      }
    });
  }

  aboutToDisappear(): void {
    if (this.reporter) {
      this.reporter.stop();
    }
  }

  /** 把 token 写进页面的 localStorage，等价于官方 App 的免登录 */
  injectTokens(): void {
    if (!this.tokens) {
      return;
    }
    const data: string = JSON.stringify({
      access_token: this.tokens.access_token,
      token_type: 'Bearer',
      refresh_token: this.tokens.refresh_token,
      expires_in: this.tokens.expires_in,
      hassUrl: this.tokens.hassUrl,
      clientId: this.tokens.clientId,
      expires: Date.now() + this.tokens.expires_in * 1000
    });
    const script: string = 'window.localStorage.setItem("hassTokens", ' + JSON.stringify(data) + ');true;';
    this.controller.runJavaScript(script).catch(() => {});
  }

  build() {
    Stack({ alignContent: Alignment.BottomEnd }) {
      if (this.ready) {
        Web({ src: this.url, controller: this.controller })
          .javaScriptAccess(true)
          .domStorageAccess(true)
          .fileAccess(false)
          .mixedMode(MixedMode.All)
          .zoomAccess(false)
          .horizontalScrollBarAccess(false)
          .verticalScrollBarAccess(false)
          .onPageEnd(() => {
            this.injectTokens();
            if (this.reporter) {
              this.reporter.setSensor('app', 'Home Assistant');
              this.reporter.setSensor('screen', 'on');
            }
          })
          .onErrorReceive((event) => {
            if (event) {
              this.loadError = '打不开这个地址，检查服务器和网络';
            }
          })
          .width('100%')
          .height('100%')
      } else {
        Column() {
          LoadingProgress().width(48).height(48).color('#41BDF5')
          Text('正在进入面板…').fontSize(14).fontColor('#9B9B9B').margin({ top: 12 })
        }
        .width('100%')
        .height('100%')
        .justifyContent(FlexAlign.Center)
        .backgroundColor('#111111')
      }

      // 语音入口：直接打开 HA 自带的 Assist 页面，识别与应答都在服务端完成
      Button('语音')
        .fontSize(14)
        .height(44)
        .backgroundColor('#41BDF5')
        .fontColor('#06222E')
        .borderRadius(22)
        .margin({ right: 24, bottom: 24 })
        .onClick(() => {
          if (this.tokens) {
            this.controller.loadUrl(this.tokens.hassUrl + '/lovelace/0?conversation=1');
          }
        })
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#111111')
  }
}
