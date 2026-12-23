# rongos-protocol

RongOS 设备接入的共享协议库：设备画像规范化、设备类型识别、命令动作白名单、载荷校验。
纯 Python，无第三方依赖，独立于 Home Assistant 运行时，供集成层与各平台客户端共同复用。

## 安装

```bash
pip install rongos-protocol
```

## 公共接口

- `identify_device_type(data, fallback=None)` —— 自报类型优先，画像兜底推断。
- `normalize_profile(data)` —— 校验并规范化上报画像。
- `merge_into(store, data)` —— 合并进设备存储，返回 `(设备条目, 是否新设备)`。
- `validate_command(data)` —— 规范化命令事件。
- `allowed_actions(type)` / `ACTION_LABELS` / `DEVICE_ACTIONS` —— 动作白名单与标签。

## 开发

```bash
pip install -e .
pytest ../tests
```
