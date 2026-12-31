"""常量与实体定义。

设备类型与动作白名单来自内联协议子包 ``protocol``（随集成目录分发，无外部依赖），
本模块只保留 Home Assistant 集成层专属的实体元数据。
"""

from __future__ import annotations

import uuid

from .protocol import (  # noqa: F401  re-exported for platforms
    ACTION_LABELS,
    ALLOWED_ACTIONS,
    DEFAULT_ACTIONS,
    DEVICE_ACTIONS,
    DEVICE_TYPE_LABELS,
    KNOWN_TYPES,
    OFFLINE_AFTER_SECONDS,
)

DOMAIN = "rongos_device"

CONF_WEBHOOK_ID = "webhook_id"

PLATFORMS = ["sensor", "button"]

EVENT_COMMAND = "rongos_command"
EVENT_NEW_DEVICE = "rongos_device_new_{device_id}"
EVENT_UPDATE = "rongos_device_update_{device_id}"
# 全局变更事件：任何设备入库/上报后都发这一条，平台用它统一补建/刷新实体，
# 避免依赖设备 id 通配（dispatcher 精确匹配，不支持 glob）。
EVENT_ALL = "rongos_device_change"

ATTR_DEVICE_ID = "device_id"
ATTR_DATA = "data"
ATTR_TITLE = "title"
ATTR_MESSAGE = "message"

SERVICE_SEND_COMMAND = "send_command"
SERVICE_NOTIFY = "notify"

# 传感器单位与设备类
SENSOR_META = {
    "cpu": {"name": "CPU", "unit": "%", "class": None},
    "memory": {"name": "内存", "unit": "%", "class": None},
    "disk": {"name": "磁盘", "unit": "%", "class": None},
    "battery": {"name": "电池", "unit": "%", "class": "battery"},
    "battery_temp": {"name": "电池温度", "unit": "°C", "class": "temperature"},
    "battery_health": {"name": "电池健康", "unit": None, "class": None},
    "uptime": {"name": "已运行", "unit": "h", "class": "duration"},
    "online": {"name": "在线", "unit": None, "class": None},
    "volume": {"name": "音量", "unit": "%", "class": None},
    "brightness": {"name": "亮度", "unit": "%", "class": None},
    "screen": {"name": "屏幕", "unit": None, "class": None},
    "app": {"name": "前台应用", "unit": None, "class": None},
    "apps": {"name": "已装应用", "unit": "个", "class": None},
    "network": {"name": "网络", "unit": None, "class": None},
    "signal": {"name": "信号", "unit": None, "class": "signal_strength"},
    "ringer": {"name": "铃声模式", "unit": None, "class": None},
    "display": {"name": "分辨率", "unit": None, "class": None},
    "ip": {"name": "IP", "unit": None, "class": None},
    # 硬件传感器（移动端本机存在才上报）
    "light": {"name": "光照", "unit": "lx", "class": "illuminance"},
    "proximity": {"name": "距离", "unit": "cm", "class": "distance"},
    "accelerometer": {"name": "加速度", "unit": "m/s²", "class": "acceleration"},
    "gyroscope": {"name": "陀螺仪", "unit": "rad/s", "class": None},
    "magnetometer": {"name": "地磁", "unit": "µT", "class": None},
    "pressure": {"name": "气压", "unit": "hPa", "class": "pressure"},
    "humidity": {"name": "湿度", "unit": "%", "class": "humidity"},
    "ambient_temp": {"name": "环境温度", "unit": "°C", "class": "temperature"},
    # 音频相关：本机扬声器 / 麦克风拾音状态 / 当前曲目
    "speaker": {"name": "扬声器", "unit": None, "class": None},
    "microphone": {"name": "麦克风", "unit": None, "class": None},
    "call": {"name": "通话接续", "unit": None, "class": None},
    "sms": {"name": "短信接续", "unit": None, "class": None},
    "now_playing": {"name": "当前曲目", "unit": None, "class": None},
}


def new_webhook_id() -> str:
    """生成一个本机接入用的 webhook 密钥，由集成在配置流程里自动分配。"""
    return f"rongos_{uuid.uuid4().hex[:24]}"
