"""上报/命令载荷的规范化与校验（纯字典操作，不依赖 Home Assistant）。"""

from __future__ import annotations

from typing import Any

from .identify import identify_device_type

PROFILE_FIELDS = ("os", "arch", "ip", "app_version", "has_display")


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
        "online": True,
        "last_seen": data.get("ts"),
        "sensors": data.get("sensors") if isinstance(data.get("sensors"), dict) else {},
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
    device["sensors"].update(profile["sensors"])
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
