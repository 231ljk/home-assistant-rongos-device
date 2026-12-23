"""测试引导：把集成目录加入 sys.path，以便直接导入内联协议子包。"""

from __future__ import annotations

import sys
from pathlib import Path

_INTEGRATION = Path(__file__).parent.parent / "custom_components" / "rongos_device"
if str(_INTEGRATION) not in sys.path:
    sys.path.insert(0, str(_INTEGRATION))
