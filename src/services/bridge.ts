import { mockPtyBridge, type PtyBridge } from './ptyBridge';
import { tauriPtyBridge, type ExtendedTauriPtyBridge } from './ptyBridge.tauri';

/** 是否运行在 Tauri v2 桌面 WebView 中（而非普通浏览器预览） */
export const isTauriRuntime =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export { tauriPtyBridge };
export type { ExtendedTauriPtyBridge };

/**
 * 运行时桥接：
 * - Tauri 桌面端：真实 Rust PTY 后端（xterm.js 原始字节流）
 * - 浏览器预览：MockPtyBridge（逐行模拟 UI）
 */
export const ptyBridge: PtyBridge = isTauriRuntime ? tauriPtyBridge : mockPtyBridge;

/** 桌面端支持 xterm.js 原始字节终端渲染 */
export const supportsRawTerminal = isTauriRuntime;
