import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DocumentChunk, TermConsistencyIssue, TermRecord } from '../shared/aiContracts';
import { ApiError } from '../server/paths';
import {
  abbrMatchesFullForm,
  checkTermConsistency,
  deleteTerm,
  detectProjectTermConflicts,
  detectTermConflicts,
  exportTerms,
  extractTermCandidates,
  getTerm,
  getTermsFilePath,
  importTerms,
  listTerms,
  mergeTerms,
  promptTerms,
  resolveTermTranslation,
  reviewTerm,
  saveTerm,
  saveTerms,
} from '../server/ai/terminology';
import type { TermExtractionChunk, TermModelSuggestionFn, TermModelSuggestionRequest } from '../server/ai/terminology';

/* ========================================================================== */
/* Test helpers                                                               */
/* ========================================================================== */

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'ai');
const PID = 'proj-a';
const PID_B = 'proj-b';
const tempDirs: string[] = [];

function makeTempDir(prefix = 'eastex-terms-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop() as string;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore cleanup failure */
    }
  }
});

function writeProjectFile(dataDir: string, projectId: string, relPath: string, content: string): void {
  const abs = path.join(dataDir, 'projects', projectId, ...relPath.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

function readFixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
}

function expectApiError(fn: () => unknown, status: number, code?: string): ApiError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(status);
    if (code) expect(apiError.code).toBe(code);
    return apiError;
  }
  throw new Error('Expected ApiError (' + status + ' ' + (code ?? '') + ') but nothing was thrown');
}

async function expectApiErrorAsync(fn: () => Promise<unknown>, status: number, code?: string): Promise<ApiError> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.status).toBe(status);
    if (code) expect(apiError.code).toBe(code);
    return apiError;
  }
  throw new Error('Expected async ApiError (' + status + ' ' + (code ?? '') + ') but nothing was thrown');
}

function makeChunk(id: string, text: string, overrides: Partial<TermExtractionChunk> = {}): TermExtractionChunk {
  const literatureId = overrides.literatureId ?? 'lit-a';
  const title = overrides.literatureTitle ?? (literatureId === 'lit-a' ? 'Anchor Paper' : literatureId === 'lit-b' ? 'Other Paper' : undefined);
  return {
    id,
    literatureId,
    projectId: overrides.projectId ?? PID,
    pdfSha256: 'sha-' + literatureId,
    page: 1,
    text,
    charStart: 0,
    charEnd: text.length,
    contentType: 'paragraph',
    indexVersion: 1,
    order: 0,
    ...overrides,
    ...(title ? { literatureTitle: title } : {}),
  };
}

function sampleChunks(): TermExtractionChunk[] {
  return [
    makeChunk('c1', 'Semantic Anchor Bank', { page: 1, contentType: 'title', order: 0, section: 'Title' }),
    makeChunk(
      'c2',
      'We propose Semantic Anchor Bank (SAB), a memory module. We evaluate open-vocabulary segmentation (OVS) and mIoU (mean Intersection over Union). Our Anchor Alignment Module improves results. The proposed method (Ours) is compared in Figure 1 (a) with Smith et al. (2023).',
      { page: 1, contentType: 'abstract', order: 1, section: 'Abstract' },
    ),
    makeChunk(
      'c3',
      'Semantic Anchor Bank (SAB) stores anchors. The Anchor Alignment Module is used in all experiments. We also use LLMs (large language models) and ViT (Vision Transformer) and ResNet (Residual Network).',
      { page: 3, contentType: 'paragraph', order: 2, section: 'Method' },
    ),
    makeChunk('c4', 'A competing approach, Semantic Alignment Block (SAB), aligns blocks.', {
      literatureId: 'lit-b',
      page: 2,
      contentType: 'paragraph',
      order: 0,
    }),
    makeChunk('c5', 'Reference Only Term (ROT) is cited in the bibliography.', {
      literatureId: 'lit-c',
      page: 9,
      contentType: 'reference',
      order: 0,
      literatureTitle: 'Reference List',
    }),
  ];
}

function byEnglish(candidates: TermRecord[], english: string): TermRecord {
  const found = candidates.find((c) => c.english === english);
  if (!found) throw new Error('Candidate not found: ' + english + ' (have: ' + candidates.map((c) => c.english).join(' | ') + ')');
  return found;
}

function issueByKind(issues: TermConsistencyIssue[], kind: TermConsistencyIssue['kind']): TermConsistencyIssue[] {
  return issues.filter((issue) => issue.kind === kind);
}

/* ========================================================================== */
/* 1. Storage, validation, project isolation                                  */
/* ========================================================================== */

describe('terminology storage and project isolation', () => {
  it('stores terms at <dataDir>/ai/projects/<projectId>/terms.json atomically', () => {
    const dir = makeTempDir();
    expect(getTermsFilePath(dir, PID)).toBe(path.join(dir, 'ai', 'projects', PID, 'terms.json'));
    expect(listTerms(dir, PID)).toEqual([]);
    expect(fs.existsSync(getTermsFilePath(dir, PID))).toBe(false);

    const term = saveTerm(dir, PID, {
      english: 'Semantic Anchor Bank',
      chinese: '语义锚点库',
      abbreviation: 'SAB',
      aliases: ['Semantic Anchor Memory', 'semantic anchor memory', 'SAB', 'Semantic Anchor Bank'],
      definition: 'A memory module for retrieval.',
      sourceReferences: [{ quote: 'Semantic Anchor Bank (SAB)', literatureId: 'lit-a', page: 1 }],
      preferredTranslation: '语义锚库',
      notes: 'manual entry',
    });
    expect(term.termId).toMatch(/^term-[a-z0-9-]+$/);
    expect(term.projectId).toBe(PID);
    expect(term.origin).toBe('user');
    expect(term.reviewStatus).toBe('approved');
    expect(term.version).toBe(1);
    expect(term.confidence).toBe(1);
    expect(term.aliases).toEqual(['Semantic Anchor Memory']);
    expect(Number.isNaN(Date.parse(term.createdAt))).toBe(false);
    expect(term.createdAt).toBe(term.updatedAt);

    const file = getTermsFilePath(dir, PID);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(raw.version).toBe(1);
    expect(raw.projectId).toBe(PID);
    expect(raw.terms).toHaveLength(1);
    expect(raw.terms[0].english).toBe('Semantic Anchor Bank');
    // atomic write leaves no temp files behind
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp-'))).toEqual([]);

    const listed = listTerms(dir, PID);
    expect(listed).toHaveLength(1);
    expect(listed[0].preferredTranslation).toBe('语义锚库');
    expect(getTerm(dir, PID, term.termId)?.english).toBe('Semantic Anchor Bank');
    expect(getTerm(dir, PID, 'term-does-not-exist')).toBeNull();
  });

  it('rejects invalid project ids and path-like ids', () => {
    const dir = makeTempDir();
    for (const bad of ['', '../escape', 'a/b', 'a b', 'x'.repeat(65), '.hidden']) {
      expectApiError(() => listTerms(dir, bad), 400, 'invalid-project-id');
      expectApiError(() => getTermsFilePath(dir, bad), 400, 'invalid-project-id');
      expectApiError(() => saveTerm(dir, bad, { english: 'X Y' }), 400, 'invalid-project-id');
    }
    expectApiError(() => getTermsFilePath('', PID), 400, 'invalid-data-dir');
  });

  it('isolates projects: terms, reviews and imports never cross project boundaries', () => {
    const dir = makeTempDir();
    const a = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚库' });
    expect(listTerms(dir, PID_B)).toEqual([]);
    expect(getTerm(dir, PID_B, a.termId)).toBeNull();
    expect(getTermsFilePath(dir, PID)).not.toBe(getTermsFilePath(dir, PID_B));
    // same English term can exist independently in another project
    const b = saveTerm(dir, PID_B, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '另一译名' });
    expect(b.termId).not.toBe(a.termId);
    expect(listTerms(dir, PID)).toHaveLength(1);
    expect(listTerms(dir, PID_B)).toHaveLength(1);
    expect(listTerms(dir, PID)[0].chinese).toBe('语义锚库');
    expect(listTerms(dir, PID_B)[0].chinese).toBe('另一译名');
    // cross-project review/merge/delete do not leak
    expectApiError(() => reviewTerm(dir, PID_B, a.termId, { action: 'reject' }), 404, 'term-not-found');
    expectApiError(() => mergeTerms(dir, PID_B, a.termId, b.termId), 404, 'term-not-found');
    expect(deleteTerm(dir, PID_B, a.termId).deleted).toBe(false);
    // import into B leaves A untouched (and ignores the file's projectId)
    const exported = exportTerms(dir, PID, 'json');
    const result = importTerms(dir, PID_B, { format: 'json', content: exported.content });
    // B already has the same English term: import updates it in place instead of duplicating.
    expect(result.imported).toBe(0);
    expect(result.updated).toBe(1);
    expect(result.errors).toEqual([]);
    expect(listTerms(dir, PID)).toHaveLength(1);
    expect(listTerms(dir, PID)).toHaveLength(1);
    expect(listTerms(dir, PID)[0].chinese).toBe('语义锚库');
    expect(listTerms(dir, PID_B)[0].chinese).toBe('语义锚库');
  });

  it('updates manual terms with optimistic concurrency and duplicate protection', () => {
    const dir = makeTempDir();
    const created = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚点库' });
    expect(created.version).toBe(1);
    const updated = saveTerm(dir, PID, { termId: created.termId, preferredTranslation: '语义锚库', notes: 'reviewed' });
    expect(updated.version).toBe(2);
    expect(updated.english).toBe('Semantic Anchor Bank');
    expect(updated.chinese).toBe('语义锚点库');
    expect(updated.preferredTranslation).toBe('语义锚库');
    expect(updated.createdAt).toBe(created.createdAt);
    expect(updated.notes).toBe('reviewed');
    // unchanged update is a no-op (no version bump)
    const noop = saveTerm(dir, PID, { termId: created.termId, notes: 'reviewed' });
    expect(noop.version).toBe(2);
    // optimistic concurrency
    expectApiError(() => saveTerm(dir, PID, { termId: created.termId, expectedVersion: 1, notes: 'stale' }), 409, 'term-version-conflict');
    const ok = saveTerm(dir, PID, { termId: created.termId, expectedVersion: 2, notes: 'second' });
    expect(ok.version).toBe(3);
    // duplicate English on create
    const dup = expectApiError(() => saveTerm(dir, PID, { english: 'semantic anchor bank', abbreviation: 'SAB2' }), 409, 'duplicate-term');
    expect(dup.details).toMatchObject({ existingTermId: created.termId });
    // creating with an explicit unused termId is allowed; duplicate of an existing termId updates
    const custom = saveTerm(dir, PID, { termId: 'term-custom-1', english: 'Anchor Alignment Module', abbreviation: 'AAM' });
    expect(custom.termId).toBe('term-custom-1');
    expect(custom.version).toBe(1);
    const customUpdate = saveTerm(dir, PID, { termId: 'term-custom-1', chinese: '锚点对齐模块' });
    expect(customUpdate.version).toBe(2);
    expect(customUpdate.english).toBe('Anchor Alignment Module');
  });

  it('validates term inputs and rejects malformed fields', () => {
    const dir = makeTempDir();
    expectApiError(() => saveTerm(dir, PID, {} as never), 400, 'invalid-term');
    expectApiError(() => saveTerm(dir, PID, { english: '   ' }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', confidence: 2 }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', confidence: -0.1 }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', reviewStatus: 'bogus' as never }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', origin: 'alien' as never }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', abbreviation: 'bad abbr' }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', abbreviation: '123' }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', sourceReferences: [{ quote: '' }] }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', sourceReferences: [{ quote: 'x', page: 0 }] }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', aliases: 42 as never }), 400);
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', projectId: PID_B }), 400, 'project-mismatch');
    expectApiError(() => saveTerm(dir, PID, { english: 'Good Term', reviewStatus: 'merged' }), 400, 'invalid-review-status');
    expectApiError(() => saveTerm(dir, PID, { termId: 'bad id', english: 'Good Term' }), 400, 'invalid-term-id');
    expect(listTerms(dir, PID)).toEqual([]);
    // batch save is all-or-nothing
    expectApiError(() => saveTerms(dir, PID, [{ english: 'First Good Term' }, { english: '' }]), 400);
    expect(listTerms(dir, PID)).toEqual([]);
    const batch = saveTerms(dir, PID, [
      { english: 'First Good Term', origin: 'literature', reviewStatus: 'pending' },
      { english: 'Second Good Term', origin: 'ai', reviewStatus: 'pending', chinese: '第二术语' },
    ]);
    expect(batch.created).toBe(2);
    expect(batch.updated).toBe(0);
    expect(batch.terms.map((t) => t.english)).toEqual(['First Good Term', 'Second Good Term']);
    expect(listTerms(dir, PID)).toHaveLength(2);
  });

  it('reports corrupt stores instead of silently overwriting them', () => {
    const dir = makeTempDir();
    const file = getTermsFilePath(dir, PID);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{not json', 'utf8');
    expectApiError(() => listTerms(dir, PID), 500, 'terms-store-corrupt');
    expectApiError(() => saveTerm(dir, PID, { english: 'X Y' }), 500, 'terms-store-corrupt');
    fs.writeFileSync(file, JSON.stringify({ version: 99, projectId: PID, updatedAt: new Date().toISOString(), terms: [] }), 'utf8');
    expectApiError(() => listTerms(dir, PID), 500, 'terms-store-corrupt');
    fs.writeFileSync(file, JSON.stringify({ version: 1, projectId: PID_B, updatedAt: new Date().toISOString(), terms: [] }), 'utf8');
    expectApiError(() => listTerms(dir, PID), 500, 'terms-project-mismatch');
  });

  it('filters listTerms by status, query and merged/rejected visibility', () => {
    const dir = makeTempDir();
    const approved = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚库' });
    const pending = saveTerm(dir, PID, { english: 'Open-vocabulary Segmentation', abbreviation: 'OVS', origin: 'literature', reviewStatus: 'pending' });
    const rejected = saveTerm(dir, PID, { english: 'Rejected Term', origin: 'literature', reviewStatus: 'pending' });
    reviewTerm(dir, PID, rejected.termId, { action: 'reject' });
    const mergedSource = saveTerm(dir, PID, { english: 'Anchor Memory', origin: 'literature', reviewStatus: 'pending' });
    mergeTerms(dir, PID, mergedSource.termId, approved.termId);
    expect(listTerms(dir, PID).map((t) => t.english)).toEqual(['Semantic Anchor Bank', 'Open-vocabulary Segmentation', 'Rejected Term', 'Anchor Memory']);
    expect(listTerms(dir, PID, { status: 'approved' }).map((t) => t.termId)).toEqual([approved.termId]);
    expect(listTerms(dir, PID, { status: 'pending' }).map((t) => t.english)).toEqual(['Open-vocabulary Segmentation']);
    expect(listTerms(dir, PID, { includeMerged: false }).map((t) => t.english)).toEqual(['Semantic Anchor Bank', 'Open-vocabulary Segmentation', 'Rejected Term']);
    expect(listTerms(dir, PID, { includeRejected: false }).map((t) => t.english)).toEqual(['Semantic Anchor Bank', 'Open-vocabulary Segmentation', 'Anchor Memory']);
    expect(listTerms(dir, PID, { status: 'merged' }).map((t) => t.termId)).toEqual([mergedSource.termId]);
    expect(listTerms(dir, PID, { query: '语义锚' }).map((t) => t.termId)).toEqual([approved.termId]);
    expect(listTerms(dir, PID, { query: 'ovs' }).map((t) => t.termId)).toEqual([pending.termId]);
    expect(getTerm(dir, PID, pending.termId)?.english).toBe('Open-vocabulary Segmentation');
  });
});

/* ========================================================================== */
/* 2. Deterministic extraction heuristics                                     */
/* ========================================================================== */

describe('term candidate extraction heuristics', () => {
  it('extracts explicit definitions, acronym-first forms and capitalized terms with verified sources', async () => {
    const dir = makeTempDir();
    const chunks = sampleChunks();
    const result = await extractTermCandidates(dir, PID, { chunks, persist: false });
    expect(result.persisted).toBe(false);
    expect(result.projectId).toBe(PID);
    expect(result.created).toBe(0);
    expect(result.updated).toBe(0);
    expect(result.warnings).toEqual([]);
    expect(result.literatureIds).toEqual(['lit-a', 'lit-b']);
    expect(result.candidates.map((c) => c.english)).toEqual([
      'Semantic Anchor Bank',
      'open-vocabulary segmentation',
      'mean Intersection over Union',
      'Anchor Alignment Module',
      'large language models',
      'Vision Transformer',
      'Residual Network',
      'Semantic Alignment Block',
    ]);
    // no file is written for previews
    expect(fs.existsSync(getTermsFilePath(dir, PID))).toBe(false);
    expect(listTerms(dir, PID)).toEqual([]);

    const sab = byEnglish(result.candidates, 'Semantic Anchor Bank');
    expect(sab.abbreviation).toBe('SAB');
    expect(sab.chinese).toBe('');
    expect(sab.reviewStatus).toBe('pending');
    expect(sab.origin).toBe('literature');
    expect(sab.confidence).toBe(0.9);
    expect(sab.definition).toBe('We propose Semantic Anchor Bank (SAB), a memory module.');
    expect(sab.sourceReferences.map((ref) => ref.chunkId)).toEqual(['c2', 'c1', 'c3']);
    expect(sab.sourceReferences.map((ref) => ref.page)).toEqual([1, 1, 3]);
    expect(sab.sourceReferences[0]).toMatchObject({ literatureId: 'lit-a', literatureTitle: 'Anchor Paper', page: 1, chunkId: 'c2' });
    expect(sab.sourceReferences[0].quote).toBe('We propose Semantic Anchor Bank (SAB), a memory module.');
    expect(sab.conflict?.abbreviation).toEqual(['SAB']);

    const ovs = byEnglish(result.candidates, 'open-vocabulary segmentation');
    expect(ovs.abbreviation).toBe('OVS');
    expect(ovs.confidence).toBe(0.9);
    expect(ovs.sourceReferences).toHaveLength(1);
    expect(ovs.sourceReferences[0]).toMatchObject({ literatureId: 'lit-a', literatureTitle: 'Anchor Paper', page: 1, chunkId: 'c2' });
    expect(ovs.definition).toBe('We evaluate open-vocabulary segmentation (OVS) and mIoU (mean Intersection over Union).');

    const miou = byEnglish(result.candidates, 'mean Intersection over Union');
    expect(miou.abbreviation).toBe('mIoU');
    expect(miou.confidence).toBe(0.88);
    expect(miou.sourceReferences[0]).toMatchObject({ page: 1, chunkId: 'c2' });

    const aam = byEnglish(result.candidates, 'Anchor Alignment Module');
    expect(aam.abbreviation).toBe('');
    expect(aam.confidence).toBe(0.6);
    expect(aam.definition).toBe('Our Anchor Alignment Module improves results.');
    expect(aam.sourceReferences.map((ref) => ref.chunkId)).toEqual(['c2', 'c3']);
    expect(aam.sourceReferences.map((ref) => ref.page)).toEqual([1, 3]);

    const llms = byEnglish(result.candidates, 'large language models');
    expect(llms.abbreviation).toBe('LLMs');
    expect(llms.confidence).toBe(0.88);
    const vit = byEnglish(result.candidates, 'Vision Transformer');
    expect(vit.abbreviation).toBe('ViT');
    expect(vit.confidence).toBe(0.82);
    const resnet = byEnglish(result.candidates, 'Residual Network');
    expect(resnet.abbreviation).toBe('ResNet');

    const block = byEnglish(result.candidates, 'Semantic Alignment Block');
    expect(block.abbreviation).toBe('SAB');
    expect(block.sourceReferences[0]).toMatchObject({ literatureId: 'lit-b', literatureTitle: 'Other Paper', page: 2, chunkId: 'c4' });

    // false-positive controls
    const allEnglish = result.candidates.map((c) => c.english).join(' | ');
    expect(allEnglish).not.toMatch(/Ours|Figure|Smith|Reference Only Term|ROT/);
    expect(allEnglish).not.toMatch(/Anchor Alignment$/);

    // abbreviation conflict detected between the two pending SAB candidates
    expect(result.conflicts).toHaveLength(1);
    const conflict = result.conflicts[0];
    expect(conflict.kind).toBe('abbreviation-conflict');
    expect(conflict.message).toContain('SAB');
    expect(conflict.message).toContain('Semantic Anchor Bank');
    expect(conflict.message).toContain('Semantic Alignment Block');
    expect([...conflict.termIds].sort()).toEqual([sab.termId, block.termId].sort());
    expect(sab.conflict?.terms).toEqual([block.termId]);
    expect(block.conflict?.terms).toEqual([sab.termId]);

    // honesty: every source quote must be an exact substring of the cited chunk
    const chunkById = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    for (const candidate of result.candidates) {
      expect(candidate.sourceReferences.length).toBeGreaterThan(0);
      for (const ref of candidate.sourceReferences) {
        expect(ref.quote.length).toBeGreaterThan(0);
        const chunk = chunkById.get(ref.chunkId as string);
        expect(chunk, 'source chunk ' + String(ref.chunkId) + ' must exist').toBeTruthy();
        expect(chunk?.text.includes(ref.quote)).toBe(true);
        expect(ref.page).toBe(chunk?.page);
        expect(ref.literatureId).toBe(chunk?.literatureId);
        expect(ref.literatureTitle).toBe(chunk?.literatureTitle);
      }
    }
  });

  it('filters by literatureIds, skips reference chunks, and supports injected texts', async () => {
    const dir = makeTempDir();
    const chunks = sampleChunks();
    const onlyB = await extractTermCandidates(dir, PID, { chunks, persist: false, literatureIds: ['lit-b'] });
    expect(onlyB.literatureIds).toEqual(['lit-b']);
    expect(onlyB.candidates.map((c) => c.english)).toEqual(['Semantic Alignment Block']);
    expect(onlyB.conflicts).toEqual([]);

    const onlyRef = await extractTermCandidates(dir, PID, { chunks, persist: false, literatureIds: ['lit-c'] });
    expect(onlyRef.candidates).toEqual([]); // reference chunks are never mined

    const textResult = await extractTermCandidates(dir, PID, {
      persist: false,
      texts: [
        {
          text: 'We use Graph Neural Network (GNN) for encoding. A Graph Neural Network (GNN) is scalable.',
          literatureId: 'lit-x',
          literatureTitle: 'Text Paper',
          page: 4,
        },
      ],
    });
    expect(textResult.literatureIds).toEqual(['lit-x']);
    expect(textResult.candidates.map((c) => c.english)).toEqual(['Graph Neural Network']);
    const gnn = textResult.candidates[0];
    expect(gnn.english).toBe('Graph Neural Network');
    expect(gnn.abbreviation).toBe('GNN');
    expect(gnn.sourceReferences).toHaveLength(2);
    expect(gnn.sourceReferences[0]).toMatchObject({ literatureId: 'lit-x', literatureTitle: 'Text Paper', page: 4 });
    expect(gnn.sourceReferences[0].chunkId).toBeUndefined();
    expect(gnn.sourceReferences.map((ref) => ref.quote)).toEqual([
      'We use Graph Neural Network (GNN) for encoding.',
      'A Graph Neural Network (GNN) is scalable.',
    ]);
    for (const ref of gnn.sourceReferences) {
      expect('We use Graph Neural Network (GNN) for encoding. A Graph Neural Network (GNN) is scalable.').toContain(ref.quote);
    }
    expect(textResult.conflicts).toEqual([]);
  });

  it('returns an empty result (no throw, no write) when there is no literature data', async () => {
    const dir = makeTempDir();
    const result = await extractTermCandidates(dir, PID, { persist: false });
    expect(result.candidates).toEqual([]);
    expect(result.conflicts).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(fs.existsSync(getTermsFilePath(dir, PID))).toBe(false);
  });

  it('matches common abbreviation/full-form patterns and rejects loose mismatches', () => {
    const accepted: Array<[string, string]> = [
      ['SAB', 'Semantic Anchor Bank'],
      ['OVS', 'open-vocabulary segmentation'],
      ['LLMs', 'large language models'],
      ['mIoU', 'mean Intersection over Union'],
      ['mAP', 'mean average precision'],
      ['BERT', 'Bidirectional Encoder Representations from Transformers'],
      ['LoRA', 'Low-Rank Adaptation'],
      ['ViT', 'Vision Transformer'],
      ['ResNet', 'Residual Network'],
      ['ResNet-50', 'Residual Network'],
      ['GPT-4', 'Generative Pre-trained Transformer'],
      ['3DGS', '3D Gaussian Splatting'],
      ['DenseNet', 'Dense Network'],
      ['MobileNet', 'Mobile Network'],
      ['YOLO', 'You Only Look Once'],
      ['RAG', 'Retrieval-Augmented Generation'],
      ['RLHF', 'Reinforcement Learning from Human Feedback'],
      ['CoT', 'Chain-of-Thought'],
      ['SOTA', 'State of the Art'],
      ['U.S.', 'United States'],
    ];
    for (const [abbr, full] of accepted) expect(abbrMatchesFullForm(abbr, full), abbr + ' <- ' + full).toBe(true);
    const rejected: Array<[string, string]> = [
      ['SAB', 'Statistical Analysis'],
      ['OVS', 'open vocabulary'],
      ['Ours', 'our method'],
      ['Ours', 'the proposed method'],
      ['RAG', 'Retrieval Augmented'],
      ['SAB', 'Anchor Bank'],
      ['ABC', 'Alpha Beta Gamma Delta'],
    ];
    for (const [abbr, full] of rejected) expect(abbrMatchesFullForm(abbr, full), abbr + ' <- ' + full).toBe(false);
  });

  it('mines capitalized domain phrases from title/abstract and requires repetition in the body', async () => {
    const dir = makeTempDir();
    const chunks = [
      makeChunk('t1', 'Graph Anchor Memory', { contentType: 'title', page: 1, order: 0 }),
      makeChunk('t2', 'We propose Semantic Routing Layer for efficient retrieval. Semantic Routing Layer improves accuracy.', { contentType: 'abstract', page: 1, order: 1 }),
      makeChunk('t3', 'We also study Episodic Memory Router in this work.', { contentType: 'abstract', page: 1, order: 2 }),
      makeChunk('t4', 'A Body Only Single Mention appears here.', { contentType: 'paragraph', page: 2, order: 3 }),
      makeChunk('t5', 'Repeated Body Term works. Repeated Body Term is robust.', { contentType: 'paragraph', page: 3, order: 4 }),
      makeChunk('t6', 'The Proposed Method is simple. The Proposed Method works.', { contentType: 'paragraph', page: 3, order: 5 }),
    ];
    const result = await extractTermCandidates(dir, PID, { chunks, persist: false });
    expect(result.candidates.map((c) => c.english)).toEqual([
      'Graph Anchor Memory',
      'Semantic Routing Layer',
      'Episodic Memory Router',
      'Repeated Body Term',
    ]);
    const titleOnly = byEnglish(result.candidates, 'Graph Anchor Memory');
    expect(titleOnly.abbreviation).toBe('');
    expect(titleOnly.confidence).toBe(0.55);
    expect(titleOnly.sourceReferences).toEqual([
      { quote: 'Graph Anchor Memory', literatureId: 'lit-a', literatureTitle: 'Anchor Paper', page: 1, chunkId: 't1' },
    ]);
    const abstractRepeated = byEnglish(result.candidates, 'Semantic Routing Layer');
    expect(abstractRepeated.confidence).toBe(0.6);
    expect(abstractRepeated.definition).toBe('We propose Semantic Routing Layer for efficient retrieval.');
    expect(abstractRepeated.sourceReferences).toHaveLength(1);
    expect(abstractRepeated.sourceReferences[0]).toMatchObject({ chunkId: 't2', page: 1 });
    const abstractSingle = byEnglish(result.candidates, 'Episodic Memory Router');
    expect(abstractSingle.confidence).toBe(0.45);
    expect(abstractSingle.sourceReferences[0].quote).toBe('We also study Episodic Memory Router in this work.');
    const bodyRepeated = byEnglish(result.candidates, 'Repeated Body Term');
    expect(bodyRepeated.confidence).toBe(0.5);
    expect(bodyRepeated.sourceReferences[0]).toMatchObject({ chunkId: 't5', page: 3 });
    // single body mention and generic capitalized phrases are not emitted
    expect(result.candidates.some((c) => c.english === 'Body Only Single Mention')).toBe(false);
    expect(result.candidates.some((c) => /Proposed Method/.test(c.english))).toBe(false);
  });
  it('extracts from real disk literature chunks through knowledgeBase (integration)', async () => {
    const dir = makeTempDir();
    const kb = await import('../server/ai/knowledgeBase');
    // Fixed PDF bytes; distinct from other tests so dedupe does not interfere.
    const pdfBytes = Buffer.from('%PDF-1.4\n% terminology integration fixture\n%%EOF\n', 'utf8');
    const chunks: DocumentChunk[] = [
      {
        id: 'ch-int-1',
        literatureId: 'placeholder',
        projectId: PID,
        pdfSha256: 'placeholder',
        page: 1,
        section: 'Abstract',
        text: 'We introduce Semantic Anchor Bank (SAB) for retrieval and evaluate with mIoU (mean Intersection over Union).',
        charStart: 0,
        charEnd: 108,
        contentType: 'abstract',
        indexVersion: 1,
        order: 0,
      },
      {
        id: 'ch-int-2',
        literatureId: 'placeholder',
        projectId: PID,
        pdfSha256: 'placeholder',
        page: 2,
        section: 'Method',
        text: 'Our Anchor Alignment Module extends Semantic Anchor Bank (SAB). The Anchor Alignment Module is effective.',
        charStart: 0,
        charEnd: 108,
        contentType: 'paragraph',
        indexVersion: 1,
        order: 1,
      },
    ];
    const saved = await kb.saveLiteratureExtraction(dir, PID, {
      fileName: 'term-fixture.pdf',
      bytes: pdfBytes,
      pages: [],
      chunks,
      textStatus: 'ok',
      stats: { pages: 0, pagesWithText: 0, pagesWithoutText: 0, columns: 0, removedHeaderFooterLines: 0, hyphenJoins: 0, chars: 0, warnings: [] },
      title: 'Disk Fixture Paper',
    });
    expect(saved.deduped).toBe(false);
    const docId = saved.document.id;
    const result = await extractTermCandidates(dir, PID, { literatureIds: [docId], persist: false });
    expect(result.literatureIds).toEqual([docId]);
    const sab = byEnglish(result.candidates, 'Semantic Anchor Bank');
    expect(sab.abbreviation).toBe('SAB');
    expect(sab.sourceReferences[0]).toMatchObject({ literatureId: docId, literatureTitle: 'Disk Fixture Paper', page: 1, chunkId: 'ch-int-1' });
    expect(sab.sourceReferences.map((ref) => ref.chunkId)).toEqual(['ch-int-1', 'ch-int-2']);
    expect(byEnglish(result.candidates, 'Anchor Alignment Module').abbreviation).toBe('');
    expect(byEnglish(result.candidates, 'mean Intersection over Union').abbreviation).toBe('mIoU');
    expect(result.conflicts).toEqual([]);
    // every quote is an exact substring of the stored chunk
    const storedChunks = kb.listChunks(dir, PID, { literatureIds: [docId] });
    const textById = new Map(storedChunks.map((chunk) => [chunk.id, chunk.text]));
    for (const candidate of result.candidates) {
      for (const ref of candidate.sourceReferences) expect(textById.get(ref.chunkId as string)?.includes(ref.quote)).toBe(true);
    }
  });
});

/* ========================================================================== */
/* 3. AI-assisted extraction and persistence                                  */
/* ========================================================================== */

describe('AI-assisted extraction (optional model callback)', () => {
  it('fills Chinese/definition only as validated AI suggestions with verified quotes', async () => {
    const dir = makeTempDir();
    const chunks = sampleChunks();
    const requests: TermModelSuggestionRequest[] = [];
    const model: TermModelSuggestionFn = async (request) => {
      requests.push(request);
      return {
        suggestions: [
          { english: 'Semantic Anchor Bank', chinese: '语义锚库', confidence: 0.82 },
          {
            english: 'open-vocabulary segmentation',
            definition: 'Open-vocabulary segmentation assigns pixels to an open vocabulary.',
            quote: 'open-vocabulary segmentation (OVS)',
            chunkId: 'c2',
            confidence: 0.86,
          },
          { abbreviation: 'mIoU', chinese: '平均交并比' },
          { english: 'Residual Network', definition: 'Residual networks learn residual mappings.', quote: 'ResNet (Residual Network)' },
          { english: 'Anchor Alignment Module', definition: 'Fabricated definition', quote: 'this sentence is not in any chunk', chunkId: 'c2' },
          { english: 'Vision Transformer', definition: 'Definition without a quote' },
          { english: 'large language models', chinese: 'LLM test' },
          { english: 'Fake Invented Term', chinese: '虚假术语' },
          { abbreviation: 'ZZZ', chinese: '未知缩写' },
        ],
      };
    };
    const result = await extractTermCandidates(dir, PID, { chunks, persist: false, model });
    expect(requests).toHaveLength(1);
    expect(requests[0].projectId).toBe(PID);
    expect(requests[0].locale).toBe('zh');
    expect(requests[0].existingTranslations).toEqual([]);
    expect(requests[0].candidates.map((c) => c.english)).toContain('Semantic Anchor Bank');
    expect(requests[0].candidates.find((c) => c.english === 'Semantic Anchor Bank')?.quote).toContain('Semantic Anchor Bank (SAB)');
    // AI never confirms or approves candidates
    expect(result.candidates.every((c) => c.reviewStatus === 'pending')).toBe(true);
    expect(result.candidates).toHaveLength(8);

    // SAB: AI Chinese is an unconfirmed AI suggestion, never source-provided; no sources are fabricated by AI
    const sab = byEnglish(result.candidates, 'Semantic Anchor Bank');
    expect(sab.chinese).toBe('语义锚库');
    expect(sab.origin).toBe('ai');
    expect(resolveTermTranslation(sab)).toEqual({ translation: '语义锚库', source: 'ai-suggestion', confirmed: false });
    expect(sab.sourceReferences.map((r) => r.chunkId)).toEqual(['c2', 'c1', 'c3']);
    expect(sab.definition).toBe('We propose Semantic Anchor Bank (SAB), a memory module.');

    // OVS: verified quote-backed definition + verified source reference appended
    const ovs = byEnglish(result.candidates, 'open-vocabulary segmentation');
    expect(ovs.definition).toBe('Open-vocabulary segmentation assigns pixels to an open vocabulary.');
    expect(ovs.origin).toBe('ai');
    expect(ovs.sourceReferences).toHaveLength(2);
    expect(ovs.sourceReferences[1]).toMatchObject({ chunkId: 'c2', page: 1, literatureId: 'lit-a', quote: 'open-vocabulary segmentation (OVS)' });
    expect(chunks.find((c) => c.id === 'c2')?.text).toContain(ovs.sourceReferences[1].quote);
    expect(ovs.confidence).toBe(0.9);

    // matched by abbreviation only
    const miou = byEnglish(result.candidates, 'mean Intersection over Union');
    expect(miou.chinese).toBe('平均交并比');
    expect(miou.origin).toBe('ai');

    // ResNet: quote verified against the candidate's own chunk without an explicit chunkId
    const resnet = byEnglish(result.candidates, 'Residual Network');
    expect(resnet.definition).toBe('Residual networks learn residual mappings.');
    expect(resnet.origin).toBe('ai');
    expect(resnet.sourceReferences).toHaveLength(2);
    expect(resnet.sourceReferences[1]).toMatchObject({ chunkId: 'c3', page: 3, quote: 'ResNet (Residual Network)' });

    // AAM: fabricated quote rejected; deterministic definition and sources kept
    const aam = byEnglish(result.candidates, 'Anchor Alignment Module');
    expect(aam.definition).toBe('Our Anchor Alignment Module improves results.');
    expect(aam.origin).toBe('literature');
    expect(aam.chinese).toBe('');
    expect(aam.sourceReferences.map((r) => r.chunkId)).toEqual(['c2', 'c3']);
    expect(aam.sourceReferences.every((r) => !r.quote.includes('Fabricated') && !r.quote.includes('this sentence is not'))).toBe(true);

    // ViT: a definition without any quote is rejected
    const vit = byEnglish(result.candidates, 'Vision Transformer');
    expect(vit.definition).not.toBe('Definition without a quote');
    expect(vit.definition).toContain('Vision Transformer');
    expect(vit.origin).toBe('literature');

    // invalid Chinese suggestion rejected; invented terms ignored
    const llms = byEnglish(result.candidates, 'large language models');
    expect(llms.chinese).toBe('');
    expect(llms.origin).toBe('literature');
    expect(result.candidates.some((c) => c.english === 'Fake Invented Term')).toBe(false);
    expect(result.warnings.some((w) => w.includes('ai-quote-unverified') && w.includes('Anchor Alignment Module'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('ai-quote-unverified') && w.includes('Vision Transformer'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('ai-suggestion-invalid-chinese'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('ai-suggestion-ignored') && w.includes('Fake Invented Term'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('ai-suggestion-ignored') && w.includes('ZZZ'))).toBe(true);
    // invariant: a non-empty Chinese on a candidate is always origin 'ai' + pending
    for (const candidate of result.candidates) {
      if (candidate.chinese) {
        expect(candidate.origin).toBe('ai');
        expect(candidate.reviewStatus).toBe('pending');
      }
    }
  });

  it('keeps the deterministic baseline when the model fails or returns malformed output', async () => {
    const dir = makeTempDir();
    const chunks = sampleChunks();
    const failing: TermModelSuggestionFn = () => {
      throw new Error('provider down');
    };
    const res = await extractTermCandidates(dir, PID, { chunks, persist: false, model: failing });
    expect(res.candidates).toHaveLength(8);
    expect(res.candidates.every((c) => c.origin === 'literature' && c.chinese === '')).toBe(true);
    expect(res.warnings.some((w) => w.includes('model-suggestion-failed') && w.includes('provider down'))).toBe(true);

    const malformed = (async () => ({ suggestions: 'nope' })) as unknown as TermModelSuggestionFn;
    const res2 = await extractTermCandidates(dir, PID, { chunks, persist: false, model: malformed });
    expect(res2.candidates).toHaveLength(8);
    expect(res2.warnings.some((w) => w.includes('model-suggestion-failed'))).toBe(true);
    expect(res2.candidates.every((c) => c.origin === 'literature')).toBe(true);
  });
});

describe('extraction persistence and merge with existing terms', () => {
  it('persists pending candidates atomically, re-extracts idempotently and keeps reporting conflicts', async () => {
    const dir = makeTempDir();
    const chunks = sampleChunks();
    const first = await extractTermCandidates(dir, PID, { chunks });
    expect(first.persisted).toBe(true);
    expect(first.created).toBe(8);
    expect(first.updated).toBe(0);
    expect(first.skipped).toBe(0);
    expect(first.candidates).toHaveLength(8);
    expect(first.conflicts).toHaveLength(1);
    expect(first.conflicts[0].kind).toBe('abbreviation-conflict');
    expect(first.conflicts[0].termIds).toHaveLength(2);
    // created candidates carry real persisted termIds
    const stored = listTerms(dir, PID);
    expect(stored).toHaveLength(8);
    expect(stored.every((t) => t.reviewStatus === 'pending' && t.origin === 'literature')).toBe(true);
    expect(first.candidates.map((c) => c.termId).sort()).toEqual(stored.map((t) => t.termId).sort());
    const sab = stored.find((t) => t.english === 'Semantic Anchor Bank') as TermRecord;
    const block = stored.find((t) => t.english === 'Semantic Alignment Block') as TermRecord;
    expect(sab.conflict).toEqual({ abbreviation: ['SAB'], terms: [block.termId] });
    expect(block.conflict).toEqual({ abbreviation: ['SAB'], terms: [sab.termId] });
    expect(first.conflicts[0].termIds.sort()).toEqual([sab.termId, block.termId].sort());

    const second = await extractTermCandidates(dir, PID, { chunks });
    expect(second.persisted).toBe(true);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.skipped).toBe(8);
    expect(second.candidates).toEqual([]);
    // the existing conflict is still reported for matched terms
    expect(second.conflicts).toHaveLength(1);
    expect(second.conflicts[0].kind).toBe('abbreviation-conflict');
    expect(listTerms(dir, PID)).toHaveLength(8);
    expect(fs.readdirSync(path.dirname(getTermsFilePath(dir, PID))).filter((name) => name.includes('.tmp-'))).toEqual([]);
  });

  it('never overwrites confirmed translations and re-opens English-only approved terms when AI supplies Chinese', async () => {
    const dir = makeTempDir();
    const sab = saveTerm(dir, PID, {
      english: 'Semantic Anchor Bank',
      abbreviation: 'SAB',
      chinese: '语义锚点库',
      preferredTranslation: '语义锚库',
      origin: 'user',
    });
    const imported = saveTerm(dir, PID, {
      english: 'open-vocabulary segmentation',
      abbreviation: 'OVS',
      origin: 'imported',
      reviewStatus: 'approved',
    });
    expect(imported.chinese).toBe('');
    const model: TermModelSuggestionFn = async () => ({
      suggestions: [
        { english: 'Semantic Anchor Bank', chinese: 'AI译名' },
        { english: 'open-vocabulary segmentation', chinese: '开放词汇分割', confidence: 0.8 },
      ],
    });
    const result = await extractTermCandidates(dir, PID, { chunks: sampleChunks(), model });

    // SAB: confirmed translation + preferred translation untouched; AI Chinese not applied; metadata enriched; stays approved
    const sabAfter = getTerm(dir, PID, sab.termId) as TermRecord;
    expect(sabAfter.chinese).toBe('语义锚点库');
    expect(sabAfter.preferredTranslation).toBe('语义锚库');
    expect(sabAfter.reviewStatus).toBe('approved');
    expect(sabAfter.origin).toBe('user');
    expect(sabAfter.definition).toBe('We propose Semantic Anchor Bank (SAB), a memory module.');
    expect(sabAfter.sourceReferences.map((r) => r.chunkId)).toEqual(['c2', 'c1', 'c3']);
    expect(sabAfter.version).toBe(sab.version + 1);
    expect(result.warnings.some((w) => w.includes('ai-translation-not-applied') && w.includes('Semantic Anchor Bank'))).toBe(true);
    expect(result.candidates.some((c) => c.termId === sab.termId)).toBe(false);

    // OVS: English-only approved term receives AI Chinese -> origin 'ai' + pending (re-opened), never source-provided
    const ovsAfter = getTerm(dir, PID, imported.termId) as TermRecord;
    expect(ovsAfter.chinese).toBe('开放词汇分割');
    expect(ovsAfter.origin).toBe('ai');
    expect(ovsAfter.reviewStatus).toBe('pending');
    expect(resolveTermTranslation(ovsAfter)).toEqual({ translation: '开放词汇分割', source: 'ai-suggestion', confirmed: false });
    expect(result.candidates.some((c) => c.termId === imported.termId && c.reviewStatus === 'pending')).toBe(true);
    expect(result.updated).toBeGreaterThanOrEqual(2);

    // prompt before review: OVS translation is only a pending suggestion, never in the confirmed block
    const before = promptTerms(dir, PID, {});
    expect(before.confirmed.map((c) => c.english)).toEqual(['Semantic Anchor Bank']);
    expect(before.confirmed[0].chinese).toBe('语义锚库');
    expect(before.pending.map((c) => c.english)).toContain('open-vocabulary segmentation');
    expect(before.text).toContain('开放词汇分割');
    expect(before.text.indexOf('开放词汇分割')).toBeGreaterThan(before.text.indexOf('待确认'));

    // explicit approval confirms the AI-origin translation
    const approved = reviewTerm(dir, PID, imported.termId, { action: 'approve' });
    expect(approved.term.reviewStatus).toBe('approved');
    expect(resolveTermTranslation(approved.term)).toEqual({ translation: '开放词汇分割', source: 'approved', confirmed: true });
    const after = promptTerms(dir, PID, {});
    expect(after.confirmed.map((c) => c.english)).toContain('open-vocabulary segmentation');
  });

  it('skips candidates matching rejected terms and never resurrects them', async () => {
    const dir = makeTempDir();
    const rejected = saveTerm(dir, PID, { english: 'Anchor Alignment Module', origin: 'literature', reviewStatus: 'pending' });
    const rejectedAfter = reviewTerm(dir, PID, rejected.termId, { action: 'reject' }).term;
    const result = await extractTermCandidates(dir, PID, { chunks: sampleChunks() });
    expect(result.candidates.some((c) => c.english === 'Anchor Alignment Module')).toBe(false);
    expect(result.warnings.some((w) => w.includes('skipped-rejected') && w.includes('Anchor Alignment Module'))).toBe(true);
    expect(result.skipped).toBe(1);
    const after = getTerm(dir, PID, rejected.termId) as TermRecord;
    expect(after.reviewStatus).toBe('rejected');
    expect(after.version).toBe(rejectedAfter.version);
  });

  it('persists AI enrichment with AI origin and verified sources; re-extraction does not duplicate', async () => {
    const dir = makeTempDir();
    const chunks = sampleChunks();
    let calls = 0;
    const model: TermModelSuggestionFn = async () => {
      calls += 1;
      return {
        suggestions: [
          { english: 'Semantic Anchor Bank', chinese: '语义锚库' },
          {
            english: 'open-vocabulary segmentation',
            definition: 'Open-vocabulary segmentation assigns pixels to an open vocabulary.',
            quote: 'open-vocabulary segmentation (OVS)',
            chunkId: 'c2',
          },
          { english: 'Anchor Alignment Module', definition: 'Fake', quote: 'not in any chunk', chunkId: 'c2' },
        ],
      };
    };
    const first = await extractTermCandidates(dir, PID, { chunks, model });
    expect(calls).toBe(1);
    expect(first.created).toBe(8);
    const sab = listTerms(dir, PID).find((t) => t.english === 'Semantic Anchor Bank') as TermRecord;
    expect(sab.chinese).toBe('语义锚库');
    expect(sab.origin).toBe('ai');
    expect(sab.reviewStatus).toBe('pending');
    const ovs = listTerms(dir, PID).find((t) => t.english === 'open-vocabulary segmentation') as TermRecord;
    expect(ovs.origin).toBe('ai');
    expect(ovs.reviewStatus).toBe('pending');
    expect(ovs.definition).toBe('Open-vocabulary segmentation assigns pixels to an open vocabulary.');
    expect(ovs.sourceReferences.map((r) => r.quote)).toContain('open-vocabulary segmentation (OVS)');
    const aam = listTerms(dir, PID).find((t) => t.english === 'Anchor Alignment Module') as TermRecord;
    expect(aam.origin).toBe('literature');
    expect(aam.definition).toBe('Our Anchor Alignment Module improves results.');

    const second = await extractTermCandidates(dir, PID, { chunks, model });
    expect(calls).toBe(2);
    expect(second.created).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.skipped).toBe(8);
    expect(listTerms(dir, PID)).toHaveLength(8);
    expect((listTerms(dir, PID).find((t) => t.english === 'Semantic Anchor Bank') as TermRecord).termId).toBe(sab.termId);
  });
});

/* ========================================================================== */
/* 4. Review workflow, merge, conflicts and translation priority              */
/* ========================================================================== */

describe('review workflow, merge and conflict detection', () => {
  it('approves, rejects, reopens and enforces optimistic concurrency', () => {
    const dir = makeTempDir();
    const created = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚点库', origin: 'ai', reviewStatus: 'pending', confidence: 0.7 });
    expect(created.reviewStatus).toBe('pending');
    const approved = reviewTerm(dir, PID, created.termId, { action: 'approve', preferredTranslation: '语义锚库', addAliases: ['Semantic Anchor Memory'], expectedVersion: 1 });
    expect(approved.term.reviewStatus).toBe('approved');
    expect(approved.term.version).toBe(2);
    expect(approved.term.preferredTranslation).toBe('语义锚库');
    expect(approved.term.aliases).toEqual(['Semantic Anchor Memory']);
    expect(approved.term.origin).toBe('ai'); // provenance retained; approval is explicit
    expect(approved.term.confidence).toBe(0.7); // review keeps extraction confidence
    expect(approved.conflicts).toEqual([]);
    expect(approved.terms?.find((t) => t.termId === created.termId)?.reviewStatus).toBe('approved');

    // stale expectedVersion rejected without changing anything
    expectApiError(() => reviewTerm(dir, PID, created.termId, { action: 'reject', expectedVersion: 1 }), 409, 'term-version-conflict');
    expect(getTerm(dir, PID, created.termId)?.reviewStatus).toBe('approved');

    const rejected = reviewTerm(dir, PID, created.termId, { action: 'reject', expectedVersion: 2 });
    expect(rejected.term.reviewStatus).toBe('rejected');
    expect(rejected.term.version).toBe(3);
    // rejected terms are excluded from prompt output
    const emptyPrompt = promptTerms(dir, PID, {});
    expect(emptyPrompt.confirmed).toEqual([]);
    expect(emptyPrompt.pending).toEqual([]);
    expect(emptyPrompt.text).toBe('');

    // string action + options form; re-open then approve with a reviewer-edited Chinese value
    const reopened = reviewTerm(dir, PID, created.termId, 'pending', { notes: 'recheck' });
    expect(reopened.term.reviewStatus).toBe('pending');
    expect(reopened.term.notes).toBe('recheck');
    const final = reviewTerm(dir, PID, created.termId, 'approve', { chinese: '语义锚点库2', expectedVersion: reopened.term.version });
    expect(final.term.reviewStatus).toBe('approved');
    expect(final.term.chinese).toBe('语义锚点库2');
    // facade-compatible `aliases` field
    const withAlias = reviewTerm(dir, PID, created.termId, { action: 'approve', aliases: ['Anchor Bank'], expectedVersion: final.term.version });
    expect(withAlias.term.aliases).toContain('Anchor Bank');
    expect(withAlias.term.version).toBe(final.term.version + 1);

    // no-op review does not bump the version
    const noop = reviewTerm(dir, PID, created.termId, { action: 'approve' });
    expect(noop.term.version).toBe(withAlias.term.version);

    expectApiError(() => reviewTerm(dir, PID, 'term-missing-1', { action: 'approve' }), 404, 'term-not-found');
    expectApiError(() => reviewTerm(dir, PID, created.termId, { action: 'merge' }), 400);
    expectApiError(() => reviewTerm(dir, PID, created.termId, { action: 'bogus' as never }), 400);
  });

  it('merges aliases/evidence into the target, moves translations only when the target has none, and marks merged', () => {
    const dir = makeTempDir();
    const target = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', origin: 'user', reviewStatus: 'approved' });
    const source = saveTerm(dir, PID, {
      english: 'Semantic Anchor Memory',
      abbreviation: 'SAM',
      aliases: ['Anchor Memory', 'Semantic Anchor Bank'],
      chinese: '语义锚记忆',
      definition: 'Memory variant.',
      sourceReferences: [{ quote: 'Semantic Anchor Memory is used.', literatureId: 'lit-a', page: 2 }],
      origin: 'literature',
      reviewStatus: 'pending',
    });
    const merged = mergeTerms(dir, PID, source.termId, target.termId);
    expect(merged.movedAliases).toEqual(['Semantic Anchor Memory', 'Anchor Memory', 'SAM']);
    expect(merged.movedTranslation).toBe(true);
    expect(merged.target.aliases).toEqual(['Semantic Anchor Memory', 'Anchor Memory', 'SAM']);
    expect(merged.target.chinese).toBe('语义锚记忆');
    expect(merged.target.abbreviation).toBe('SAB');
    expect(merged.target.definition).toBe('Memory variant.');
    expect(merged.target.sourceReferences).toEqual([{ quote: 'Semantic Anchor Memory is used.', literatureId: 'lit-a', page: 2 }]);
    expect(merged.target.version).toBe(target.version + 1);
    expect(merged.source.reviewStatus).toBe('merged');
    expect(merged.source.mergedInto).toBe(target.termId);
    expect(merged.source.version).toBe(source.version + 1);
    expect(merged.conflicts).toEqual([]);
    expect(merged.terms?.find((t) => t.termId === source.termId)?.reviewStatus).toBe('merged');

    // idempotent repeat: no extra aliases, no version bump
    const again = mergeTerms(dir, PID, source.termId, target.termId);
    expect(again.movedAliases).toEqual([]);
    expect(again.target.aliases).toEqual(merged.target.aliases);
    expect(again.target.version).toBe(merged.target.version);

    // merged records are hidden when includeMerged:false, excluded from prompts
    expect(listTerms(dir, PID, { includeMerged: false }).map((t) => t.termId)).toEqual([target.termId]);
    const prompt = promptTerms(dir, PID, {});
    expect(prompt.confirmed.map((c) => c.english)).toEqual(['Semantic Anchor Bank']);
    expect(prompt.confirmed[0].chinese).toBe('语义锚记忆'); // moved Chinese is now part of the approved target
    expect(prompt.pending).toEqual([]);

    // reviewTerm merge delegation
    const source2 = saveTerm(dir, PID, { english: 'Anchor Bank Module', origin: 'literature', reviewStatus: 'pending' });
    const viaReview = reviewTerm(dir, PID, source2.termId, { action: 'merge', targetTermId: target.termId });
    expect(viaReview.merged).toBe(true);
    expect(viaReview.target?.aliases).toContain('Anchor Bank Module');
    expect(viaReview.term.reviewStatus).toBe('merged');
    expect(viaReview.term.mergedInto).toBe(target.termId);

    // target with an existing translation does not take the source's translation
    const targetExisting = saveTerm(dir, PID, { english: 'Cross-modal Alignment Graph', abbreviation: 'CAG', chinese: '跨模态对齐图', origin: 'user' });
    const source3 = saveTerm(dir, PID, { english: 'Cross Modal Alignment Network', chinese: '另一个译名', origin: 'literature', reviewStatus: 'pending' });
    const merged3 = mergeTerms(dir, PID, source3.termId, targetExisting.termId);
    expect(merged3.movedTranslation).toBe(false);
    expect(merged3.target.chinese).toBe('跨模态对齐图');
    expect(merged3.movedAliases).toContain('Cross Modal Alignment Network');

    // error cases
    expectApiError(() => mergeTerms(dir, PID, target.termId, target.termId), 400, 'invalid-merge');
    expectApiError(() => mergeTerms(dir, PID, source.termId, 'term-missing-1'), 404, 'term-not-found');
    const rejectedTarget = saveTerm(dir, PID, { english: 'Rejected Thing', origin: 'literature', reviewStatus: 'pending' });
    reviewTerm(dir, PID, rejectedTarget.termId, { action: 'reject' });
    expectApiError(() => mergeTerms(dir, PID, target.termId, rejectedTarget.termId), 409, 'target-rejected');
    const other = saveTerm(dir, PID, { english: 'Other Thing', origin: 'literature', reviewStatus: 'pending' });
    expectApiError(() => mergeTerms(dir, PID, source.termId, other.termId), 409, 'term-already-merged');
    expectApiError(() => mergeTerms(dir, PID, target.termId, other.termId, { expectedVersion: 1 }), 409, 'term-version-conflict');
  });

  it('detects abbreviation and alias conflicts and annotates listTerms', () => {
    const dir = makeTempDir();
    const a = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', origin: 'user' });
    const b = saveTerm(dir, PID, { english: 'Semantic Alignment Block', abbreviation: 'SAB', origin: 'user' });
    let conflicts = detectProjectTermConflicts(dir, PID);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ kind: 'abbreviation-conflict', severity: 'error', abbreviation: 'SAB' });
    expect([...conflicts[0].termIds].sort()).toEqual([a.termId, b.termId].sort());
    expect(conflicts[0].message).toContain('Semantic Anchor Bank');
    expect(conflicts[0].message).toContain('Semantic Alignment Block');

    let listed = listTerms(dir, PID);
    expect(listed.find((t) => t.termId === a.termId)?.conflict).toEqual({ abbreviation: ['SAB'], terms: [b.termId] });
    expect(listed.find((t) => t.termId === b.termId)?.conflict).toEqual({ abbreviation: ['SAB'], terms: [a.termId] });
    expect(detectTermConflicts(listed)).toHaveLength(1);

    // rejecting one side resolves the conflict
    reviewTerm(dir, PID, b.termId, { action: 'reject' });
    expect(detectProjectTermConflicts(dir, PID)).toEqual([]);
    expect(listTerms(dir, PID).find((t) => t.termId === a.termId)?.conflict).toBeUndefined();

    // alias conflict: alias equals another term's canonical English
    const c = saveTerm(dir, PID, { english: 'Anchor Memory', aliases: ['Semantic Anchor Bank'], origin: 'user' });
    conflicts = detectProjectTermConflicts(dir, PID);
    const aliasConflict = conflicts.find((x) => x.kind === 'alias-conflict');
    expect(aliasConflict).toBeTruthy();
    expect(aliasConflict?.severity).toBe('warn');
    expect([...(aliasConflict?.termIds ?? [])].sort()).toEqual([a.termId, c.termId].sort());
    expect(aliasConflict?.message).toContain('Semantic Anchor Bank');
    listed = listTerms(dir, PID);
    expect(listed.find((t) => t.termId === a.termId)?.conflict?.terms).toEqual([c.termId]);
    expect(listed.find((t) => t.termId === c.termId)?.conflict?.terms).toEqual([a.termId]);

    // shared alias between two unrelated terms
    const d = saveTerm(dir, PID, { english: 'Cross-modal Graph', aliases: ['Shared Alias'], origin: 'user' });
    const e = saveTerm(dir, PID, { english: 'Anchor Router', aliases: ['shared alias'], origin: 'user' });
    const shared = detectProjectTermConflicts(dir, PID).filter((x) => x.kind === 'alias-conflict');
    expect(shared.some((x) => x.termIds.includes(d.termId) && x.termIds.includes(e.termId))).toBe(true);
    expect(shared.find((x) => x.termIds.includes(d.termId) && x.termIds.includes(e.termId))?.message).toContain('Shared Alias');

    // same abbreviation with different casing still conflicts (b was rejected so the English name is free again)
    const f = saveTerm(dir, PID, { english: 'Semantic Alignment Block', abbreviation: 'sab', origin: 'user' });
    expect(detectProjectTermConflicts(dir, PID).some((x) => x.kind === 'abbreviation-conflict' && x.termIds.includes(a.termId) && x.termIds.includes(f.termId))).toBe(true);
    // merging the conflicting source into a removes it from conflict detection (and keeps its English as an alias)
    const mergedConflict = mergeTerms(dir, PID, f.termId, a.termId);
    expect(mergedConflict.target.aliases).toContain('Semantic Alignment Block');
    expect(detectProjectTermConflicts(dir, PID).some((x) => x.kind === 'abbreviation-conflict' && x.termIds.includes(a.termId) && x.termIds.includes(f.termId))).toBe(false);
    expect(detectProjectTermConflicts(dir, PID).some((x) => x.kind === 'abbreviation-conflict')).toBe(false);
  });

  it('resolves translation priority: user preferredTranslation > approved chinese > AI suggestion', () => {
    const make = (overrides: Partial<TermRecord>): TermRecord => ({
      termId: 'term-x1',
      projectId: PID,
      english: 'Term',
      chinese: '',
      abbreviation: '',
      aliases: [],
      definition: '',
      sourceReferences: [],
      confidence: 0.8,
      reviewStatus: 'approved',
      preferredTranslation: '',
      notes: '',
      version: 1,
      origin: 'user',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      ...overrides,
    });
    expect(resolveTermTranslation(make({ chinese: '旧译', preferredTranslation: '首选' }))).toEqual({ translation: '首选', source: 'preferred', confirmed: true });
    expect(resolveTermTranslation(make({ chinese: '确认译' }))).toEqual({ translation: '确认译', source: 'approved', confirmed: true });
    expect(resolveTermTranslation(make({}))).toEqual({ translation: '', source: 'none', confirmed: true });
    expect(resolveTermTranslation(make({ reviewStatus: 'pending', chinese: 'AI译', origin: 'ai' }))).toEqual({ translation: 'AI译', source: 'ai-suggestion', confirmed: false });
    expect(resolveTermTranslation(make({ reviewStatus: 'pending', chinese: '导入译', origin: 'imported' }))).toEqual({ translation: '导入译', source: 'pending', confirmed: false });
    expect(resolveTermTranslation(make({ reviewStatus: 'pending', chinese: '候选译', preferredTranslation: '用户偏好', origin: 'ai' }))).toEqual({ translation: '用户偏好', source: 'preferred', confirmed: false });
    expect(resolveTermTranslation(make({ reviewStatus: 'rejected', chinese: 'x', preferredTranslation: 'y' }))).toEqual({ translation: '', source: 'none', confirmed: false });
    expect(resolveTermTranslation(make({ reviewStatus: 'merged', chinese: 'x' }))).toEqual({ translation: '', source: 'none', confirmed: false });
  });
});

/* ========================================================================== */
/* 5. Prompt glossary export                                                  */
/* ========================================================================== */

function seedPromptBank(dir: string): void {
  saveTerm(dir, PID, {
    english: 'Semantic Anchor Bank',
    abbreviation: 'SAB',
    chinese: '语义锚点库',
    preferredTranslation: '语义锚库',
    definition: 'A memory module for retrieval.',
    origin: 'user',
  });
  saveTerm(dir, PID, { english: 'open-vocabulary segmentation', abbreviation: 'OVS', chinese: '开放词汇分割', origin: 'imported', reviewStatus: 'approved' });
  saveTerm(dir, PID, { english: 'Anchor Alignment Module', abbreviation: 'AAM', origin: 'user' });
  saveTerm(dir, PID, { english: 'Anchor Router', abbreviation: 'AR', chinese: '锚路由', origin: 'ai', reviewStatus: 'pending', confidence: 0.7 });
  saveTerm(dir, PID, { english: 'Pending Imported Term', chinese: '待定导入', origin: 'imported', reviewStatus: 'pending' });
  saveTerm(dir, PID, { english: 'Unconfirmed Empty', origin: 'literature', reviewStatus: 'pending' });
  saveTerm(dir, PID, { english: 'User Preferred Pending', chinese: 'AI候选译', preferredTranslation: '用户偏好', origin: 'ai', reviewStatus: 'pending', confidence: 0.6 });
  const rejected = saveTerm(dir, PID, { english: 'Rejected Term', chinese: '拒绝译', origin: 'user' });
  reviewTerm(dir, PID, rejected.termId, { action: 'reject' });
  // merge a pending duplicate into an approved term that already has a translation:
  // the source is excluded from prompts and its Chinese is NOT moved over the confirmed one.
  const sabTarget = listTerms(dir, PID).find((t) => t.english === 'Semantic Anchor Bank') as TermRecord;
  const mergedSource = saveTerm(dir, PID, { english: 'Merged Source', chinese: '合并源', origin: 'literature', reviewStatus: 'pending' });
  mergeTerms(dir, PID, mergedSource.termId, sabTarget.termId);
}

describe('promptTerms', () => {
  it('returns confirmed approved terms first and pending suggestions in a clearly separated section', () => {
    const dir = makeTempDir();
    seedPromptBank(dir);
    const prompt = promptTerms(dir, PID, {});
    expect(prompt.projectId).toBe(PID);
    expect(prompt.confirmed.map((c) => c.english)).toEqual(['Semantic Anchor Bank', 'open-vocabulary segmentation', 'Anchor Alignment Module']);
    expect(prompt.confirmed[0]).toMatchObject({ english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚库', translationSource: 'preferred', confirmed: true });
    expect(prompt.confirmed[1]).toMatchObject({ english: 'open-vocabulary segmentation', abbreviation: 'OVS', chinese: '开放词汇分割', translationSource: 'approved', confirmed: true });
    expect(prompt.confirmed[2]).toMatchObject({ english: 'Anchor Alignment Module', chinese: '', translationSource: 'none', confirmed: true });

    expect(prompt.pending.map((c) => c.english)).toEqual(['User Preferred Pending', 'Pending Imported Term', 'Anchor Router']);
    expect(prompt.pending.find((c) => c.english === 'Anchor Router')).toMatchObject({ chinese: '锚路由', translationSource: 'ai-suggestion', confirmed: false });
    expect(prompt.pending.find((c) => c.english === 'Pending Imported Term')).toMatchObject({ chinese: '待定导入', translationSource: 'pending', confirmed: false });
    expect(prompt.pending.find((c) => c.english === 'User Preferred Pending')).toMatchObject({ chinese: '用户偏好', translationSource: 'preferred', confirmed: false });
    // pending without any translation, rejected and merged terms are omitted
    for (const absent of ['Unconfirmed Empty', 'Rejected Term', 'Merged Source']) {
      expect(prompt.text).not.toContain(absent);
      expect(prompt.confirmed.map((c) => c.english)).not.toContain(absent);
      expect(prompt.pending.map((c) => c.english)).not.toContain(absent);
    }

    // confirmed block uses preferred translation and never shows the superseded chinese candidate
    const confirmedHeader = '[已确认术语 — 请统一使用以下译法]';
    const pendingHeader = '[待确认翻译建议 — 尚未确认，仅供建议，请勿当作已确认术语或来源事实]';
    expect(prompt.text).toContain(confirmedHeader);
    expect(prompt.text).toContain('- Semantic Anchor Bank (SAB) => 语义锚库');
    expect(prompt.text).not.toContain('语义锚点库');
    expect(prompt.text).toContain('- open-vocabulary segmentation (OVS) => 开放词汇分割');
    expect(prompt.text).toContain('- Anchor Alignment Module (AAM) => （暂无已确认译名）');
    expect(prompt.text).toContain(pendingHeader);
    expect(prompt.text).toContain('- Anchor Router (AR) => 锚路由 [AI 建议，待确认]');
    expect(prompt.text).toContain('- Pending Imported Term => 待定导入 [待确认建议]');
    expect(prompt.text).toContain('- User Preferred Pending => 用户偏好 [用户指定译法，待确认]');
    expect(prompt.text).not.toContain('AI候选译');
    // pending suggestions appear only after the pending header, never inside the confirmed block
    const pendingIndex = prompt.text.indexOf(pendingHeader);
    const confirmedIndex = prompt.text.indexOf(confirmedHeader);
    expect(confirmedIndex).toBeGreaterThanOrEqual(0);
    expect(pendingIndex).toBeGreaterThan(confirmedIndex);
    expect(prompt.text.indexOf('Anchor Router')).toBeGreaterThan(pendingIndex);
    expect(prompt.text.indexOf('pending') === -1 || prompt.text.indexOf('Anchor Router') > pendingIndex).toBe(true);

    expect(prompt.stats).toMatchObject({ total: 7, confirmed: 3, pending: 3, omittedConfirmed: 0, omittedPending: 0, truncated: false });
    expect(prompt.stats.chars).toBe(prompt.text.length);
    // definitions are opt-in
    expect(prompt.text).not.toContain('A memory module for retrieval.');
    const withDefs = promptTerms(dir, PID, { includeDefinitions: true });
    expect(withDefs.text).toContain('A memory module for retrieval.');
  });

  it('supports English labels, pending opt-out, limits and focusText ranking', () => {
    const dir = makeTempDir();
    seedPromptBank(dir);
    const en = promptTerms(dir, PID, { locale: 'en' });
    expect(en.text).toContain('[Confirmed terminology — use these translations consistently]');
    expect(en.text).toContain('[Pending translation suggestions — unconfirmed; do not treat as confirmed or source-provided]');
    expect(en.text).toContain('- Anchor Router (AR) => 锚路由 [AI suggestion, pending review]');
    expect(en.text).toContain('- Anchor Alignment Module (AAM) => (no confirmed translation)');

    const noPending = promptTerms(dir, PID, { includePending: false });
    expect(noPending.pending).toEqual([]);
    expect(noPending.text).not.toContain('待确认翻译建议');
    expect(noPending.text).not.toContain('Anchor Router');
    expect(noPending.stats.pending).toBe(0);
    expect(noPending.stats.omittedPending).toBe(3);

    const limitedPending = promptTerms(dir, PID, { pendingLimit: 1 });
    expect(limitedPending.pending.map((c) => c.english)).toEqual(['User Preferred Pending']);
    expect(limitedPending.stats.omittedPending).toBe(2);

    const limitedApproved = promptTerms(dir, PID, { maxTerms: 1 });
    expect(limitedApproved.confirmed.map((c) => c.english)).toEqual(['Semantic Anchor Bank']);
    expect(limitedApproved.stats.omittedConfirmed).toBe(2);
    expect(limitedApproved.text).not.toContain('open-vocabulary segmentation');

    const focused = promptTerms(dir, PID, { focusText: 'We improve open-vocabulary segmentation with the Anchor Router.' });
    expect(focused.confirmed[0].english).toBe('open-vocabulary segmentation');
    expect(focused.pending[0].english).toBe('Anchor Router');
  });

  it('respects maxChars and prioritizes confirmed terms within the budget', () => {
    const dir = makeTempDir();
    seedPromptBank(dir);
    const prompt = promptTerms(dir, PID, { maxChars: 80 });
    expect(prompt.text.length).toBeLessThanOrEqual(80);
    expect(prompt.stats.truncated).toBe(true);
    expect(prompt.confirmed.map((c) => c.english)).toEqual(['Semantic Anchor Bank']);
    expect(prompt.stats.omittedConfirmed).toBe(2);
    expect(prompt.pending).toEqual([]);
    expect(prompt.stats.omittedPending).toBe(3);
    expect(prompt.text).toContain('Semantic Anchor Bank');
    expect(prompt.text).not.toContain('Anchor Router');
  });

  it('returns an empty prompt for a project without terms', () => {
    const dir = makeTempDir();
    const prompt = promptTerms(dir, PID, {});
    expect(prompt.confirmed).toEqual([]);
    expect(prompt.pending).toEqual([]);
    expect(prompt.text).toBe('');
    expect(prompt.stats).toMatchObject({ total: 0, confirmed: 0, pending: 0, omittedConfirmed: 0, omittedPending: 0, chars: 0, truncated: false });
  });
});

/* ========================================================================== */
/* 6. Consistency checks over LaTeX sources                                   */
/* ========================================================================== */

function fixtureFiles(): Array<{ path: string; content: string }> {
  return [
    { path: 'main.tex', content: readFixture('consistency-main.tex') },
    { path: 'sections/analysis.tex', content: readFixture('consistency-analysis.tex') },
  ];
}

function seedConsistencyTerms(dir: string): Record<string, TermRecord> {
  const sab = saveTerm(dir, PID, {
    english: 'Semantic Anchor Bank',
    abbreviation: 'SAB',
    chinese: '语义锚点库',
    preferredTranslation: '语义锚库',
    aliases: ['Semantic Anchor Memory'],
    origin: 'user',
  });
  const ovs = saveTerm(dir, PID, { english: 'open-vocabulary segmentation', abbreviation: 'OVS', origin: 'user' });
  const cag = saveTerm(dir, PID, { english: 'Cross-modal Alignment Graph', abbreviation: 'CAG', origin: 'user' });
  const aam = saveTerm(dir, PID, {
    english: 'Anchor Alignment Module',
    abbreviation: 'AAM',
    chinese: '锚点对齐模块',
    preferredTranslation: '锚点对齐模块',
    origin: 'user',
  });
  return { sab, ovs, cag, aam };
}

describe('checkTermConsistency', () => {
  it('reports first-use full form, undefined abbreviation, translation, alias and preferred-term issues', () => {
    const dir = makeTempDir();
    const terms = seedConsistencyTerms(dir);
    const report = checkTermConsistency(dir, PID, { files: fixtureFiles() });
    expect(report.projectId).toBe(PID);
    expect(report.checkedFiles).toEqual(['main.tex', 'sections/analysis.tex']);
    expect(report.ok).toBe(false);
    expect(Number.isNaN(Date.parse(report.generatedAt))).toBe(false);

    const firstUse = issueByKind(report.issues, 'first-use-full-form');
    expect(firstUse).toHaveLength(1);
    expect(firstUse[0]).toMatchObject({
      severity: 'warn',
      file: 'main.tex',
      line: 4,
      termId: terms.ovs.termId,
    });
    expect(firstUse[0].message).toContain('OVS');
    expect(firstUse[0].message).toContain('open-vocabulary segmentation');
    expect(firstUse[0].suggestion).toContain('open-vocabulary segmentation (OVS)');

    const undefinedAbbr = issueByKind(report.issues, 'abbreviation-undefined');
    expect(undefinedAbbr).toHaveLength(1);
    expect(undefinedAbbr[0]).toMatchObject({
      severity: 'warn',
      file: 'main.tex',
      line: 9,
      termId: terms.cag.termId,
    });
    expect(undefinedAbbr[0].message).toContain('CAG');
    expect(undefinedAbbr[0].message).toContain('Cross-modal Alignment Graph');

    const translation = issueByKind(report.issues, 'inconsistent-translation');
    expect(translation).toHaveLength(1);
    expect(translation[0]).toMatchObject({
      severity: 'warn',
      file: 'main.tex',
      line: 5,
      termId: terms.sab.termId,
    });
    expect(translation[0].message).toContain('语义锚点库');
    expect(translation[0].message).toContain('语义锚库');
    expect(translation[0].suggestion).toBe('Replace "语义锚点库" with "语义锚库".');

    const alias = issueByKind(report.issues, 'alias-variant');
    expect(alias).toHaveLength(1);
    expect(alias[0]).toMatchObject({ severity: 'warn', file: 'main.tex', line: 6, termId: terms.sab.termId });
    expect(alias[0].message).toContain('Semantic Anchor Memory');
    expect(alias[0].suggestion).toBe('Replace "Semantic Anchor Memory" with "Semantic Anchor Bank".');

    // AAM: English term appears, Chinese text exists, but the preferred translation is never used -> info only
    const unused = issueByKind(report.issues, 'preferred-term-unused');
    expect(unused).toHaveLength(1);
    expect(unused[0]).toMatchObject({
      severity: 'info',
      file: 'sections/analysis.tex',
      line: 2,
      termId: terms.aam.termId,
    });
    expect(unused[0].message).toContain('锚点对齐模块');

    // no issues for the compliant terms
    expect(report.issues.some((i) => i.termId === terms.sab.termId && i.kind === 'first-use-full-form')).toBe(false);
    expect(report.issues.some((i) => i.termId === terms.sab.termId && i.kind === 'abbreviation-undefined')).toBe(false);
    expect(report.issues.some((i) => i.termId === terms.aam.termId && i.kind === 'first-use-full-form')).toBe(false);
    expect(report.issues.some((i) => i.kind === 'abbreviation-conflict')).toBe(false);
    expect(report.issues).toHaveLength(5);
  });

  it('reads project .tex files from disk in main + \\input order with correct line numbers', () => {
    const dir = makeTempDir();
    seedConsistencyTerms(dir);
    writeProjectFile(dir, PID, 'main.tex', readFixture('consistency-main.tex'));
    writeProjectFile(dir, PID, 'sections/analysis.tex', readFixture('consistency-analysis.tex'));
    // unrelated text file must not be inspected by default
    writeProjectFile(dir, PID, 'notes.md', 'CAG is mentioned in notes but not in tex.');
    const disk = checkTermConsistency(dir, PID);
    const injected = checkTermConsistency(dir, PID, { files: fixtureFiles() });
    expect(disk.checkedFiles).toEqual(['main.tex', 'sections/analysis.tex']);
    expect(disk.issues).toEqual(injected.issues);
    expect(disk.ok).toBe(false);
    // mainFile option picks another root entry, and \input ordering still applies
    writeProjectFile(dir, PID, 'sections/analysis.tex', readFixture('consistency-analysis.tex'));
    const alt = checkTermConsistency(dir, PID, { mainFile: 'sections/analysis.tex' });
    expect(alt.checkedFiles[0]).toBe('sections/analysis.tex');
    expect(alt.checkedFiles).toHaveLength(2);
  });

  it('lets injected files win over disk files', () => {
    const dir = makeTempDir();
    const terms = seedConsistencyTerms(dir);
    writeProjectFile(dir, PID, 'main.tex', 'Semantic Anchor Bank (SAB) is clean here. open-vocabulary segmentation (OVS) works. Cross-modal Alignment Graph (CAG) works. Anchor Alignment Module (AAM) works. 我们使用语义锚库和锚点对齐模块。');
    const clean = checkTermConsistency(dir, PID);
    expect(clean.checkedFiles).toEqual(['main.tex']);
    expect(clean.issues).toEqual([]);
    expect(clean.ok).toBe(true);

    const injected = checkTermConsistency(dir, PID, { files: fixtureFiles() });
    expect(injected.checkedFiles).toEqual(['main.tex', 'sections/analysis.tex']);
    expect(injected.issues.some((i) => i.kind === 'first-use-full-form' && i.termId === terms.ovs.termId)).toBe(true);
    expect(injected.ok).toBe(false);
  });

  it('supports selectedFiles, detectMainFile fallback and no-file projects', () => {
    const dir = makeTempDir();
    const terms = seedConsistencyTerms(dir);
    writeProjectFile(dir, PID, 'main.tex', readFixture('consistency-main.tex'));
    writeProjectFile(dir, PID, 'sections/analysis.tex', readFixture('consistency-analysis.tex'));
    writeProjectFile(dir, PID, 'appendix.tex', 'CAG is described in the appendix. Semantic Anchor Bank (SAB) is recalled.');

    // selecting only the analysis section: SAB is used there but its definition lives in main.tex
    const selected = checkTermConsistency(dir, PID, { selectedFiles: ['sections/analysis.tex'] });
    expect(selected.checkedFiles).toEqual(['sections/analysis.tex']);
    const sabUndefined = selected.issues.find((i) => i.kind === 'abbreviation-undefined' && i.termId === terms.sab.termId);
    expect(sabUndefined).toMatchObject({ file: 'sections/analysis.tex', line: 3, severity: 'warn' });
    // OVS is defined at its first use in this file -> no first-use issue
    expect(selected.issues.some((i) => i.kind === 'first-use-full-form')).toBe(false);
    // CAG only appears in main/appendix, not in the selected file
    expect(selected.issues.some((i) => i.termId === terms.cag.termId)).toBe(false);
    // no Chinese text in this selection -> no translation-specific issues
    expect(selected.issues.some((i) => i.kind === 'preferred-term-unused' || i.kind === 'inconsistent-translation')).toBe(false);
    expect(selected.issues).toHaveLength(1);
    expect(selected.ok).toBe(false);

    // adding a Chinese note file to the selection surfaces preferred-term-unused (info) for AAM
    writeProjectFile(dir, PID, 'notes-zh.tex', '我们使用 Anchor Alignment Module 并参考 SAB 做实验。\n');
    const selectedZh = checkTermConsistency(dir, PID, { selectedFiles: ['sections/analysis.tex', 'notes-zh.tex'] });
    expect(selectedZh.checkedFiles).toEqual(['sections/analysis.tex', 'notes-zh.tex']);
    const unusedAam = selectedZh.issues.find((i) => i.kind === 'preferred-term-unused' && i.termId === terms.aam.termId);
    expect(unusedAam).toMatchObject({ severity: 'info', file: 'sections/analysis.tex', line: 2 });

    // selectedFiles accepts a custom selection including main + analysis
    const both = checkTermConsistency(dir, PID, { selectedFiles: ['main.tex', 'sections/analysis.tex'] });
    expect(both.checkedFiles).toEqual(['main.tex', 'sections/analysis.tex']);
    expect(both.issues.some((i) => i.kind === 'first-use-full-form' && i.termId === terms.ovs.termId)).toBe(true);

    // no main.tex: detectMainFile falls back to paper.tex and follows \input
    const dir2 = makeTempDir();
    saveTerm(dir2, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', origin: 'user' });
    saveTerm(dir2, PID, { english: 'open-vocabulary segmentation', abbreviation: 'OVS', origin: 'user' });
    writeProjectFile(dir2, PID, 'paper.tex', '\\documentclass{article}\n\\begin{document}\n\\input{sections/intro}\n\\end{document}\n');
    writeProjectFile(dir2, PID, 'sections/intro.tex', 'Semantic Anchor Bank (SAB) works. We apply OVS to the benchmark.\n');
    writeProjectFile(dir2, PID, 'zzz-extra.tex', 'Nothing relevant here.\n');
    const auto = checkTermConsistency(dir2, PID);
    expect(auto.checkedFiles).toEqual(['paper.tex', 'sections/intro.tex', 'zzz-extra.tex']);
    const ovsIssue = auto.issues.find((i) => i.kind === 'abbreviation-undefined' && i.termId !== undefined);
    expect(ovsIssue).toMatchObject({ file: 'sections/intro.tex', line: 1 });
    expect(ovsIssue?.message).toContain('OVS');

    // injected paths are validated (no traversal)
    expectApiError(() => checkTermConsistency(dir, PID, { files: [{ path: '../escape.tex', content: 'x' }] }), 400, 'invalid-path');
    expectApiError(() => checkTermConsistency(dir, PID, { files: [{ path: '/abs.tex', content: 'x' }] }), 400, 'invalid-path');

    // empty project -> no files, clean report
    const dir3 = makeTempDir();
    const empty = checkTermConsistency(dir3, PID);
    expect(empty).toMatchObject({ projectId: PID, checkedFiles: [], issues: [], ok: true });
    const emptyInjected = checkTermConsistency(dir3, PID, { files: [] });
    expect(emptyInjected.checkedFiles).toEqual([]);
    expect(emptyInjected.ok).toBe(true);
  });

  it('ignores comments, citations, labels and math; distinguishes first-use vs undefined', () => {
    const dir = makeTempDir();
    const sab = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', origin: 'user' });
    // comment-only definition does not count; full form only in a comment -> undefined
    const commentOnly = checkTermConsistency(dir, PID, {
      files: [{ path: 'main.tex', content: '% Semantic Anchor Bank (SAB) in a comment\nSAB is used in prose.\n' }],
    });
    expect(commentOnly.issues).toHaveLength(1);
    expect(commentOnly.issues[0]).toMatchObject({ kind: 'abbreviation-undefined', severity: 'warn', file: 'main.tex', line: 2, termId: sab.termId });

    // citations, labels, equations and comments do not count as uses
    const nonProse = checkTermConsistency(dir, PID, {
      files: [
        {
          path: 'main.tex',
          content: [
            'Semantic Anchor Bank (SAB) is introduced.',
            'See \\cite{SAB} and \\label{SAB}.',
            '\\begin{equation}',
            'SAB = 1',
            '\\end{equation}',
            '% SAB SAB in a comment',
            '',
          ].join('\n'),
        },
      ],
    });
    expect(nonProse.issues).toEqual([]);
    expect(nonProse.ok).toBe(true);

    // full form appears earlier without parenthetical definition -> first-use-full-form
    const loose = checkTermConsistency(dir, PID, {
      files: [{ path: 'main.tex', content: 'Semantic Anchor Bank is our method.\nSAB is fast.\n' }],
    });
    expect(loose.issues).toHaveLength(1);
    expect(loose.issues[0]).toMatchObject({ kind: 'first-use-full-form', file: 'main.tex', line: 2, severity: 'warn' });

    // definition appears after the first bare use -> first-use-full-form at the first use
    const late = checkTermConsistency(dir, PID, {
      files: [{ path: 'main.tex', content: 'SAB is fast.\nOur Semantic Anchor Bank (SAB) is new.\n' }],
    });
    expect(late.issues).toHaveLength(1);
    expect(late.issues[0]).toMatchObject({ kind: 'first-use-full-form', file: 'main.tex', line: 1, severity: 'warn' });

    // acronym-first definition at first use is accepted; hyphen/space variation is tolerated
    const acronymFirst = checkTermConsistency(dir, PID, {
      files: [{ path: 'main.tex', content: 'SAB (Semantic Anchor Bank) is our method. SAB is fast.\n' }],
    });
    expect(acronymFirst.issues).toEqual([]);
    const hyphenVariant = checkTermConsistency(dir, PID, {
      files: [{ path: 'main.tex', content: 'semantic anchor bank (SAB) is our method.\n' }],
    });
    expect(hyphenVariant.issues).toEqual([]);
  });

  it('orders multi-file first use: an earlier definition makes later first use compliant', () => {
    const dir = makeTempDir();
    const ovs = saveTerm(dir, PID, { english: 'open-vocabulary segmentation', abbreviation: 'OVS', origin: 'user' });
    const good = checkTermConsistency(dir, PID, {
      files: [
        { path: 'main.tex', content: '\\section{Intro}\nWe study open-vocabulary segmentation (OVS).\n' },
        { path: 'sections/method.tex', content: 'OVS is applied to every image.\n' },
      ],
    });
    expect(good.issues).toEqual([]);
    expect(good.ok).toBe(true);
    // with files in reverse order (no main.tex) the first use comes before the definition
    const bad = checkTermConsistency(dir, PID, {
      files: [
        { path: 'a-use.tex', content: 'OVS is applied to every image.\n' },
        { path: 'b-def.tex', content: 'We study open-vocabulary segmentation (OVS).\n' },
      ],
    });
    expect(bad.issues).toHaveLength(1);
    expect(bad.issues[0]).toMatchObject({ kind: 'first-use-full-form', file: 'a-use.tex', line: 1, termId: ovs.termId });
  });

  it('checks preferred translation vs variants, Chinese aliases and overlap handling', () => {
    const dir = makeTempDir();
    const sab = saveTerm(dir, PID, {
      english: 'Semantic Anchor Bank',
      abbreviation: 'SAB',
      chinese: '语义锚点库',
      preferredTranslation: '语义锚库',
      origin: 'user',
    });
    // variant only, no preferred usage -> inconsistent-translation; no unused info because a variant was used
    const variantOnly = checkTermConsistency(dir, PID, { files: [{ path: 'main.tex', content: '我们在实验中使用语义锚点库。\n' }] });
    expect(variantOnly.issues).toHaveLength(1);
    expect(variantOnly.issues[0]).toMatchObject({ kind: 'inconsistent-translation', severity: 'warn', file: 'main.tex', line: 1, termId: sab.termId });
    expect(variantOnly.issues[0].suggestion).toBe('Replace "语义锚点库" with "语义锚库".');

    // preferred + variant -> only the variant is flagged
    const mixed = checkTermConsistency(dir, PID, { files: [{ path: 'main.tex', content: '我们统一使用语义锚库，不再使用语义锚点库。\n' }] });
    expect(mixed.issues).toHaveLength(1);
    expect(mixed.issues[0].kind).toBe('inconsistent-translation');

    // preferred translation used -> clean
    const clean = checkTermConsistency(dir, PID, { files: [{ path: 'main.tex', content: '我们统一使用语义锚库。\n' }] });
    expect(clean.issues).toEqual([]);
    expect(clean.ok).toBe(true);

    // preferred translation unused in Chinese text where the English term appears -> info only
    const unused = checkTermConsistency(dir, PID, {
      files: [{ path: 'main.tex', content: 'Semantic Anchor Bank (SAB) 用于实验。\n' }],
    });
    const info = unused.issues.filter((i) => i.kind === 'preferred-term-unused');
    expect(info).toHaveLength(1);
    expect(info[0]).toMatchObject({ severity: 'info', line: 1, termId: sab.termId });
    expect(unused.ok).toBe(true);

    // English-only document: no translation issues at all
    const englishOnly = checkTermConsistency(dir, PID, { files: [{ path: 'main.tex', content: 'Semantic Anchor Bank (SAB) improves retrieval.\n' }] });
    expect(englishOnly.issues).toEqual([]);

    // a variant that is a substring of the preferred translation is not a separate usage
    const dir2 = makeTempDir();
    saveTerm(dir2, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚点', preferredTranslation: '语义锚点库', origin: 'user' });
    const substring = checkTermConsistency(dir2, PID, { files: [{ path: 'main.tex', content: '我们使用语义锚点库。\n' }] });
    expect(substring.issues).toEqual([]);
    expect(substring.ok).toBe(true);

    // a Chinese alias differing from the preferred translation is flagged as inconsistent
    const dir3 = makeTempDir();
    saveTerm(dir3, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', chinese: '语义锚库', aliases: ['语义锚点库'], origin: 'user' });
    const aliasVar = checkTermConsistency(dir3, PID, { files: [{ path: 'main.tex', content: '我们使用语义锚点库。\n' }] });
    expect(aliasVar.issues).toHaveLength(1);
    expect(aliasVar.issues[0]).toMatchObject({ kind: 'inconsistent-translation', severity: 'warn', termId: expect.any(String) });
    expect(aliasVar.issues[0].suggestion).toBe('Replace "语义锚点库" with "语义锚库".');

    // English alias checks skip occurrences overlapping the canonical English form
    const dir4 = makeTempDir();
    const bank = saveTerm(dir4, PID, { english: 'Semantic Anchor Bank', aliases: ['Anchor Bank'], origin: 'user' });
    const overlap = checkTermConsistency(dir4, PID, { files: [{ path: 'main.tex', content: 'Semantic Anchor Bank works well. Semantic Anchor Bank is strong.\n' }] });
    expect(overlap.issues).toEqual([]);
    const standalone = checkTermConsistency(dir4, PID, { files: [{ path: 'main.tex', content: 'Anchor Bank works well.\n' }] });
    expect(standalone.issues).toHaveLength(1);
    expect(standalone.issues[0]).toMatchObject({ kind: 'alias-variant', severity: 'warn', file: 'main.tex', line: 1, termId: bank.termId });
    expect(standalone.issues[0].suggestion).toBe('Replace "Anchor Bank" with "Semantic Anchor Bank".');
  });

  it('reports term-bank conflicts in the consistency report', () => {
    const dir = makeTempDir();
    const a = saveTerm(dir, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', origin: 'user' });
    saveTerm(dir, PID, { english: 'Semantic Alignment Block', abbreviation: 'SAB', origin: 'user' });
    const report = checkTermConsistency(dir, PID, { files: [{ path: 'main.tex', content: 'Semantic Anchor Bank (SAB) works.\n' }] });
    const conflicts = issueByKind(report.issues, 'abbreviation-conflict');
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ severity: 'error', termId: a.termId });
    expect(conflicts[0].file).toBeUndefined();
    expect(report.ok).toBe(false);
    // alias conflict is surfaced as an alias-variant warning
    const dir2 = makeTempDir();
    saveTerm(dir2, PID, { english: 'Semantic Anchor Bank', abbreviation: 'SAB', origin: 'user' });
    saveTerm(dir2, PID, { english: 'Anchor Memory', aliases: ['Semantic Anchor Bank'], origin: 'user' });
    const report2 = checkTermConsistency(dir2, PID, { files: [] });
    const aliasBank = report2.issues.find((i) => i.kind === 'alias-variant' && i.message.includes('Term bank alias conflict'));
    expect(aliasBank).toMatchObject({ severity: 'warn' });
    expect(report2.ok).toBe(false);
  });

  it('optionally flags unregistered undefined abbreviations while respecting allowlist and definitions', () => {
    const dir = makeTempDir();
    const content = [
      'We use GPU and ZXQ for speed. ZXQ is fast while GPU is common.',
      'QWE (Quick Widget Engine) is defined once. QWE runs well.',
      'ABC appears twice; ABC is unknown.',
      '',
    ].join('\n');
    const off = checkTermConsistency(dir, PID, { files: [{ path: 'notes.tex', content }] });
    expect(off.issues).toEqual([]);
    expect(off.ok).toBe(true);
    const on = checkTermConsistency(dir, PID, { files: [{ path: 'notes.tex', content }], detectUnregisteredAbbreviations: true });
    const flagged = issueByKind(on.issues, 'abbreviation-undefined');
    expect(flagged.map((i) => ({ line: i.line, message: i.message.split('"')[1] }))).toEqual([
      { line: 1, message: 'ZXQ' },
      { line: 3, message: 'ABC' },
    ]);
    expect(on.issues.some((i) => i.message.includes('GPU'))).toBe(false);
    expect(on.issues.some((i) => i.message.includes('QWE'))).toBe(false);
    expect(on.issues.every((i) => i.severity === 'warn')).toBe(true);
    expect(on.ok).toBe(false);
  });
});

/* ========================================================================== */
/* 7. CSV / JSON import and export                                            */
/* ========================================================================== */

function seedExportBank(dir: string): Record<string, TermRecord> {
  const userTerm = saveTerm(dir, PID, {
    english: 'Semantic Anchor Bank',
    abbreviation: 'SAB',
    chinese: '语义锚点库',
    preferredTranslation: '语义锚库',
    aliases: ['Semantic Anchor Memory', '语义锚记忆'],
    definition: 'A "memory" module, with commas, quotes & 中文。',
    notes: 'line one\nline two',
    sourceReferences: [{ quote: 'Semantic Anchor Bank (SAB) is proposed.', literatureId: 'lit-a', literatureTitle: 'Anchor Paper', page: 3, chunkId: 'ch-1' }],
    origin: 'user',
  });
  const importedTerm = saveTerm(dir, PID, {
    english: 'open-vocabulary segmentation',
    abbreviation: 'OVS',
    chinese: '开放词汇分割',
    origin: 'imported',
    reviewStatus: 'approved',
    sourceReferences: [{ quote: 'open-vocabulary segmentation (OVS)', page: 1 }],
  });
  const aiTerm = saveTerm(dir, PID, { english: 'Anchor Router', abbreviation: 'AR', chinese: '锚路由', origin: 'ai', reviewStatus: 'pending', confidence: 0.7 });
  const mergeTarget = saveTerm(dir, PID, { english: 'Merge Target', origin: 'user', chinese: '合并目标' });
  const mergedSource = saveTerm(dir, PID, { english: 'Merged Source', chinese: '合并源', origin: 'literature', reviewStatus: 'pending' });
  mergeTerms(dir, PID, mergedSource.termId, mergeTarget.termId);
  const rejected = saveTerm(dir, PID, { english: 'Rejected Term', chinese: '拒绝译', origin: 'user' });
  reviewTerm(dir, PID, rejected.termId, { action: 'reject' });
  return { userTerm, importedTerm, aiTerm, mergeTarget, mergedSource, rejected };
}

function sortedTermsForCompare(terms: TermRecord[]): Array<Record<string, unknown>> {
  return [...terms]
    .sort((a, b) => (a.termId < b.termId ? -1 : a.termId > b.termId ? 1 : 0))
    .map((term) => {
      const { projectId: _projectId, conflict: _conflict, ...rest } = term;
      return rest as Record<string, unknown>;
    });
}

describe('CSV export and import', () => {
  it('exports RFC4180-ish CSV with quoting, BOM and provenance, and round-trips byte-identically', () => {
    const dir = makeTempDir();
    seedExportBank(dir);
    const exported = exportTerms(dir, PID, 'csv');
    expect(exported.format).toBe('csv');
    expect(exported.filename).toBe('terms-' + PID + '.csv');
    expect(exported.count).toBe(4); // approved + pending only; rejected + merged excluded
    expect(exported.content.startsWith('\uFEFFenglish,chinese,abbreviation,aliases,definition,preferredTranslation,reviewStatus,notes,source,origin\r\n')).toBe(true);
    expect(exported.content.endsWith('\r\n')).toBe(true);
    // quoting: embedded quotes doubled, commas/newlines quoted, aliases joined with '; '
    expect(exported.content).toContain('Semantic Anchor Bank,语义锚点库,SAB,Semantic Anchor Memory; 语义锚记忆,"A ""memory"" module, with commas, quotes & 中文。",语义锚库,approved,"line one\nline two","Anchor Paper, p.3: Semantic Anchor Bank (SAB) is proposed.",user');
    expect(exported.content).toContain('Anchor Router,锚路由,AR,,,,pending,,,ai');
    expect(exported.content).not.toContain('Rejected Term');
    // the merged source record is excluded, but its English was moved to the target as an alias
    expect(exported.content).not.toContain(',merged,');
    expect(exported.content).toContain('Merge Target,合并目标,,Merged Source,,,approved,,,user');

    // import into a fresh project
    const dirB = makeTempDir();
    const result = importTerms(dirB, PID_B, { format: 'csv', content: exported.content });
    expect(result).toMatchObject({ imported: 4, updated: 0, skipped: 0, errors: [], dryRun: false });
    const roundTrip = exportTerms(dirB, PID_B, 'csv');
    expect(roundTrip.content).toBe(exported.content);

    const imported = listTerms(dirB, PID_B);
    expect(imported).toHaveLength(4);
    expect(imported.every((t) => t.projectId === PID_B)).toBe(true);
    const userB = imported.find((t) => t.english === 'Semantic Anchor Bank') as TermRecord;
    expect(userB).toMatchObject({
      chinese: '语义锚点库',
      abbreviation: 'SAB',
      preferredTranslation: '语义锚库',
      definition: 'A "memory" module, with commas, quotes & 中文。',
      notes: 'line one\nline two',
      reviewStatus: 'approved',
      origin: 'user',
    });
    expect(userB.aliases).toEqual(['Semantic Anchor Memory', '语义锚记忆']);
    expect(userB.sourceReferences).toEqual([{ quote: 'Anchor Paper, p.3: Semantic Anchor Bank (SAB) is proposed.' }]);
    const importedB = imported.find((t) => t.english === 'open-vocabulary segmentation') as TermRecord;
    expect(importedB).toMatchObject({ chinese: '开放词汇分割', reviewStatus: 'approved', origin: 'imported' });
    expect(importedB.sourceReferences).toEqual([{ quote: 'p.1: open-vocabulary segmentation (OVS)' }]);
    const aiB = imported.find((t) => t.english === 'Anchor Router') as TermRecord;
    expect(aiB).toMatchObject({ chinese: '锚路由', reviewStatus: 'pending', origin: 'ai', confidence: 0.9 });
    expect(resolveTermTranslation(aiB)).toEqual({ translation: '锚路由', source: 'ai-suggestion', confirmed: false });
  });

  it('auto-detects format, supports the facade-style overload and alternate/reordered headers', () => {
    const dir = makeTempDir();
    const csv = 'chinese,english,abbr,alias,notes,status,origin,unknown\r\n译名,Alt Header Term,ALT,"a|b; c",note,approved,user,ignored\r\n';
    // string input: CSV sniffed
    const auto = importTerms(dir, PID, csv);
    expect(auto).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    const term = listTerms(dir, PID)[0];
    expect(term).toMatchObject({ english: 'Alt Header Term', chinese: '译名', abbreviation: 'ALT', notes: 'note', reviewStatus: 'approved', origin: 'user' });
    expect(term.aliases).toEqual(['a', 'b', 'c']);

    // facade-style overload: (dataDir, projectId, format, content)
    const dir2 = makeTempDir();
    const viaFacade = importTerms(dir2, PID, 'csv', 'english,chinese,reviewStatus\r\nFacade Term,立面术语,approved\r\n');
    expect(viaFacade).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(listTerms(dir2, PID)[0]).toMatchObject({ english: 'Facade Term', chinese: '立面术语', reviewStatus: 'approved', origin: 'imported' });

    // JSON string sniffed
    const dir3 = makeTempDir();
    const viaJsonString = importTerms(dir3, PID, JSON.stringify([{ english: 'JSON Array Term', chinese: '数组术语', reviewStatus: 'approved' }]));
    expect(viaJsonString).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [] });
    expect(listTerms(dir3, PID)[0]).toMatchObject({ english: 'JSON Array Term', chinese: '数组术语', reviewStatus: 'approved' });
  });

  it('reports malformed CSV rows individually and imports the valid ones', () => {
    const dir = makeTempDir();
    const csv = [
      '\uFEFFenglish,chinese,abbreviation,aliases,definition,preferredTranslation,reviewStatus,notes,source,origin',
      'Good Term,好术语,GT,"alias one; alias two",A definition,,pending,note,some source,',
      ',missing english,,,,,,,,',
      'Too Many Columns,多列,TMC,,,,pending,,,extra,extra2',
      'Bad Status,状态,BS,,,,bogus,,,',
      'Bad Abbrev,坏缩写,bad abbr,,,,pending,,,',
      'Approved Imported,导入确认,AI2,,,,approved,,,',
      'AI Row,AI 译名,AIR,,,,approved,,,ai',
      'English Only Approved,,EOA,,,,approved,,,',
      '"Unclosed quote,引号,UC,,,,pending,,,',
    ].join('\r\n') + '\r\n';
    const result = importTerms(dir, PID, { format: 'csv', content: csv });
    expect(result.imported).toBe(4);
    expect(result.updated).toBe(0);
    expect(result.skipped).toBe(5);
    expect(result.errors).toHaveLength(5);
    const joined = result.errors.join('\n');
    expect(joined).toContain('Row 3: english is required.');
    expect(joined).toContain('Row 4: too many columns');
    expect(joined).toContain('Row 5: invalid reviewStatus');
    expect(joined).toContain('Row 6: abbreviation');
    expect(joined).toContain('Row 10: unterminated quoted field.');

    const terms = listTerms(dir, PID);
    expect(terms.map((t) => t.english).sort()).toEqual(['AI Row', 'Approved Imported', 'English Only Approved', 'Good Term']);
    const good = terms.find((t) => t.english === 'Good Term') as TermRecord;
    expect(good).toMatchObject({ chinese: '好术语', abbreviation: 'GT', definition: 'A definition', notes: 'note', origin: 'imported', reviewStatus: 'pending' });
    expect(good.aliases).toEqual(['alias one', 'alias two']);
    expect(good.sourceReferences).toEqual([{ quote: 'some source' }]);
    expect(terms.find((t) => t.english === 'Approved Imported')).toMatchObject({ reviewStatus: 'approved', origin: 'imported' });
    // AI-derived row: approved column is ignored -> pending AI suggestion, not source-provided
    const aiRow = terms.find((t) => t.english === 'AI Row') as TermRecord;
    expect(aiRow).toMatchObject({ chinese: 'AI 译名', origin: 'ai', reviewStatus: 'pending' });
    expect(resolveTermTranslation(aiRow)).toEqual({ translation: 'AI 译名', source: 'ai-suggestion', confirmed: false });
    // English-only approved row: no Chinese invented, no source-provided translation
    const englishOnly = terms.find((t) => t.english === 'English Only Approved') as TermRecord;
    expect(englishOnly).toMatchObject({ chinese: '', origin: 'imported', reviewStatus: 'approved' });
    expect(resolveTermTranslation(englishOnly)).toEqual({ translation: '', source: 'none', confirmed: true });
  });

  it('rejects malformed CSV structure and invalid format', () => {
    const dir = makeTempDir();
    expectApiError(() => importTerms(dir, PID, { format: 'csv', content: '' }), 400, 'invalid-csv-header');
    expectApiError(() => importTerms(dir, PID, { format: 'csv', content: 'foo,bar\r\nx,y\r\n' }), 400, 'invalid-csv-header');
    expectApiError(() => importTerms(dir, PID, { format: 'csv', content: '"broken header\r\nfoo,bar\r\n' }), 400, 'invalid-csv-header');
    expectApiError(() => importTerms(dir, PID, { format: 'xml' as never, content: 'english\r\nx\r\n' }), 400, 'invalid-format');
    expectApiError(() => importTerms(dir, PID, undefined as never), 400);
    expect(listTerms(dir, PID)).toEqual([]);
  });

  it('updates existing terms, merges aliases/sources, never downgrades approved and protects AI Chinese', () => {
    const dir = makeTempDir();
    const existing = saveTerm(dir, PID, {
      english: 'Semantic Anchor Bank',
      abbreviation: 'SAB',
      chinese: '旧译',
      definition: 'old def',
      aliases: ['Old Alias'],
      origin: 'user',
    });
    const updateCsv = [
      'english,chinese,abbreviation,aliases,definition,preferredTranslation,reviewStatus,notes,source,origin',
      'Semantic Anchor Bank,新译,SAB,"New Alias; Old Alias",new def,首选译,approved,new note,new source text,',
    ].join('\r\n') + '\r\n';
    const r1 = importTerms(dir, PID, { format: 'csv', content: updateCsv });
    expect(r1).toMatchObject({ imported: 0, updated: 1, skipped: 0, errors: [] });
    const after = getTerm(dir, PID, existing.termId) as TermRecord;
    expect(after).toMatchObject({
      chinese: '新译',
      definition: 'new def',
      preferredTranslation: '首选译',
      notes: 'new note',
      reviewStatus: 'approved',
      origin: 'imported', // no origin column -> imported data provenance
      version: existing.version + 1,
    });
    expect(after.aliases).toEqual(['Old Alias', 'New Alias']);
    expect(after.sourceReferences).toEqual([{ quote: 'new source text' }]);
    // re-importing the same CSV is a no-op
    const r2 = importTerms(dir, PID, { format: 'csv', content: updateCsv });
    expect(r2).toMatchObject({ imported: 0, updated: 0, skipped: 1, errors: [] });
    expect(getTerm(dir, PID, existing.termId)?.version).toBe(after.version);

    // pending import row never downgrades an approved term
    const r3 = importTerms(dir, PID, { format: 'csv', content: 'english,chinese,reviewStatus\r\nSemantic Anchor Bank,,pending\r\n' });
    expect(r3).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(getTerm(dir, PID, existing.termId)?.reviewStatus).toBe('approved');

    // pending term can be approved by an explicit approved row
    const pendingTerm = saveTerm(dir, PID, { english: 'Pending Term', chinese: '待确认译', origin: 'user', reviewStatus: 'pending' });
    const r4 = importTerms(dir, PID, { format: 'csv', content: 'english,reviewStatus\r\nPending Term,approved\r\n' });
    expect(r4).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(getTerm(dir, PID, pendingTerm.termId)).toMatchObject({ reviewStatus: 'approved', chinese: '待确认译' });

    // AI-sourced Chinese is never promoted to confirmed by an English-only approved row
    const aiTerm = saveTerm(dir, PID, { english: 'AI Translation Term', chinese: 'AI建议译名', origin: 'ai', reviewStatus: 'pending' });
    const r5 = importTerms(dir, PID, { format: 'csv', content: 'english,reviewStatus,origin\r\nAI Translation Term,approved,\r\n' });
    expect(r5).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    const aiAfter = getTerm(dir, PID, aiTerm.termId) as TermRecord;
    expect(aiAfter).toMatchObject({ chinese: 'AI建议译名', origin: 'ai', reviewStatus: 'pending' });
    expect(resolveTermTranslation(aiAfter).source).toBe('ai-suggestion');
    // ...but an explicit user-supplied Chinese row confirms it
    const r6 = importTerms(dir, PID, { format: 'csv', content: 'english,chinese,reviewStatus\r\nAI Translation Term,人工确认译,approved\r\n' });
    expect(r6).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(getTerm(dir, PID, aiTerm.termId)).toMatchObject({ chinese: '人工确认译', origin: 'imported', reviewStatus: 'approved' });

    // rejected terms are only restored by an explicit non-AI approved row
    const rejected = saveTerm(dir, PID, { english: 'Rejected Restore', chinese: '拒绝译', origin: 'user' });
    reviewTerm(dir, PID, rejected.termId, { action: 'reject' });
    const r7 = importTerms(dir, PID, { format: 'csv', content: 'english,reviewStatus\r\nRejected Restore,pending\r\n' });
    expect(r7).toMatchObject({ imported: 0, updated: 0, skipped: 1 });
    expect(getTerm(dir, PID, rejected.termId)?.reviewStatus).toBe('rejected');
    const r8 = importTerms(dir, PID, { format: 'csv', content: 'english,chinese,reviewStatus\r\nRejected Restore,恢复译,approved\r\n' });
    expect(r8).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    expect(getTerm(dir, PID, rejected.termId)).toMatchObject({ reviewStatus: 'approved', chinese: '恢复译' });
    // restoring a rejected AI-origin term with an English-only approved row must not confirm its AI Chinese
    const rejectedAi = saveTerm(dir, PID, { english: 'Rejected AI Term', chinese: 'AI拒绝译', origin: 'ai', reviewStatus: 'pending' });
    reviewTerm(dir, PID, rejectedAi.termId, { action: 'reject' });
    const r8b = importTerms(dir, PID, { format: 'csv', content: 'english,reviewStatus\r\nRejected AI Term,approved\r\n' });
    expect(r8b).toMatchObject({ imported: 0, updated: 1, skipped: 0 });
    const restoredAi = getTerm(dir, PID, rejectedAi.termId) as TermRecord;
    expect(restoredAi).toMatchObject({ reviewStatus: 'pending', origin: 'ai', chinese: 'AI拒绝译' });
    expect(resolveTermTranslation(restoredAi).source).toBe('ai-suggestion');

    // dryRun validates and counts without writing
    const before = listTerms(dir, PID);
    const dry = importTerms(dir, PID, { format: 'csv', content: 'english,chinese\r\nDry Run Term,试运行\r\n', dryRun: true });
    expect(dry).toMatchObject({ imported: 1, updated: 0, skipped: 0, errors: [], dryRun: true });
    expect(listTerms(dir, PID)).toEqual(before);
  });

  it('honors explicit approval only for non-AI rows and preserves origin with an origin column', () => {
    const dir = makeTempDir();
    const csv = [
      'english,chinese,reviewStatus,origin',
      'Approved User,用户确认,approved,user',
      'Approved Imported,导入确认,approved,imported',
      'Approved AI,AI确认,approved,ai',
      'Pending AI,AI待定,pending,ai',
      'English Only AI,,approved,ai',
      'English Only User,,approved,user',
    ].join('\r\n') + '\r\n';
    const result = importTerms(dir, PID, { format: 'csv', content: csv });
    expect(result).toMatchObject({ imported: 6, updated: 0, skipped: 0, errors: [] });
    const byName = new Map(listTerms(dir, PID).map((t) => [t.english, t]));
    expect(byName.get('Approved User')).toMatchObject({ reviewStatus: 'approved', origin: 'user', chinese: '用户确认' });
    expect(byName.get('Approved Imported')).toMatchObject({ reviewStatus: 'approved', origin: 'imported', chinese: '导入确认' });
    expect(byName.get('Approved AI')).toMatchObject({ reviewStatus: 'pending', origin: 'ai', chinese: 'AI确认' });
    expect(byName.get('Pending AI')).toMatchObject({ reviewStatus: 'pending', origin: 'ai', chinese: 'AI待定' });
    expect(byName.get('English Only AI')).toMatchObject({ reviewStatus: 'pending', origin: 'ai', chinese: '' });
    expect(byName.get('English Only User')).toMatchObject({ reviewStatus: 'approved', origin: 'user', chinese: '' });
    // defaultReviewStatus only applies to rows without an explicit status and never to AI rows
    const dir2 = makeTempDir();
    const r2 = importTerms(dir2, PID, {
      format: 'csv',
      content: 'english,reviewStatus,origin\r\nNo Status,,user\r\nNo Status AI,,ai\r\nExplicit Pending,pending,user\r\n',
      defaultReviewStatus: 'approved',
    });
    expect(r2.imported).toBe(3);
    const byName2 = new Map(listTerms(dir2, PID).map((t) => [t.english, t]));
    expect(byName2.get('No Status')).toMatchObject({ reviewStatus: 'approved', origin: 'user' });
    expect(byName2.get('No Status AI')).toMatchObject({ reviewStatus: 'pending', origin: 'ai' });
    expect(byName2.get('Explicit Pending')).toMatchObject({ reviewStatus: 'pending' });
  });

  it('filters exports by status and includes rejected/merged only on request', () => {
    const dir = makeTempDir();
    seedExportBank(dir);
    expect(exportTerms(dir, PID, 'csv').count).toBe(4);
    expect(exportTerms(dir, PID, 'csv', { statuses: ['approved'] }).count).toBe(3);
    expect(exportTerms(dir, PID, 'csv', { statuses: ['pending'] }).count).toBe(1);
    const withRejected = exportTerms(dir, PID, 'csv', { includeRejected: true });
    expect(withRejected.count).toBe(5);
    expect(withRejected.content).toContain('Rejected Term');
    const withMerged = exportTerms(dir, PID, 'csv', { includeMerged: true, includeRejected: true });
    expect(withMerged.count).toBe(6);
    expect(withMerged.content).toContain('Merged Source');
    const json = exportTerms(dir, PID, 'json', { includeRejected: true });
    const parsed = JSON.parse(json.content);
    expect(parsed.terms.map((t: TermRecord) => t.reviewStatus).sort()).toEqual(['approved', 'approved', 'approved', 'pending', 'rejected']);
    // CSV without BOM on request
    expect(exportTerms(dir, PID, 'csv', { bom: false }).content.startsWith('english,chinese')).toBe(true);
    expectApiError(() => exportTerms(dir, PID, 'xml' as never), 400, 'invalid-format');
  });

  it('exports header-only CSV / empty JSON for an empty project', () => {
    const dir = makeTempDir();
    const csv = exportTerms(dir, PID, 'csv');
    expect(csv.count).toBe(0);
    expect(csv.content).toBe('\uFEFFenglish,chinese,abbreviation,aliases,definition,preferredTranslation,reviewStatus,notes,source,origin\r\n');
    const json = exportTerms(dir, PID, 'json');
    const parsed = JSON.parse(json.content);
    expect(parsed).toMatchObject({ formatVersion: 1, projectId: PID, terms: [] });
    expect(json.filename).toBe('terms-' + PID + '.json');
    // importing a header-only CSV is a valid no-op
    const result = importTerms(dir, PID, { format: 'csv', content: csv.content });
    expect(result).toMatchObject({ imported: 0, updated: 0, skipped: 0, errors: [] });
  });
});

describe('JSON export and import', () => {
  it('round-trips losslessly (terms, sourceReferences, timestamps, versions, origin, confidence)', () => {
    const dir = makeTempDir();
    seedExportBank(dir);
    const exported = exportTerms(dir, PID, 'json');
    expect(exported.format).toBe('json');
    expect(exported.filename).toBe('terms-' + PID + '.json');
    expect(exported.count).toBe(4);
    const parsed = JSON.parse(exported.content);
    expect(parsed.formatVersion).toBe(1);
    expect(parsed.projectId).toBe(PID);
    expect(Number.isNaN(Date.parse(parsed.exportedAt))).toBe(false);
    expect(parsed.terms).toHaveLength(4);
    const exportedUser = parsed.terms.find((t: TermRecord) => t.english === 'Semantic Anchor Bank');
    expect(exportedUser.source).toBe('Anchor Paper, p.3: Semantic Anchor Bank (SAB) is proposed.');
    expect(exportedUser.sourceReferences).toEqual([{ quote: 'Semantic Anchor Bank (SAB) is proposed.', literatureId: 'lit-a', literatureTitle: 'Anchor Paper', page: 3, chunkId: 'ch-1' }]);
    expect(exportedUser.createdAt).toBeTruthy();

    const dirB = makeTempDir();
    const result = importTerms(dirB, PID_B, { format: 'json', content: exported.content });
    expect(result).toMatchObject({ imported: 4, updated: 0, skipped: 0, errors: [] });
    const original = listTerms(dir, PID).filter((t) => parsed.terms.some((p: TermRecord) => p.termId === t.termId));
    const imported = listTerms(dirB, PID_B);
    expect(sortedTermsForCompare(imported)).toEqual(sortedTermsForCompare(original));
    // sourceReferences are preserved losslessly (no string-summary collapse as in CSV)
    const userB = imported.find((t) => t.english === 'Semantic Anchor Bank') as TermRecord;
    expect(userB.sourceReferences).toEqual([{ quote: 'Semantic Anchor Bank (SAB) is proposed.', literatureId: 'lit-a', literatureTitle: 'Anchor Paper', page: 3, chunkId: 'ch-1' }]);
    // explicitly approved AI-origin rows are kept pending on import into a fresh project
    const aiB = imported.find((t) => t.english === 'Anchor Router') as TermRecord;
    expect(aiB).toMatchObject({ origin: 'ai', reviewStatus: 'pending', chinese: '锚路由' });

    // re-importing the same JSON into the same project is a no-op
    const before = listTerms(dir, PID);
    const again = importTerms(dir, PID, { format: 'json', content: exported.content });
    expect(again).toMatchObject({ imported: 0, updated: 0, skipped: 4, errors: [] });
    expect(listTerms(dir, PID)).toEqual(before);
    // and into the fresh project as well
    const beforeB = listTerms(dirB, PID_B);
    const againB = importTerms(dirB, PID_B, { format: 'json', content: exported.content });
    expect(againB).toMatchObject({ imported: 0, updated: 0, skipped: 4, errors: [] });
    expect(listTerms(dirB, PID_B)).toEqual(beforeB);
  });

  it('enforces AI-derived pending status and English-only non-fabrication for JSON rows', () => {
    const dir = makeTempDir();
    const payload = {
      terms: [
        { english: 'AI Approved Export', chinese: 'AI确认译', origin: 'ai', reviewStatus: 'approved' },
        { english: 'User Approved Export', chinese: '用户确认译', origin: 'user', reviewStatus: 'approved' },
        { english: 'English Only AI', origin: 'ai', reviewStatus: 'approved' },
        { english: 'English Only User', origin: 'user', reviewStatus: 'approved' },
        { english: 'AI Pending', chinese: 'AI待定译', origin: 'ai', reviewStatus: 'pending', confidence: 0.65 },
      ],
    };
    const result = importTerms(dir, PID, { format: 'json', content: JSON.stringify(payload) });
    expect(result).toMatchObject({ imported: 5, updated: 0, skipped: 0, errors: [] });
    const byName = new Map(listTerms(dir, PID).map((t) => [t.english, t]));
    const aiApproved = byName.get('AI Approved Export') as TermRecord;
    expect(aiApproved).toMatchObject({ chinese: 'AI确认译', origin: 'ai', reviewStatus: 'pending' });
    expect(resolveTermTranslation(aiApproved)).toEqual({ translation: 'AI确认译', source: 'ai-suggestion', confirmed: false });
    expect(byName.get('User Approved Export')).toMatchObject({ reviewStatus: 'approved', origin: 'user' });
    const aiEnglishOnly = byName.get('English Only AI') as TermRecord;
    expect(aiEnglishOnly).toMatchObject({ chinese: '', origin: 'ai', reviewStatus: 'pending' });
    const userEnglishOnly = byName.get('English Only User') as TermRecord;
    expect(userEnglishOnly).toMatchObject({ chinese: '', origin: 'user', reviewStatus: 'approved' });
    expect(byName.get('AI Pending')).toMatchObject({ origin: 'ai', reviewStatus: 'pending', confidence: 0.65 });
  });

  it('validates JSON rows individually and rejects malformed JSON payloads', () => {
    const dir = makeTempDir();
    const payload = {
      terms: [
        {
          english: 'Good JSON Term',
          chinese: '好JSON',
          abbreviation: 'GJT',
          reviewStatus: 'approved',
          origin: 'imported',
          sourceReferences: [{ quote: 'Exact quote.', literatureId: 'lit-a', page: 2 }],
        },
        { chinese: '没有英文', reviewStatus: 'pending' },
        { english: 'Bad Confidence', confidence: 5 },
        { english: 'Bad Ref', sourceReferences: [{ page: 1 }] },
        { english: 'Bad Origin', origin: 'alien' },
        { english: 'Merged Row', reviewStatus: 'merged' },
        { english: 'Bad TermId', termId: 'bad id' },
        { english: 'Good Pending', chinese: '待定', origin: 'ai', reviewStatus: 'approved' },
        'not-an-object',
      ],
    };
    const result = importTerms(dir, PID, { format: 'json', content: JSON.stringify(payload) });
    expect(result.imported).toBe(2);
    expect(result.updated).toBe(0);
    expect(result.skipped).toBe(7);
    expect(result.errors).toHaveLength(7);
    const joined = result.errors.join('\n');
    for (const idx of [2, 3, 4, 5, 6, 7, 9]) expect(joined).toContain('Item ' + idx + ':');
    expect(joined).toContain('english is required');
    expect(joined).toContain('confidence must be between 0 and 1');
    expect(joined).toContain('quote must be a non-empty string');
    expect(joined).toContain('invalid origin');
    expect(joined).toContain('merged terms cannot be imported');
    expect(joined).toContain('termId must match');
    expect(joined).toContain('term must be an object');

    const terms = listTerms(dir, PID);
    expect(terms.map((t) => t.english).sort()).toEqual(['Good JSON Term', 'Good Pending']);
    const good = terms.find((t) => t.english === 'Good JSON Term') as TermRecord;
    expect(good).toMatchObject({ chinese: '好JSON', abbreviation: 'GJT', reviewStatus: 'approved', origin: 'imported' });
    expect(good.sourceReferences).toEqual([{ quote: 'Exact quote.', literatureId: 'lit-a', page: 2 }]);
    expect(terms.find((t) => t.english === 'Good Pending')).toMatchObject({ origin: 'ai', reviewStatus: 'pending', chinese: '待定' });

    // malformed payloads throw ApiError(400)
    expectApiError(() => importTerms(dir, PID, { format: 'json', content: '{not json' }), 400, 'invalid-import');
    expectApiError(() => importTerms(dir, PID, { format: 'json', content: '"just a string"' }), 400, 'invalid-import');
    expectApiError(() => importTerms(dir, PID, { format: 'json', content: '{"terms": 42}' }), 400, 'invalid-import');
    expect(listTerms(dir, PID)).toHaveLength(2);
  });

  it('imports a top-level JSON array and dry-runs without writing', () => {
    const dir = makeTempDir();
    const payload = [
      { english: 'Array Term One', chinese: '数组一', reviewStatus: 'approved', origin: 'user' },
      { english: 'Array Term Two', chinese: '数组二', reviewStatus: 'approved', origin: 'ai' },
    ];
    const dry = importTerms(dir, PID, { format: 'json', content: JSON.stringify(payload), dryRun: true });
    expect(dry).toMatchObject({ imported: 2, updated: 0, skipped: 0, errors: [], dryRun: true });
    expect(listTerms(dir, PID)).toEqual([]);
    const wet = importTerms(dir, PID, { format: 'json', content: JSON.stringify(payload) });
    expect(wet).toMatchObject({ imported: 2, updated: 0, skipped: 0, errors: [], dryRun: false });
    const byName = new Map(listTerms(dir, PID).map((t) => [t.english, t]));
    expect(byName.get('Array Term One')).toMatchObject({ reviewStatus: 'approved', origin: 'user' });
    expect(byName.get('Array Term Two')).toMatchObject({ reviewStatus: 'pending', origin: 'ai' });
  });
});
