/**
 * 主密码的会话内暂存。
 * 默认只放内存（刷新即失效）；用户显式开启“本标签页记住”时才写入 sessionStorage，
 * 永不写入 localStorage / IndexedDB / 任何导出文件。
 */
const SESSION_KEY = "onepass.v1.session.master";

let inMemory = "";

export function setMasterPassword(value: string, rememberInSession: boolean): void {
  inMemory = value;
  try {
    if (rememberInSession) sessionStorage.setItem(SESSION_KEY, value);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // 隐私模式下 sessionStorage 不可用：静默降级为仅内存。
  }
}

export function getMasterPassword(): string {
  if (inMemory) return inMemory;
  try {
    return sessionStorage.getItem(SESSION_KEY) ?? "";
  } catch {
    return "";
  }
}

export function hasMasterPassword(): boolean {
  return getMasterPassword().length > 0;
}

export function clearMasterPassword(): void {
  inMemory = "";
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
}
