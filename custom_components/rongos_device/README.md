# RongOS Device · Home Assistant 设备接入集成

[![HA Version](https://img.shields.io/badge/Home%20Assistant-2026.11%2B-blue?logo=home-assistant)](https://www.home-assistant.io/)
[![HACS](https://img.shields.io/badge/HACS-Custom-orange.svg)](https://hacs.xyz/)
[![Python](https://img.shields.io/badge/Python-3.10%2B-green.svg)](https://www.python.org/)
[![License](https://img.shields.io/badge/License-MIT-lightgrey.svg)](LICENSE)
[![Status](https://img.shields.io/badge/Status-Beta-yellow.svg)](#roadmap)

> 面向 **RongOS（融界 OS）自有客户端** 的本地 Home Assistant 接入集成：电视、电脑、鸿蒙设备、无桌面主机各自作为独立设备接入，上报传感器状态，接收 HA 下发的控制命令。
> 不走官方 `mobile_app`、不依赖 MQTT、不依赖任何外部云服务。

---

## 免责声明

本项目为**第三方自定义集成**，与 Home Assistant、Open Home Foundation 无任何隶属或背书关系。
名称、图标在正式公开发布前请替换为自有品牌；文中出现的 Home Assistant 名称与标识归其各自权利人所有。

---

## 为什么不用 mobile_app

`mobile_app` 是官方 App 的注册通道，设备类型、能力集都由它定义，无法为电视 / 电脑 / 鸿蒙 / 无桌面主机分别建模。
本集成自定义一套接入模型：**谁上报、上报什么、能接收哪些命令**，全部在集成内集中定义，新增设备类型只需补充对应动作表。

## 特性

- **每台设备独立建档**：同一 `device_id` 反复上报只更新状态，不会重复建设备；重装后标识不变即为同一台。
- **纯本地链路**：客户端直连你自己的 HA 实例，集成通过 webhook 接收上报、通过 HA 事件下发命令，不经过自建后端或第三方云。
- **类型自动识别**：客户端自报类型优先；缺失或非法时按 OS / 型号 / 是否有显示器兜底推断（电视 / 电脑 / 鸿蒙 / 无桌面主机）。
- **命令动作白名单**：不在该设备类型动作表内的命令，在集成侧直接拦截，不下发；不开放任意 shell、系统重启、修改系统设置等高危动作。
- **协议内联、离线可装**：画像识别、动作白名单、载荷校验等逻辑随集成目录一起分发，不依赖外部 PyPI 包，HA 离线加载即可导入。
- **设备画像持久化**：已知设备骨架落盘到 HA storage，HA 重启或设备离线后实体保留为「不可用」而不是被卸载，不会在注册表残留孤儿条目；设备重新上线后自动恢复为在线状态。
- **权限按需**：客户端侧默认只取最小权限，麦克风、应用列表、截图等能力由用户在客户端内逐项授权后再使用。

## 设备类型与允许动作

| 类型 | 标识 | 允许动作 |
| --- | --- | --- |
| 电视 | `tv` | 主页、返回、上、下、左、右、确定、菜单、最近任务、音量+、音量-、静音、设置音量、电源、打开应用、安装应用、卸载应用、截图、通知 |
| 电脑 | `pc` | 锁屏、休眠、音量+、音量-、静音、截图、通知 |
| 鸿蒙设备 | `harmony` | 主页、返回、音量+、音量-、静音、通知 |
| 无桌面主机 | `server` | 通知、心跳、重连 |

> 安装 / 卸载应用只能拉起系统安装 / 卸载界面，最终确认在设备上完成；普通第三方应用没有静默安装卸载权限。

## 上报的传感器

每台设备按实际上报内容生成对应传感器实体，当前内置元数据：

| 键 | 名称 | 单位 / 设备类 |
| --- | --- | --- |
| `cpu` | CPU | % |
| `memory` | 内存 | % |
| `disk` | 磁盘 | % |
| `battery` | 电池 | % · battery |
| `uptime` | 已运行 | h · duration |
| `online` | 在线 | 状态 |
| `volume` | 音量 | % |
| `screen` | 屏幕 | 状态 |
| `app` | 前台应用 | 状态 |
| `apps` | 已装应用 | 个（包名列表在实体属性 `packages` 中） |
| `ip` | IP | 状态 |

## 安装

### 方式一：HACS（自定义仓库）

1. HACS → 右上角菜单 → **Custom repositories**；
2. 添加本仓库地址，类型选 **Integration**；
3. 安装后重启 Home Assistant。

### 方式二：手动安装

1. 将 `custom_components/rongos_device/` 整个目录复制到 HA 配置目录下的 `custom_components/`：

   ```
   <你的 HA 配置目录>/custom_components/rongos_device/
   ```

   - **Docker**：对应 HA 配置目录的挂载卷下的 `custom_components/`；
   - **HAOS**：用 Samba / File Editor 插件上传；
   - **core 原生**：在 `~/.homeassistant/custom_components/` 下放置。
2. 重启 Home Assistant。

### 方式三：通过容器命令（Docker）

```bash
docker cp ./rongos_device homeassistant:/config/custom_components/rongos_device
docker restart homeassistant
```

## 配置

1. **设置 → 设备与服务 → 添加集成**，搜索 **RongOS Device**；
2. 进入流程即自动分配本机接入密钥（webhook id），**无需填写任何表单**，确认后条目自动创建；
3. 保存后集成卡片上可看到完整上报地址：

   ```
   http://<你的HA>:8123/api/webhook/rongos_xxxxxxxx
   ```

### 客户端自动配对

客户端在登录页只填 **HA 地址、用户名、密码**。登录成功后自动调用 `/api/rongos/register` 登记设备画像，集成识别设备类型并把 webhook id 回写给客户端，全程无需手抄密钥，也不需要在 HA 侧做二次验证。

> 未安装本集成时，客户端会降级为裸传感器模式，不影响登录使用。

## 命令下发（HA → 设备）

两种触发方式效果一致，客户端在长连接中等待 `rongos_command` 事件。

### 1. 按钮实体

集成按设备类型自动生成按钮实体，仪表盘直接放置按钮卡片即可。

### 2. 服务调用

需要带参数时使用服务 `rongos_device.send_command`：

```yaml
service: rongos_device.send_command
data:
  device_id: rongos-1a2b3c4d5e6f
  action: notify
  data:
    title: 门铃响了
    message: 门口有人
```

电视端带参数命令：

| action | data 参数 | 说明 |
| --- | --- | --- |
| `launch_app` | `package` | 按包名打开已安装应用 |
| `install_app` | `apk_url` | 下载 APK 后拉起系统安装器，由人在设备上确认 |
| `uninstall_app` | `package` | 拉起系统卸载界面，按包名卸载 |
| `set_volume` | `level` | 音量 0–100 |
| `menu` / `recent` | — | 菜单键 / 最近任务 |
| `screenshot` | — | 截图（需屏幕录制授权，未授权时客户端提示） |

命令事件结构：

```json
{
  "target": "客厅电视",
  "device_id": "rongos-...",
  "action": "lock",
  "device_type": "pc"
}
```

客户端按 `device_id` 或 `target` 匹配自身，不匹配的命令直接忽略，多台设备之间不会误触发。

## 安全与权限边界

- webhook 密钥由集成自动生成（`rongos_` 前缀 + 24 位随机串），是上报通道的唯一凭证；泄露后在集成里删除重建即可；
- 集成只接收 POST，只写入 `rongos_device` 自己的实体，不触碰其他域；
- 命令按设备类型走白名单，不在动作表内的 action 在集成侧拦截、不下发；
- 电视端安装 / 卸载只调系统界面，不执行任意 shell；系统重启、修改系统设置等高危动作不开放；
- 麦克风、应用列表、截图等敏感能力由客户端侧按需授权，拒绝授权只降级对应功能，不影响其余功能。

## 目录结构

```
rongos_device/
├── __init__.py        # webhook 注册、自动登记路由、命令服务
├── config_flow.py     # 配置流程：零表单，自动分配接入密钥
├── const.py           # 实体元数据、全局事件常量，动作表由协议子包再导出
├── button.py          # 命令按钮平台
├── sensor.py          # 上报传感器平台（含增量传感器补建）
├── protocol/          # 内联协议子包：画像、类型识别、动作白名单、载荷校验
├── services.yaml      # send_command 服务的字段描述
├── manifest.json      # 集成清单（依赖、iot_class、负责人）
└── strings.json       # 流程与服务文案
```

协议子包为纯 Python、无第三方依赖，各平台客户端与集成层共用同一套规则；单独发 PyPI 时可再从 `library/rongos_protocol/` 抽取。

## 开发与测试

```bash
# 跑测试 + lint（开发依赖：pytest、ruff）
pytest tests -q
ruff check .
```

测试覆盖：类型识别兜底、画像合并与传感器留存、命令校验、动作白名单一致性、webhook / 自动登记两条入口的合并与派发一致性。

## Roadmap

- [x] `config_flow` 配置流程
- [x] 内联协议子包（不把业务逻辑写进集成）
- [x] 类型注解 + 测试 + lint 工作流
- [x] 设备 / 动作 / 传感器元数据集中定义
- [x] 多设备类型建模（电视 / 电脑 / 鸿蒙 / 无桌面主机）
- [ ] 更多品牌设备适配与传感器类型扩展
- [ ] 设备改名、按设备已有传感器能力自适应控制
- [ ] 权限分级面板（最小权限默认开启，用户逐项放开）
- [ ] 进入 HACS 目录（正式 Release 后提目录 PR）
- [ ] 进入 Home Assistant core（需真实用户群、独立 PyPI 发布、达到 Bronze 质量等级，见官方贡献指南）

## 贡献

欢迎 Issue 与 PR。提交前请确认测试与 lint 通过，并遵循现有动作白名单与权限边界约定。

## License

[MIT](LICENSE)
