"""RongOS Device — 一套给自有客户端用的 Home Assistant 自定义集成。

设计目标
--------
* 每个设备类型（tv / pc / harmony / …）都通过同一个集成的 webhook 上报，
  但各自生成独立的 device 条目与实体，互不覆盖；
* 不依赖 mobile_app、不依赖 MQTT、不依赖云；
* 命令由集成发出 `rongos_command` 事件，客户端长连接订阅后执行；
* 所有上报都带 device_id，同一台机器重装后只要 device_id 不变就是同一台设备；
* 画像规范化、类型识别与动作白名单由独立协议库 ``rongos_protocol`` 提供。
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

import voluptuous as vol
from aiohttp import web
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.typing import ConfigType
from rongos_protocol import (
    allowed_actions,
    merge_into,
    registration_response,
)

from .const import (
    ATTR_DATA,
    ATTR_DEVICE_ID,
    CONF_WEBHOOK_ID,
    DOMAIN,
    EVENT_COMMAND,
    EVENT_NEW_DEVICE,
    EVENT_UPDATE,
    PLATFORMS,
    SERVICE_SEND_COMMAND,
)

_LOGGER = logging.getLogger(__name__)

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

SERVICE_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_DEVICE_ID): cv.string,
        vol.Required("action"): cv.string,
        vol.Optional(ATTR_DATA, default={}): dict,
    }
)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """注册全局服务（只做一次）。"""
    hass.data.setdefault(DOMAIN, {"devices": {}, "add_entities": {}})

    async def _send(call: ServiceCall) -> None:
        device_id = call.data[ATTR_DEVICE_ID]
        payload: dict[str, Any] = {
            "target": hass.data[DOMAIN]["devices"].get(device_id, {}).get("name", device_id),
            "device_id": device_id,
            "action": call.data["action"],
            **call.data.get(ATTR_DATA, {}),
        }
        hass.bus.async_fire(EVENT_COMMAND, payload)
        _LOGGER.debug("RongOS command dispatched: %s", payload)

    hass.services.async_register(DOMAIN, SERVICE_SEND_COMMAND, _send, schema=SERVICE_SCHEMA)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from homeassistant.components import webhook
    from homeassistant.components.http import HomeAssistantView

    hass.data.setdefault(DOMAIN, {"devices": {}, "add_entities": {}})
    webhook_id = entry.data[CONF_WEBHOOK_ID]

    def _announce(device_id: str, is_new: bool) -> None:
        if is_new:
            async_dispatcher_send(hass, EVENT_NEW_DEVICE.format(device_id=device_id))
            async_dispatcher_send(hass, EVENT_NEW_DEVICE.format(device_id="*"))
        async_dispatcher_send(hass, EVENT_UPDATE.format(device_id=device_id))

    async def handle_webhook(hass_: HomeAssistant, webhook_id_: str, request: Any) -> web.Response:
        try:
            payload = await request.json()
        except ValueError:
            return web.Response(status=400, text="invalid json")

        try:
            store = hass_.data[DOMAIN]["devices"]
            device, is_new = merge_into(store, payload)
        except ValueError as err:
            return web.Response(status=400, text=str(err))

        _announce(device["id"], is_new)
        return web.json_response({"ok": True})

    webhook.async_register(hass, DOMAIN, "RongOS Device", webhook_id, handle_webhook)
    entry.async_on_unload(lambda: webhook.async_unregister(hass, webhook_id))

    class RongOSRegisterView(HomeAssistantView):
        """登录后自动配对：客户端带 access_token 登记设备画像，回传 webhookId。"""

        url = "/api/rongos/register"
        name = "api:rongos:register"
        requires_auth = True

        async def post(self, request: Any) -> web.Response:
            try:
                data = await request.json()
            except ValueError:
                return self.json_message("invalid json", status_code=400)

            try:
                store = hass.data[DOMAIN]["devices"]
                device, is_new = merge_into(store, data)
            except ValueError as err:
                return self.json_message(str(err), status_code=400)

            _announce(device["id"], is_new)

            body = registration_response(
                device, webhook_id, allowed_actions(device.get("type", "server"))
            )
            return self.json(body)

    hass.http.register_view(RongOSRegisterView())

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


def new_webhook_id() -> str:
    return f"rongos_{uuid.uuid4().hex[:24]}"
