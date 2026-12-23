"""设备类型识别：自报优先，画像兜底推断。"""

from __future__ import annotations

from .actions import KNOWN_TYPES


def identify_device_type(data: dict, fallback: str | None = None) -> str:
    """判断设备类型。

    客户端编译目标（TV / 电脑 / 鸿蒙 / 无桌面）最准确，自报什么就是什么；
    只有类型为空或不在已知集合里时，才按 OS / 型号 / 有无显示器推断兜底。

    :param data: 设备画像字典，可含 type / os / platform / model / name / has_display
    :param fallback: 已存储的旧类型，自报为空时沿用
    """
    declared = str(data.get("type") or fallback or "").strip().lower()
    if declared in KNOWN_TYPES:
        return declared

    os_name = str(data.get("os") or data.get("platform") or "").lower()
    model = str(data.get("model") or "").lower()

    if "harmony" in os_name or "harmony" in model:
        return "harmony"
    if "android" in os_name:
        return "tv"
    if data.get("has_display"):
        return "pc"
    return "server"
