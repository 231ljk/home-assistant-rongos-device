"""设备类型识别规则测试。"""

from __future__ import annotations

import pytest
from rongos_protocol import identify_device_type


def test_declared_type_is_respected() -> None:
    assert identify_device_type({"type": "tv"}) == "tv"
    assert identify_device_type({"type": "pc"}) == "pc"
    assert identify_device_type({"type": "harmony"}) == "harmony"
    assert identify_device_type({"type": "server"}) == "server"


def test_declared_type_is_case_insensitive() -> None:
    assert identify_device_type({"type": "TV"}) == "tv"


def test_harmony_os_falls_back_to_harmony() -> None:
    assert identify_device_type({"os": "HarmonyOS"}) == "harmony"


def test_android_os_falls_back_to_tv() -> None:
    assert identify_device_type({"os": "android", "has_display": True}) == "tv"


def test_display_falls_back_to_pc() -> None:
    assert identify_device_type({"has_display": True, "os": "linux"}) == "pc"


def test_headless_falls_back_to_server() -> None:
    assert identify_device_type({"os": "linux", "has_display": False}) == "server"


def test_unknown_declared_type_uses_profile_fallback() -> None:
    # 非法自报类型不被采信，走画像兜底
    assert identify_device_type({"type": "phone", "os": "android"}) == "tv"


def test_fallback_type_is_reused_without_clues() -> None:
    assert identify_device_type({"name": "kitchen"}, fallback="pc") == "pc"


@pytest.mark.parametrize("declared", ["Tv", "PC", "Harmony", "Server"])
def test_known_types_normalized(declared: str) -> None:
    assert identify_device_type({"type": declared}) in {
        "tv",
        "pc",
        "harmony",
        "server",
    }
