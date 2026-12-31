"""媒体库（音频）上传 / 取流的纯逻辑校验，独立于 Home Assistant 运行时。

云端不安装 HA，上传/取流视图是薄封装；扩展名、MIME 与路径安全等可单测的规则
集中在这里，便于协议包单独测试与分发。
"""

from __future__ import annotations

import re

#: 允许落盘的音频扩展名与对应 MIME；不在表内的类型拒绝上传，避免往 HA 目录写可执行内容。
AUDIO_MIME_BY_EXT: dict[str, str] = {
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
    "aac": "audio/aac",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "oga": "audio/ogg",
    "flac": "audio/flac",
    "opus": "audio/opus",
    "amr": "audio/amr",
}

#: 反向：MIME → 扩展名（取首选）。
EXT_BY_MIME: dict[str, str] = {
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/ogg": "ogg",
    "audio/flac": "flac",
    "audio/opus": "opus",
    "audio/amr": "amr",
}

#: media_id 仅允许小写十六进制，杜绝 `/`、`..`、反斜杠等路径穿越字符。
_MEDIA_ID_RE = re.compile(r"^[0-9a-f]{8,64}$")


def ext_for_mime(mime: str, name: str = "") -> str | None:
    """根据 MIME 推断扩展名；MIME 缺失时回落文件名后缀。都不可识别返回 None。"""
    mime = (mime or "").strip().lower()
    if mime in EXT_BY_MIME:
        return EXT_BY_MIME[mime]
    suffix = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if suffix in AUDIO_MIME_BY_EXT:
        return suffix
    return None


def mime_for_ext(ext: str) -> str | None:
    """扩展名 → MIME；未知扩展名返回 None。"""
    return AUDIO_MIME_BY_EXT.get((ext or "").lower())


def is_safe_media_id(media_id: str) -> bool:
    """media_id 是否为安全的十六进制标识（防目录穿越 / 绝对路径）。"""
    return bool(_MEDIA_ID_RE.fullmatch(media_id or ""))


def is_allowed_audio_ext(ext: str) -> bool:
    """扩展名是否在允许落盘的音频白名单内。"""
    return (ext or "").lower() in AUDIO_MIME_BY_EXT
