import { useCallback } from 'react';
import { useI18n } from '@/i18n';
import { collabMessages } from '@/i18n/modules/collab';
import { collabFileName } from '@shared/collabContracts';
import { CollabApiError } from '@/services/collabClient';

export type CollabTranslate = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;

/**
 * Translate a collab.* key. Prefers the global i18n table (once i18n/index.ts
 * spreads collabMessages) and falls back to the module's own table so the
 * workspace also renders correctly when used standalone.
 */
export function useCollabT(): CollabTranslate {
  const { t, locale } = useI18n();
  return useCallback<CollabTranslate>(
    (key, vars, fallback) => {
      const global = t(key, vars, '');
      if (global) return global;
      const entry = collabMessages[key];
      if (entry) {
        let text = entry[locale] ?? entry.zh;
        if (vars) {
          for (const [name, value] of Object.entries(vars)) text = text.replaceAll('{' + name + '}', String(value));
        }
        return text;
      }
      return fallback ?? key;
    },
    [t, locale],
  );
}

export function collabErrorMessage(t: CollabTranslate, error: unknown): string {
  if (error instanceof CollabApiError) {
    const key = 'collab.err.' + error.code;
    const mapped = t(key, { message: error.message }, '');
    if (mapped) return mapped;
    if (error.code.startsWith('http-')) {
      const httpMapped = t('collab.err.' + error.code, undefined, '');
      if (httpMapped) return httpMapped;
    }
    if (error.message) return error.status ? error.message + ' (' + error.status + ')' : error.message;
    return t('collab.err.generic', { message: String(error.status || '') });
  }
  if (error instanceof Error) return error.message || t('collab.err.unknown');
  return t('collab.err.unknown');
}

export function formatDateTime(iso: string | null | undefined, locale: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function formatClock(iso: string | null | undefined, locale: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '';
  if (ms < 1000) return Math.round(ms) + ' ms';
  return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s';
}

export function avatarInitials(name: string): string {
  const value = String(name || '').trim();
  if (!value) return '?';
  if (/^[\u2E80-\u9FFF\uF900-\uFAFF]/.test(value)) return value.slice(0, 2);
  const parts = value.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return value.slice(0, 2).toUpperCase();
}

export function basename(path: string): string {
  return collabFileName(path) || path;
}

/** Pick a Monaco language id based on the file extension (registered in monacoSetup). */
export function collabLanguageForPath(path: string): string {
  const lower = String(path || '').toLowerCase();
  if (lower.endsWith('.bib')) return 'bibtex';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.tex') || lower.endsWith('.sty') || lower.endsWith('.cls') || lower.endsWith('.tikz')) return 'eastex-latex';
  return 'plaintext';
}

export function isImageFile(path?: string | null, mime?: string | null): boolean {
  const m = String(mime || '').toLowerCase();
  if (m.startsWith('image/')) return true;
  const lower = String(path || '').toLowerCase();
  return /\.(png|jpe?g|gif|webp|svg)$/.test(lower);
}

export function isPdfFile(path?: string | null, mime?: string | null): boolean {
  if (String(mime || '').toLowerCase() === 'application/pdf') return true;
  return String(path || '').toLowerCase().endsWith('.pdf');
}

export function fileSizeLabel(bytes: number | null | undefined): string {
  const value = Number(bytes || 0);
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10240 ? 1 : 0) + ' KB';
  return (value / 1024 / 1024).toFixed(2) + ' MB';
}

/** Best-effort clipboard write with a legacy execCommand fallback. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.left = '-1000px';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/** Trigger a browser download for a Blob; revokes the object URL afterwards. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || 'download';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function downloadTextFile(text: string, filename: string): void {
  downloadBlob(new Blob([text], { type: 'text/plain;charset=utf-8' }), filename);
}

export function sanitizeDownloadName(name: string, fallback = 'eastex'): string {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim();
  return cleaned || fallback;
}

/** Read a File into base64 (without the data: prefix). */
export async function fileToBase64(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function normalizeHexColor(value: unknown, fallback: string): string {
  const text = String(value || '').trim();
  if (/^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(text) || /^#[0-9a-fA-F]{8}$/.test(text)) return text;
  return fallback;
}

export function hexToRgba(hex: string, alpha: number): string {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (h.length === 8) h = h.slice(0, 6);
  if (h.length !== 6) return 'rgba(110,168,255,' + alpha + ')';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}

/** Quote a string as a CSS string literal (for generated ::after labels). */
export function cssQuoted(value: string): string {
  return '"' + String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').replace(/</g, '\\3c ').replace(/>/g, '\\3e ') + '"';
}

export function isAbortError(error: unknown): boolean {
  return Boolean(error) && (error as { name?: string }).name === 'AbortError';
}

export function truncate(text: string, max: number): string {
  const value = String(text || '');
  if (value.length <= max) return value;
  return value.slice(0, Math.max(0, max - 1)) + '…';
}

/** Deduplicate presence connections by user id, keeping the most recent entry per user. */
export function dedupePresence<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = item.id;
    const existing = map.get(key);
    map.set(key, existing ? { ...existing, ...item } : item);
  }
  return Array.from(map.values());
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}
