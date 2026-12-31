"""协议层共享常量。

放在 protocol 叶子模块，避免 ``payload`` 反向引用集成层 ``const`` 形成循环导入；
集成层 ``const`` 再从本模块 re-export，保持单一数据源。
"""

from __future__ import annotations

# 心跳超时（秒）：超过该时长没收到上报，即判该设备离线，实体置为不可用。
# 客户端默认 15 秒上报一轮，留 4 倍余量。
OFFLINE_AFTER_SECONDS = 60
