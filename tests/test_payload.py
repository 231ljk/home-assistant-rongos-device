"""载荷规范化、合并与命令校验测试。"""

from __future__ import annotations

import pytest
from rongos_protocol import (
    merge_into,
    normalize_profile,
    registration_response,
    validate_command,
)


def test_profile_requires_device_id() -> None:
    with pytest.raises(ValueError, match="device_id required"):
        normalize_profile({"name": "tv"})


def test_profile_normalizes_fields() -> None:
    profile = normalize_profile(
        {
            "device_id": "dev-1",
            "name": "客厅电视",
            "type": "tv",
            "model": "H-65",
            "manufacturer": "Hisense",
            "os": "android",
            "sensors": {"online": {"value": "online"}},
            "ts": "2026-01-01T00:00:00Z",
        }
    )
    assert profile["device_id"] == "dev-1"
    assert profile["type"] == "tv"
    assert profile["model"] == "H-65"
    assert profile["online"] is True
    assert profile["sensors"]["online"] == {"value": "online"}


def test_merge_marks_new_device() -> None:
    store: dict[str, dict] = {}
    device, is_new = merge_into(store, {"device_id": "d1", "name": "PC", "type": "pc"})
    assert is_new is True
    assert device["id"] == "d1"
    assert device["type"] == "pc"

    device2, is_new2 = merge_into(store, {"device_id": "d1", "name": "PC 改名"})
    assert is_new2 is False
    assert device2["name"] == "PC 改名"
    # 旧类型在画像无新线索时沿用
    assert device2["type"] == "pc"


def test_merge_keeps_previous_sensors() -> None:
    store: dict[str, dict] = {}
    merge_into(store, {"device_id": "d", "sensors": {"cpu": {"value": 12}}})
    merge_into(store, {"device_id": "d", "sensors": {"memory": {"value": 40}}})
    sensors = store["d"]["sensors"]
    assert "cpu" in sensors and "memory" in sensors


def test_command_requires_action() -> None:
    with pytest.raises(ValueError, match="action required"):
        validate_command({"device_id": "d"})


def test_command_normalized() -> None:
    cmd = validate_command(
        {"device_id": "d", "target": "客厅电视", "action": "ok", "device_type": "tv"}
    )
    assert cmd["action"] == "ok"
    assert cmd["device_id"] == "d"


def test_registration_response_shape() -> None:
    store: dict[str, dict] = {}
    device, _ = merge_into(store, {"device_id": "d", "name": "电视", "type": "tv"})
    body = registration_response(device, "webhook-123", ["home", "back"])
    assert body == {
        "ok": True,
        "device_id": "d",
        "type": "tv",
        "name": "电视",
        "webhook_id": "webhook-123",
        "actions": ["home", "back"],
    }
