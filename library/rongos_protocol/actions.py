"""设备类型与动作定义（独立于 Home Assistant，可单独发 PyPI）。"""

from __future__ import annotations

#: 已知设备类型：客户端编译目标自报优先，缺失/非法时由画像推断兜底
KNOWN_TYPES: list[str] = ["tv", "pc", "harmony", "server"]

DEVICE_TYPE_LABELS: dict[str, str] = {
    "tv": "电视",
    "pc": "电脑",
    "harmony": "鸿蒙设备",
    "server": "无桌面主机",
}

#: 每种设备类型允许的命令动作，决定集成里生成哪些按钮实体
DEVICE_ACTIONS: dict[str, list[str]] = {
    "tv": [
        "home", "back", "up", "down", "left", "right", "ok",
        "volume_up", "volume_down", "mute", "power",
    ],
    "pc": ["lock", "sleep", "volume_up", "volume_down", "mute", "screenshot", "notify"],
    "harmony": ["home", "back", "volume_up", "volume_down", "mute", "notify"],
    # 无桌面主机（server / NAS / 网关 / 无显示器设备）：只做上报与轻量命令，不碰系统操作
    "server": ["notify", "ping", "reconnect"],
}

DEFAULT_ACTIONS: list[str] = ["volume_up", "volume_down", "mute", "notify"]

ACTION_LABELS: dict[str, str] = {
    "home": "主页",
    "back": "返回",
    "up": "上",
    "down": "下",
    "left": "左",
    "right": "右",
    "ok": "确定",
    "volume_up": "音量+",
    "volume_down": "音量-",
    "mute": "静音",
    "power": "电源",
    "lock": "锁屏",
    "sleep": "休眠",
    "screenshot": "截图",
    "notify": "通知",
    "ping": "心跳",
    "reconnect": "重连",
}


def allowed_actions(device_type: str) -> list[str]:
    """返回某类型允许的动作表；未知类型退回默认动作集。"""
    return DEVICE_ACTIONS.get(device_type, DEFAULT_ACTIONS)
