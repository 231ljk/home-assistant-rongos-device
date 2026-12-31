#!/usr/bin/env python3
"""RongOS MCP Server —— 独立标准 MCP（JSON-RPC 2.0, stdio）工具接入进程。

外部 AI / Agent 经标准输入输出与本进程通信，工具经 Home Assistant REST API
编排已有的 ``rongos_device`` / ``rongos_link`` 服务与视图，本进程不新建后端、
不依赖第三方 Python 包（仅标准库）。

环境变量
--------
* ``HA_BASE_URL`` : HA 实例地址，如 ``http://192.168.1.10:8123``（必填）。
* ``HA_TOKEN``    : HA 长访问令牌（Long-Lived Access Token，必填）。
* ``HA_TIMEOUT``  : 单次请求超时秒数，默认 10。

启动示例（Agent 按 MCP stdio 拉起）::

    HA_BASE_URL=http://192.168.1.10:8123 \
    HA_TOKEN=xxxx \
    python3 mcp_server.py

工具清单见 ``protocol.mcp.tool_definitions()``；协议握手 / 发现 / 调用全部
在 ``protocol.mcp.dispatch`` 内实现，本文件只做 HA HTTP 适配与进程主循环。
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from typing import Any, Callable

# 允许以脚本方式直接运行：把自身所在目录加入路径，导入内联 protocol 子包。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from protocol.actions import (  # noqa: E402
    ACTION_LABELS,
    ALLOWED_ACTIONS,
    DEVICE_TYPE_LABELS,
)
from protocol.mcp import McpError, dispatch  # noqa: E402

SERVICE_DOMAIN = "rongos_device"
LINK_DOMAIN = "rongos_link"
DEFAULT_TIMEOUT = 10


class HaRest:
    """对 HA REST 的轻量适配；仅标准库，失败统一抛 McpError。"""

    def __init__(self, base_url: str, token: str, timeout: float) -> None:
        self._base = base_url.rstrip("/")
        self._token = token
        self._timeout = timeout

    def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        if not self._base or not self._token:
            raise McpError("HA_BASE_URL / HA_TOKEN 未配置")
        url = f"{self._base}{path}"
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Authorization", f"Bearer {self._token}")
        req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=self._timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")[:300]
            raise McpError(f"HA {method} {path} 返回 {err.code}: {detail}") from err
        except urllib.error.URLError as err:
            raise McpError(f"无法连接 HA：{err.reason}") from err

    # ---- 工具实现 ----

    def list_devices(self, _: dict[str, Any]) -> dict[str, Any]:
        states = self._request("GET", "/api/states") or []
        devices: dict[str, dict[str, Any]] = {}
        for ent in states:
            attrs = ent.get("attributes", {}) or {}
            device_id = attrs.get("rongos_device_id")
            if not device_id:
                continue
            entry = devices.setdefault(
                device_id,
                {
                    "device_id": device_id,
                    "name": attrs.get("friendly_name") or device_id,
                    "type": attrs.get("device_type") or "server",
                    "online": False,
                    "sensors": {},
                    "actions": [],
                },
            )
            entity_id = ent.get("entity_id", "")
            suffix = entity_id.split("_", 2)[-1] if entity_id.count("_") >= 2 else entity_id
            state = ent.get("state")
            if state not in (None, "unknown", "unavailable", ""):
                entry["sensors"][suffix] = state
            if ent.get("entity_id", "").startswith("button."):
                action = attrs.get("rongos_action") or suffix
                if action and action not in entry["actions"]:
                    entry["actions"].append(action)
            if ent.get("state") == "on":
                entry["online"] = True

        for entry in devices.values():
            entry["type_label"] = DEVICE_TYPE_LABELS.get(entry["type"], entry["type"])
            entry["action_labels"] = [
                ACTION_LABELS.get(a, a) for a in entry["actions"]
            ]
        return {"devices": list(devices.values())}

    def get_states(self, args: dict[str, Any]) -> dict[str, Any]:
        states = self._request("GET", "/api/states") or []
        entity_id = str(args.get("entity_id") or "").strip()
        domain = str(args.get("domain") or "").strip()
        result: list[dict[str, Any]] = []
        for ent in states:
            eid = ent.get("entity_id", "")
            if entity_id and eid != entity_id:
                continue
            if domain and not eid.startswith(domain + "."):
                continue
            attrs = ent.get("attributes", {}) or {}
            result.append(
                {
                    "entity_id": eid,
                    "name": attrs.get("friendly_name") or eid,
                    "state": ent.get("state"),
                    "attributes": attrs,
                    "last_changed": ent.get("last_changed"),
                }
            )
        return {"states": result}

    def send_command(self, args: dict[str, Any]) -> dict[str, Any]:
        device_id = str(args["device_id"]).strip()
        action = str(args["action"]).strip()
        if action not in ALLOWED_ACTIONS:
            raise McpError(f"动作不在白名单内：{action}")
        body: dict[str, Any] = {
            "device_id": device_id,
            "action": action,
            "data": args.get("data") or {},
        }
        self._request("POST", f"/api/services/{SERVICE_DOMAIN}/send_command", body)
        return {"ok": True, "device_id": device_id, "action": action}

    def notify(self, args: dict[str, Any]) -> dict[str, Any]:
        body: dict[str, Any] = {
            "device_id": str(args["device_id"]).strip(),
            "title": str(args.get("title") or "融界通知"),
            "message": str(args["message"]),
        }
        self._request("POST", f"/api/services/{SERVICE_DOMAIN}/notify", body)
        return {"ok": True, "device_id": body["device_id"]}

    def list_link_peers(self, _: dict[str, Any]) -> dict[str, Any]:
        data = self._request("GET", "/api/rongos/link/peers") or {}
        return {"peers": data.get("peers", [])}

    def link_notify(self, args: dict[str, Any]) -> dict[str, Any]:
        body: dict[str, Any] = {
            "source_id": str(args["source_id"]).strip(),
            "kind": str(args["kind"]).strip(),
            "from": str(args.get("from") or ""),
            "body": str(args.get("body") or ""),
        }
        target = str(args.get("target_id") or "").strip()
        if target:
            body["target_id"] = target
        self._request("POST", "/api/rongos/link/notify", body)
        return {"ok": True, "kind": body["kind"], "broadcast": not target}


def build_backend(ha: HaRest) -> dict[str, Callable[[dict[str, Any]], Any]]:
    return {
        "rongos_list_devices": ha.list_devices,
        "rongos_get_states": ha.get_states,
        "rongos_send_command": ha.send_command,
        "rongos_notify": ha.notify,
        "rongos_list_link_peers": ha.list_link_peers,
        "rongos_link_notify": ha.link_notify,
    }


def main() -> None:
    base = os.environ.get("HA_BASE_URL", "")
    token = os.environ.get("HA_TOKEN", "")
    timeout = float(os.environ.get("HA_TIMEOUT", DEFAULT_TIMEOUT))
    ha = HaRest(base, token, timeout)
    backend = build_backend(ha)

    for line in sys.stdin:
        text = line.strip()
        if not text:
            continue
        try:
            message = json.loads(text)
        except json.JSONDecodeError:
            sys.stderr.write("mcp: parse error\n")
            continue
        resp = dispatch(message, backend)
        if resp is not None:
            sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
