"""集成层流程测试：用轻量 mock 复刻 webhook 与自动登记两条入口的合并/派发。

云端不安装 Home Assistant 运行时，这里只验证集成依赖的协议库编排逻辑：
两条入口共用同一存储合并，新设备与更新事件按约定派发，响应动作表与类型一致。
"""

from __future__ import annotations

from rongos_protocol import allowed_actions, merge_into, registration_response

DOMAIN = "rongos_device"


def _simulate_entry(devices: dict[str, dict]) -> dict[str, list[str]]:
    """模拟集成 hass.data 结构，返回事件派发记录。"""
    events: list[str] = []

    def announce(device_id: str, is_new: bool) -> None:
        if is_new:
            events.append(f"new:{device_id}")
            events.append("new:*")
        events.append(f"update:{device_id}")

    return {"events": events, "announce": announce, "devices": devices}


def test_webhook_and_register_share_one_store() -> None:
    state = _simulate_entry({})

    # webhook 入口上报
    device, is_new = merge_into(state["devices"], {"device_id": "tv-1", "type": "tv", "name": "客厅电视"})
    state["announce"](device["id"], is_new)

    # register 入口同一台设备再次登记
    device2, is_new2 = merge_into(state["devices"], {"device_id": "tv-1", "model": "H-65"})
    state["announce"](device2["id"], is_new2)

    assert state["devices"]["tv-1"]["model"] == "H-65"
    assert "new:tv-1" in state["events"]
    assert "new:*" in state["events"]
    assert state["events"].count("update:tv-1") == 2
    assert is_new is True
    assert is_new2 is False


def test_register_response_matches_device_type() -> None:
    state = _simulate_entry({})
    device, _ = merge_into(state["devices"], {"device_id": "pc-1", "type": "pc", "name": "办公电脑"})
    body = registration_response(device, "wh-1", allowed_actions(device["type"]))
    assert body["type"] == "pc"
    assert "lock" in body["actions"]
    assert "power" not in body["actions"]
