# RongOS MCP 接入技能（供外部 AI / Agent 使用）

本集成附带一个**标准 MCP（Model Context Protocol, JSON-RPC 2.0, stdio）**
服务进程 `mcp_server.py`，外部 AI 助手 / Agent 可经标准输入输出发现并调用
RongOS 已接入的设备能力，编排已有的 `rongos_device` / `rongos_link` 服务与视图，
不新建后端、不依赖第三方 Python 包（仅标准库）。

## 1. 启动方式

进程由 Agent 按 MCP stdio 方式拉起，通过环境变量注入 HA 连接信息：

| 环境变量 | 说明 | 示例 |
| --- | --- | --- |
| `HA_BASE_URL` | HA 实例地址（必填） | `http://192.168.1.10:8123` |
| `HA_TOKEN` | HA 长访问令牌 Long-Lived Access Token（必填） | `eyJ...` |
| `HA_TIMEOUT` | 单次请求超时秒数（可选，默认 10） | `10` |

示例命令：

```bash
HA_BASE_URL=http://192.168.1.10:8123 \
HA_TOKEN=eyJxxxx \
python3 mcp_server.py
```

> 长访问令牌在 HA「设置 → 个人 → 安全 → 长效访问令牌」中生成。
> 令牌需具备读取实体状态、调用 `rongos_device` / `rongos_link` 服务的权限。

## 2. 协议与方法

进程实现 MCP 标准 JSON-RPC 2.0：

| 方法 | 作用 |
| --- | --- |
| `initialize` | 握手，返回协议版本、能力与服务端信息 |
| `notifications/initialized` | 客户端初始化完成通知（无响应） |
| `tools/list` | 列出全部可用工具与入参 Schema |
| `tools/call` | 调用指定工具，参数置于 `arguments` |
| `ping` | 连通性探测，空响应 |

错误码遵循 JSON-RPC 2.0：`-32601` 方法/工具不存在、`-32602` 参数缺失、
`-32603` 内部错误、`-32001` 工具业务执行失败。

## 3. 工具清单

### `rongos_list_devices`
列出已接入本 HA 实例的 RongOS 设备及在线状态、传感器与可用动作。
无必填参数。

返回：`devices[]`，每项含 `device_id / name / type / type_label / online /
sensors / actions / action_labels`。

### `rongos_get_states`
读取 HA 实体当前状态。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `entity_id` | string | 否 | 精确读取某实体；为空返回全部 |
| `domain` | string | 否 | 按域过滤，如 `light` / `switch` / `climate` / `media_player` |

返回：`states[]`，每项含 `entity_id / name / state / attributes / last_changed`。

### `rongos_send_command`
向指定 RongOS 设备下发受控命令（仅白名单内动作）。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device_id` | string | 是 | 目标 RongOS 设备 id |
| `action` | string | 是 | 白名单动作，如 `volume_up` / `play_url` / `media_play` / `lock` |
| `data` | object | 否 | 附加参数（音量、曲目链接、坐标等） |

### `rongos_notify`
向指定 RongOS 设备发送一条系统通知。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `device_id` | string | 是 | 目标设备 id |
| `title` | string | 否 | 通知标题，缺省「融界通知」 |
| `message` | string | 是 | 通知正文 |

### `rongos_list_link_peers`
列出 RongOS Link 互联对端目录：在线状态、设备类型、占用会话与角色。无必填参数。

### `rongos_link_notify`
跨端提醒：把来电或新消息上报给其他在线 RongOS 设备弹窗提醒（仅提醒级，
不在此端接听通话或收发消息）。

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `source_id` | string | 是 | 来源设备 id |
| `kind` | string | 是 | `call`（来电）或 `message`（消息） |
| `from` | string | 否 | 来电人 / 发送方 |
| `body` | string | 否 | 消息正文 / 来电备注 |
| `target_id` | string | 否 | 定向目标；为空广播给除来源外的在线对端 |

## 4. 调用示例（JSON-RPC）

工具发现：

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }
```

向某设备发命令：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "rongos_send_command",
    "arguments": { "device_id": "tv_living", "action": "volume_up", "data": {} }
  }
}
```

发送通知：

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "rongos_notify",
    "arguments": { "device_id": "phone_1", "title": "回家", "message": "空调已打开" }
  }
}
```

## 5. 边界说明

- 工具只编排既有 HA 服务与视图，不绕过动作白名单；非法动作在适配器层拒绝。
- 跨端提醒仅弹窗提示，真实通话接听 / 短信收发需电话 / 通知监听权限，属后续专项。
- 进程不持有长期会话，每次调用经 HA REST 访问，离线或令牌失效时工具返回业务错误。
