"""rongos_device 内联协议子包。

只负责设备画像、类型识别、动作白名单与载荷校验，不依赖 HA 运行时，
也不再作为独立 PyPI 包发布；随集成目录一并安装。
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
