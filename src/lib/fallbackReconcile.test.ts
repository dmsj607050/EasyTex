import { describe, expect, it } from 'vitest';
import {
  buildConflictPath,
  createFallbackReconcileSummary,
  diskUntouchedSince,
  fallbackConflictDir,
  fallbackContentForWrite,
  fallbackFilesEqual,
  formatReconcileStamp,
  isFallbackReconcileNotable,
  planFallbackReconcile,
  type FallbackFileInput,
  type DiskFileInput,
} from './fallbackReconcile';

const START = '2026-12-15T10:00:00.000Z';
const NOW = '2026-12-15T11:00:00.000Z';

function browserFile(path: string, content: string, extra?: Partial<FallbackFileInput>): FallbackFileInput {
  return { path, text: content, updatedAt: '2026-12-15T10:30:00.000Z', ...extra };
}
function binaryBrowserFile(path: string, base64: string, extra?: Partial<FallbackFileInput>): FallbackFileInput {
  return { path, base64, updatedAt: '2026-12-15T10:30:00.000Z', ...extra };
}
function diskFile(path: string, content: string, updatedAt = '2026-12-15T09:00:00.000Z'): DiskFileInput {
  return { path, text: content, updatedAt };
}
function binaryDiskFile(path: string, base64: string, updatedAt = '2026-12-15T09:00:00.000Z'): DiskFileInput {
  return { path, base64, updatedAt };
}

function plan(overrides: Partial<Parameters<typeof planFallbackReconcile>[0]> = {}) {
  return planFallbackReconcile({
    projectId: 'proj-test',
    browserFiles: [],
    diskFiles: [],
    fallbackStartedAt: START,
    fallbackSessionId: 'sess1',
    now: NOW,
    ...overrides,
  });
}

describe('diskUntouchedSince', () => {
  it('accepts disk mtimes at or before the fallback start (+ slack)', () => {
    expect(diskUntouchedSince('2026-12-15T09:59:00.000Z', START)).toBe(true);
    expect(diskUntouchedSince('2026-12-15T10:00:00.000Z', START)).toBe(true);
    expect(diskUntouchedSince('2026-12-15T10:00:01.000Z', START)).toBe(true);
    expect(diskUntouchedSince('2026-12-15T10:00:01.500Z', START)).toBe(true);
  });
  it('rejects disk mtimes after the slack window, missing or invalid timestamps', () => {
    expect(diskUntouchedSince('2026-12-15T10:00:02.000Z', START)).toBe(false);
    expect(diskUntouchedSince('2026-12-15T10:30:00.000Z', START)).toBe(false);
    expect(diskUntouchedSince(undefined, START)).toBe(false);
    expect(diskUntouchedSince('not-a-date', START)).toBe(false);
    expect(diskUntouchedSince('2026-12-15T09:00:00.000Z', null)).toBe(false);
  });
  it('honours a custom slack', () => {
    expect(diskUntouchedSince('2026-12-15T10:00:05.000Z', START, 5000)).toBe(true);
    expect(diskUntouchedSince('2026-12-15T10:00:05.000Z', START, 1000)).toBe(false);
  });
});

describe('fallbackFilesEqual', () => {
  it('compares text exactly and binary base64 normalized', () => {
    expect(fallbackFilesEqual({ text: 'same' }, { text: 'same' }, 'tex')).toBe(true);
    expect(fallbackFilesEqual({ text: 'a' }, { text: 'b' }, 'tex')).toBe(false);
    expect(fallbackFilesEqual({ text: 'a' }, { base64: 'YQ==' }, 'tex')).toBe(false);
    expect(fallbackFilesEqual({ base64: 'YQ==' }, { base64: 'YQ==\n' }, 'pdf')).toBe(true);
    expect(fallbackFilesEqual({ base64: 'YQ==' }, { base64: 'Yg==' }, 'image')).toBe(false);
    expect(fallbackFilesEqual({ base64: 'YQ==' }, {}, 'image')).toBe(false);
  });
});

describe('conflict dir + path helpers', () => {
  it('formats deterministic UTC stamps and session-scoped dirs', () => {
    expect(formatReconcileStamp('2026-12-15T10:20:30.456Z')).toBe('20261215-102030-456');
    expect(fallbackConflictDir('2026-12-15T10:20:30.456Z', 'sess1')).toBe('conflicts/browser-20261215-102030-456-sess1');
    expect(fallbackConflictDir('2026-12-15T10:20:30.456Z', null)).toBe('conflicts/browser-20261215-102030-456');
    expect(fallbackConflictDir('2026-12-15T10:20:30.456Z', 'bad session!')).toBe('conflicts/browser-20261215-102030-456-badsessi');
  });
  it('keeps the original relative path and supported extension', () => {
    expect(buildConflictPath('sections/intro.tex', 'conflicts/browser-X')).toBe('conflicts/browser-X/sections/intro.tex');
    expect(buildConflictPath('main.tex', 'conflicts/browser-X')).toBe('conflicts/browser-X/main.tex');
  });
  it('avoids collisions with taken paths by suffixing before the extension', () => {
    const dir = 'conflicts/browser-X';
    const taken = ['conflicts/browser-X/main.tex', 'conflicts/browser-x/main-1.tex'];
    expect(buildConflictPath('main.tex', dir, taken)).toBe('conflicts/browser-X/main-2.tex');
  });
  it('shortens over-long paths while preserving a supported extension and the 240-char limit', () => {
    const deep = 'a/'.repeat(110) + 'main.tex';
    const path = buildConflictPath(deep, 'conflicts/browser-20261215-102030-456-sess1');
    expect(path.length).toBeLessThanOrEqual(240);
    expect(path.endsWith('.tex')).toBe(true);
    expect(path.startsWith('conflicts/browser-20261215-102030-456-sess1/')).toBe(true);
    expect(validateOk(path)).toBe(true);
  });
});

function validateOk(path: string): boolean {
  // Mirror the shared validation used by the planner without importing extra test helpers.
  return /^[^/].*\.(tex|bib|cls|sty|bst|md|txt|png|jpg|jpeg|pdf|svg)$/i.test(path) && !path.includes('..') && path.length <= 240;
}

describe('planFallbackReconcile — identical files', () => {
  it('skips identical text and binary files and marks them processed', () => {
    const result = plan({
      browserFiles: [
        browserFile('main.tex', 'same'),
        binaryBrowserFile('figures/architecture.pdf', 'JVBERi0='),
      ],
      diskFiles: [diskFile('main.tex', 'same'), binaryDiskFile('figures/architecture.pdf', 'JVBERi0=')],
    });
    expect(result.actions.map((a) => a.kind)).toEqual(['identical', 'identical']);
    expect(result.identical).toEqual(['figures/architecture.pdf', 'main.tex']);
    expect(result.migrated).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.processedPaths).toEqual(['figures/architecture.pdf', 'main.tex']);
  });
});

describe('planFallbackReconcile — disk missing', () => {
  it('migrates browser files that do not exist on disk (text, binary, new folders)', () => {
    const result = plan({
      browserFiles: [
        browserFile('sections/offline-new.tex', 'offline only'),
        binaryBrowserFile('figures/offline.png', 'iVBORw0='),
        browserFile('root-new.md', '# hi'),
      ],
      diskFiles: [],
    });
    expect(result.migrated).toEqual([
      { path: 'figures/offline.png', reason: 'disk-missing' },
      { path: 'root-new.md', reason: 'disk-missing' },
      { path: 'sections/offline-new.tex', reason: 'disk-missing' },
    ]);
    expect(result.conflicts).toEqual([]);
    expect(result.actions.every((a) => a.kind === 'migrate')).toBe(true);
  });
});

describe('planFallbackReconcile — migrated (disk untouched)', () => {
  it('migrates the browser version when disk was untouched since the fallback session started', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline edit')],
      diskFiles: [diskFile('main.tex', 'base version', '2026-12-15T09:30:00.000Z')],
    });
    expect(result.migrated).toEqual([{ path: 'main.tex', reason: 'browser-newer' }]);
    expect(result.conflicts).toEqual([]);
    const action = result.actions[0];
    expect(action.kind).toBe('migrate');
    if (action.kind === 'migrate') {
      expect(action.reason).toBe('browser-newer');
      expect(action.file.text).toBe('offline edit');
    }
  });
  it('treats a disk mtime within the slack window as untouched', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline edit')],
      diskFiles: [diskFile('main.tex', 'base version', '2026-12-15T10:00:01.200Z')],
    });
    expect(result.migrated).toEqual([{ path: 'main.tex', reason: 'browser-newer' }]);
    expect(result.conflicts).toEqual([]);
  });
  it('migrates differing binary content when disk was untouched', () => {
    const result = plan({
      browserFiles: [binaryBrowserFile('figures/arch.pdf', 'T2ZmbGluZQ==')],
      diskFiles: [binaryDiskFile('figures/arch.pdf', 'b2xk', '2026-12-15T08:00:00.000Z')],
    });
    expect(result.migrated).toEqual([{ path: 'figures/arch.pdf', reason: 'browser-newer' }]);
    expect(result.conflicts).toEqual([]);
  });
});

describe('planFallbackReconcile — conflicts (disk changed while offline)', () => {
  it('keeps disk canonical and preserves the browser copy under conflicts/browser-<stamp>/', () => {
    const result = plan({
      browserFiles: [browserFile('references.bib', 'offline bib')],
      diskFiles: [diskFile('references.bib', 'disk changed while offline', '2026-12-15T10:20:00.000Z')],
    });
    expect(result.migrated).toEqual([]);
    expect(result.actions.map((a) => a.kind)).toEqual(['conflict']);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].path).toBe('references.bib');
    expect(result.conflicts[0].reason).toBe('disk-changed');
    expect(result.conflicts[0].conflictPath).toBe('conflicts/browser-20261215-110000-000-sess1/references.bib');
    const action = result.actions[0];
    if (action.kind === 'conflict') {
      expect(action.file.text).toBe('offline bib');
      expect(action.path).toBe('references.bib');
      expect(action.conflictPath).toBe(result.conflicts[0].conflictPath);
    }
  });
  it('keeps nested folders and binary extensions for conflict copies', () => {
    const result = plan({
      browserFiles: [binaryBrowserFile('figures/architecture.pdf', 'b2ZmbGluZQ==')],
      diskFiles: [binaryDiskFile('figures/architecture.pdf', 'ZGlzaw==', '2026-12-15T10:40:00.000Z')],
    });
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].conflictPath).toBe('conflicts/browser-20261215-110000-000-sess1/figures/architecture.pdf');
  });
  it('never reports a conflict copy for a file whose disk copy is untouched even if the disk timestamp is older than the browser write', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline', { updatedAt: '2026-12-15T10:45:00.000Z' })],
      diskFiles: [diskFile('main.tex', 'old', '2026-12-15T09:00:00.000Z')],
    });
    expect(result.conflicts).toEqual([]);
    expect(result.migrated).toEqual([{ path: 'main.tex', reason: 'browser-newer' }]);
  });
  it('does not treat disk-newer as a safe migrate: a disk edit after offline start is always a conflict', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline')],
      diskFiles: [diskFile('main.tex', 'disk newer', '2026-12-15T10:59:00.000Z')],
    });
    expect(result.migrated).toEqual([]);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].reason).toBe('disk-changed');
  });
  it('treats a differing file as conflict when the fallback session start is unknown', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline')],
      diskFiles: [diskFile('main.tex', 'disk', '2026-12-15T09:00:00.000Z')],
      fallbackStartedAt: null,
    });
    expect(result.migrated).toEqual([]);
    expect(result.conflicts[0].reason).toBe('unknown-fallback-start');
  });
  it('treats a differing file as conflict when the disk timestamp is missing/invalid', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline')],
      diskFiles: [{ path: 'main.tex', text: 'disk', updatedAt: 'garbage' }],
    });
    expect(result.migrated).toEqual([]);
    expect(result.conflicts[0].reason).toBe('invalid-disk-timestamp');
  });
  it('avoids collisions between multiple conflict copies and pre-existing paths', () => {
    const result = plan({
      browserFiles: [browserFile('main.tex', 'offline main'), browserFile('main.tex', 'duplicate record')],
      diskFiles: [diskFile('main.tex', 'disk main', '2026-12-15T10:30:00.000Z')],
      existingPaths: ['conflicts/browser-20261215-110000-000-sess1/main.tex'],
    });
    const conflictPaths = result.conflicts.map((c) => c.conflictPath);
    expect(conflictPaths).toHaveLength(2);
    expect(conflictPaths[0]).toBe('conflicts/browser-20261215-110000-000-sess1/main-1.tex');
    expect(conflictPaths[1]).toBe('conflicts/browser-20261215-110000-000-sess1/main-2.tex');
    expect(new Set(conflictPaths.map((p) => p.toLowerCase())).size).toBe(2);
  });
});

describe('planFallbackReconcile — auto-seeded seed assets', () => {
  it('keeps the disk copy instead of creating a conflict when an auto-seeded asset differs', () => {
    const result = plan({
      browserFiles: [binaryBrowserFile('figures/architecture.pdf', 'c2VlZA==', { autoSeeded: true })],
      diskFiles: [binaryDiskFile('figures/architecture.pdf', 'Y3VzdG9t', '2026-12-15T10:30:00.000Z')],
    });
    expect(result.actions.map((a) => a.kind)).toEqual(['keep-disk']);
    expect(result.keptDisk).toEqual(['figures/architecture.pdf']);
    expect(result.conflicts).toEqual([]);
    expect(result.migrated).toEqual([]);
    expect(result.processedPaths).toEqual(['figures/architecture.pdf']);
  });
  it('migrates auto-seeded assets when disk is missing and skips them when identical', () => {
    const result = plan({
      browserFiles: [
        binaryBrowserFile('figures/a.pdf', 'c2VlZA==', { autoSeeded: true }),
        binaryBrowserFile('figures/b.pdf', 'c2VlZA==', { autoSeeded: true }),
      ],
      diskFiles: [binaryDiskFile('figures/b.pdf', 'c2VlZA==')],
    });
    expect(result.migrated).toEqual([{ path: 'figures/a.pdf', reason: 'disk-missing' }]);
    expect(result.identical).toEqual(['figures/b.pdf']);
    expect(result.conflicts).toEqual([]);
  });
});

describe('planFallbackReconcile — invalid records + mixed batch', () => {
  it('flags unsupported paths and missing content without planning writes', () => {
    const result = plan({
      browserFiles: [
        { path: '../escape.tex', text: 'x' },
        { path: 'notes.pdf' },
        { path: 'empty.tex' },
      ],
      diskFiles: [],
    });
    expect(result.invalid.map((i) => i.reason)).toEqual(['unsupported-path', 'missing-content', 'missing-content']);
    expect(result.migrated).toEqual([]);
    expect(result.processedPaths).toEqual([]);
    expect(result.actions.every((a) => a.kind === 'invalid')).toBe(true);
  });
  it('produces a deterministic mixed plan', () => {
    const result = plan({
      browserFiles: [
        browserFile('same.tex', 'same'),
        browserFile('migrate.tex', 'offline migrate'),
        browserFile('conflict.tex', 'offline conflict'),
        binaryBrowserFile('figures/seed.pdf', 'c2VlZA==', { autoSeeded: true }),
        browserFile('brand-new.tex', 'new'),
      ],
      diskFiles: [
        diskFile('same.tex', 'same'),
        diskFile('migrate.tex', 'old', '2026-12-15T09:00:00.000Z'),
        diskFile('conflict.tex', 'disk edit', '2026-12-15T10:30:00.000Z'),
        binaryDiskFile('figures/seed.pdf', 'ZGlmZmVyZW50', '2026-12-15T10:30:00.000Z'),
      ],
    });
    expect(result.identical).toEqual(['same.tex']);
    expect(result.migrated).toEqual([
      { path: 'brand-new.tex', reason: 'disk-missing' },
      { path: 'migrate.tex', reason: 'browser-newer' },
    ]);
    expect(result.keptDisk).toEqual(['figures/seed.pdf']);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].path).toBe('conflict.tex');
    expect(result.processedPaths).toEqual(['brand-new.tex', 'conflict.tex', 'figures/seed.pdf', 'migrate.tex', 'same.tex']);
  });
});

describe('fallbackContentForWrite + summary helpers', () => {
  it('builds text payloads for text targets and base64 payloads for binary targets', () => {
    expect(fallbackContentForWrite({ path: 'a.tex', text: 'hello' }, 'conflicts/x/a.tex')).toEqual({ path: 'conflicts/x/a.tex', text: 'hello' });
    expect(fallbackContentForWrite({ path: 'a.png', base64: 'YQ==' }, 'conflicts/x/a.png')).toEqual({ path: 'conflicts/x/a.png', base64: 'YQ==' });
  });
  it('builds an empty summary and detects notable reconciliations', () => {
    const empty = createFallbackReconcileSummary({ at: NOW, conflictDir: 'conflicts/browser-x', fallbackStartedAt: START, projects: ['proj-test'], totalBrowserFiles: 2 });
    expect(empty.migrated).toEqual([]);
    expect(isFallbackReconcileNotable(empty)).toBe(false);
    expect(isFallbackReconcileNotable(null)).toBe(false);
    empty.migrated.push({ projectId: 'proj-test', path: 'a.tex', reason: 'browser-newer' });
    expect(isFallbackReconcileNotable(empty)).toBe(true);
    const conflictOnly = createFallbackReconcileSummary({ at: NOW, conflictDir: 'conflicts/browser-x', fallbackStartedAt: START, projects: ['proj-test'], totalBrowserFiles: 1 });
    conflictOnly.conflicts.push({ projectId: 'proj-test', path: 'a.tex', conflictPath: 'conflicts/browser-x/a.tex', reason: 'disk-changed' });
    expect(isFallbackReconcileNotable(conflictOnly)).toBe(true);
  });
});
