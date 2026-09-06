// Prevents console window on Windows
#![windows_subsystem = "windows"]

//! OpenMinis Windows Desktop Entry (完全审计加固版 + 调度驱动 + 一键沙箱初始化 + 自动拉取模型 + MCP + 模型组 Fallback + 用量统计 + 灵魂设定 + 技能系统 + 外部挂载)
//! 备注：Windows 测试版 (Experimental)

mod agent;
mod backup;
mod browser;
mod env_vars;
mod logs;
mod mcp;
mod memory;
mod model_groups;
mod mounts;
mod offloads;
mod providers;
mod sandbox;
mod scheduler;
mod secret_store;
mod session;
mod skills;
mod soul;
mod tools;
mod usage;

use agent::{AgentConfig, AgentEngine, ChatMessage};
use browser::BrowserEngine;
use env_vars::{EnvVarEntry, EnvVarManager};
use mcp::{McpManager, McpServer};
use memory::{MemoryCategory, MemoryEntry, MemoryStore};
use model_groups::{FullModelGroupsState, ModelGroupManager};
use mounts::{MountManager, MountedFolderItem};
use offloads::WindowsOffload;
use providers::{ProviderManager, ProviderRecord};
use sandbox::SandboxManager;
use scheduler::{CronScheduler, ScheduledTask};
use serde::{Deserialize, Serialize};
use session::SessionStore;
use skills::{SkillItem, SkillsManager};
use soul::{SoulConfig, SoulManager};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tools::ToolDispatcher;
use usage::{TotalUsageDashboard, UsageTracker};

struct AppState {
    sandbox: Arc<SandboxManager>,
    dispatcher: Arc<ToolDispatcher>,
    agent: Arc<AgentEngine>,
    sessions: Arc<SessionStore>,
    scheduler: Arc<CronScheduler>,
    memory: Arc<MemoryStore>,
    mcp: Arc<McpManager>,
    usage: Arc<UsageTracker>,
    model_groups: Arc<ModelGroupManager>,
    soul: Arc<SoulManager>,
    skills: Arc<SkillsManager>,
    mounts: Arc<MountManager>,
    providers: Arc<ProviderManager>,
    env_vars: Arc<EnvVarManager>,
}

// === 沙箱与 Agent 命令 ===

#[tauri::command]
async fn check_sandbox_status(state: State<'_, AppState>) -> Result<bool, String> {
    Ok(state.sandbox.check_sandbox_ready().await)
}

#[tauri::command]
async fn auto_initialize_sandbox(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.sandbox.auto_initialize(&app).await
}

/// 重启后继续：完成 WSL 启用后遗留的沙箱导入与加固（应用启动时调用）
#[tauri::command]
async fn resume_bootstrap_sandbox(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    state.sandbox.resume_bootstrap(&app).await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalFileImportResult {
    pub id: String,
    pub name: String,
    pub stored_name: String,
    pub sandbox_path: String,
    pub minis_url: String,
    pub mime_type: String,
    pub kind: String,
    pub size_bytes: u64,
    pub size_str: String,
    pub preview_data_url: Option<String>,
    pub status: String,
}

const MAX_NATIVE_ATTACHMENT_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_WEB_ATTACHMENT_BYTES: usize = 100 * 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES: u64 = 25 * 1024 * 1024;

fn classify_attachment(name: &str) -> (&'static str, &'static str) {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => ("image", "image/png"),
        "jpg" | "jpeg" => ("image", "image/jpeg"),
        "gif" => ("image", "image/gif"),
        "webp" => ("image", "image/webp"),
        "bmp" => ("image", "image/bmp"),
        "mp4" | "m4v" => ("video", "video/mp4"),
        "mov" => ("video", "video/quicktime"),
        "webm" => ("video", "video/webm"),
        "mp3" => ("audio", "audio/mpeg"),
        "wav" => ("audio", "audio/wav"),
        "m4a" => ("audio", "audio/mp4"),
        "ogg" => ("audio", "audio/ogg"),
        "flac" => ("audio", "audio/flac"),
        "zip" => ("archive", "application/zip"),
        "7z" => ("archive", "application/x-7z-compressed"),
        "rar" => ("archive", "application/vnd.rar"),
        "tar" => ("archive", "application/x-tar"),
        "gz" | "tgz" => ("archive", "application/gzip"),
        "bz2" => ("archive", "application/x-bzip2"),
        "xz" => ("archive", "application/x-xz"),
        "pdf" => ("document", "application/pdf"),
        "doc" => ("document", "application/msword"),
        "docx" => ("document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "xls" => ("document", "application/vnd.ms-excel"),
        "xlsx" => ("document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "ppt" => ("document", "application/vnd.ms-powerpoint"),
        "pptx" => ("document", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "txt" | "md" | "markdown" | "log" | "csv" | "json" | "xml" | "yaml" | "yml" |
        "toml" | "ini" | "rs" | "py" | "js" | "ts" | "tsx" | "jsx" | "java" | "kt" |
        "swift" | "c" | "cc" | "cpp" | "h" | "hpp" | "go" | "sh" | "sql" | "html" | "css" =>
            ("document", "text/plain"),
        _ => ("binary", "application/octet-stream"),
    }
}

fn stored_attachment_name(original_name: &str) -> String {
    let path = std::path::Path::new(original_name);
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("file");
    let mut safe_stem: String = stem
        .chars()
        .map(|character| if character.is_ascii_alphanumeric() || matches!(character, '-' | '_') { character } else { '_' })
        .take(80)
        .collect();
    if safe_stem.trim_matches('_').is_empty() {
        safe_stem = "file".to_string();
    }
    let extension: String = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .take(12)
        .collect::<String>()
        .to_ascii_lowercase();
    let prefix = uuid::Uuid::new_v4().to_string();
    if extension.is_empty() {
        format!("{}_{}", &prefix[..8], safe_stem)
    } else {
        format!("{}_{}.{}", &prefix[..8], safe_stem, extension)
    }
}

fn display_file_size(size: u64) -> String {
    if size >= 1024 * 1024 {
        format!("{:.1} MB", size as f64 / (1024.0 * 1024.0))
    } else if size >= 1024 {
        format!("{:.1} KB", size as f64 / 1024.0)
    } else {
        format!("{} B", size)
    }
}

fn attachment_result(name: String, stored_name: String, size: u64, preview_data_url: Option<String>) -> LocalFileImportResult {
    let (kind, mime_type) = classify_attachment(&name);
    LocalFileImportResult {
        id: uuid::Uuid::new_v4().to_string(),
        name,
        sandbox_path: format!("/var/minis/attachments/uploads/{}", stored_name),
        minis_url: format!("minis://attachments/uploads/{}", stored_name),
        stored_name,
        mime_type: mime_type.to_string(),
        kind: kind.to_string(),
        size_bytes: size,
        size_str: display_file_size(size),
        preview_data_url,
        status: "ready".to_string(),
    }
}

#[tauri::command]
async fn import_local_files_by_path(
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<Vec<LocalFileImportResult>, String> {
    let mut results = Vec::new();

    for path_str in paths {
        let p = std::path::Path::new(&path_str);
        if !p.is_file() {
            continue;
        }

        let file_name = p.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();

        let size = std::fs::metadata(p)
            .map_err(|error| format!("读取文件元数据 {} 失败: {}", file_name, error))?
            .len();
        if size > MAX_NATIVE_ATTACHMENT_BYTES {
            return Err(format!("文件 {} 超过 2 GB 导入上限", file_name));
        }
        let stored_name = stored_attachment_name(&file_name);
        let target_path = format!("/var/minis/attachments/uploads/{}", stored_name);
        state.sandbox.write_sandbox_file_from_host(p, &target_path).await?;
        let minis_home = sandbox::SandboxManager::get_minis_home();
        let host_target = minis_home.join("attachments").join("uploads");
        std::fs::create_dir_all(&host_target)
            .map_err(|error| format!("创建附件缓存失败: {}", error))?;
        std::fs::copy(p, host_target.join(&stored_name))
            .map_err(|error| format!("缓存附件 {} 失败: {}", file_name, error))?;

        let (kind, mime_type) = classify_attachment(&file_name);
        let preview_data_url = if kind == "image" && size <= MAX_IMAGE_PREVIEW_BYTES {
            let bytes = std::fs::read(p).map_err(|error| format!("读取图片预览失败: {}", error))?;
            Some(format!("data:{};base64,{}", mime_type, sandbox::base64_encode(&bytes)))
        } else {
            None
        };
        results.push(attachment_result(file_name, stored_name, size, preview_data_url));
    }

    Ok(results)
}

#[tauri::command]
async fn upload_chat_attachment(
    state: State<'_, AppState>,
    name: String,
    base64_data: String,
) -> Result<LocalFileImportResult, String> {
    let raw_b64 = if let Some(idx) = base64_data.find(',') {
        &base64_data[idx + 1..]
    } else {
        &base64_data
    };

    let b64_clean = raw_b64.replace(['\r', '\n', ' '], "");
    let bytes = sandbox::base64_decode(&b64_clean).map_err(|e| format!("Base64 解码失败: {}", e))?;
    if bytes.len() > MAX_WEB_ATTACHMENT_BYTES {
        return Err("浏览器附件超过 100 MB；请使用拖拽或系统文件选择器导入大文件".to_string());
    }

    let stored_name = stored_attachment_name(&name);
    let target_path = format!("/var/minis/attachments/uploads/{}", stored_name);

    let minis_home = sandbox::SandboxManager::get_minis_home();
    let host_target = minis_home.join("attachments").join("uploads");
    std::fs::create_dir_all(&host_target).map_err(|error| format!("创建附件缓存失败: {}", error))?;
    std::fs::write(host_target.join(&stored_name), &bytes)
        .map_err(|error| format!("缓存附件失败: {}", error))?;

    state.sandbox.write_sandbox_bytes(&target_path, &bytes, false).await?;
    let (kind, mime_type) = classify_attachment(&name);
    let preview_data_url = (kind == "image")
        .then(|| format!("data:{};base64,{}", mime_type, sandbox::base64_encode(&bytes)));
    Ok(attachment_result(name, stored_name, bytes.len() as u64, preview_data_url))
}

#[cfg(test)]
mod attachment_import_tests {
    use super::*;

    #[test]
    fn classifies_documents_archives_and_images() {
        assert_eq!(classify_attachment("report.docx").0, "document");
        assert_eq!(classify_attachment("bundle.7z").0, "archive");
        assert_eq!(classify_attachment("photo.PNG").0, "image");
        assert_eq!(classify_attachment("program.exe").0, "binary");
    }

    #[test]
    fn storage_name_is_ascii_unique_and_keeps_extension() {
        let first = stored_attachment_name("测试 report final.PDF");
        let second = stored_attachment_name("测试 report final.PDF");
        assert_ne!(first, second);
        assert!(first.is_ascii());
        assert!(first.ends_with(".pdf"));
        assert!(!first.contains(' '));
    }
}

#[tauri::command]
async fn browser_runtime_snapshot(
    state: State<'_, AppState>,
) -> Result<browser::BrowserRuntimeSnapshot, String> {
    Ok(state.dispatcher.browser.runtime_snapshot().await)
}

#[tauri::command]
async fn browser_takeover(
    state: State<'_, AppState>,
    url: String,
) -> Result<browser::BrowserRuntimeSnapshot, String> {
    state.dispatcher.browser.open_takeover_window(url).await
}

#[tauri::command]
async fn execute_sandbox_shell(
    state: State<'_, AppState>,
    cmd: String,
    timeout_secs: Option<u64>,
) -> Result<sandbox::CommandOutput, String> {
    state.sandbox.execute_shell(&cmd, timeout_secs.unwrap_or(60)).await
}

#[tauri::command]
async fn run_agent_turn(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AgentConfig,
    stream_id: String,
    session_id: Option<String>,
    messages: Vec<ChatMessage>,
) -> Result<Vec<ChatMessage>, String> {
    let result = state
        .agent
        .run_turn_stream(&app, &config, &stream_id, messages)
        .await;
    if let Ok(ref msgs) = result {
        if msgs.len() > 2 {
            let _ = state.sessions.save_session(session_id.as_deref(), msgs);
        }
    }
    result
}

#[tauri::command]
async fn abort_agent_turn(state: State<'_, AppState>, stream_id: Option<String>) -> Result<(), String> {
    match stream_id {
        // 精确中断某一轮流；未匹配到则不误伤其它正在运行的轮次。
        Some(stream_id) if !stream_id.trim().is_empty() => state.agent.abort_stream(&stream_id).await,
        // 兼容旧调用：仅在无法识别 stream_id 时回退为全局中断。
        _ => {
            state.agent.abort();
            state.sandbox.stop_all_running_processes().await;
            state.dispatcher.browser.stop_all_loading().await;
        }
    }
    Ok(())
}

#[tauri::command]
async fn launch_interactive_terminal(state: State<'_, AppState>, cmd: Option<String>) -> Result<(), String> {
    state.sandbox.launch_interactive_terminal(cmd)
}

#[tauri::command]
async fn open_sandbox_dir(state: State<'_, AppState>, subpath: Option<String>) -> Result<(), String> {
    state.sandbox.open_in_explorer(&subpath.unwrap_or_default())
}

#[tauri::command]
async fn terminate_sandbox(state: State<'_, AppState>) -> Result<(), String> {
    state.sandbox.terminate_sandbox().await;
    Ok(())
}

#[tauri::command]
async fn get_sandbox_diagnostics(state: State<'_, AppState>) -> Result<sandbox::SandboxDiagnostics, String> {
    Ok(state.sandbox.get_diagnostics().await)
}

#[tauri::command]
async fn repair_sandbox(state: State<'_, AppState>) -> Result<String, String> {
    state.sandbox.repair_sandbox().await
}

#[tauri::command]
async fn reset_sandbox(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.sandbox.reset_sandbox(&app).await
}

#[tauri::command]
async fn open_sandbox_rootfs_dir(state: State<'_, AppState>) -> Result<(), String> {
    state.sandbox.open_rootfs_explorer()
}

#[tauri::command]
fn restart_app(app: AppHandle) {
    let exe = std::env::current_exe().unwrap_or_default();
    let mut cmd = std::process::Command::new(exe);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let _ = cmd.spawn();
    app.exit(0);
}

#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("仅支持以 http 或 https 开头的安全外部链接".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // 使用 cmd /c start 绕过 rundll32 的 DDE/RPC 潜在挂起，立即唤起默认系统浏览器
        let mut cmd = std::process::Command::new("cmd.exe");
        cmd.args(["/c", "start", "", &url]);
        cmd.creation_flags(0x08000000);
        let _ = cmd.spawn();
    }
    Ok(())
}

#[tauri::command]
fn launch_installer_terminal() -> Result<(), String> {
    let script_content = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "    OpenMinis Windows WSL2 沙箱可视化初始化安装向导        " -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

$distroName = "OpenMinisSandbox"
$localAppData = [System.Environment]::GetFolderPath('LocalApplicationData')
$sandboxDir = Join-Path $localAppData "OpenMinis\sandbox"
$rootfsTar = Join-Path $sandboxDir "alpine-minirootfs.tar.gz"

if (!(Test-Path $sandboxDir)) {
    New-Item -ItemType Directory -Force -Path $sandboxDir | Out-Null
}

$mirrorUrl = "https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.21/releases/x86_64/alpine-minirootfs-3.21.3-x86_64.tar.gz"

Write-Host "[1/4] 正在从清华源高速下载 Alpine Linux 镜像..." -ForegroundColor Green
Write-Host "下载直链: $mirrorUrl" -ForegroundColor Gray
Write-Host "保存路径: $rootfsTar" -ForegroundColor Gray
Write-Host ""

Invoke-WebRequest -Uri $mirrorUrl -OutFile $rootfsTar

Write-Host ""
Write-Host "[2/4] 下载成功！正在解压并导入 WSL2 沙箱 ($distroName)..." -ForegroundColor Green
wsl --unregister $distroName 2>$null
wsl --import $distroName $sandboxDir $rootfsTar --version 2

Write-Host ""
Write-Host "[3/4] 正在配置安全隔离与工作区目录结构..." -ForegroundColor Green
$wslConf = @"
[automount]
enabled = false
mountFsTab = false

[interop]
enabled = false
appendWindowsPath = false

[network]
generateResolvConf = true
"@
$wslConf | wsl -d $distroName -u root -e tee /etc/wsl.conf | Out-Null

$setupSh = @"
mkdir -p /var/minis/workspace /var/minis/attachments /var/minis/offloads /var/minis/shared /var/minis/mounts /var/minis/skills
chmod 777 -R /var/minis
sed -i 's/dl-cdn.alpinelinux.org/mirrors.tuna.tsinghua.edu.cn/g' /etc/apk/repositories
apk update && apk add --no-cache bash curl jq python3 py3-pip openssh-client sshpass
"@
$setupSh | wsl -d $distroName -u root -e sh | Out-Null

Write-Host ""
Write-Host "[4/4] 恭喜！OpenMinis 沙箱环境已全部安装就绪！" -ForegroundColor Cyan
Write-Host "请关闭本窗口，并在 OpenMinis 界面点击【我已完成安装，立即检测】或重启软件即可。" -ForegroundColor Yellow
Write-Host ""
Read-Host "按 Enter 回车键退出本窗口"
"#;

    let temp_dir = std::env::var("TEMP").unwrap_or_else(|_| "C:\\Temp".to_string());
    let script_path = std::path::Path::new(&temp_dir).join("init_openminis_sandbox.ps1");
    let mut script_bytes = vec![0xEF, 0xBB, 0xBF];
    script_bytes.extend_from_slice(script_content.as_bytes());
    std::fs::write(&script_path, script_bytes).map_err(|e| format!("写入临时脚本失败: {}", e))?;

    let mut cmd = std::process::Command::new("powershell.exe");
    cmd.args([
        "-NoExit",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        script_path.to_str().unwrap_or_default(),
    ]);

    let _ = cmd.spawn();
    Ok(())
}

#[tauri::command]
async fn fetch_provider_models(
    provider_url: String,
    api_key: String,
) -> Result<Vec<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    let url = format!("{}/models", provider_url.trim_end_matches('/'));
    let mut req = client.get(&url);
    if !api_key.trim().is_empty() {
        req = req.header("Authorization", format!("Bearer {}", api_key.trim()));
    }

    let resp = req.send().await.map_err(|e| format!("网络请求失败: {}", e))?;
    let status = resp.status();
    if !status.is_success() {
        let err_text = resp.text().await.unwrap_or_default();
        return Err(format!("服务商返回错误 (HTTP {}): {}", status, err_text));
    }

    let val: serde_json::Value = resp.json().await.map_err(|e| format!("解析 JSON 响应失败: {}", e))?;
    let mut models = Vec::new();

    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                models.push(id.to_string());
            }
        }
    } else if let Some(arr) = val.as_array() {
        for item in arr {
            if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                models.push(id.to_string());
            }
        }
    }

    models.sort();
    models.dedup();

    if models.is_empty() {
        return Err("服务商返回的模型列表为空".to_string());
    }

    Ok(models)
}

// === 供应商管理 (后端统一存储, 供前端加载 + Agent 工具读写) ===

#[tauri::command]
fn list_providers(state: State<'_, AppState>) -> Result<Vec<ProviderRecord>, String> {
    state.providers.list_providers()
}

#[tauri::command]
fn save_providers(state: State<'_, AppState>, providers: Vec<ProviderRecord>) -> Result<(), String> {
    state.providers.save_providers(providers)
}

#[tauri::command]
fn add_provider(state: State<'_, AppState>, provider: ProviderRecord) -> Result<ProviderRecord, String> {
    state.providers.add_provider(provider)
}

#[tauri::command]
fn remove_provider(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.providers.remove_provider(&id)
}

// === 环境变量管理 ===

#[tauri::command]
fn list_env_vars(state: State<'_, AppState>) -> Result<Vec<EnvVarEntry>, String> {
    state.env_vars.list_env_vars()
}

#[tauri::command]
fn save_env_vars(state: State<'_, AppState>, entries: Vec<EnvVarEntry>) -> Result<(), String> {
    state.env_vars.save_env_vars(entries)
}

// === 模型组与用量 (对标原版) ===

#[tauri::command]
fn get_usage_dashboard(state: State<'_, AppState>) -> Result<TotalUsageDashboard, String> {
    Ok(state.usage.get_dashboard_summary())
}

#[tauri::command]
fn get_model_groups_state(state: State<'_, AppState>) -> Result<FullModelGroupsState, String> {
    Ok(state.model_groups.get_state())
}

#[tauri::command]
fn save_model_groups_state(
    state: State<'_, AppState>,
    model_groups_state: FullModelGroupsState,
) -> Result<(), String> {
    state.model_groups.save_state(model_groups_state)
}

// === 灵魂人设设定 (SOUL.md) ===

#[tauri::command]
fn get_soul_config(state: State<'_, AppState>) -> Result<SoulConfig, String> {
    Ok(state.soul.get_soul())
}

#[tauri::command]
fn save_soul_config(state: State<'_, AppState>, config: SoulConfig) -> Result<(), String> {
    state.soul.save_soul(config)
}

// === 技能系统 (MinisSkills) ===

#[tauri::command]
fn list_skills(state: State<'_, AppState>) -> Result<Vec<SkillItem>, String> {
    Ok(state.skills.list_skills())
}

// === 外部目录挂载 (Mounted Folders) ===

#[tauri::command]
fn list_mounted_folders(state: State<'_, AppState>) -> Result<Vec<MountedFolderItem>, String> {
    Ok(state.mounts.list_mounts())
}

#[tauri::command]
async fn add_mounted_folder(
    state: State<'_, AppState>,
    host_path: String,
    mount_name: String,
) -> Result<MountedFolderItem, String> {
    state.mounts.add_mount(&host_path, &mount_name).await
}

#[tauri::command]
async fn remove_mounted_folder(
    state: State<'_, AppState>,
    mount_name: String,
) -> Result<(), String> {
    state.mounts.remove_mount(&mount_name).await
}

// === 宿主 Native Offloads ===

#[tauri::command]
fn send_native_notification(title: String, message: String) -> Result<(), String> {
    WindowsOffload::send_notification(&title, &message);
    Ok(())
}

#[tauri::command]
fn get_system_info() -> Result<serde_json::Value, String> {
    Ok(WindowsOffload::get_system_summary())
}

// === MCP 管理 ===

#[tauri::command]
fn list_mcp_servers(state: State<'_, AppState>) -> Result<Vec<McpServer>, String> {
    state.mcp.list_servers()
}

#[tauri::command]
fn add_mcp_server(state: State<'_, AppState>, server: McpServer) -> Result<(), String> {
    state.mcp.add_server(server)
}

#[tauri::command]
fn remove_mcp_server(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.mcp.remove_server(&id)
}

#[tauri::command]
fn toggle_mcp_server(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.mcp.toggle_server(&id)
}

// === 会话管理与恢复 ===

#[tauri::command]
fn list_sessions(state: State<'_, AppState>) -> Result<Vec<session::SessionRecord>, String> {
    state.sessions.list_sessions()
}

#[tauri::command]
fn get_session_messages(
    state: State<'_, AppState>,
    id: String,
) -> Result<Vec<ChatMessage>, String> {
    state.sessions.get_session_messages(&id)
}

#[tauri::command]
fn search_sessions(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<session::SessionRecord>, String> {
    state.sessions.search_sessions(&query)
}

#[tauri::command]
fn delete_session(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.sessions.delete_session(&id)
}

#[tauri::command]
fn rename_session(state: State<'_, AppState>, id: String, title: String) -> Result<(), String> {
    state.sessions.rename_session(&id, &title)
}

#[tauri::command]
fn duplicate_session(state: State<'_, AppState>, id: String) -> Result<session::SessionRecord, String> {
    state.sessions.duplicate_session(&id)
}

#[tauri::command]
async fn restart_sandbox(state: State<'_, AppState>) -> Result<sandbox::SandboxDiagnostics, String> {
    state.sandbox.restart_sandbox().await
}

#[tauri::command]
async fn pick_folder() -> Result<Option<String>, String> {
    let script = r#"
        Add-Type -AssemblyName System.Windows.Forms
        $f = New-Object System.Windows.Forms.FolderBrowserDialog
        $f.Description = "选择要挂载到沙箱的本地文件夹"
        $f.ShowNewFolderButton = $true
        if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
            Write-Output $f.SelectedPath
        }
    "#;
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd.output().map_err(|e| format!("打开文件夹选择器失败: {}", e))?;
    let path_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path_str.is_empty() {
        Ok(None)
    } else {
        Ok(Some(path_str))
    }
}

/// 快速 URL 百分号解码 (解决中文/空格/emoji 导致的路径无法在 WSL 找到问题)
fn url_decode_string(input: &str) -> String {
    let mut bytes = Vec::new();
    let mut chars = input.bytes();
    while let Some(b) = chars.next() {
        if b == b'%' {
            let h1 = chars.next();
            let h2 = chars.next();
            if let (Some(h1), Some(h2)) = (h1, h2) {
                if let Ok(hex_byte) = u8::from_str_radix(&format!("{}{}", h1 as char, h2 as char), 16) {
                    bytes.push(hex_byte);
                    continue;
                }
            }
        }
        bytes.push(b);
    }
    String::from_utf8_lossy(&bytes).to_string()
}

#[tauri::command]
fn get_default_minis_dir() -> String {
    mounts::detect_or_create_default_minis_dir().to_string_lossy().to_string()
}

#[tauri::command]
async fn read_image_data_url(path_or_url: String) -> Result<String, String> {
    if path_or_url.starts_with("data:image/") {
        return Ok(path_or_url);
    }
    // 解码 URL 编码路径
    let decoded_path = url_decode_string(&path_or_url);
    let minis_home = sandbox::SandboxManager::get_minis_home();
    let clean = decoded_path
        .trim_start_matches("minis://")
        .trim_start_matches("/var/minis/")
        .trim_start_matches('\\')
        .trim_start_matches('/');

    let resolved_path = if clean.starts_with("attachments") {
        minis_home.join(&clean)
    } else if clean.starts_with("workspace") {
        minis_home.join(&clean)
    } else if clean.starts_with("shared") {
        minis_home.join(&clean)
    } else {
        let p = std::path::PathBuf::from(&decoded_path);
        if p.exists() {
            p
        } else {
            minis_home.join("attachments").join(&clean)
        }
    };

    let (bytes, ext) = if resolved_path.exists() {
        let b = std::fs::read(&resolved_path)
            .map_err(|e| format!("读取图片失败: {}", e))?;
        let e = resolved_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("png")
            .to_lowercase();
        (b, e)
    } else {
        // 从 WSL 沙箱直接读取 (/var/minis/attachments/... 或 /var/minis/workspace/...)
        let wsl_subpath = if clean.starts_with("attachments") || clean.starts_with("workspace") || clean.starts_with("shared") {
            format!("/var/minis/{}", clean)
        } else {
            format!("/var/minis/attachments/{}", clean)
        };
        let mut cmd = std::process::Command::new("wsl");
        cmd.args(["-d", "OpenMinisSandbox", "-u", "minis", "base64", "-w", "0", &wsl_subpath]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let out = cmd.output().map_err(|e| format!("执行 WSL 读取命令失败: {}", e))?;
        if !out.status.success() {
            return Err(format!("图片文件不存在: {} (宿主与沙箱均未找到)", clean));
        }
        let b64_str = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let decoded = sandbox::base64_decode(&b64_str)
            .map_err(|e| format!("Base64 解码沙箱图片失败: {}", e))?;

        // 写入宿主机缓存供后续秒开
        if let Some(parent) = resolved_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&resolved_path, &decoded);

        let e = clean.split('.').last().unwrap_or("png").to_lowercase();
        (decoded, e)
    };

    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "m4v" => "video/mp4",
        _ => "image/png",
    };

    let b64 = sandbox::base64_encode(&bytes);
    Ok(format!("data:{};base64,{}", mime, b64))
}

// === 日志系统 ===

#[tauri::command]
fn get_logs_summary() -> Result<logs::LogsSummary, String> {
    logs::list_logs()
}

#[tauri::command]
fn read_log_file(name: String) -> Result<String, String> {
    logs::read_log(&name)
}

#[tauri::command]
fn delete_all_logs() -> Result<(), String> {
    logs::delete_all_logs()
}

#[tauri::command]
fn set_logging_enabled(enabled: bool) -> Result<bool, String> {
    logs::set_logging_enabled(enabled);
    Ok(logs::is_logging_enabled())
}

#[tauri::command]
async fn export_log_file(name: String, content: String) -> Result<String, String> {
    let script = format!(
        r#"
        Add-Type -AssemblyName System.Windows.Forms
        $f = New-Object System.Windows.Forms.SaveFileDialog
        $f.Filter = "日志文件 (*.log;*.txt)|*.log;*.txt|所有文件 (*.*)|*.*"
        $f.FileName = "{}"
        $f.Title = "导出系统日志文件"
        if ($f.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {{
            Write-Output $f.FileName
        }}
    "#,
        name
    );
    let mut cmd = std::process::Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let output = cmd.output().map_err(|e| format!("打开保存对话框失败: {}", e))?;
    let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if path.is_empty() {
        return Err("用户取消了导出".to_string());
    }

    std::fs::write(&path, content).map_err(|e| format!("保存日志文件失败: {}", e))?;
    Ok(path)
}

// === 备份与恢复 ===

#[tauri::command]
async fn create_backup(options: backup::BackupOptions) -> Result<String, String> {
    backup::create_backup(options)
}

#[tauri::command]
async fn restore_backup(file_path: String) -> Result<backup::RestoreSummary, String> {
    backup::restore_backup(&file_path)
}

#[tauri::command]
async fn pick_backup_file() -> Result<Option<String>, String> {
    backup::pick_backup_file()
}

#[tauri::command]
async fn pick_save_backup_path() -> Result<Option<String>, String> {
    backup::pick_save_backup_path()
}

// === 模型实时测活 ===

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultimodalTestResult {
    pub supports_text: bool,
    pub supports_vision: bool,
    pub latency_ms: u64,
    pub error: Option<String>,
}

#[tauri::command]
async fn test_model_multimodal(
    provider_url: String,
    api_key: String,
    model: String,
) -> Result<MultimodalTestResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    // 前端已按 auto_append_v1 拼好最终 URL，此处仅去除尾斜杠，不再重复追加 /v1
    let clean_url = provider_url.trim().trim_end_matches('/').to_string();
    let url = format!("{}/chat/completions", clean_url);
    let start = std::time::Instant::now();

    // 1. 测试纯文本连通性
    let text_body = serde_json::json!({
        "model": model,
        "messages": [{ "role": "user", "content": "reply with the single word: ok" }],
        "max_tokens": 8
    });

    let mut req1 = client.post(&url);
    if !api_key.trim().is_empty() {
        req1 = req1.header("Authorization", format!("Bearer {}", api_key.trim()));
    }
    let resp1 = req1.json(&text_body).send().await.map_err(|e| format!("文本测试请求失败: {}", e))?;
    let elapsed = start.elapsed().as_millis() as u64;
    let s1 = resp1.status();
    // 仅真正的成功(2xx)算文本可用; 429/4xx 说明配置有问题
    let supports_text = s1.is_success();

    // 2. 测试图片多模态 (对标原版 VisionGroupResolver 思路: 发纯色图问颜色,
    //    根据回答是否命中正确答案判断模型是否真的"看到"了图片, 而非只看 HTTP 状态)
    //    纯红色 64x64 PNG (经 PIL 验证 pixel=(255,0,0,255))
    let red_png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAlElEQVR4nO3QMREAMBDDsPAn/YWhoR60+7zb7mfTAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA3QAVoDdIDWAB2gNUAHaA9DiOHSbdjxEgAAAABJRU5ErkJggg==";
    let vision_body = serde_json::json!({
        "model": model,
        "messages": [{
            "role": "user",
            "content": [
                { "type": "text", "text": "What is the color of this image? Answer with only one word (red, green, blue, yellow, or other)." },
                { "type": "image_url", "image_url": { "url": red_png } }
            ]
        }],
        "max_tokens": 16
    });

    let mut req2 = client.post(&url);
    if !api_key.trim().is_empty() {
        req2 = req2.header("Authorization", format!("Bearer {}", api_key.trim()));
    }
    let supports_vision = match req2.json(&vision_body).send().await {
        Ok(r) => {
            let st = r.status();
            if !st.is_success() {
                // 4xx/5xx: 明确拒绝图片输入或服务异常 → 不支持
                false
            } else {
                // 200: 需验证回答内容是否真的识别出"红色"
                match r.text().await {
                    Ok(body) => {
                        let lower = body.to_lowercase();
                        // 命中"red"即证明模型真正看到了图片像素
                        lower.contains("red")
                            && !lower.contains("cannot see")
                            && !lower.contains("can't see")
                            && !lower.contains("no image")
                    }
                    Err(_) => false,
                }
            }
        }
        Err(_) => false,
    };

    Ok(MultimodalTestResult {
        supports_text,
        supports_vision,
        latency_ms: elapsed,
        error: if !supports_text { Some(format!("HTTP 状态: {}", s1)) } else { None },
    })
}

#[tauri::command]
async fn test_model_latency(
    provider_url: String,
    api_key: String,
    model: String,
) -> Result<u64, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    // 前端已按 auto_append_v1 拼好最终 URL，此处仅去除尾斜杠，不再重复追加 /v1
    let clean_url = provider_url.trim().trim_end_matches('/').to_string();
    let url = format!("{}/chat/completions", clean_url);
    let start = std::time::Instant::now();

    let mut req = client.post(&url);
    if !api_key.trim().is_empty() {
        req = req.header("Authorization", format!("Bearer {}", api_key.trim()));
    }
    let body = serde_json::json!({
        "model": model,
        "messages": [{ "role": "user", "content": "hi" }],
        "max_tokens": 1
    });

    let resp = req.json(&body).send().await.map_err(|e| format!("请求失败: {}", e))?;
    let elapsed = start.elapsed().as_millis() as u64;
    let status = resp.status();
    if status.is_success() {
        Ok(elapsed)
    } else {
        let err = resp.text().await.unwrap_or_default();
        Err(format!("HTTP {}: {}", status, err))
    }
}

// === 定时任务调度器 ===

#[tauri::command]
fn list_tasks(state: State<'_, AppState>) -> Result<Vec<ScheduledTask>, String> {
    state.scheduler.list_tasks()
}

#[tauri::command]
fn add_task(state: State<'_, AppState>, task: ScheduledTask) -> Result<(), String> {
    state.scheduler.add_task(task)
}

#[tauri::command]
fn remove_task(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.scheduler.remove_task(&id)
}

#[tauri::command]
fn toggle_task(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.scheduler.toggle_task(&id)
}

// === 记忆系统 (1:1 原版) ===

#[tauri::command]
fn write_memory(
    state: State<'_, AppState>,
    category: String,
    content: String,
) -> Result<String, String> {
    let cat = match category.as_str() {
        "preference" => MemoryCategory::UserPreference,
        "project" => MemoryCategory::ProjectContext,
        "skill" => MemoryCategory::LearnedSkill,
        "todo" => MemoryCategory::ActionItem,
        _ => MemoryCategory::Fact,
    };
    state.memory.write_memory(cat, &content)
}

#[tauri::command]
fn search_memory(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<MemoryEntry>, String> {
    state.memory.search_memory(&query)
}

#[tauri::command]
fn get_today_memory(state: State<'_, AppState>) -> Result<String, String> {
    state.memory.get_today_memory()
}

#[tauri::command]
fn get_global_memory(state: State<'_, AppState>) -> Result<String, String> {
    state.memory.get_global_memory()
}

#[tauri::command]
fn save_global_memory(state: State<'_, AppState>, content: String) -> Result<(), String> {
    state.memory.save_global_memory(&content)
}

fn main() {
    logs::init_logging_state();
    let sandbox = Arc::new(SandboxManager::new());
    let browser = Arc::new(BrowserEngine::new(sandbox.clone()));
    let memory = Arc::new(MemoryStore::new());
    let usage = Arc::new(UsageTracker::new());
    let model_groups = Arc::new(ModelGroupManager::new());
    let soul = Arc::new(SoulManager::new());
    let skills = Arc::new(SkillsManager::new());
    let mounts = Arc::new(MountManager::new(sandbox.distro_name.clone()));
    let providers = Arc::new(ProviderManager::new());
    let env_vars = Arc::new(EnvVarManager::new());
    let dispatcher = Arc::new(ToolDispatcher::new(sandbox.clone(), browser.clone(), memory.clone(), providers.clone(), env_vars.clone()));
    let agent = Arc::new(AgentEngine::new(
        dispatcher.clone(),
        usage.clone(),
        memory.clone(),
        soul.clone(),
        skills.clone(),
        mounts.clone(),
    ));
    let sessions = Arc::new(SessionStore::new());
    let scheduler = Arc::new(CronScheduler::new());
    let mcp = Arc::new(McpManager::new());
    let _ = memory.ensure_global_exists();

    let cron_scheduler_clone = scheduler.clone();

    let app_state = AppState {
        sandbox,
        dispatcher,
        agent,
        sessions,
        scheduler,
        memory,
        mcp,
        usage,
        model_groups,
        soul,
        skills,
        mounts,
        providers,
        env_vars,
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .setup(move |app| {
            let handle = app.handle().clone();
            let sched = cron_scheduler_clone;
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(tokio::time::Duration::from_secs(30));
                loop {
                    interval.tick().await;
                    if let Ok(due_tasks) = sched.check_due_tasks() {
                        for task in due_tasks {
                            let _ = sched.mark_run(&task.id);
                            let _ = handle.emit("scheduled-task-trigger", task);
                        }
                    }
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // 沙箱与 Agent
            check_sandbox_status,
            auto_initialize_sandbox,
            resume_bootstrap_sandbox,
            upload_chat_attachment,
            import_local_files_by_path,
            execute_sandbox_shell,
            run_agent_turn,
            abort_agent_turn,
            open_sandbox_dir,
            launch_interactive_terminal,
            terminate_sandbox,
            get_sandbox_diagnostics,
            repair_sandbox,
            reset_sandbox,
            open_sandbox_rootfs_dir,
            restart_app,
            open_external_url,
            get_app_version,
            launch_installer_terminal,
            fetch_provider_models,
            // 供应商管理
            list_providers,
            save_providers,
            add_provider,
            remove_provider,
            // 环境变量管理
            list_env_vars,
            save_env_vars,
            // 模型组与用量 (对标原版)
            get_usage_dashboard,
            get_model_groups_state,
            save_model_groups_state,
            // 灵魂与个性化人设
            get_soul_config,
            save_soul_config,
            // 技能扩展
            list_skills,
            // 外部目录挂载
            list_mounted_folders,
            add_mounted_folder,
            remove_mounted_folder,
            pick_folder,
            get_default_minis_dir,
            read_image_data_url,
            browser_runtime_snapshot,
            browser_takeover,
            // Native Offloads
            send_native_notification,
            get_system_info,
            // MCP 管理
            list_mcp_servers,
            add_mcp_server,
            remove_mcp_server,
            toggle_mcp_server,
            // 会话管理与恢复
            list_sessions,
            get_session_messages,
            search_sessions,
            delete_session,
            rename_session,
            duplicate_session,
            restart_sandbox,
            // 定时任务
            list_tasks,
            add_task,
            remove_task,
            toggle_task,
            // 记忆系统
            write_memory,
            search_memory,
            get_today_memory,
            get_global_memory,
            save_global_memory,
            // 日志系统
            get_logs_summary,
            read_log_file,
            delete_all_logs,
            export_log_file,
            set_logging_enabled,
            // 备份与恢复
            create_backup,
            restore_backup,
            pick_backup_file,
            pick_save_backup_path,
            // 实时测活
            test_model_latency,
            test_model_multimodal
        ])
        .run(tauri::generate_context!())
        .expect("启动 OpenMinis Windows 应用失败");
}
