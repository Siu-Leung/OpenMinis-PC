import React, { useState, useEffect, useRef } from "react";
import { ProviderManager } from "./components/ProviderManager";
import { ModelGroupManager, ModelGroupItem, FullModelGroupsState, DefaultsConfig, AgentLoopModelEntry } from "./components/ModelGroupManager";
import { LogsManager } from "./components/LogsManager";
import { BackupRestoreManager } from "./components/BackupRestoreManager";
import { UnifiedModelPicker } from "./components/UnifiedModelPicker";
import { FloatingToolBar, ToolStepStatus } from "./components/FloatingToolBar";
import { MarkdownImage } from "./components/MarkdownImage";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  PanelLeft,
  Pin,
  Edit3,
  Download,
  FileUp,
  Archive,
  Plus,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Zap,
  ArrowUp,
  ArrowUpToLine,
  FolderPlus,
  MessageSquare,
  GitFork,
  Settings as SettingsIcon,
  Search,
  Trash2,
  Terminal,
  ExternalLink,
  RotateCcw,
  Check,
  Copy,
  Brain,
  Globe,
  FileText,
  AlertTriangle,
  RefreshCw,
  X,
  CheckCircle2,
  Loader2,
  Server,
  Layers,
  Sparkles,
  Sliders,
  Clock,
  ArrowLeft,
  Lock,
  BarChart3,
  Sparkle,
  Lightbulb,
  Folder,
  SlidersHorizontal,
  Compass,
  ArrowRight,
  Info,
  Shield,
  FileCode,
  Power,
  Square,
  Play,
  MoreHorizontal,
  Palette,
  Puzzle,
  HardDrive,
  Heart,
  Volume2
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { CodeBlock } from "./components/CodeBlock";
import { ToolLiveModal } from "./components/ToolLiveModal";
import { AttachmentCard } from "./components/AttachmentCard";

type AttachmentKind = "image" | "video" | "audio" | "document" | "archive" | "binary";
type AttachmentStatus = "loading" | "ready" | "failed";

interface AttachmentMeta {
  id: string;
  name: string;
  storedName: string;
  sandboxPath: string;
  minisUrl: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  sizeStr: string;
}

interface AttachmentItem extends AttachmentMeta {
  previewDataUrl?: string;
  status: AttachmentStatus;
  error?: string;
}

/** 官方移动端模型：每个会话保留自己的运行态，切换会话不停止后台运行。 */
interface SessionRuntime {
  sessionId: string;
  streamId: string | null;
  messages: ChatMessage[];
  streamingText: string;
  streamingThinking: string;
  toolSteps: ToolStepStatus[];
  status: string;
  loading: boolean;
  activeToolName: string | null;
}

function attachmentKindForName(name: string, mimeType = ""): AttachmentKind {
  const mime = mimeType.toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  const ext = name.toLowerCase().split(".").pop() || "";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "tif", "tiff"].includes(ext)) return "image";
  if (["mp4", "m4v", "mov", "webm", "avi", "mkv"].includes(ext)) return "video";
  if (["mp3", "wav", "m4a", "ogg", "flac", "aac"].includes(ext)) return "audio";
  if (["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz"].includes(ext)) return "archive";
  if (["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "md", "csv", "json", "xml", "yaml", "yml", "toml", "ini", "rs", "py", "js", "ts", "tsx", "jsx", "java", "kt", "swift", "c", "cc", "cpp", "h", "hpp", "go", "sh", "sql", "html", "css"].includes(ext)) return "document";
  return "binary";
}

function attachmentSizeLabel(size: number): string {
  if (size >= 1024 * 1024 * 1024) return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}

function normalizeAttachment(raw: any, index = 0): AttachmentItem {
  const name = String(raw?.name || raw?.originalName || raw?.original_name || `file-${index + 1}`);
  const previewDataUrl = raw?.previewDataUrl || raw?.preview_data_url || raw?.dataUrl || raw?.data_url;
  const rawMinisUrl = String(raw?.minisUrl || raw?.minis_url || "");
  const rawSandboxPath = String(raw?.sandboxPath || raw?.sandbox_path || "");
  const sandboxPath = rawSandboxPath || (rawMinisUrl.startsWith("minis://attachments/")
    ? `/var/minis/attachments/${rawMinisUrl.slice("minis://attachments/".length)}`
    : "");
  const minisUrl = rawMinisUrl || (sandboxPath.startsWith("/var/minis/")
    ? `minis://${sandboxPath.slice("/var/minis/".length)}`
    : "");
  const mimeType = String(raw?.mimeType || raw?.mime_type || "application/octet-stream");
  const kind = (raw?.kind || (raw?.isMedia ? "image" : attachmentKindForName(name, mimeType))) as AttachmentKind;
  const sizeBytes = Number(raw?.sizeBytes ?? raw?.size_bytes ?? 0) || 0;
  return {
    id: String(raw?.id || `attachment-${index}-${name}`),
    name,
    storedName: String(raw?.storedName || raw?.stored_name || sandboxPath.split("/").pop() || name),
    sandboxPath,
    minisUrl,
    mimeType,
    kind,
    sizeBytes,
    sizeStr: String(raw?.sizeStr || raw?.size_str || attachmentSizeLabel(sizeBytes)),
    previewDataUrl: typeof previewDataUrl === "string" && previewDataUrl.startsWith("data:") ? previewDataUrl : undefined,
    status: (raw?.status || "ready") as AttachmentStatus,
    error: raw?.error,
  };
}

type ContentBlockKind = "thinking" | "text" | "tool_use";

interface ContentBlock {
  kind: ContentBlockKind;
  content?: string;
  duration?: number;
  id?: string;
  tool?: string;
  args?: any;
  status?: "running" | "success" | "failed";
  output?: string;
}

interface ChatMessage {
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  thinking?: string;
  thinking_duration?: number;
  tool_calls?: any;
  tool_call_id?: string;
  images?: string[];
  files?: AttachmentMeta[];
  /** 结构化内容块（对齐官方 AssistantBlock）。为空表示旧会话数据。 */
  blocks?: ContentBlock[];
}

interface Provider {
  id: string;
  name: string;
  provider_url: string;
  api_key: string;
  models: string[];
  provider_type?: "openai" | "anthropic" | "gemini" | "xai" | "kimi" | "siliconflow" | "ollama" | "custom";
  auto_append_v1?: boolean;
  custom_user_agent?: string;
  api_format?: "chat" | "responses";
  is_azure?: boolean;
  image_generation?: "auto" | "images_api" | "chat";
  latency_ms?: number;
}

interface AgentConfig {
  session_id?: string;
  provider_id?: string;
  provider_url: string;
  api_key: string;
  model: string;
  fallback_models?: string[];
  fallback_targets?: { model: string; provider_url?: string; api_key?: string }[];
  system_prompt?: string;
  thinking_level?: string;
  thinking_budget?: number;
  context_limit_tokens?: number;
}

interface SessionRecord {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  preview: string;
}

interface SingleUsageRecord {
  timestamp: number;
  session_id: string;
  model_id: string;
  provider_id: string;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
}

interface ModelDetailMetrics {
  display_pure_input: string;
  display_output: string;
  display_cached: string;
  display_hit_rate: string;
  display_daily_avg: string;
  display_session_avg: string;
  session_count: number;
  active_days: number;
}

interface ModelUsageSummary {
  model_id: string;
  provider_id: string;
  prompt_tokens: number;
  completion_tokens: number;
  cached_tokens: number;
  display_input: string;
  display_output: string;
  details: ModelDetailMetrics;
}

interface TotalUsageDashboard {
  total_input_tokens: number;
  total_output_tokens: number;
  total_cached_tokens: number;
  cache_hit_rate_pct: number;
  display_total_input: string;
  display_total_output: string;
  display_cached_read: string;
  display_hit_rate: string;
  model_rankings: ModelUsageSummary[];
}



interface SandboxDiagnostics {
  isInstalled: boolean;
  distroState: string;
  distroName: string;
  isolationActive: boolean;
  isolationText: string;
}

interface McpServer {
  id: string;
  name: string;
  server_type: string;
  command_or_url: string;
  enabled: boolean;
  tools_count: number;
  description?: string;
}

interface SkillItem {
  id: string;
  name: string;
  description: string;
  path: string;
  enabled: boolean;
}

interface SoulConfig {
  name: string;
  instruction: string;
  active: boolean;
}

interface MountedFolderItem {
  id: string;
  name: string;
  host_path: string;
  sandbox_mount_path: string;
  is_mounted: boolean;
}

interface QueuedPrompt {
  id: string;
  text: string;
  attachments: AttachmentItem[];
  sessionId: string | null;
}

interface EnvVarEntry {
  key: string;
  value: string;
  note?: string;
}

const formatDisplayVersion = (version: string) => {
  const parts = version.replace(/^v/, "").split(".").map(n => parseInt(n || "0", 10));
  if (parts.length === 3) parts.splice(2, 0, 0);
  return parts.join(".");
};

const AVATAR_COLORS = [
  { bg: "bg-[#E1F5FE]", text: "text-[#0288D1]" },
  { bg: "bg-[#EDE7F6]", text: "text-[#5E35B1]" },
  { bg: "bg-[#E8F5E9]", text: "text-[#388E3C]" },
  { bg: "bg-[#FFF3E0]", text: "text-[#F57C00]" },
  { bg: "bg-[#FCE4EC]", text: "text-[#C2185B]" },
];

const ROTATING_PLACEHOLDERS = [
  "发送给 Minis...",
  "在 Alpine 沙箱中编写并执行 Python 脚本...",
  "使用 Edge 浏览器自动化提取网页正文...",
  "分析 /var/minis/workspace 中的数据并制表...",
  "开启高强度深度思考推演复杂任务...",
];

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  images?: string[];
  files?: AttachmentMeta[];
  /** 结构化内容块：按到达顺序渲染 thinking / tool_use / text。 */
  blocks?: ContentBlock[];
  thinking?: string;
  thinking_duration?: number;
  /** 该 turn 在原始 messages 数组中的起始索引 (用于重试/打断精确定位) */
  startMsgIdx: number;
  toolSteps: {
    name: string;
    label: string;
    icon: any;
    color: string;
    detail: string;
    content: string;
  }[];
}

function aggregateMessagesIntoTurns(messages: ChatMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  let currentAssistantTurn: ChatTurn | null = null;

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "system") continue;

    if (m.role === "user") {
      if (currentAssistantTurn) {
        turns.push(currentAssistantTurn);
        currentAssistantTurn = null;
      }
      turns.push({
        id: `turn-user-${i}`,
        role: "user",
        content: m.content,
        images: m.images,
        files: m.files,
        startMsgIdx: i,
        toolSteps: [],
      });
    } else if (m.role === "tool") {
      if (!currentAssistantTurn) {
        currentAssistantTurn = {
          id: `turn-asst-${i}`,
          role: "assistant",
          content: "",
          startMsgIdx: i,
          toolSteps: [],
        };
      }
      const info = getToolDisplayInfo(m.content);
      currentAssistantTurn.toolSteps.push(info);
      // 恢复结构化工具块（旧会话可能没有 blocks，回退到 tool 消息聚合）。
      if (m.blocks && m.blocks.length > 0) {
        currentAssistantTurn.blocks = [...(currentAssistantTurn.blocks || []), ...m.blocks];
      } else if (currentAssistantTurn.id === `turn-asst-${i}`) {
        currentAssistantTurn.blocks = currentAssistantTurn.blocks || [];
      }
      if (m.images?.length) {
        currentAssistantTurn.images = Array.from(new Set([
          ...(currentAssistantTurn.images || []),
          ...m.images,
        ]));
      }
    } else if (m.role === "assistant") {
      if (!currentAssistantTurn) {
        currentAssistantTurn = {
          id: `turn-asst-${i}`,
          role: "assistant",
          content: m.content || "",
          thinking: m.thinking,
          thinking_duration: m.thinking_duration,
          images: m.images,
          startMsgIdx: i,
          toolSteps: [],
        };
      } else {
        if (m.thinking) currentAssistantTurn.thinking = m.thinking;
        if (m.thinking_duration) currentAssistantTurn.thinking_duration = m.thinking_duration;
        // 恢复 assistant 消息的结构化块（思考 / 正文 / 已完成工具调用）。
        if (m.blocks && m.blocks.length > 0) {
          currentAssistantTurn.blocks = [...(currentAssistantTurn.blocks || []), ...m.blocks];
        }
        if (m.images?.length) {
          currentAssistantTurn.images = Array.from(new Set([
            ...(currentAssistantTurn.images || []),
            ...m.images,
          ]));
        }
        if (m.content && m.content.trim()) {
          currentAssistantTurn.content = m.content;
        }
      }
    }
  }

  if (currentAssistantTurn) {
    turns.push(currentAssistantTurn);
  }

  return turns;
}

function getToolDisplayInfo(content: string) {
  try {
    const parsed = JSON.parse(content);
    if (parsed.exit_code !== undefined) {
      return {
        name: "shell_execute",
        icon: Terminal,
        label: "Linux Shell 终端执行",
        color: "text-[#34C759]",
        detail: `命令退出码: ${parsed.exit_code}\n\n标准输出:\n${parsed.stdout || "(空)"}\n\n标准错误:\n${parsed.stderr || "(无)"}`,
        content,
      };
    }
    if (parsed.path && parsed.content !== undefined) {
      return {
        name: "file_read",
        icon: FileText,
        label: `读取文件: ${parsed.path}`,
        color: "text-[#0A84FF]",
        detail: parsed.content,
        content,
      };
    }
    if (parsed.path && parsed.success) {
      return {
        name: "file_write",
        icon: FileText,
        label: `写入文件: ${parsed.path}`,
        color: "text-[#30D158]",
        detail: `已成功保存到: ${parsed.path}\n统一资源直链: ${parsed.minis_url || ""}`,
        content,
      };
    }
    if (parsed.data || parsed.success !== undefined) {
      return {
        name: "browser_use",
        icon: Globe,
        label: "Edge 浏览器自动化",
        color: "text-[#32ADE6]",
        detail: parsed.data || JSON.stringify(parsed, null, 2),
        content,
      };
    }
    if (parsed.clipboard_text !== undefined) {
      return {
        name: "clipboard_read",
        icon: Copy,
        label: "读取 Windows 剪贴板",
        color: "text-[#FF9500]",
        detail: parsed.clipboard_text || "(剪贴板为空)",
        content,
      };
    }
    if (parsed.results) {
      return {
        name: "memory_search",
        icon: Brain,
        label: `回忆检索结果 (${parsed.results.length}条)`,
        color: "text-[#BF5AF2]",
        detail: JSON.stringify(parsed.results, null, 2),
        content,
      };
    }
  } catch {}

  return {
    name: "tool",
    icon: Terminal,
    label: "工具调度执行结果",
    color: "text-[#0A84FF]",
    detail: content,
    content,
  };
}

function inferToolType(toolName: string): ToolStepStatus["toolType"] {
  if (toolName === "shell_execute" || toolName === "open_terminal") return "shell";
  if (toolName === "browser_use") return "browser";
  if (toolName === "file_read" || toolName === "file_write" || toolName === "file_edit") return "file";
  if (toolName === "memory_write" || toolName === "memory_search") return "memory";
  if (toolName === "clipboard_read" || toolName === "clipboard_write") return "clipboard";
  if (toolName === "system_notification") return "notification";
  if (toolName === "system_info") return "info";
  return "other";
}

function toolDisplayTitle(toolName: string): string {
  const map: Record<string, string> = {
    shell_execute: "执行 Shell 命令",
    open_terminal: "打开交互终端",
    browser_use: "浏览网页",
    file_read: "读取文件",
    file_write: "写入文件",
    file_edit: "编辑文件",
    memory_write: "写入记忆",
    memory_search: "检索记忆",
    clipboard_read: "读取剪贴板",
    clipboard_write: "写入剪贴板",
    system_notification: "发送通知",
    system_info: "查询系统信息",
  };
  return map[toolName] || toolName;
}

function groupSessionsByDate(sessions: SessionRecord[]) {
  const groups: { label: string; items: SessionRecord[] }[] = [
    { label: "今天", items: [] },
    { label: "昨天", items: [] },
    { label: "过去 7 天", items: [] },
    { label: "过去 30 天", items: [] },
    { label: "更早", items: [] },
  ];

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86400000;
  const startOf7Days = startOfToday - 7 * 86400000;
  const startOf30Days = startOfToday - 30 * 86400000;

  for (const s of sessions) {
    const rawTime = s.updated_at || s.created_at || Date.now();
    const time = rawTime < 10_000_000_000 ? rawTime * 1000 : rawTime;
    if (time >= startOfToday) {
      groups[0].items.push(s);
    } else if (time >= startOfYesterday) {
      groups[1].items.push(s);
    } else if (time >= startOf7Days) {
      groups[2].items.push(s);
    } else if (time >= startOf30Days) {
      groups[3].items.push(s);
    } else {
      groups[4].items.push(s);
    }
  }

  return groups.filter(g => g.items.length > 0);
}

function SessionActivityIndicator({ status }: { status: string }) {
  const label = status === "thinking"
    ? "正在思考"
    : status === "answering"
      ? "正在回复"
      : status === "connecting"
        ? "正在连接"
        : status === "stopping"
          ? "正在停止"
          : "正在执行工具";
  return (
    <span className="session-activity" title={label} aria-label={label}>
      <i />
      <i />
      <i />
    </span>
  );
}

export default function App() {
  // 沙箱状态与向导
  const [sandboxReady, setSandboxReady] = useState<boolean>(true);
  const [sandboxNeedRestart, setSandboxNeedRestart] = useState<boolean>(false);
  const [showInitModal, setShowInitModal] = useState<boolean>(false);
  const [initPercent, setInitPercent] = useState<number>(0);
  const [initCurrentText, setInitCurrentText] = useState<string>("准备中...");
  const [initLogs, setInitLogs] = useState<string[]>([]);
  const [initError, setInitError] = useState<string | null>(null);

  // 侧边栏与会话
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [sessionSearch, setSessionSearch] = useState("");
  const [showTopMenu, setShowTopMenu] = useState(false);

  // 全功能设置模态窗口及其子页面路由 (全面对标原版 Settings 8 大分区)
  const [settingsView, setSettingsView] = useState<
    "none" | "root" | "providers" | "model_groups" | "usage" | "mcp" | "memory" | "browser_settings" | "rootfs" | "about" | "appearance" | "skills" | "soul" | "mounts" | "logs" | "backup" | "env_vars" | "scheduled" | "permissions" | "background" | "shared_folders"
  >("none");

  // 内置独立浏览器窗口状态
  const [showBrowserWindow, setShowBrowserWindow] = useState<boolean>(false);
  const [browserUrl, setBrowserUrl] = useState<string>("https://cn.bing.com");
  const [currentNavUrl, setCurrentNavUrl] = useState<string>("https://cn.bing.com");

  // 浏览器专属设置
  const [browserSettings, setBrowserSettings] = useState({
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
    timeoutSecs: 20,
    headlessDefault: true,
  });

  // 供应商状态由后端 DPAPI 存储负责持久化；localStorage 仅用于一次性旧数据迁移。
  const [providers, setProviders] = useState<Provider[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [activeProviderId, setActiveProviderId] = useState<string>(() => {
    return localStorage.getItem("openminis_active_provider_id_v4") || "";
  });
  const [activeModel, setActiveModel] = useState<string>(() => {
    // 优先读取本地持久化选中的模型与服务商；若为空或为过期的默认值，自动选取首个有效服务商与模型
    const storedModel = localStorage.getItem("openminis_active_model_v4");
    return storedModel && storedModel !== "deepseek-chat" ? storedModel : "";
  });
  const [thinkingLevel, setThinkingLevel] = useState<string>(() => {
    return localStorage.getItem("openminis_thinking_level") || "high";
  });

  // 模型组状态
  const [modelGroupsState, setModelGroupsState] = useState<FullModelGroupsState>({
    groups: [],
    defaults: {
      default_primary_group: "无",
      default_sub_model: "无",
      voice_input: "无",
      voice_output: "无",
      vision_input: "无"
    },
    agent_loop_models: []
  });

  // Token 用量仪表盘
  const [usageDashboard, setUsageDashboard] = useState<TotalUsageDashboard>({
    total_input_tokens: 0,
    total_output_tokens: 0,
    total_cached_tokens: 0,
    cache_hit_rate_pct: 0,
    display_total_input: "0",
    display_total_output: "0",
    display_cached_read: "0",
    display_hit_rate: "0.0%",
    model_rankings: []
  });

  // 会话置顶与右键菜单 (对标 Hermes PC)
  const [pinnedSessionIds, setPinnedSessionIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("openminis_pinned_sessions") || "[]");
    } catch {
      return [];
    }
  });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; session: SessionRecord } | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renamingTitle, setRenamingTitle] = useState<string>("");
  const [copiedMessageIdx, setCopiedMessageIdx] = useState<number | null>(null);

  // Minis Computer 详情模态框当前选中的步骤
  const [activeLiveModalStep, setActiveLiveModalStep] = useState<ToolStepStatus | null>(null);

  // 默认非系统盘主工作存储盘 (如 D:\Minis)
  const [defaultMinisHostDir, setDefaultMinisHostDir] = useState<string>("");

  // 工具执行步骤状态 (对标原版 FloatingToolBar 的 toolBlocks)
  const [toolSteps, setToolSteps] = useState<ToolStepStatus[]>([]);

  // 智能贴底与滚动位置
  const [isAtBottom, setIsAtBottom] = useState(true);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // 定时计划任务 (Scheduled Tasks)
  const [scheduledTasks, setScheduledTasks] = useState<any[]>([]);
  const [newTaskName, setNewTaskName] = useState("");
  const [newTaskTime, setNewTaskTime] = useState("09:00");
  const [newTaskPrompt, setNewTaskPrompt] = useState("");
  const [newTaskRepeat, setNewTaskRepeat] = useState<string>("daily");

  // 权限与安全开关 (Permissions)
  const [permissionConfig, setPermissionConfig] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("openminis_permissions") || JSON.stringify({
        allowMinisConfig: true,
        allowOffload: true,
        isolateHostDrives: true,
      }));
    } catch {
      return { allowMinisConfig: true, allowOffload: true, isolateHostDrives: true };
    }
  });

  // 记忆系统双 Tab 状态
  const [memoryTab, setMemoryTab] = useState<"global" | "daily">("global");
  const [globalMemoryText, setGlobalMemoryText] = useState<string>("");
  const [isSavingGlobalMem, setIsSavingGlobalMem] = useState<boolean>(false);
  const [globalMemSavedToast, setGlobalMemSavedToast] = useState<boolean>(false);

  // 后台与系统运行策略 (Background & System)
  const [backgroundConfig, setBackgroundConfig] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("openminis_background") || JSON.stringify({
        minimizeToTray: true,
        keepSandboxHot: true,
      }));
    } catch {
      return { minimizeToTray: true, keepSandboxHot: true };
    }
  });

  const loadScheduledTasks = async () => {
    try {
      const res = await invoke<any[]>("list_tasks");
      setScheduledTasks(res || []);
    } catch (e) {
      console.error("加载定时任务失败:", e);
    }
  };

  // 小电脑交互回调
  // 浏览器接管：连接 Agent 正在操作的宿主 Edge 会话（同一 profile / tab），
  // 不再用 iframe 重新打开网址（官方 BrowserTabPool：Agent 与用户共享同一浏览器状态）。
  const handleComputerTakeover = async (url: string) => {
    const target = (url || "").trim();
    if (!target) return;
    try {
      await invoke("browser_takeover", { url: target });
    } catch (err) {
      console.error("接管浏览器失败:", err);
      alert(`接管浏览器失败: ${err}`);
    }
  };

  // 工具步骤折叠状态 (Turn 级)
  const [expandedToolTurns, setExpandedToolTurns] = useState<{ [turnId: string]: boolean }>({});
  // 消息右键上下文菜单 (对标原版 117dbaf09febb772242d9c62928d86b3_2351b6.jpg)
  const [messageContextMenu, setMessageContextMenu] = useState<{
    x: number;
    y: number;
    turnIndex: number;
    turn: ChatTurn;
  } | null>(null);

  const handleMessageContextMenu = (e: React.MouseEvent, turnIndex: number, turn: ChatTurn) => {
    e.preventDefault();
    e.stopPropagation();
    setMessageContextMenu({
      x: e.clientX,
      y: e.clientY,
      turnIndex,
      turn,
    });
  };

  const handleRetryFromUserTurn = async (turnIndex: number, turn: ChatTurn) => {
    setMessageContextMenu(null);

    // 精确定位: 用 turn.startMsgIdx 在原始 messages 数组里定位截断点
    // - 右键 user turn: 保留该 user 消息及之前的所有消息, 删除后续(即重发该问题)
    // - 右键 assistant turn: 保留到该 assistant 之前(即重新生成该回答)
    const cutIdx = turn.role === "user" ? turn.startMsgIdx + 1 : turn.startMsgIdx;
    const truncated = messages.slice(0, cutIdx);

    // 确保 system 消息始终保留在开头
    if (truncated.length === 0 || truncated[0].role !== "system") {
      const sysMsg = messages.find(m => m.role === "system");
      if (sysMsg) {
        truncated.unshift(sysMsg);
      }
    }

    // 若正在生成, 先打断当前生成再重试 (真正的「打断重试」)
    if (loading) {
      clearTypingBuffer();
      try {
        // 旧重试路径同样只停止当前流，避免误停其它会话。
      await invoke("abort_agent_turn", { streamId: activeStreamIdRef.current });
      } catch (e) {
        console.error("打断生成失败:", e);
      }
      setLoading(false);
      setAgentStatus("idle");
    }

    setMessages(truncated);
    if (typingFrameRef.current !== null) {
      cancelAnimationFrame(typingFrameRef.current);
      typingFrameRef.current = null;
    }
    const retryStreamId = crypto.randomUUID();
    activeStreamIdRef.current = retryStreamId;
    activeStreamSessionRef.current = currentSessionId;
    typingGenerationRef.current += 1;
    const retryGeneration = typingGenerationRef.current;
    typingBufferRef.current = "";
    typingLastFrameRef.current = 0;
    finishTypingDrain();
    setLoading(true);
    setStreamingText("");
    setStreamingThinking("");

    const matchedGroup = modelGroupsState.groups.find(g => g.name === activeModel || g.fallback_models.includes(activeModel));
    let actualModel = activeModel;
    let fallbackTargets: any[] = [];
    if (matchedGroup && matchedGroup.name === activeModel && matchedGroup.fallback_models.length > 0) {
      actualModel = matchedGroup.fallback_models[0];
      for (const m of matchedGroup.fallback_models.slice(1)) {
        const owner = providers.find(p => p.models.includes(m));
        fallbackTargets.push({ model: m, provider_url: owner?.provider_url, api_key: owner?.api_key });
      }
    }
    const ownerProvider = providers.find(p => p.models.includes(actualModel)) || providers.find(p => p.id === activeProviderId) || providers[0];

    const config: any = {
      session_id: currentSessionId || undefined,
      provider_id: ownerProvider?.id,
      provider_url: ownerProvider?.provider_url,
      api_key: ownerProvider?.api_key,
      model: actualModel,
      auto_append_v1: ownerProvider?.auto_append_v1 ?? true,
      fallback_models: fallbackTargets.map(t => t.model),
      fallback_targets: fallbackTargets,
      thinking_level: thinkingLevel,
      context_limit_tokens: matchedGroup?.limit_context && matchedGroup.max_context && matchedGroup.max_context !== "unlimited"
        ? Number.parseInt(matchedGroup.max_context, 10) * 1000
        : undefined,
    };

    let retryCompletedHistory = truncated;
    try {
      const updated = await invoke<ChatMessage[]>("run_agent_turn", {
        config,
        streamId: retryStreamId,
        sessionId: currentSessionId,
        messages: truncated,
      });
      await waitForTypingDrain(retryGeneration);
      if (activeStreamIdRef.current !== retryStreamId) return;
      if (currentSessionId !== activeStreamSessionRef.current) return;
      retryCompletedHistory = updated;
      setMessages(updated);
      loadSessions();
    } catch (err) {
      if (activeStreamIdRef.current === retryStreamId) {
        alert(`重试失败: ${err}`);
      }
    } finally {
      if (activeStreamIdRef.current === retryStreamId) {
        activeStreamIdRef.current = null;
        activeStreamSessionRef.current = null;
        setLoading(false);
        setStreamingText("");
        setStreamingThinking("");
        setAgentStatus("idle");
        const nextPrompt = promptQueueRef.current[0];
        if (nextPrompt) {
          promptQueueRef.current = promptQueueRef.current.slice(1);
          setPromptQueue(promptQueueRef.current);
          queueMicrotask(() => handleSend(nextPrompt, retryCompletedHistory, currentSessionId || undefined));
        }
      }
    }
  };

  const handleEditUserTurn = (turnIndex: number, turn: ChatTurn) => {
    setMessageContextMenu(null);
    setInput(turn.content);
    // 编辑问题 = 保留到该 user turn 之前, 把问题放回输入框重发
    setMessages(messages.slice(0, turn.startMsgIdx));
  };

  const handleDeleteFromTurn = (turnIndex: number, turn: ChatTurn) => {
    setMessageContextMenu(null);
    if (!confirm("确定要删除此消息及后续所有记录吗？")) return;
    // 删除 = 保留到该 turn 之前(不含该 turn 本身)
    setMessages(messages.slice(0, turn.startMsgIdx));
  };



  // 拖拽文件状态 (Drag & Drop)
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // 重启沙箱状态与提示
  const [isRestartingSandbox, setIsRestartingSandbox] = useState(false);
  const [sandboxRestartToast, setSandboxRestartToast] = useState<string | null>(null);

  // 全局彻底屏蔽浏览器默认 Chromium 右键菜单，并实现点击任意空白处取消应用菜单 (解决 Bug 2)
  useEffect(() => {
    const handleGlobalContextMenu = (e: MouseEvent) => {
      // 若右键发生在输入框或文本域中，放行或展示原生粘贴交互，不粗暴拦截
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) {
        return;
      }
      // 在最外层捕获阶段彻底拦截其余区域的 Chromium 默认右键菜单 (返回、重新加载、检查等)
      e.preventDefault();
    };
    const handleGlobalClick = () => {
      setMessageContextMenu(null);
      setContextMenu(null);
    };
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMessageContextMenu(null);
        setContextMenu(null);
      }
    };
    window.addEventListener("contextmenu", handleGlobalContextMenu, true); // capture = true
    window.addEventListener("click", handleGlobalClick);
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => {
      window.removeEventListener("contextmenu", handleGlobalContextMenu, true);
      window.removeEventListener("click", handleGlobalClick);
      window.removeEventListener("keydown", handleGlobalKeyDown);
    };
  }, []);

  const handleContextMenu = (e: React.MouseEvent, session: SessionRecord) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: Math.min(e.clientX + 8, window.innerWidth - 240),
      y: Math.min(e.clientY + 4, window.innerHeight - 340),
      session,
    });
  };

  const togglePinSession = (id: string) => {
    const next = pinnedSessionIds.includes(id)
      ? pinnedSessionIds.filter(x => x !== id)
      : [...pinnedSessionIds, id];
    setPinnedSessionIds(next);
    localStorage.setItem("openminis_pinned_sessions", JSON.stringify(next));
    setContextMenu(null);
  };

  const startRenameSession = (session: SessionRecord) => {
    setRenamingSessionId(session.id);
    setRenamingTitle(session.title);
    setContextMenu(null);
  };

  const saveRenameSession = async (id: string) => {
    if (renamingTitle.trim()) {
      await invoke("rename_session", { id, title: renamingTitle.trim() });
      loadSessions();
    }
    setRenamingSessionId(null);
  };

  const handleExportSession = async (session: SessionRecord) => {
    setContextMenu(null);
    try {
      const msgs = await invoke<ChatMessage[]>("get_session_messages", { id: session.id });
      let md = `# ${session.title}\n\n*导出时间: ${new Date().toLocaleString()}*\n\n---\n\n`;
      for (const m of msgs) {
        const roleName = m.role === "user" ? "👤 用户" : "🤖 Minis";
        md += `### ${roleName}\n\n${m.content}\n\n`;
      }
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${session.title.replace(/[\\/:*?"<>|]/g, "_") || "session"}.md`;
      a.click();
    } catch (err) {
      alert(`导出失败: ${err}`);
    }
  };

  const handleRegenerateSessionTitle = async (session: SessionRecord) => {
    setContextMenu(null);
    try {
      const msgs = await invoke<ChatMessage[]>("get_session_messages", { id: session.id });
      const firstUser = msgs.find(m => m.role === "user");
      if (!firstUser || !firstUser.content.trim()) return;
      let clean = firstUser.content
        .replace(/^(请帮我|帮我|请问|我想|给我|麻烦你|查一下|搜索|打开)/g, "")
        .replace(/[？?！!。，,、\n]/g, " ")
        .trim();
      const words = clean.split(/\s+/).filter(Boolean);
      let smart = words.slice(0, 3).join(" ");
      if (smart.length > 14) smart = smart.slice(0, 14);
      if (!smart) smart = "会话总结";
      await invoke("rename_session", { id: session.id, title: smart });
      loadSessions();
    } catch (e) {
      console.error("智能提炼标题失败:", e);
    }
  };

  const handleCompactSession = async (id: string) => {
    setContextMenu(null);
    handleCompactMessages();
  };

  const handleDuplicateSession = async (session: SessionRecord) => {
    setContextMenu(null);
    try {
      await invoke("duplicate_session", { id: session.id });
      loadSessions();
    } catch (err) {
      alert(`克隆会话失败: ${err}`);
    }
  };

  const handleForkFromTurn = async (turnIndex: number, turn: ChatTurn) => {
    setMessageContextMenu(null);
    const cutIdx = turn.startMsgIdx + 1;
    const forkedMessages = messages.slice(0, cutIdx);
    if (forkedMessages.length === 0) return;

    const newSid = "fork_" + Date.now().toString(36);
    setCurrentSessionId(newSid);
    setMessages(forkedMessages);
    alert("已成功从此消息分叉为新会话！你可以探索不同的推理路线。");
  };

  // 从历史会话消息中提取出最近的工具调用并恢复小电脑状态
  // 同时把 tool result 消息的输出与图片快照按 tool_call_id 精确配对回来
  const extractToolStepsFromMessages = (msgs: ChatMessage[]): ToolStepStatus[] => {
    // 1. 建立 tool_call_id -> result 映射 (含输出与 images 快照)
    const resultByCallId = new Map<string, { output?: string; image?: string }>();
    for (const m of msgs) {
      if (m.role === "tool" && m.tool_call_id) {
        const parsed = getToolDisplayInfo(m.content);
        resultByCallId.set(m.tool_call_id, {
          output: parsed.detail || m.content,
          image: m.images?.[0],
        });
      }
    }

    // 2. 遍历 assistant 的 tool_calls，绑定对应 result
    const steps: ToolStepStatus[] = [];
    for (const m of msgs) {
      if (m.tool_calls && Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          const fnName = tc.function?.name || tc.name || "tool_use";
          let fnArgs: any = {};
          try {
            fnArgs = typeof tc.function?.arguments === "string" ? JSON.parse(tc.function.arguments) : (tc.function?.arguments || {});
          } catch (_) {}
          const stepType = inferToolType(fnName);
          const commandOrUrl = stepType === "browser"
            ? (fnArgs?.url || "")
            : stepType === "shell"
              ? (fnArgs?.command || fnArgs?.cmd || "")
              : stepType === "file"
                ? (fnArgs?.path || "")
                : "";
          const callId = tc.id || `${fnName}-${Math.random()}`;
          const result = resultByCallId.get(tc.id || "");
          const output = result?.output;
          const outputSnippet = output && output.length > 2000
            ? output.slice(0, 2000) + "\n\n... [输出过长已截断]"
            : output;
          steps.push({
            id: callId,
            toolName: fnName,
            title: toolDisplayTitle(fnName),
            status: "success",
            toolType: stepType,
            commandOrUrl,
            outputSnippet,
            previewImageUrl: result?.image,
          });
        }
      }
    }
    return steps;
  };

  const handleDeleteSession = async (id: string) => {
    setContextMenu(null);
    if (confirm("确定要删除此历史会话吗？此操作不可逆。")) {
      await invoke("delete_session", { id });
      loadSessions();
      if (currentSessionId === id) {
        setCurrentSessionId(null);
        setMessages([]);
      }
    }
  };

  const handleRestartSandbox = async () => {
    setIsRestartingSandbox(true);
    setSandboxRestartToast("正在终止 WSL 沙箱实例并释放系统内存...");
    try {
      await invoke("restart_sandbox");
      setSandboxRestartToast("沙箱已成功冷启动！内核与共享卷挂载就绪。");
      await loadSandboxDiag();
      setTimeout(() => {
        setSandboxRestartToast(null);
        setIsRestartingSandbox(false);
      }, 2500);
    } catch (err: any) {
      setSandboxRestartToast(`重启失败: ${err}`);
      setTimeout(() => {
        setSandboxRestartToast(null);
        setIsRestartingSandbox(false);
      }, 3500);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setIsDraggingFile(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    setIsDraggingOver(false);

    const files = Array.from(e.dataTransfer.files);
    if (files.length === 0) return;

    for (const file of files) {
      await addPendingAttachment(file);
    }
  };

  // 对话流状态
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [agentStatus, setAgentStatus] = useState<string>("idle");
  const [runningSessionIds, setRunningSessionIds] = useState<string[]>([]);
  const [streamingText, setStreamingText] = useState<string>("");
  const [streamingThinking, setStreamingThinking] = useState<string>("");
  const [thinkingDuration, setThinkingDuration] = useState<number>(0);
  const [activeToolName, setActiveToolName] = useState<string | null>(null);
  // 可见流式缓冲：保留后端原始 chunk，并通过 RAF 自适应批量刷新 UI。
  const typingBufferRef = useRef<string>("");
  const typingFrameRef = useRef<number | null>(null);
  const typingLastFrameRef = useRef(0);
  const typingDrainResolversRef = useRef<Array<() => void>>([]);
  const typingGenerationRef = useRef(0);
  const activeStreamIdRef = useRef<string | null>(null);
  const activeStreamSessionRef = useRef<string | null>(null);
  // 官方移动端模型：正在运行的会话与当前显示会话分离，按 session 保存运行态。
  const currentSessionIdRef = useRef<string | null>(null);
  const runningSessionsRef = useRef<Map<string, SessionRuntime>>(new Map());
  const sessionLoadGenerationRef = useRef<number>(0);

  useEffect(() => {
    currentSessionIdRef.current = currentSessionId;
  }, [currentSessionId]);

  // 保存当前会话运行态：切走或停止时调用，避免流状态被全局覆盖。
  const snapshotRunningSession = (sessionId: string | null) => {
    if (!sessionId) return;
    runningSessionsRef.current.set(sessionId, {
      sessionId,
      streamId: activeStreamIdRef.current,
      messages,
      streamingText,
      streamingThinking,
      toolSteps,
      status: agentStatus,
      loading,
      activeToolName,
    });
  };

  // 恢复目标会话运行态：运行中会话恢复流式文本与工具状态，空闲会话恢复历史消息。
  const restoreRunningSession = (sessionId: string) => {
    const runtime = runningSessionsRef.current.get(sessionId);
    if (runtime) {
      setMessages(runtime.messages);
      setStreamingText(runtime.streamingText);
      setStreamingThinking(runtime.streamingThinking);
      setToolSteps(runtime.toolSteps);
      setAgentStatus(runtime.status);
      setActiveToolName(runtime.activeToolName);
      setLoading(runtime.loading);
      activeStreamIdRef.current = runtime.streamId;
      activeStreamSessionRef.current = runtime.loading ? sessionId : null;
      return;
    }
    setMessages([]);
    setStreamingText("");
    setStreamingThinking("");
    setToolSteps([]);
    setAgentStatus("idle");
    setActiveToolName(null);
    setLoading(false);
    activeStreamIdRef.current = null;
    activeStreamSessionRef.current = null;
  };
  const [fallbackToast, setFallbackToast] = useState<string | null>(null);

  // 附件与拖拽
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [promptQueue, setPromptQueue] = useState<QueuedPrompt[]>([]);
  const promptQueueRef = useRef<QueuedPrompt[]>([]);

  // 展开与交互状态
  const [expandedThinking, setExpandedThinking] = useState<{ [key: number]: boolean }>({});
  const [expandedThinkingBlocks, setExpandedThinkingBlocks] = useState<{ [key: string]: boolean }>({});
  const [expandedTools, setExpandedTools] = useState<{ [key: number]: boolean }>({});
  const [expandedUsageModels, setExpandedUsageModels] = useState<{ [key: string]: boolean }>({});
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [showModelPicker, setShowModelPicker] = useState<boolean>(false);
  const [selectedToolDetail, setSelectedToolDetail] = useState<any | null>(null);

  // 外观与主题
  const [themeMode, setThemeMode] = useState<"dark" | "light" | "system">(() => {
    return (localStorage.getItem("openminis_theme_mode") as any) || "dark";
  });
  const [oledMode, setOledMode] = useState<boolean>(() => {
    return localStorage.getItem("openminis_oled_mode") === "true";
  });
  const [accentColor, setAccentColor] = useState<string>(() => {
    return localStorage.getItem("openminis_accent_color") || "#0A84FF";
  });

  useEffect(() => {
    document.documentElement.style.setProperty("--accent-color", accentColor);
    localStorage.setItem("openminis_accent_color", accentColor);
  }, [accentColor]);

  // 主题模式同步到 html 根元素 (darkMode: 'class')
  useEffect(() => {
    const root = document.documentElement;
    const isDark = themeMode === "dark"
      || (themeMode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches)
      || oledMode; // OLED 模式强制深色
    root.classList.toggle("dark", isDark);
    root.classList.toggle("light", !isDark);
    localStorage.setItem("openminis_theme_mode", themeMode);
  }, [themeMode, oledMode]);

  // 技能、灵魂与外部挂载
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [soulConfig, setSoulConfig] = useState<SoulConfig>({ name: "Minis", instruction: "", active: true });
  const [mountedFolders, setMountedFolders] = useState<MountedFolderItem[]>([]);
  const [envVars, setEnvVars] = useState<EnvVarEntry[]>([]);
  const handlePickFolder = async () => {
    try {
      const picked = await invoke<string | null>("pick_folder");
      if (picked) {
        setNewMountHost(picked);
        if (!newMountName.trim()) {
          const segments = picked.replace(/\\+/g, "/").split("/").filter(Boolean);
          const folderName = segments[segments.length - 1] || "folder";
          setNewMountName(folderName);
        }
      }
    } catch (err) {
      console.error("选择文件夹失败:", err);
      alert(`打开文件夹选择器失败: ${err}`);
    }
  };

  const [newMountHost, setNewMountHost] = useState("");
  const [newMountName, setNewMountName] = useState("");

  // MCP、记忆与诊断
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [memoryText, setMemoryText] = useState("");
  const [fetchingModels, setFetchingModels] = useState(false);
  const [sandboxDiag, setSandboxDiag] = useState<SandboxDiagnostics>({
    isInstalled: true,
    distroState: "Running",
    distroName: "OpenMinisSandbox",
    isolationActive: true,
    isolationText: "零泄漏 (/mnt 宿主盘已彻底屏蔽)",
  });
  const [repairingSandbox, setRepairingSandbox] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState("");
  const [updateUrl, setUpdateUrl] = useState("");
  const [appVersion, setAppVersion] = useState("1.13.40");

  // 动态旋转占位符
  const [placeholderIndex, setPlaceholderIndex] = useState(0);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const thinkingTimerRef = useRef<any>(null);

  const finishTypingDrain = () => {
    const resolvers = typingDrainResolversRef.current.splice(0);
    if (resolvers.length === 0) return;
    requestAnimationFrame(() => resolvers.forEach(resolve => resolve()));
  };

  const pumpTypingBuffer = (timestamp: number, generation: number) => {
    if (generation !== typingGenerationRef.current) return;
    if (typingBufferRef.current) {
      const pending = typingBufferRef.current.length;
      const take = Math.min(pending, Math.max(1, Math.ceil(pending / 5), pending > 200 ? 64 : 0));
      const chunk = typingBufferRef.current.slice(0, take);
      typingBufferRef.current = typingBufferRef.current.slice(take);
      typingLastFrameRef.current = timestamp;
      setStreamingText(prev => prev + chunk);
    }
    if (typingBufferRef.current) {
      typingFrameRef.current = requestAnimationFrame(nextTimestamp =>
        pumpTypingBuffer(nextTimestamp, generation)
      );
    } else {
      typingFrameRef.current = null;
      finishTypingDrain();
    }
  };

  const enqueueStreamingText = (content: string, generation: number) => {
    if (generation !== typingGenerationRef.current) return;
    // 立即响应式吐出首段并启动平滑帧消费，确保流式可见感即时呈现
    setStreamingText(prev => prev + content);
  };

  const waitForTypingDrain = (generation: number) => {
    if (generation !== typingGenerationRef.current) return Promise.resolve();
    if (!typingBufferRef.current && typingFrameRef.current === null) return Promise.resolve();
    return new Promise<void>(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      typingDrainResolversRef.current.push(finish);
      window.setTimeout(() => {
        if (generation !== typingGenerationRef.current) {
          finish();
          return;
        }
        if (!settled && typingBufferRef.current) {
          const remaining = typingBufferRef.current;
          typingBufferRef.current = "";
          setStreamingText(prev => prev + remaining);
        }
        finish();
      }, 3000);
    });
  };

  const clearTypingBuffer = () => {
    if (typingFrameRef.current !== null) {
      cancelAnimationFrame(typingFrameRef.current);
      typingFrameRef.current = null;
    }
    typingGenerationRef.current += 1;
    activeStreamIdRef.current = null;
    activeStreamSessionRef.current = null;
    typingBufferRef.current = "";
    finishTypingDrain();
  };

  useEffect(() => {
    const timer = setInterval(() => {
      setPlaceholderIndex(prev => (prev + 1) % ROTATING_PLACEHOLDERS.length);
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  // 监听容器滚动，计算是否处于底部
  const handleMessageScroll = () => {
    if (!scrollContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollContainerRef.current;
    const atBottom = scrollHeight - scrollTop - clientHeight < 60;
    setIsAtBottom(atBottom);
  };

  // 智能贴底：仅在用户处于底部时随新内容滚动，离开底部时绝不抢夺滚轮
  useEffect(() => {
    if (isAtBottom && scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
    }
  }, [messages, streamingText, streamingThinking, attachments, activeToolName]);

  // 跳至上一轮用户提问 (Turn Walk)
  const handleJumpToPrevTurn = () => {
    const userNodes = document.querySelectorAll("[data-turn-role='user']");
    if (userNodes.length > 0) {
      const target = userNodes[userNodes.length - 1];
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  useEffect(() => {
    if (agentStatus === "thinking") {
      const start = Date.now();
      thinkingTimerRef.current = setInterval(() => {
        setThinkingDuration(Math.round((Date.now() - start) / 100) / 10);
      }, 100);
    } else if (thinkingTimerRef.current) {
      clearInterval(thinkingTimerRef.current);
      thinkingTimerRef.current = null;
    }
  }, [agentStatus]);

  useEffect(() => {
    // 重启后续跑：启用 WSL 后若已就绪，自动完成剩余沙箱导入与加固
    (async () => {
      try {
        const resumed = await invoke<boolean>("resume_bootstrap_sandbox");
        if (resumed) {
          console.info("[Bootstrap] 重启后自动续跑沙箱初始化完成");
        }
      } catch (e) {
        // 续跑失败不阻塞启动，用户可在设置中手动重试
        console.warn("[Bootstrap] 续跑沙箱初始化未执行:", e);
      }
      const ready = await invoke<boolean>("check_sandbox_status").catch(() => false);
      setSandboxReady(ready);
    })();

    loadSessions();
    loadModelGroups();
    loadUsage();
    loadMcpServers();
    loadSkills();
    loadSoul();
    loadMounts();
    loadProviders();
    // 读后端真实版本号 (tauri.conf.json package_info)
    invoke<string>("get_app_version").then(v => { if (v) setAppVersion(v); }).catch(() => {});
  }, []);

  // 监听 Agent 流式事件
  useEffect(() => {
    const unlistenPromise = listen<{ stream_id: string; session_id?: string; event_type: string; content: string }>("agent-stream", event => {
      const { stream_id, event_type, content } = event.payload;
      const streamSessionId = event.payload.session_id || activeStreamSessionRef.current;
      if (!stream_id || stream_id !== activeStreamIdRef.current) return;
      // 事件属于某个会话；若当前显示会话已切换，仍然更新对应会话的运行态，不污染当前视图。
      if (streamSessionId && streamSessionId !== currentSessionIdRef.current) {
        const runtime = runningSessionsRef.current.get(streamSessionId);
        if (runtime) {
          if (event_type === "thinking") runtime.streamingThinking += content;
          else if (event_type === "status") runtime.status = content;
          else if (event_type === "stopped") runtime.status = "stopping";
        }
        return;
      }
      if (event_type === "status") {
        setAgentStatus(content);
        if (content === "answering") {
          setActiveToolName(null);
          // 回答阶段保留小电脑 (原版小电脑持续可见), 由 stopped/用户手动关闭
        }
        if (content === "stopped") {
          setAgentStatus("stopping");
          // 由对应 invoke 的 finally 统一收尾，确保排队消息继续消费。
        }
      } else if (event_type === "thinking") {
        setAgentStatus("thinking");
        setStreamingThinking(prev => prev + content);
        // 同步到当前会话运行态，切换会话返回后继续可见
        if (streamSessionId) {
          const runtime = runningSessionsRef.current.get(streamSessionId);
          if (runtime) {
            runtime.streamingThinking += content;
            runtime.status = "thinking";
          }
        }
      } else if (event_type === "token") {
        setAgentStatus("answering");
        enqueueStreamingText(content, typingGenerationRef.current);
        if (streamSessionId) {
          const runtime = runningSessionsRef.current.get(streamSessionId);
          if (runtime) runtime.status = "answering";
        }
      } else if (event_type === "tool_start") {
        // 新版事件: content = { tool, args }, 旧版兼容: content = "正在调用: xxx"
        let toolName = "";
        let toolCallId = "";
        let toolArgs: any = {};
        try {
          const parsed = JSON.parse(content);
          if (parsed.tool) {
            toolName = parsed.tool;
            toolCallId = parsed.id || "";
            toolArgs = parsed.args || {};
          }
        } catch (_) {
          toolName = content.replace("正在调用: ", "");
        }
        setActiveToolName(toolName);
        // 维护 FloatingToolBar 工具步骤，并保留可供查看/接管的真实目标。
        const stepType = inferToolType(toolName);
        const realUrl = toolArgs?.url || "";
        const realCmd = toolArgs?.command || toolArgs?.cmd || "";
        const commandOrUrl = stepType === "browser"
          ? realUrl
          : stepType === "shell"
            ? realCmd
            : stepType === "file"
              ? toolArgs?.path || ""
              : "";
        setToolSteps(prev => [...prev, {
          id: toolCallId || `${toolName}-${Date.now()}`,
          toolName,
          title: toolDisplayTitle(toolName),
          status: "running",
          toolType: stepType,
          commandOrUrl,
        }]);
      } else if (event_type === "tool_snapshot") {
        try {
          const parsed = JSON.parse(content);
          if (parsed.id && parsed.url) {
            setToolSteps(prev => prev.map(step =>
              step.id === parsed.id ? { ...step, previewImageUrl: parsed.url } : step
            ));
          }
        } catch (_) {
          // Ignore malformed legacy snapshot events.
        }
      } else if (event_type === "tool_end") {
        setActiveToolName(null);
        // 新版事件: content = { tool, output } -> 提取真实输出与截图路径
        let toolCallId = "";
        let parsedOutput: string | undefined;
        let previewImg: string | undefined;
        let succeeded = true;
        try {
          const parsed = JSON.parse(content);
          toolCallId = parsed.id || "";
          parsedOutput = typeof parsed.output === "string" ? parsed.output : undefined;
          succeeded = parsed.success !== false;
          if (parsedOutput) {
            const imgMatch = parsedOutput.match(/minis:\/\/attachments\/([\w\-\.%]+\.(png|jpg|jpeg|gif|webp))/i);
            if (imgMatch) {
              previewImg = `minis://attachments/${imgMatch[1]}`;
            }
          }
        } catch (_) {
          parsedOutput = content || undefined;
        }

        // Prefer the stable tool call id; retain legacy fallback for old events.
        setToolSteps(prev => {
          const next = [...prev];
          const exactIndex = toolCallId ? next.findIndex(step => step.id === toolCallId) : -1;
          if (exactIndex >= 0) {
            next[exactIndex] = {
              ...next[exactIndex],
              status: succeeded ? "success" : "failed",
              outputSnippet: parsedOutput,
              previewImageUrl: previewImg || next[exactIndex].previewImageUrl,
            };
            return next;
          }
          for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].status === "running") {
              next[i] = {
                ...next[i],
                status: succeeded ? "success" : "failed",
                outputSnippet: parsedOutput,
                previewImageUrl: previewImg || next[i].previewImageUrl,
              };
              break;
            }
          }
          return next;
        });
      } else if (event_type === "fallback") {
        setFallbackToast(content);
        setTimeout(() => setFallbackToast(null), 5000);
      } else if (event_type === "stopped") {
        setAgentStatus("stopping");
      }
    });

    let unlistenWebviewDrop: (() => void) | undefined;
    try {
      getCurrentWebview().onDragDropEvent(async (event) => {
        if (event.payload.type === "drop") {
          setIsDraggingOver(false);
          setIsDraggingFile(false);
          const paths = event.payload.paths;
          if (paths && paths.length > 0) handleImportFilePaths(paths);
        } else if (event.payload.type === "enter" || event.payload.type === "over") {
          setIsDraggingOver(true);
          setIsDraggingFile(true);
        } else if (event.payload.type === "leave") {
          setIsDraggingOver(false);
          setIsDraggingFile(false);
        }
      }).then(fn => { unlistenWebviewDrop = fn; });
    } catch (_) {}

    listen<any>("tauri://drag-enter", () => {
      setIsDraggingOver(true);
      setIsDraggingFile(true);
    });
    listen<any>("tauri://drag-leave", () => {
      setIsDraggingOver(false);
      setIsDraggingFile(false);
    });
    listen<any>("tauri://drag-drop", async (event) => {
      setIsDraggingOver(false);
      setIsDraggingFile(false);
      const paths = event.payload?.paths;
      if (paths && Array.isArray(paths) && paths.length > 0) {
        handleImportFilePaths(paths);
      }
    });

    return () => {
      unlistenPromise.then(unlisten => unlisten());
      if (unlistenWebviewDrop) unlistenWebviewDrop();
    };
  }, []);

  const loadSessions = async () => {
    try {
      const res = await invoke<SessionRecord[]>("list_sessions");
      setSessions(res || []);
    } catch (e) {
      console.error("加载会话失败:", e);
    }
  };

  const loadUsage = async () => {
    try {
      const dash = await invoke<TotalUsageDashboard>("get_usage_dashboard");
      setUsageDashboard(dash);
    } catch (e) {
      console.error("加载用量统计失败:", e);
    }
  };

  const loadModelGroups = async () => {
    try {
      const state = await invoke<FullModelGroupsState>("get_model_groups_state");
      setModelGroupsState(state);
    } catch (e) {
      console.error("加载模型组状态失败:", e);
    }
  };

  const loadMcpServers = async () => {
    try {
      const s = await invoke<McpServer[]>("list_mcp_servers");
      setMcpServers(s);
    } catch (e) {}
  };

  const loadSkills = async () => {
    try {
      const res = await invoke<SkillItem[]>("list_skills");
      setSkills(res || []);
    } catch (e) {}
  };

  const loadSoul = async () => {
    try {
      const res = await invoke<SoulConfig>("get_soul_config");
      setSoulConfig(res);
    } catch (e) {}
  };

  const loadMounts = async () => {
    try {
      const res = await invoke<MountedFolderItem[]>("list_mounted_folders");
      setMountedFolders(res || []);
      const defaultDir = await invoke<string>("get_default_minis_dir");
      if (defaultDir) setDefaultMinisHostDir(defaultDir);
    } catch (e) {}
  };

  const loadEnvVars = async () => {
    try {
      const res = await invoke<EnvVarEntry[]>("list_env_vars");
      setEnvVars(res || []);
    } catch (e) {
      console.error("加载环境变量失败:", e);
    }
  };

  const saveEnvVars = async (entries: EnvVarEntry[]) => {
    setEnvVars(entries);
    try {
      await invoke("save_env_vars", { entries });
    } catch (e) {
      console.error("保存环境变量失败:", e);
    }
  };

  const loadMemories = async () => {
    try {
      const today = await invoke<string>("get_today_memory");
      setMemoryText(today);
      const global = await invoke<string>("get_global_memory");
      setGlobalMemoryText(global);
    } catch (e) {}
  };

  const loadSandboxDiag = async () => {
    try {
      const diag = await invoke<SandboxDiagnostics>("get_sandbox_diagnostics");
      setSandboxDiag(diag);
    } catch (e) {
      console.error("诊断异常:", e);
    }
  };

  const providerSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const providerSaveSequenceRef = useRef(0);
  const saveProviders = (newProviders: Provider[]) => {
    const sequence = ++providerSaveSequenceRef.current;
    setProviders(newProviders);
    providerSaveQueueRef.current = providerSaveQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          await invoke<void>("save_providers", { providers: newProviders });
          if (sequence === providerSaveSequenceRef.current) {
            setProviders(newProviders);
          }
        } catch (error) {
          console.error("保存供应商失败:", error);
          if (sequence === providerSaveSequenceRef.current) {
            alert(`保存供应商失败: ${error}`);
            await loadProviders();
          }
        }
      });
  };

  // 从后端加载供应商，并将旧 localStorage 明文数据一次性迁移到 DPAPI 存储。
  const loadProviders = async () => {
    try {
      const backend = await invoke<Provider[]>("list_providers");
      if (backend && backend.length > 0) {
        setProviders(backend);
        localStorage.removeItem("openminis_providers_v4_clean");
        // 若当前未选择有效模型，自动对标选择首个可用服务商及其主力模型
        setActiveModel(prev => {
          if (prev && backend.some(p => p.models.includes(prev))) return prev;
          const firstValid = backend.find(p => p.models.length > 0);
          const nextModel = firstValid ? firstValid.models[0] : "";
          if (nextModel) localStorage.setItem("openminis_active_model_v4", nextModel);
          return nextModel;
        });
        setActiveProviderId(prev => {
          if (prev && backend.some(p => p.id === prev)) return prev;
          const firstValid = backend.find(p => p.models.length > 0) || backend[0];
          const nextId = firstValid ? firstValid.id : "";
          if (nextId) localStorage.setItem("openminis_active_provider_id_v4", nextId);
          return nextId;
        });
      } else {
        const legacyRaw = localStorage.getItem("openminis_providers_v4_clean");
        const legacy: Provider[] = legacyRaw ? JSON.parse(legacyRaw) : [];
        if (legacy.length > 0) {
          await invoke("save_providers", { providers: legacy });
          setProviders(legacy);
          localStorage.removeItem("openminis_providers_v4_clean");
        } else {
          setProviders([]);
        }
      }
      setProvidersLoaded(true);
    } catch (e) {
      console.error("加载后端供应商失败:", e);
      alert(`加载供应商失败，已停止发送和编辑以保护现有凭据: ${e}`);
    }
  };

  const handleStartAutoInit = async () => {
    setShowInitModal(true);
    setInitPercent(5);
    setInitCurrentText("准备沙箱配置环境...");
    setInitLogs(["正在启动 WSL2 Alpine 沙箱自动初始化..."]);
    setInitError(null);

    try {
      await invoke("auto_initialize_sandbox");
      setSandboxReady(true);
      loadSandboxDiag();
    } catch (err: any) {
      setInitError(err?.toString() || "沙箱初始化发生异常");
    }
  };

  const handleImportFilePaths = async (paths: string[]) => {
    try {
      const imported = (await invoke<any[]>("import_local_files_by_path", { paths })) || [];
      const normalized = imported.map(normalizeAttachment);
      if (normalized.length > 0) {
        setAttachments(prev => [...prev, ...normalized]);
      }
    } catch (err) {
      console.error("导入文件失败:", err);
      alert(`导入本地文件失败: ${err}`);
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData.items;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) {
          processFile(file);
          e.preventDefault();
        }
      }
    }
  };

  // 统一附件入口：所有类型先登记为可见附件，再上传沙箱并回填真实路径。
  const addPendingAttachment = async (file: File) => {
    const id = `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const placeholder: AttachmentItem = {
      id,
      name: file.name,
      storedName: file.name,
      sandboxPath: "",
      minisUrl: "",
      mimeType: file.type || "application/octet-stream",
      kind: attachmentKindForName(file.name, file.type),
      sizeBytes: file.size,
      sizeStr: attachmentSizeLabel(file.size),
      status: "loading",
      previewDataUrl: file.type.startsWith("image/") ? await readFileAsDataUrl(file) : undefined,
    };
    setAttachments(prev => [...prev, placeholder]);

    try {
      const saved = await invoke<any>("upload_chat_attachment", {
        name: file.name,
        base64Data: placeholder.previewDataUrl || (await readFileAsDataUrl(file)),
      });
      const normalized = normalizeAttachment(saved, 0);
      setAttachments(prev => prev.map(item => (
        item.id === id
          ? {
            ...normalized,
            id,
            name: file.name,
            previewDataUrl: normalized.previewDataUrl || placeholder.previewDataUrl,
          }
          : item
      )));
    } catch (err) {
      const message = String(err);
      setAttachments(prev => prev.map(item => (
        item.id === id ? { ...item, status: "failed", error: message } : item
      )));
      console.error("上传附件失败:", err);
      alert(`上传文件 ${file.name} 失败: ${message}`);
    }
  };

  const processFile = (file: File) => {
    addPendingAttachment(file);
  };

  const readFileAsDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });

  // 停止当前 Agent 生成流
  // 统一会话切换：保存当前运行态，恢复目标运行态，并用代际号防止旧加载覆盖新会话。
  const switchToSession = (sessionId: string) => {
    const outgoingId = currentSessionIdRef.current;
    if (outgoingId && outgoingId !== sessionId) {
      snapshotRunningSession(outgoingId);
    }
    currentSessionIdRef.current = sessionId;
    setCurrentSessionId(sessionId);
    restoreRunningSession(sessionId);

    const generation = ++sessionLoadGenerationRef.current;
    invoke<ChatMessage[]>("get_session_messages", { id: sessionId })
      .then(msgs => {
        if (generation !== sessionLoadGenerationRef.current) return;
        if (currentSessionIdRef.current !== sessionId) return;
        const runtime = runningSessionsRef.current.get(sessionId);
        if (runtime?.loading) {
          setMessages(runtime.messages);
          setToolSteps(runtime.toolSteps);
          return;
        }
        const loaded = msgs || [];
        setMessages(loaded);
        setToolSteps(extractToolStepsFromMessages(loaded));
      })
      .catch(err => {
        console.error("加载会话消息失败:", err);
      });
  };

  const handleStopGeneration = async () => {
    if (!loading || !activeStreamIdRef.current) return;
    const stoppedSessionId = activeStreamSessionRef.current;
    setAgentStatus("stopping");
    try {
      // 只停止当前查看会话对应的流，避免误停后台运行中的其他会话。
      await invoke("abort_agent_turn", { streamId: activeStreamIdRef.current });
      if (stoppedSessionId) {
        runningSessionsRef.current.delete(stoppedSessionId);
        setRunningSessionIds(prev => prev.filter(id => id !== stoppedSessionId));
      }
    } catch (e) {
      console.error("停止生成失败:", e);
      setAgentStatus("answering");
    }
  };

  // 压缩上下文 (Compact Messages)
  const handleCompactMessages = () => {
    if (messages.length <= 3) return;
    const toCompact = messages.slice(1, -2);
    const summary = `[上下文历史摘要 (Compacted Context)]: 包含 ${toCompact.length} 条历史消息轮次，涵盖前期讨论内容与工具调用执行结论。`;
    setMessages([
      messages[0],
      { role: "system", content: summary },
      ...messages.slice(-2)
    ]);
  };

  const handleSend = async (
    queuedPrompt?: QueuedPrompt,
    baseHistoryOverride?: ChatMessage[],
    sessionIdOverride?: string,
  ) => {
    const promptText = queuedPrompt?.text ?? input.trim();
    const promptAttachments = queuedPrompt?.attachments ?? attachments;
    if (!promptText && promptAttachments.length === 0) return;
    if (!providersLoaded) return;

    // 仅当用户在【当前同一个会话】正在生成时继续提交，才进入该会话专属排队！
    // 跨会话切换完全独立并发，绝不阻断新会话发起任务！
    const targetSid = sessionIdOverride || currentSessionId;
    const isTargetSessionRunning = targetSid ? runningSessionIds.includes(targetSid) : loading;
    if (isTargetSessionRunning && !queuedPrompt) {
      const queuedSessionId = targetSid ?? currentSessionIdRef.current ?? null;
      const queued: QueuedPrompt = {
        id: crypto.randomUUID(),
        text: promptText,
        attachments: promptAttachments.map(item => ({ ...item })),
        sessionId: queuedSessionId,
      };
      promptQueueRef.current = [...promptQueueRef.current, queued];
      setPromptQueue(promptQueueRef.current);
      setInput("");
      setAttachments([]);
      return;
    }

    const currentProvider = providers.find(p => p.id === activeProviderId) || providers[0];
    if (!currentProvider || !activeModel) {
      alert("请先点击顶栏模型胶囊，或进入设置配置 AI 服务商与选择模型！");
      return;
    }

    // 解决 Bug 5 (会话重复条目)：如果当前是新会话，立即生成并绑定一个稳定的 Session ID！
    let sid = sessionIdOverride || currentSessionId;
    let createdOptimisticSession = false;
    if (!sid) {
      sid = "s_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
      createdOptimisticSession = true;
      setCurrentSessionId(sid);
      const now = Date.now();
      const optimisticSession: SessionRecord = {
        id: sid,
        title: promptText.slice(0, 40) || "新会话",
        created_at: now,
        updated_at: now,
        preview: promptText.slice(0, 80),
      };
      setSessions(prev => [optimisticSession, ...prev.filter(session => session.id !== sid)]);
    }

    const readyAttachments = promptAttachments.filter(a => a.status === "ready" && !!a.sandboxPath);
    const userImages = readyAttachments.filter(a => a.kind === "image" && a.previewDataUrl).map(a => a.previewDataUrl as string);
    const userFiles: AttachmentMeta[] = readyAttachments.map(a => ({
      id: a.id,
      name: a.name,
      storedName: a.storedName,
      sandboxPath: a.sandboxPath,
      minisUrl: a.minisUrl,
      mimeType: a.mimeType,
      kind: a.kind,
      sizeBytes: a.sizeBytes,
      sizeStr: a.sizeStr,
    }));

    const userMsg: ChatMessage = {
      role: "user",
      content: promptText,
      images: userImages.length > 0 ? userImages : undefined,
      files: userFiles.length > 0 ? userFiles : undefined,
    };

    const newHistory = [...(baseHistoryOverride ?? messages), userMsg];
    setMessages(newHistory);
    setInput("");
    setAttachments([]);
    if (typingFrameRef.current !== null) {
      cancelAnimationFrame(typingFrameRef.current);
      typingFrameRef.current = null;
    }
    const streamId = crypto.randomUUID();
    activeStreamIdRef.current = streamId;
    activeStreamSessionRef.current = sid;
    currentSessionIdRef.current = sid;
    // 记录运行中的会话，便于切换时保留后台运行态并显示运行指示器。
    setRunningSessionIds(prev => (prev.includes(sid) ? prev : [...prev, sid]));
    snapshotRunningSession(sid);
    typingGenerationRef.current += 1;
    const streamGeneration = typingGenerationRef.current;
    typingBufferRef.current = "";
    typingLastFrameRef.current = 0;
    finishTypingDrain();
    setLoading(true);
    setStreamingText("");
    setStreamingThinking("");
    setAgentStatus("connecting");

    // 解析当前模型与多服务商 Fallback 队列
    let actualModel = activeModel;
    let fallbackTargets: { model: string; provider_url?: string; api_key?: string }[] = [];

    const matchedGroup = modelGroupsState.groups.find(g => g.name === activeModel || g.fallback_models.includes(activeModel));

    if (matchedGroup && matchedGroup.name === activeModel) {
      // 选中的是模型组 (如 "AU") -> 取首个模型为主模型
      if (matchedGroup.fallback_models.length > 0) {
        actualModel = matchedGroup.fallback_models[0];
      }
      for (const m of matchedGroup.fallback_models.slice(1)) {
        const owner = providers.find(p => p.models.includes(m));
        fallbackTargets.push({
          model: m,
          provider_url: owner?.provider_url,
          api_key: owner?.api_key,
        });
      }
    } else if (matchedGroup) {
      // 选中的是分组内模型 -> 其余模型作为 fallback
      for (const m of matchedGroup.fallback_models.filter(m => m !== activeModel)) {
        const owner = providers.find(p => p.models.includes(m));
        fallbackTargets.push({
          model: m,
          provider_url: owner?.provider_url,
          api_key: owner?.api_key,
        });
      }
    }

    const ownerProvider = providers.find(p => p.models.includes(actualModel)) || currentProvider;

    const config: any = {
      session_id: sid,
      provider_id: ownerProvider.id,
      provider_url: ownerProvider.provider_url,
      api_key: ownerProvider.api_key,
      model: actualModel,
      auto_append_v1: ownerProvider.auto_append_v1 ?? true,
      fallback_models: fallbackTargets.map(t => t.model),
      fallback_targets: fallbackTargets,
      thinking_level: matchedGroup?.enable_thinking ? (matchedGroup.thinking_effort || "medium") : thinkingLevel,
      context_limit_tokens: matchedGroup?.limit_context && matchedGroup.max_context && matchedGroup.max_context !== "unlimited"
        ? Number.parseInt(matchedGroup.max_context, 10) * 1000
        : undefined,
    };

    let completedHistory = newHistory;
    try {
      const updatedHistory = await invoke<ChatMessage[]>("run_agent_turn", {
        config,
        streamId,
        sessionId: sid,
        messages: newHistory,
      });
      completedHistory = updatedHistory;
      await waitForTypingDrain(streamGeneration);
      if (activeStreamIdRef.current !== streamId) return;
      if (currentSessionIdRef.current !== sid) return;
      setMessages(updatedHistory);
      // 对话完成后，从权威历史重建小电脑工具步骤，保证与持久化消息一致
      setToolSteps(extractToolStepsFromMessages(updatedHistory));
      // 会话运行结束：清理该会话运行态，避免指示器残留与过期状态被恢复。
      runningSessionsRef.current.delete(sid);
      setRunningSessionIds(prev => prev.filter(id => id !== sid));
      loadSessions();
      loadUsage();
    } catch (err: any) {
      if (activeStreamIdRef.current !== streamId) return;
      runningSessionsRef.current.delete(sid);
      setRunningSessionIds(prev => prev.filter(id => id !== sid));
      if (createdOptimisticSession) {
        setSessions(prev => prev.filter(session => session.id !== sid));
        if (currentSessionId === sid) setCurrentSessionId(null);
      }
      setMessages(prev => [
        ...prev,
        { role: "assistant", content: `❌ 交互故障: ${err}` }
      ]);
    } finally {
      if (activeStreamIdRef.current !== streamId) return;
      activeStreamIdRef.current = null;
      activeStreamSessionRef.current = null;
      setLoading(false);
      setStreamingText("");
      setStreamingThinking("");
      setAgentStatus("idle");
      const nextPrompt = promptQueueRef.current[0];
      if (nextPrompt) {
        promptQueueRef.current = promptQueueRef.current.slice(1);
        setPromptQueue(promptQueueRef.current);
        queueMicrotask(() => handleSend(nextPrompt, completedHistory, sid));
      }
    }
  };

  const allAvailableModels = providers.flatMap(p => p.models || []);
  const activeProvider = providers.find(p => p.id === activeProviderId) || providers[0];
  const currentProvider = activeProvider;
  // 会话列表双重唯一键去重过滤 (解决 Bug 5 列表出现重复项问题)
  const dedupedSessions = Array.from(new Map(sessions.map(s => [s.id, s])).values());
  const filteredSessions = sessionSearch.trim()
    ? dedupedSessions.filter(s =>
        s.title.toLowerCase().includes(sessionSearch.toLowerCase()) ||
        (s.preview && s.preview.toLowerCase().includes(sessionSearch.toLowerCase()))
      )
    : dedupedSessions;
  const pinnedSessions = filteredSessions.filter(s => pinnedSessionIds.includes(s.id));
  const unpinnedSessions = filteredSessions.filter(s => !pinnedSessionIds.includes(s.id));
  const sessionGroups = groupSessionsByDate(unpinnedSessions);

  return (
    <div onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop} className={`flex h-screen w-screen overflow-hidden select-none font-sans ${oledMode ? "bg-[#000000]" : "bg-[#F2F2F7] dark:bg-[#000000]"} text-[#1C1C1E] dark:text-[#F2F2F7]`}>
      {/* =========================================================================
          1. 会话主列表 (智能时间分段 + 搜索 + 1:1 原版质感)
      ========================================================================= */}
      {sidebarOpen && (
        <aside className="w-[272px] border-r border-[#E5E5EA] dark:border-[#1C1C1E] flex flex-col shrink-0 bg-white/80 dark:bg-[#0C0C0E]/95 backdrop-blur-xl z-20 transition-all">


          {/* 顶栏控制 */}
          <div className="p-3.5 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#0A84FF] flex items-center justify-center text-white shadow-sm font-black text-xs">
                M
              </div>
              <span className="font-bold text-sm text-[#1C1C1E] dark:text-[#FFFFFF] tracking-tight">OpenMinis</span>
            </div>
            <button
              onClick={() => setSidebarOpen(false)}
              className="p-1 rounded-lg text-[#8E8E93] hover:text-[#1C1C1E] dark:hover:text-[#FFFFFF] hover:bg-[#E5E5EA] dark:hover:bg-[#1C1C1E] transition"
              title="收起侧边栏"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
          </div>

          {/* 会话实时搜索框 */}
          <div className="p-2.5 border-b border-[#E5E5EA] dark:border-[#1C1C1E]">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] text-xs">
              <Search className="w-3.5 h-3.5 text-[#8E8E93]" />
              <input
                type="text"
                placeholder="搜索会话记录..."
                value={sessionSearch}
                onChange={e => setSessionSearch(e.target.value)}
                className="w-full bg-transparent border-none outline-none text-[#1C1C1E] dark:text-white placeholder-[#8E8E93] text-xs"
              />
              {sessionSearch && (
                <button onClick={() => setSessionSearch("")} className="text-[#8E8E93] hover:text-white">
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* 智能时间分组会话列表 (带置顶与右键菜单 - 对标 Hermes PC) */}
          <div className="flex-1 overflow-y-auto min-h-0 divide-y divide-[#E5E5EA]/40 dark:divide-[#1C1C1E]/40">
            {filteredSessions.length === 0 ? (
              <div className="text-center py-10 text-xs text-[#8E8E93] px-4 space-y-1">
                <div>暂无会话记录</div>
                <div className="text-[11px] text-[#636366]">点击下方“新建会话”开始探索</div>
              </div>
            ) : (
              <>
                {/* 📌 置顶会话分组 */}
                {pinnedSessions.length > 0 && (
                  <div className="py-2">
                    <div className="px-4 py-1 text-[11px] font-bold uppercase tracking-wider text-[#FF9F0A] flex items-center gap-1.5">
                      <Pin className="w-3 h-3" />
                      <span>置顶会话</span>
                    </div>
                    <div className="space-y-0.5 mt-1">
                      {pinnedSessions.map((s, idx) => {
                        const colorConfig = AVATAR_COLORS[idx % AVATAR_COLORS.length];
                        const isSelected = currentSessionId === s.id;
                        const isRunning = loading && activeStreamSessionRef.current === s.id;

                        return (
                          <div
                            key={s.id}
                            onClick={() => {
                              switchToSession(s.id);
                            }}
                            onContextMenu={e => handleContextMenu(e, s)}
                            className={`group flex items-center gap-2.5 px-3 py-2.5 mx-1.5 rounded-xl cursor-pointer transition select-none ${
                              isSelected
                                ? "bg-[#E5E5EA] dark:bg-[#1C1C1E] shadow-sm border-l-[3px] border-[#0A84FF]"
                                : "hover:bg-[#F2F2F7] dark:hover:bg-[#18181A]"
                            }`}
                          >
                            <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition ${
                              isSelected
                                ? "bg-[#0A84FF] text-white shadow-sm"
                                : "bg-black/5 dark:bg-white/5 text-[#8E8E93] group-hover:text-black dark:group-hover:text-white"
                            }`}>
                              <MessageSquare className="w-3.5 h-3.5" />
                            </div>

                            <div className="flex-1 min-w-0 pr-1">
                              {renamingSessionId === s.id ? (
                                <input
                                  autoFocus
                                  type="text"
                                  value={renamingTitle}
                                  onChange={e => setRenamingTitle(e.target.value)}
                                  onKeyDown={e => {
                                    if (e.key === "Enter") saveRenameSession(s.id);
                                    if (e.key === "Escape") setRenamingSessionId(null);
                                  }}
                                  onBlur={() => saveRenameSession(s.id)}
                                  onClick={e => e.stopPropagation()}
                                  className="w-full bg-white dark:bg-[#2C2C2E] px-2 py-0.5 rounded text-xs text-black dark:text-white border border-[#0A84FF] outline-none"
                                />
                              ) : (
                                <>
                                  <div className="flex items-center justify-between gap-2 mb-0.5">
                                    <span className="font-semibold text-xs text-[#1C1C1E] dark:text-[#FFFFFF] truncate">
                                      {s.title}
                                    </span>
                                    {isRunning && <SessionActivityIndicator status={activeToolName ? "tool" : agentStatus} />}
                                  </div>
                                  <div className="text-[11px] text-[#8E8E93] truncate">
                                    {s.preview || "暂无消息摘要"}
                                  </div>
                                </>
                              )}
                            </div>

                            <button
                              onClick={e => {
                                e.stopPropagation();
                                handleContextMenu(e, s);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-1 text-[#8E8E93] hover:text-black dark:hover:text-white rounded-lg hover:bg-black/5 dark:hover:bg-white/5 transition"
                              title="会话菜单"
                            >
                              <MoreHorizontal className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 智能时间分组 */}
                {sessionGroups.map(group => (
                  <div key={group.label} className="py-2">
                    <div className="px-4 py-1 text-[11px] font-bold uppercase tracking-wider text-[#8E8E93]">
                      {group.label}
                    </div>
                    <div className="space-y-0.5 mt-1">
                      {group.items.map((s, idx) => {
                        const colorConfig = AVATAR_COLORS[idx % AVATAR_COLORS.length];
                        const isSelected = currentSessionId === s.id;
                        const isRunning = loading && activeStreamSessionRef.current === s.id;

                        return (
                          <div
                            key={s.id}
                            onClick={() => {
                              switchToSession(s.id);
                            }}
                            onContextMenu={e => handleContextMenu(e, s)}
                            className={`group flex items-center gap-2.5 px-3 py-2.5 mx-1.5 rounded-xl cursor-pointer transition select-none ${
                              isSelected
                                ? "bg-[#E5E5EA] dark:bg-[#1C1C1E] shadow-sm border-l-[3px] border-[#0A84FF]"
                                : "hover:bg-[#F2F2F7] dark:hover:bg-[#18181A]"
                            }`}
                          >
                            <div className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition ${
                              isSelected
                                ? "bg-[#0A84FF] text-white shadow-sm"
                                : "bg-black/5 dark:bg-white/5 text-[#8E8E93] group-hover:text-black dark:group-hover:text-white"
                            }`}>
                              <MessageSquare className="w-3.5 h-3.5" />
                            </div>

                            <div className="flex-1 min-w-0 pr-1">
                              {renamingSessionId === s.id ? (
                                <input
                                  autoFocus
                                  type="text"
                                  value={renamingTitle}
                                  onChange={e => setRenamingTitle(e.target.value)}
                                  onKeyDown={e => {
                                    if (e.key === "Enter") saveRenameSession(s.id);
                                    if (e.key === "Escape") setRenamingSessionId(null);
                                  }}
                                  onBlur={() => saveRenameSession(s.id)}
                                  onClick={e => e.stopPropagation()}
                                  className="w-full bg-white dark:bg-[#2C2C2E] px-2 py-0.5 rounded text-xs text-black dark:text-white border border-[#0A84FF] outline-none"
                                />
                              ) : (
                                <>
                                  <div className="flex items-center justify-between gap-2 mb-0.5">
                                    <span className="font-semibold text-xs text-[#1C1C1E] dark:text-[#FFFFFF] truncate">
                                      {s.title}
                                    </span>
                                    {isRunning && <SessionActivityIndicator status={activeToolName ? "tool" : agentStatus} />}
                                  </div>
                                  <div className="text-[11px] text-[#8E8E93] truncate">
                                    {s.preview || "暂无消息摘要"}
                                  </div>
                                </>
                              )}
                            </div>

                            <button
                              onClick={e => {
                                e.stopPropagation();
                                handleContextMenu(e, s);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-1 text-[#8E8E93] hover:text-black dark:hover:text-white rounded-lg hover:bg-black/5 dark:hover:bg-white/5 transition"
                              title="会话菜单"
                            >
                              <MoreHorizontal className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </>
            )}
          </div>

          {/* 底部控制台 */}
          <div className="p-3 border-t border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between">
            <button
              onClick={() => {
                setMessages([]);
                setCurrentSessionId(null);
                setInput("");
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0A84FF] text-white text-xs font-semibold hover:opacity-90 shadow-sm transition"
            >
              <Plus className="w-3.5 h-3.5" /> 新建会话
            </button>
            <button
              onClick={() => setSettingsView("root")}
              className="p-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] text-[#8E8E93] hover:text-white transition"
              title="设置"
            >
              <SettingsIcon className="w-4 h-4" />
            </button>
          </div>
        </aside>
      )}

      {/* =========================================================================
          2. 主聊天区 (1:1 原版顶栏与菜单 + KaTeX + 停止生成 + 思考强度)
      ========================================================================= */}
      <main onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop} className="flex-1 flex flex-col h-full bg-[#F2F2F7] dark:bg-[#000000] relative">
        {isDraggingFile && (
          <div className="absolute inset-0 bg-black/80 backdrop-blur-md z-50 flex flex-col items-center justify-center p-8 text-white border-2 border-dashed border-[#0A84FF] rounded-3xl m-4 animate-in fade-in zoom-in-95 duration-150 pointer-events-none">
            <div className="w-20 h-20 rounded-full bg-[#0A84FF]/20 flex items-center justify-center mb-4 text-[#0A84FF]">
              <FileUp className="w-10 h-10" />
            </div>
            <div className="text-lg font-bold">释放文件以上传至沙箱工作区</div>
            <div className="text-xs text-[#8E8E93] mt-2 max-w-sm text-center">
              文件将自动保存至沙箱 /var/minis/workspace，并在聊天框填入引用路径供大模型直接调用、分析与执行
            </div>
          </div>
        )}
        {/* 顶栏 (1:1 Apple 极客质感布局：左状态 + 中标题 + 右模型与操作) */}
        <header className="h-[54px] border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between px-4 shrink-0 bg-white/85 dark:bg-[#000000]/85 backdrop-blur-xl z-10 select-none">
          <div className="flex items-center gap-2.5 min-w-0">
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                className="p-1.5 rounded-lg text-[#8E8E93] hover:text-black dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition"
                title="展开侧边栏"
              >
                <PanelLeft className="w-5 h-5" />
              </button>
            )}
            {/* 沙箱状态指示（真实反映检测结果：就绪 / 未安装 / 检测中） */}
            <button
              onClick={() => setSettingsView("rootfs")}
              title={sandboxReady ? "沙箱已就绪，点击查看详情" : "沙箱未就绪，点击前往配置"}
              className={`flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono transition ${
                sandboxReady
                  ? "bg-black/5 dark:bg-white/5 text-[#8E8E93]"
                  : "bg-[#FF453A]/10 text-[#FF453A]"
              }`}
            >
              <div
                className={`w-1.5 h-1.5 rounded-full ${
                  sandboxReady
                    ? "bg-[#34C759] shadow-[0_0_6px_#34C759]"
                    : "bg-[#FF453A] shadow-[0_0_6px_#FF453A] animate-pulse"
                }`}
              />
              <span className="hidden md:inline">
                {sandboxReady ? "Sandbox Ready" : "Sandbox Not Ready"}
              </span>
            </button>
          </div>

          {/* 顶栏中心：当前会话标题与快捷重命名 */}
          <div className="flex-1 flex items-center justify-center px-4 min-w-0">
            <div
              onClick={() => {
                if (currentSessionId) {
                  const s = sessions.find(x => x.id === currentSessionId);
                  if (s) startRenameSession(s);
                }
              }}
              className="group flex items-center gap-1.5 px-3 py-1 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer transition max-w-md truncate"
              title="点击重命名当前会话标题"
            >
              <span className="font-semibold text-xs text-black dark:text-white truncate">
                {currentSessionId
                  ? (sessions.find(s => s.id === currentSessionId)?.title || "对话中")
                  : "新对话"}
              </span>
              <Edit3 className="w-3 h-3 text-[#8E8E93] opacity-0 group-hover:opacity-100 transition shrink-0" />
            </div>
          </div>

          {/* 顶栏右侧：模型选择胶囊 + 新建 + 更多 */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setShowModelPicker(!showModelPicker)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] shadow-sm text-xs font-semibold text-[#1C1C1E] dark:text-[#FFFFFF] transition hover:border-[#0A84FF]/50"
            >
              {modelGroupsState.groups.some(g => g.name === activeModel) ? (
                <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#AF52DE]/15 text-[#AF52DE] font-bold shrink-0">
                  分组
                </span>
              ) : currentProvider && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#0A84FF]/10 text-[#0A84FF] font-bold shrink-0">
                  {currentProvider.name}
                </span>
              )}
              <span className="truncate max-w-[130px] font-mono text-[11px]">{activeModel || "选择模型"}</span>
              <ChevronDown className="w-3 h-3 text-[#8E8E93]" />
            </button>

            <button
              onClick={() => {
                setMessages([]);
                setCurrentSessionId(null);
                setInput("");
              }}
              className="p-1.5 rounded-lg text-[#8E8E93] hover:text-[#1C1C1E] dark:hover:text-[#FFFFFF] hover:bg-[#F2F2F7] dark:hover:bg-[#1C1C1E] transition"
              title="新建会话"
            >
              <Plus className="w-5 h-5" />
            </button>

            <button
              onClick={() => setShowTopMenu(!showTopMenu)}
              className="p-1.5 rounded-lg text-[#8E8E93] hover:text-[#1C1C1E] dark:hover:text-[#FFFFFF] hover:bg-[#F2F2F7] dark:hover:bg-[#1C1C1E] transition"
              title="更多操作"
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>

            {/* 1:1 对标原版 ChatTrailingMenu 浮动菜单 */}
            {showTopMenu && (
              <div className="absolute top-10 right-0 w-56 bg-white dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] rounded-2xl shadow-2xl p-1.5 z-50 animate-in fade-in zoom-in-95 duration-100 text-xs select-none">
                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    setMessages([]);
                    setCurrentSessionId(null);
                    setInput("");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Sparkles className="w-4 h-4 text-[#0A84FF]" />
                  <span>新建对话</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    handleCompactMessages();
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Layers className="w-4 h-4 text-[#FF9500]" />
                  <span>压缩上下文 (Compact)</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    setMessages([{ role: "assistant", content: "当前会话已清空。" }]);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#FF453A]/10 text-[#FF453A] transition text-left"
                >
                  <Trash2 className="w-4 h-4 text-[#FF453A]" />
                  <span>清空当前对话</span>
                </button>

                <div className="my-1 border-t border-[#E5E5EA] dark:border-[#2C2C2E]" />

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    invoke("launch_interactive_terminal", { cmd: null });
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Terminal className="w-4 h-4 text-[#34C759]" />
                  <span>Shell 独立终端</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    setShowBrowserWindow(true);
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Globe className="w-4 h-4 text-[#32ADE6]" />
                  <span>内置浏览器</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    invoke("open_sandbox_dir");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Folder className="w-4 h-4 text-[#AF52DE]" />
                  <span>浏览沙箱文件</span>
                </button>

                <div className="my-1 border-t border-[#E5E5EA] dark:border-[#2C2C2E]" />

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    loadSkills();
                    setSettingsView("skills");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Puzzle className="w-4 h-4 text-[#FF2D55]" />
                  <span>会话技能 (Skills)</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    loadMounts();
                    setSettingsView("mounts");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <HardDrive className="w-4 h-4 text-[#34C759]" />
                  <span>挂载外部目录</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    loadMemories();
                    setSettingsView("memory");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <Lightbulb className="w-4 h-4 text-[#FFCC00]" />
                  <span>会话记忆</span>
                </button>

                <div className="my-1 border-t border-[#E5E5EA] dark:border-[#2C2C2E]" />

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    loadUsage();
                    setSettingsView("usage");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <BarChart3 className="w-4 h-4 text-[#0A84FF]" />
                  <span>Token 用量统计</span>
                </button>

                <button
                  onClick={() => {
                    setShowTopMenu(false);
                    setSettingsView("root");
                  }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] transition text-left text-black dark:text-white"
                >
                  <SettingsIcon className="w-4 h-4 text-[#8E8E93]" />
                  <span>全部设置</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* 容灾 Fallback Toast */}
        {fallbackToast && (
          <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 bg-[#FF9500]/95 text-white px-4 py-2 rounded-2xl shadow-xl text-xs flex items-center gap-2 animate-in fade-in slide-in-from-top-2 duration-200 backdrop-blur-md">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{fallbackToast}</span>
          </div>
        )}

        {/* 消息滚动流 */}
        <div ref={scrollContainerRef} onScroll={handleMessageScroll} className="flex-1 overflow-y-auto px-4 py-6 relative">
          <div className="max-w-3xl mx-auto space-y-6">
            {/* 1:1 原版空会话 Onboarding 工作台 (彻底消除开屏一片死白死黑的空洞感) */}
            {messages.length === 0 && !loading && (
              <div className="py-12 flex flex-col items-center justify-center text-center select-none animate-in fade-in duration-300">
                <div className="w-16 h-16 rounded-3xl bg-gradient-to-tr from-[#0A84FF] to-[#30B0C7] flex items-center justify-center shadow-2xl mb-4 text-white hover:scale-105 transition">
                  <Sparkles className="w-8 h-8" />
                </div>
                <h1 className="text-2xl font-bold text-black dark:text-white tracking-tight">OpenMinis</h1>
                <p className="text-xs text-[#8E8E93] mt-1.5 mb-8 max-w-md leading-relaxed">
                  搭载独立 Alpine Linux (WSL2) 沙箱的极客 AI 助手，具备全功能终端、自动化浏览器与持久化记忆。
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl w-full text-left">
                  {[
                    { title: "Linux 终端执行", desc: "编写 Python、运行 Shell 脚本与测试", prompt: "在沙箱中写一个 Python 统计脚本并运行输出结果", icon: Terminal, color: "text-[#34C759]" },
                    { title: "内置网页自动化", desc: "浏览网页、提取正文与获取快照", prompt: "使用浏览器打开 Hacker News 抓取今日头条", icon: Globe, color: "text-[#32ADE6]" },
                    { title: "沙箱文件读写", desc: "在 /var/minis/workspace 构建项目", prompt: "在工作区创建一个项目说明文件 README.md", icon: FileText, color: "text-[#FF9500]" },
                    { title: "记忆与知识库", desc: "持久化用户偏好与项目约定", prompt: "查看我当前保存在 GLOBAL.md 中的全局记忆", icon: Brain, color: "text-[#AF52DE]" },
                  ].map((card, i) => (
                    <div
                      key={i}
                      onClick={() => setInput(card.prompt)}
                      className="p-4 rounded-2xl bg-white/80 dark:bg-[#1C1C1E]/80 border border-[#E5E5EA] dark:border-[#2C2C2E] hover:border-[#0A84FF]/60 hover:shadow-lg cursor-pointer transition flex items-start gap-3.5 group shadow-sm"
                    >
                      <div className="p-2.5 rounded-xl bg-black/5 dark:bg-white/5 shrink-0 group-hover:scale-105 transition">
                        <card.icon className={`w-4 h-4 ${card.color}`} />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="font-semibold text-xs text-black dark:text-white flex items-center justify-between">
                          <span>{card.title}</span>
                          <span className="text-[10px] text-[#8E8E93] opacity-0 group-hover:opacity-100 transition">填入 ➔</span>
                        </div>
                        <div className="text-[11px] text-[#8E8E93] leading-normal mt-1">{card.desc}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(() => {
            const turns = aggregateMessagesIntoTurns(messages);

            return turns.map((turn, turnIdx) => {
              if (turn.role === "user") {
                return (
                  <div key={turn.id} data-turn-role="user" onContextMenu={e => handleMessageContextMenu(e, turnIdx, turn)} className="flex flex-col items-end space-y-2 group select-text">
                    {turn.files && turn.files.length > 0 && (
                      <div className="flex flex-wrap gap-2 justify-end max-w-[80%]">
                        {turn.files.map((file, fileIdx) => (
                          <AttachmentCard
                            key={`${file.id || file.sandboxPath}-${fileIdx}`}
                            attachment={{ ...file, status: "ready" }}
                            compact
                          />
                        ))}
                      </div>
                    )}
                    {turn.images && turn.images.length > 0 && (
                      <div className="flex flex-wrap gap-2 justify-end max-w-[80%]">
                        {turn.images.map((img, idx) => (
                          <img key={idx} src={img} alt="upload" className="max-h-56 max-w-sm rounded-2xl border border-[#2C2C2E] object-cover shadow-sm" />
                        ))}
                      </div>
                    )}

                    <div className="bg-[#0A84FF] text-white dark:bg-[#2F3A5C] dark:text-[#FFFFFF] rounded-[20px] rounded-br-[4px] px-4 py-2.5 max-w-[80%] text-[15px] leading-relaxed shadow-sm">
                      {turn.content}
                    </div>
                  </div>
                );
              }

              // Assistant Turn (Turn-Level Aggregation 终极整合版)
              const isExpandedThink = !!expandedThinking[turnIdx];
              const isExpandedTools = !!expandedToolTurns[turn.id];

              return (
                <div key={turn.id} onContextMenu={e => handleMessageContextMenu(e, turnIdx, turn)} className="flex flex-col space-y-2 text-[#000000] dark:text-[#E4E4E7] select-text">
                  {/* 1:1 原版 Minis 身份行 (Soul Avatar + Name + Model 胶囊) */}
                  <div className="flex items-center gap-2 mb-1 select-none">
                    <div className="w-5 h-5 rounded-full bg-gradient-to-tr from-[#0A84FF] to-[#30B0C7] flex items-center justify-center shadow-sm">
                      <Sparkles className="w-3 h-3 text-white" />
                    </div>
                    <span className="text-xs font-bold text-black dark:text-white tracking-tight">
                      Minis
                    </span>
                    <span className="text-[10px] text-[#8E8E93]">·</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-black/5 dark:bg-white/10 text-[#8E8E93]">
                      {activeModel || "Minis Engine"}
                    </span>
                  </div>

                  {/* 1. 结构化内容块（官方 AssistantBlock 顺序：thinking / tool_use / text） */}
                  {turn.blocks && turn.blocks.length > 0 && (
                    <div className="space-y-1">
                      {turn.blocks.map((block, bIdx) => {
                        if (block.kind === "thinking") {
                          const key = `${turn.id}-think-${bIdx}`;
                          const open = !!expandedThinkingBlocks[key];
                          const count = (block.content || "").length;
                          return (
                            <div key={key} className="max-w-2xl select-none">
                              <div
                                onClick={() => setExpandedThinkingBlocks(prev => ({ ...prev, [key]: !prev[key] }))}
                                className="inline-flex items-center gap-1.5 text-xs text-[#0A84FF] cursor-pointer hover:opacity-80 py-1 transition font-semibold"
                              >
                                <Brain className="w-4 h-4 text-[#0A84FF]" />
                                <span>深度思考</span>
                                {block.duration ? <span className="text-[11px] text-[#8E8E93] font-normal">({block.duration.toFixed(1)}s)</span> : null}
                                {count > 0 && <span className="text-[10px] text-[#8E8E93] font-mono">{count > 1000 ? `${Math.floor(count / 1000)}K` : count}</span>}
                                {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              </div>
                              {open && (
                                <div className="mt-1 pl-3 py-1 border-l-2 border-[#0A84FF]/60 text-xs text-[#8E8E93] whitespace-pre-wrap leading-relaxed font-mono bg-[#F2F2F7]/50 dark:bg-[#1C1C1E]/30 rounded-r-xl p-2.5 max-h-[300px] overflow-y-auto">
                                  {block.content}
                                </div>
                              )}
                            </div>
                          );
                        }
                        if (block.kind === "tool_use") {
                          return (
                            <div key={`${turn.id}-tool-${block.id || bIdx}`} className="max-w-2xl select-none">
                              <div
                                onClick={() => setSelectedToolDetail({
                                  id: block.id || `${block.tool}-${bIdx}`,
                                  toolName: block.tool || "tool_use",
                                  title: toolDisplayTitle(block.tool || "tool_use"),
                                  status: block.status === "failed" ? "failed" : "success",
                                  toolType: inferToolType(block.tool || "tool_use"),
                                  commandOrUrl: block.args?.url || block.args?.command || block.args?.path || "",
                                  outputSnippet: block.output || "",
                                })}
                                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/90 dark:bg-[#18181A] border border-[#E5E5EA] dark:border-[#2C2C2E] hover:border-[#0A84FF]/60 text-xs text-[#8E8E93] cursor-pointer transition shadow-sm"
                                title="点击查看执行详情"
                              >
                                <Zap className="w-3.5 h-3.5 text-[#FF9F0A]" />
                                <span className="font-mono text-xs text-[#1C1C1E] dark:text-[#E4E4E7] font-medium truncate max-w-md">
                                  {toolDisplayTitle(block.tool || "tool_use")}
                                </span>
                                <span className="text-[10px] text-[#8E8E93] hover:text-[#0A84FF] font-semibold">详情 →</span>
                              </div>
                            </div>
                          );
                        }
                        return block.content ? (
                          <div key={`${turn.id}-text-${bIdx}`} className="prose dark:prose-invert max-w-none text-[15px] leading-relaxed text-[#1C1C1E] dark:text-[#F4F4F5]">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm, remarkMath]}
                              rehypePlugins={[rehypeKatex]}
                              components={{
                                code({ inline, className, children, ...props }: any) {
                                  const match = /language-(\w+)/.exec(className || "");
                                  const codeText = String(children).replace(/\n$/, "");
                                  if (!inline && match) {
                                    return <CodeBlock language={match[1]} code={codeText} />;
                                  }
                                  return (
                                    <code className="bg-[#F2F2F7] dark:bg-[#34343A] px-1.5 py-0.5 rounded text-[13px] font-mono text-[#FF9500] dark:text-[#FF9F0A]" {...props}>
                                      {children}
                                    </code>
                                  );
                                },
                                img({ src, alt, ...props }: any) {
                                  return <MarkdownImage src={src} alt={alt} {...props} />;
                                }
                              }}
                            >
                              {block.content}
                            </ReactMarkdown>
                          </div>
                        ) : null;
                      })}
                    </div>
                  )}

                  {/* 1b. 旧会话回退：无结构化块时仍显示单一思考字段 */}
                  {(!turn.blocks || turn.blocks.length === 0) && turn.thinking && (
                    <div className="mb-1 max-w-2xl select-none">
                      <div
                        onClick={() => setExpandedThinking(prev => ({ ...prev, [turnIdx]: !prev[turnIdx] }))}
                        className="inline-flex items-center gap-1.5 text-xs text-[#0A84FF] cursor-pointer hover:opacity-80 py-1 transition font-semibold"
                      >
                        <Brain className="w-4 h-4 text-[#0A84FF]" />
                        <span>深度思考</span>
                        {turn.thinking_duration && (
                          <span className="text-[11px] text-[#8E8E93] font-normal">({turn.thinking_duration.toFixed(1)}s)</span>
                        )}
                        {isExpandedThink ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      </div>

                      {isExpandedThink && (
                        <div className="mt-1 pl-3 py-1 border-l-2 border-[#0A84FF]/60 text-xs text-[#8E8E93] whitespace-pre-wrap leading-relaxed font-mono bg-[#F2F2F7]/50 dark:bg-[#1C1C1E]/30 rounded-r-xl p-2.5">
                          {turn.thinking}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. 旧工具胶囊聚合（仅无结构化块时使用） */}
                  {(!turn.blocks || turn.blocks.length === 0) && turn.toolSteps.length > 0 && (
                    <div className="my-1 max-w-2xl select-none">
                      {turn.toolSteps.length === 1 ? (
                        <div
                          onClick={() => setSelectedToolDetail(turn.toolSteps[0])}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/90 dark:bg-[#18181A] border border-[#E5E5EA] dark:border-[#2C2C2E] hover:border-[#0A84FF]/60 text-xs text-[#8E8E93] cursor-pointer transition shadow-sm hover:scale-[1.01]"
                          title="点击查看执行详情"
                        >
                          <div className="w-5 h-5 rounded-full bg-black/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                            {React.createElement(turn.toolSteps[0].icon, { className: `w-3 h-3 ${turn.toolSteps[0].color}` })}
                          </div>
                          <span className="font-mono text-xs text-[#1C1C1E] dark:text-[#E4E4E7] font-medium truncate max-w-md">
                            {turn.toolSteps[0].label}
                          </span>
                          <span className="text-[10px] text-[#8E8E93] hover:text-[#0A84FF] font-semibold">详情 →</span>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <div
                            onClick={() => setExpandedToolTurns(prev => ({ ...prev, [turn.id]: !prev[turn.id] }))}
                            className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/90 dark:bg-[#18181A] border border-[#E5E5EA] dark:border-[#2C2C2E] hover:border-[#0A84FF]/60 text-xs text-[#8E8E93] cursor-pointer transition shadow-sm"
                          >
                            <Zap className="w-3.5 h-3.5 text-[#FF9F0A]" />
                            <span className="font-semibold text-black dark:text-white">
                              已执行 {turn.toolSteps.length} 个操作
                            </span>
                            <span className="text-[10px] text-[#8E8E93]">
                              ({turn.toolSteps.slice(0, 2).map(t => t.label.slice(0, 8)).join(", ")}...)
                            </span>
                            {isExpandedTools ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                          </div>

                          {isExpandedTools && (
                            <div className="pl-3 py-1 space-y-1 border-l-2 border-[#0A84FF]/30 animate-in fade-in duration-100">
                              {turn.toolSteps.map((tool, tIdx) => (
                                <div
                                  key={tIdx}
                                  onClick={() => setSelectedToolDetail(tool)}
                                  className="flex items-center gap-2 px-2.5 py-1 rounded-xl bg-black/5 dark:bg-[#1C1C1E]/60 hover:bg-[#0A84FF]/10 text-[11px] text-[#8E8E93] cursor-pointer transition max-w-lg"
                                >
                                  {React.createElement(tool.icon, { className: `w-3 h-3 ${tool.color} shrink-0` })}
                                  <span className="font-mono truncate flex-1 text-[#1C1C1E] dark:text-[#D1D1D6]">{tool.label}</span>
                                  <span className="text-[10px] hover:text-[#0A84FF] shrink-0">详情</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 3. 正文 Markdown 内容 */}
                  {turn.content && turn.content.trim() && (
                    <div className="prose dark:prose-invert max-w-none text-[15px] leading-relaxed text-[#1C1C1E] dark:text-[#F4F4F5]">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm, remarkMath]}
                        rehypePlugins={[rehypeKatex]}
                        components={{
                          code({ inline, className, children, ...props }: any) {
                            const match = /language-(\w+)/.exec(className || "");
                            const codeText = String(children).replace(/\n$/, "");
                            if (!inline && match) {
                              return <CodeBlock language={match[1]} code={codeText} />;
                            }
                            return (
                              <code className="bg-[#F2F2F7] dark:bg-[#34343A] px-1.5 py-0.5 rounded text-[13px] font-mono text-[#FF9500] dark:text-[#FF9F0A]" {...props}>
                                {children}
                              </code>
                            );
                          },
                          img({ src, alt, ...props }: any) {
                            return <MarkdownImage src={src} alt={alt} {...props} />;
                          }
                        }}
                      >
                        {turn.content}
                      </ReactMarkdown>
                    </div>
                  )}

                  {turn.images && turn.images.length > 0 && (
                    <div className="flex flex-wrap gap-2 max-w-2xl">
                      {turn.images.map((image, index) => {
                        const isGenImage = !image.includes("takeover") && !image.includes("screenshot");
                        return (
                          <MarkdownImage
                            key={`${image}-${index}`}
                            src={image}
                            alt={isGenImage ? "AI 生成图片" : "网页截屏快照"}
                          />
                        );
                      })}
                    </div>
                  )}

                  {/* 4. 答案便捷操作条 (仅在最终答案处展示 1 次！) */}
                  {turn.content && turn.content.trim() && (
                    <div className="flex items-center gap-2 pt-1 select-none">
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(turn.content);
                          setCopiedMessageIdx(turnIdx);
                          setTimeout(() => setCopiedMessageIdx(null), 2000);
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 transition text-[11px] font-semibold text-[#8E8E93] hover:text-black dark:hover:text-white"
                        title="复制回答全文到剪贴板"
                      >
                        {copiedMessageIdx === turnIdx ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#34C759]" />
                            <span className="text-[#34C759]">已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            <span>复制回答</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            });
            })()}

            {/* 流式思考与正文增量展示 */}
            {loading && (
              <div className="space-y-2">
                {streamingThinking && (
                  <div className="max-w-2xl">
                    <div className="inline-flex items-center gap-1.5 text-xs text-[#0A84FF] font-semibold py-1">
                      <Brain className="w-4 h-4 text-[#0A84FF] animate-pulse" />
                      <span>思考中...</span>
                    </div>
                    <div className="mt-1 pl-3 py-1 border-l-2 border-[#0A84FF]/40 text-xs text-[#8E8E93] whitespace-pre-wrap leading-relaxed bg-[#1C1C1E]/30 rounded-r-xl p-2.5">
                      {streamingThinking}
                    </div>
                  </div>
                )}

                {streamingText && (
                  <div className="max-w-2xl text-[15px] leading-relaxed text-[#1C1C1E] dark:text-[#F4F4F5] whitespace-pre-wrap break-words select-text">
                    {streamingText}
                    <span
                      aria-hidden="true"
                      className="inline-block w-[2px] h-[1em] ml-0.5 align-[-0.12em] bg-current opacity-70 animate-pulse"
                    />
                  </div>
                )}

                {activeToolName && (
                  <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white dark:bg-[#141416] border border-[#0A84FF]/40 text-xs text-[#0A84FF] animate-pulse shadow-sm">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>正在调度沙箱: {activeToolName}...</span>
                  </div>
                )}
              </div>
            )}

            <div ref={messagesEndRef} />

            {/* 智能贴底状态下的右下角浮动双按钮 (1:1 原版 AIChatView.swift) */}
            {!isAtBottom && (
              <div className="fixed bottom-28 right-8 flex flex-col gap-2 z-30 animate-in fade-in slide-in-from-bottom-2 duration-150 select-none">
                <button
                  onClick={handleJumpToPrevTurn}
                  className="w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/10 dark:border-white/15 shadow-xl text-[#8E8E93] hover:text-black dark:hover:text-white flex items-center justify-center transition hover:scale-105"
                  title="跳至上一轮提问 (Turn Walk)"
                >
                  <ArrowUpToLine className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    scrollContainerRef.current?.scrollTo({ top: scrollContainerRef.current.scrollHeight, behavior: "smooth" });
                    setIsAtBottom(true);
                  }}
                  className="w-8 h-8 rounded-full bg-white dark:bg-[#1C1C1E] border border-black/10 dark:border-white/15 shadow-xl text-[#8E8E93] hover:text-black dark:hover:text-white flex items-center justify-center transition hover:scale-105"
                  title="回到底部"
                >
                  <ChevronDown className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* =========================================================================
            输入栏 (1:1 ChatInputBar：停止按键 + 思考强度快捷切换 + 旋转占位符)
        ========================================================================= */}
        <div className="p-4 bg-gradient-to-t from-white via-white/80 to-transparent dark:from-[#000000] dark:via-[#000000]/80 dark:to-transparent shrink-0 relative">
          {/* 浮动工具状态栏 (1:1 方案 A：微型监视器 + 状态胶囊) */}
          <FloatingToolBar
            steps={toolSteps}
            onOpenDetail={(step) => setActiveLiveModalStep(step)}
            onTakeover={handleComputerTakeover}
          />

          {/* 斜杠快捷指令补全浮窗 (1:1 原版 Slash Commands) */}
          {input.startsWith("/") && !input.includes(" ") && (
            <div className="max-w-3xl mx-auto mb-2 bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-xl border border-black/10 dark:border-white/10 rounded-2xl shadow-2xl p-1.5 z-40 text-xs animate-in fade-in slide-in-from-bottom-2 duration-150">
              <div className="px-2.5 py-1 text-[10px] font-bold text-[#8E8E93] uppercase">快捷指令</div>
              {[
                { cmd: "/compact", label: "压缩上下文 (Compact)", desc: "精简历史轮次，生成上下文摘要卡片", icon: Layers },
                { cmd: "/reset", label: "清空会话 (Reset)", desc: "清空当前消息，开始新对话", icon: Trash2 },
                { cmd: "/terminal", label: "独立终端 (Terminal)", desc: "唤起 Alpine Linux 沙箱交互命令行", icon: Terminal },
                { cmd: "/browser", label: "内置浏览器 (Browser)", desc: "打开内嵌交互式网页浏览器", icon: Globe },
              ].map(sc => (
                <button
                  key={sc.cmd}
                  type="button"
                  onClick={() => {
                    if (sc.cmd === "/compact") handleCompactMessages();
                    else if (sc.cmd === "/reset") { setMessages([]); setInput(""); }
                    else if (sc.cmd === "/terminal") invoke("launch_interactive_terminal", { cmd: null });
                    else if (sc.cmd === "/browser") setShowBrowserWindow(true);
                    setInput("");
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 flex items-center gap-2.5 transition text-black dark:text-white"
                >
                  <sc.icon className="w-3.5 h-3.5 text-[#0A84FF]" />
                  <div>
                    <div className="font-semibold text-xs">{sc.cmd}</div>
                    <div className="text-[10px] text-[#8E8E93]">{sc.desc}</div>
                  </div>
                </button>
              ))}
            </div>
          )}

          <div className="max-w-3xl mx-auto bg-white dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] rounded-[26px] px-4 py-2.5 flex flex-col gap-2 focus-within:border-[#0A84FF] shadow-xl min-h-[52px]">
            {(() => {
              const currentQueue = promptQueue.filter(item => !item.sessionId || item.sessionId === currentSessionId);
              if (currentQueue.length === 0) return null;
              return (
                <div className="space-y-1 border-b border-[#E5E5EA] dark:border-[#2C2C2E] pb-2">
                  {currentQueue.map((queued, index) => (
                    <div key={queued.id} className="flex items-center gap-2 text-[11px] text-[#8E8E93]">
                      <span className="shrink-0 font-semibold text-[#0A84FF]">排队 {index + 1}</span>
                      <span className="flex-1 truncate">{queued.text || `${queued.attachments.length} 个附件`}</span>
                      {/* 插队优先执行按钮 (对标官方 QueueInterrupt) */}
                      <button
                        type="button"
                        onClick={async () => {
                          // 1. 移除队列中的该项
                          promptQueueRef.current = promptQueueRef.current.filter(item => item.id !== queued.id);
                          setPromptQueue(promptQueueRef.current);
                          // 2. 强行中断当前正在执行的轮次
                          if (loading && activeStreamIdRef.current) {
                            await invoke("abort_agent_turn", { streamId: activeStreamIdRef.current });
                          }
                          // 3. 立即作为全新独立轮次插队优先执行！
                          handleSend(queued);
                        }}
                        className="px-1.5 py-0.5 rounded bg-[#0A84FF]/10 text-[#0A84FF] hover:bg-[#0A84FF]/20 text-[10px] font-semibold transition"
                        title="立即打断当前任务，优先执行此消息 (插队)"
                      >
                        插队优先
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          promptQueueRef.current = promptQueueRef.current.filter(item => item.id !== queued.id);
                          setPromptQueue(promptQueueRef.current);
                        }}
                        className="p-0.5 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
                        title="取消这条排队消息"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              );
            })()}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1 border-b border-[#E5E5EA] dark:border-[#2C2C2E] pb-2">
                {attachments.map(att => (
                  <AttachmentCard
                    key={att.id}
                    attachment={att}
                    compact
                    onRemove={() => setAttachments(prev => prev.filter(a => a.id !== att.id))}
                  />
                ))}
              </div>
            )}

            <div className="flex items-end gap-2">
              <input
                type="file"
                ref={fileInputRef}
                className="hidden"
                multiple
                onChange={e => {
                  const files = e.target.files;
                  if (!files) return;
                  Array.from(files).forEach(file => {
                    addPendingAttachment(file);
                  });
                  e.target.value = "";
                }}
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-7 h-7 rounded-full flex items-center justify-center text-[#8E8E93] hover:text-black dark:hover:text-white transition shrink-0 mb-0.5"
                title="添加文件或图片"
              >
                <Plus className="w-5 h-5" />
              </button>

              {/* 思考强度 5 段式微型滑块 (1:1 原版 Thinking Level Segment) */}
              <div className="flex items-center bg-black/5 dark:bg-white/10 p-0.5 rounded-full text-[10px] font-mono select-none shrink-0 mb-0.5">
                {["off", "low", "med", "high", "max"].map(lvl => {
                  const active = thinkingLevel === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => {
                        setThinkingLevel(lvl);
                        localStorage.setItem("openminis_thinking_level", lvl);
                      }}
                      className={`px-1.5 py-0.5 rounded-full uppercase transition-all ${
                        active
                          ? "bg-[#0A84FF] text-white font-bold shadow-sm"
                          : "text-[#8E8E93] hover:text-black dark:hover:text-white"
                      }`}
                      title={`思考强度: ${lvl}`}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>

              <textarea
                ref={textareaRef}
                rows={1}
                value={input}
                onPaste={handlePaste}
                onChange={e => {
                  setInput(e.target.value);
                  const el = e.target;
                  if (!el.value) {
                    el.style.height = "24px";
                  } else {
                    const nextH = Math.min(Math.max(24, el.scrollHeight), 160);
                    if (Math.abs(el.clientHeight - nextH) > 2) {
                      el.style.height = `${nextH}px`;
                    }
                  }
                }}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    handleSend();
                  }
                }}
                placeholder={ROTATING_PLACEHOLDERS[placeholderIndex]}
                className="flex-1 bg-transparent border-none text-[14.5px] leading-relaxed text-black dark:text-white placeholder-[#8E8E93] focus:outline-none resize-none min-h-[24px] max-h-40 py-1 font-sans"
              />

              {/* 1:1 对标原版发送 / 停止生成按钮 */}
              {loading ? (
                <div className="flex items-center gap-1 shrink-0 mb-0.5">
                  {(input.trim() || attachments.length > 0) && (
                    <button
                      type="button"
                      onClick={() => handleSend()}
                      className="w-7 h-7 rounded-full bg-[#0A84FF] text-white flex items-center justify-center hover:opacity-90 transition shadow-sm"
                      title="加入发送队列"
                    >
                      <ArrowUp className="w-4 h-4 stroke-[2.5]" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleStopGeneration}
                    className="w-7 h-7 rounded-full bg-[#FF453A] hover:bg-[#FF3B30] flex items-center justify-center text-white transition shadow-md"
                    title="停止当前生成"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => handleSend()}
                  disabled={!input.trim() && attachments.length === 0}
                  className={`w-7 h-7 rounded-full flex items-center justify-center transition shrink-0 mb-0.5 ${
                    (input.trim() || attachments.length > 0)
                      ? "bg-[#000000] text-white dark:bg-white dark:text-black hover:opacity-90 shadow-sm"
                      : "bg-[#E5E5EA] text-[#8E8E93] dark:bg-[#2C2C2E] dark:text-[#636366] cursor-not-allowed"
                  }`}
                  title="发送"
                >
                  <ArrowUp className="w-4 h-4 stroke-[2.5]" />
                </button>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* =========================================================================
          3. 设置总览中心 (1:1 原版 8 大分组全量覆盖)
      ========================================================================= */}
      {settingsView === "root" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#000000] border border-[#E5E5EA] dark:border-[#1C1C1E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("none")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">设置</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* 分组 1: LLM 提供商 */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">LLM 提供商</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => setSettingsView("providers")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <Lock className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">管理提供商</div>
                        <div className="text-xs text-[#8E8E93]">API key 与模型拉取</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => setSettingsView("model_groups")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <SlidersHorizontal className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">模型组</div>
                        <div className="text-xs text-[#8E8E93]">回退与负载均衡</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => setSettingsView("usage")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <BarChart3 className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">Token 用量</div>
                        <div className="text-xs text-[#8E8E93]">跨提供商追踪 API 使用情况</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 2: 外观 (1:1 原版补齐) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">外观</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => setSettingsView("appearance")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#FF9500] flex items-center justify-center text-white">
                        <Palette className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">外观设置</div>
                        <div className="text-xs text-[#8E8E93]">深浅主题、OLED 纯黑模式与强调色</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 3: AGENT 运行时 (1:1 补齐 Skills 与 Soul) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">AGENT 运行时</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => {
                      loadSkills();
                      setSettingsView("skills");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#FF2D55] flex items-center justify-center text-white">
                        <Puzzle className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">技能扩展 (Skills)</div>
                        <div className="text-xs text-[#8E8E93]">管理与安装 MinisSkills 扩展包</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => {
                      loadSoul();
                      setSettingsView("soul");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#FF3B30] flex items-center justify-center text-white">
                        <Heart className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">灵魂设定 (Soul)</div>
                        <div className="text-xs text-[#8E8E93]">自定义 Agent 人设与指导原则 (SOUL.md)</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => {
                      loadMemories();
                      setSettingsView("memory");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#5856D6] flex items-center justify-center text-white">
                        <Lightbulb className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">记忆</div>
                        <div className="text-xs text-[#8E8E93]">跨会话保留的持久化知识 (GLOBAL.md)</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => {
                      loadScheduledTasks();
                      setSettingsView("scheduled");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#FF9500] flex items-center justify-center text-white">
                        <Clock className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">定时计划任务</div>
                        <div className="text-xs text-[#8E8E93]">定时自动唤醒 Agent 执行批处理</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => setSettingsView("mcp")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#30B0C7] flex items-center justify-center text-white">
                        <Layers className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">MCP 集成</div>
                        <div className="text-xs text-[#8E8E93]">连接 Model Context Protocol 服务器</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => {
                      loadEnvVars();
                      setSettingsView("env_vars");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#34C759] flex items-center justify-center text-white">
                        <Terminal className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">环境变量</div>
                        <div className="text-xs text-[#8E8E93]">注入沙箱 shell 的环境变量</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 4: 存储 (1:1 补齐挂载外部目录) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">存储</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => {
                      loadSandboxDiag();
                      setSettingsView("rootfs");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <Terminal className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">存储与 Rootfs</div>
                        <div className="text-xs text-[#8E8E93]">Alpine Linux 沙箱与运行状态诊断</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => setSettingsView("shared_folders")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#34C759] flex items-center justify-center text-white">
                        <Folder className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">共享文件夹</div>
                        <div className="text-xs text-[#8E8E93]">浏览 /var/minis 下的共享、工作区与附件</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => {
                      loadMounts();
                      setSettingsView("mounts");
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#32ADE6] flex items-center justify-center text-white">
                        <HardDrive className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">挂载外部目录</div>
                        <div className="text-xs text-[#8E8E93]">优先挂载非系统盘 Minis，支持选择任意本地文件夹</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => setSettingsView("backup")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#AF52DE] flex items-center justify-center text-white">
                        <Archive className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">备份与恢复</div>
                        <div className="text-xs text-[#8E8E93]">导出 .minisbak 加密备份，或从备份中恢复</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 5: 权限与安全 (Permissions - 1:1 原版) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">权限与安全</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => setSettingsView("permissions")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <Shield className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">系统与沙箱权限</div>
                        <div className="text-xs text-[#8E8E93]">Offload 自动转储、配置自省与隔离安全策略</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 6: 后台与系统 (Background & System - 1:1 原版) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">后台与运行策略</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => setSettingsView("background")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#FF9500] flex items-center justify-center text-white">
                        <Power className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">后台与托盘运行策略</div>
                        <div className="text-xs text-[#8E8E93]">系统托盘常驻保活与 WSL2 热运行配置</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 7: 日志 (Logs) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">日志与审计</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => setSettingsView("logs")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#64D2FF] flex items-center justify-center text-white">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">应用运行日志</div>
                        <div className="text-xs text-[#8E8E93]">查看实时日志流、分级过滤与审计导出</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 分组 8: 关于 (About) */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">关于与支持</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => setSettingsView("about")}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <Info className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">关于 OpenMinis</div>
                        <div className="text-xs text-[#8E8E93]">版本信息、构建状态与环境自检</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => invoke("open_external_url", { url: "https://openminis.github.io/privacy-policy.html" })}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <Shield className="w-4 h-4" />
                      </div>
                      <span className="text-sm font-semibold text-black dark:text-white">隐私政策</span>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  <div
                    onClick={() => invoke("open_external_url", { url: "https://github.com/Siu-Leung/OpenMinis-PC/issues" })}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <FileCode className="w-4 h-4" />
                      </div>
                      <span className="text-sm font-semibold text-black dark:text-white">提交 GitHub Issues</span>
                    </div>
                    <div className="flex items-center gap-1 text-[#8E8E93]">
                      <ExternalLink className="w-3.5 h-3.5" />
                      <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          全新补齐视图 1: 外观设置 (Appearance)
      ========================================================================= */}
      {settingsView === "appearance" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-lg rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">外观设置</h2>
              </div>
            </div>

            <div className="p-5 space-y-5 overflow-y-auto text-xs">
              <div className="space-y-2">
                <label className="text-[11px] font-semibold text-[#8E8E93] uppercase">主题色彩模式</label>
                <div className="grid grid-cols-3 gap-2">
                  {["dark", "light", "system"].map(t => (
                    <button
                      key={t}
                      onClick={() => {
                        setThemeMode(t as any);
                        localStorage.setItem("openminis_theme_mode", t);
                      }}
                      className={`p-3 rounded-2xl border text-center font-semibold capitalize transition ${
                        themeMode === t
                          ? "border-[#0A84FF] bg-[#0A84FF]/10 text-[#0A84FF]"
                          : "border-[#E5E5EA] dark:border-[#2C2C2E] hover:bg-white dark:hover:bg-[#2C2C2E] text-black dark:text-white"
                      }`}
                    >
                      {t === "dark" ? "深色 (Dark)" : t === "light" ? "浅色 (Light)" : "跟随系统"}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between p-4 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E]">
                <div>
                  <div className="font-semibold text-sm text-black dark:text-white">OLED 纯黑模式</div>
                  <div className="text-xs text-[#8E8E93]">深色背景完全使用 #000000 纯黑，更沉浸省电</div>
                </div>
                <input
                  type="checkbox"
                  checked={oledMode}
                  onChange={e => {
                    setOledMode(e.target.checked);
                    localStorage.setItem("openminis_oled_mode", String(e.target.checked));
                  }}
                  className="w-5 h-5 accent-[#0A84FF]"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[11px] font-semibold text-[#8E8E93] uppercase">系统强调色</label>
                <div className="flex gap-3">
                  {["#0A84FF", "#34C759", "#AF52DE", "#FF9500"].map(color => (
                    <button
                      key={color}
                      onClick={() => {
                        setAccentColor(color);
                        localStorage.setItem("openminis_accent_color", color);
                      }}
                      className={`w-8 h-8 rounded-full flex items-center justify-center transition ${
                        accentColor === color ? "ring-2 ring-white ring-offset-2 ring-offset-black" : "opacity-80 hover:opacity-100"
                      }`}
                      style={{ backgroundColor: color }}
                    >
                      {accentColor === color && <Check className="w-4 h-4 text-white" />}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          全新补齐视图 2: 技能扩展 (Skills)
      ========================================================================= */}
      {settingsView === "skills" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-black dark:text-white">技能扩展 (Skills)</h2>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#FF2D55]/10 text-[#FF2D55] font-semibold">
                    已加载 {skills.length} 个
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => loadSkills()}
                  className="px-2.5 py-1 rounded-lg bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-xs text-black dark:text-white flex items-center gap-1.5 transition font-medium"
                  title="重新扫描 WSL 沙箱 /var/minis/skills 目录"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#0A84FF]" />
                  <span>同步沙箱技能</span>
                </button>
                <button
                  onClick={() => invoke("open_external_url", { url: "https://github.com/OpenMinis/MinisSkills" })}
                  className="text-xs text-[#0A84FF] flex items-center gap-1 hover:underline"
                >
                  <span>浏览官方库</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="text-xs text-[#8E8E93] px-1">
                技能是存放于本地或沙箱中的扩展包（包含 SKILL.md）。当对话意图命中技能描述时，Agent 将自动调用相关脚本。
              </div>

              {skills.length === 0 ? (
                <div className="text-center py-12 text-xs text-[#8E8E93]">暂无已安装技能</div>
              ) : (
                skills.map(skill => (
                  <div
                    key={skill.id}
                    className="p-3.5 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between"
                  >
                    <div className="flex items-center gap-3 pr-2">
                      <div className="w-9 h-9 rounded-xl bg-[#FF2D55]/10 text-[#FF2D55] flex items-center justify-center shrink-0">
                        <Puzzle className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">{skill.name}</div>
                        <div className="text-xs text-[#8E8E93] line-clamp-1">{skill.description}</div>
                      </div>
                    </div>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#34C759]/10 text-[#34C759] font-semibold shrink-0">
                      已就绪
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          全新补齐视图 3: 灵魂设定 (Soul)
      ========================================================================= */}
      {settingsView === "soul" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">灵魂设定 (Soul)</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-[#8E8E93] uppercase">Agent 助手称谓</label>
                <input
                  type="text"
                  value={soulConfig.name}
                  onChange={e => setSoulConfig(prev => ({ ...prev, name: e.target.value }))}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#242426] border border-[#E5E5EA] dark:border-[#2C2C2E] text-black dark:text-white outline-none focus:border-[#0A84FF]"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-[#8E8E93] uppercase">自定义系统人设 (SOUL.md)</label>
                  <button
                    onClick={() => {
                      setSoulConfig({
                        name: "Minis",
                        instruction: "You are Minis, a private AI agent on Windows. Be direct, concise, and take action with tools.",
                        active: true,
                      });
                    }}
                    className="text-[11px] text-[#0A84FF] hover:underline"
                  >
                    恢复默认
                  </button>
                </div>
                <textarea
                  rows={8}
                  value={soulConfig.instruction}
                  onChange={e => setSoulConfig(prev => ({ ...prev, instruction: e.target.value }))}
                  className="w-full p-3.5 rounded-2xl bg-white dark:bg-[#242426] border border-[#E5E5EA] dark:border-[#2C2C2E] text-black dark:text-white outline-none focus:border-[#0A84FF] font-mono leading-relaxed resize-none"
                  placeholder="在此写入你的个性化指导原则与性格语气设定..."
                />
              </div>

              <button
                onClick={async () => {
                  try {
                    await invoke("save_soul_config", { config: soulConfig });
                    alert("灵魂设定保存成功！每轮对话将自动注入新设定。");
                    setSettingsView("root");
                  } catch (e) {
                    alert(`保存失败: ${e}`);
                  }
                }}
                className="w-full py-3 rounded-xl bg-[#0A84FF] text-white font-semibold shadow-md hover:opacity-90 transition text-sm"
              >
                保存设定
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          全新补齐视图 4: 外部目录挂载 (Mounted Folders)
      ========================================================================= */}
      {settingsView === "mounts" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">挂载外部目录</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* 默认非系统盘 Minis 专属主存储目录 (用户核心要求) */}
              <div className="p-4 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between shadow-sm">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-[#34C759]/15 text-[#34C759] flex items-center justify-center shrink-0">
                    <HardDrive className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="font-bold text-xs text-black dark:text-white flex items-center gap-2">
                      <span>主工作存储盘 (非系统盘根目录 Minis)</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#34C759]/15 text-[#34C759]">自动优先</span>
                    </div>
                    <div className="text-[11px] font-mono text-[#8E8E93] mt-0.5">
                      宿主: {defaultMinisHostDir || "D:\\Minis"} ➔ 沙箱: /var/minis/mounts/Minis
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => invoke("open_sandbox_dir", { subpath: "mounts/Minis" })}
                  className="px-3 py-1.5 rounded-xl bg-[#F2F2F7] dark:bg-white/10 hover:bg-[#E5E5EA] dark:hover:bg-white/15 text-xs text-black dark:text-white transition font-medium shrink-0"
                >
                  打开目录
                </button>
              </div>

              <div className="p-3.5 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] space-y-2.5">
                <div className="font-semibold text-sm text-black dark:text-white">添加新挂载 (Windows → 沙箱)</div>
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Windows 绝对路径 (例如: D:\Projects 或 C:\Users\...\Notes)"
                      value={newMountHost}
                      onChange={e => setNewMountHost(e.target.value)}
                      className="flex-1 px-3 py-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] text-black dark:text-white outline-none text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={handlePickFolder}
                      className="px-3.5 py-2 rounded-xl bg-[#0A84FF] text-white font-semibold text-xs hover:opacity-90 transition flex items-center gap-1.5 shrink-0 shadow-sm"
                      title="打开 Windows 原生文件夹选择器"
                    >
                      <Folder className="w-4 h-4" />
                      <span>选择文件夹</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    placeholder="沙箱挂载别名 (例如: Projects，将在沙箱 /var/minis/mounts/Projects 可见)"
                    value={newMountName}
                    onChange={e => setNewMountName(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] text-black dark:text-white outline-none"
                  />
                  <button
                    onClick={async () => {
                      if (!newMountHost.trim() || !newMountName.trim()) {
                        alert("请完整填写路径与别名");
                        return;
                      }
                      try {
                        await invoke("add_mounted_folder", { hostPath: newMountHost.trim(), mountName: newMountName.trim() });
                        setNewMountHost("");
                        setNewMountName("");
                        loadMounts();
                        alert("外部目录挂载成功！Agent 可在沙箱 /var/minis/mounts/ 下直接读写文件。");
                      } catch (err) {
                        alert(`挂载失败: ${err}`);
                      }
                    }}
                    className="w-full py-2.5 rounded-xl bg-[#34C759] text-white font-semibold hover:opacity-90 transition"
                  >
                    立即挂载至沙箱
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[#8E8E93] uppercase">当前已挂载目录</div>
                {mountedFolders.length === 0 ? (
                  <div className="text-center py-8 text-xs text-[#8E8E93]">暂无外部挂载目录</div>
                ) : (
                  mountedFolders.map(m => (
                    <div
                      key={m.id}
                      className="p-3 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between"
                    >
                      <div>
                        <div className="font-semibold text-xs text-black dark:text-white">{m.name}</div>
                        <div className="text-[11px] text-[#8E8E93] line-clamp-1">宿主: {m.host_path}</div>
                        <div className="text-[11px] text-[#0A84FF]">沙箱: {m.sandbox_mount_path}</div>
                      </div>
                      <button
                        onClick={async () => {
                          if (confirm(`确定卸载挂载点 ${m.name} 吗？`)) {
                            await invoke("remove_mounted_folder", { mountName: m.name });
                            loadMounts();
                          }
                        }}
                        className="text-xs text-[#FF453A] hover:underline px-2 py-1"
                      >
                        卸载
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          工具调用详情全屏抽屉模态框 (Minis Computer 控制台)
      ========================================================================= */}
      {(selectedToolDetail || activeLiveModalStep) && (
        <ToolLiveModal
          step={activeLiveModalStep}
          toolInfo={selectedToolDetail}
          steps={activeLiveModalStep ? toolSteps : undefined}
          activeIndex={activeLiveModalStep ? Math.max(0, toolSteps.findIndex(s => s.id === activeLiveModalStep.id)) : 0}
          onStepChange={(i) => setActiveLiveModalStep(toolSteps[i] || null)}
          onClose={() => {
            setSelectedToolDetail(null);
            setActiveLiveModalStep(null);
          }}
          onTakeover={handleComputerTakeover}
        />
      )}


      {/* 现有子模态框 */}
      {settingsView === "providers" && providersLoaded && (
        <ProviderManager
          providers={providers}
          activeProviderId={activeProviderId}
          activeModel={activeModel}
          onSaveProviders={saveProviders}
          onSetActiveProvider={setActiveProviderId}
          onSetActiveModel={setActiveModel}
          onClose={() => setSettingsView("root")}
        />
      )}

      {settingsView === "model_groups" && (
        <ModelGroupManager
          state={modelGroupsState}
          providers={providers}
          onSaveState={nextState => {
            setModelGroupsState(nextState);
            invoke("save_model_groups_state", { modelGroupsState: nextState });
          }}
          onClose={() => setSettingsView("root")}
        />
      )}

      {/* =========================================================================
          视图 3: Token 用量仪表盘
      ========================================================================= */}
      {settingsView === "usage" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#000000] border border-[#E5E5EA] dark:border-[#1C1C1E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">用量</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">总用量</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl p-5 border border-[#E5E5EA] dark:border-[#2C2C2E] divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] space-y-3">
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-sm font-semibold text-black dark:text-white">总输入（含缓存）</span>
                    <span className="text-base font-bold text-black dark:text-white">{usageDashboard.display_total_input}</span>
                  </div>
                  <div className="flex items-center justify-between pt-3">
                    <span className="text-sm font-semibold text-black dark:text-white">输出 Token</span>
                    <span className="text-base font-bold text-black dark:text-white">{usageDashboard.display_total_output}</span>
                  </div>
                  <div className="flex items-center justify-between pt-3">
                    <span className="text-sm font-semibold text-black dark:text-white">缓存读取</span>
                    <span className="text-base font-bold text-black dark:text-white">{usageDashboard.display_cached_read}</span>
                  </div>
                  <div className="flex items-center justify-between pt-3">
                    <span className="text-sm font-semibold text-black dark:text-white">缓存命中率</span>
                    <span className="text-base font-bold text-black dark:text-white">{usageDashboard.display_hit_rate}</span>
                  </div>
                </div>
              </div>

              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">各模型消耗排行</div>
                {usageDashboard.model_rankings.length === 0 ? (
                  <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl p-6 border border-[#E5E5EA] dark:border-[#2C2C2E] text-center text-xs text-[#8E8E93]">
                    暂无模型用量记录，产生对话后自动统计
                  </div>
                ) : (
                  <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E] overflow-hidden">
                    {usageDashboard.model_rankings.map(item => {
                      const isExpanded = !!expandedUsageModels[item.model_id];
                      return (
                        <div key={item.model_id} className="transition">
                          <div
                            onClick={() => setExpandedUsageModels(prev => ({ ...prev, [item.model_id]: !prev[item.model_id] }))}
                            className="flex items-center justify-between p-4 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E]/30 transition cursor-pointer select-none"
                          >
                            <span className="text-sm font-semibold text-black dark:text-white truncate max-w-[240px]">
                              {item.model_id}
                            </span>
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-[#8E8E93] font-mono">
                                {item.display_input} / {item.display_output}
                              </span>
                              {isExpanded ? (
                                <ChevronDown className="w-4 h-4 text-[#8E8E93]" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                              )}
                            </div>
                          </div>

                          {/* 1:1 原版展开指标手风琴卡片 (对标截图 1000143557/1000143558) */}
                          {isExpanded && item.details && (
                            <div className="px-6 pb-4 pt-1 space-y-2 text-xs border-t border-[#E5E5EA]/60 dark:border-[#2C2C2E]/60 bg-[#FAFAFC] dark:bg-[#161618]">
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>输入</span>
                                <span className="font-mono text-black dark:text-white">{item.details.display_pure_input}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>输出</span>
                                <span className="font-mono text-black dark:text-white">{item.details.display_output}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>缓存读取</span>
                                <span className="font-mono text-black dark:text-white">{item.details.display_cached}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>缓存命中率</span>
                                <span className="font-mono text-black dark:text-white">{item.details.display_hit_rate}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>日均</span>
                                <span className="font-mono text-black dark:text-white">{item.details.display_daily_avg}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>会话均值</span>
                                <span className="font-mono text-black dark:text-white">{item.details.display_session_avg}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>会话</span>
                                <span className="font-mono text-black dark:text-white">{item.details.session_count}</span>
                              </div>
                              <div className="flex justify-between py-1 text-[#8E8E93]">
                                <span>活跃天数</span>
                                <span className="font-mono text-black dark:text-white">{item.details.active_days}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          7. 独立内置浏览器窗口 (完全不依赖 WSL，开箱即用)
      ========================================================================= */}
      {showBrowserWindow && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#1C1C1E] border border-[#2C2C2E] w-full max-w-4xl h-[85vh] rounded-[24px] shadow-2xl flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-[#2C2C2E] flex items-center justify-between bg-[#141416] gap-3">
              <div className="flex items-center gap-2">
                <Compass className="w-5 h-5 text-[#0A84FF]" />
                <span className="text-xs font-semibold text-white">内置浏览器预览</span>
              </div>

              <div className="flex-1 flex items-center gap-2 max-w-md bg-[#1C1C1E] border border-[#2C2C2E] rounded-xl px-3 py-1">
                <input
                  type="text"
                  value={browserUrl}
                  onChange={e => setBrowserUrl(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter") {
                      let u = browserUrl.trim();
                      if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
                      setCurrentNavUrl(u);
                    }
                  }}
                  className="flex-1 bg-transparent text-xs text-white focus:outline-none"
                />
                <button
                  onClick={() => {
                    let u = browserUrl.trim();
                    if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
                    setCurrentNavUrl(u);
                  }}
                  className="text-[#0A84FF] hover:text-white"
                >
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => invoke("open_external_url", { url: currentNavUrl })}
                  className="px-3 py-1 bg-[#0A84FF] hover:bg-[#0071E3] text-white text-xs font-medium rounded-lg flex items-center gap-1.5 transition"
                  title="在系统默认浏览器中打开 (支持所有带安全防内嵌的网站)"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>在系统浏览器打开</span>
                </button>
                <button onClick={() => setShowBrowserWindow(false)} className="text-[#8E8E93] hover:text-white p-1">
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-white relative flex flex-col">
              <div className="flex-1 bg-white relative flex flex-col items-center justify-center gap-3">
                <div className="text-sm text-[#3C3C43] opacity-70 text-center px-6">
                  Agent 正在通过宿主浏览器（Edge / CDP）操作此页面。
                  <br />
                  点击下方按钮接管真实浏览器标签页，与 Agent 共享登录态与页面状态。
                </div>
                <button
                  onClick={async () => {
                    try {
                      const snap = await invoke<any>("browser_takeover", { url: currentNavUrl });
                      if (snap?.url) setCurrentNavUrl(snap.url);
                    } catch (e: any) {
                      setFallbackToast(`接管浏览器失败：${e?.message || e}`);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-[#0A84FF] text-white text-xs font-semibold hover:bg-[#0071E3] transition"
                >
                  接管真实浏览器标签页
                </button>
                <button
                  onClick={() => invoke("open_external_url", { url: currentNavUrl })}
                  className="underline text-xs text-[#856404]"
                >
                  或立即在系统浏览器打开
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          8. 专门的浏览器设置面板 (不再跳到全局设置)
      ========================================================================= */}
      {settingsView === "browser_settings" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#1C1C1E] border border-[#2C2C2E] w-full max-w-md rounded-2xl p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-[#2C2C2E]">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Globe className="w-4 h-4 text-[#0A84FF]" />
                <span>浏览器自动化设置</span>
              </div>
              <button onClick={() => setSettingsView("none")} className="text-[#8E8E93] hover:text-white text-xs">✕</button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-[#8E8E93] mb-1">User-Agent 模拟身份</label>
                <textarea
                  rows={3}
                  value={browserSettings.userAgent}
                  onChange={e => setBrowserSettings({ ...browserSettings, userAgent: e.target.value })}
                  className="w-full bg-[#141416] border border-[#2C2C2E] rounded-xl p-2.5 text-white font-mono text-[11px] focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-[#8E8E93] mb-1">网页抓取超时时间 (秒)</label>
                <input
                  type="number"
                  value={browserSettings.timeoutSecs}
                  onChange={e => setBrowserSettings({ ...browserSettings, timeoutSecs: parseInt(e.target.value) || 20 })}
                  className="w-full bg-[#141416] border border-[#2C2C2E] rounded-xl px-3 py-2 text-white font-mono focus:outline-none"
                />
              </div>

              <div className="p-3 rounded-xl bg-[#141416] border border-[#2C2C2E] text-[11px] text-[#8E8E93] leading-relaxed">
                💡 浏览器自动化直接调度 Windows 宿主 Edge Headless，支持渲染 SPA 页面与生成高清网页截图，无需依赖 Linux 沙箱。
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-[#2C2C2E]">
              <button
                onClick={() => setSettingsView("none")}
                className="bg-[#0A84FF] hover:bg-[#0071E3] text-white px-5 py-1.5 rounded-full text-xs font-semibold transition"
              >
                保存并关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          9. MCP / 记忆模态框
      ========================================================================= */}
      {settingsView === "mcp" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#000000] border border-[#E5E5EA] dark:border-[#1C1C1E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">MCP 集成</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                {mcpServers.map(s => (
                  <div key={s.id} className="p-4 flex items-center justify-between">
                    <div className="space-y-0.5 flex-1 pr-3">
                      <div className="font-semibold text-sm text-black dark:text-white">{s.name}</div>
                      <div className="text-xs font-mono text-[#8E8E93] truncate">{s.command_or_url}</div>
                      {s.description && <div className="text-xs text-[#8E8E93]">{s.description}</div>}
                    </div>
                    <button
                      onClick={async () => {
                        await invoke("toggle_mcp_server", { id: s.id });
                        loadMcpServers();
                      }}
                      className={`px-3 py-1 rounded-full text-xs font-semibold transition ${
                        s.enabled ? "bg-[#34C759] text-white" : "bg-[#E5E5EA] dark:bg-[#2C2C2E] text-[#8E8E93]"
                      }`}
                    >
                      {s.enabled ? "已启用" : "停用"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

            {/* =========================================================================
          Rootfs 沙箱与 WSL 智能管理中心 (对标菜单第二项)
      ========================================================================= */}
      {settingsView === "rootfs" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#000000] border border-[#E5E5EA] dark:border-[#1C1C1E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">Rootfs 沙箱管理</h2>
              </div>
              <button
                onClick={loadSandboxDiag}
                className="text-xs text-[#0A84FF] hover:underline flex items-center gap-1 font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" /> 刷新状态
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* 实时状态诊断卡片 */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">沙箱运行时诊断</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl p-4 border border-[#E5E5EA] dark:border-[#2C2C2E] divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] text-xs space-y-3">
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[#8E8E93]">实例名称</span>
                    <span className="font-mono font-bold text-black dark:text-white">{sandboxDiag.distroName}</span>
                  </div>
                  <div className="flex items-center justify-between pt-3">
                    <span className="text-[#8E8E93]">运行状态</span>
                    <span className="flex items-center gap-1.5 font-semibold">
                      {sandboxDiag.distroState === "Running" ? (
                        <>
                          <span className="w-2 h-2 rounded-full bg-[#34C759]" />
                          <span className="text-[#34C759]">正在运行 (Running)</span>
                        </>
                      ) : sandboxDiag.isInstalled ? (
                        <>
                          <span className="w-2 h-2 rounded-full bg-[#8E8E93]" />
                          <span className="text-[#8E8E93]">已挂起空闲 (Stopped)</span>
                        </>
                      ) : (
                        <>
                          <span className="w-2 h-2 rounded-full bg-[#FF453A]" />
                          <span className="text-[#FF453A]">未安装配置</span>
                        </>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-3">
                    <span className="text-[#8E8E93]">虚拟化底座</span>
                    <span className="text-black dark:text-white font-medium">WSL2 + Alpine Linux (x86_64)</span>
                  </div>
                  <div className="flex items-center justify-between pt-3">
                    <span className="text-[#8E8E93]">宿主隔离状态</span>
                    <span className="text-[#34C759] font-medium">{sandboxDiag.isolationText}</span>
                  </div>
                </div>
              </div>

              {/* 未安装时醒目的安装引导卡片 */}
              {!sandboxDiag.isInstalled && (
                <div className="bg-[#007AFF]/10 border border-[#007AFF]/30 p-4 rounded-2xl space-y-3">
                  <div className="flex items-center gap-2 text-sm font-bold text-[#007AFF]">
                    <AlertTriangle className="w-4 h-4" />
                    <span>检测到 WSL2 独立沙箱尚未安装</span>
                  </div>
                  <p className="text-xs text-[#8E8E93] leading-relaxed">
                    Minis 需要一个精简的 Alpine Linux 沙箱环境来执行代码与工具。点击下方按钮即可弹出独立控制台窗口自动完成安装配置，实时显示下载和解压过程。
                  </p>
                  <div className="flex gap-2 pt-1">
                    <button
                      onClick={async () => {
                        try {
                          await invoke("launch_installer_terminal");
                        } catch (e: any) {
                          alert("唤起终端失败: " + e);
                        }
                      }}
                      className="flex-1 py-2.5 rounded-xl bg-[#007AFF] hover:bg-[#0062CC] text-white text-xs font-semibold flex items-center justify-center gap-2 shadow-lg shadow-blue-500/20"
                    >
                      <Terminal className="w-4 h-4" />
                      <span>⚡ 唤起终端窗口可视化安装 (推荐)</span>
                    </button>
                    <button
                      onClick={() => {
                        setSettingsView("none");
                        handleStartAutoInit();
                      }}
                      className="px-4 py-2.5 rounded-xl bg-white dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] text-xs font-medium text-black dark:text-white"
                    >
                      后台向导安装
                    </button>
                  </div>
                </div>
              )}

              {/* 核心操作区 */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">智能维护与工具</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  {/* 一键无损修复 */}
                  <div
                    onClick={async () => {
                      setRepairingSandbox(true);
                      try {
                        const msg = await invoke<string>("repair_sandbox");
                        alert("修复成功！\n" + msg);
                        loadSandboxDiag();
                      } catch (e: any) {
                        alert("修复遇到问题:\n" + e);
                      } finally {
                        setRepairingSandbox(false);
                      }
                    }}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#34C759] flex items-center justify-center text-white">
                        <Shield className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white flex items-center gap-2">
                          <span>一键智能无损修复</span>
                          {repairingSandbox && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#0A84FF]" />}
                        </div>
                        <div className="text-xs text-[#8E8E93]">自动修复 DNS 解析、目录权限与隔离策略，保留所有数据</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  {/* 重启沙箱释放内存 */}
                  <div
                    onClick={handleRestartSandbox}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#FF9F0A] flex items-center justify-center text-white">
                        {isRestartingSandbox ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Power className="w-4 h-4" />}
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white flex items-center gap-2">
                          <span>重启沙箱 / 释放内存</span>
                          {isRestartingSandbox && <span className="text-xs text-[#FF9F0A] font-normal animate-pulse">执行中...</span>}
                        </div>
                        <div className="text-xs text-[#8E8E93]">冷启动 WSL2 Alpine 实例并重新装配宿主共享卷</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>

                  {/* 浏览 Rootfs 根目录 */}
                  <div
                    onClick={() => invoke("open_sandbox_rootfs_dir").catch(e => alert(e))}
                    className="flex items-center justify-between p-3.5 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <Folder className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-black dark:text-white">浏览沙箱 Rootfs 根目录</div>
                        <div className="text-xs text-[#8E8E93]">在资源管理器中直达 \\wsl$\OpenMinisSandbox</div>
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                  </div>
                </div>
              </div>

              {/* 危险重置区 */}
              <div>
                <div className="text-[12px] font-semibold text-[#FF453A] px-3 mb-1.5 uppercase">高级重置 (危险)</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden border border-[#FF453A]/30 p-4 space-y-3">
                  <div className="text-xs text-[#8E8E93] leading-relaxed">
                    如果沙箱内部依赖损坏严重，可完全注销当前实例并重新拉取全新镜像初始化。此操作不可逆。
                  </div>
                  <button
                    onClick={async () => {
                      if (confirm("⚠️ 确定要完全重置并重新安装沙箱吗？将唤起终端控制台重新下载最新镜像并部署全新实例。")) {
                        try {
                          await invoke("launch_installer_terminal");
                        } catch (e: any) {
                          setSettingsView("none");
                          handleStartAutoInit();
                        }
                      }
                    }}
                    className="w-full py-2.5 rounded-xl bg-[#FF453A]/15 hover:bg-[#FF453A]/25 border border-[#FF453A]/30 text-[#FF453A] text-xs font-semibold transition flex items-center justify-center gap-2"
                  >
                    <Terminal className="w-4 h-4" />
                    <span>完全重置并重新安装沙箱 (唤起终端向导)</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          关于页面 (1:1 完美复刻截图 1000143646.jpg)
      ========================================================================= */}
      {settingsView === "about" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#000000] border border-[#E5E5EA] dark:border-[#1C1C1E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">关于</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Logo 与 核心标语 */}
              <div className="flex flex-col items-center text-center space-y-2 py-4">
                <div className="w-20 h-20 rounded-full bg-gradient-to-tr from-[#007AFF] via-[#5856D6] to-[#AF52DE] flex items-center justify-center text-white shadow-xl shadow-indigo-500/20">
                  <Sparkles className="w-10 h-10" />
                </div>
                <h1 className="text-2xl font-bold tracking-tight text-black dark:text-white pt-2">Minis</h1>
                <div className="text-xs text-[#8E8E93] font-mono">版本 {formatDisplayVersion(appVersion)} (OpenMinis Windows 体验版)</div>
                <p className="text-xs text-[#8E8E93] max-w-xs leading-relaxed pt-1">
                  Minis 是完全本地、完全私密的设备端 Agent。
                </p>
              </div>

              {/* 链接分组 */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">链接</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={() => invoke("open_external_url", { url: "https://github.com/Siu-Leung/OpenMinis-PC" })}
                    className="flex items-center justify-between p-4 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <FileCode className="w-4 h-4" />
                      </div>
                      <span className="text-sm font-semibold text-black dark:text-white">GitHub 仓库</span>
                    </div>
                    <div className="flex items-center gap-1 text-[#8E8E93]">
                      <ExternalLink className="w-3.5 h-3.5" />
                      <ChevronRight className="w-4 h-4" />
                    </div>
                  </div>
                </div>
              </div>

              {/* 应用更新分组 */}
              <div>
                <div className="text-[12px] font-semibold text-[#8E8E93] px-3 mb-1.5 uppercase">应用更新</div>
                <div className="bg-white dark:bg-[#1C1C1E] rounded-2xl overflow-hidden border border-[#E5E5EA] dark:border-[#2C2C2E]">
                  <div
                    onClick={async () => {
                      // 若已经拿到最新地址且当前无新版本，第二次点击直接跳转下载页
                      if (updateUrl && !updateMsg.includes("发现新版本")) {
                        invoke("open_external_url", { url: updateUrl });
                        return;
                      }
                      setCheckingUpdate(true);
                      setUpdateMsg("");
                      setUpdateUrl("");
                      try {
                        const curVerRaw = await invoke<string>("get_app_version").catch(() => "");
                        const curVer = curVerRaw ? `v${formatDisplayVersion(curVerRaw)}` : `v${formatDisplayVersion(appVersion)}`;
                        const res = await fetch("https://api.github.com/repos/Siu-Leung/OpenMinis-PC/releases/latest");
                        if (res.ok) {
                          const data = await res.json();
                          const remoteTag = (data.tag_name || "").replace(/^v/, "");
                          const htmlUrl = data.html_url || "https://github.com/Siu-Leung/OpenMinis-PC/releases";
                          setUpdateUrl(htmlUrl);
                          // 语义化版本号比较：逐段数字对比
                          // normalize: 3-segment [1,13,18] -> 4-segment [1,13,0,18] (inject 0 as 3rd)
                          const parseVer = (v: string) => {
                            const parts = v.replace(/^v/, "").split(".").map((n) => parseInt(n || "0", 10));
                            if (parts.length === 3) parts.splice(2, 0, 0); // [1,13,18] -> [1,13,0,18]
                            return parts;
                          };
                          const cmp = (a: number[], b: number[]) => {
                            for (let i = 0; i < Math.max(a.length, b.length); i++) {
                              const x = a[i] || 0, y = b[i] || 0;
                              if (x !== y) return x - y;
                            }
                            return 0;
                          };
                          const curParts = parseVer(curVer);
                          const remoteParts = parseVer(remoteTag);
                          const hasNew = remoteParts.length > 0 && cmp(remoteParts, curParts) > 0;
                          if (hasNew) {
                            setUpdateMsg(`发现新版本 v${remoteTag}，点击立即前往下载更新 →`);
                            if (confirm(`检测到新版本 v${remoteTag}（当前版本：${curVer}）。\n\n是否立即前往 GitHub Releases 下载最新安装包？`)) {
                              invoke("open_external_url", { url: htmlUrl });
                            }
                          } else {
                            setUpdateMsg(`当前已是最新版本 (${curVer})，点击前往 Releases 下载 →`);
                          }
                        } else {
                          setUpdateMsg(`当前版本 ${curVer} · 点击前往 Releases 下载 →`);
                        }
                      } catch (_) {
                        setUpdateMsg("检查更新失败，请检查网络代理");
                      } finally {
                        setCheckingUpdate(false);
                      }
                    }}
                    className="flex items-center justify-between p-4 hover:bg-[#F2F2F7] dark:hover:bg-[#2C2C2E] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#007AFF] flex items-center justify-center text-white">
                        <ArrowUp className="w-4 h-4 rotate-180" />
                      </div>
                      <div>
                        <span className="text-sm font-semibold text-black dark:text-white">检查更新</span>
                        {updateMsg && <div className="text-[11px] text-[#34C759] mt-0.5">{updateMsg}</div>}
                      </div>
                    </div>
                    {checkingUpdate ? (
                      <Loader2 className="w-4 h-4 animate-spin text-[#8E8E93]" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-[#8E8E93]" />
                    )}
                  </div>
                </div>
                <div className="text-[11px] text-[#8E8E93] px-3 mt-2">
                  当前版本：{formatDisplayVersion(appVersion)} (OpenMinis Windows 体验版)
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {settingsView === "env_vars" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#000000] border border-[#E5E5EA] dark:border-[#1C1C1E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#1C1C1E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold text-black dark:text-white">环境变量</h2>
              </div>
              <button
                onClick={() => saveEnvVars([...envVars, { key: "", value: "" }])}
                className="px-3 py-1.5 rounded-lg bg-[#007AFF] text-white text-xs font-semibold hover:opacity-90 transition"
              >
                + 添加
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              <p className="text-[11px] text-[#8E8E93] px-3 mb-2">
                这些变量会在 Agent 执行沙箱 shell 命令时自动注入 (export KEY='VALUE')。
              </p>

              {envVars.length === 0 ? (
                <div className="text-center py-12 text-xs text-[#8E8E93]">
                  暂无环境变量，点击右上角「添加」创建
                </div>
              ) : (
                envVars.map((ev, idx) => (
                  <div key={idx} className="bg-white dark:bg-[#1C1C1E] rounded-2xl p-3 border border-[#E5E5EA] dark:border-[#2C2C2E] space-y-2">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="变量名 (如 OPENAI_API_KEY)"
                        value={ev.key}
                        onChange={e => {
                          const next = [...envVars];
                          next[idx] = { ...next[idx], key: e.target.value };
                          setEnvVars(next);
                        }}
                        className="flex-1 bg-[#F2F2F7] dark:bg-[#2C2C2E] rounded-lg px-3 py-2 text-xs text-black dark:text-white outline-none font-mono"
                      />
                      <button
                        onClick={() => saveEnvVars(envVars.filter((_, i) => i !== idx))}
                        className="p-2 rounded-lg text-[#FF453A] hover:bg-[#FF453A]/10 transition"
                        title="删除"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                    <input
                      type="text"
                      placeholder="变量值"
                      value={ev.value}
                      onChange={e => {
                        const next = [...envVars];
                        next[idx] = { ...next[idx], value: e.target.value };
                        setEnvVars(next);
                      }}
                      className="w-full bg-[#F2F2F7] dark:bg-[#2C2C2E] rounded-lg px-3 py-2 text-xs text-black dark:text-white outline-none font-mono"
                    />
                  </div>
                ))
              )}
            </div>

            <div className="px-6 py-4 border-t border-[#E5E5EA] dark:border-[#1C1C1E] bg-white dark:bg-[#1C1C1E]">
              <button
                onClick={() => {
                  saveEnvVars(envVars.filter(ev => ev.key.trim() !== ""));
                  setSettingsView("root");
                }}
                className="w-full py-2.5 rounded-xl bg-[#007AFF] text-white text-sm font-semibold hover:opacity-90 transition"
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {settingsView === "logs" && (
        <LogsManager onClose={() => setSettingsView("root")} />
      )}

      {settingsView === "backup" && (
        <BackupRestoreManager
          onClose={() => setSettingsView("root")}
          onRefreshData={() => {
            loadSessions();
            loadMounts();
            loadSkills();
          }}
        />
      )}

      {settingsView === "memory" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4 select-none">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-2xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-black dark:text-white">
            {/* 顶栏与 Tab 切换 (1:1 原版 MemoryManagementScreen) */}
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold">会话与全局记忆</h2>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#5856D6]/15 text-[#5856D6] font-semibold">
                    Persistent Memory
                  </span>
                </div>
              </div>

              {/* 双 Tab 选择器 */}
              <div className="flex items-center bg-black/5 dark:bg-white/10 p-0.5 rounded-full text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setMemoryTab("global")}
                  className={`px-3 py-1 rounded-full transition ${
                    memoryTab === "global"
                      ? "bg-[#0A84FF] text-white shadow-sm"
                      : "text-[#8E8E93] hover:text-black dark:hover:text-white"
                  }`}
                >
                  全局设定 (GLOBAL.md)
                </button>
                <button
                  type="button"
                  onClick={() => setMemoryTab("daily")}
                  className={`px-3 py-1 rounded-full transition ${
                    memoryTab === "daily"
                      ? "bg-[#0A84FF] text-white shadow-sm"
                      : "text-[#8E8E93] hover:text-black dark:hover:text-white"
                  }`}
                >
                  今日记忆流水
                </button>
              </div>
            </div>

            {/* 内容区域 */}
            <div className="flex-1 overflow-y-auto p-5 text-xs">
              {memoryTab === "global" ? (
                <div className="space-y-4">
                  <div className="p-3.5 bg-[#0A84FF]/10 border border-[#0A84FF]/20 rounded-2xl text-[#0A84FF] leading-relaxed">
                    <div className="font-bold text-xs flex items-center gap-1.5 mb-0.5">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>全局长期偏好记忆 (GLOBAL.md)</span>
                    </div>
                    <div>此处内容将在每次生成时自动注入 Agent 系统上下文。适合记录你的职业背景、编码规范、固定指令与全局事实。</div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[#8E8E93]">
                      <span>Markdown 编辑区域</span>
                      <span className="font-mono text-[11px]">{globalMemoryText.length} 字符</span>
                    </div>
                    <textarea
                      rows={12}
                      value={globalMemoryText}
                      onChange={e => setGlobalMemoryText(e.target.value)}
                      placeholder="# Global Memory&#10;&#10;- 用户偏好简洁回答，跳过客套礼节。&#10;- 遇到 Python 绘图需求时自动使用 matplotlib 产出图片。&#10;- 常用工作区路径为 /var/minis/workspace。"
                      className="w-full p-4 rounded-2xl bg-white dark:bg-[#141416] border border-[#E5E5EA] dark:border-[#2C2C2E] outline-none font-mono text-xs leading-relaxed text-black dark:text-white resize-none shadow-sm focus:border-[#0A84FF]"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => setGlobalMemoryText("")}
                      className="px-4 py-2 rounded-xl text-xs text-[#FF453A] hover:bg-[#FF453A]/10 transition font-medium"
                    >
                      清空内容
                    </button>
                    <div className="flex items-center gap-2">
                      {globalMemSavedToast && (
                        <span className="text-xs text-[#34C759] font-medium animate-in fade-in flex items-center gap-1">
                          <Check className="w-3.5 h-3.5" /> 已保存至沙箱
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={isSavingGlobalMem}
                        onClick={async () => {
                          setIsSavingGlobalMem(true);
                          try {
                            await invoke("save_global_memory", { content: globalMemoryText });
                            setGlobalMemSavedToast(true);
                            setTimeout(() => setGlobalMemSavedToast(false), 2500);
                          } catch (err) {
                            alert(`保存失败: ${err}`);
                          } finally {
                            setIsSavingGlobalMem(false);
                          }
                        }}
                        className="px-5 py-2.5 rounded-xl bg-[#0A84FF] text-white text-xs font-semibold hover:opacity-90 transition shadow-sm"
                      >
                        {isSavingGlobalMem ? "正在保存..." : "保存全局记忆"}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="p-3.5 bg-black/5 dark:bg-white/5 border border-[#E5E5EA] dark:border-[#2C2C2E] rounded-2xl text-[#8E8E93] leading-relaxed">
                    <div className="font-bold text-xs text-black dark:text-white flex items-center gap-1.5 mb-0.5">
                      <Clock className="w-3.5 h-3.5 text-[#FF9500]" />
                      <span>今日执行记忆流水 (/var/minis/memory/YYYY-MM-DD.md)</span>
                    </div>
                    <div>由 Agent 在调用 <code>memory_write</code> 时自动归档的重要事实、用户偏好与运行结论。</div>
                  </div>

                  <div className="bg-white dark:bg-[#141416] rounded-2xl p-4 border border-[#E5E5EA] dark:border-[#2C2C2E] text-xs font-mono text-[#8E8E93] whitespace-pre-wrap leading-relaxed shadow-sm min-h-[260px] max-h-[460px] overflow-y-auto">
                    {memoryText || "今日暂无新的记忆记录。"}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4 个全新对标原版的设置子视图 */}

      {/* 1. 定时计划任务 (Scheduled Tasks) */}
      {settingsView === "scheduled" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-black dark:text-white">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold">定时计划任务</h2>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* 创建任务卡片 */}
              <div className="p-4 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] space-y-3 shadow-sm">
                <div className="font-bold text-sm">创建新定时任务</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="任务名称 (例如: 每日早报)"
                    value={newTaskName}
                    onChange={e => setNewTaskName(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] outline-none"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="time"
                      value={newTaskTime}
                      onChange={e => setNewTaskTime(e.target.value)}
                      className="px-3 py-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] outline-none font-mono"
                    />
                    <select
                      value={newTaskRepeat}
                      onChange={e => setNewTaskRepeat(e.target.value)}
                      className="px-2.5 py-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] outline-none"
                    >
                      <option value="daily">每天</option>
                      <option value="weekdays">工作日</option>
                      <option value="once">仅一次</option>
                    </select>
                  </div>
                </div>
                <textarea
                  rows={2}
                  placeholder="触发时自动发送给 Agent 的提示词 (例如: 检索今天的科技要闻并总结为 3 条要点)"
                  value={newTaskPrompt}
                  onChange={e => setNewTaskPrompt(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] outline-none resize-none"
                />
                <button
                  onClick={async () => {
                    if (!newTaskName.trim() || !newTaskPrompt.trim()) {
                      alert("请填写任务名称与提示词");
                      return;
                    }
                    try {
                      await invoke("add_task", {
                        task: {
                          id: Math.random().toString(36).slice(2, 10),
                          name: newTaskName.trim(),
                          prompt: newTaskPrompt.trim(),
                          time: newTaskTime,
                          repeat: newTaskRepeat,
                          enabled: true,
                          last_run: null,
                          days: [],
                        }
                      });
                      setNewTaskName("");
                      setNewTaskPrompt("");
                      loadScheduledTasks();
                    } catch (err) {
                      alert(`创建任务失败: ${err}`);
                    }
                  }}
                  className="w-full py-2.5 rounded-xl bg-[#0A84FF] text-white font-semibold hover:opacity-90 transition"
                >
                  添加定时计划
                </button>
              </div>

              {/* 现有任务列表 */}
              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[#8E8E93] uppercase">已配置任务 ({scheduledTasks.length})</div>
                {scheduledTasks.length === 0 ? (
                  <div className="text-center py-8 text-[#8E8E93]">暂无计划任务</div>
                ) : (
                  scheduledTasks.map(task => (
                    <div
                      key={task.id}
                      className="p-3.5 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between gap-3 shadow-sm"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm truncate">{task.name}</span>
                          <span className="font-mono text-xs px-2 py-0.5 rounded-md bg-[#0A84FF]/10 text-[#0A84FF] font-semibold">
                            {task.time}
                          </span>
                          <span className="text-[10px] text-[#8E8E93] capitalize">
                            {task.repeat}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#8E8E93] truncate mt-1">
                          {task.prompt}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={async () => {
                            await invoke("toggle_task", { id: task.id });
                            loadScheduledTasks();
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                            task.enabled ? "bg-[#34C759]/20 text-[#34C759]" : "bg-black/5 dark:bg-white/10 text-[#8E8E93]"
                          }`}
                        >
                          {task.enabled ? "已启用" : "已暂停"}
                        </button>
                        <button
                          onClick={async () => {
                            if (confirm(`确定删除任务 ${task.name} 吗？`)) {
                              await invoke("remove_task", { id: task.id });
                              loadScheduledTasks();
                            }
                          }}
                          className="p-1.5 rounded-lg text-[#FF453A] hover:bg-[#FF453A]/10 transition"
                          title="删除任务"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. 权限与安全管理 (Permissions) */}
      {settingsView === "permissions" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-lg rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-black dark:text-white">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold">系统与沙箱权限</h2>
              </div>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              <div className="bg-white dark:bg-[#242426] rounded-2xl divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E] shadow-sm">
                <div className="p-4 flex items-center justify-between">
                  <div className="pr-4">
                    <div className="font-bold text-sm">Context Offload 自动转储</div>
                    <div className="text-[11px] text-[#8E8E93] mt-0.5">当命令输出超过 15,000 字符时，自动归档至沙箱 /var/minis/offloads/ 避免上下文窗口崩溃</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={permissionConfig.allowOffload}
                    onChange={e => {
                      const next = { ...permissionConfig, allowOffload: e.target.checked };
                      setPermissionConfig(next);
                      localStorage.setItem("openminis_permissions", JSON.stringify(next));
                    }}
                    className="w-5 h-5 accent-[#0A84FF] rounded cursor-pointer"
                  />
                </div>

                <div className="p-4 flex items-center justify-between">
                  <div className="pr-4">
                    <div className="font-bold text-sm">允许 minis-config 程序化改配</div>
                    <div className="text-[11px] text-[#8E8E93] mt-0.5">允许大模型根据需要自主配置提供商模型与环境变量，所有变更受安全审计保护</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={permissionConfig.allowMinisConfig}
                    onChange={e => {
                      const next = { ...permissionConfig, allowMinisConfig: e.target.checked };
                      setPermissionConfig(next);
                      localStorage.setItem("openminis_permissions", JSON.stringify(next));
                    }}
                    className="w-5 h-5 accent-[#0A84FF] rounded cursor-pointer"
                  />
                </div>

                <div className="p-4 flex items-center justify-between">
                  <div className="pr-4">
                    <div className="font-bold text-sm">宿主磁盘零泄漏隔离保护</div>
                    <div className="text-[11px] text-[#8E8E93] mt-0.5">沙箱屏蔽 /mnt 默认全盘挂载，Agent 仅可读写你显式指定的挂载目录</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={permissionConfig.isolateHostDrives}
                    onChange={e => {
                      const next = { ...permissionConfig, isolateHostDrives: e.target.checked };
                      setPermissionConfig(next);
                      localStorage.setItem("openminis_permissions", JSON.stringify(next));
                    }}
                    className="w-5 h-5 accent-[#0A84FF] rounded cursor-pointer"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. 后台与系统运行策略 (Background) */}
      {settingsView === "background" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-lg rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-black dark:text-white">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold">后台与系统运行策略</h2>
              </div>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto text-xs">
              <div className="bg-white dark:bg-[#242426] rounded-2xl divide-y divide-[#E5E5EA] dark:divide-[#2C2C2E] border border-[#E5E5EA] dark:border-[#2C2C2E] shadow-sm">
                <div className="p-4 flex items-center justify-between">
                  <div className="pr-4">
                    <div className="font-bold text-sm">关闭窗口时最小化到系统托盘</div>
                    <div className="text-[11px] text-[#8E8E93] mt-0.5">点击右上角关闭时不杀死进程，保证后台任务持续执行</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={backgroundConfig.minimizeToTray}
                    onChange={e => {
                      const next = { ...backgroundConfig, minimizeToTray: e.target.checked };
                      setBackgroundConfig(next);
                      localStorage.setItem("openminis_background", JSON.stringify(next));
                    }}
                    className="w-5 h-5 accent-[#0A84FF] rounded cursor-pointer"
                  />
                </div>

                <div className="p-4 flex items-center justify-between">
                  <div className="pr-4">
                    <div className="font-bold text-sm">保持 WSL2 沙箱常驻热运行</div>
                    <div className="text-[11px] text-[#8E8E93] mt-0.5">防止宿主系统自动冻结 Alpine 实例，保证命令行工具调用秒级唤醒</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={backgroundConfig.keepSandboxHot}
                    onChange={e => {
                      const next = { ...backgroundConfig, keepSandboxHot: e.target.checked };
                      setBackgroundConfig(next);
                      localStorage.setItem("openminis_background", JSON.stringify(next));
                    }}
                    className="w-5 h-5 accent-[#0A84FF] rounded cursor-pointer"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. 沙箱共享文件夹导航 (Shared Folders) */}
      {settingsView === "shared_folders" && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-50 p-4">
          <div className="bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-[#E5E5EA] dark:border-[#2C2C2E] w-full max-w-xl rounded-[28px] shadow-2xl flex flex-col max-h-[85vh] overflow-hidden text-black dark:text-white">
            <div className="px-6 py-4 border-b border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between bg-white dark:bg-[#1C1C1E]">
              <div className="flex items-center gap-3">
                <button onClick={() => setSettingsView("root")} className="text-black dark:text-white">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <h2 className="text-lg font-bold">沙箱共享文件夹</h2>
              </div>
            </div>

            <div className="p-5 space-y-3 overflow-y-auto text-xs">
              {[
                { name: "工作区目录 (Workspace)", path: "workspace", desc: "Agent 工作脚本、生成代码与处理中的文件 (/var/minis/workspace)", color: "text-[#0A84FF]" },
                { name: "媒体与快照 (Attachments)", path: "attachments", desc: "生成的图像、音频、图表与网页截屏快照 (/var/minis/attachments)", color: "text-[#AF52DE]" },
                { name: "长效共享存储 (Shared)", path: "shared", desc: "跨会话持久保留的研究报告与大型数据集 (/var/minis/shared)", color: "text-[#34C759]" },
                { name: "上下文转储 (Offloads)", path: "offloads", desc: "超大终端输出与大型执行日志缓存 (/var/minis/offloads)", color: "text-[#FF9500]" },
                { name: "记忆知识库 (Memory)", path: "memory", desc: "持久化记忆流与全局设定文件 (/var/minis/memory)", color: "text-[#FFCC00]" },
                { name: "主存储挂载 (Minis Root)", path: "mounts/Minis", desc: "非系统盘宿主映射主工作空间 (/var/minis/mounts/Minis)", color: "text-[#32ADE6]" },
              ].map(folder => (
                <div
                  key={folder.path}
                  className="p-3.5 bg-white dark:bg-[#242426] rounded-2xl border border-[#E5E5EA] dark:border-[#2C2C2E] flex items-center justify-between shadow-sm"
                >
                  <div className="pr-3">
                    <div className={`font-bold text-sm ${folder.color}`}>{folder.name}</div>
                    <div className="text-[11px] text-[#8E8E93] mt-0.5 font-mono">{folder.desc}</div>
                  </div>
                  <button
                    onClick={() => invoke("open_sandbox_dir", { subpath: folder.path })}
                    className="px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 text-xs font-semibold transition shrink-0"
                  >
                    在 Explorer 打开
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {/* UnifiedModelPicker 根模态层 (1:1 官方设计 + ⚡ 测活) */}
      {showModelPicker && (
        <UnifiedModelPicker
          providers={providers}
          modelGroupsState={modelGroupsState}
          activeModel={activeModel}
          activeProviderId={activeProviderId}
          thinkingLevel={thinkingLevel}
          onSelectModel={(pId, m) => {
            setActiveProviderId(pId);
            setActiveModel(m);
            setShowModelPicker(false);
          }}
          onSelectGroup={group => {
            setActiveModel(group.name);
            if (group.fallback_models.length > 0) {
              const firstM = group.fallback_models[0];
              const owner = providers.find(p => p.models.includes(firstM));
              if (owner) setActiveProviderId(owner.id);
            }
            setShowModelPicker(false);
          }}
          onSetThinkingLevel={lvl => setThinkingLevel(lvl)}
          onOpenGroupManager={() => {
            setShowModelPicker(false);
            setSettingsView("model_groups");
          }}
          onOpenProviderManager={() => {
            setShowModelPicker(false);
            setSettingsView("providers");
          }}
          onClose={() => setShowModelPicker(false)}
        />
      )}

      {/* 1:1 原版消息右键 / 长按上下文菜单 (Apple HIG 毛玻璃极客质感) */}
      {messageContextMenu && (
        <div
          className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] animate-in fade-in duration-100"
          onClick={() => setMessageContextMenu(null)}
        >
          <div
            style={{
              top: Math.min(messageContextMenu.y, window.innerHeight - 320),
              left: Math.min(messageContextMenu.x, window.innerWidth - 240),
            }}
            className="fixed w-56 bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-2xl border border-black/10 dark:border-white/12 rounded-[22px] shadow-2xl p-1.5 z-50 text-xs select-none space-y-0.5 text-black dark:text-white"
            onClick={e => e.stopPropagation()}
          >
            {messageContextMenu.turn.role === "user" ? (
              <>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(messageContextMenu.turn.content);
                    setMessageContextMenu(null);
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>复制问题全文</span>
                  <Copy className="w-3.5 h-3.5 text-[#0A84FF]" />
                </button>
                <button
                  onClick={() => handleEditUserTurn(messageContextMenu.turnIndex, messageContextMenu.turn)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>编辑此问题</span>
                  <Edit3 className="w-3.5 h-3.5 text-[#FF9F0A]" />
                </button>
                <button
                  onClick={() => handleRetryFromUserTurn(messageContextMenu.turnIndex, messageContextMenu.turn)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>重试本轮发送</span>
                  <RotateCcw className="w-3.5 h-3.5 text-[#34C759]" />
                </button>
                <button
                  onClick={() => handleForkFromTurn(messageContextMenu.turnIndex, messageContextMenu.turn)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>从此处分叉新会话</span>
                  <GitFork className="w-3.5 h-3.5 text-[#AF52DE]" />
                </button>
                <div className="my-1 border-t border-black/5 dark:border-white/10" />
                <button
                  onClick={() => {
                    setMessageContextMenu(null);
                    handleCompactMessages();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>压缩此条以上历史</span>
                  <Layers className="w-3.5 h-3.5 text-[#FF9500]" />
                </button>
                <div className="my-1 border-t border-black/5 dark:border-white/10" />
                <button
                  onClick={() => {
                    if (confirm("确定要截断删除此消息及后续所有问答吗？此操作不可撤销。")) {
                      handleDeleteFromTurn(messageContextMenu.turnIndex, messageContextMenu.turn);
                    }
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#FF453A]/15 text-[#FF453A] transition flex items-center justify-between font-medium"
                >
                  <span>从此处截断删除</span>
                  <Trash2 className="w-3.5 h-3.5 text-[#FF453A]" />
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(messageContextMenu.turn.content);
                    setMessageContextMenu(null);
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>复制回答全文</span>
                  <Copy className="w-3.5 h-3.5 text-[#0A84FF]" />
                </button>
                {messageContextMenu.turn.toolSteps.length > 0 && (
                  <button
                    onClick={() => {
                      const info = messageContextMenu.turn.toolSteps.map(t => `${t.label}\n${t.detail}`).join("\n\n---\n\n");
                      navigator.clipboard.writeText(info);
                      setMessageContextMenu(null);
                    }}
                    className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                  >
                    <span>拷贝工具调用信息</span>
                    <Terminal className="w-3.5 h-3.5 text-[#34C759]" />
                  </button>
                )}
                <button
                  onClick={() => handleRetryFromUserTurn(Math.max(0, messageContextMenu.turnIndex - 1), messageContextMenu.turn)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>重新生成此回答</span>
                  <RotateCcw className="w-3.5 h-3.5 text-[#FF9F0A]" />
                </button>
                <button
                  onClick={() => handleForkFromTurn(messageContextMenu.turnIndex, messageContextMenu.turn)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>从此处分叉新会话</span>
                  <GitFork className="w-3.5 h-3.5 text-[#AF52DE]" />
                </button>
                <div className="my-1 border-t border-black/5 dark:border-white/10" />
                <button
                  onClick={() => {
                    setMessageContextMenu(null);
                    handleCompactMessages();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
                >
                  <span>压缩此条以上历史</span>
                  <Layers className="w-3.5 h-3.5 text-[#FF9500]" />
                </button>
                <div className="my-1 border-t border-black/5 dark:border-white/10" />
                <button
                  onClick={() => {
                    if (confirm("确定要截断删除此回答及后续所有问答吗？此操作不可撤销。")) {
                      handleDeleteFromTurn(messageContextMenu.turnIndex, messageContextMenu.turn);
                    }
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#FF453A]/15 text-[#FF453A] transition flex items-center justify-between font-medium"
                >
                  <span>从此处截断删除</span>
                  <Trash2 className="w-3.5 h-3.5 text-[#FF453A]" />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 1:1 原版侧边栏会话行右键上下文菜单 (Apple HIG 规范) */}
      {contextMenu && (
        <div
          className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[2px] animate-in fade-in duration-100"
          onClick={() => setContextMenu(null)}
        >
          <div
            style={{
              top: Math.min(contextMenu.y, window.innerHeight - 300),
              left: Math.min(contextMenu.x, window.innerWidth - 230),
            }}
            className="fixed w-52 bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-2xl border border-black/10 dark:border-white/12 rounded-[22px] shadow-2xl p-1.5 z-50 text-xs select-none space-y-0.5 text-black dark:text-white"
            onClick={e => e.stopPropagation()}
          >
            <button
              onClick={() => handleRegenerateSessionTitle(contextMenu.session)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#AF52DE]/10 transition flex items-center justify-between font-semibold text-[#AF52DE]"
              title="根据首轮对话智能生成精炼标题"
            >
              <span>✨ 智能总结标题</span>
              <Sparkles className="w-3.5 h-3.5 text-[#AF52DE]" />
            </button>
            <div className="my-1 border-t border-black/5 dark:border-white/10" />
            <button
              onClick={() => togglePinSession(contextMenu.session.id)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
            >
              <span>{pinnedSessionIds.includes(contextMenu.session.id) ? "取消置顶" : "置顶会话"}</span>
              <Pin className="w-3.5 h-3.5 text-[#FF9F0A]" />
            </button>
            <button
              onClick={() => startRenameSession(contextMenu.session)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
            >
              <span>重命名标题</span>
              <Edit3 className="w-3.5 h-3.5 text-[#0A84FF]" />
            </button>
            <button
              onClick={() => handleDuplicateSession(contextMenu.session)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
            >
              <span>克隆会话副本 (Duplicate)</span>
              <Copy className="w-3.5 h-3.5 text-[#30B0C7]" />
            </button>
            <button
              onClick={() => handleCompactSession(contextMenu.session.id)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
            >
              <span>压缩历史上下文</span>
              <Layers className="w-3.5 h-3.5 text-[#FF9500]" />
            </button>
            <button
              onClick={() => handleExportSession(contextMenu.session)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/10 transition flex items-center justify-between font-medium"
            >
              <span>导出 Markdown 文档</span>
              <Download className="w-3.5 h-3.5 text-[#34C759]" />
            </button>
            <div className="my-1 border-t border-black/5 dark:border-white/10" />
            <button
              onClick={() => handleDeleteSession(contextMenu.session.id)}
              className="w-full text-left px-3 py-2 rounded-xl hover:bg-[#FF453A]/15 text-[#FF453A] transition flex items-center justify-between font-medium"
            >
              <span>删除会话</span>
              <Trash2 className="w-3.5 h-3.5 text-[#FF453A]" />
            </button>
          </div>
        </div>
      )}

      {/* 沙箱重启进度 Toast */}
      {sandboxRestartToast && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-50 bg-black/85 backdrop-blur-md text-white px-5 py-3 rounded-2xl shadow-2xl border border-white/10 flex items-center gap-3 text-xs animate-in fade-in slide-in-from-top-4 duration-200">
          <RefreshCw className="w-4 h-4 animate-spin text-[#0A84FF]" />
          <span className="font-semibold">{sandboxRestartToast}</span>
        </div>
      )}
    </div>
  );
}