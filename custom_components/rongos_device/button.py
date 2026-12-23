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
    DEFAULT_ACTIONS,
    DEVICE_ACTIONS,
    DOMAIN,
    EVENT_COMMAND,
    EVENT_NEW_DEVICE,
)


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
            actions = DEVICE_ACTIONS.get(device.get("type", ""), DEFAULT_ACTIONS)
            for action in actions:
                if action in known:
                    continue
                ent = RongOSButton(device_id, action)
                known[action] = ent
                entities.append(ent)
        if entities:
            async_add_entities(entities)

    entry.async_on_unload(async_dispatcher_connect(hass, EVENT_NEW_DEVICE.format(device_id="*"), add_device))
    add_device()


class RongOSButton(ButtonEntity):
    _attr_should_poll = False

    def __init__(self, device_id: str, action: str) -> None:
        self._device_id = device_id
        self._action = action
        self._attr_unique_id = f"rongos_{device_id}_btn_{action}"

    @property
    def _device(self) -> dict[str, Any]:
        return self.hass.data[DOMAIN]["devices"].get(self._device_id, {})

    @property
    def name(self) -> str:
        dev = self._device.get("name", self._device_id)
        return f"{dev} {ACTION_LABELS.get(self._action, self._action)}"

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
        self.hass.bus.async_fire(
            EVENT_COMMAND,
            {
                "target": self._device.get("name", self._device_id),
                "device_id": self._device_id,
                "action": self._action,
                "device_type": self._device.get("type"),
            },
        )
