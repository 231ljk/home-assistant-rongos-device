# RongOS Device —— Home Assistant 自定义集成

[![Hassfest](https://github.com/231ljk/home-assistant-rongos-device/actions/workflows/hassfest.yml/badge.svg)](https://github.com/231ljk/home-assistant-rongos-device/actions/workflows/hassfest.yml)
[![HACS](https://github.com/231ljk/home-assistant-rongos-device/actions/workflows/hacs.yml/badge.svg)](https://github.com/231ljk/home-assistant-rongos-device/actions/workflows/hacs.yml)
[![Tests](https://github.com/231ljk/home-assistant-rongos-device/actions/workflows/tests.yml/badge.svg)](https://github.com/231ljk/home-assistant-rongos-device/actions/workflows/tests.yml)

给电视、电脑、鸿蒙设备、无桌面主机用的接入集成。**每台设备是一个独立的 device**，不挤在 mobile_app 里。
不需要 MQTT、不需要云、不需要改 HA 核心。

> **免责声明**：本项目为第三方自定义集成，与 Home Assistant / Open Home Foundation 无隶属关系。
> 名称与图标在公开发布前需替换为自有品牌，商标授权请联系官方。

## 安装

1. 把 `custom_components/rongos_device/` 整个目录拷到 HA 配置目录下的 `custom_components/`：
   ```
   /config/custom_components/rongos_device/
   ```
   （Home Assistant OS 用 Samba / File Editor 插件上传，或者 `docker cp` 进去）
2. 重启 Home Assistant。
3. 设置 → 设备与服务 → 添加集成 → 搜 **RongOS Device** → 提交。
   弹窗里「接入密钥」留空会自动生成，生成后到集成卡片里能看到完整地址：
   ```
   http://<你的HA>:8123/api/webhook/rongos_xxxxxxxx
   ```
4. 客户端登录页**只填服务器地址、用户名、密码**即可：登录成功后客户端会调用
   `/api/rongos/register` 自动登记设备画像，集成识别设备类型（电视 / 电脑 / 鸿蒙 / 无桌面主机），
   并把 webhookId 回写给客户端，全程不用手抄密钥。登录页的「设备接入密钥」仅作高级覆盖，留空即可。

### 离线依赖说明（PyPI 发布前）

集成依赖协议库 `rongos-protocol`。包发布到 PyPI 之前，在 HA 运行环境里手动安装：

```bash
pip install rongos_protocol-0.1.0-py3-none-any.whl   # 随包附带的 wheel
# 或从源码：pip install -e library
```

Docker / HAOS 环境可把 wheel 挂进容器后执行，或在 `config/deps` 下放置后由 HA 安装。

## 自动配对接口（POST /api/rongos/register，需 Bearer access_token）

客户端登录拿到 token 后登记一次，集成返回 `webhook_id` 与该类型允许的动作集：

```json
{
  "device_id": "rongos-1a2b3c4d5e6f",
  "name": "客厅电视",
  "type": "tv",
  "manufacturer": "Hisense",
  "model": "Android TV · HZ55",
  "sw_version": "2026.1.5",
  "os": "android",
  "arch": "arm64",
  "ip": "192.168.1.20",
  "has_display": true,
  "app_version": "2026.1.5",
  "ts": "2026-12-23T08:00:00Z"
}
```

类型识别：客户端自报的 `type` 优先；为空或非法时按画像（OS / 型号 / 有无显示器）推断兜底。
未安装本集成时客户端会降级为裸传感器模式，不影响登录使用。

## 上报协议（POST 到上面的 webhook）

```json
{
  "device_id": "rongos-1a2b3c4d5e6f",
  "name": "客厅电视",
  "type": "tv",
  "manufacturer": "Hisense",
  "model": "Android TV · HZ55",
  "sw_version": "2026.1.2",
  "ts": "2026-12-22T08:00:00Z",
  "sensors": {
    "cpu":   { "value": 12.5, "unit": "%" },
    "memory":{ "value": 43.0, "unit": "%" },
    "disk":  { "value": 61.0, "unit": "%" },
    "battery": { "value": 88, "unit": "%" },
    "uptime": { "value": 12.5, "unit": "h" },
    "volume": { "value": 30, "unit": "%" },
    "screen":{ "value": "on" },
    "app":   { "value": "Home Assistant" },
    "online":{ "value": "online" }
  }
}
```

同一 `device_id` 反复上报只会更新状态，不会重复建设备。漏报 90 秒内集成不会判离线，
超过之后 `online` 会被置为 `offline`（由客户端自己写，集成不猜）。

## 命令（HA → 设备）

两种触发方式，效果一样，客户端都在长连接里等 `rongos_command` 事件：

1. **按钮实体**：集成会按设备类型自动生成按钮，电视是主页/返回/上下左右/确定/音量/静音/电源，
   电脑是锁屏/休眠/音量/静音/截图/通知，鸿蒙是主页/返回/音量/静音/通知，
   无桌面主机（server / NAS / 网关）是通知/心跳/重连。仪表盘直接放按钮卡即可。
2. **服务调用**（要带参数时用这个）：
   ```yaml
   service: rongos_device.send_command
   data:
     device_id: rongos-1a2b3c4d5e6f
     action: notify
     data:
       title: 门铃响了
       message: 门口有人
   ```

事件结构：

```json
{ "target": "客厅电视", "device_id": "rongos-...", "action": "lock", "device_type": "pc" }
```

客户端按 `device_id` 或 `target` 匹配自己，别的设备发来的命令直接忽略，
所以家里几台机器不会互相误触发。

## 实体

每台设备生成：

- `sensor.<设备>_cpu / _memory / _disk / _battery / _uptime / _volume / _screen / _app / _online`
- `button.<设备>_<动作>`
- 一个 device 条目：厂商、型号、软件版本都来自上报字段，HA 的设备页能看到。

## 为什么不用 mobile_app

mobile_app 是官方 App 的注册通道，设备类型、能力集都是它说了算，没法给电视/电脑/鸿蒙分别建模。
这个集成是自己定义 schema：谁上报、上报什么、能接什么命令，全在 `const.py` 的
`DEVICE_ACTIONS` / `SENSOR_META` 里，加设备类型就是加两行。

## 安全

- webhook 密钥是唯一凭证，长度 24 位随机串，泄露了就在集成里删掉重建；
- 集成只接受 POST，只写入 `rongos_device` 自己的实体，不碰其它域；
- 客户端侧默认只放开锁屏、休眠、音量、静音、截图、通知、切页面，
  执行任意程序必须在客户端 `agent-config.json` 里手写白名单。

## 目录结构

```
rongos_device/
├── __init__.py        # webhook 注册、自动登记路由、命令服务
├── config_flow.py     # 配置流程（生成/填写接入密钥）
├── const.py           # 实体元数据，动作表由协议库再导出
├── button.py          # 命令按钮平台
├── sensor.py          # 上报传感器平台
├── manifest.json       # 集成清单（依赖、iot_class、负责人）
└── strings.json       # 流程文案
```

设备画像、类型识别、动作白名单与载荷校验抽到独立协议库
[`rongos-protocol`](../../../library)，纯 Python、无第三方依赖，可单独发 PyPI，
各平台客户端与集成层共用同一套规则。

## 开发与测试

```bash
# 安装协议库（可编辑模式）
pip install -e library

# 跑测试 + lint
pytest tests -q
ruff check .
```

测试覆盖：类型识别兜底、画像合并与传感器留存、命令校验、动作白名单一致性、
webhook/自动登记两条入口的合并与派发一致性。

## 收录进度对照

- [x] `config_flow` 配置流程
- [x] 独立协议库（不把业务逻辑写进集成）
- [x] 类型注解 + 测试 + lint 工作流
- [x] 设备/动作/传感器元数据集中定义
- [ ] 进入 HACS 目录（发布正式 Release 后提目录 PR）
- [ ] 进入 Home Assistant core（需真实用户群、独立 PyPI 发布、Bronze 质量等级，见官方贡献指南）
