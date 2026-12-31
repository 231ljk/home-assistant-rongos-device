"""设备类型与动作定义（独立于 Home Assistant，可单独发 PyPI）。"""

from __future__ import annotations

#: 已知设备类型：客户端编译目标自报优先，缺失/非法时由画像推断兜底
KNOWN_TYPES: list[str] = ["tv", "pc", "phone", "tablet", "harmony", "server"]

DEVICE_TYPE_LABELS: dict[str, str] = {
    "tv": "电视",
    "pc": "电脑",
    "phone": "手机",
    "tablet": "平板",
    "harmony": "鸿蒙设备",
    "server": "无桌面主机",
}

#: 每种设备类型允许的命令动作，决定集成里生成哪些按钮实体
DEVICE_ACTIONS: dict[str, list[str]] = {
    "tv": [
        "home", "system_home", "back", "up", "down", "left", "right", "ok", "menu", "recent",
        "volume_up", "volume_down", "mute", "set_volume", "power",
        "launch_app", "install_app", "uninstall_app", "screenshot", "notify", "open_settings",
        "play_music", "play_url", "media_play", "media_pause", "media_next", "media_previous", "media_stop",
        "ring", "ring_stop", "notify_sound",
    ],
    "pc": [
        "lock", "sleep", "volume_up", "volume_down", "mute", "screenshot", "notify",
        "play_music", "play_url", "media_play", "media_pause", "media_next", "media_previous", "media_stop",
        "ring", "ring_stop", "notify_sound",
    ],
    "phone": [
        "home", "back", "lock", "recent",
        "volume_up", "volume_down", "mute", "set_volume",
        "launch_app", "notify", "open_settings",
        "notifications", "quick_settings", "power_dialog",
        "play_music", "play_url", "media_play", "media_pause", "media_next", "media_previous", "media_stop",
        "mic_start", "mic_stop",
        "call_accept", "call_decline",
        "clipboard_copy", "clipboard_paste", "sms_copy_code",
        "ring", "ring_stop", "notify_sound",
    ],
    # 平板为触屏移动设备，操控动作与手机同款；多数平板无通话模块，不开放接听/挂断
    "tablet": [
        "home", "back", "lock", "recent",
        "volume_up", "volume_down", "mute", "set_volume",
        "launch_app", "notify", "open_settings",
        "notifications", "quick_settings", "power_dialog",
        "play_music", "play_url", "media_play", "media_pause", "media_next", "media_previous", "media_stop",
        "mic_start", "mic_stop",
        "clipboard_copy", "clipboard_paste",
        "ring", "ring_stop", "notify_sound",
    ],
    "harmony": [
        "home", "back", "volume_up", "volume_down", "mute", "notify",
        "play_music", "play_url", "media_play", "media_pause", "media_next", "media_previous", "media_stop",
        "ring", "ring_stop", "notify_sound",
    ],
    # 无桌面主机（server / NAS / 网关 / 无显示器设备）：只做上报与轻量命令，不碰系统操作
    "server": ["notify", "ping", "reconnect"],
}

DEFAULT_ACTIONS: list[str] = ["volume_up", "volume_down", "mute", "notify"]

#: 远端输入动作：由主控端在远程会话里带坐标下发，不在面板生成固定按钮实体，
#: 仅在命令下发白名单里放行。
REMOTE_INPUT_ACTIONS: set[str] = {"gesture_click", "gesture_swipe"}

#: 全局允许动作全集：客户端上报的动作必须落在这个集合内才会生成按钮/下发命令，
#: 防止任意 shell / 系统操作经事件通道进入。
ALLOWED_ACTIONS: set[str] = {
    action for actions in DEVICE_ACTIONS.values() for action in actions
} | set(DEFAULT_ACTIONS) | REMOTE_INPUT_ACTIONS

ACTION_LABELS: dict[str, str] = {
    "home": "主桌面",
    "system_home": "返回系统桌面",
    "back": "返回",
    "up": "向上",
    "down": "向下",
    "left": "向左",
    "right": "向右",
    "ok": "确定",
    "menu": "菜单",
    "recent": "最近任务",
    "volume_up": "音量加",
    "volume_down": "音量减",
    "mute": "静音",
    "set_volume": "音量",
    "power": "电源",
    "launch_app": "打开应用",
    "open_settings": "系统设置",
    "install_app": "安装应用",
    "uninstall_app": "卸载应用",
    "lock": "锁屏",
    "sleep": "休眠",
    "screenshot": "截图",
    "notify": "发通知",
    "ping": "心跳",
    "reconnect": "重连",
    "gesture_click": "远端点击",
    "gesture_swipe": "远端滑动",
    "notifications": "通知栏",
    "quick_settings": "快捷设置",
    "power_dialog": "电源菜单",
    "play_music": "播放指定歌曲",
    "play_url": "播放链接音频",
    "media_play": "媒体播放",
    "media_pause": "媒体暂停",
    "media_next": "下一首",
    "media_previous": "上一首",
    "media_stop": "媒体停止",
    "mic_start": "开始拾音",
    "mic_stop": "停止拾音",
    "call_accept": "接听来电",
    "call_decline": "挂断来电",
    "clipboard_copy": "复制到剪贴板",
    "clipboard_paste": "粘贴文本",
    "sms_copy_code": "复制验证码",
    "ring": "远程响铃",
    "ring_stop": "停止响铃",
    "notify_sound": "提示音",
}


def allowed_actions(device_type: str) -> list[str]:
    """返回某类型允许的动作表；未知类型退回默认动作集。"""
    return DEVICE_ACTIONS.get(device_type, DEFAULT_ACTIONS)
