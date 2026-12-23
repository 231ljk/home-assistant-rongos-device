import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';

const TAG: string = 'RongOS.HA';

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    hilog.info(0x0000, TAG, 'Home Assistant 鸿蒙客户端启动');
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/LoginPage', (err) => {
      if (err.code) {
        hilog.error(0x0000, TAG, '加载首页失败 %{public}s', JSON.stringify(err));
        return;
      }
      // 家庭中枢类设备：全屏、常亮，当作墙上面板用
      const win = windowStage.getMainWindowSync();
      win.setWindowLayoutFullScreen(true).catch(() => {});
      win.setWindowKeepScreenOn(true).catch(() => {});
    });
  }

  onBackground(): void {
    // 面板类应用退到后台不销毁，回来还是原来的页面
  }
}
