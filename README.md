# 融界智家 RongOS Home

面向多设备的 Home Assistant 第三方客户端家族与配套自定义集成：电视、电脑、鸿蒙设备、无桌面主机各自独立建模，
本地接入，不依赖 mobile_app、不依赖 MQTT、不经过第三方云。

## 仓库布局

| 路径 | 说明 |
| --- | --- |
| `custom_components/rongos_device/` | HA 自定义集成：webhook 上报、自动登记配对、传感器与命令按钮 |
| `custom_components/rongos_device/protocol/` | 内联协议子包：画像规范化、类型识别、动作白名单、载荷校验（随集成安装，无外部 PyPI 依赖） |
| `tests/` | 协议子包与集成流程 pytest 用例 |
| `brand/rongos_device/` | 品牌图标与 logo（提交 home-assistant/brands 用） |
| `RongOS-HA-TV/` | 电视端（Android TV / 海信 / 小米等）客户端源码 |
| `RongOS-HA-Linux/` | Linux 桌面客户端源码 |
| `RongOS-HA-PC/` | Windows 客户端源码与安装脚本 |
| `RongOS-HA-Harmony/` | 鸿蒙端客户端源码 |
| `RongOS-HA-Headless/` | 无桌面 Linux 主机（NAS / 网关）守护进程源码 |

## 安装集成

### HACS（推荐）

1. HACS → 集成 → 右上角菜单 → 自定义仓库，填入本仓库地址，类别选「集成」；
2. 搜索 **RongOS Device** 下载安装；
3. 重启 Home Assistant；
4. 设置 → 设备与服务 → 添加集成 → 搜索 RongOS Device。

### 手动

把 `custom_components/rongos_device/` 整个目录复制到 HA 配置目录的 `custom_components/` 下，重启即可。
集成协议逻辑已内联在目录内，无需额外安装任何 Python 包。

## 客户端接入

客户端登录页只填服务器地址、用户名、密码：登录成功后自动调用 `/api/rongos/register` 登记设备画像，
集成识别设备类型（电视 / 电脑 / 鸿蒙 / 无桌面主机）并回传 webhookId，全程免手抄密钥。

| 设备类型 | 上报传感器 | 允许命令 |
| --- | --- | --- |
| 电视 tv | CPU / 内存 / 磁盘 / 电量 / 运行时长 / 音量 / 屏幕 / 前台应用 / 在线 | 主页、返回、方向键、确定、音量、静音、电源 |
| 电脑 pc | 同上 | 锁屏、休眠、音量、静音、截图、通知 |
| 鸿蒙 harmony | 同上 | 主页、返回、音量、静音、通知 |
| 无桌面主机 server | 同上 | 通知、心跳、重连（不暴露系统级操作） |

## 开发

```bash
pytest tests -q   # 跑测试
ruff check .     # lint
```

CI 工作流：`.github/workflows/` 下 `hassfest.yml`（官方清单校验）、`hacs.yml`（HACS 收录校验）、`tests.yml`（测试 + lint）。

## 免责声明

本项目为第三方作品，与 Home Assistant / Open Home Foundation 无隶属关系。公开发布前请将名称、图标替换为自有品牌；
商标授权事宜请联系官方。
