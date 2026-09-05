//! OpenMinis Windows 工具调用分发器 (加固审计与 Native Offload 版)
//! 备注：Windows 测试版 (Experimental)

use crate::browser::{BrowserActionParams, BrowserEngine};
use crate::env_vars::EnvVarManager;
use crate::memory::{MemoryCategory, MemoryStore};
use crate::offloads::WindowsOffload;
use crate::providers::{ProviderManager, ProviderRecord};
use crate::sandbox::SandboxManager;
use serde_json::{json, Value};
use std::sync::Arc;
use uuid::Uuid;

pub struct ToolDispatcher {
    pub sandbox: Arc<SandboxManager>,
    pub browser: Arc<BrowserEngine>,
    pub memory: Arc<MemoryStore>,
    pub providers: Arc<ProviderManager>,
    pub env_vars: Arc<EnvVarManager>,
}

impl ToolDispatcher {
    pub fn new(sandbox: Arc<SandboxManager>, browser: Arc<BrowserEngine>, memory: Arc<MemoryStore>, providers: Arc<ProviderManager>, env_vars: Arc<EnvVarManager>) -> Self {
        Self { sandbox, browser, memory, providers, env_vars }
    }

    /// 分发执行 LLM 的 Tool Call
    pub async fn dispatch(&self, tool_name: &str, arguments: Value) -> Value {
        match tool_name {
            "shell_execute" => {
                let cmd = arguments.get("command").and_then(|v| v.as_str()).unwrap_or("");
                let timeout_secs = arguments.get("timeout").and_then(|v| v.as_u64()).unwrap_or(60);

                // 注入用户配置的环境变量前缀 (export KEY='VALUE'; ...)
                let inject = self.env_vars.build_inject_prefix();
                let full_cmd = format!("{}{}", inject, cmd);

                match self.sandbox.execute_shell(&full_cmd, timeout_secs).await {
                    Ok(res) => json!({
                        "exit_code": res.exit_code,
                        "stdout": res.stdout,
                        "stderr": res.stderr,
                        "offload_path": res.offload_path,
                    }),
                    Err(err) => json!({
                        "error": err,
                        "exit_code": -1
                    }),
                }
            }

            "file_read" => {
                let path = arguments.get("path").and_then(|v| v.as_str()).unwrap_or("");
                match self.sandbox.read_sandbox_file(path).await {
                    Ok(content) => {
                        let truncated = if content.chars().count() > 15000 {
                            let head: String = content.chars().take(15000).collect();
                            format!("{}\n\n... [文件内容过长已截断，仅显示前 15000 字符]", head)
                        } else {
                            content
                        };
                        json!({
                            "path": path,
                            "content": truncated
                        })
                    }
                    Err(err) => json!({
                        "error": err
                    }),
                }
            }

            "file_write" => {
                let path = arguments.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let content = arguments.get("content").and_then(|v| v.as_str()).unwrap_or("");
                let append = arguments.get("append").and_then(|v| v.as_bool()).unwrap_or(false);

                match self.sandbox.write_sandbox_file(path, content, append).await {
                    Ok(_) => json!({
                        "success": true,
                        "path": path,
                        "minis_url": format!("minis://{}", path.trim_start_matches("/var/minis/"))
                    }),
                    Err(err) => json!({
                        "error": err
                    }),
                }
            }

            "file_edit" => {
                let path = arguments.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let old_str = arguments.get("old_string").and_then(|v| v.as_str()).unwrap_or("");
                let new_str = arguments.get("new_string").and_then(|v| v.as_str()).unwrap_or("");

                match self.sandbox.read_sandbox_file(path).await {
                    Ok(content) => {
                        if !content.contains(old_str) {
                            return json!({ "error": "old_string 在目标文件中未找到" });
                        }
                        let replaced = content.replacen(old_str, new_str, 1);
                        match self.sandbox.write_sandbox_file(path, &replaced, false).await {
                            Ok(_) => json!({ "success": true, "path": path }),
                            Err(e) => json!({ "error": e }),
                        }
                    }
                    Err(e) => json!({ "error": e }),
                }
            }

            "publish_image" => {
                const MAX_IMAGE_BYTES: usize = 25 * 1024 * 1024;
                let path = arguments.get("path").and_then(Value::as_str).unwrap_or("");
                let name = match publishable_image_name(path) {
                    Ok(name) => name,
                    Err(error) => return json!({ "success": false, "error": error }),
                };
                let bytes = match self.sandbox.read_sandbox_bytes(path, MAX_IMAGE_BYTES).await {
                    Ok(bytes) => bytes,
                    Err(error) => return json!({ "success": false, "error": error }),
                };
                let detected = match detect_image_extension(&bytes) {
                    Some(extension) if image_extension_matches(name, extension) => extension,
                    Some(_) => {
                        return json!({
                            "success": false,
                            "error": "图片扩展名与真实文件格式不匹配"
                        })
                    }
                    None => {
                        return json!({
                            "success": false,
                            "error": "文件内容不是受支持的图片格式"
                        })
                    }
                };

                let published_name = published_image_name(detected);
                let host_path = SandboxManager::get_minis_home()
                    .join("attachments")
                    .join(&published_name);
                if let Some(parent) = host_path.parent() {
                    if let Err(error) = std::fs::create_dir_all(parent) {
                        return json!({ "success": false, "error": format!("创建附件缓存失败: {}", error) });
                    }
                }
                if let Err(error) = std::fs::write(&host_path, &bytes) {
                    return json!({ "success": false, "error": format!("缓存附件失败: {}", error) });
                }
                json!({
                    "success": true,
                    "data": format!("minis://attachments/{}", published_name),
                    "media_type": format!("image/{}", if detected == "jpg" { "jpeg" } else { detected }),
                    "size_bytes": bytes.len(),
                    "message": "图片已发布到当前回复"
                })
            }

            "browser_use" => {
                let action = arguments.get("action").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let url = arguments.get("url").and_then(|v| v.as_str()).map(|s| s.to_string());
                let selector = arguments.get("selector").and_then(|v| v.as_str()).map(|s| s.to_string());
                let text = arguments.get("text").and_then(|v| v.as_str()).map(|s| s.to_string());
                let script = arguments.get("script").and_then(|v| v.as_str()).map(|s| s.to_string());

                let params = BrowserActionParams {
                    action,
                    url,
                    selector,
                    text,
                    script,
                };
                let res = self.browser.handle_action(params).await;
                json!({
                    "success": res.success,
                    "data": res.data,
                    "error": res.error
                })
            }

            "open_terminal" => {
                let init_cmd = arguments.get("command").and_then(|v| v.as_str()).map(|s| s.to_string());
                match self.sandbox.launch_interactive_terminal(init_cmd) {
                    Ok(_) => json!({ "success": true, "message": "已成功唤起独立交互终端窗口" }),
                    Err(e) => json!({ "error": e }),
                }
            }

            "memory_write" => {
                let category = arguments.get("category").and_then(|v| v.as_str()).unwrap_or("fact");
                let content = arguments.get("content").and_then(|v| v.as_str()).unwrap_or("");
                let cat = match category {
                    "preference" => MemoryCategory::UserPreference,
                    "project" => MemoryCategory::ProjectContext,
                    "skill" => MemoryCategory::LearnedSkill,
                    "todo" => MemoryCategory::ActionItem,
                    _ => MemoryCategory::Fact,
                };
                match self.memory.write_memory(cat, content) {
                    Ok(id) => json!({ "success": true, "id": id }),
                    Err(e) => json!({ "error": e }),
                }
            }

            "memory_search" => {
                let query = arguments.get("query").and_then(|v| v.as_str()).unwrap_or("");
                match self.memory.search_memory(query) {
                    Ok(results) => json!({ "results": results }),
                    Err(e) => json!({ "error": e }),
                }
            }

            // --- Windows Native Offloads ---
            "clipboard_read" => {
                let mut cmd = std::process::Command::new("powershell.exe");
                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                cmd.args(["-NoProfile", "-Command", "Get-Clipboard"]);
                match cmd.output() {
                    Ok(out) => json!({ "clipboard_text": String::from_utf8_lossy(&out.stdout).trim() }),
                    Err(e) => json!({ "error": format!("读取剪贴板失败: {}", e) }),
                }
            }

            "clipboard_write" => {
                let text = arguments.get("text").and_then(|v| v.as_str()).unwrap_or("");
                let mut cmd = std::process::Command::new("powershell.exe");
                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x08000000);
                }
                let clean = text.replace('\'', "''");
                cmd.args(["-NoProfile", "-Command", &format!("Set-Clipboard -Value '{}'", clean)]);
                match cmd.output() {
                    Ok(_) => json!({ "success": true, "message": "已写入 Windows 剪贴板" }),
                    Err(e) => json!({ "error": format!("写入剪贴板失败: {}", e) }),
                }
            }

            "system_notification" => {
                let title = arguments.get("title").and_then(|v| v.as_str()).unwrap_or("OpenMinis 通知");
                let message = arguments.get("message").and_then(|v| v.as_str()).unwrap_or("");
                WindowsOffload::send_notification(title, message);
                json!({ "success": true, "message": "已触发 Windows 原生通知" })
            }

            "system_info" => {
                let summary = WindowsOffload::get_system_summary();
                json!({ "success": true, "system_info": summary })
            }

            "win_open" => {
                let target = arguments.get("url").or(arguments.get("path")).and_then(|v| v.as_str()).unwrap_or("");
                if target.contains('&') || target.contains('|') || target.contains(';') || target.contains('`') || target.contains('$') || target.contains('\n') {
                    return json!({ "error": "安全拦截: 目标参数包含非法命令控制字符" });
                }

                if target.starts_with("http://") || target.starts_with("https://") {
                    #[cfg(target_os = "windows")]
                    {
                        let _ = std::process::Command::new("rundll32.exe")
                            .args(["url.dll,FileProtocolHandler", target])
                            .spawn();
                    }
                    json!({ "opened": target })
                } else {
                    json!({ "error": "win_open 仅支持安全打开以 http:// 或 https:// 开头的网络链接" })
                }
            }

            // --- 供应商管理 (Agent 可读写) ---
            "list_providers" => {
                match self.providers.list_provider_summaries() {
                    Ok(summaries) => json!({
                        "success": true,
                        "providers": summaries,
                        "count": summaries.len(),
                    }),
                    Err(e) => json!({ "error": e }),
                }
            }

            "add_provider" => {
                let name = arguments.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let provider_url = arguments.get("provider_url").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let api_key = arguments.get("api_key").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let models = arguments
                    .get("models")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|m| m.as_str().map(|s| s.to_string())).collect::<Vec<_>>())
                    .unwrap_or_default();
                let auto_append_v1 = arguments.get("auto_append_v1").and_then(|v| v.as_bool());

                if name.trim().is_empty() {
                    return json!({ "error": "供应商名称不能为空" });
                }
                if provider_url.trim().is_empty() {
                    return json!({ "error": "供应商 API 地址不能为空" });
                }

                let record = ProviderRecord {
                    id: String::new(),
                    name,
                    provider_url,
                    api_key,
                    models,
                    provider_type: None,
                    auto_append_v1,
                    custom_user_agent: None,
                    api_format: None,
                    is_azure: None,
                    image_generation: None,
                    latency_ms: None,
                };

                match self.providers.add_provider(record) {
                    Ok(saved) => json!({
                        "success": true,
                        "provider": saved.to_summary(),
                        "message": "供应商已添加",
                    }),
                    Err(e) => json!({ "error": e }),
                }
            }

            unknown => json!({
                "error": format!("未实现的工具: {}", unknown)
            }),
        }
    }
}

fn published_image_name(detected: &str) -> String {
    format!("{}.{}", Uuid::new_v4(), detected)
}

fn publishable_image_name(path: &str) -> Result<&str, String> {
    const PREFIX: &str = "/var/minis/attachments/";
    let name = path
        .strip_prefix(PREFIX)
        .ok_or_else(|| "只能发布 /var/minis/attachments/ 下的图片".to_string())?;
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err("附件路径必须指向 attachments 根目录中的单个文件".to_string());
    }
    let extension = name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .ok_or_else(|| "图片文件缺少扩展名".to_string())?;
    if !matches!(extension.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp") {
        return Err("仅支持发布 PNG、JPEG、GIF 或 WebP 图片".to_string());
    }
    Ok(name)
}

fn detect_image_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        Some("png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

fn image_extension_matches(name: &str, detected: &str) -> bool {
    let extension = name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default();
    extension == detected || (detected == "jpg" && extension == "jpeg")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publishable_image_path_accepts_attachment_file() {
        assert_eq!(
            publishable_image_name("/var/minis/attachments/cat_sunset.png").unwrap(),
            "cat_sunset.png"
        );
    }

    #[test]
    fn publishable_image_path_rejects_escape_and_non_images() {
        for path in [
            "/var/minis/attachments/../memory/GLOBAL.md",
            "/var/minis/attachments/nested/cat.png",
            "C:\\Users\\Public\\cat.png",
            "/var/minis/workspace/cat.png",
            "/var/minis/attachments/report.txt",
        ] {
            assert!(publishable_image_name(path).is_err(), "accepted {path}");
        }
    }

    #[test]
    fn published_image_name_is_unique_and_keeps_verified_extension() {
        let first = published_image_name("png");
        let second = published_image_name("png");
        assert_ne!(first, second);
        assert!(first.ends_with(".png"));
        assert_eq!(first.len(), 40);
    }

    #[test]
    fn image_signature_must_match_supported_format() {
        assert_eq!(
            detect_image_extension(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]),
            Some("png")
        );
        assert_eq!(detect_image_extension(b"\xff\xd8\xffrest"), Some("jpg"));
        assert_eq!(detect_image_extension(b"GIF89arest"), Some("gif"));
        assert_eq!(detect_image_extension(b"RIFFxxxxWEBPrest"), Some("webp"));
        assert_eq!(detect_image_extension(b"not-an-image"), None);
        assert!(image_extension_matches("photo.jpeg", "jpg"));
        assert!(!image_extension_matches("photo.png", "jpg"));
    }
}
