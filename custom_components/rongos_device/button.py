"""按钮平台：每台设备一套动作按钮，按下去就是发命令。"""

from __future__ import annotations

from typing import Any

from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import DeviceInfo

from .const import (
    ACTION_LABELS,
    ALLOWED_ACTIONS,
    DOMAIN,
    EVENT_ALL,
    EVENT_COMMAND,
    EVENT_UPDATE,
)
from .protocol import is_online


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: callback,
) -> None:
    hass.data[DOMAIN].setdefault("button_entities", {})

    @callback
    def add_device(_: Any = None) -> None:
        entities: list[RongOSButton] = []
        for device_id, device in hass.data[DOMAIN]["devices"].items():
            known = hass.data[DOMAIN]["button_entities"].setdefault(device_id, {})
            reported = device.get("capabilities", {}).get("actions", [])
            # 只按本端实际上报、且落在安全白名单内的动作生成按钮；
            # 未上报能力清单或上报为空时不兜底造按钮，避免出现点不动、本端并不具备的实体。
            actions = [a for a in reported if a in ALLOWED_ACTIONS]
            latest = set(actions)
            # 摘除已不在最新动作集合内的旧按钮，避免残留点不动的实体
            for action, ent in list(known.items()):
                if action not in latest:
                    hass.async_create_task(ent.async_remove())
                    known.pop(action)
            for action in actions:
                if action in known:
                    continue
                ent = RongOSButton(device_id, action)
                known[action] = ent
                entities.append(ent)
        if entities:
            async_add_entities(entities)

    entry.async_on_unload(
        async_dispatcher_connect(hass, EVENT_ALL, add_device)
    )
    add_device()


class RongOSButton(ButtonEntity):
    _attr_should_poll = False

    def __init__(self, device_id: str, action: str) -> None:
        self._device_id = device_id
        self._action = action
        self._attr_unique_id = f"rongos_{device_id}_btn_{action}"
        # 用英文动作键生成 object_id，避免中文名称被规范化成空 / 拼音串
        self._attr_suggested_object_id = f"btn_{action}"
        self._remove = None

    async def async_added_to_hass(self) -> None:
        # 设备每次上报后画像/心跳会变，订阅该设备的更新事件主动重写状态，
        # 否则按钮一直停留在首次初始化的离线快照（unavailable、属性为空）。
        self._remove = async_dispatcher_connect(
            self.hass,
            EVENT_UPDATE.format(device_id=self._device_id),
            self.async_write_ha_state,
        )
        self.async_on_remove(self._remove)

    @property
    def _device(self) -> dict[str, Any]:
        return self.hass.data[DOMAIN]["devices"].get(self._device_id, {})

    @property
    def available(self) -> bool:
        return is_online(self._device)

    @property
    def name(self) -> str:
        dev = self._device.get("name", self._device_id)
        return f"{dev} {ACTION_LABELS.get(self._action, self._action)}"

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        # 回写动作键与设备 id：客户端据此识别本机 RongOS 实体并本地直派，
        # 不再绕 REST → 事件 → WS 回推的回路。
        return {
            "rongos_action": self._action,
            "rongos_device_id": self._device_id,
        }

    @property
    def device_info(self) -> DeviceInfo:
        d = self._device
        return DeviceInfo(
            identifiers={(DOMAIN, self._device_id)},
            name=d.get("name", self._device_id),
            manufacturer=d.get("manufacturer") or "RongOS",
            model=d.get("model"),
            sw_version=d.get("sw_version"),
        )

    async def async_press(self) -> None:
        extra = self._device.get("capabilities", {}).get("command_data", {}) or {}
        payload: dict[str, Any] = {
            "target": self._device.get("name", self._device_id),
            "device_id": self._device_id,
            "action": self._action,
            "device_type": self._device.get("type"),
        }
        payload.update(extra)
        self.hass.bus.async_fire(EVENT_COMMAND, payload)
