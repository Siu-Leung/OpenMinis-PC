# OpenMinis-PC 进化报告

> 基线：`v1.13.0.35` / commit `fbc1ec3` / tag `v1.13.0.35`
> 更新日期：2026-09-06
> 依据：当前代码、已通过的 GitHub Actions、实测结果、官方 OpenMinis Android/iOS 实现

---

## 1. 定位

OpenMinis-PC 是官方 OpenMinis 的 Windows 移植，定位为**模型无关的 Windows 本地行动层**：WSL2 隔离沙箱、BYOM、工具调用、持久记忆、本地资产。它不是一个普通聊天客户端。

当前状态：**用户感知的功能问题已全部关闭，进入"可信工程底座"阶段**。

---

## 2. 已解决（Verified）—— 本轮 `.32`–`.35` 实际交付

以下每一项都经过代码实现、review 和 CI 验证，可复现：

| 版本 | 内容 | 验证 |
|:---|:---|:---|
| `.32` | 结构化图片发布（`publish_image` 工具，签名校验 + UUID 宿主缓存） | 4 轮 review + CI |
| `.32` | 可见流式输出（RAF 缓冲 + generation token + stream_id 隔离） | 官方对照审计 + CI |
| `.32` | 会话运行状态动画（`activeStreamSessionRef` 按会话 ID 关联） | CI |
| `.33` | 沙箱非特权执行（minis 用户降权 + 命令拦截 + 路径限制 + symlink 防护 + turn 门禁） | 实测 mount 被内核拒绝 + CI |
| `.34` | 小电脑历史恢复 + 展开态前后导航（对齐官方 `ToolLiveSheet` 事件模型） | 2 轮 review + CI |
| `.35` | 持久 CDP 浏览器（常驻 Edge + `--user-data-dir` 持久 Cookie + 连续操作同一页面） | CDP 协议实测 + 2 轮 review + CI |

**本轮核心结论（实测，非宣称）**：
- 一次性 headless Edge 不持久 Cookie；常驻 `--remote-debugging-port` 实例才在关闭时 flush 到 `Default/Network/Cookies` SQLite（`testcookie2` 实测存活）。
- CDP 的 `Runtime.evaluate` / `Page.captureScreenshot` 命令用 Python 对真实 Edge 152 全部验证通过。

---

## 3. 进行中（In Progress）

无。所有已开工的版本均已完成并发布。

---

## 4. 规划（Planned）—— 进化方向

所有用户感知问题关闭后，下一阶段主线是**可信工程底座**，把审计遗留的"宣称"变成"实证"：

```
安全底座收官 → 能力真伪校正 → 可维护性
```

### 4.1 安全底座收官（下一版本 `.36`）

| 项 | 现状 | 目标 |
|:---|:---|:---|
| CSP | `tauri.conf.json` `csp: null` | 配置非空 CSP，以真实图片/附件/更新检查回归验证 |
| Capabilities | 无 capabilities 文件 | 按窗口划分最小权限 |
| 剪贴板读取 | Agent 可直接读宿主剪贴板，无确认 | 建立显式确认协议 |
| 备份选项 | `include_providers`/`include_env` 只写 manifest，未真正备份内容 | 落实真实备份/恢复，或明确降级为不可用 |

### 4.2 能力真伪校正（`.37`）

| 项 | 现状 | 目标 |
|:---|:---|:---|
| MCP | 仅配置 CRUD，无协议客户端、无 Agent 注册 | 实现 stdio 客户端并动态注册工具，或继续明确标为"配置预览" |
| 浏览器交互 | 仅 navigate/get_text/screenshot；无 click/type/scroll | 用已就绪的 CDP 基础设施补 Input 域操作 |
| 小电脑实时画面 | 截图快照，非实时 | 接持久浏览器同一会话的真实快照 |

### 4.3 可维护性（`.38+`）

| 项 | 现状 | 目标 |
|:---|:---|:---|
| `App.tsx` | 5110 行（仍在增长） | 拆为 UI / Session / Agent Runtime 三个状态边界 |
| 前端测试 | 0 个 | 先覆盖版本比较、消息聚合、队列、Provider 迁移 |
| Rust 测试 | 21 个 | 为历史 Bug 建立回归测试 |

---

## 5. 受阻（Blocked）

- **本地 Rust 编译**：MSYS `link.exe` 抢占 MSVC 链接器，`cargo build/check` 无法本地运行。Windows GitHub Actions 是权威编译环境，新 Rust 依赖只能靠 CI 慢迭代验证。
- **iframe 站点限制**：`X-Frame-Options` / `CSP frame-ancestors` 无法靠前端参数绕过，用户接管需改用真实 Edge 窗口（阶段 D 规划）。

---

## 6. 验收门槛（每个发布版本）

- 功能代码、版本字段、README、开发日志一致。
- 新行为有聚焦测试；历史 Bug 不以人工记忆作为唯一防线。
- `npm run build` 通过。
- GitHub Actions `cargo test --locked` 通过。
- Tauri Windows 安装包构建通过。
- Release tag 指向经过验证的 commit。
- setup EXE、MSI、portable EXE 三个资产存在且名称正确。
- 未完成能力在文档中明确标记，不以路线图冒充实现。

---

## 7. 版本记录

| 版本 | 日期 | 主题 |
|:---|:---|:---|
| v1.13.0.31 | 2026-09-06 | DPAPI 凭据加密、明文迁移 |
| v1.13.0.32 | 2026-09-06 | 图片发布、可见流式、会话动画、请求隔离 |
| v1.13.0.33 | 2026-09-06 | 沙箱非特权执行、宿主穿透封闭 |
| v1.13.0.34 | 2026-09-06 | 小电脑历史恢复与导航对齐 ToolLiveSheet |
| v1.13.0.35 | 2026-09-06 | 持久 CDP 浏览器、常驻 Edge 与持久会话 |

备份分支：`backup/v1.13.0.35`（已知问题全部关闭时的稳定锚点）。
