"""动作白名单与标签一致性测试。"""

from __future__ import annotations

from rongos_protocol import (
    ACTION_LABELS,
    DEFAULT_ACTIONS,
    DEVICE_ACTIONS,
    KNOWN_TYPES,
    allowed_actions,
)


def test_unknown_type_falls_back_to_defaults() -> None:
    assert allowed_actions("watch") == DEFAULT_ACTIONS


def test_server_does_not_expose_system_actions() -> None:
    for action in ("lock", "sleep", "screenshot", "power"):
        assert action not in DEVICE_ACTIONS["server"]


def test_tv_exposes_remote_keys() -> None:
    for key in ("home", "back", "ok", "volume_up"):
        assert key in DEVICE_ACTIONS["tv"]


def test_every_action_has_label() -> None:
    for actions in DEVICE_ACTIONS.values():
        for action in actions:
            assert action in ACTION_LABELS, action


def test_known_types_match_tables() -> None:
    assert set(KNOWN_TYPES) == set(DEVICE_ACTIONS)
