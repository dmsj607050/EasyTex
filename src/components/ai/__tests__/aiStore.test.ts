import { beforeEach, describe, expect, it, vi } from 'vitest';

class MemoryStorage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function installStorage(): MemoryStorage {
  const storage = new MemoryStorage();
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage;
  return storage;
}

async function freshStores() {
  vi.resetModules();
  const app = await import('@/store/useAppStore');
  const ai = await import('@/store/useAiStore');
  return { app, ai };
}

describe('useAiStore V0.4 per-project buckets', () => {
  beforeEach(() => {
    installStorage();
  });

  it('buckets messages and citations per project without cross-project leakage', async () => {
    const { ai } = await freshStores();
    const { useAiStore } = ai;
    useAiStore.getState().addMessage('proj-a', { id: 'm1', role: 'user', content: 'hello A', createdAt: '2026-01-01T00:00:00.000Z' });
    useAiStore.getState().addMessage('proj-b', { id: 'm2', role: 'user', content: 'hello B', createdAt: '2026-01-01T00:00:00.000Z' });
    useAiStore.getState().addMessage('proj-a', { id: 'm3', role: 'assistant', content: 'answer A', createdAt: '2026-01-01T00:00:01.000Z' });

    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-a').map((m) => m.id)).toEqual(['m1', 'm3']);
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-b').map((m) => m.id)).toEqual(['m2']);
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-missing')).toEqual([]);
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-a')[0].projectId).toBe('proj-a');

    useAiStore.getState().appendMessage('proj-a', 'm3', ' more');
    useAiStore.getState().updateMessage('proj-a', 'm3', { model: { provider: 'eastex-test', model: 'eastex-test', isTest: true, simulated: true } });
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-a')[1]).toMatchObject({ content: 'answer A more', model: { provider: 'eastex-test' } });

    // Updating a message id that lives in another project must not touch it.
    useAiStore.getState().updateMessage('proj-b', 'm3', { content: 'hacked' });
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-a')[1].content).toBe('answer A more');

    const citation = { kind: 'file' as const, id: 'doc-1', label: 'main.tex' };
    useAiStore.getState().addCitation('proj-a', citation);
    useAiStore.getState().addCitation('proj-a', citation);
    useAiStore.getState().addCitation('proj-b', { kind: 'reference', id: 'ref-1', label: 'Ref' });
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-a')).toHaveLength(1);
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-b')).toHaveLength(1);
    useAiStore.getState().removeCitation('proj-a', citation);
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-a')).toHaveLength(0);
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-b')).toHaveLength(1);
  });

  it('keeps flattened messages/citations for backup export and excludes pending from persistence', async () => {
    const { ai } = await freshStores();
    const { useAiStore } = ai;
    useAiStore.getState().addMessage('proj-a', { id: 'm1', role: 'user', content: 'A', createdAt: '' });
    useAiStore.getState().addMessage('proj-b', { id: 'm2', role: 'user', content: 'B', createdAt: '' });
    useAiStore.getState().addCitation('proj-a', { kind: 'file', id: 'doc-1', label: 'main.tex' });
    useAiStore.getState().setPending(true, 'proj-a');

    // Flattened across projects (settingsUtils.buildBackupPayload reads these).
    expect(useAiStore.getState().messages.map((m) => m.id).sort()).toEqual(['m1', 'm2']);
    expect(useAiStore.getState().messages.every((m) => typeof m.projectId === 'string')).toBe(true);
    expect(useAiStore.getState().citations).toHaveLength(1);
    expect(useAiStore.getState().pending).toBe(true);

    const raw = localStorage.getItem('eastex.ai.v1');
    expect(raw).toBeTruthy();
    const persisted = JSON.parse(raw as string) as { state: Record<string, unknown>; version: number };
    expect(persisted.version).toBe(2);
    expect(Object.keys(persisted.state).sort()).toEqual(['citationsByProject', 'messagesByProject']);
    expect(JSON.stringify(persisted.state)).not.toContain('pending');
  });

  it('clears one project or all projects', async () => {
    const { ai } = await freshStores();
    const { useAiStore } = ai;
    useAiStore.getState().addMessage('proj-a', { id: 'm1', role: 'user', content: 'A', createdAt: '' });
    useAiStore.getState().addMessage('proj-b', { id: 'm2', role: 'user', content: 'B', createdAt: '' });
    useAiStore.getState().addCitation('proj-a', { kind: 'file', id: 'doc-1', label: 'main.tex' });
    useAiStore.getState().clearMessages('proj-a');
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-a')).toEqual([]);
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-b')).toHaveLength(1);
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-a')).toHaveLength(1);

    useAiStore.getState().clearCitations('proj-a');
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-a')).toEqual([]);
    expect(useAiStore.getState().messages.map((m) => m.id)).toEqual(['m2']);

    useAiStore.getState().setPending(true, 'proj-b');
    useAiStore.getState().reset();
    expect(useAiStore.getState().messagesByProject).toEqual({});
    expect(useAiStore.getState().citationsByProject).toEqual({});
    expect(useAiStore.getState().messages).toEqual([]);
    expect(useAiStore.getState().citations).toEqual([]);
    expect(useAiStore.getState().pending).toBe(false);
  });

  it('does not clear another project pending flag when clearing an unrelated project', async () => {
    const { ai } = await freshStores();
    const { useAiStore } = ai;
    useAiStore.getState().addMessage('proj-a', { id: 'm1', role: 'user', content: 'A', createdAt: '' });
    useAiStore.getState().addMessage('proj-b', { id: 'm2', role: 'user', content: 'B', createdAt: '' });
    useAiStore.getState().setPending(true, 'proj-b');
    useAiStore.getState().clearMessages('proj-a');
    expect(useAiStore.getState().pending).toBe(true);
    expect(useAiStore.getState().pendingProjectId).toBe('proj-b');
  });

  it('migrates the legacy global V0.1–V0.3 history into project buckets', async () => {
    localStorage.setItem(
      'eastex.app.v1',
      JSON.stringify({ state: { activeProjectId: 'proj-geoanchor' }, version: 1 }),
    );
    localStorage.setItem(
      'eastex.ai.v1',
      JSON.stringify({
        state: {
          messages: [
            { id: 'old-1', role: 'user', content: 'legacy question', createdAt: '2026-01-01T00:00:00.000Z' },
            { id: 'old-2', role: 'assistant', content: 'legacy answer', createdAt: '2026-01-01T00:00:01.000Z', projectId: 'proj-lumina' },
          ],
          citations: [{ kind: 'file', id: 'doc-main', label: 'main.tex' }],
        },
        version: 1,
      }),
    );
    const { ai } = await freshStores();
    const { useAiStore } = ai;
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-geoanchor').map((m) => m.id)).toEqual(['old-1']);
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-lumina').map((m) => m.id)).toEqual(['old-2']);
    expect(ai.selectProjectMessages(useAiStore.getState(), 'proj-geoanchor')[0].projectId).toBe('proj-geoanchor');
    expect(ai.selectProjectCitations(useAiStore.getState(), 'proj-geoanchor')).toHaveLength(1);
    expect(useAiStore.getState().messages.map((m) => m.id).sort()).toEqual(['old-1', 'old-2']);
  });
});
