//! OpenMinis Windows 浏览器自动化核心 (持久 CDP 常驻实例版)
//! 备注：私人用极度不稳定 Aicoding 改
//!
//! 设计要点 (已实测验证, 见 docs/specs/persistent-browser-cdp.md):
//!   - 一次性 `--dump-dom --user-data-dir` 不会持久 Cookie (进程加载完即退, 不 flush)。
//!   - 常驻 `--remote-debugging-port --user-data-dir` 会在关闭时 flush Cookie 到
//!     `Default/Network/Cookies` SQLite, 是唯一可靠的持久会话方案。
//!   - Cookie db 被常驻进程锁定, 必须单一常驻实例, 不能混用常驻 + 一次性。

use crate::logs::append_log;
use crate::sandbox::SandboxManager;
use chrono::Local;
use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use tokio::process::Child;
use tokio::time::{timeout, Duration};

#[cfg(target_os = "windows")]
#[allow(unused_imports)]
use std::os::windows::process::CommandExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserActionParams {
    pub action: String,
    pub url: Option<String>,
    pub selector: Option<String>,
    pub text: Option<String>,
    pub script: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrowserActionResult {
    pub success: bool,
    pub data: Option<String>,
    pub error: Option<String>,
}

/// 常驻 Edge 实例的内部状态。由 `Mutex` 保护，单一实例。
struct CdpState {
    child: Option<Child>,
    port: u16,
    /// 已打开的 tab 复用池 (tab target id -> url)，后续版本用于跨动作复用同一 tab。
    active_tab_id: Option<String>,
    /// 上一次浏览器动作时间戳 (Unix 秒)，用于 idle 回收。
    last_used: u64,
}

pub struct BrowserEngine {
    sandbox: Arc<SandboxManager>,
    state: tokio::sync::Mutex<CdpState>,
}

/// 浏览器运行状态快照（供前端接管同一会话/标签页，避免 iframe 重开网址）。
#[derive(Debug, Clone, Serialize)]
pub struct BrowserRuntimeSnapshot {
    pub running: bool,
    pub port: Option<u16>,
    pub active_tab_id: Option<String>,
    pub url: Option<String>,
    pub profile_dir: Option<String>,
}

/// 进程内单调递增的端口计数器，避免重启后端口碰撞。
static NEXT_PORT: AtomicU16 = AtomicU16::new(9333);

impl BrowserEngine {
    pub fn new(sandbox: Arc<SandboxManager>) -> Self {
        Self {
            sandbox,
            state: tokio::sync::Mutex::new(CdpState {
                child: None,
                port: 0,
                active_tab_id: None,
                last_used: 0,
            }),
        }
    }

    /// 浏览器持久 profile 目录 (对齐官方 WKWebsiteDataStore 持久 Cookie/session)
    fn browser_profile_dir() -> std::path::PathBuf {
        let base = std::env::var("USERPROFILE")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| std::path::PathBuf::from(r"C:\Users\Administrator"));
        base.join(".openminis").join("browser-profile")
    }

    /// 解析 Edge 可执行文件路径。
    fn edge_path() -> &'static str {
        let paths = [
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ];
        paths
            .iter()
            .find(|p| std::path::Path::new(p).exists())
            .copied()
            .unwrap_or(paths[0])
    }

    /// 当前浏览器运行状态（对齐官方 BrowserTabPool：Agent 与用户共享同一浏览器状态）。
    pub async fn runtime_snapshot(&self) -> BrowserRuntimeSnapshot {
        let st = self.state.lock().await;
        let running = st.child.is_some() && st.port != 0;
        let url = if running {
            match reqwest::get(format!("http://127.0.0.1:{}/json/list", st.port)).await {
                Ok(resp) => match resp.json::<serde_json::Value>().await {
                    Ok(tabs) => tabs
                        .as_array()
                        .and_then(|items| items.iter().find(|tab| {
                            st.active_tab_id
                                .as_deref()
                                .map(|id| tab.get("id").and_then(serde_json::Value::as_str) == Some(id))
                                .unwrap_or(false)
                        }))
                        .and_then(|tab| tab.get("url").and_then(serde_json::Value::as_str))
                        .map(|value| value.to_string()),
                    Err(_) => None,
                },
                Err(_) => None,
            }
        } else {
            None
        };
        BrowserRuntimeSnapshot {
            running,
            port: if running { Some(st.port) } else { None },
            active_tab_id: st.active_tab_id.clone(),
            url,
            profile_dir: Some(Self::browser_profile_dir().to_string_lossy().to_string()),
        }
    }

    /// 打开可见接管窗口，连接到 Agent 正在使用的同一 Edge profile（共享 Cookie / 登录态 / DOM）。
    pub async fn open_takeover_window(&self, url: String) -> Result<BrowserRuntimeSnapshot, String> {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err("仅支持接管 http/https 页面".to_string());
        }
        let port = self.ensure_started().await?;
        let (tab_id, ws_url) = self.open_tab(port, &url).await?;
        {
            let mut st = self.state.lock().await;
            st.active_tab_id = Some(tab_id.clone());
        }
        let _ = self
            .cdp_command(&ws_url, "Page.navigate", serde_json::json!({ "url": url }))
            .await;

        // 真实唤起宿主机可见 Edge 浏览器窗口，连接相同 profile 与 URL，供用户直接交互操作
        let profile_str = Self::browser_profile_dir().to_string_lossy().to_string();
        let mut visible_cmd = std::process::Command::new(Self::edge_path());
        visible_cmd.args([
            &format!("--user-data-dir={}", profile_str),
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=msEdgeSyncConfirmationDialog",
            &url,
        ]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            visible_cmd.creation_flags(0x08000000);
        }
        let _ = visible_cmd.spawn();

        Ok(self.runtime_snapshot().await)
    }

    /// 选择一个空闲端口。
    fn pick_port() -> u16 {
        let p = NEXT_PORT.fetch_add(1, Ordering::SeqCst);
        if p >= 9440 {
            NEXT_PORT.store(9333, Ordering::SeqCst);
        }
        p
    }

    /// 中断所有在途的浏览器页面加载与命令 (对标官方 browserTabPool.stopAllLoading)
    pub async fn stop_all_loading(&self) {
        let mut st = self.state.lock().await;
        if let Some(mut child) = st.child.take() {
            let _ = child.kill().await;
        }
        st.port = 0;
        st.active_tab_id = None;
    }

    /// 确保常驻 Edge 已启动且 CDP 就绪。幂等；已运行则直接返回端口。
    async fn ensure_started(&self) -> Result<u16, String> {
        // 先在无 await 的作用域内读快照，避免跨 await 持有 std Mutex guard (非 Send)。
        let existing_port = {
            let st = self.state.lock().await;
            if st.child.is_some() && st.port != 0 {
                Some(st.port)
            } else {
                None
            }
        };
        if let Some(port) = existing_port {
            let url = format!("http://127.0.0.1:{}/json/version", port);
            if let Ok(resp) = reqwest::get(&url).await {
                if resp.status().is_success() {
                    return Ok(port);
                }
            }
        }

        // 需要启动新实例
        let port = Self::pick_port();
        let profile_dir = Self::browser_profile_dir();
        let _ = std::fs::create_dir_all(&profile_dir);
        let profile_str = profile_dir.to_string_lossy().to_string();

        let mut cmd = tokio::process::Command::new(Self::edge_path());
        cmd.args([
            "--headless=new",
            "--disable-gpu",
            &format!("--user-data-dir={}", profile_str),
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-features=msEdgeSyncConfirmationDialog",
            &format!("--remote-debugging-port={}", port),
            "--remote-allow-origins=*",
            "about:blank",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(0x08000000);

        let mut child = cmd.spawn().map_err(|e| format!("无法启动常驻 Edge: {}", e))?;

        // 等待 CDP 就绪 (最多 10 秒)
        let version_url = format!("http://127.0.0.1:{}/json/version", port);
        let ready = timeout(Duration::from_secs(10), async {
            loop {
                if let Ok(resp) = reqwest::get(&version_url).await {
                    if resp.status().is_success() {
                        return true;
                    }
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        })
        .await;

        if !matches!(ready, Ok(true)) {
            let _ = child.kill().await;
            return Err("常驻 Edge 启动超时，CDP 未就绪".to_string());
        }

        let mut st = self.state.lock().await;
        st.child = Some(child);
        st.port = port;
        st.active_tab_id = None;
        append_log(&format!("[Browser] resident Edge started on port {}", port));
        Ok(port)
    }

    /// 通过 CDP HTTP 端点打开一个 tab，返回 (tab_id, webSocketDebuggerUrl)。
    async fn open_tab(&self, port: u16, url: &str) -> Result<(String, String), String> {
        // 拒绝含 CR/LF 或控制字符的 URL，防止 HTTP header 注入 (CDP 仅 loopback，但纵深防御)。
        if url.chars().any(|c| c.is_control()) {
            return Err("URL 含非法控制字符".to_string());
        }
        let client = reqwest::Client::new();
        let endpoint = format!("http://127.0.0.1:{}/json/new?{}", port, url);
        let resp = client
            .put(&endpoint)
            .send()
            .await
            .map_err(|e| format!("CDP 开 tab 失败: {}", e))?;
        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("CDP 响应解析失败: {}", e))?;
        let tab_id = body["id"]
            .as_str()
            .unwrap_or("")
            .to_string();
        let ws_url = body["webSocketDebuggerUrl"]
            .as_str()
            .unwrap_or("")
            .to_string();
        if tab_id.is_empty() || ws_url.is_empty() {
            return Err("CDP 开 tab 返回空 id/ws".to_string());
        }
        Ok((tab_id, ws_url))
    }

    /// 向指定 tab 的 WebSocket 发一条 CDP 命令并返回 JSON 结果。
        /// 通过 CDP HTTP 端点关闭指定 tab，防止积累僵尸 tab 导致 Edge 瘫痪
    async fn close_tab(&self, port: u16, tab_id: &str) {
        if tab_id.is_empty() { return; }
        let client = reqwest::Client::new();
        let endpoint = format!("http://127.0.0.1:{}/json/close/{}", port, tab_id);
        let _ = client.get(&endpoint).timeout(Duration::from_secs(3)).send().await;
    }

async fn cdp_command(
        &self,
        ws_url: &str,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, String> {
        use futures_util::{SinkExt, StreamExt};
        use tokio_tungstenite::connect_async;
        use tokio_tungstenite::tungstenite::Message;

        let (mut ws, _) = connect_async(ws_url)
            .await
            .map_err(|e| format!("CDP WebSocket 连接失败: {}", e))?;

        let id: u64 = chrono::Utc::now().timestamp_millis() as u64;
        let msg = serde_json::json!({
            "id": id,
            "method": method,
            "params": params,
        });
        ws.send(Message::text(msg.to_string()))
            .await
            .map_err(|e| format!("CDP 发送失败: {}", e))?;

        // 读取直到匹配的 id (跳过事件通知)
        let deadline = timeout(Duration::from_secs(30), async {
            loop {
                let item = ws.next().await;
                match item {
                    Some(Ok(Message::Text(text))) => {
                        let text = text.as_str();
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(text) {
                            if v.get("id").and_then(|x| x.as_u64()) == Some(id) {
                                return v;
                            }
                        }
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(e)) => return serde_json::json!({"error": format!("WS err: {}", e)}),
                    None => return serde_json::json!({"error": "WS closed"}),
                }
            }
        })
        .await;

        match deadline {
            Ok(v) => Ok(v),
            Err(_) => Err("CDP 命令超时".to_string()),
        }
    }

    /// 常驻 CDP 路径：navigate + 读正文。
    async fn cdp_navigate_get_text(&self, port: u16, url: &str) -> BrowserActionResult {
        let (tab_id, ws_url) = match self.open_tab(port, url).await {
            Ok(v) => v,
            Err(e) => return BrowserActionResult { success: false, data: None, error: Some(e) },
        };
        // 记录活跃 tab 供后续复用
        {
            let mut st = self.state.lock().await;
            st.active_tab_id = Some(tab_id.clone());
        }

        // 等待页面加载完成 (轮询 document.readyState)
        let ready_script = "document.readyState";
        let mut loaded = false;
        for _ in 0..30 {
            match self
                .cdp_command(&ws_url, "Runtime.evaluate", serde_json::json!({"expression": ready_script, "returnByValue": true}))
                .await
            {
                Ok(v) => {
                    if v["result"]["result"]["value"].as_str() == Some("complete") {
                        loaded = true;
                        break;
                    }
                }
                Err(_) => break,
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        if !loaded {
            // 未完全加载也继续尝试取正文
            append_log("[Browser] page not fully loaded, attempting text extraction anyway");
        }

        // 提取正文
        let extract_script = r#"
(() => {
  const el = document.body || document.documentElement;
  let t = el ? el.innerText : '';
  return t.slice(0, 10000);
})()
"#;
        let res = match self.cdp_command(
            &ws_url,
            "Runtime.evaluate",
            serde_json::json!({"expression": extract_script, "returnByValue": true}),
        ).await {
            Ok(v) => {
                let text = v["result"]["result"]["value"].as_str().unwrap_or("").to_string();
                BrowserActionResult { success: true, data: Some(text), error: None }
            }
            Err(e) => BrowserActionResult { success: false, data: None, error: Some(e) },
        };
        // 抓取完立即关闭该 tab，绝不堆积僵尸标签页
        self.close_tab(port, &tab_id).await;
        res
    }

    /// 常驻 CDP 路径：截图。
    async fn cdp_screenshot(&self, port: u16, url: &str) -> BrowserActionResult {
        let (tab_id, ws_url) = match self.open_tab(port, url).await {
            Ok(v) => v,
            Err(e) => return BrowserActionResult { success: false, data: None, error: Some(e) },
        };
        {
            let mut st = self.state.lock().await;
            st.active_tab_id = Some(tab_id.clone());
        }

        // 等待加载
        for _ in 0..30 {
            if let Ok(v) = self
                .cdp_command(&ws_url, "Runtime.evaluate", serde_json::json!({"expression": "document.readyState", "returnByValue": true}))
                .await
            {
                if v["result"]["result"]["value"].as_str() == Some("complete") {
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }

        let shot = self
            .cdp_command(
                &ws_url,
                "Page.captureScreenshot",
                serde_json::json!({"format": "png", "captureBeyondViewport": false}),
            )
            .await;

        let data_b64 = match shot {
            Ok(v) => v["result"]["data"].as_str().unwrap_or("").to_string(),
            Err(e) => return BrowserActionResult { success: false, data: None, error: Some(e) },
        };
        if data_b64.is_empty() {
            return BrowserActionResult { success: false, data: None, error: Some("CDP 截图返回空数据".to_string()) };
        }

        let bytes = match base64_decode(&data_b64) {
            Some(b) => b,
            None => return BrowserActionResult { success: false, data: None, error: Some("截图 base64 解码失败".to_string()) },
        };

        // 落地到沙箱附件 + 宿主缓存 (复用既有 publish 逻辑)
        let timestamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
        let filename = format!("screenshot_{}.png", timestamp);
        let minis_home = crate::sandbox::SandboxManager::get_minis_home();
        let att_dir = minis_home.join("attachments");
        let _ = std::fs::create_dir_all(&att_dir);
        let host_copy_path = att_dir.join(&filename);

        let sandbox_path = format!("/var/minis/attachments/{}", filename);
        match self.sandbox.write_sandbox_bytes(&sandbox_path, &bytes, false).await {
            Ok(()) => {}
            Err(e) => return BrowserActionResult { success: false, data: None, error: Some(format!("截图写入沙箱失败: {}", e)) },
        }
        let _ = std::fs::write(&host_copy_path, &bytes);
        BrowserActionResult {
            success: true,
            data: Some(format!("minis://attachments/{}", filename)),
            error: None,
        }
    }

    /// 执行浏览器动作。
    pub async fn handle_action(&self, params: BrowserActionParams) -> BrowserActionResult {
        let target_url = match &params.url {
            Some(u) => u.clone(),
            None => {
                return BrowserActionResult {
                    success: false,
                    data: None,
                    error: Some("缺少目标 url 参数".to_string()),
                }
            }
        };

        // 尝试常驻 CDP；失败则回退到一次性 headless (curl 降级)。
        let port = match self.ensure_started().await {
            Ok(p) => p,
            Err(e) => {
                append_log(&format!("[Browser] resident CDP unavailable: {}, falling back", e));
                return self.handle_action_fallback(params).await;
            }
        };

        let result = match params.action.as_str() {
            "navigate" | "get_text" => self.cdp_navigate_get_text(port, &target_url).await,
            "screenshot" => self.cdp_screenshot(port, &target_url).await,
            unknown => BrowserActionResult {
                success: false,
                data: None,
                error: Some(format!("不支持的浏览器操作: {}", unknown)),
            },
        };

        // 记录最近使用时间
        {
            let mut st = self.state.lock().await;
            st.last_used = chrono::Utc::now().timestamp() as u64;
        }

        // CDP 路径失败则降级
        if !result.success {
            return self.handle_action_fallback(params).await;
        }
        result
    }

    /// 降级路径：一次性 headless Edge + curl (保留原有行为)。
    async fn handle_action_fallback(&self, params: BrowserActionParams) -> BrowserActionResult {
        let target_url = match params.url {
            Some(u) => u,
            None => {
                return BrowserActionResult {
                    success: false,
                    data: None,
                    error: Some("缺少目标 url 参数".to_string()),
                }
            }
        };

        let edge_path = Self::edge_path();
        let profile_dir = Self::browser_profile_dir();
        let _ = std::fs::create_dir_all(&profile_dir);
        let profile_str = profile_dir.to_string_lossy().to_string();

        match params.action.as_str() {
            "navigate" | "get_text" => {
                let mut edge_cmd = tokio::process::Command::new(edge_path);
                edge_cmd.args([
                    "--headless=new",
                    "--disable-gpu",
                    &format!("--user-data-dir={}", profile_str),
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--dump-dom",
                    "--timeout=12000",
                    &target_url,
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
                #[cfg(target_os = "windows")]
                edge_cmd.creation_flags(0x08000000);
                edge_cmd.kill_on_drop(true);
                let edge_output = timeout(Duration::from_secs(20), edge_cmd.output()).await;

                let raw_html = match edge_output {
                    Ok(Ok(out)) if out.status.success() => String::from_utf8_lossy(&out.stdout).to_string(),
                    _ => {
                        // 用 reqwest 直接抓取 (避免 shell 字符串注入)，再交给沙箱 Python 清理。
                        match reqwest::get(&target_url).await {
                            Ok(resp) => match resp.text().await {
                                Ok(t) => t,
                                Err(e) => return BrowserActionResult { success: false, data: None, error: Some(format!("网页抓取失败: {}", e)) },
                            },
                            Err(e) => return BrowserActionResult { success: false, data: None, error: Some(format!("网页抓取失败: {}", e)) },
                        }
                    }
                };

                let b64_html = base64_encode(raw_html.as_bytes());
                let clean_script = format!(
                    "python3 -c \"\nimport sys, re, base64\nraw = base64.b64decode('{}').decode('utf-8', 'ignore')\ncleaned = re.sub(r'<(script|style|svg|noscript).*?</\\\\1>', '', raw, flags=re.DOTALL | re.IGNORECASE)\ntext = re.sub(r'<[^>]+>', ' ', cleaned)\ntext = re.sub(r'\\\\s+', ' ', text).strip()\nprint(text[:10000])\n\"",
                    b64_html
                );

                match self.sandbox.execute_shell(&clean_script, 15).await {
                    Ok(clean_res) => BrowserActionResult { success: true, data: Some(clean_res.stdout), error: None },
                    Err(e) => BrowserActionResult { success: false, data: None, error: Some(e) },
                }
            }

            "screenshot" => {
                let timestamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
                let filename = format!("screenshot_{}.png", timestamp);
                let minis_home = crate::sandbox::SandboxManager::get_minis_home();
                let att_dir = minis_home.join("attachments");
                let _ = std::fs::create_dir_all(&att_dir);
                let host_copy_path = att_dir.join(&filename);

                let host_tmp = std::env::var("TEMP").unwrap_or_else(|_| r"C:\Users\Administrator\AppData\Local\Temp".to_string());
                let host_tmp_path = std::path::PathBuf::from(&host_tmp).join(&format!("openminis_{}", filename));
                let host_tmp_str = host_tmp_path.to_string_lossy().to_string();

                let mut edge_shot_cmd = tokio::process::Command::new(edge_path);
                edge_shot_cmd.args([
                    "--headless=new",
                    "--disable-gpu",
                    &format!("--user-data-dir={}", profile_str),
                    "--no-first-run",
                    "--no-default-browser-check",
                    &format!("--screenshot={}", host_tmp_str),
                    "--window-size=1280,800",
                    "--timeout=15000",
                    &target_url,
                ]);
                #[cfg(target_os = "windows")]
                edge_shot_cmd.creation_flags(0x08000000);

                edge_shot_cmd.kill_on_drop(true);
                let edge_shot = timeout(Duration::from_secs(25), edge_shot_cmd.output()).await;

                match edge_shot {
                    Ok(Ok(out)) if out.status.success() => {
                        let bytes = std::fs::read(&host_tmp_path).unwrap_or_default();
                        let _ = std::fs::remove_file(&host_tmp_path);
                        if bytes.is_empty() {
                            return BrowserActionResult { success: false, data: None, error: Some("Edge 截图文件为空".to_string()) };
                        }
                        let sandbox_path = format!("/var/minis/attachments/{}", filename);
                        match self.sandbox.write_sandbox_bytes(&sandbox_path, &bytes, false).await {
                            Ok(()) => {}
                            Err(e) => return BrowserActionResult { success: false, data: None, error: Some(format!("截图写入沙箱失败: {}", e)) },
                        }
                        let _ = std::fs::write(&host_copy_path, &bytes);
                        BrowserActionResult { success: true, data: Some(format!("minis://attachments/{}", filename)), error: None }
                    }
                    _ => BrowserActionResult { success: false, data: None, error: Some("Edge 截图失败，未生成可用图片".to_string()) },
                }
            }
            unknown => BrowserActionResult { success: false, data: None, error: Some(format!("不支持的浏览器操作: {}", unknown)) },
        }
    }
}

fn base64_encode(input: &[u8]) -> String {
    const CHARSET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut buf = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        buf.push(CHARSET[(b0 >> 2) as usize] as char);
        buf.push(CHARSET[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            buf.push(CHARSET[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            buf.push('=');
        }
        if chunk.len() > 2 {
            buf.push(CHARSET[(b2 & 0x3f) as usize] as char);
        } else {
            buf.push('=');
        }
    }
    buf
}

/// 极简 base64 解码 (标准字符集, 忽略空白)。
fn base64_decode(input: &str) -> Option<Vec<u8>> {
    const CHARSET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut rev = [0u8; 256];
    for (i, &c) in CHARSET.iter().enumerate() {
        rev[c as usize] = i as u8;
    }
    let mut acc: u32 = 0;
    let mut bits = 0u32;
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    for &b in input.as_bytes() {
        if b == b'=' || b == b'\n' || b == b'\r' || b == b' ' || b == b'\t' {
            continue;
        }
        if !(b.is_ascii() && rev[b as usize] < 64) {
            return None;
        }
        acc = (acc << 6) | rev[b as usize] as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}
