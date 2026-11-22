# 绘图工坊和现有 Unity 工程的本机连接

Unity 桥接启动后把 `endpoint.json` 写到当前工程的 `Library/OssastraWorkshop2D/`。文件包含 `protocol`、`port`、`token` 和工程绝对路径 `project`。用户在工坊选择工程，工坊核对路径后仅向 `http://127.0.0.1:<port>/v1/` 请求，Token 由桌面主进程持有。请求使用 `Authorization: Bearer <token>`，协议版本为 `1`。

| 方法 | 路径 | 请求与响应 |
|---|---|---|
| GET | `state` | 返回 `scene`、`sceneId`、`session`、`play`、`paused`、`status` 和 `frame`。帧状态含 `id`、`width`、`height`、`capturedAt`、`ageMs`、`source`。 |
| GET | `targets` | 返回当前场景实际支持的 `targets`。各目标包含 `target`（GUID）、`path`、`name`、`width`、`height`、标准化根 `rootX`／`rootY`、`sha256`、`uses`、`cellSize`、`layout` 和 `readOnly`。 |
| GET | `frame?after=<id>&width=960&fps=4` | 返回最新 PNG 或 `204`。`X-Workshop-Frame`、`X-Workshop-Captured-At`、`X-Workshop-Source` 是帧编号、Unix 毫秒和来源。 |
| POST | `preview` | `sceneId`、`session`、`target`、`version`、`png`（Base64）、`sha256`、`width`、`height`、`rootX`、`rootY`。预览版本单调递增。 |
| POST | `cancel` | 使用同一个场景、会话、目标身份和更新版本。 |
| POST | `commit` | 使用候选身份和 `expectedSha256`。正式应用从当前目标的文件指纹出发，保留原 Unity `.meta` 与导入配置。可使用已经成功暂存的候选。 |
| POST | `disconnect` | 传 `session`，释放该会话拥有的临时显示。 |

JSON 响应以 `ok` 表示结果，错误携带 `error` 或 `message`。根坐标按整张 PNG 宽高归一化，首条地编路径要求原尺寸与原根。工坊的自由尺寸和裁切仍可写为普通透明 PNG。正式应用时如源和成品路径相同，先为源保存独立编辑基底。

Unity 负责实际成片、素材渲染绑定、导入与还原。Game 视口的实际捕获标为 `gameview`，诊断相机画面标为 `camera`。帧来源和时效由界面分别显示。桌面暂停显示时仍可查询状态，让会话持续存活。
