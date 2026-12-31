"""RongOS Device — 一套给自有客户端用的 Home Assistant 自定义集成。

设计目标
--------
* 每个设备类型（TV / 电脑 / 鸿蒙 / …）都通过同一个集成的 webhook 上报，
  但各自生成独立的 device 条目与实体，互不覆盖；
* 不依赖 mobile_app、不依赖 MQTT、不依赖云；
* 命令由集成发出 ``rongos_command`` 事件，客户端长连接订阅后执行；
* 所有上报都带 device_id，同一台机器重装后只要 device_id 不变就是同一台设备；
* 画像规范化、类型识别与动作白名单由内联协议子包 ``protocol`` 提供。
"""

from __future__ import annotations

import base64
import logging
import os
import uuid
from typing import Any

import voluptuous as vol
from aiohttp import web
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.helpers.typing import ConfigType

from .const import (
    ATTR_DATA,
    ATTR_DEVICE_ID,
    ATTR_MESSAGE,
    ATTR_TITLE,
    CONF_WEBHOOK_ID,
    DOMAIN,
    EVENT_ALL,
    EVENT_COMMAND,
    EVENT_UPDATE,
    PLATFORMS,
    SERVICE_NOTIFY,
    SERVICE_SEND_COMMAND,
)
from .protocol import (
    ALLOWED_ACTIONS,
    REMOTE_INPUT_ACTIONS,
    allowed_actions,
    ext_for_mime,
    is_allowed_audio_ext,
    is_safe_media_id,
    merge_into,
    mime_for_ext,
    registration_response,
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

# 专用通知服务：面向自动化 / 脚本，可指定标题与正文，向某台 RongOS 设备发系统通知。
NOTIFY_SCHEMA = vol.Schema(
    {
        vol.Required(ATTR_DEVICE_ID): cv.string,
        vol.Optional(ATTR_TITLE, default="融界通知"): cv.string,
        vol.Optional(ATTR_MESSAGE, default=""): cv.string,
        vol.Optional(ATTR_DATA, default={}): dict,
    }
)

# 已知设备画像持久化到 HA storage：HA 重启 / 设备离线后实体仍保留为不可用壳，
# 不被卸载，注册表也就不会出现「集成不再提供此实体」的孤儿条目。
STORE_VERSION = 1
STORE_KEY = f"{DOMAIN}_devices"

#: 客户端上传的音频落盘目录（位于 HA 配置目录下），由取流视图本地回源。
MEDIA_DIR_NAME = "rongos_media"
#: 单个音频上传上限 25MB，避免往 HA 目录写入超大文件。
MAX_AUDIO_BYTES = 25 * 1024 * 1024

# 持久化时保留的设备画像字段（其余运行时临时状态不落盘）。
_PERSIST_FIELDS = (
    "id",
    "name",
    "type",
    "model",
    "manufacturer",
    "sw_version",
    "last_seen",
    "sensors",
    "capabilities",
    "profile",
)


def _snapshot_devices(devices: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """把内存里的设备画像裁成可 JSON 序列化的快照。"""
    snapshot: dict[str, dict[str, Any]] = {}
    for device_id, device in devices.items():
        snapshot[device_id] = {
            key: device.get(key) for key in _PERSIST_FIELDS if key in device
        }
    return snapshot


async def _persist_devices(hass: HomeAssistant) -> None:
    """把当前设备画像写回 storage；异步触发，失败只记日志不阻塞上报。"""
    store = hass.data[DOMAIN].get("store")
    if store is None:
        return
    try:
        await store.async_save({"devices": _snapshot_devices(hass.data[DOMAIN]["devices"])})
    except Exception as err:  # noqa: BLE001 - 持久化失败不应影响上报主链路
        _LOGGER.warning("rongos device persist failed: %s", err)


def _read_file(path: str) -> bytes:
    with open(path, "rb") as fh:
        return fh.read()


def _write_file(path: str, raw: bytes) -> None:
    with open(path, "wb") as fh:
        fh.write(raw)


def _announce(hass: HomeAssistant, device_id: str, is_new: bool) -> None:
    """设备入库/上报后广播变更事件，平台据此补建、刷新实体。"""
    async_dispatcher_send(hass, EVENT_UPDATE.format(device_id=device_id))
    # 全局事件：平台据此统一补建/刷新，设备 id 不参与匹配。
    async_dispatcher_send(hass, EVENT_ALL)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """全局一次性初始化：数据区、命令服务、登记视图。"""
    hass.data.setdefault(DOMAIN, {"devices": {}, "webhook_id": None, "store": None})

    def _dispatch(device_id: str, action: str, extra: dict[str, Any]) -> None:
        device = hass.data[DOMAIN]["devices"].get(device_id, {})
        # 白名单前置拦截：不在全局允许集、也不在该类型动作表内的命令不下发，事件里也不携带任意 shell。
        # 远程输入动作（远端点击/滑动）带坐标下发，不对应面板按钮，单独放行。
        type_actions = allowed_actions(device.get("type", ""))
        if action not in ALLOWED_ACTIONS or (
            action not in type_actions and action not in REMOTE_INPUT_ACTIONS
        ):
            _LOGGER.warning("blocked rongos action '%s' on %s", action, device_id)
            return
        payload: dict[str, Any] = {
            "target": device.get("name", device_id),
            "device_id": device_id,
            "action": action,
            **extra,
        }
        hass.bus.async_fire(EVENT_COMMAND, payload)
        _LOGGER.debug("RongOS command dispatched: %s", payload)

    async def _send(call: ServiceCall) -> None:
        _dispatch(
            call.data[ATTR_DEVICE_ID],
            call.data["action"],
            call.data.get(ATTR_DATA, {}),
        )

    async def _notify(call: ServiceCall) -> None:
        # 专用通知服务：标题 / 正文随命令带到端侧，由客户端发系统通知栏通知。
        _dispatch(
            call.data[ATTR_DEVICE_ID],
            "notify",
            {
                ATTR_TITLE: call.data[ATTR_TITLE],
                ATTR_MESSAGE: call.data[ATTR_MESSAGE],
                **call.data.get(ATTR_DATA, {}),
            },
        )

    hass.services.async_register(DOMAIN, SERVICE_SEND_COMMAND, _send, schema=SERVICE_SCHEMA)
    hass.services.async_register(DOMAIN, SERVICE_NOTIFY, _notify, schema=NOTIFY_SCHEMA)

    from homeassistant.components.http import HomeAssistantView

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

            _announce(hass, device["id"], is_new)
            hass.async_create_task(_persist_devices(hass))

            webhook_id = hass.data[DOMAIN].get("webhook_id") or ""
            body = registration_response(
                device, webhook_id, allowed_actions(device.get("type", "server"))
            )
            return self.json(body)

    class RongOSMediaUploadView(HomeAssistantView):
        """客户端上传音频到 HA 本地媒体库，返回可取流的相对 URL。"""

        url = "/api/rongos/media/upload"
        name = "api:rongos:media:upload"
        requires_auth = True

        async def post(self, request: Any) -> web.Response:
            try:
                data = await request.json()
            except ValueError:
                return self.json_message("invalid json", status_code=400)

            name = str(data.get("name", ""))
            mime = str(data.get("mime", ""))
            b64 = str(data.get("data", ""))
            if not b64:
                return self.json_message("empty audio data", status_code=400)

            ext = ext_for_mime(mime, name)
            if not ext or not is_allowed_audio_ext(ext):
                return self.json_message("unsupported audio type", status_code=415)

            try:
                raw = base64.b64decode(b64)
            except ValueError:
                return self.json_message("bad base64", status_code=400)
            if not raw:
                return self.json_message("empty audio", status_code=400)
            if len(raw) > MAX_AUDIO_BYTES:
                return self.json_message("audio too large", status_code=413)

            media_id = uuid.uuid4().hex
            media_dir = hass.config.path(MEDIA_DIR_NAME)
            await hass.async_add_executor_job(
                lambda: os.makedirs(media_dir, exist_ok=True)
            )
            fpath = os.path.join(media_dir, f"{media_id}.{ext}")
            await hass.async_add_executor_job(_write_file, fpath, raw)

            return self.json(
                {
                    "media_id": media_id,
                    "url": f"/api/rongos/media/{media_id}",
                    "name": name,
                    "mime": mime_for_ext(ext),
                    "ext": ext,
                    "size": len(raw),
                }
            )

    class RongOSMediaView(HomeAssistantView):
        """按 media_id 回源返回 HA 本地音频流，客户端带 Bearer token 拉取。"""

        url = "/api/rongos/media/{media_id}"
        name = "api:rongos:media"
        requires_auth = True

        async def get(self, request: Any, media_id: str) -> web.Response:
            if not is_safe_media_id(media_id):
                return web.Response(status=400, text="bad media id")

            media_dir = hass.config.path(MEDIA_DIR_NAME)
            try:
                fname = next(
                    (f for f in os.listdir(media_dir) if f.startswith(media_id + ".")),
                    None,
                )
            except FileNotFoundError:
                return web.Response(status=404, text="not found")
            if not fname:
                return web.Response(status=404, text="not found")

            fpath = os.path.join(media_dir, fname)
            ext = fname.rsplit(".", 1)[-1]
            mime = mime_for_ext(ext) or "application/octet-stream"
            raw = await hass.async_add_executor_job(_read_file, fpath)
            return web.Response(body=raw, content_type=mime)

    hass.http.register_view(RongOSRegisterView())
    hass.http.register_view(RongOSMediaUploadView())
    hass.http.register_view(RongOSMediaView())
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from homeassistant.components import webhook

    hass.data.setdefault(DOMAIN, {"devices": {}, "webhook_id": None, "store": None})
    webhook_id = entry.data[CONF_WEBHOOK_ID]
    hass.data[DOMAIN]["webhook_id"] = webhook_id

    # 先从 storage 恢复已知设备骨架：即使当前全部离线，平台也能据此建出不可用实体，
    # 避免 HA 重启后实体被清空、注册表残留变孤儿。
    store = Store(hass, STORE_VERSION, STORE_KEY)
    hass.data[DOMAIN]["store"] = store
    try:
        raw = await store.async_load() or {}
        restored = raw.get("devices") if isinstance(raw, dict) else {}
        if isinstance(restored, dict):
            hass.data[DOMAIN]["devices"].update(restored)
            _LOGGER.info("rongos restored %d known device(s) from storage", len(restored))
    except Exception as err:  # noqa: BLE001 - 存储损坏时按空设备继续，不阻断集成
        _LOGGER.warning("rongos device storage load failed: %s", err)

    async def handle_webhook(hass_: HomeAssistant, webhook_id_: str, request: Any) -> web.Response:
        try:
            payload = await request.json()
        except ValueError:
            return web.Response(status=400, text="invalid json")

        # 纯探测包：只探活通道是否在线，不写画像、不刷心跳、不触发实体补建噪音
        if payload.get("probe"):
            return web.json_response({"ok": True, "probe": True})

        try:
            store = hass_.data[DOMAIN]["devices"]
            device, is_new = merge_into(store, payload)
        except ValueError as err:
            return web.Response(status=400, text=str(err))

        _announce(hass_, device["id"], is_new)
        hass_.async_create_task(_persist_devices(hass_))
        return web.json_response({"ok": True})

    webhook.async_register(hass, DOMAIN, "RongOS Device", webhook_id, handle_webhook)

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    from homeassistant.components import webhook

    webhook_id = entry.data.get(CONF_WEBHOOK_ID)
    if webhook_id:
        webhook.async_unregister(hass, webhook_id)

    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
