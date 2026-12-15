/**
 * EasyTex V0.3 — source diff helpers for the "view source diff" modal.
 *
 * Uses jsdiff (`createTwoFilesPatch` + `diffLines`) over `previewPatchedFiles`
 * from visualService, which mirrors the server's patch range rules.
 */
import { createTwoFilesPatch, diffLines } from 'diff';
import { previewPatchedFiles } from '@/services/visualService';
import type { SourceDiffFile, SourcePatch } from '@shared/visualContracts';

export interface BuiltDiffs {
  files: SourceDiffFile[];
  additions: number;
  deletions: number;
  summary: string;
}

function countLines(value: string): number {
  if (!value) return 0;
  const trimmed = value.endsWith('\n') ? value.slice(0, -1) : value;
  if (!trimmed) return 0;
  return trimmed.split('\n').length;
}

/** Build a unified diff (with +/- line counts) for one file. */
export function buildFileDiff(file: string, before: string, after: string): SourceDiffFile {
  if (before === after) return { file, diff: '', additions: 0, deletions: 0 };
  const diff = createTwoFilesPatch(
    'a/' + file,
    'b/' + file,
    before,
    after,
    'before',
    'after',
    { context: 3 },
  );
  let additions = 0;
  let deletions = 0;
  for (const part of diffLines(before, after)) {
    if (part.added) additions += countLines(part.value);
    else if (part.removed) deletions += countLines(part.value);
  }
  return { file, diff, additions, deletions };
}

/**
 * Build per-file unified diffs for candidate patches. Throws when a patch does
 * not match the base sources (callers show the message instead of a diff).
 */
export function buildSourceDiffs(
  baseFiles: { path: string; content: string }[],
  patches: SourcePatch[],
): BuiltDiffs {
  if (!patches || patches.length === 0) {
    return { files: [], additions: 0, deletions: 0, summary: '' };
  }
  const previews = previewPatchedFiles(baseFiles, patches);
  const files: SourceDiffFile[] = [];
  let additions = 0;
  let deletions = 0;
  for (const preview of previews) {
    const built = buildFileDiff(preview.file, preview.before, preview.after);
    if (built.additions === 0 && built.deletions === 0 && !built.diff) continue;
    files.push(built);
    additions += built.additions;
    deletions += built.deletions;
  }
  return { files, additions, deletions, summary: previews.length + ' file(s) changed' };
}

export interface ParsedDiffLine {
  kind: 'add' | 'del' | 'context' | 'hunk' | 'header';
  text: string;
}

/** Split a unified diff into typed lines for colorized rendering. */
export function parseUnifiedDiff(diff: string): ParsedDiffLine[] {
  const lines: ParsedDiffLine[] = [];
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++') || raw.startsWith('---')) lines.push({ kind: 'header', text: raw });
    else if (raw.startsWith('@@')) lines.push({ kind: 'hunk', text: raw });
    else if (raw.startsWith('+')) lines.push({ kind: 'add', text: raw });
    else if (raw.startsWith('-')) lines.push({ kind: 'del', text: raw });
    else lines.push({ kind: 'context', text: raw });
  }
  while (lines.length > 0 && lines[lines.length - 1].text === '') lines.pop();
  return lines;
}
