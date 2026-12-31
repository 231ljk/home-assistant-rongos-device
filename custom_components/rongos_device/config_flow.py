"""配置流程：进入即自动生成本机接入密钥，无需手动填写。"""

from __future__ import annotations

from typing import Any

from homeassistant import config_entries
from homeassistant.data_entry_flow import FlowResult

from .const import CONF_WEBHOOK_ID, DOMAIN, new_webhook_id


class RongOSDeviceConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> FlowResult:
        # 同一台 HA 只接入一套 RongOS 客户端；已存在则直接中止，不重复建条目。
        if self._async_current_entries():
            return self.async_abort(reason="already_configured")

        # 接入密钥由集成自动生成，用户不需要在表单里填任何内容。
        return self.async_create_entry(
            title="RongOS 设备",
            data={CONF_WEBHOOK_ID: new_webhook_id()},
        )
