"""传感器平台：把客户端上报的数值映射成实体。"""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import DeviceInfo

from .const import DOMAIN, EVENT_ALL, EVENT_UPDATE, SENSOR_META
from .protocol import is_online


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: callback,
) -> None:
    hass.data[DOMAIN].setdefault("sensor_entities", {})

    @callback
    def add_device(_: Any = None) -> None:
        entities: list[RongOSSensor] = []
        for device_id, device in hass.data[DOMAIN]["devices"].items():
            known = hass.data[DOMAIN]["sensor_entities"].setdefault(device_id, {})
            for key in device.get("sensors", {}):
                if key in known:
                    continue
                meta = SENSOR_META.get(key, {"name": key, "unit": None, "class": None})
                ent = RongOSSensor(device_id, key, meta)
                known[key] = ent
                entities.append(ent)
        if entities:
            async_add_entities(entities)

    # 任何设备入库或上报后都发全局事件；add_device 内部按 known 去重，
    # 重复调用不会产生重复实体，后到的新传感器也会在此补建。
    entry.async_on_unload(
        async_dispatcher_connect(hass, EVENT_ALL, add_device)
    )
    add_device()


class RongOSSensor(SensorEntity):
    _attr_should_poll = False

    def __init__(self, device_id: str, key: str, meta: dict[str, Any]) -> None:
        self._device_id = device_id
        self._key = key
        self._meta = meta
        self._attr_unique_id = f"rongos_{device_id}_{key}"
        self._attr_suggested_object_id = key
        self._remove = None

    async def async_added_to_hass(self) -> None:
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
    def name(self) -> str:
        dev = self._device.get("name", self._device_id)
        return f"{dev} {self._meta.get('name', self._key)}"

    @property
    def device_info(self) -> DeviceInfo:
        d = self._device
        return DeviceInfo(
            identifiers={(DOMAIN, self._device_id)},
            name=d.get("name", self._device_id),
            manufacturer=d.get("manufacturer") or "RongOS",
            model=d.get("model"),
            sw_version=d.get("sw_version"),
            configuration_url=None,
        )

    @property
    def native_value(self) -> Any:
        value: Any = self._device.get("sensors", {}).get(self._key)
        if isinstance(value, dict):
            value = value.get("value")
        return value if isinstance(value, str | int | float) else None

    @property
    def native_unit_of_measurement(self) -> str | None:
        return self._meta.get("unit")

    @property
    def device_class(self) -> SensorDeviceClass | None:
        return self._meta.get("class")

    @property
    def state_class(self) -> SensorStateClass | None:
        return SensorStateClass.MEASUREMENT if self._meta.get("unit") else None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        value = self._device.get("sensors", {}).get(self._key)
        attrs: dict[str, Any] = {"rongos_device_id": self._device_id}
        if isinstance(value, dict):
            attrs.update({k: v for k, v in value.items() if k != "value"})
        return attrs

    @property
    def available(self) -> bool:
        return is_online(self._device)
