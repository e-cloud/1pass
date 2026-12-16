/** 扩展页面的文件下载与读取辅助（只用 Blob/anchor 与 File.text，不引入下载权限）。 */
export function downloadText(filename: string, text: string, mime = "application/json"): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/** 读取用户选择的文件文本；超过上限的文件在读取前直接拒绝，避免无谓占用内存。 */
export async function readTextFile(file: File, maxBytes: number): Promise<string> {
  if (file.size > maxBytes) {
    throw new Error(`文件超过 ${maxBytes} 字节上限`);
  }
  return await file.text();
}

/** 文件名清理：站点标识等不可信文本不直接作为下载文件名。 */
export function safeFileSegment(text: string, fallback: string): string {
  const cleaned = text.replace(/[^a-z0-9.-]+/gi, "_").replace(/^_+|_+$/g, "");
  return cleaned || fallback;
}
