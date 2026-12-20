/**
 * Pure target-resolution helpers for the editor's floating Chinese live
 * translation card. Kept separate from React so cursor/selection edge cases
 * can be unit tested.
 */
import { extractParagraphs } from './textTools';

export const LIVE_TRANSLATION_MAX_CHARS = 1600;

export interface LiveTranslationSelection {
  start: number;
  end: number;
  text: string;
}

export interface LiveTranslationCursor {
  line: number;
  column: number;
}

export interface LiveTranslationTarget {
  kind: 'selection' | 'paragraph';
  start: number;
  end: number;
  text: string;
  line: number;
}

export type LiveTranslationSkipReason = 'no-text' | 'chinese' | 'too-long';

export interface LiveTranslationTargetResult {
  target: LiveTranslationTarget | null;
  reason: LiveTranslationSkipReason | null;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function lineAtOffset(content: string, offset: number): number {
  let line = 1;
  const limit = clampNumber(offset, 0, content.length);
  for (let i = 0; i < limit; i += 1) if (content[i] === '\n') line += 1;
  return line;
}

function offsetAtCursor(content: string, cursor: LiveTranslationCursor | null | undefined): number {
  const lines = content.split('\n');
  const line = clampNumber(Math.floor(cursor?.line ?? 1), 1, Math.max(1, lines.length));
  let offset = 0;
  for (let i = 0; i < line - 1; i += 1) offset += lines[i].length + 1;
  return offset + clampNumber(Math.floor(cursor?.column ?? 1) - 1, 0, lines[line - 1]?.length ?? 0);
}

/** Fallback block finder for prose that extractParagraphs skips (e.g. heading + prose). */
function blockAtOffset(content: string, offset: number): { start: number; end: number } | null {
  const startBreak = content.lastIndexOf('\n\n', Math.max(0, offset - 1));
  let start = startBreak >= 0 ? startBreak + 2 : 0;
  let end = content.indexOf('\n\n', offset);
  if (end < 0) end = content.length;
  while (start < end && /\s/.test(content[start])) start += 1;
  while (end > start && /\s/.test(content[end - 1])) end -= 1;
  return end > start ? { start, end } : null;
}

function isMostlyChinese(text: string): boolean {
  const cjk = (text.match(/[\u3400-\u9fff]/g) ?? []).length;
  const latinWords = (text.match(/[A-Za-z]{2,}/g) ?? []).length;
  return cjk >= 8 && cjk > latinWords * 2;
}

/**
 * Pick the current non-empty selection first; otherwise the prose paragraph
 * containing the cursor. Whitespace around the target is removed from the
 * request text (and the range is adjusted) so the model never sees padding.
 */
export function resolveLiveTranslationTarget(
  content: string,
  selection: LiveTranslationSelection | null | undefined,
  cursor: LiveTranslationCursor | null | undefined,
): LiveTranslationTargetResult {
  const source = typeof content === 'string' ? content : '';
  if (!source.trim()) return { target: null, reason: 'no-text' };

  let start = -1;
  let end = -1;
  let kind: 'selection' | 'paragraph' = 'paragraph';

  if (
    selection &&
    Number.isFinite(selection.start) &&
    Number.isFinite(selection.end) &&
    selection.end > selection.start
  ) {
    const s = clampNumber(Math.floor(selection.start), 0, source.length);
    const e = clampNumber(Math.floor(selection.end), 0, source.length);
    if (e > s && source.slice(s, e).trim()) {
      start = s;
      end = e;
      kind = 'selection';
    }
  }

  if (start < 0) {
    const paragraphs = extractParagraphs(source, 200);
    const offset = offsetAtCursor(source, cursor);
    const currentLine = lineAtOffset(source, offset);
    const paragraph =
      paragraphs.find((item) => offset >= item.start && offset <= item.end) ??
      paragraphs.find(
        (item) => item.line <= currentLine && currentLine <= item.line + item.text.split('\n').length - 1,
      ) ??
      null;
    if (paragraph) {
      start = paragraph.start;
      end = paragraph.end;
    } else {
      const block = blockAtOffset(source, offset);
      if (block) {
        start = block.start;
        end = block.end;
      }
    }
  }

  if (start < 0 || end <= start) return { target: null, reason: 'no-text' };

  while (start < end && /\s/.test(source[start])) start += 1;
  while (end > start && /\s/.test(source[end - 1])) end -= 1;
  const text = source.slice(start, end);
  if (!text.trim()) return { target: null, reason: 'no-text' };
  if (isMostlyChinese(text)) return { target: null, reason: 'chinese' };
  if (text.length > LIVE_TRANSLATION_MAX_CHARS) return { target: null, reason: 'too-long' };

  return {
    target: { kind, start, end, text, line: lineAtOffset(source, start) },
    reason: null,
  };
}
