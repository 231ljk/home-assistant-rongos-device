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
    name = str(data.get("name") or "").lower()

    if "harmony" in os_name or "harmony" in model:
        return "harmony"
    if "android" in os_name:
        # 平板型号或名称常带 pad / tablet；电视/盒子常带 tv / box / leanback；其余安卓触屏兜底为手机
        if any(k in model or k in name for k in ("pad", "tablet", "平板")):
            return "tablet"
        if any(k in model or k in name for k in ("tv", "box", "leanback", "tvbox")):
            return "tv"
        return "phone"
    if data.get("has_display"):
        return "pc"
    return "server"
