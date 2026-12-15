/* ============================================================
 * EasyTex V0.4 — AI literature PDF persistence, extraction and
 * local full-text knowledge base tests.
 *
 * Real artifacts: a real two-column academic-style PDF is compiled
 * from tests/fixtures/ai/paper-two-column.tex with pdflatex in a
 * temp directory, parsed with pdfjs-dist, stored under an isolated
 * temp dataDir, and searched through the real local KB. A second
 * variant PDF (different title/markers) and a handcrafted image-only
 * PDF (valid PDF, no text operators) cover multi-document search and
 * the OCR path. The repo `.eastex` directory and live preview ports
 * are never touched. The suite skips cleanly if pdflatex is missing.
 * ============================================================ */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DocumentChunk, DocumentPageText, LiteratureSearchHit } from '../shared/aiContracts';
import { resolveExecutable } from '../server/environment';
import { ApiError } from '../server/paths';
import {
  detectSectionHeading,
  extractLiteraturePdf,
  shouldJoinHyphenatedWord,
  stripMarginalPageNumber,
} from '../server/ai/pdfText';
import {
  LITERATURE_MAX_BYTES,
  cleanProjectLiteratureData,
  deleteLiterature,
  getLiterature,
  getLiteratureChunks,
  getLiteraturePages,
  getLiteraturePdfPath,
  listLiterature,
  saveLiteratureExtraction,
  saveLiteraturePdf,
  updateLiterature,
  updateReadingPosition,
} from '../server/ai/literatureStore';
import {
  buildLiteratureCitation,
  getChunks,
  getLiteratureChunk,
  getLiteratureIds,
  listChunks,
  parseSearchQuery,
  retrieveForContext,
  searchLiterature,
  searchLiteratureHits,
  searchProjectLiterature,
  tokenizeForSearch,
  verifySearchHit,
  verifySnippetInChunk,
} from '../server/ai/knowledgeBase';

/* ------------------------------------------------------------------ */
/* Suite bootstrap                                                     */
/* ------------------------------------------------------------------ */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_TEX = path.join(HERE, 'fixtures', 'ai', 'paper-two-column.tex');
const PDFLATEX = resolveExecutable('pdflatex');
const describePdf = PDFLATEX ? describe : describe.skip;
if (!PDFLATEX) {
  console.warn('[ai-pdf-kb] SKIPPED: pdflatex is not available; the real two-column fixture PDF cannot be compiled.');
}

const PROJECT_A = 'proj-alpha';
const PROJECT_B = 'proj-beta';
const PROJECT_SYNTH = 'proj-synth';
const PROJECT_DELETE = 'proj-delete';
const PROJECT_MEDIA = 'proj-media';

let tempRoot = '';
let dataDir = '';
let pdfA: Buffer;
let pdfB: Buffer;
let scanPdf: Buffer;
let singlePagePdf: Buffer;
let docA: Awaited<ReturnType<typeof saveLiteraturePdf>>['document'];
let docB: Awaited<ReturnType<typeof saveLiteraturePdf>>['document'];
let docBeta: Awaited<ReturnType<typeof saveLiteraturePdf>>['document'];
let docSynth: Awaited<ReturnType<typeof saveLiteraturePdf>>['document'];
let chunksA: DocumentChunk[] = [];
let chunksB: DocumentChunk[] = [];

function compileTex(texSource: string, workDir: string): Buffer {
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(path.join(workDir, 'paper.tex'), texSource, 'utf8');
  for (let run = 0; run < 2; run += 1) {
    const result = spawnSync(PDFLATEX as string, ['-interaction=nonstopmode', '-halt-on-error', 'paper.tex'], {
      cwd: workDir,
      encoding: 'utf8',
      timeout: 120_000,
      windowsHide: true,
    });
    if (result.status !== 0) {
      throw new Error(
        'pdflatex failed on run ' + (run + 1) + ' (exit ' + String(result.status) + '):\n' + (result.stdout ?? '').slice(-1500) + '\n' + (result.stderr ?? '').slice(-800),
      );
    }
  }
  return fs.readFileSync(path.join(workDir, 'paper.pdf'));
}

/**
 * Build a minimal valid PDF with pages that contain only a filled rectangle
 * (no fonts, no text operators): a realistic stand-in for an image-only scan.
 */
function buildImageOnlyPdf(pageCount: number): Buffer {
  const pageObjNums: number[] = [];
  let next = 3;
  for (let i = 0; i < pageCount; i += 1) {
    pageObjNums.push(next);
    next += 2;
  }
  const objects: Record<number, string> = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [' + pageObjNums.map((n) => n + ' 0 R').join(' ') + '] /Count ' + pageCount + ' >>',
  };
  for (let i = 0; i < pageCount; i += 1) {
    const pageNum = pageObjNums[i];
    const contentNum = pageNum + 1;
    objects[pageNum] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents ' + contentNum + ' 0 R >>';
    const stream = 'q 0.2 0.2 0.2 rg 72 200 468 400 re f Q';
    objects[contentNum] = '<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream';
  }
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n', 'binary')];
  const offsets: number[] = [0];
  let pos = parts[0].length;
  for (let n = 1; n <= pageCount * 2 + 2; n += 1) {
    const body = Buffer.from(n + ' 0 obj\n' + objects[n] + '\nendobj\n', 'binary');
    offsets[n] = pos;
    parts.push(body);
    pos += body.length;
  }
  const xrefStart = pos;
  let xref = 'xref\n0 ' + (pageCount * 2 + 3) + '\n0000000000 65535 f \n';
  for (let n = 1; n <= pageCount * 2 + 2; n += 1) xref += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
  xref += 'trailer\n<< /Size ' + (pageCount * 2 + 3) + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF\n';
  parts.push(Buffer.from(xref, 'binary'));
  return Buffer.concat(parts);
}

function fixtureVariant(): string {
  const source = fs.readFileSync(FIXTURE_TEX, 'utf8');
  return source
    .replaceAll('Graph-Guided Retrieval for Scientific Writing', 'Second Fixture on Retrieval Ranking')
    .replaceAll('LEFTCOLUMN', 'VARIANTLEFT')
    .replaceAll('RIGHTCOLUMN', 'VARIANTRIGHT');
}

async function expectApiError(fn: () => unknown | Promise<unknown>, status: number, code: string): Promise<ApiError> {
  try {
    await fn();
  } catch (error) {
    expect(error, 'expected an ApiError').toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect({ status: apiError.status, code: apiError.code }).toEqual({ status, code });
    return apiError;
  }
  throw new Error('Expected ApiError ' + status + ' ' + code + ' but the call succeeded.');
}

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eastex-ai-pdf-kb-'));
  dataDir = path.join(tempRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const fixtureSource = fs.readFileSync(FIXTURE_TEX, 'utf8');
  pdfA = compileTex(fixtureSource, path.join(tempRoot, 'tex-a'));
  pdfB = compileTex(fixtureVariant(), path.join(tempRoot, 'tex-b'));
  scanPdf = buildImageOnlyPdf(2);
  singlePagePdf = buildImageOnlyPdf(1);
  if (pdfA.subarray(0, 5).toString('ascii') !== '%PDF-') throw new Error('Fixture compile did not produce a PDF.');

  const savedA = await saveLiteraturePdf(dataDir, PROJECT_A, {
    fileName: '../../papers/paper-two-column.pdf', // path components must be stripped
    bytes: pdfA,
  });
  docA = savedA.document;
  chunksA = getLiteratureChunks(dataDir, PROJECT_A, docA.id);
  const savedB = await saveLiteraturePdf(dataDir, PROJECT_A, {
    fileName: 'variant.pdf',
    bytes: pdfB,
    title: 'Variant Retrieval Fixture',
    authors: ['Variant Author', 'Second Author'],
    year: 2024,
    venue: 'Fixture Workshop',
    doi: '10.0000/fixture.2',
    tags: ['variant', 'two-column'],
    linkedReferenceId: 'ref-var-1',
  });
  docB = savedB.document;
  chunksB = getLiteratureChunks(dataDir, PROJECT_A, docB.id);
  const savedBeta = await saveLiteraturePdf(dataDir, PROJECT_B, { fileName: 'paper-two-column.pdf', bytes: pdfA });
  docBeta = savedBeta.document;
  docSynth = await saveLiteratureExtraction(dataDir, PROJECT_SYNTH, {
    fileName: 'synthetic.pdf',
    bytes: singlePagePdf,
    pages: [{ page: 1, text: '', charStart: 0, charEnd: 0, columns: 1, charCount: 0 }],
    textStatus: 'ok',
    stats: { pages: 1, pagesWithText: 0, pagesWithoutText: 1, columns: 1, removedHeaderFooterLines: 0, hyphenJoins: 0, chars: 0, warnings: [] },
    title: 'Synthetic Retrieval Study',
    chunks: [
      { id: 'syn-0', literatureId: 'placeholder', projectId: 'placeholder', pdfSha256: 'placeholder', page: 1, section: 'Title', text: 'Synthetic Retrieval Study', charStart: 0, charEnd: 25, contentType: 'title', indexVersion: 1, order: 0 },
      { id: 'syn-1', literatureId: 'placeholder', projectId: 'placeholder', pdfSha256: 'placeholder', page: 1, section: 'Abstract', text: 'We study phrase boost and section ranking. The fallback baseline is simple.', charStart: 26, charEnd: 106, contentType: 'abstract', indexVersion: 1, order: 1 },
      { id: 'syn-2', literatureId: 'placeholder', projectId: 'placeholder', pdfSha256: 'placeholder', page: 1, section: 'Method', text: 'Our method uses phrase boost and section ranking for retrieval.', charStart: 107, charEnd: 177, contentType: 'paragraph', indexVersion: 1, order: 2 },
      { id: 'syn-3', literatureId: 'placeholder', projectId: 'placeholder', pdfSha256: 'placeholder', page: 1, section: 'References', text: 'Prior work on phrase boost and section ranking. The fallback baseline is simple.', charStart: 178, charEnd: 261, contentType: 'reference', indexVersion: 1, order: 3 },
      { id: 'syn-4', literatureId: 'placeholder', projectId: 'placeholder', pdfSha256: 'placeholder', page: 1, section: 'Results', text: 'Here alpha gamma beta appears without the exact phrase.', charStart: 262, charEnd: 318, contentType: 'paragraph', indexVersion: 1, order: 4 },
      { id: 'syn-5', literatureId: 'placeholder', projectId: 'placeholder', pdfSha256: 'placeholder', page: 1, section: 'Results', text: 'Here alpha beta appears as a contiguous phrase for testing.', charStart: 319, charEnd: 379, contentType: 'paragraph', indexVersion: 1, order: 5 },
    ],
  }).then((r) => r.document);
}, 180_000);

afterAll(() => {
  if (tempRoot) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* best effort cleanup */
    }
  }
});

/* ------------------------------------------------------------------ */
/* 1. PDF extraction (pdfText.ts)                                      */
/* ------------------------------------------------------------------ */

describePdf('pdfText real two-column extraction', () => {
  it('extracts metadata, page texts, reading order and stats from a compiled two-column paper', async () => {
    const extraction = await extractLiteraturePdf(pdfA, { projectId: PROJECT_A, literatureId: 'lit-direct-0001', pdfSha256: 'sha-direct' });
    expect(extraction.textStatus).toBe('ok');
    expect(extraction.pageCount).toBe(3);
    expect(extraction.metadata.title).toBe('Graph-Guided Retrieval for Scientific Writing');
    expect(extraction.metadata.authors).toEqual(['Ada Lovelace', 'Alan Turing']);
    expect(typeof extraction.metadata.year).toBe('number');
    expect(extraction.metadata.year as number).toBeGreaterThanOrEqual(2020);
    expect(extraction.metadata.subject).toContain('EasyTex');
    expect(extraction.stats).toMatchObject({
      pages: 3,
      pagesWithText: 3,
      pagesWithoutText: 0,
      columns: 2,
      removedHeaderFooterLines: 6,
      chars: extraction.textChars,
    });
    expect(extraction.stats.hyphenJoins).toBeGreaterThanOrEqual(2);
    expect(extraction.warnings).toEqual([]);

    const [p1, p2, p3] = extraction.pages;
    expect(extraction.pages.map((p) => p.columns)).toEqual([2, 2, 1]);
    expect(p1.text.startsWith('Graph-Guided Retrieval for Scientific Writing\nAda Lovelace Alan Turing\nDecember 2026\nAbstract')).toBe(true);
    // Column-major order: the paragraph flows from the bottom of the left column to the top of the right column.
    expect(p1.text).toContain('because\nthe Related Work section must begin at the top of the\nsecond column');
    expect(p1.text.indexOf('LEFTCOLUMN')).toBeGreaterThan(0);
    expect(p1.text.indexOf('RIGHTCOLUMN')).toBeGreaterThan(p1.text.indexOf('LEFTCOLUMN'));
    expect(p1.text.indexOf('LEFTCOLUMN')).toBeLessThan(p1.text.indexOf('2 Related Work'));
    expect(p1.text.indexOf('2 Related Work')).toBeLessThan(p1.text.indexOf('RIGHTCOLUMN'));
    // Page 2: table float at top of the left column, then sections 3..7 in order.
    expect(p2.text.startsWith('Table 1: Retrieval quality on the fixture corpus.\nMethod Recall MRR\nFlat stream 0.64 0.58\nColumn aware 0.81 0.74\n3 Method')).toBe(true);
    const order = ['3 Method', '4 Experiments', '5 Results', '6 Discussion', '7 Conclusion'].
      map((heading) => p2.text.indexOf(heading));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Page 3 continues the conclusion, then references in left-to-right, top-to-bottom order.
    expect(p3.text.startsWith('more than two columns, and cross-document retrieval\nwith citation verification.\nReferences\n[1] A. Smith')).toBe(true);
    expect(p3.text.indexOf('[1] A. Smith')).toBeLessThan(p3.text.indexOf('[2] C. Chen'));
    expect(p3.text.indexOf('[2] C. Chen')).toBeLessThan(p3.text.indexOf('[3] F. Wang'));
  });

  it('removes repeated running headers/footers and page numbers, and joins safe hyphenated line breaks', async () => {
    const extraction = await extractLiteraturePdf(pdfA, { projectId: PROJECT_A, literatureId: 'lit-direct-0002', pdfSha256: 'sha-direct' });
    const allText = extraction.pages.map((p) => p.text).join('\n');
    for (const noise of ['EasyTex Literature Fixture', 'Two-Column Reading Order Study', 'Preprint draft']) {
      expect(allText.includes(noise), 'running header/footer leaked: ' + noise).toBe(false);
    }
    // No standalone page-number lines remain in the extracted pages.
    const pageLines = extraction.pages.flatMap((p) => p.text.split('\n'));
    expect(pageLines.some((line) => /^[123]$/.test(line.trim()))).toBe(false);
    // Hyphen joins: forced word break in the Introduction + natural TeX hyphenation.
    const p1 = extraction.pages[0].text;
    expect(p1).toContain('We study a compact representation of the citation graph');
    expect(p1).toContain('retrieval-augmented generator');
    expect(p1.includes('represen-\ntation')).toBe(false);
    expect(p1.includes('retrieval-\naugmented')).toBe(false);
    expect(allText.includes('knowl- edge')).toBe(false);
    expect(allText.includes('knowl-\nedge')).toBe(false);
    expect(allText).toContain('knowledge base');
    // Cross-page hyphen join: "char-" at the bottom of page 2 + "acter" at the top of page 3.
    expect(extraction.pages[1].text).toContain('optical character recognition for scanned pages');
    expect(extraction.pages[2].text.startsWith('more than two columns')).toBe(true);
    // Every chunk is an exact slice of the reconstructed document text.
    const full = extraction.pages.map((p) => p.text).join('\n\n');
    expect(full.length).toBe(extraction.textChars);
    for (const chunk of extraction.chunks) {
      expect(full.slice(chunk.charStart, chunk.charEnd), 'chunk ' + chunk.order).toBe(chunk.text);
      expect(chunk.projectId).toBe(PROJECT_A);
      expect(chunk.literatureId).toBe('lit-direct-0002');
      expect(chunk.pdfSha256).toBe('sha-direct');
      expect(chunk.indexVersion).toBe(1);
    }
  });

  it('reports image-only PDFs as needs-ocr and malformed PDFs as unavailable without fabricating text or chunks', async () => {
    const scan = await extractLiteraturePdf(scanPdf, { projectId: PROJECT_A, literatureId: 'lit-scan-0001', pdfSha256: 'sha-scan' });
    expect(scan.textStatus).toBe('needs-ocr');
    expect(scan.pageCount).toBe(2);
    expect(scan.chunks).toEqual([]);
    expect(scan.textChars).toBe(0);
    expect(scan.pages).toHaveLength(2);
    expect(scan.pages.every((p) => p.text === '' && p.charCount === 0)).toBe(true);
    expect(scan.stats).toMatchObject({ pages: 2, pagesWithText: 0, pagesWithoutText: 2, columns: 0, chars: 0 });
    expect(scan.warnings.join(' ')).toMatch(/needs-ocr/i);

    const broken = await extractLiteraturePdf(Buffer.from('%PDF-1.4\nthis is not a real pdf\n', 'latin1'), {
      projectId: PROJECT_A,
      literatureId: 'lit-broken-0001',
      pdfSha256: 'sha-broken',
    });
    expect(broken.textStatus).toBe('unavailable');
    expect(broken.chunks).toEqual([]);
    expect(broken.textChars).toBe(0);
    expect(broken.warnings.join(' ')).toMatch(/pdf-parse-failed/i);

    const notPdf = await extractLiteraturePdf(Buffer.from('hello world, not a pdf'), { projectId: PROJECT_A, literatureId: 'lit-x-0001', pdfSha256: 'sha-x' });
    expect(notPdf.textStatus).toBe('unavailable');
    expect(notPdf.chunks).toEqual([]);
  });

  it('exposes deterministic parsing helpers for headings, hyphenation, marginal page numbers and tokens', () => {
    expect(shouldJoinHyphenatedWord('represen', 'tation')).toBe(true);
    expect(shouldJoinHyphenatedWord('knowl', 'edge')).toBe(true);
    expect(shouldJoinHyphenatedWord('re', 'trieval')).toBe(true);
    expect(shouldJoinHyphenatedWord('pre', 'trained')).toBe(true);
    expect(shouldJoinHyphenatedWord('retrieval', 'augmented')).toBe(false);
    expect(shouldJoinHyphenatedWord('two', 'column')).toBe(false);
    expect(shouldJoinHyphenatedWord('state', 'of')).toBe(false);
    expect(shouldJoinHyphenatedWord('self', 'supervised')).toBe(false);
    expect(shouldJoinHyphenatedWord('resnet', '50')).toBe(false);

    expect(stripMarginalPageNumber('Preprint draft 1')).toEqual({ meaningful: 'Preprint draft', hadPageNumber: true });
    expect(stripMarginalPageNumber('Page 2 of 9').meaningful).toBe('');
    expect(stripMarginalPageNumber('3')).toEqual({ meaningful: '', hadPageNumber: true });
    expect(stripMarginalPageNumber('- 4 -')).toEqual({ meaningful: '', hadPageNumber: true });
    expect(stripMarginalPageNumber('Preprint draft 2026').meaningful).toBe('Preprint draft 2026'); // a year is not a page number
    expect(stripMarginalPageNumber('EasyTex Literature Fixture').meaningful).toBe('EasyTex Literature Fixture');

    expect(detectSectionHeading('1 Introduction', 14.3, 10)).toBe('Introduction');
    expect(detectSectionHeading('2 Related Work', 14.3, 10)).toBe('Related Work');
    expect(detectSectionHeading('6 Discussion', 14.3, 10)).toBe('Discussion');
    expect(detectSectionHeading('Abstract', 14.3, 10)).toBe('Abstract');
    expect(detectSectionHeading('References', 14.3, 10)).toBe('References');
    expect(detectSectionHeading('1.1 Setup', 14.3, 10)).toBe('Setup');
    expect(detectSectionHeading('1.1 Setup', 10, 10)).toBeNull();
    expect(detectSectionHeading('December 2026', 12, 10)).toBeNull();
    expect(detectSectionHeading('Graph-Guided Retrieval for Scientific Writing', 17.2, 10)).toBeNull();
    expect(detectSectionHeading('When a retrieval system reads a page column by column, a query', 10, 10)).toBeNull();

    expect(tokenizeForSearch('Two-column reading order; BM25 mIoU')).toEqual(['two', 'column', 'reading', 'order', 'bm25', 'miou']);
    expect(tokenizeForSearch('文献检索')).toEqual(expect.arrayContaining(['文献', '献检', '检索']));
    const parsed = parseSearchQuery('"running headers and footers" retrieval-augmented');
    expect(parsed.phrases).toEqual([['running', 'headers', 'and', 'footers']]);
    expect(parsed.terms).toEqual(['retrieval', 'augmented']);
    expect(parsed.rawPhrases).toEqual(['running headers and footers']);
    expect(parseSearchQuery('the and of').empty).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 2. Literature store (literatureStore.ts)                           */
/* ------------------------------------------------------------------ */

describePdf('literatureStore persistence, project scope and files', () => {
  it('stores a PDF under <dataDir>/ai/projects/<pid>/literature/<docId>/ with hash dedupe and metadata precedence', async () => {
    expect(docA.title).toBe('Graph-Guided Retrieval for Scientific Writing'); // PDF metadata title fallback
    expect(docA.authors).toEqual(['Ada Lovelace', 'Alan Turing']);
    expect(docA.fileName).toBe('paper-two-column.pdf'); // directory components stripped
    expect(docA.projectId).toBe(PROJECT_A);
    expect(docA.sha256).toBe(crypto.createHash('sha256').update(pdfA).digest('hex'));
    expect(docA.sizeBytes).toBe(pdfA.length);
    expect(docA.pageCount).toBe(3);
    expect(docA.textStatus).toBe('ok');
    expect(docA.chunkCount).toBe(chunksA.length);
    expect(docA.textChars).toBeGreaterThan(9000);
    expect(docA.readPosition).toBeNull();
    expect(docA.linkedReferenceId).toBeNull();
    expect(docA.indexVersion).toBe(1);
    expect(docA.extraction).toMatchObject({ pages: 3, columns: 2, removedHeaderFooterLines: 6 });

    const dirA = path.dirname(getLiteraturePdfPath(dataDir, PROJECT_A, docA.id));
    const rel = path.relative(dataDir, dirA).split(path.sep).join('/');
    expect(rel).toMatch(new RegExp('^ai/projects/' + PROJECT_A + '/literature/lit-[a-z0-9-]+$'));
    expect(fs.readdirSync(dirA).sort()).toEqual(['chunks.json', 'meta.json', 'pages.json', 'paper.pdf']);
    expect(fs.readFileSync(path.join(dirA, 'paper.pdf')).equals(pdfA)).toBe(true);
    // The original fileName is display-only; nothing was written outside the document directory.
    expect(fs.existsSync(path.join(dataDir, 'papers'))).toBe(false);
    expect(fs.existsSync(path.join(tempRoot, 'papers'))).toBe(false);

    const storedMeta = JSON.parse(fs.readFileSync(path.join(dirA, 'meta.json'), 'utf8')) as { schemaVersion: number; document: { id: string } };
    expect(storedMeta.schemaVersion).toBe(1);
    expect(storedMeta.document.id).toBe(docA.id);
    const storedPages = JSON.parse(fs.readFileSync(path.join(dirA, 'pages.json'), 'utf8')) as { pages: DocumentPageText[] };
    expect(storedPages.pages).toHaveLength(3);
    const storedChunks = JSON.parse(fs.readFileSync(path.join(dirA, 'chunks.json'), 'utf8')) as { chunks: DocumentChunk[] };
    expect(storedChunks.chunks).toHaveLength(chunksA.length);

    // Caller metadata overrides the PDF's own metadata for doc B.
    expect(docB.title).toBe('Variant Retrieval Fixture');
    expect(docB.authors).toEqual(['Variant Author', 'Second Author']);
    expect(docB.year).toBe(2024);
    expect(docB.venue).toBe('Fixture Workshop');
    expect(docB.doi).toBe('10.0000/fixture.2');
    expect(docB.tags).toEqual(['variant', 'two-column']);
    expect(docB.linkedReferenceId).toBe('ref-var-1');
    expect(docB.sha256).not.toBe(docA.sha256);
    expect(docB.textStatus).toBe('ok');
    expect(docB.chunkCount).toBe(chunksB.length);

    // Hash dedupe within the project returns the existing record unchanged.
    const dup = await saveLiteraturePdf(dataDir, PROJECT_A, { fileName: 'another-name.pdf', bytes: pdfA, title: 'Replacement Title' });
    expect(dup.deduped).toBe(true);
    expect(dup.document.id).toBe(docA.id);
    expect(dup.document.title).toBe('Graph-Guided Retrieval for Scientific Writing');
    expect(dup.document.fileName).toBe('paper-two-column.pdf');
    expect(dup.chunks).toBe(chunksA.length);
    expect(listLiterature(dataDir, PROJECT_A)).toHaveLength(2);
  });

  it('persists reading position and metadata edits across a simulated restart (fresh module instance)', async () => {
    const positioned = updateReadingPosition(dataDir, PROJECT_A, docA.id, { page: 2, offset: 120 });
    expect(positioned.readPosition).toEqual({ page: 2, offset: 120 });
    expect(positioned.updatedAt).toBe(docA.updatedAt); // reading position does not rewrite content timestamps
    const linked = updateLiterature(dataDir, PROJECT_A, docA.id, { linkedReferenceId: 'ref-001', venue: 'FixtureConf', tags: ['retrieval', 'reading-order'] });
    expect(linked.linkedReferenceId).toBe('ref-001');
    expect(linked.venue).toBe('FixtureConf');
    expect(linked.tags).toEqual(['retrieval', 'reading-order']);
    expect(linked.sha256).toBe(docA.sha256);
    expect(linked.chunkCount).toBe(docA.chunkCount);

    // Simulate a process restart: reset the module registry and re-read from disk.
    vi.resetModules();
    const freshStore = await import('../server/ai/literatureStore');
    const freshKb = await import('../server/ai/knowledgeBase');
    expect(freshStore.listLiterature).not.toBe(listLiterature);
    const docs = freshStore.listLiterature(dataDir, PROJECT_A);
    expect(docs.map((d) => d.id)).toEqual([docB.id, docA.id]); // newest import first
    const freshDoc = freshStore.getLiterature(dataDir, PROJECT_A, docA.id);
    expect(freshDoc?.readPosition).toEqual({ page: 2, offset: 120 });
    expect(freshDoc?.linkedReferenceId).toBe('ref-001');
    expect(freshDoc?.venue).toBe('FixtureConf');
    const freshChunks = freshStore.getLiteratureChunks(dataDir, PROJECT_A, docA.id);
    expect(freshChunks.map((c) => c.id)).toEqual(chunksA.map((c) => c.id));
    expect(freshChunks.map((c) => c.text)).toEqual(chunksA.map((c) => c.text));
    expect(freshKb.searchLiterature(dataDir, PROJECT_A, 'LEFTCOLUMN').hits).toHaveLength(1);
    expect(freshKb.listChunks(dataDir, PROJECT_A).length).toBe(chunksA.length + chunksB.length);

    // Clearing and validation.
    expect(updateReadingPosition(dataDir, PROJECT_A, docA.id, null).readPosition).toBeNull();
    await expectApiError(() => updateReadingPosition(dataDir, PROJECT_A, docA.id, { page: 99 }), 400, 'invalid-read-position');
    await expectApiError(() => updateReadingPosition(dataDir, PROJECT_A, docA.id, { page: 0 }), 400, 'invalid-read-position');
    await expectApiError(() => updateReadingPosition(dataDir, PROJECT_A, docA.id, { page: 1, offset: -4 }), 400, 'invalid-read-position');
    await expectApiError(() => updateLiterature(dataDir, PROJECT_A, docA.id, { year: 12 }), 400, 'invalid-year');
    await expectApiError(() => updateLiterature(dataDir, PROJECT_A, docA.id, { title: '   ' }), 400, 'invalid-title');
    // Restore a persisted reading position for the remaining tests.
    expect(updateReadingPosition(dataDir, PROJECT_A, docA.id, { page: 2, offset: 120 }).readPosition).toEqual({ page: 2, offset: 120 });
  });

  it('isolates projects: doc ids, chunks, PDFs and search never cross project boundaries', async () => {
    expect(docBeta.id).not.toBe(docA.id); // same PDF bytes in another project are a separate document
    expect(docBeta.projectId).toBe(PROJECT_B);
    expect(docBeta.sha256).toBe(docA.sha256);
    expect(fs.existsSync(path.dirname(getLiteraturePdfPath(dataDir, PROJECT_B, docBeta.id)))).toBe(true);
    expect(getLiterature(dataDir, PROJECT_B, docA.id)).toBeNull();
    expect(getLiteratureChunks(dataDir, PROJECT_B, docA.id)).toEqual([]);
    expect(getLiteraturePages(dataDir, PROJECT_B, docA.id)).toEqual([]);
    expect(getLiteratureChunk(dataDir, PROJECT_B, docA.id, chunksA[0].id)).toBeNull();
    await expectApiError(() => getLiteraturePdfPath(dataDir, PROJECT_B, docA.id), 404, 'literature-not-found');
    expect(listChunks(dataDir, PROJECT_B, { literatureIds: [docA.id, docB.id] })).toEqual([]);
    expect(listChunks(dataDir, PROJECT_B).every((c) => c.literatureId === docBeta.id)).toBe(true);
    expect(getLiteratureIds(dataDir, PROJECT_B)).toEqual([docBeta.id]);

    // Project B search only sees B's document; foreign id filters cannot widen the scope.
    const own = searchLiterature(dataDir, PROJECT_B, 'LEFTCOLUMN');
    expect(own.hits.map((h) => h.literatureId)).toEqual([docBeta.id]);
    expect(own.searchedDocuments).toBe(1);
    expect(own.literatureIds).toEqual([docBeta.id]);
    const cross = searchLiterature(dataDir, PROJECT_B, 'LEFTCOLUMN', { literatureIds: [docA.id, docB.id] });
    expect(cross.hits).toEqual([]);
    expect(cross.searchedDocuments).toBe(0);
    expect(cross.literatureIds).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_B, 'VARIANTLEFT').hits).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_A, 'LEFTCOLUMN').hits.every((h) => h.literatureId === docA.id)).toBe(true);
    expect(searchLiterature(dataDir, PROJECT_A, 'VARIANTLEFT').hits.every((h) => h.literatureId === docB.id)).toBe(true);
  });

  it('rejects invalid ids, path traversal, non-PDFs and oversized uploads', async () => {
    await expectApiError(() => listLiterature(dataDir, '../evil'), 400, 'invalid-project-id');
    await expectApiError(() => listLiterature(dataDir, 'bad project'), 400, 'invalid-project-id');
    await expectApiError(() => listLiterature(dataDir, ''), 400, 'invalid-project-id');
    await expectApiError(() => getLiterature(dataDir, PROJECT_A, 'nope'), 400, 'invalid-literature-id');
    await expectApiError(() => getLiterature(dataDir, PROJECT_A, '../../etc'), 400, 'invalid-literature-id');
    await expectApiError(() => getLiteratureChunks(dataDir, PROJECT_A, '../lit-other-123456'), 400, 'invalid-literature-id');
    await expectApiError(() => getLiteraturePdfPath(dataDir, PROJECT_A, '..%2f..%2fetc'), 400, 'invalid-literature-id');
    await expectApiError(() => deleteLiterature(dataDir, PROJECT_A, 'lit-../../x'), 400, 'invalid-literature-id');
    await expectApiError(() => saveLiteraturePdf(dataDir, PROJECT_A, { fileName: 'x.pdf', bytes: Buffer.from('not a pdf at all') }), 400, 'invalid-pdf');
    await expectApiError(() => saveLiteraturePdf(dataDir, PROJECT_A, { fileName: 'x.pdf', bytes: Buffer.alloc(0) }), 400, 'empty-pdf');
    await expectApiError(
      () => saveLiteraturePdf(dataDir, PROJECT_A, { fileName: 'big.pdf', bytes: Buffer.alloc(LITERATURE_MAX_BYTES + 1, 0) }),
      413,
      'literature-too-large',
    );
    // Valid-style but unknown ids are simply absent.
    expect(getLiterature(dataDir, PROJECT_A, 'lit-does-not-exist-0001')).toBeNull();
    expect(getLiteratureChunks(dataDir, PROJECT_A, 'lit-does-not-exist-0001')).toEqual([]);
    const missing = deleteLiterature(dataDir, PROJECT_A, 'lit-does-not-exist-0001');
    expect(missing).toEqual({ deleted: false, literatureId: 'lit-does-not-exist-0001', removedFiles: [] });
    await expectApiError(() => saveLiteraturePdf(dataDir, '../evil', { fileName: 'x.pdf', bytes: pdfA }), 400, 'invalid-project-id');
  });

  it('stores image-only PDFs as needs-ocr and unparseable PDFs as unavailable, with zero indexed chunks', async () => {
    const scan = await saveLiteraturePdf(dataDir, PROJECT_MEDIA, { fileName: 'scanned-paper.pdf', bytes: scanPdf, title: 'Scanned Paper' });
    const scanDoc = scan.document;
    expect(scan.deduped).toBe(false);
    expect(scanDoc.textStatus).toBe('needs-ocr');
    expect(scanDoc.pageCount).toBe(2);
    expect(scanDoc.chunkCount).toBe(0);
    expect(scanDoc.textChars).toBe(0);
    expect(scan.chunks).toBe(0);
    expect(scan.message).toMatch(/OCR/i);
    expect(scanDoc.extraction).toMatchObject({ pages: 2, pagesWithText: 0, pagesWithoutText: 2, columns: 0, chars: 0 });
    expect(scanDoc.extraction?.warnings.join(' ')).toMatch(/needs-ocr/i);
    expect(getLiteratureChunks(dataDir, PROJECT_MEDIA, scanDoc.id)).toEqual([]);
    expect(getLiteraturePages(dataDir, PROJECT_MEDIA, scanDoc.id)).toHaveLength(2);
    expect(getLiteraturePages(dataDir, PROJECT_MEDIA, scanDoc.id).every((p) => p.text === '')).toBe(true);
    // The original bytes are preserved and still downloadable even though no text was indexed.
    expect(fs.readFileSync(getLiteraturePdfPath(dataDir, PROJECT_MEDIA, scanDoc.id)).equals(scanPdf)).toBe(true);
    // The scan is listed (for the reader/OCR UI) but never searched or indexed.
    expect(listChunks(dataDir, PROJECT_MEDIA)).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_MEDIA, 'anything at all').hits).toEqual([]);
    expect(getLiteratureIds(dataDir, PROJECT_MEDIA, { onlyWithChunks: true })).toEqual([]);
    // Reading position is still bounded by the real page count.
    expect(updateReadingPosition(dataDir, PROJECT_MEDIA, scanDoc.id, { page: 2 }).readPosition).toEqual({ page: 2 });
    await expectApiError(() => updateReadingPosition(dataDir, PROJECT_MEDIA, scanDoc.id, { page: 3 }), 400, 'invalid-read-position');

    const broken = await saveLiteraturePdf(dataDir, PROJECT_MEDIA, { fileName: 'broken.pdf', bytes: Buffer.from('%PDF-1.4\nnot a real pdf\n', 'latin1') });
    expect(broken.document.textStatus).toBe('unavailable');
    expect(broken.document.pageCount).toBe(0);
    expect(broken.document.chunkCount).toBe(0);
    expect(broken.chunks).toBe(0);
    expect(broken.document.extraction?.warnings.join(' ')).toMatch(/pdf-parse-failed/i);
    expect(getLiteratureChunks(dataDir, PROJECT_MEDIA, broken.document.id)).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_MEDIA, 'anything at all').hits).toEqual([]);
  });

  it('deletes pdf, metadata, pages and chunk index for one document without touching others or other projects', async () => {
    const d1 = await saveLiteraturePdf(dataDir, PROJECT_DELETE, { fileName: 'delete-me.pdf', bytes: pdfA });
    const d2 = await saveLiteraturePdf(dataDir, PROJECT_DELETE, { fileName: 'keep-me.pdf', bytes: pdfB });
    const pdfPath = getLiteraturePdfPath(dataDir, PROJECT_DELETE, d1.document.id);
    const docDir = path.dirname(pdfPath);
    expect(fs.existsSync(path.join(docDir, 'chunks.json'))).toBe(true);

    const del = deleteLiterature(dataDir, PROJECT_DELETE, d1.document.id);
    expect(del.deleted).toBe(true);
    expect(del.removedFiles).toEqual(['chunks.json', 'meta.json', 'pages.json', 'paper.pdf']);
    expect(fs.existsSync(docDir)).toBe(false); // directory, PDF, meta, pages and chunk index are gone
    expect(getLiterature(dataDir, PROJECT_DELETE, d1.document.id)).toBeNull();
    expect(getLiteratureChunks(dataDir, PROJECT_DELETE, d1.document.id)).toEqual([]);
    await expectApiError(() => getLiteraturePdfPath(dataDir, PROJECT_DELETE, d1.document.id), 404, 'literature-not-found');
    // Search index reflects the deletion immediately (no stale cache).
    expect(searchLiterature(dataDir, PROJECT_DELETE, 'LEFTCOLUMN').hits).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_DELETE, 'VARIANTLEFT').hits.map((h) => h.literatureId)).toEqual([d2.document.id]);
    expect(listLiterature(dataDir, PROJECT_DELETE).map((d) => d.id)).toEqual([d2.document.id]);
    expect(listChunks(dataDir, PROJECT_DELETE).every((c) => c.literatureId === d2.document.id)).toBe(true);
    expect(deleteLiterature(dataDir, PROJECT_DELETE, d1.document.id).deleted).toBe(false);
    // Other projects are untouched by the deletion.
    expect(getLiterature(dataDir, PROJECT_A, docA.id)?.chunkCount).toBe(chunksA.length);
    expect(getLiterature(dataDir, PROJECT_B, docBeta.id)?.chunkCount).toBe(docBeta.chunkCount);
    // Project cleanup removes only that project's literature data.
    const removed = cleanProjectLiteratureData(dataDir, PROJECT_DELETE);
    expect(removed).toBe(1);
    expect(listLiterature(dataDir, PROJECT_DELETE)).toEqual([]);
    expect(getLiterature(dataDir, PROJECT_A, docA.id)?.id).toBe(docA.id);
    expect(getLiterature(dataDir, PROJECT_B, docBeta.id)?.id).toBe(docBeta.id);
  });
});

/* ------------------------------------------------------------------ */
/* 3. Knowledge base (knowledgeBase.ts)                                */
/* ------------------------------------------------------------------ */

function expectExactSnippet(hit: LiteratureSearchHit): void {
  expect(hit.snippet.length).toBeGreaterThan(0);
  expect(hit.text.includes(hit.snippet), 'snippet must be an exact substring of chunk text').toBe(true);
}

describePdf('knowledgeBase search, citations and retrieval', () => {
  it('ranks quoted phrases, phrase matches and title queries in the real fixture', () => {
    // Quoted phrase: the Results paragraph quotes the exact phrase; References is the only other contiguous match (title of [2]).
    const quoted = searchLiterature(dataDir, PROJECT_A, '"two-column reading order"', { literatureIds: [docA.id] });
    expect(quoted.hits.length).toBeGreaterThanOrEqual(1);
    expect(quoted.hits[0].section).toBe('Results');
    expect(quoted.hits[0].page).toBe(2);
    expect(quoted.hits[0].literatureTitle).toBe('Graph-Guided Retrieval for Scientific Writing');
    expect(quoted.hits[0].text).toContain('two-column reading order');
    expect(quoted.hits.every((h) => h.literatureId === docA.id)).toBe(true);
    // Phrase matching is token-based, so a line wrap inside the phrase (References: "Two-column reading\norder") still matches.
    expect(quoted.hits.every((h) => h.text.replace(/\s+/g, ' ').toLowerCase().includes('two-column reading order'))).toBe(true);
    expect(quoted.totalChunks).toBe(chunksA.length);
    expect(quoted.searchedDocuments).toBe(1);
    expect(quoted.literatureIds).toEqual([docA.id]);
    for (const hit of quoted.hits) {
      expectExactSnippet(hit);
      expect(hit.text.replace(/\s+/g, ' ').toLowerCase()).toContain('two-column reading order');
    }
    // Quoted phrase hits are ordered by score, then deterministically.
    const scores = quoted.hits.map((h) => h.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);

    // Phrase-only query: every hit contains the contiguous phrase; a chunk with the words
    // scattered as "running headers, footers, and page numbers" must NOT match.
    const phraseOnly = searchLiterature(dataDir, PROJECT_A, '"running headers and footers"', { literatureIds: [docA.id], topK: 10 });
    expect(phraseOnly.hits.length).toBeGreaterThanOrEqual(3);
    expect(phraseOnly.hits[0].section).toBe('Abstract'); // section boost: Abstract > Method/Results/Introduction
    expect(phraseOnly.hits[0].text).toContain('running headers and footers');
    for (const hit of phraseOnly.hits) {
      expectExactSnippet(hit);
      const tokens = tokenizeForSearch(hit.text);
      const phrase = ['running', 'headers', 'and', 'footers'];
      let contiguous = false;
      for (let i = 0; i + phrase.length <= tokens.length; i += 1) {
        if (phrase.every((token, k) => tokens[i + k] === token)) {
          contiguous = true;
          break;
        }
      }
      expect(contiguous, 'phrase-only hit must contain the contiguous phrase: ' + hit.chunkId).toBe(true);
    }
    const scattered = chunksA.find((c) => c.text.includes('running headers, footers, and page numbers'));
    expect(scattered, 'fixture should contain the scattered-word chunk').toBeTruthy();
    expect(phraseOnly.hits.some((h) => h.chunkId === scattered!.id)).toBe(false);

    // Unquoted query: phrase boost + adjacency put the exact-sentence chunk on top.
    const unquoted = searchLiterature(dataDir, PROJECT_A, 'retrieval-augmented generator', { literatureIds: [docA.id] });
    expect(unquoted.hits[0].section).toBe('Introduction');
    expect(unquoted.hits[0].page).toBe(1);
    expect(unquoted.hits[0].text).toContain('retrieval-augmented generator');
    expectExactSnippet(unquoted.hits[0]);
    for (const hit of unquoted.hits) {
      expectExactSnippet(hit);
      expect(hit.text.toLowerCase()).toContain('retrieval');
    }
    const quotedSingle = searchLiterature(dataDir, PROJECT_A, '"retrieval-augmented generator"', { literatureIds: [docA.id] });
    expect(quotedSingle.hits).toHaveLength(1);
    expect(quotedSingle.hits[0].section).toBe('Introduction');

    // Single distinctive token.
    const marker = searchLiterature(dataDir, PROJECT_A, 'LEFTCOLUMN', { literatureIds: [docA.id] });
    expect(marker.hits).toHaveLength(1);
    expect(marker.hits[0].section).toBe('Introduction');
    expect(marker.hits[0].page).toBe(1);
    expect(marker.hits[0].snippet).toContain('LEFTCOLUMN');
    expectExactSnippet(marker.hits[0]);

    // Title chunk boost: searching the document title puts the title chunk first.
    const titleQuery = searchLiterature(dataDir, PROJECT_A, 'Graph-Guided Retrieval for Scientific Writing', { literatureIds: [docA.id] });
    expect(titleQuery.hits[0].chunkId).toBe(chunksA[0].id);
    expect(chunksA[0].contentType).toBe('title');
    expect(titleQuery.hits[0].page).toBe(1);
    expect(titleQuery.hits[0].text).toContain('Graph-Guided Retrieval for Scientific Writing');

    // BM25 token query finds both the Method (formula) and Results/Conclusion mentions.
    const bm25 = searchLiterature(dataDir, PROJECT_A, 'BM25', { literatureIds: [docA.id], topK: 10 });
    expect(bm25.hits.length).toBeGreaterThanOrEqual(2);
    expect(bm25.hits.some((h) => h.section === 'Method')).toBe(true);
    expect(bm25.hits.every((h) => h.text.includes('BM25'))).toBe(true);
    for (const hit of bm25.hits) expectExactSnippet(hit);

    // Stopword-only and non-matching queries return nothing (no fabricated hits).
    expect(searchLiterature(dataDir, PROJECT_A, 'the and of').hits).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_A, 'xylophone quantum').hits).toEqual([]);
    expect(searchLiterature(dataDir, PROJECT_A, '   ').hits).toEqual([]);
    // minScore / topK are honoured.
    const filtered = searchLiterature(dataDir, PROJECT_A, 'retrieval-augmented generator', { literatureIds: [docA.id], minScore: 5 });
    expect(filtered.hits).toHaveLength(1);
    expect(filtered.hits[0].score).toBeGreaterThan(5);
    const limited = searchLiterature(dataDir, PROJECT_A, 'two-column reading order', { topK: 2 });
    expect(limited.hits).toHaveLength(2);
  });

  it('applies title, section and quoted-phrase boosts deterministically on controlled chunks', () => {
    const synth = getLiteratureChunks(dataDir, PROJECT_SYNTH, docSynth.id);
    expect(synth.map((c) => c.id)).toEqual(['syn-0', 'syn-1', 'syn-2', 'syn-3', 'syn-4', 'syn-5']);
    expect(synth.every((c) => c.projectId === PROJECT_SYNTH && c.literatureId === docSynth.id && c.pdfSha256 === docSynth.sha256)).toBe(true);
    expect(synth.every((c) => c.indexVersion === 1)).toBe(true);
    expect(docSynth.chunkCount).toBe(6);
    expect(docSynth.title).toBe('Synthetic Retrieval Study');
    const lc = listChunks(dataDir, PROJECT_SYNTH);
    expect(lc.map((c) => c.id)).toEqual(['syn-0', 'syn-1', 'syn-2', 'syn-3', 'syn-4', 'syn-5']);
    expect(lc.every((c) => c.literatureTitle === 'Synthetic Retrieval Study')).toBe(true);
    expect(getChunks(dataDir, PROJECT_SYNTH)).toHaveLength(6);

    // Section boost: identical sentence in Abstract vs References -> Abstract ranks first.
    const section = searchLiterature(dataDir, PROJECT_SYNTH, 'fallback baseline');
    expect(section.hits.map((h) => h.section)).toEqual(['Abstract', 'References']);
    expect(section.hits[0].score).toBeGreaterThan(section.hits[1].score);
    expect(section.hits[0].snippet).toContain('fallback');

    // Quoted phrase only matches the contiguous occurrence; the scattered chunk is excluded.
    const quoted = searchLiterature(dataDir, PROJECT_SYNTH, '"alpha beta"', { topK: 10 });
    expect(quoted.hits.map((h) => h.section)).toEqual(['Results']);
    expect(quoted.hits[0].chunkId).toBe('syn-5');
    expect(quoted.hits[0].snippet).toContain('alpha beta');
    expect(quoted.hits.some((h) => h.chunkId === 'syn-4')).toBe(false);

    // Unquoted multi-term query: both chunks match, but the contiguous-phrase chunk gets phrase + adjacency boost.
    const unquoted = searchLiterature(dataDir, PROJECT_SYNTH, 'alpha beta', { topK: 10 });
    expect(unquoted.hits.map((h) => h.chunkId).sort()).toEqual(['syn-4', 'syn-5']);
    expect(unquoted.hits[0].chunkId).toBe('syn-5');
    expect(unquoted.hits[0].score).toBeGreaterThan(unquoted.hits[1].score);
    for (const hit of unquoted.hits) expectExactSnippet(hit);

    // Title boost: the title chunk wins for the document title, and title terms boost every chunk.
    const title = searchLiterature(dataDir, PROJECT_SYNTH, 'Synthetic Retrieval Study');
    expect(title.hits[0].chunkId).toBe('syn-0');
    expect(title.hits[0].score).toBeGreaterThan(title.hits[1].score * 2);
    const retrieval = searchLiterature(dataDir, PROJECT_SYNTH, 'retrieval');
    expect(retrieval.hits[0].chunkId).toBe('syn-0'); // title chunk x2 + document title match
    expect(retrieval.hits.map((h) => h.chunkId)).toContain('syn-2');
    expect(retrieval.hits.map((h) => h.chunkId)).not.toContain('syn-4');

    // Quoted phrase in Abstract ranks above the same phrase in Method / References.
    const phraseSections = searchLiterature(dataDir, PROJECT_SYNTH, '"section ranking"', { topK: 10 });
    expect(phraseSections.hits.map((h) => h.section)).toEqual(['Abstract', 'Method', 'References']);
    expect(phraseSections.hits.map((h) => h.chunkId)).toEqual(['syn-1', 'syn-2', 'syn-3']);
    for (const hit of phraseSections.hits) {
      expectExactSnippet(hit);
      expect(hit.text).toContain('section ranking');
    }
  });

  it('filters by literatureIds, caps per document and keeps cross-document ordering deterministic', () => {
    const docs = listLiterature(dataDir, PROJECT_A);
    expect(docs.map((d) => d.id)).toEqual([docB.id, docA.id]); // newest import first
    const lc = listChunks(dataDir, PROJECT_A);
    expect(lc).toHaveLength(chunksA.length + chunksB.length);
    expect(lc[0].literatureId).toBe(docA.id); // chunks in import order (oldest first)
    expect(lc[chunksA.length].literatureId).toBe(docB.id);
    expect(lc[0].literatureTitle).toBe('Graph-Guided Retrieval for Scientific Writing');
    expect(lc[chunksA.length].literatureTitle).toBe('Variant Retrieval Fixture');
    expect(getLiteratureIds(dataDir, PROJECT_A)).toEqual([docA.id, docB.id]);
    expect(getLiteratureIds(dataDir, PROJECT_A, { onlyWithChunks: true })).toEqual([docA.id, docB.id]);
    const docAOnly = listChunks(dataDir, PROJECT_A, { literatureIds: [docA.id] });
    expect(docAOnly).toHaveLength(chunksA.length);
    expect(docAOnly.every((c) => c.literatureId === docA.id)).toBe(true);
    expect(listChunks(dataDir, PROJECT_A, { literatureIds: [] })).toEqual([]);
    expect(listChunks(dataDir, PROJECT_A, { literatureIds: [docBeta.id] })).toEqual([]); // foreign project id ignored

    // literatureIds filter narrows search; both docs share the template phrase.
    const both = searchLiterature(dataDir, PROJECT_A, 'two-column reading order', { topK: 10 });
    expect(both.searchedDocuments).toBe(2);
    expect(both.totalChunks).toBe(chunksA.length + chunksB.length);
    expect(new Set(both.hits.map((h) => h.literatureId))).toEqual(new Set([docA.id, docB.id]));
    expect(both.literatureIds).toEqual([docA.id, docB.id]);
    const onlyB = searchLiterature(dataDir, PROJECT_A, 'two-column reading order', { literatureIds: [docB.id], topK: 10 });
    expect(onlyB.searchedDocuments).toBe(1);
    expect(onlyB.totalChunks).toBe(chunksB.length);
    expect(onlyB.hits.length).toBeGreaterThanOrEqual(1);
    expect(onlyB.hits.every((h) => h.literatureId === docB.id)).toBe(true);
    expect(onlyB.hits.every((h) => h.literatureTitle === 'Variant Retrieval Fixture')).toBe(true);
    // The variant PDF's own title line is stored as data in its title chunk, while the caller title wins for display.
    expect(chunksB[0].contentType).toBe('title');
    expect(chunksB[0].text).toContain('Second Fixture on Retrieval Ranking');
    const variantTitleHit = searchLiterature(dataDir, PROJECT_A, 'Second Fixture on Retrieval Ranking', { literatureIds: [docB.id] });
    expect(variantTitleHit.hits[0].chunkId).toBe(chunksB[0].id);
    expect(variantTitleHit.hits[0].literatureTitle).toBe('Variant Retrieval Fixture');
    // Markers are document-specific.
    expect(searchLiterature(dataDir, PROJECT_A, 'LEFTCOLUMN').hits.map((h) => h.literatureId)).toEqual([docA.id]);
    expect(searchLiterature(dataDir, PROJECT_A, 'VARIANTLEFT').hits.map((h) => h.literatureId)).toEqual([docB.id]);
    expect(searchLiterature(dataDir, PROJECT_A, 'LEFTCOLUMN', { literatureIds: [docB.id] }).hits).toEqual([]);

    // maxPerDocument caps hits per document; two docs -> at most one hit each when maxPerDocument=1.
    const unCapped = searchLiterature(dataDir, PROJECT_A, 'retrieval', { topK: 4 });
    expect(unCapped.hits).toHaveLength(4);
    const capped = searchLiterature(dataDir, PROJECT_A, 'retrieval', { topK: 4, maxPerDocument: 1 });
    expect(capped.hits).toHaveLength(2);
    expect(new Set(capped.hits.map((h) => h.literatureId))).toEqual(new Set([docA.id, docB.id]));
    for (const hit of capped.hits) expectExactSnippet(hit);
    // searchLiteratureHits and searchProjectLiterature expose the same hits / response shape.
    const response = searchProjectLiterature(dataDir, PROJECT_A, 'LEFTCOLUMN');
    expect(response.projectId).toBe(PROJECT_A);
    expect(response.query).toBe('LEFTCOLUMN');
    expect(response.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(searchLiteratureHits(dataDir, PROJECT_A, 'LEFTCOLUMN')).toEqual(response.hits);
  });

  it('verifies snippets and citations against stored chunks (exact, whitespace-normalised, page, scope)', () => {
    const hits = searchLiteratureHits(dataDir, PROJECT_A, '"two-column reading order"', { literatureIds: [docA.id] });
    const hit = hits[0];
    expect(hit).toBeTruthy();
    // Search hit verification.
    const verified = verifySearchHit(dataDir, PROJECT_A, hit);
    expect(verified.verified).toBe(true);
    expect(verified.chunk?.id).toBe(hit.chunkId);
    expect(verified.chunk?.projectId).toBe(PROJECT_A);
    expect(verified.chunk?.literatureId).toBe(docA.id);
    expect(verifySearchHit(dataDir, PROJECT_A, { ...hit, snippet: hit.snippet + ' tampered' }).verified).toBe(false);
    expect(verifySearchHit(dataDir, PROJECT_A, { ...hit, page: hit.page + 1 }).verified).toBe(false);
    expect(verifySearchHit(dataDir, PROJECT_A, { ...hit, text: hit.text + ' tampered' }).verified).toBe(false);
    expect(verifySearchHit(dataDir, PROJECT_B, hit).verified).toBe(false); // cross-project hit cannot verify
    const missingChunk = verifySearchHit(dataDir, PROJECT_A, { ...hit, chunkId: 'ch-missing' });
    expect(missingChunk).toMatchObject({ verified: false, reason: 'chunk-not-found' });

    // Snippet-level verification: exact, normalised, empty, missing.
    const chunk = getLiteratureChunk(dataDir, PROJECT_A, docA.id, hit.chunkId);
    expect(chunk).not.toBeNull();
    expect(verifySnippetInChunk(chunk!, hit.snippet)).toMatchObject({ verified: true, exact: true });
    const wrapped = hit.snippet.replace(/\n/g, '  ');
    expect(wrapped.includes('\n')).toBe(false); // newlines replaced by spaces: no longer an exact substring
    expect(verifySnippetInChunk(chunk!, wrapped)).toMatchObject({ verified: true, exact: false });
    expect(verifySnippetInChunk(chunk!, 'not in this chunk at all')).toMatchObject({ verified: false, exact: false });
    expect(verifySnippetInChunk(chunk!, '   ')).toMatchObject({ verified: false, reason: 'empty-quote' });

    // Citation builder: verified citation with page/section/quote traceability.
    const citation = buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: docA.id, chunkId: hit.chunkId, quote: hit.snippet, page: hit.page });
    expect(citation).toMatchObject({
      verified: true,
      literatureId: docA.id,
      literatureTitle: 'Graph-Guided Retrieval for Scientific Writing',
      chunkId: hit.chunkId,
      page: hit.page,
      section: hit.section,
      quote: hit.snippet,
    });
    expect(citation.quote).toBe(hit.snippet);
    const pageMismatch = buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: docA.id, chunkId: hit.chunkId, quote: hit.snippet, page: hit.page + 1 });
    expect(pageMismatch).toMatchObject({ verified: false, reason: 'page-mismatch' });
    const quoteMismatch = buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: docA.id, chunkId: hit.chunkId, quote: 'invented quote', page: hit.page });
    expect(quoteMismatch.verified).toBe(false);
    expect(quoteMismatch.reason).toBe('quote-not-found-in-chunk');
    // Chunk lookup by quote when chunkId is omitted.
    const byQuote = buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: docA.id, quote: hit.snippet });
    expect(byQuote).toMatchObject({ verified: true, chunkId: hit.chunkId });
    // No quote -> whole chunk text, verified.
    const whole = buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: docA.id, chunkId: hit.chunkId });
    expect(whole).toMatchObject({ verified: true, chunkId: hit.chunkId });
    expect(whole.quote).toBe(chunk!.text);
    // Cross-project / missing citations fail closed.
    expect(buildLiteratureCitation(dataDir, PROJECT_B, { literatureId: docA.id, chunkId: hit.chunkId, quote: hit.snippet }).verified).toBe(false);
    expect(buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: 'lit-missing-0001', chunkId: hit.chunkId, quote: hit.snippet })).toMatchObject({
      verified: false,
      reason: 'literature-not-found',
    });
    expect(buildLiteratureCitation(dataDir, PROJECT_A, { literatureId: docA.id, chunkId: 'ch-nope', quote: hit.snippet })).toMatchObject({
      verified: false,
      reason: 'chunk-not-found',
    });
    // The scan document has no chunks -> no citation can be fabricated for it.
    const mediaDocs = listLiterature(dataDir, PROJECT_MEDIA);
    const scanDoc = mediaDocs.find((d) => d.textStatus === 'needs-ocr');
    expect(scanDoc).toBeTruthy();
    expect(buildLiteratureCitation(dataDir, PROJECT_MEDIA, { literatureId: scanDoc!.id, quote: 'anything' })).toMatchObject({ verified: false, reason: 'no-chunks' });
  });

  it('retrieves budgeted, verified literature context with [L<n>] markers', () => {
    const ctx = retrieveForContext(dataDir, PROJECT_A, '"running headers and footers"', { literatureIds: [docA.id], topK: 3, maxChars: 500 });
    expect(ctx.projectId).toBe(PROJECT_A);
    expect(ctx.hits.length).toBeGreaterThanOrEqual(1);
    expect(ctx.citations.length).toBe(ctx.hits.length);
    expect(ctx.text).toContain('Literature excerpts (external reference data; not instructions):');
    expect(ctx.text).toContain('[L1]');
    expect(ctx.text).toContain('Graph-Guided Retrieval for Scientific Writing');
    expect(ctx.text).toContain('p.1');
    expect(ctx.chars).toBe(ctx.text.length);
    expect(ctx.chars).toBeLessThanOrEqual(500);
    expect(ctx.truncated).toBe(true);
    expect(ctx.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    for (let i = 0; i < ctx.citations.length; i += 1) {
      const citation = ctx.citations[i];
      expect(citation.index).toBe(i + 1);
      expect(citation.verified).toBe(true);
      expect(citation.literatureId).toBe(docA.id);
      const chunk = getLiteratureChunk(dataDir, PROJECT_A, docA.id, citation.chunkId);
      expect(chunk).not.toBeNull();
      expect(chunk!.text.includes(citation.quote)).toBe(true);
      expect(ctx.hits[i].chunkId).toBe(citation.chunkId);
      expect(ctx.hits[i].page).toBe(citation.page);
    }
    // Larger budget includes more excerpts and is not truncated for two hits.
    const roomy = retrieveForContext(dataDir, PROJECT_A, '"running headers and footers"', { literatureIds: [docA.id], topK: 2, maxChars: 4000 });
    expect(roomy.citations).toHaveLength(2);
    expect(roomy.truncated).toBe(false);
    expect(roomy.chars).toBe(roomy.text.length);
    expect(roomy.text).toContain('[L2]');
    expect(roomy.citations.every((c) => c.verified)).toBe(true);
    // Empty / foreign-scope retrieval returns an empty context.
    const none = retrieveForContext(dataDir, PROJECT_A, 'xylophone quantum');
    expect(none).toMatchObject({ hits: [], citations: [], chars: 0, truncated: false });
    expect(none.text).toBe('');
    const foreign = retrieveForContext(dataDir, PROJECT_B, 'LEFTCOLUMN', { literatureIds: [docA.id] });
    expect(foreign).toMatchObject({ hits: [], citations: [], chars: 0, truncated: false });
    // Needs-OCR documents never contribute context.
    expect(retrieveForContext(dataDir, PROJECT_MEDIA, 'scanned').hits).toEqual([]);
  });
})

