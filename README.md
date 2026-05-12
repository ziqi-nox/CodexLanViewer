# Codex LAN Viewer

一个本机局域网页，用于在同一局域网的手机上查看本机 Codex 对话，并把输入同步提交到 Codex 桌面端。

## 启动

给朋友使用时，推荐双击：

```text
start-viewer.cmd
```

启动后会自动打开连接页，里面有手机扫码二维码、局域网链接和诊断状态。

开发时也可以直接运行：

```powershell
node .\server.js
```

服务启动后会打印 `LAN:` 开头的访问地址。手机和电脑在同一个 Wi-Fi 下时，用手机浏览器打开该地址即可。

## 打包给别人

在当前目录运行：

```powershell
.\make-portable.ps1
```

打包结果：

```text
dist\CodexLanViewer\
dist\CodexLanViewer.zip
```

把 `CodexLanViewer.zip` 发给朋友即可。朋友解压后双击 `start-viewer.cmd`。

如果 Windows 防火墙弹窗，选择允许“专用网络”。否则手机可能打不开电脑上的局域网地址。

默认包不内置 Node.js；启动器会优先使用：

- 包目录里的 `node.exe`
- Codex Desktop 自带的 `%LOCALAPPDATA%\OpenAI\Codex\bin\node.exe`
- 系统 PATH 里的 `node`

如果想把本机检测到的 `node.exe` 一起打进包里，可以运行：

```powershell
.\make-portable.ps1 -IncludeNode
```

朋友电脑上仍然需要安装并登录 Codex Desktop；这个工具只是局域网网关，不能替代 Codex Desktop。

## 能看到哪些对话

- 普通对话：`CODEX_HOME\sessions`
- 归档对话：`CODEX_HOME\archived_sessions`

页面左侧/上方会显示全部对话列表，支持按标题、目录、最近消息搜索。默认不限制数量；如果想限制数量，可以设置 `CODEX_VIEWER_SESSION_LIMIT`。

消息内容会在浏览器端渲染 Markdown，支持标题、列表、引用、表格、链接、行内代码和代码块。内容会先转义再渲染，不会把对话里的任意 HTML 当成页面代码执行。

## 从网页发送任务

选中一个对话后，可以在页面底部输入文本并发送。Windows 默认实现是 `desktop-ipc` 模式：

- 后端先打开 `codex://threads/<session-id>`，让 Codex 桌面端切到对应线程。
- 然后通过 Codex Desktop 本地 IPC 管道 `\\.\pipe\codex-ipc` 提交一轮新对话。
- 发送后会等待目标会话文件里出现同一条 user 消息；如果没有出现，网页会显示发送失败，而不是假装成功。
- 因为消息是由桌面端自身提交的，所以桌面端和手机网页会看到同一条消息和回复。

页面显示的是“提交到桌面端”的状态；回复内容仍然通过会话文件轮询刷新出来。

如果需要回到旧的 CLI 方式，可以启动前设置：

```powershell
$env:CODEX_VIEWER_SEND_MODE="exec"
node .\server.js
```

旧模式会调用：

```powershell
codex exec resume --all <session-id> -
```

但旧模式不会同步显示到已经打开的 Codex 桌面端线程。

这个功能允许局域网内拿到 token 的设备触发本机 Codex 执行任务，请不要把链接发给不信任的人。

## 配置

- `PORT=8787`：指定起始端口，占用时会自动尝试下一个端口。
- `HOST=0.0.0.0`：默认监听所有网卡。
- `CODEX_HOME=C:\Users\niba\.codex`：指定 Codex 数据目录。
- `CODEX_VIEWER_TOKEN=...`：指定固定访问 token。
- `CODEX_VIEWER_CONFIG=viewer.config.json`：指定持久配置文件；未设置 token 时会自动生成并保存本机 token。
- `CODEX_VIEWER_NO_TOKEN=1`：关闭 token 校验，不建议在共享网络使用。
- `CODEX_VIEWER_SESSION_LIMIT=200`：只显示最近 200 个对话；默认 `0` 表示不限制。
- `CODEX_VIEWER_SEND_MODE=desktop-ipc`：Windows 默认发送方式；通过 Codex Desktop 本地 IPC 提交。
- `CODEX_VIEWER_SEND_MODE=desktop-ui`：备用发送方式；通过 Codex 桌面端粘贴并发送。
- `CODEX_VIEWER_SEND_MODE=exec`：旧发送方式；直接调用 `codex exec resume`。
- `CODEX_VIEWER_DESKTOP_IPC_OPEN_DELAY_MS=1400`：打开桌面线程后等待线程加载的时间。
- `CODEX_VIEWER_DESKTOP_IPC_OWNER_TIMEOUT_MS=12000`：等待桌面端接管目标线程的最长时间。
- `CODEX_VIEWER_DESKTOP_IPC_REQUEST_TIMEOUT_MS=15000`：单次 IPC 请求超时时间。
- `CODEX_VIEWER_DESKTOP_FOCUS_DELAY_MS=1600`：打开桌面线程后等待窗口聚焦的时间。
- `CODEX_VIEWER_DESKTOP_SEND_KEY=enter`：桌面端发送按键；可改成 `ctrl-enter`。
- `CODEX_VIEWER_DESKTOP_VERIFY_TIMEOUT_MS=15000`：桌面端发送后等待会话文件确认的时间。
- `CODEX_VIEWER_RUN_SANDBOX=read-only`：网页发送任务时的默认执行模式。
- `CODEX_VIEWER_MAX_PROMPT_CHARS=20000`：网页单次发送文本的最大长度。

该工具读取 Codex 的 `.jsonl` 会话文件。默认 `desktop-ipc` 发送模式不直接写入 Codex 数据目录，而是让 Codex 桌面端自己提交消息。
