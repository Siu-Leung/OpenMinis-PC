import React from "react";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  File,
  FileCode2,
  FileImage,
  FileText,
  Film,
  Loader2,
  Music,
  X,
} from "lucide-react";

export type AttachmentCardKind =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "archive"
  | "binary";

export type AttachmentCardStatus = "loading" | "ready" | "failed";

export interface AttachmentCardData {
  id?: string;
  name: string;
  sandboxPath?: string;
  minisUrl?: string;
  mimeType?: string;
  kind?: AttachmentCardKind;
  sizeBytes?: number;
  sizeStr?: string;
  previewDataUrl?: string;
  status?: AttachmentCardStatus;
  error?: string;
}

interface AttachmentCardProps {
  attachment: AttachmentCardData;
  compact?: boolean;
  onRemove?: () => void;
  onClick?: () => void;
}

function kindForAttachment(attachment: AttachmentCardData): AttachmentCardKind {
  if (attachment.kind) return attachment.kind;
  const mime = (attachment.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  const ext = attachment.name.toLowerCase().split(".").pop() || "";
  if (["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz"].includes(ext)) return "archive";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "tif", "tiff"].includes(ext)) return "image";
  if (["mp4", "m4v", "mov", "webm", "avi", "mkv"].includes(ext)) return "video";
  if (["mp3", "wav", "m4a", "ogg", "flac", "aac"].includes(ext)) return "audio";
  if (["txt", "md", "csv", "json", "xml", "yaml", "yml", "toml", "ini", "rs", "py", "js", "ts", "tsx", "jsx", "java", "kt", "swift", "c", "cc", "cpp", "h", "hpp", "go", "sh", "sql", "html", "css", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx"].includes(ext)) return "document";
  return "binary";
}

function iconForKind(kind: AttachmentCardKind, name: string) {
  const ext = name.toLowerCase().split(".").pop() || "";
  if (kind === "image") return FileImage;
  if (kind === "video") return Film;
  if (kind === "audio") return Music;
  if (kind === "archive") return Archive;
  if (["rs", "py", "js", "ts", "tsx", "jsx", "java", "kt", "swift", "c", "cc", "cpp", "h", "hpp", "go", "sh", "sql", "html", "css"].includes(ext)) return FileCode2;
  if (kind === "document") return FileText;
  return File;
}

function kindLabel(kind: AttachmentCardKind): string {
  switch (kind) {
    case "image": return "图片";
    case "video": return "视频";
    case "audio": return "音频";
    case "archive": return "压缩包";
    case "document": return "文档";
    default: return "文件";
  }
}

export function AttachmentCard({ attachment, compact = false, onRemove, onClick }: AttachmentCardProps) {
  const kind = kindForAttachment(attachment);
  const Icon = iconForKind(kind, attachment.name);
  const status = attachment.status || "ready";
  const size = attachment.sizeStr || (attachment.sizeBytes !== undefined ? `${attachment.sizeBytes} B` : "");
  const hasPreview = kind === "image" && !!attachment.previewDataUrl;

  return (
    <div
      className={`relative group flex items-center gap-2 border border-[#E5E5EA] dark:border-[#2C2C2E] bg-white/80 dark:bg-[#1C1C1E] ${compact ? "p-1.5 rounded-xl" : "p-2 rounded-xl min-w-[190px] max-w-[280px]"} ${onClick ? "cursor-pointer hover:border-[#0A84FF]/60" : ""} transition`}
      title={attachment.sandboxPath || attachment.name}
      onClick={onClick}
    >
      <div className={`${compact ? "w-10 h-10" : "w-11 h-11"} rounded-lg bg-[#F2F2F7] dark:bg-[#2C2C2E] flex items-center justify-center shrink-0 overflow-hidden`}>
        {hasPreview ? (
          <img src={attachment.previewDataUrl} alt={attachment.name} className="w-full h-full object-cover" />
        ) : status === "loading" ? (
          <Loader2 className="w-5 h-5 text-[#0A84FF] animate-spin" />
        ) : status === "failed" ? (
          <AlertCircle className="w-5 h-5 text-[#FF453A]" />
        ) : (
          <Icon className={`w-5 h-5 ${kind === "archive" ? "text-[#FF9500]" : kind === "image" ? "text-[#32ADE6]" : "text-[#8E8E93]"}`} />
        )}
      </div>
      <div className="min-w-0 flex-1 pr-2">
        <div className="truncate text-[11px] text-black dark:text-white font-semibold">{attachment.name}</div>
        <div className="flex items-center gap-1.5 text-[10px] text-[#8E8E93] mt-0.5">
          <span>{kindLabel(kind)}</span>
          {size && <span>· {size}</span>}
        </div>
        {status === "loading" && <div className="text-[10px] text-[#0A84FF] mt-0.5">正在放入沙箱...</div>}
        {status === "failed" && <div className="text-[10px] text-[#FF453A] mt-0.5 truncate">{attachment.error || "导入失败"}</div>}
        {status === "ready" && attachment.sandboxPath && !compact && (
          <div className="text-[9px] text-[#8E8E93] font-mono truncate mt-0.5">{attachment.sandboxPath}</div>
        )}
      </div>
      {status === "ready" && !compact && <CheckCircle2 className="w-3.5 h-3.5 text-[#34C759] shrink-0" />}
      {onRemove && (
        <button
          type="button"
          onClick={event => { event.stopPropagation(); onRemove(); }}
          className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-[#2C2C2E] hover:bg-[#FF453A] rounded-full flex items-center justify-center text-white transition"
          title="移除附件"
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </div>
  );
}

export { kindForAttachment };
