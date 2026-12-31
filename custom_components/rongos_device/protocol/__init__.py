"""内联协议子包：设备画像、类型识别、动作白名单与载荷校验。

直接随集成目录一起分发，不依赖外部 PyPI 包，HA 离线加载即可导入。
"""

from __future__ import annotations

from .actions import (
    ACTION_LABELS,
    ALLOWED_ACTIONS,
    DEFAULT_ACTIONS,
    DEVICE_ACTIONS,
    DEVICE_TYPE_LABELS,
    KNOWN_TYPES,
    REMOTE_INPUT_ACTIONS,
    allowed_actions,
)
from .constants import OFFLINE_AFTER_SECONDS
from .identify import identify_device_type
from .media import (
    AUDIO_MIME_BY_EXT,
    ext_for_mime,
    is_allowed_audio_ext,
    is_safe_media_id,
    mime_for_ext,
)
from .payload import (
    is_online,
    merge_into,
    normalize_profile,
    registration_response,
    validate_command,
)
from .mcp import (
    PROTOCOL_VERSION,
    McpError,
    dispatch,
    missing_params,
    tool_definitions,
)

__all__ = [
    "ACTION_LABELS",
    "ALLOWED_ACTIONS",
    "AUDIO_MIME_BY_EXT",
    "DEFAULT_ACTIONS",
    "DEVICE_ACTIONS",
    "DEVICE_TYPE_LABELS",
    "KNOWN_TYPES",
    "OFFLINE_AFTER_SECONDS",
    "PROTOCOL_VERSION",
    "REMOTE_INPUT_ACTIONS",
    "McpError",
    "dispatch",
    "missing_params",
    "tool_definitions",
    "allowed_actions",
    "ext_for_mime",
    "identify_device_type",
    "is_allowed_audio_ext",
    "is_online",
    "is_safe_media_id",
    "merge_into",
    "mime_for_ext",
    "normalize_profile",
    "registration_response",
    "validate_command",
]