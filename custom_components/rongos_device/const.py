"""常量与实体定义。

设备类型与动作白名单来自独立协议库 ``rongos_protocol``（可单独发 PyPI），
本模块只保留 Home Assistant 集成层专属的实体元数据。
"""

from __future__ import annotations

from rongos_protocol import (  # noqa: F401  re-exported for platforms
    ACTION_LABELS,
    DEFAULT_ACTIONS,
    DEVICE_ACTIONS,
    DEVICE_TYPE_LABELS,
    KNOWN_TYPES,
)

DOMAIN = "rongos_device"

CONF_WEBHOOK_ID = "webhook_id"

PLATFORMS = ["sensor", "button"]

EVENT_COMMAND = "rongos_command"
EVENT_NEW_DEVICE = "rongos_device_new_{device_id}"
EVENT_UPDATE = "rongos_device_update_{device_id}"

ATTR_DEVICE_ID = "device_id"
ATTR_DATA = "data"

SERVICE_SEND_COMMAND = "send_command"

# 传感器单位与设备类
SENSOR_META = {
    "cpu": {"name": "CPU", "unit": "%", "class": None},
    "memory": {"name": "内存", "unit": "%", "class": None},
    "disk": {"name": "磁盘", "unit": "%", "class": None},
    "battery": {"name": "电池", "unit": "%", "class": "battery"},
    "uptime": {"name": "已运行", "unit": "h", "class": "duration"},
    "online": {"name": "在线", "unit": None, "class": None},
    "volume": {"name": "音量", "unit": "%", "class": None},
    "screen": {"name": "屏幕", "unit": None, "class": None},
    "app": {"name": "前台应用", "unit": None, "class": None},
    "ip": {"name": "IP", "unit": None, "class": None},
}
