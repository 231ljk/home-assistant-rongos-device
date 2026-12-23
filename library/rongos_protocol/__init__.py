"""rongos_protocol —— RongOS 设备接入协议库（独立于 Home Assistant）。

只负责设备画像、类型识别、动作白名单与载荷校验，不依赖 HA 运行时，
可单独发布到 PyPI，供各平台客户端与集成层共同复用。
"""

from __future__ import annotations

from .actions import (
    ACTION_LABELS,
    DEFAULT_ACTIONS,
    DEVICE_ACTIONS,
    DEVICE_TYPE_LABELS,
    KNOWN_TYPES,
    allowed_actions,
)
from .identify import identify_device_type
from .payload import (
    merge_into,
    normalize_profile,
    registration_response,
    validate_command,
)

__version__ = "0.1.0"

__all__ = [
    "ACTION_LABELS",
    "DEFAULT_ACTIONS",
    "DEVICE_ACTIONS",
    "DEVICE_TYPE_LABELS",
    "KNOWN_TYPES",
    "__version__",
    "allowed_actions",
    "identify_device_type",
    "merge_into",
    "normalize_profile",
    "registration_response",
    "validate_command",
]
