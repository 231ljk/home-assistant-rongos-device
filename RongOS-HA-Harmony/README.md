# Home Assistant 鸿蒙客户端（ArkTS）

给 HarmonyOS NEXT 用的原生客户端。界面直接跑官方 HA 前端（不做二次换皮），
登录方式与手机版一致：服务器地址 + 用户名 + 密码；另有一个可选的「设备接入密钥」，
填上之后这台设备会通过 **RongOS 设备** 自定义集成在 HA 里成为一个独立设备（不是 mobile_app）。

## 目录结构

```
RongOS-HA-Harmony/
├── AppScope/app.json5                应用级信息（bundleName、版本、图标）
├── build-profile.json5               工程构建配置（HarmonyOS 5.0.0 / API 12）
├── hvigorfile.ts, oh-package.json5
└── entry/
    ├── build-profile.json5, hvigorfile.ts, oh-package.json5
    └── src/main/
        ├── module.json5              权限、设备类型（tv / tablet / 2in1 / phone）、首页
        ├── resources/base/
        │   ├── element/{string,color}.json
        │   ├── media/app_icon.png    官方蓝房子图标
        │   └── profile/main_pages.json
        └── ets/
            ├── entryability/EntryAbility.ets   启动、全屏、常亮
            ├── common/HaClient.ets             登录流程 / token 刷新 / 本地持久化
            ├── common/DeviceReporter.ets       每 30 秒向自定义集成上报状态
            └── pages/{LoginPage,WebPage}.ets   登录页 / 全屏面板
```

## 怎么编译

1. 安装 DevEco Studio 5.0（或更高），装 HarmonyOS SDK API 12。
2. DevEco → Open → 选这个 `RongOS-HA-Harmony` 目录。
3. 首次打开会提示同步：`Sync Now`（hvigor 会拉依赖，需联网）。
4. 配置签名：File → Project Structure → Signing Configs → 勾选 Automatically generate signature（需登录华为账号）。
5. 运行到设备/模拟器：`Run 'entry'`。打安装包：Build → Build Hap(s)/APP(s) → 产物在
   `entry/build/default/outputs/default/entry-default-signed.hap`。

命令行也可以（装了 hvigor 的环境）：

```bash
hvigorw assembleHap --mode module -p product=default -p buildMode=release
```

## 已经实现的

- 原生登录：`/auth/login_flow` → `/auth/token`，与官方 App 同一套流程；
- token 持久化（`preferences`），重开免登录，过期自动 refresh；
- 全屏 + 屏幕常亮，电视/平板/2in1 都能当墙上面板；
- 启动即注入 `hassTokens` 到 localStorage，直接进已登录的 HA；
- 每 30 秒向 `RongOS 设备` 集成上报：电量、音量、屏幕状态、在线状态；
- 语音入口：一键跳到 HA 自带 Assist（识别与应答都在服务端，鸿蒙端不做本地语音）。

## 没做的（说清楚，别以为是 bug）

- 系统级 TTS 播报：Assist 的回复目前由网页播放，鸿蒙端没有接管音频焦点；
- 后台常驻麦克风唤醒词：HarmonyOS 对后台麦克风限制很严，需要单独申请长时任务权限，
  当前版本用按钮触发，避免一上架就被拒；
- 开机自启：HarmonyOS 不允许第三方应用抢开机，只能引导用户把它设成默认桌面/加到桌面卡片。

## 和电视端、电脑端的关系

三端各自独立，互不依赖，都通过同一个 `RongOS 设备` 集成接入 HA：

| 端 | 接入方式 | device type |
|---|---|---|
| 电视 | 客户端内上报（mobile_app 仍保留用于通知/传感器） | `tv` |
| 电脑（Linux/Windows） | webhook → RongOS 设备集成 | `pc` |
| 鸿蒙 | webhook → RongOS 设备集成 | `harmony` |

集成会按 `device_id` 区分设备，同一台机器重装不会变成新设备。
