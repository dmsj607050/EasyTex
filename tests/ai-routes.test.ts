import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import type {
  AiConfigState,
  AiToolDefinition,
  LiteratureDocument,
  LiteratureExtractTermsResponse,
  LiteratureSearchResponse,
  LiteratureUploadResponse,
  TermConsistencyReport,
  TermRecord,
} from '../shared/aiContracts';

const AI_FIXTURES = path.resolve(__dirname, 'fixtures', 'ai');

async function rawPost(ts: svc.TestService, pathname: string, bytes: Buffer, contentType: string): Promise<Response> {
  return fetch(ts.baseUrl + pathname, {
    method: 'POST',
    headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': ts.token, 'Content-Type': contentType },
    body: bytes as unknown as BodyInit,
  });
}

describe('V0.4 AI routes: auth, config, tools, literature and terminology (isolated temp service)', () => {
  let ts: svc.TestService;
  const projectId = 'ai-routes-p1';
  const otherProject = 'ai-routes-p2';
  let docId = '';

  beforeAll(async () => {
    ts = await svc.startTestService({});
    await svc.setProjectTrust(ts, projectId, 'trusted');
    await svc.setProjectTrust(ts, otherProject, 'trusted');
  }, 60_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  it('requires the session token and an allowed origin for every /api/ai route', async () => {
    const noToken = await svc.api(ts, '/api/ai/config', { token: null });
    expect(noToken.status).toBe(401);
    // Token-only requests are accepted for local CLI/test clients; a provided
    // foreign Origin must still be rejected.
    const noOrigin = await svc.api(ts, '/api/ai/tools', { origin: null });
    expect(noOrigin.status).toBe(200);
    const badOrigin = await svc.api(ts, '/api/ai/config', { origin: 'http://evil.example' });
    expect(badOrigin.status).toBe(403);
    // Valid token + origin reaches the handler.
    const ok = await svc.api(ts, '/api/ai/config');
    expect(ok.status).toBe(200);
  });

  it('starts in explicit demo mode with no seeded model config and never exposes keys', async () => {
    const res = await svc.apiJson<AiConfigState>(ts, '/api/ai/config');
    expect(res.status).toBe(200);
    expect(res.body.configs).toEqual([]);
    expect(res.body.activeConfigId).toBeNull();
    expect(res.body.demoMode).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/apiKey"/);
  });

  it('exposes exactly 20 registered tools (9 read + 6 propose + 5 validate)', async () => {
    const res = await svc.apiJson<{ tools: AiToolDefinition[] }>(ts, '/api/ai/tools');
    expect(res.status).toBe(200);
    const tools = res.body.tools;
    expect(tools).toHaveLength(20);
    const counts = tools.reduce<Record<string, number>>((acc, tool) => {
      acc[tool.permission] = (acc[tool.permission] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual({ read: 9, propose: 6, validate: 5 });
  });

  it('persists an uploaded PDF, extracts real text/chunks, supports search/pdf bytes, dedupes by sha256 and isolates projects', async () => {
    const pdf = fs.readFileSync(path.join(AI_FIXTURES, 'knowledge-paper', 'paper.pdf'));
    const uploadRes = await rawPost(ts, '/api/ai/projects/' + projectId + '/literature?fileName=knowledge-paper.pdf&referenceId=ref-1&title=Semantic%20Anchor%20Alignment%20for%20Open-Vocabulary%20Remote%20Sensing&authors=Lin%20Chen%3BYiming%20Zhao%3BSofia%20Alvarez&year=2026', pdf, 'application/pdf');
    expect(uploadRes.status).toBe(200);
    const upload = (await uploadRes.json()) as LiteratureUploadResponse;
    docId = upload.document.id;
    expect(docId).toMatch(/^lit-/);
    expect(upload.deduped).toBe(false);
    expect(upload.document.textStatus).toBe('ok');
    expect(upload.document.pageCount).toBeGreaterThanOrEqual(2);
    expect(upload.document.chunkCount).toBeGreaterThan(0);
    expect(upload.document.linkedReferenceId).toBe('ref-1');
    expect(upload.document.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(upload.document.authors?.length).toBeGreaterThan(0);

    // Dedupe: same bytes in same project returns the existing doc.
    const dupRes = await rawPost(ts, '/api/ai/projects/' + projectId + '/literature?fileName=knowledge-paper-copy.pdf', pdf, 'application/pdf');
    const dup = (await dupRes.json()) as LiteratureUploadResponse;
    expect(dup.deduped).toBe(true);
    expect(dup.document.id).toBe(docId);

    // List + detail + chunks + pages.
    const listed = await svc.apiJson<{ documents: LiteratureDocument[] }>(ts, '/api/ai/projects/' + projectId + '/literature');
    expect(listed.status).toBe(200);
    expect(listed.body.documents.map((d) => d.id)).toEqual([docId]);
    const detail = await svc.apiJson<{ document: LiteratureDocument; pages: unknown[]; chunks: { id: string; page: number; text: string }[] }>(
      ts,
      '/api/ai/projects/' + projectId + '/literature/' + docId + '?pages=1&chunks=1',
    );
    expect(detail.status).toBe(200);
    expect(detail.body.pages.length).toBe(upload.document.pageCount);
    expect(detail.body.chunks.length).toBeGreaterThan(0);
    expect(detail.body.chunks.some((c) => /Semantic Anchor Bank/.test(c.text))).toBe(true);

    // PDF bytes are the exact stored file and range requests are not needed for small files.
    const pdfRes = await svc.api(ts, '/api/ai/projects/' + projectId + '/literature/' + docId + '/pdf');
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toContain('application/pdf');
    const bytes = Buffer.from(await pdfRes.arrayBuffer());
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(bytes.length).toBe(pdf.length);

    // Real full-text search with page + snippet.
    const search = await svc.apiJson<LiteratureSearchResponse>(ts, '/api/ai/projects/' + projectId + '/literature/search', {
      method: 'POST',
      body: { query: 'Semantic Anchor Bank bidirectional refinement', topK: 5 },
    });
    expect(search.status).toBe(200);
    expect(search.body.hits.length).toBeGreaterThan(0);
    const hit = search.body.hits[0];
    expect(hit.literatureId).toBe(docId);
    expect(hit.page).toBeGreaterThanOrEqual(1);
    expect(hit.text.length).toBeGreaterThan(0);
    expect(hit.snippet.length).toBeGreaterThan(0);

    // Reading position persists.
    const pos = await svc.apiJson<{ document: LiteratureDocument }>(ts, '/api/ai/projects/' + projectId + '/literature/' + docId + '/reading-position', {
      method: 'POST',
      body: { page: 2, offset: 10 },
    });
    expect(pos.status).toBe(200);
    expect(pos.body.document.readPosition?.page).toBe(2);

    // Cross-project isolation: other project sees no doc, cannot read/delete/search it.
    const otherList = await svc.apiJson<{ documents: LiteratureDocument[] }>(ts, '/api/ai/projects/' + otherProject + '/literature');
    expect(otherList.body.documents).toEqual([]);
    const otherPdf = await svc.api(ts, '/api/ai/projects/' + otherProject + '/literature/' + docId + '/pdf');
    expect(otherPdf.status).toBe(404);
    const otherSearch = await svc.apiJson<LiteratureSearchResponse>(ts, '/api/ai/projects/' + otherProject + '/literature/search', {
      method: 'POST',
      body: { query: 'Semantic Anchor Bank' },
    });
    expect(otherSearch.body.hits).toEqual([]);
  }, 120_000);

  it('rejects non-PDF uploads and scanned PDFs are marked needs-ocr without fabricated chunks', async () => {
    const notPdf = await rawPost(ts, '/api/ai/projects/' + projectId + '/literature?fileName=bad.pdf', Buffer.from('hello world'), 'application/pdf');
    expect(notPdf.status).toBe(400);
    const scanned = fs.readFileSync(path.join(AI_FIXTURES, 'scanned-paper', 'paper.pdf'));
    const res = await rawPost(ts, '/api/ai/projects/' + projectId + '/literature?fileName=scanned.pdf', scanned, 'application/pdf');
    expect(res.status).toBe(200);
    const body = (await res.json()) as LiteratureUploadResponse;
    expect(body.document.textStatus).toBe('needs-ocr');
    expect(body.document.chunkCount).toBe(0);
    const extract = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/projects/' + projectId + '/literature/' + body.document.id + '/extract-terms', { method: 'POST', body: {} });
    expect(extract.status).toBe(409);
    expect(extract.body.error?.code).toBe('literature-not-extractable');
  }, 60_000);

  it('extracts terminology candidates with verified sources, reviews/approves, checks consistency, exports/imports and isolates projects', async () => {
    const extract = await svc.apiJson<LiteratureExtractTermsResponse>(ts, '/api/ai/projects/' + projectId + '/literature/' + docId + '/extract-terms', { method: 'POST', body: {} });
    expect(extract.status).toBe(200);
    const candidates = (extract.body.candidates ?? []) as TermRecord[];
    expect(candidates.length).toBeGreaterThan(0);
    const sab = candidates.find((term) => /Semantic Anchor Bank/i.test(term.english));
    expect(sab).toBeTruthy();
    expect(sab!.sourceReferences.length).toBeGreaterThan(0);
    expect(sab!.sourceReferences[0].literatureId).toBe(docId);
    expect(sab!.sourceReferences[0].page).toBeGreaterThanOrEqual(1);
    expect(sab!.sourceReferences[0].quote).toBeTruthy();
    expect(sab!.reviewStatus).toBe('pending');

    // Approve the SAB term with a confirmed Chinese translation.
    const review = await svc.apiJson<{ terms: TermRecord[]; term?: TermRecord }>(ts, '/api/ai/projects/' + projectId + '/terms/' + sab!.termId + '/review', {
      method: 'POST',
      body: { action: 'approve', chinese: '语义锚点库', preferredTranslation: '语义锚点库' },
    });
    expect(review.status).toBe(200);
    const approved = (review.body.terms ?? []).find((t) => t.termId === sab!.termId) ?? review.body.term!;
    expect(approved.reviewStatus).toBe('approved');
    expect(approved.chinese).toBe('语义锚点库');

    // Approve the ARM candidate produced from the PDF too.
    const arm = candidates.find((term) => /Anchor Refinement Module/i.test(term.english));
    expect(arm).toBeTruthy();
    const armReview = await svc.apiJson<{ terms: TermRecord[]; term?: TermRecord }>(ts, '/api/ai/projects/' + projectId + '/terms/' + arm!.termId + '/review', {
      method: 'POST',
      body: { action: 'approve', chinese: '锚点细化模块' },
    });
    expect(armReview.status).toBe(200);
    // Manual term creation (user origin defaults to approved) + duplicate English rejected (409).
    const created = await svc.apiJson<{ term: TermRecord; terms: TermRecord[] }>(ts, '/api/ai/projects/' + projectId + '/terms', {
      method: 'POST',
      body: { english: 'Bidirectional Refinement', chinese: '双向细化', abbreviation: 'BR' },
    });
    expect(created.status).toBe(200);
    expect(created.body.term.reviewStatus).toBe('approved');
    expect(created.body.term.origin).toBe('user');
    const dup = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/projects/' + projectId + '/terms', {
      method: 'POST',
      body: { english: 'Anchor Refinement Module' },
    });
    expect(dup.status).toBe(409);

    // Conflict detection: duplicate abbreviation.
    const conflictTerm = await svc.apiJson<{ term: TermRecord }>(ts, '/api/ai/projects/' + projectId + '/terms', {
      method: 'POST',
      body: { english: 'Adaptive Refinement Machine', chinese: '自适应细化机', abbreviation: 'ARM', origin: 'user' },
    });
    expect(conflictTerm.status).toBe(200);
    const listed = await svc.apiJson<{ terms: TermRecord[]; conflicts: { kind: string; termIds: string[] }[] }>(ts, '/api/ai/projects/' + projectId + '/terms');
    expect(listed.status).toBe(200);
    expect(listed.body.conflicts.some((c) => c.kind === 'abbreviation-conflict')).toBe(true);

    // Consistency: missing first-use full form / inconsistent translation issues are reported.
    const consistency = await svc.apiJson<TermConsistencyReport>(ts, '/api/ai/projects/' + projectId + '/terms/consistency', {
      method: 'POST',
      body: { files: [{ path: 'main.tex', content: 'We use ARM for segmentation and the 语义锚点库 module. Later we mention ARM again.' }] },
    });
    expect(consistency.status).toBe(200);
    expect(consistency.body.issues.length).toBeGreaterThan(0);
    expect(consistency.body.issues.some((issue) => /ARM|Anchor Refinement|abbreviation|全称/i.test(issue.message + ' ' + (issue.kind ?? '')))).toBe(true);

    // Export CSV / JSON.
    const csvRes = await svc.api(ts, '/api/ai/projects/' + projectId + '/terms/export?format=csv');
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    expect(csvRes.headers.get('x-easytex-filename')).toBeTruthy();
    const csv = await csvRes.text();
    expect(csv).toContain('Anchor Refinement Module');
    expect(csv).toContain('Bidirectional Refinement');
    const jsonRes = await svc.apiJson<{ format: string; content: string }>(ts, '/api/ai/projects/' + projectId + '/terms/export?format=json');
    expect(jsonRes.status).toBe(200);
    const exported = JSON.parse((await svc.api(ts, '/api/ai/projects/' + projectId + '/terms/export?format=json').then((r) => r.text()))) as { terms: unknown[] };

    // Import into a different project (isolated); imported approved rows for non-AI origins honored.
    const imported = await svc.apiJson<{ imported: number; terms: TermRecord[] }>(ts, '/api/ai/projects/' + otherProject + '/terms/import', {
      method: 'POST',
      body: { format: 'json', content: JSON.stringify({ formatVersion: 1, projectId: otherProject, terms: [{ english: 'Spectral Attention Gate', chinese: '光谱注意力门', abbreviation: 'SAG', reviewStatus: 'approved', origin: 'imported' }] }) },
    });
    expect(imported.status).toBe(200);
    expect(imported.body.imported).toBeGreaterThanOrEqual(1);
    const otherTerms = await svc.apiJson<{ terms: TermRecord[] }>(ts, '/api/ai/projects/' + otherProject + '/terms');
    expect(otherTerms.body.terms.some((t) => t.english === 'Spectral Attention Gate' && t.reviewStatus === 'approved')).toBe(true);
    // Project 1 does not see imported term; project 2 does not see project 1's SAB.
    const p1 = await svc.apiJson<{ terms: TermRecord[] }>(ts, '/api/ai/projects/' + projectId + '/terms');
    expect(p1.body.terms.some((t) => t.english === 'Spectral Attention Gate')).toBe(false);
    expect(otherTerms.body.terms.some((t) => /Semantic Anchor Bank/i.test(t.english))).toBe(false);
    expect(csv.length).toBeGreaterThan(20);
    expect(exported.terms.length).toBeGreaterThan(0);

    // Cross-project review/merge/delete attempts fail with 404 (term not in that project).
    const cross = await svc.apiJson<{ error?: { code: string } }>(ts, '/api/ai/projects/' + otherProject + '/terms/' + sab!.termId + '/review', {
      method: 'POST',
      body: { action: 'approve' },
    });
    expect(cross.status).toBe(404);
  }, 120_000);

  it('deletes literature and cleans AI project data when the project is deleted', async () => {
    const tmpProject = 'ai-routes-cleanup';
    await svc.importFiles(ts, tmpProject, [{ path: 'main.tex', text: '\\documentclass{article}\\begin{document}Hello\\end{document}' }]);
    await svc.setProjectTrust(ts, tmpProject, 'trusted');
    const pdf = fs.readFileSync(path.join(AI_FIXTURES, 'injection-paper', 'paper.pdf'));
    const up = await rawPost(ts, '/api/ai/projects/' + tmpProject + '/literature?fileName=injection.pdf', pdf, 'application/pdf');
    expect(up.status).toBe(200);
    const doc = ((await up.json()) as LiteratureUploadResponse).document;
    const del = await svc.apiJson<{ ok: boolean; removedChunks: number }>(ts, '/api/ai/projects/' + tmpProject + '/literature/' + doc.id, { method: 'DELETE' });
    expect(del.status).toBe(200);
    expect(del.body.ok).toBe(true);
    const empty = await svc.apiJson<{ documents: LiteratureDocument[] }>(ts, '/api/ai/projects/' + tmpProject + '/literature');
    expect(empty.body.documents).toEqual([]);
    // Re-upload then delete the whole project; AI data directory must be removed.
    const up2 = await rawPost(ts, '/api/ai/projects/' + tmpProject + '/literature?fileName=injection.pdf', pdf, 'application/pdf');
    expect(up2.status).toBe(200);
    const dir = path.join(ts.dataDir, 'ai', 'projects', tmpProject);
    expect(fs.existsSync(dir)).toBe(true);
    const removed = await svc.apiJson<{ ok: boolean }>(ts, '/api/fs/projects/' + tmpProject, { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(fs.existsSync(dir)).toBe(false);
  }, 60_000);
});
