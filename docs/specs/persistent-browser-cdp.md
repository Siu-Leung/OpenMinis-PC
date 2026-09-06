# OpenMinis Windows 持久浏览器设计 (v1.13.0.35)

日期：2026-09-06
状态：Planned → In Progress
对标：官方 iOS `BrowserUse/` 子系统（`BrowserUseManager` + `BrowserTabPool` + `CookieBackupStore`）

## 问题

当前 `browser_use` 工具每次调用都启动一个**全新的 headless Edge**（`--headless=new --dump-dom` 或 `--screenshot`），用完即销毁：

- 无 Cookie 持久化 → 每次都要重新登录，登录态在 headless 下也无法通过手势建立。
- 无 localStorage/sessionStorage 连续性。
- 无 tab 池、无页面状态跨动作保留（click 后 navigate 重新开新进程）。
- "接管"按钮打开的是另一套 iframe 内置浏览器，不是 Agent 实际操作的页面，且被 `X-Frame-Options`/`CSP frame-ancestors` 拦死。

## 目标

对标官方手机版的"持久会话浏览器"，交付：

1. **持久用户数据目录**：Edge `--user-data-dir` 指向 `%USERPROFILE%/.openminis/browser-profile/`，Cookie/localStorage 跨调用保留。
2. **持久 CDP 浏览器实例**：常驻一个 `--remote-debugging-port` Edge，通过 CDP 维护 tab 池，支持 `navigate`/`get_text`/`screenshot`/`click`/`type`/`scroll`/`evaluate` 连续操作同一页面。
3. **Cookie 备份/恢复**：对标 `CookieBackupStore`，每次 browser 动作前快照 Cookie 到 Netscape cookies.txt，动作后恢复缺失登录态（防 ITP/headless 丢失）。
4. **用户接管**：真实打开 Agent 正在操作的页面（用持久 profile 的 Cookie），让用户登录/操作，登录态回灌自动化。

## 方案

### 阶段 A：持久 profile（低风险，先做）

给现有 `handle_action` 的所有 Edge 调用加 `--user-data-dir=<profile>` 参数。单一改动即可让 Cookie/localStorage 跨调用保留。

- profile 路径：`%USERPROFILE%/.openminis/browser-profile`
- 必须带 `--no-first-run --no-default-browser-check`，避免首次运行弹窗
- headless 模式下 Cookie 是否持久需实测（headless=new 默认保留 user-data-dir 的 Cookie，但需确认 profile 加锁：同一 profile 不能同时被两个 Edge 进程占用）

### 阶段 B：持久 CDP 实例 + tab 池（核心）

引入 WebSocket 客户端依赖 `tokio-tungstenite`，维护一个常驻 Edge：

- 启动：`msedge --headless=new --remote-debugging-port=9222 --user-data-dir=<profile> --no-first-run --disable-gpu`
- 通过 `http://127.0.0.1:9222/json` 获取 target 列表，`/json/new` 开新 tab
- 每个 tab 建立 WebSocket 连接，发 `Page.navigate`、`Runtime.evaluate`、`Page.captureScreenshot`、`Input.dispatchMouseEvent`、`Input.insertText`、`Input.dispatchKeyEvent`
- `BrowserEngine` 变成有状态单例（`Arc<Mutex<CdpSession>>`），tab 池按 session/调用复用

### 阶段 C：Cookie 备份/恢复（对标 CookieBackupStore）

- 用 CDP `Network.getCookies` 读全量 Cookie，`Network.setCookies` 恢复
- 快照到 `%USERPROFILE%/.openminis/browser-cookies/<domain>.txt`（Netscape 格式）
- 每次 browser 动作前 sync（60s 节流），恢复缺失 Cookie

### 阶段 D：用户接管（真实页面）

- 前端"接管"按钮 → Rust 打开一个**带持久 profile 的可见 Edge 窗口**（非 headless）指向 Agent 当前 URL
- 用户登录/操作 → Cookie 写回 profile → Agent 下次动作拿到登录态

## 验收标准

- 连续两次 `browser_use navigate` 到同一站点，第二次保留第一次的 Cookie（登录态不丢）。
- `click`/`type`/`scroll` 作用在同一 tab 上（不是每次新开进程）。
- 用户接管窗口登录后，Agent 后续动作能拿到登录态。
- 不破坏现有 `navigate`/`get_text`/`screenshot` 的降级 curl 路径。

## 风险

- **profile 锁**：常驻 CDP Edge 与一次性 headless Edge 不能共用 profile（SQLite 锁）。需统一为单一常驻实例。
- **端口冲突**：9222 可能被占，需动态选端口。
- **Edge 版本差异**：`--headless=new` 与 CDP 的兼容性需实测（Windows 自带 Edge 版本）。
- **资源占用**：常驻进程需 idle 回收策略。
- **依赖**：`tokio-tungstenite` 引入，需在 Cargo.toml 加 websocket 能力。

## 边界

- 本版本聚焦**持久会话 + Cookie + 连续操作**，不承诺"实时画面推流"（小电脑实时画面仍是截图快照，CDP 可做到更快的截图，但不是视频流）。
- 用户接管打开的是真实 Edge 窗口，不是 iframe（iframe 受站点安全策略限制，无法绕过）。
