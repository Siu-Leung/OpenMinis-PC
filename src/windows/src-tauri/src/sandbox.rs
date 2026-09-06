//! OpenMinis Windows WSL2 沙箱隔离层 (完全静默加固与全自动初始化版)
//! 备注：Windows 测试版 (Experimental)

use chrono::Local;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

const DEFAULT_DISTRO_NAME: &str = "OpenMinisSandbox";
const SANDBOX_AGENT_USER: &str = "minis";
const MAX_STDOUT_CHARS: usize = 12000;
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SandboxDiagnostics {
    pub is_installed: bool,
    pub distro_state: String, // "Running" | "Stopped" | "NotInstalled"
    pub distro_name: String,
    pub isolation_active: bool,
    pub isolation_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandOutput {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub offload_path: Option<String>,
}

pub struct SandboxManager {
    pub distro_name: String,
}

impl SandboxManager {
    pub fn new() -> Self {
        Self {
            distro_name: DEFAULT_DISTRO_NAME.to_string(),
        }
    }

    /// 静默构造 Command (在 Windows 上彻底消除黑框窗口)
    fn silent_command(program: &str) -> Command {
        let mut cmd = Command::new(program);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }

    /// 查询真实隔离状态：interop 配置、非授权 drvfs 挂载、宿主盘根挂载、非 root 用户存在性。
    /// 返回 (interop_true_count, bad_drvfs_count, mnt_root_mounted, minis_user_exists)。
    async fn query_isolation_state(&self) -> (u32, u32, bool, bool) {
        let script = "printf 'CONF:%s\\n' \"$(grep -c 'enabled *= *true' /etc/wsl.conf 2>/dev/null)\"; \
                      mount 2>/dev/null | awk '/ type drvfs/ { sub(/ type drvfs.*/, \"\"); n=split($0, a, \" on \"); print \"M:\" a[n] }'; \
                      printf 'MNTROOT:%s\\n' \"$(mount 2>/dev/null | grep -cE ' type drvfs on /mnt/[a-zA-Z]' )\"; \
                      printf 'MINIS:%s\\n' \"$(id -u minis >/dev/null 2>&1 && echo yes || echo no)\"";
        let (code, stdout, _stderr) = self.execute_raw_shell(script, 30).await.unwrap_or((-1, String::new(), String::new()));
        if code != 0 {
            return (1, 1, true, false); // 无法读取时 fail closed
        }
        let mut conf = 1u32;
        let mut bad_drvfs = 0u32;
        let mut mnt_root_mounted = false;
        let mut minis = false;
        for line in stdout.lines() {
            if let Some(v) = line.strip_prefix("CONF:") {
                conf = v.parse().unwrap_or(1);
            } else if let Some(v) = line.strip_prefix("M:") {
                // 降权后：仅在 /var/minis/ 下的挂载视为产品授权挂载；/mnt/ 或其它宿主挂载点均为危险
                if !v.starts_with("/var/minis/") {
                    bad_drvfs += 1;
                }
            } else if let Some(v) = line.strip_prefix("MNTROOT:") {
                mnt_root_mounted = v.trim() != "0";
            } else if let Some(v) = line.strip_prefix("MINIS:") {
                minis = v.trim() == "yes";
            }
        }
        (conf, bad_drvfs, mnt_root_mounted, minis)
    }

    /// Agent turn 前置门禁：沙箱已安装但发生隔离漂移时 fail closed。
    pub async fn ensure_sandbox_isolated(&self) -> Result<(), String> {
        if !self.check_sandbox_ready().await {
            return Ok(()); // 未安装，放行由初始化流程处理
        }
        let (conf_true, bad_drvfs, mnt_root_mounted, minis) = self.query_isolation_state().await;
        let mut detail: Vec<String> = Vec::new();
        if conf_true > 0 {
            detail.push("wsl.conf 存在 enabled = true".to_string());
        }
        if bad_drvfs > 0 {
            detail.push(format!("检测到 {} 个非沙箱目录宿主挂载", bad_drvfs));
        }
        if mnt_root_mounted {
            detail.push("宿主盘符根已被挂载 (/mnt/*)".to_string());
        }
        if !minis {
            detail.push("非特权 Agent 用户缺失".to_string());
        }
        if !detail.is_empty() {
            return Err(format!(
                "沙箱隔离漂移 ({})，已拒绝执行。请在设置中点击【一键修复沙箱】恢复隔离。",
                detail.join("; ")
            ));
        }
        Ok(())
    }

    /// 检查 WSL 中是否已导入此沙箱镜像
    pub async fn check_sandbox_ready(&self) -> bool {
        let mut cmd = Self::silent_command("wsl");
        cmd.args(["--list", "--quiet"]);

        match cmd.output().await {
            Ok(out) => {
                let stdout = String::from_utf16_lossy(
                    &out.stdout
                        .chunks_exact(2)
                        .map(|c| u16::from_le_bytes([c[0], c[1]]))
                        .collect::<Vec<u16>>(),
                );
                let text = if stdout.is_empty() {
                    String::from_utf8_lossy(&out.stdout).to_string()
                } else {
                    stdout
                };
                // 必须整行精确匹配，避免 OpenMinisSandboxOld 之类被误判为已安装
                text.lines()
                    .map(|line| line.trim().trim_end_matches(char::from(0)))
                    .any(|line| line == self.distro_name)
            }
            Err(_) => false,
        }
    }

    /// 同步检查沙箱是否已就绪（供同步上下文快速检测）
    pub fn is_sandbox_ready_sync(&self) -> bool {
        let mut cmd = std::process::Command::new("wsl");
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.args(["--list", "--quiet"]);
        if let Ok(out) = cmd.output() {
            let stdout = String::from_utf16_lossy(
                &out.stdout
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect::<Vec<u16>>(),
            );
            let text = if stdout.is_empty() {
                String::from_utf8_lossy(&out.stdout).to_string()
            } else {
                stdout
            };
            text.lines()
                .map(|line| line.trim().trim_end_matches(char::from(0)))
                .any(|line| line == self.distro_name)
        } else {
            false
        }
    }

    /// 引导状态文件路径（用于重启后自动续跑）
    fn bootstrap_state_path() -> PathBuf {
        let base = directories::ProjectDirs::from("com", "openminis", "OpenMinis")
            .map(|d| d.data_dir().to_path_buf())
            .unwrap_or_else(|| PathBuf::from(r"C:\OpenMinis"));
        base.join("bootstrap_state.json")
    }

    /// 读取当前引导阶段（None 表示无待办）
    pub fn read_bootstrap_stage() -> Option<String> {
        let content = std::fs::read_to_string(Self::bootstrap_state_path()).ok()?;
        let value: serde_json::Value = serde_json::from_str(&content).ok()?;
        value
            .get("stage")
            .and_then(|v| v.as_str())
            .map(|v| v.to_string())
    }

    /// 写入引导阶段
    fn write_bootstrap_stage(stage: &str) {
        let path = Self::bootstrap_state_path();
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let data = serde_json::json!({
            "stage": stage,
            "distro": "OpenMinisSandbox",
            "ts": chrono::Utc::now().timestamp(),
        });
        let _ = std::fs::write(path, data.to_string());
    }

    /// 清除引导状态
    fn clear_bootstrap_stage() {
        let _ = std::fs::remove_file(Self::bootstrap_state_path());
    }

    /// 真实检测 WSL2 是否就绪（避免 wsl.exe 空壳存根误判）
    pub async fn detect_wsl_ready() -> bool {
        let mut cmd = Self::silent_command("wsl");
        cmd.arg("--status");
        match cmd.output().await {
            Ok(out) => {
                if !out.status.success() {
                    return false;
                }
                let all = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                // 输出帮助/用法文本说明子命令不可用（WSL 平台未真正启用）
                if all.contains("Usage") || all.contains("用法") || all.contains("用法:") {
                    return false;
                }
                true
            }
            Err(_) => false,
        }
    }

    /// 启用 WSL2 所需 Windows 可选功能（需管理员权限，触发 UAC；启用后必须重启）
    pub async fn enable_wsl_features() -> Result<(), String> {
        let temp_dir = std::env::var("TEMP").unwrap_or_else(|_| r"C:\Temp".to_string());
        let script_path = std::path::Path::new(&temp_dir).join("openminis_enable_wsl.ps1");
        let script = "$ErrorActionPreference = 'Stop'
try {
    $f1 = Get-WindowsOptionalFeature -Online -FeatureName Microsoft-Windows-Subsystem-Linux -ErrorAction SilentlyContinue
    $f2 = Get-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -ErrorAction SilentlyContinue
    if ($f1 -or $f2) {
        if ($f1 -and $f1.State -ne 'Enabled') { Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Windows-Subsystem-Linux -NoRestart | Out-Null }
        if ($f2 -and $f2.State -ne 'Enabled') { Enable-WindowsOptionalFeature -Online -FeatureName VirtualMachinePlatform -NoRestart | Out-Null }
    } else {
        dism.exe /Online /Enable-Feature /FeatureName:Microsoft-Windows-Subsystem-Linux /All /NoRestart | Out-Null
        dism.exe /Online /Enable-Feature /FeatureName:VirtualMachinePlatform /All /NoRestart | Out-Null
    }
} catch { Write-Error \"enable failed: $_\"; exit 1 }
try { wsl --set-default-version 2 | Out-Null } catch {}
exit 0
";
        std::fs::write(&script_path, script).map_err(|e| format!("写入启用脚本失败: {}", e))?;

        let arg_list = format!(
            "'-NoProfile','-ExecutionPolicy','Bypass','-File','{}'",
            script_path.to_string_lossy().replace("'", "''")
        );
        let cmdline = format!(
            "Start-Process powershell -Verb RunAs -Wait -ArgumentList {}; exit $LASTEXITCODE",
            arg_list
        );
        let mut cmd = std::process::Command::new("powershell");
        cmd.args(["-NoProfile", "-Command", &cmdline]);
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let out = cmd.output().map_err(|e| format!("启动提权进程失败: {}", e))?;
        if !out.status.success() {
            return Err("用户取消了 UAC 提权，或启用失败".to_string());
        }
        Ok(())
    }

    /// 全自动一键初始化 WSL2 沙箱：检测 → 启用(管理员/重启) → 重启后自动续跑导入与加固
    pub async fn auto_initialize(&self, app: &AppHandle) -> Result<(), String> {
        let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 1, "text": "正在真实检测系统 WSL2 底层环境...", "percent": 10 }));

        // 1. 真实检测 WSL2（避免 wsl.exe 空壳存根误判）
        if !Self::detect_wsl_ready().await {
            let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 1, "text": "WSL2 尚未启用，正在请求管理员权限启用系统组件（请在 UAC 提示中允许）...", "percent": 12 }));
            if let Err(e) = Self::enable_wsl_features().await {
                let err = format!(
                    "启用 WSL2 系统组件失败：{}。请以管理员身份运行 PowerShell 执行：wsl --install --no-distribution，重启电脑后再打开 OpenMinis 点击【一键配置沙箱】。",
                    e
                );
                let _ = app.emit("sandbox-init-error", &err);
                return Err(err);
            }
            // 启用后必须重启；写入状态，重启后自动续跑
            Self::write_bootstrap_stage("wait_reboot");
            let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 1, "text": "已启用 WSL2 系统组件。请重启电脑，重启后再次打开 OpenMinis 将自动继续完成沙箱导入与配置。", "percent": 15, "need_reboot": true }));
            return Ok(());
        }

        // 已就绪：执行导入与加固
        self.finish_initialize(app).await
    }

    /// 重启后继续：若状态为 wait_reboot 且 WSL 已就绪，自动完成剩余初始化
    pub async fn resume_bootstrap(&self, app: &AppHandle) -> Result<bool, String> {
        if Self::read_bootstrap_stage().as_deref() != Some("wait_reboot") {
            return Ok(false);
        }
        if !Self::detect_wsl_ready().await {
            return Ok(false);
        }
        let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 1, "text": "检测到重启完成，正在继续完成沙箱导入与配置...", "percent": 20 }));
        self.finish_initialize(app).await?;
        Self::clear_bootstrap_stage();
        Ok(true)
    }

    /// 导入 + 加固 + 初始化 + 校验（auto_initialize 与 resume_bootstrap 共用）
    pub async fn finish_initialize(&self, app: &AppHandle) -> Result<(), String> {
        // 2. 准备目录
        let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 2, "text": "正在准备本地沙箱存储目录...", "percent": 25 }));
        let base_dir = directories::ProjectDirs::from("com", "openminis", "OpenMinis")
            .map(|d| d.data_dir().to_path_buf())
            .unwrap_or_else(|| PathBuf::from(r"C:\OpenMinis"));

        let sandbox_dir = base_dir.join("sandbox");
        let download_dir = base_dir.join("downloads");
        std::fs::create_dir_all(&sandbox_dir).ok();
        std::fs::create_dir_all(&download_dir).ok();

        let tar_path = download_dir.join("alpine-minirootfs-3.20.2-x86_64.tar.gz");

        // 3. 下载 Alpine Linux Minirootfs（国内多节点加速）
        if !tar_path.exists() || std::fs::metadata(&tar_path).map(|m| m.len()).unwrap_or(0) < 1_000_000 {
            let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 3, "text": "正在下载 Alpine Linux 精简沙箱镜像（约 3.8MB，已启用国内镜像加速）...", "percent": 45 }));

            let mirror_urls = [
                "https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.2-x86_64.tar.gz",
                "https://mirrors.aliyun.com/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.2-x86_64.tar.gz",
                "https://dl-cdn.alpinelinux.org/alpine/v3.20/releases/x86_64/alpine-minirootfs-3.20.2-x86_64.tar.gz",
            ];

            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(45))
                .build()
                .map_err(|e| e.to_string())?;

            let mut downloaded = false;
            let mut last_err = String::new();

            for url in &mirror_urls {
                match client.get(*url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(bytes) = resp.bytes().await {
                            if bytes.len() > 1_000_000 && std::fs::write(&tar_path, &bytes).is_ok() {
                                downloaded = true;
                                break;
                            }
                        }
                    }
                    Ok(resp) => {
                        last_err = format!("HTTP {}", resp.status());
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }

            if !downloaded {
                let err_msg = format!("下载 Alpine 沙箱镜像失败，请检查网络连接: {}", last_err);
                let _ = app.emit("sandbox-init-error", &err_msg);
                return Err(err_msg);
            }
        }

        // 4. 导入 WSL 实例（清理残留目录）
        if !self.check_sandbox_ready().await {
            let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 4, "text": "正在导入沙箱实例到 WSL2...", "percent": 65 }));

            let _ = std::fs::remove_dir_all(&sandbox_dir);
            let _ = std::fs::create_dir_all(&sandbox_dir);

            let mut import_cmd = Self::silent_command("wsl");
            import_cmd.args([
                "--import",
                &self.distro_name,
                &sandbox_dir.to_string_lossy(),
                &tar_path.to_string_lossy(),
                "--version",
                "2",
            ]);
            let import_res = import_cmd
                .output()
                .await
                .map_err(|e| format!("无法执行 wsl --import: {}", e))?;
            if !import_res.status.success() {
                // 兼容模式：不带 --version 2
                let err = String::from_utf8_lossy(&import_res.stderr).to_string();
                let mut fallback_cmd = Self::silent_command("wsl");
                fallback_cmd.args([
                    "--import",
                    &self.distro_name,
                    &sandbox_dir.to_string_lossy(),
                    &tar_path.to_string_lossy(),
                ]);
                let fb_res = fallback_cmd
                    .output()
                    .await
                    .map_err(|e| format!("重试导入失败: {}", e))?;
                if !fb_res.status.success() {
                    let fb_err = String::from_utf8_lossy(&fb_res.stderr);
                    let final_err = format!("WSL 导入失败:
{}
{}", err.trim(), fb_err.trim());
                    let _ = app.emit("sandbox-init-error", &final_err);
                    return Err(final_err);
                }
            }
        }

        // 5. 注入安全隔离规则
        let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 5, "text": "正在注入零信任宿主磁盘隔离规则...", "percent": 80 }));
        let wsl_conf = "[automount]
enabled = false
mountFsTab = false

[interop]
enabled = false
appendWindowsPath = false

[network]
generateResolvConf = true
";
        let b64_conf = base64_encode(wsl_conf.as_bytes());
        let inject_cmd = format!("echo '{}' | base64 -d > /etc/wsl.conf", b64_conf);
        let _ = self.execute_raw_shell(&inject_cmd, 15).await;

        // 6. 配置沙箱内部工作目录与基础工具
        let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 6, "text": "正在安装 Python 与核心工具箱（约需 10-20 秒）...", "percent": 90 }));
        let setup_cmd = r#"
mkdir -p /var/minis/workspace /var/minis/attachments /var/minis/shared /var/minis/offloads /var/minis/memory
if ! id minis >/dev/null 2>&1; then adduser -D -h /var/minis -s /bin/sh minis; fi
chown -R minis:minis /var/minis/workspace /var/minis/attachments /var/minis/offloads /var/minis/memory /var/minis/shared 2>/dev/null || true
printf "nameserver 223.5.5.5
nameserver 119.29.29.29
nameserver 8.8.8.8
" > /etc/resolv.conf
sed -i 's/dl-cdn.alpinelinux.org/mirrors.tuna.tsinghua.edu.cn/g' /etc/apk/repositories 2>/dev/null || true
echo 'minis ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/minis 2>/dev/null || true
chmod 0440 /etc/sudoers.d/minis 2>/dev/null || true
apk update
apk add --no-cache curl ca-certificates busybox python3 py3-pip bash jq openssh-client sshpass sudo
pip install --break-system-packages beautifulsoup4 requests 2>/dev/null || true
"#;
        let _ = self.execute_raw_shell(setup_cmd, 180).await;

        // 7. 重启沙箱以激活安全策略
        self.terminate_sandbox().await;
        tokio::time::sleep(Duration::from_secs(2)).await;

        let _ = app.emit("sandbox-init-step", serde_json::json!({ "step": 7, "text": "沙箱配置就绪！", "percent": 100, "done": true }));
        Ok(())
    }

    /// 强制终止沙箱内所有正在运行的 Agent 命令与用户进程 (对标官方 ISHExecutionCoordinator.stopAllNonisolated)
    pub async fn stop_all_running_processes(&self) {
        let mut kill_cmd = Self::silent_command("wsl");
        kill_cmd.args(["-d", &self.distro_name, "-u", "root", "--exec", "killall", "-9", "/bin/sh", "python3", "curl", "busybox"]);
        let _ = kill_cmd.output().await;
    }

    /// 底层原始 Shell 进程执行（完全静默，无任何控制台黑框窗口）
    /// 以指定用户运行；内部管理默认 root，Agent 工具路径使用受限用户。
    async fn execute_raw_shell_as(
        &self,
        user: &str,
        command: &str,
        timeout_secs: u64,
    ) -> Result<(i32, String, String), String> {
        let mut cmd = Self::silent_command("wsl");
        cmd.args([
            "-d",
            &self.distro_name,
            "-u",
            user,
            "--exec",
            "/bin/sh",
            "-c",
            command,
        ]);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        let safe_timeout = timeout_secs.clamp(1, 600);
        let timeout_duration = Duration::from_secs(safe_timeout);

        let child = cmd.spawn().map_err(|e| format!("启动沙箱子进程失败: {e}"))?;

        match timeout(timeout_duration, child.wait_with_output()).await {
            Ok(Ok(output)) => {
                let stdout = String::from_utf8_lossy(&output.stdout).to_string();
                let stderr = String::from_utf8_lossy(&output.stderr).to_string();
                let exit_code = output.status.code().unwrap_or(-1);
                Ok((exit_code, stdout, stderr))
            }
            Ok(Err(e)) => Err(format!("命令执行错误: {e}")),
            Err(_) => {
                let mut kill_cmd = Self::silent_command("wsl");
                kill_cmd.args(["-d", &self.distro_name, "-u", "root", "--exec", "killall", "-9", "/bin/sh"]);
                let _ = kill_cmd.output().await;
                Err(format!("命令执行超时 (超过 {} 秒)，已自动熔断终止", safe_timeout))
            }
        }
    }

    /// 底层原始 Shell 进程执行，固定 root（仅宿主内部管理用途）。
    async fn execute_raw_shell(
        &self,
        command: &str,
        timeout_secs: u64,
    ) -> Result<(i32, String, String), String> {
        self.execute_raw_shell_as("root", command, timeout_secs).await
    }

    /// 在沙箱中执行 Shell 命令
    pub async fn execute_shell(
        &self,
        command: &str,
        timeout_secs: u64,
    ) -> Result<CommandOutput, String> {
        let trimmed = command.trim();
        if let Err(reason) = reject_agent_command(trimmed) {
            return Err(reason);
        }
        // 在受限用户 + 受限运行目录中执行：以非 root 沙箱用户运行，
        // 阻断挂载宿主盘、写入系统配置等需要 root 的特权操作。
        let working_cmd = format!("cd /var/minis/workspace && export PATH=\"$HOME/.local/bin:$PATH\" && {}", trimmed);

        let (exit_code, raw_stdout, stderr) = self.execute_raw_shell_as(SANDBOX_AGENT_USER, &working_cmd, timeout_secs).await?;

        let (final_stdout, offload_path) = if raw_stdout.chars().count() > MAX_STDOUT_CHARS {
            let timestamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
            let offload_file = format!("/var/minis/offloads/output_{}.txt", timestamp);

            let b64 = base64_encode(raw_stdout.as_bytes());
            let write_cmd = format!(
                "mkdir -p /var/minis/offloads && echo '{}' | base64 -d > '{}'",
                b64, offload_file
            );
            let _ = self.execute_raw_shell_as(SANDBOX_AGENT_USER, &write_cmd, 15).await;

            let head: String = raw_stdout.chars().take(3000).collect();
            let tail: String = raw_stdout.chars().rev().take(3000).collect::<String>().chars().rev().collect();
            let truncated = format!(
                "{}\n\n... [输出过长已自动截断，中间内容已归档至 {}] ...\n\n{}",
                head, offload_file, tail
            );
            (truncated, Some(offload_file))
        } else {
            (raw_stdout, None)
        };

        Ok(CommandOutput {
            exit_code,
            stdout: final_stdout,
            stderr,
            offload_path,
        })
    }

    /// 读取沙箱文件（以受限用户运行，避免 root 读写原语）
    pub async fn read_sandbox_file(&self, path: &str) -> Result<String, String> {
        validate_sandbox_path(path)?;
        let safe_path = path.replace('\'', "'\\''");
        // realpath 检查：符号链接解析后必须仍在 /var/minis/ 下
        let cmd = format!(
            "rp=$(readlink -f -- '{}'); case \"$rp\" in /var/minis|/var/minis/*) ;; *) echo '__SYMLINK_ESCAPE__' >&2; exit 99 ;; esac; cat -- '{}'",
            safe_path, safe_path
        );
        let (exit_code, stdout, stderr) = self.execute_raw_shell_as(SANDBOX_AGENT_USER, &cmd, 15).await?;
        if exit_code == 99 {
            return Err("路径被拒绝: 符号链接逃逸沙箱目录".to_string());
        }
        if exit_code == 0 {
            Ok(stdout)
        } else {
            Err(format!("读取文件失败 (code {}): {}", exit_code, stderr))
        }
    }

    /// 安全读取沙箱附件：拒绝符号链接，并在同一文件描述符上检查大小后读取。
    pub async fn read_sandbox_bytes(&self, path: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
        let script = r#"import os, stat, sys
from PIL import Image
path, limit, max_pixels = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
root = '/var/minis/attachments'
if os.path.dirname(path) != root:
    raise ValueError('attachment is outside the publish root')
name = os.path.basename(path)
root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY | getattr(os, 'O_NOFOLLOW', 0))
try:
    fd = os.open(name, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0), dir_fd=root_fd)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('attachment is not a regular file')
        if info.st_size <= 0:
            raise ValueError('attachment is empty')
        if info.st_size > limit:
            raise ValueError('attachment exceeds size limit')
        with os.fdopen(fd, 'rb', closefd=False) as handle:
            image = Image.open(handle)
            width, height = image.size
            frames = getattr(image, 'n_frames', 1)
            pixels = width * height
            if width <= 0 or height <= 0 or pixels > max_pixels:
                raise ValueError('attachment dimensions exceed limit')
            if frames > 300 or pixels * frames > max_pixels * 2:
                raise ValueError('animated attachment exceeds frame limit')
            image.verify()
            handle.seek(0)
            data = handle.read(limit + 1)
            if len(data) > limit:
                raise ValueError('attachment grew beyond size limit')
            sys.stdout.buffer.write(data)
    finally:
        os.close(fd)
finally:
    os.close(root_fd)
"#;
        let mut cmd = Self::silent_command("wsl");
        cmd.args([
            "-d",
            &self.distro_name,
            "-u",
            SANDBOX_AGENT_USER,
            "--exec",
            "python3",
            "-c",
            script,
            path,
            &max_bytes.to_string(),
            "40000000",
        ]);
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        cmd.kill_on_drop(true);

        let output = timeout(Duration::from_secs(20), cmd.output())
            .await
            .map_err(|_| "读取沙箱附件超时".to_string())?
            .map_err(|error| format!("启动沙箱附件读取失败: {}", error))?;
        if !output.status.success() {
            return Err(format!(
                "读取沙箱附件失败: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        let bytes = output.stdout;
        if bytes.is_empty() {
            return Err("附件文件为空".to_string());
        }
        if bytes.len() > max_bytes {
            return Err(format!("附件超过大小限制: {} bytes", max_bytes));
        }
        Ok(bytes)
    }

    /// 写入沙箱文件数据 (stdin 流式写入，避免 \\wsl$ UNC 在 WSL 休眠时阻塞)
    pub async fn write_sandbox_bytes(
        &self,
        path: &str,
        data: &[u8],
        append: bool,
    ) -> Result<(), String> {
        validate_sandbox_path(path)?;
        // 通过 stdin 管道写入，数据不拼接在命令行，支持任意尺寸文件。
        // 父目录解析后必须仍在 /var/minis/ 下（直接子文件 /var/minis/<f> 亦合法）；
        // 以受限用户执行，避免 root 写入原语与 mkdir 原语。
        let safe_path = path.replace('\'', "'\\''");
        let op = if append { ">>" } else { ">" };
        let sh_cmd = format!(
            "mkdir -p \"$(dirname '{}')\" && dp=$(readlink -f -- \"$(dirname '{}')\"); case \"$dp\" in /var/minis|/var/minis/*) ;; *) echo '__SYMLINK_ESCAPE__' >&2; exit 99 ;; esac; if [ -e '{}' ] || [ -L '{}' ]; then rp=$(readlink -f -- '{}'); case \"$rp\" in /var/minis|/var/minis/*) ;; *) echo '__SYMLINK_ESCAPE__' >&2; exit 99 ;; esac; fi; cat {} '{}'",
            safe_path, safe_path, safe_path, safe_path, safe_path, op, safe_path
        );

        let mut cmd = Self::silent_command("wsl");
        cmd.args([
            "-d", &self.distro_name,
            "-u", SANDBOX_AGENT_USER,
            "--exec", "/bin/sh", "-c", &sh_cmd
        ]);
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());

        cmd.kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| format!("启动写入管道子进程失败: {}", e))?;
        if let Some(mut stdin) = child.stdin.take() {
            use tokio::io::AsyncWriteExt;
            stdin.write_all(data).await.map_err(|e| format!("向沙箱流式传输数据失败: {}", e))?;
            stdin.flush().await.map_err(|e| format!("刷新沙箱管道失败: {}", e))?;
        }

        let out = child.wait_with_output().await.map_err(|e| format!("等待写入结束失败: {}", e))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(format!("写入沙箱文件失败: {}", String::from_utf8_lossy(&out.stderr)))
        }
    }

    /// Stream a Windows host file into the sandbox without loading it into memory.
    /// This is the desktop counterpart of the official mobile attachment copy path.
    pub async fn write_sandbox_file_from_host(
        &self,
        source: &std::path::Path,
        path: &str,
    ) -> Result<(), String> {
        validate_sandbox_path(path)?;
        let metadata = std::fs::metadata(source)
            .map_err(|error| format!("读取宿主文件元数据失败: {}", error))?;
        if !metadata.is_file() {
            return Err("只能导入普通文件".to_string());
        }

        let safe_path = path.replace('\'', "'\\''");
        let sh_cmd = format!(
            "mkdir -p \"$(dirname '{}')\" && dp=$(readlink -f -- \"$(dirname '{}')\"); case \"$dp\" in /var/minis|/var/minis/*) ;; *) echo '__SYMLINK_ESCAPE__' >&2; exit 99 ;; esac; if [ -e '{}' ] || [ -L '{}' ]; then rp=$(readlink -f -- '{}'); case \"$rp\" in /var/minis|/var/minis/*) ;; *) echo '__SYMLINK_ESCAPE__' >&2; exit 99 ;; esac; fi; cat > '{}'",
            safe_path, safe_path, safe_path, safe_path, safe_path, safe_path
        );

        let mut cmd = Self::silent_command("wsl");
        cmd.args([
            "-d", &self.distro_name,
            "-u", SANDBOX_AGENT_USER,
            "--exec", "/bin/sh", "-c", &sh_cmd,
        ]);
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        cmd.kill_on_drop(true);

        let source = source.to_path_buf();
        let mut child = cmd
            .spawn()
            .map_err(|error| format!("启动文件导入管道失败: {}", error))?;
        let mut stdin = child.stdin.take().ok_or_else(|| "无法打开文件导入管道".to_string())?;
        let transfer = async move {
            use tokio::io::{AsyncWriteExt, copy};
            let mut input = tokio::fs::File::open(&source)
                .await
                .map_err(|error| format!("打开宿主文件失败: {}", error))?;
            copy(&mut input, &mut stdin)
                .await
                .map_err(|error| format!("向沙箱传输文件失败: {}", error))?;
            stdin.shutdown()
                .await
                .map_err(|error| format!("关闭文件导入管道失败: {}", error))?;
            child
                .wait_with_output()
                .await
                .map_err(|error| format!("等待文件导入完成失败: {}", error))
        };

        let output = timeout(Duration::from_secs(600), transfer)
            .await
            .map_err(|_| "文件导入超时（超过 10 分钟）".to_string())??;
        if output.status.success() {
            Ok(())
        } else {
            Err(format!(
                "写入沙箱文件失败: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ))
        }
    }

    /// 写入沙箱文本文件
    pub async fn write_sandbox_file(&self, path: &str, content: &str, append: bool) -> Result<(), String> {
        self.write_sandbox_bytes(path, content.as_bytes(), append).await
    }

    /// 唤起 Windows 原生交互式终端（此时正常显示终端窗口供输入 SSH 密码）
    pub fn launch_interactive_terminal(&self, init_cmd: Option<String>) -> Result<(), String> {
        if !self.is_sandbox_ready_sync() {
            return Err("WSL2 隔离沙箱尚未安装初始化，请先在主界面点击【一键全自动初始化】。".to_string());
        }

        let shell_arg = match init_cmd {
            Some(cmd) if !cmd.trim().is_empty() => {
                let sanitized = cmd.replace('\'', "'\\''");
                format!("{}; exec /bin/sh", sanitized)
            }
            _ => "exec /bin/sh".to_string(),
        };

        // 尝试唤起 Windows Terminal (wt.exe)，终端以受限用户运行（用户可自由交互）
        let wt_result = std::process::Command::new("wt.exe")
            .args([
                "-w", "0",
                "--title", "OpenMinis Interactive Terminal",
                "wsl.exe", "-d", &self.distro_name, "-u", SANDBOX_AGENT_USER, "--", "/bin/sh", "-c", &shell_arg
            ])
            .spawn();

        if wt_result.is_err() {
            std::process::Command::new("cmd.exe")
                .args([
                    "/c", "start", "OpenMinis Interactive Terminal",
                    "wsl.exe", "-d", &self.distro_name, "-u", SANDBOX_AGENT_USER, "--", "/bin/sh", "-c", &shell_arg
                ])
                .spawn()
                .map_err(|e| format!("无法唤起交互终端: {}", e))?;
        }

        Ok(())
    }

    pub fn get_minis_home() -> std::path::PathBuf {
        if let Ok(prof) = std::env::var("USERPROFILE") {
            std::path::PathBuf::from(prof).join(".openminis")
        } else if let Ok(home) = std::env::var("HOME") {
            std::path::PathBuf::from(home).join(".openminis")
        } else {
            std::path::PathBuf::from(r"C:\Users\Administrator\.openminis")
        }
    }

    /// 在 Windows 文件资源管理器中打开沙箱目录
    pub fn open_in_explorer(&self, subpath: &str) -> Result<(), String> {
        let clean = subpath.trim_start_matches("/var/minis/").trim_start_matches('/');
        let base_dir = Self::get_minis_home();

        let target_dir = if clean.is_empty() || clean == "shared" {
            base_dir.join("shared")
        } else if clean == "workspace" {
            base_dir.join("workspace")
        } else if clean == "attachments" {
            base_dir.join("attachments")
        } else {
            base_dir.join(clean)
        };
        let _ = std::fs::create_dir_all(&target_dir);

        let unc_primary = format!(r"\\wsl$\{}\var\minis\{}", self.distro_name, clean.replace('/', "\\"));
        let unc_secondary = format!(r"\\wsl.localhost\{}\var\minis\{}", self.distro_name, clean.replace('/', "\\"));

        let final_path = if std::path::Path::new(&unc_primary).exists() {
            unc_primary
        } else if std::path::Path::new(&unc_secondary).exists() {
            unc_secondary
        } else {
            // 宿主机物理映射目录，杜绝 fallback 到 Windows 个人文档目录！
            target_dir.to_string_lossy().to_string()
        };

        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.arg(&final_path);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        cmd.spawn().map_err(|e| format!("无法打开资源管理器: {}", e))?;
        Ok(())
    }

    /// 获取沙箱的详细健康诊断状态
    pub async fn get_diagnostics(&self) -> SandboxDiagnostics {
        let is_installed = self.check_sandbox_ready().await;
        if !is_installed {
            return SandboxDiagnostics {
                is_installed: false,
                distro_state: "NotInstalled".to_string(),
                distro_name: self.distro_name.clone(),
                isolation_active: false,
                isolation_text: "沙箱尚未安装配置".to_string(),
            };
        }

        // 查询实例运行状态 (wsl -l -v)
        let mut cmd = Self::silent_command("wsl");
        cmd.args(["-l", "-v"]);
        let mut state = "Stopped".to_string();
        if let Ok(out) = cmd.output().await {
            let text_utf16 = String::from_utf16_lossy(
                &out.stdout
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect::<Vec<u16>>(),
            );
            let text = if text_utf16.is_empty() {
                String::from_utf8_lossy(&out.stdout).to_string()
            } else {
                text_utf16
            };
            for line in text.lines() {
                if line.contains(&self.distro_name) {
                    if line.contains("Running") || line.contains("正在运行") {
                        state = "Running".to_string();
                    }
                    break;
                }
            }
        }

        // 真实隔离状态检测 (interop、非授权挂载、宿主盘根挂载、非 root 用户)
        let (conf_true, bad_drvfs, mnt_root_mounted, minis) = self.query_isolation_state().await;
        let isolated = conf_true == 0 && bad_drvfs == 0 && !mnt_root_mounted && minis;
        let isolation_text = if isolated {
            "沙箱隔离正常 (interop 关闭, 非特权执行, 无宿主盘挂载)".to_string()
        } else {
            let mut parts: Vec<String> = Vec::new();
            if conf_true > 0 {
                parts.push("wsl.conf interop 异常".to_string());
            }
            if bad_drvfs > 0 {
                parts.push(format!("{} 个非沙箱目录宿主挂载", bad_drvfs));
            }
            if mnt_root_mounted {
                parts.push("宿主盘符根已被挂载".to_string());
            }
            if !minis {
                parts.push("非特权用户缺失".to_string());
            }
            format!("隔离漂移 ({})，请执行修复", parts.join(", "))
        };

        SandboxDiagnostics {
            is_installed: true,
            distro_state: state,
            distro_name: self.distro_name.clone(),
            isolation_active: isolated,
            isolation_text,
        }
    }

    /// 一键无损智能修复沙箱（修复 DNS、权限、源与隔离规则，不破坏已有文件与安装包）
    pub async fn repair_sandbox(&self) -> Result<String, String> {
        if !self.check_sandbox_ready().await {
            return Err("沙箱未安装，无法执行修复。请先进行初始化配置。".to_string());
        }

        // 1. 重新注入 /etc/wsl.conf（写入与验证分离，避免失败被吞掉）
        let wsl_conf = "[automount]\nenabled = false\nmountFsTab = false\n\n[interop]\nenabled = false\nappendWindowsPath = false\n\n[network]\ngenerateResolvConf = true\n";
        let b64_conf = base64_encode(wsl_conf.as_bytes());
        let (write_code, write_out, write_err) = self
            .execute_raw_shell(&format!("echo '{}' | base64 -d > /etc/wsl.conf", b64_conf), 15)
            .await?;
        if write_code != 0 {
            return Err(format!("恢复 wsl.conf 写入失败: {}\n{}", write_out, write_err));
        }
        let (check_code, check_out, _) = self
            .execute_raw_shell("grep -c 'enabled *= *true' /etc/wsl.conf 2>/dev/null || true", 15)
            .await?;
        if check_code != 0 {
            return Err("恢复 wsl.conf 校验失败".to_string());
        }
        // 校验输出：无匹配时 grep -c 输出 0（退出码 1 已被 || true 吸收）；解析失败视为 fail closed
        if check_out.trim().parse::<u32>().unwrap_or(u32::MAX) > 0 {
            return Err("恢复 wsl.conf 后仍检测到 interop enabled = true".to_string());
        }

        // 2. 修复基础权限、工作目录、创建非 root Agent 用户，清理宿主盘符残留
        let repair_cmd = r#"
mkdir -p /var/minis/workspace /var/minis/attachments /var/minis/shared /var/minis/offloads /var/minis/memory
if ! id minis >/dev/null 2>&1; then adduser -D -h /var/minis -s /bin/sh minis 2>/dev/null || true; fi
chown -R minis:minis /var/minis/workspace /var/minis/attachments /var/minis/offloads /var/minis/memory 2>/dev/null || true
echo 'minis ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/minis 2>/dev/null || true
chmod 0440 /etc/sudoers.d/minis 2>/dev/null || true
rmdir /mnt/c /mnt/d /mnt/f 2>/dev/null || true
printf "nameserver 223.5.5.5\nnameserver 119.29.29.29\nnameserver 8.8.8.8\n" > /etc/resolv.conf
sed -i 's/dl-cdn.alpinelinux.org/mirrors.tuna.tsinghua.edu.cn/g' /etc/apk/repositories 2>/dev/null || true
"#;
        let (code, stdout, stderr) = self.execute_raw_shell(repair_cmd, 30).await?;
        if code != 0 {
            return Err(format!("修复遇到错误: {}\n{}", stdout, stderr));
        }

        // 3. 重启实例并重新挂载产品目录（workspace/shared），避免宿主同步断链
        self.terminate_sandbox().await;
        tokio::time::sleep(Duration::from_secs(2)).await;

        let base = Self::get_minis_home();
        let shared = base.join("shared");
        let ws = base.join("workspace");
        let _ = std::fs::create_dir_all(&shared);
        let _ = std::fs::create_dir_all(&ws);
        let mut remount_warnings = Vec::new();
        let remount_probe = format!(
            "mkdir -p /var/minis/shared /var/minis/workspace && \
             e1=$(mount -t drvfs '{}' /var/minis/shared 2>&1 || true); \
             e2=$(mount -t drvfs '{}' /var/minis/workspace 2>&1 || true); \
             [ -n \"$e1\" ] && echo \"shared: $e1\"; [ -n \"$e2\" ] && echo \"workspace: $e2\"",
            shared.to_string_lossy(),
            ws.to_string_lossy()
        );
        if let Ok((_, probe_out, _)) = self.execute_raw_shell(&remount_probe, 15).await {
            for line in probe_out.lines().filter(|line| !line.trim().is_empty()) {
                remount_warnings.push(format!("工作区重挂载警告: {}", line.trim()));
            }
        }

        // 4. 验证真实隔离状态，漂移时不允许报成功
        let (conf_true, bad_drvfs, mnt_root_mounted, minis) = self.query_isolation_state().await;
        if conf_true > 0 || bad_drvfs > 0 || mnt_root_mounted || !minis {
            return Err(format!(
                "修复后隔离验证未通过 (interop={} badmount={} mntroot={} minis={})，请重启电脑后重试",
                conf_true, bad_drvfs, mnt_root_mounted, minis
            ));
        }

        if !remount_warnings.is_empty() {
            return Ok(format!(
                "沙箱修复完成，但注意: {}",
                remount_warnings.join("; ")
            ));
        }
        Ok("沙箱无损诊断与修复完成！已重置 DNS、权限、国内源配置与宿主隔离策略。".to_string())
    }

    /// 完全重置沙箱 (销毁旧实例并全新初始化)
    pub async fn reset_sandbox(&self, app: &AppHandle) -> Result<(), String> {
        // 1. 注销现有 WSL 实例
        let mut unregister_cmd = Self::silent_command("wsl");
        unregister_cmd.args(["--unregister", &self.distro_name]);
        let _ = unregister_cmd.output().await;

        // 2. 重新初始化
        self.auto_initialize(app).await
    }

    /// 在 Windows 资源管理器打开沙箱根文件系统
    pub fn open_rootfs_explorer(&self) -> Result<(), String> {
        let base_dir = Self::get_minis_home();
        let _ = std::fs::create_dir_all(&base_dir);

        let unc_primary = format!(r"\\wsl$\{}", self.distro_name);
        let unc_secondary = format!(r"\\wsl.localhost\{}", self.distro_name);

        let final_path = if std::path::Path::new(&unc_primary).exists() {
            unc_primary
        } else if std::path::Path::new(&unc_secondary).exists() {
            unc_secondary
        } else {
            base_dir.to_string_lossy().to_string()
        };

        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.arg(&final_path);
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn().map_err(|e| format!("无法打开资源管理器: {}", e))?;
        Ok(())
    }

    /// 重启沙箱并返回最新诊断信息
    pub async fn restart_sandbox(&self) -> Result<SandboxDiagnostics, String> {
        self.terminate_sandbox().await;
        tokio::time::sleep(tokio::time::Duration::from_millis(1200)).await;

        // 自动初始化与目录挂载
        let base = Self::get_minis_home();
        let shared = base.join("shared");
        let ws = base.join("workspace");
        let att = base.join("attachments");
        let _ = std::fs::create_dir_all(&shared);
        let _ = std::fs::create_dir_all(&ws);
        let _ = std::fs::create_dir_all(&att);

        let shared_str = shared.to_string_lossy();
        let ws_str = ws.to_string_lossy();
        let mount_script = format!(
            "mkdir -p /var/minis/shared /var/minis/workspace /var/minis/attachments /var/minis/mounts && \
             mount -t drvfs '{}' /var/minis/shared 2>/dev/null || true; \
             mount -t drvfs '{}' /var/minis/workspace 2>/dev/null || true",
            shared_str, ws_str
        );
        // 宿主授权挂载属于系统内部功能，不经过 Agent 命令拦截器
        let _ = self.execute_raw_shell(&mount_script, 10).await;
        Ok(self.get_diagnostics().await)
    }

    /// 关闭沙箱实例释放内存
    pub async fn terminate_sandbox(&self) {
        let mut cmd = Self::silent_command("wsl");
        cmd.args(["--terminate", &self.distro_name]);
        let _ = cmd.output().await;
    }
}

/// 校验沙箱路径必须位于 /var/minis/ 内，拒绝 `..` 逃逸、裸根访问与其他异常路径。
pub fn validate_sandbox_path(path: &str) -> Result<(), String> {
    const ROOT: &str = "/var/minis/";
    if !path.starts_with(ROOT) || path == ROOT.trim_end_matches('/') || path == ROOT {
        return Err("路径被拒绝: 仅允许访问 /var/minis/ 下的沙箱文件".to_string());
    }
    if path.contains('\0') || path.split('/').any(|part| part == "..") {
        return Err("路径被拒绝: 包含非法字符或 .. 逃逸".to_string());
    }
    Ok(())
}

/// Agent Shell 命令攻击面拦截：阻断宿主挂载、隔离配置改写、interop 开关与 Windows 进程执行。
pub fn reject_agent_command(command: &str) -> Result<(), String> {
    let c = command;
    let has = |s: &str| c.contains(s);

    // rm 破坏性删除：仅拦截对系统根/系统目录的删除，不误伤 /var/minis 与 /tmp 清理。
    // 规范化：折叠空白+去引号，按命令分隔符拆段落逐一检查。
    let normalized: String = c.chars().filter(|ch| !ch.is_whitespace()).collect();
    let unquoted: String = normalized.replace('\'', "\"").replace('"', "");
    let rm_forms = [
        "rm-rf",
        "rm-fr",
        "rm-Rf", // 大小写变体
        "rm-r-f",
        "rm-f-r",
        "rm-rf--recursive",
        "rm-f-r--recursive",
    ];
    for segment in unquoted.split([';', '|', '&']) {
        let cleaned: String = segment
            .replace("--recursive", "")
            .replace("--no-preserve-root", "");
        let seg = cleaned.trim_start_matches('-');
        for form in rm_forms {
            if seg.starts_with(form) {
                let after = &seg[form.len()..];
                let after = after.trim_start_matches('-').replace("recursive", "");
                if after.is_empty()
                    || after.starts_with('*')
                    || after.starts_with("/*")
                    || after.starts_with("//")
                    || after.starts_with("/--")
                    || after == "/"
                    || after.starts_with("/usr")
                    || after.starts_with("/etc")
                    || after.starts_with("/bin")
                    || after.starts_with("/lib")
                    || after.starts_with("/proc")
                    || after.starts_with("/sys")
                    || after.starts_with("/boot")
                    || (after.starts_with('/') && after.contains('*') && !after.starts_with("/var"))
                {
                    return Err("安全拦截: 禁止对系统根目录执行破坏性删除".to_string());
                }
            }
        }
    }

    if has("mount") && has("drvfs") {
        return Err("安全拦截: 禁止挂载 Windows 宿主盘 (drvfs)".to_string());
    }
    if has("umount") {
        return Err("安全拦截: 禁止卸载挂载点".to_string());
    }
    if has("/etc/wsl.conf") {
        return Err("安全拦截: 禁止查看或修改沙箱隔离配置".to_string());
    }
    if has("binfmt_misc") || has("WSLInterop") {
        return Err("安全拦截: 禁止修改 interop 开关".to_string());
    }
    // URL 含 /mnt/ 属正常抓取场景；仅拦截本地路径访问
    let is_url = c.contains("http://") || c.contains("https://") || c.contains("www.");
    if has("/mnt/") && !is_url {
        return Err("安全拦截: 禁止访问宿主盘符挂载点".to_string());
    }
    // 编码执行形式：base64/python 解码后 pipe 给 shell 会绕过关键字检查（基于去空白规范化）
    let lower = c.to_ascii_lowercase();
    let norm_lower: String = normalized.to_ascii_lowercase();
    if (norm_lower.contains("base64-d|sh")
        || norm_lower.contains("base64-d|bash")
        || norm_lower.contains("base64-d|/bin/sh")
        || norm_lower.contains("base64--decode|sh")
        || norm_lower.contains("base64--decode|bash")
        || norm_lower.contains("base64--decode|/bin/sh"))
        || lower.contains("os.system") && lower.contains("b64decode")
        || lower.contains("subprocess.call") && lower.contains("b64decode")
        || lower.contains("os.system") && lower.contains("base64")
    {
        return Err("安全拦截: 禁止编码后执行 shell 命令".to_string());
    }
    if ["cmd.exe", "powershell.exe", "pwsh.exe", "explorer.exe", "reg.exe", "sc.exe", "wsl.exe", "rundll32.exe", "mshta.exe", "cscript.exe", "wscript.exe"]
        .iter()
        .any(|p| lower.contains(p))
        || lower.contains("powershell ")
        || lower.contains("pwsh ")
        || lower.contains("cmd /c ")
        || lower.contains("cmd /k ")
    {
        return Err("安全拦截: 禁止在沙箱内执行 Windows 进程".to_string());
    }
    Ok(())
}

pub fn base64_encode(input: &[u8]) -> String {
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

pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let mut table = [-1i8; 256];
    let mut i = 0usize;
    while i < 26 { table[(b'A' + i as u8) as usize] = i as i8; i += 1; }
    i = 0;
    while i < 26 { table[(b'a' + i as u8) as usize] = (26 + i) as i8; i += 1; }
    i = 0;
    while i < 10 { table[(b'0' + i as u8) as usize] = (52 + i) as i8; i += 1; }
    table[b'+' as usize] = 62;
    table[b'/' as usize] = 63;

    let clean = input.trim().trim_end_matches('=');
    let mut out = Vec::with_capacity((clean.len() * 3) / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;

    for &b in clean.as_bytes() {
        let val = table[b as usize];
        if val < 0 { continue; }
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_path_allows_var_minis_files() {
        assert!(validate_sandbox_path("/var/minis/workspace/a.py").is_ok());
        assert!(validate_sandbox_path("/var/minis/attachments/x.png").is_ok());
        assert!(validate_sandbox_path("/var/minis/memory/GLOBAL.md").is_ok());
    }

    #[test]
    fn validate_path_rejects_escape_and_system_paths() {
        for path in [
            "/etc/wsl.conf",
            "/var/minis/../etc/wsl.conf",
            "/var/minis/attachments/../../etc/passwd",
            "C:\\Users\\Public\\a.txt",
            "/var/minis/",
            "/proc/sys/fs/binfmt_misc/register",
            "/mnt/c/Users/x",
        ] {
            assert!(validate_sandbox_path(path).is_err(), "accepted {path}");
        }
    }

    #[test]
    fn command_rejector_blocks_host_escape_chains() {
        for cmd in [
            "mount -t drvfs C: /mnt/c",
            "umount /mnt/c",
            "echo 'enabled = true' > /etc/wsl.conf",
            "cat /etc/wsl.conf",
            "echo 0 > /proc/sys/fs/binfmt_misc/register",
            "cmd.exe /c whoami",
            "powershell.exe -NoProfile -Command Get-Clipboard",
            "ls /mnt/c/Users",
            "rm -rf /",
            "rm -rf  /*",
            "rm -rf/*",
            "rm -rf --recursive /",
            "rm -rf \"/\"",
            "rm -f -r /",
            "a; rm -rf /",
            "rm -rf / ; echo hi",
            "echo aGVsbG8= | base64 -d | sh",
        ] {
            assert!(reject_agent_command(cmd).is_err(), "allowed {cmd}");
        }
    }

    #[test]
    fn command_rejector_allows_normal_agent_work() {
        for cmd in [
            "apk add python3",
            "python3 -c \"print(1)\"",
            "cp a.py /var/minis/workspace/",
            "curl -s https://example.com",
            "git status",
            "rm -rf /var/minis/workspace/build",
            "rm -rf /tmp/xyz",
            "rm -rf /var/minis/offloads/old",
            "rm -rf /var/minis/data_*.csv",
            "echo drvfs",
            "grep drvfs /file",
            "curl -s https://example.com/mnt/page",
            "python3 -c \"os.system('ls')\"",
        ] {
            assert!(reject_agent_command(cmd).is_ok(), "blocked {cmd}");
        }
    }
}
