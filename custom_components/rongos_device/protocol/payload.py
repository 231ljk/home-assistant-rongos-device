"""上报/命令载荷的规范化与校验（纯字典操作，不依赖 Home Assistant）。"""

from __future__ import annotations

import time
from typing import Any

from .constants import OFFLINE_AFTER_SECONDS
from .identify import identify_device_type

PROFILE_FIELDS = ("os", "arch", "ip", "app_version", "has_display")


def is_online(device: dict[str, Any]) -> bool:
    """按最近一次心跳时间戳判定在线；超时未上报即离线，实体置不可用。"""
    last = device.get("last_seen")
    if last is None:
        return False
    try:
        return time.time() - float(last) <= OFFLINE_AFTER_SECONDS
    except (TypeError, ValueError):
        return False


def normalize_profile(data: dict[str, Any], fallback: str | None = None) -> dict[str, Any]:
    """提取并校正上报画像；缺 device_id 时抛 ValueError。"""
    device_id = str(data.get("device_id") or "").strip()
    if not device_id:
        raise ValueError("device_id required")

    profile: dict[str, Any] = {
        "device_id": device_id,
        "name": str(data.get("name") or device_id),
        "type": identify_device_type(data, fallback),
        "model": data.get("model"),
        "manufacturer": data.get("manufacturer"),
        "sw_version": data.get("sw_version"),
        "online": None,
        "last_seen": data.get("ts"),
        "sensors": data.get("sensors") if isinstance(data.get("sensors"), dict) else {},
        "capabilities": data.get("capabilities")
        if isinstance(data.get("capabilities"), dict)
        else {"sensors": [], "actions": []},
    }
    profile["profile"] = {k: data.get(k) for k in PROFILE_FIELDS}
    return profile


def merge_into(store: dict[str, dict[str, Any]], data: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """把画像合并进设备存储，返回 (设备条目, 是否新设备)。

    与 webhook 上报、自动登记接口共用同一套合并逻辑，保证两条入口行为一致。
    """
    profile = normalize_profile(data)
    device_id = profile["device_id"]
    is_new = device_id not in store
    device = store.setdefault(device_id, {"id": device_id, "sensors": {}})
    # 二次上报时沿用旧类型作兜底，避免画像缺线索时被重置为 server
    if device.get("type"):
        profile["type"] = identify_device_type(data, device["type"])

    for key in ("name", "type", "model", "manufacturer", "sw_version", "online", "last_seen", "profile"):
        if profile.get(key) is not None:
            device[key] = profile[key]
    # 传感器以本次上报为准整体替换：客户端关闭某上报项后，该键不再出现，
    # 旧值随之清除，避免 HA 里残留已关闭的传感器。register 画像不带 sensors（空 dict），
    # 此时沿用旧传感器，避免一次登记就清掉 webhook 已上报的状态。
    new_sensors = profile["sensors"]
    if new_sensors:
        device["sensors"] = dict(new_sensors)
    else:
        device.setdefault("sensors", {})

    # 能力清单：actions 以本次上报为准整体替换——客户端在某环境不再支持的动作
    # 随之清除，避免集成侧残留点不动的按钮；capabilities.sensors 缺省回落旧值。
    caps = profile.get("capabilities") or {}
    old_caps = device.setdefault("capabilities", {"sensors": [], "actions": []})
    reported_actions = caps.get("actions")
    if reported_actions is not None:
        old_caps["actions"] = list(dict.fromkeys(reported_actions))
    reported_sensor_caps = caps.get("sensors")
    if reported_sensor_caps is not None:
        old_caps["sensors"] = list(dict.fromkeys(reported_sensor_caps))
    device["capabilities"] = old_caps
    return device, is_new


def validate_command(data: dict[str, Any]) -> dict[str, str]:
    """规范化命令事件，提取匹配字段；缺 action 时抛 ValueError。"""
    action = str(data.get("action") or "").strip()
    if not action:
        raise ValueError("action required")
    return {
        "device_id": str(data.get("device_id") or "").strip(),
        "target": str(data.get("target") or "").strip(),
        "action": action,
        "device_type": str(data.get("device_type") or "").strip(),
    }


def registration_response(
    device: dict[str, Any], webhook_id: str, actions: list[str]
) -> dict[str, Any]:
    """自动登记接口回写给客户端的响应体。"""
    return {
        "ok": True,
        "device_id": device["id"],
        "type": device.get("type", "server"),
        "name": device.get("name", device["id"]),
        "webhook_id": webhook_id,
        "actions": actions,
    }
