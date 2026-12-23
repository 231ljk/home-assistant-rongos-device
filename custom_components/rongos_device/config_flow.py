"""配置流程：生成/填写 webhook 密钥。"""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResult

from . import new_webhook_id
from .const import CONF_WEBHOOK_ID, DOMAIN


class RongOSDeviceConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> FlowResult:
        if self._async_current_entries():
            return self.async_abort(reason="already_configured")

        if user_input is not None:
            webhook_id = (user_input.get(CONF_WEBHOOK_ID) or "").strip() or new_webhook_id()
            return self.async_create_entry(title="RongOS 设备", data={CONF_WEBHOOK_ID: webhook_id})

        return self.async_show_form(
            step_id="user",
            data_schema=vol.Schema({vol.Optional(CONF_WEBHOOK_ID, default=""): str}),
        )
