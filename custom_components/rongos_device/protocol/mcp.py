"""RongOS MCP 协议核心（纯 JSON-RPC 2.0，不依赖 Home Assistant 运行时）。

标准 Model Context Protocol 工具接入：独立进程经 stdio 与外部 AI/Agent
通信，握手、工具发现与调用均按 MCP JSON-RPC 2.0 规范实现。

本模块只负责：
* 方法路由（initialize / notifications/initialized / tools/list / tools/call / ping）；
* 工具定义与入参 JSON Schema、必填校验；
* 响应 / 错误码装配。

真正访问 HA 的 HTTP 调用在集成侧 ``mcp_server.py`` 适配器里完成，协议层
通过注入的 ``backend`` 对象执行工具，便于单测与离线校验。
"""

from __future__ import annotations

import json
from typing import Any, Callable

#: 协商使用的 MCP 协议版本（向后兼容后续版本号）
PROTOCOL_VERSION = "2024-11-05"
SERVER_NAME = "rongos-mcp"
SERVER_VERSION = "1.0.0"

#: JSON-RPC 2.0 标准错误码
PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603

#: 工具执行失败（工具层可识别的业务错误）对外用的错误码
TOOL_EXECUTION_ERROR = -32001


def _schema(properties: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": True,
    }


#: 工具清单：名称 / 说明 / 入参 Schema / 必填项。
#: 工具经 HA REST 编排已有 rongos_device / rongos_link 服务与视图，不新建后端。
TOOL_SPECS: dict[str, dict[str, Any]] = {
    "rongos_list_devices": {
        "description": "列出已接入本 HA 实例的 RongOS 设备（手机 / 电视 / 平板 / 电脑等）及其在线状态、传感器与可用动作。",
        "schema": _schema({}, []),
        "required": [],
    },
    "rongos_get_states": {
        "description": "读取 HA 实体当前状态；可按域（domain）过滤或指定单个 entity_id，返回状态、属性与最近变更时间。",
        "schema": _schema(
            {
                "entity_id": {"type": "string", "description": "精确读取某实体的 entity_id；为空则返回全部。"},
                "domain": {"type": "string", "description": "按设备域过滤，如 light / switch / climate / media_player。"},
            },
            [],
        ),
        "required": [],
    },
    "rongos_send_command": {
        "description": "向指定 RongOS 设备下发一条受控命令（仅白名单内动作），用于自动化 / 脚本编排。",
        "schema": _schema(
            {
                "device_id": {"type": "string", "description": "目标 RongOS 设备 id。"},
                "action": {"type": "string", "description": "白名单内动作，如 volume_up / play_url / media_play / lock。"},
                "data": {"type": "object", "description": "可选附加参数（音量、曲目链接、坐标等）。"},
            },
            ["device_id", "action"],
        ),
        "required": ["device_id", "action"],
    },
    "rongos_notify": {
        "description": "向指定 RongOS 设备发送一条系统通知（通知栏 / 对端提醒）。",
        "schema": _schema(
            {
                "device_id": {"type": "string", "description": "目标 RongOS 设备 id。"},
                "title": {"type": "string", "description": "通知标题，缺省为「融界通知」。"},
                "message": {"type": "string", "description": "通知正文。"},
            },
            ["device_id", "message"],
        ),
        "required": ["device_id", "message"],
    },
    "rongos_list_link_peers": {
        "description": "列出 RongOS Link 互联对端目录：在线状态、设备类型、占用会话与角色。",
        "schema": _schema({}, []),
        "required": [],
    },
    "rongos_link_notify": {
        "description": "跨端提醒：把来电或新消息上报给其他在线 RongOS 设备弹窗提醒（仅提醒级，不在此端接听通话或收发消息）。",
        "schema": _schema(
            {
                "source_id": {"type": "string", "description": "来源设备 id。"},
                "kind": {"type": "string", "enum": ["call", "message"], "description": "提醒类型：来电或消息。"},
                "from": {"type": "string", "description": "来电人 / 发送方，可空。"},
                "body": {"type": "string", "description": "消息正文 / 来电备注，可空。"},
                "target_id": {"type": "string", "description": "定向目标设备 id；为空则广播给除来源外的在线对端。"},
            },
            ["source_id", "kind"],
        ),
        "required": ["source_id", "kind"],
    },
}


def tool_definitions() -> list[dict[str, Any]]:
    """按 MCP ``tools/list`` 形态返回工具清单。"""
    return [
        {
            "name": name,
            "description": spec["description"],
            "inputSchema": spec["schema"],
        }
        for name, spec in TOOL_SPECS.items()
    ]


def missing_params(tool_name: str, arguments: dict[str, Any]) -> list[str]:
    """返回缺失的必填参数名；入参为空串也计入。"""
    spec = TOOL_SPECS.get(tool_name)
    if spec is None:
        return []
    missing: list[str] = []
    for key in spec["required"]:
        value = arguments.get(key)
        if value is None or (isinstance(value, str) and not value.strip()):
            missing.append(key)
    return missing


def _json_rpc(id_: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": id_, "result": result}


def _json_rpc_error(id_: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": id_, "error": {"code": code, "message": message}}


def _text_content(payload: Any) -> dict[str, Any]:
    return {
        "content": [
            {"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=2)}
        ],
        "isError": False,
    }


class McpError(Exception):
    """工具执行期可识别错误；由分发器转成 -32001 响应。"""

    def __init__(self, message: str, code: int = TOOL_EXECUTION_ERROR) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def dispatch(
    message: dict[str, Any],
    backend: dict[str, Callable[[dict[str, Any]], Any]],
) -> dict[str, Any] | None:
    """处理一条 JSON-RPC 请求；通知（无 id）返回 ``None``，不写响应。

    :param message: 解析后的 JSON-RPC 消息字典
    :param backend: 工具名 -> 可调用，入参为 arguments 字典，返回可 JSON 序列化结果
    """
    if not isinstance(message, dict):
        return _json_rpc_error(None, INVALID_REQUEST, "request must be a JSON object")

    id_ = message.get("id")
    method = str(message.get("method") or "")
    params = message.get("params", {})
    if not isinstance(params, dict):
        params = {}
    arguments = params.get("arguments")
    if arguments is None:
        arguments = params
    if not isinstance(arguments, dict):
        arguments = {}

    # 通知没有 id：按 MCP 规范不回响应。
    if id_ is None:
        return None

    if method == "initialize":
        return _json_rpc(
            id_,
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        )

    if method == "notifications/initialized":
        return None

    if method == "ping":
        return _json_rpc(id_, {})

    if method == "tools/list":
        return _json_rpc(id_, {"tools": tool_definitions()})

    if method == "tools/call":
        return _handle_tool_call(id_, message, backend)

    return _json_rpc_error(id_, METHOD_NOT_FOUND, f"unknown method: {method}")


def _handle_tool_call(
    id_: Any,
    message: dict[str, Any],
    backend: dict[str, Callable[[dict[str, Any]], Any]],
) -> dict[str, Any]:
    params = message.get("params", {}) if isinstance(message.get("params"), dict) else {}
    tool_name = str(params.get("name") or "")
    arguments = params.get("arguments", {})
    if not isinstance(arguments, dict):
        arguments = {}

    if tool_name not in TOOL_SPECS:
        return _json_rpc_error(id_, METHOD_NOT_FOUND, f"unknown tool: {tool_name}")

    missing = missing_params(tool_name, arguments)
    if missing:
        return _json_rpc_error(
            id_, INVALID_PARAMS, f"missing required params: {', '.join(missing)}"
        )

    handler = backend.get(tool_name)
    if handler is None:
        return _json_rpc_error(id_, INTERNAL_ERROR, f"tool backend not wired: {tool_name}")

    try:
        result = handler(arguments)
        return _json_rpc(id_, _text_content(result))
    except McpError as err:
        return _json_rpc(
            id_,
            {
                "content": [
                    {"type": "text", "text": json.dumps({"isError": True, "message": err.message}, ensure_ascii=False)}
                ],
                "isError": True,
            },
        )
    except Exception as err:  # noqa: BLE001 - 协议层兜底为内部错误，不外泄堆栈
        return _json_rpc_error(id_, INTERNAL_ERROR, f"tool failed: {err}")
