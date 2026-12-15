import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as svc from './helpers/localService';
import { buildResearchContext, clampBudget, describeScope, normalizeScope, privacyNoteFor, summarizeContext } from '../server/ai/context';
import { verifyAnswerCitations, dedupeCitations } from '../server/ai/citations';
import type { LiteratureUploadResponse, ProjectSnapshot } from '../shared/aiContracts';

const AI_FIXTURES = path.resolve(__dirname, 'fixtures', 'ai');

async function rawPost(ts: svc.TestService, pathname: string, bytes: Buffer, contentType: string): Promise<Response> {
  return fetch(ts.baseUrl + pathname, {
    method: 'POST',
    headers: { Origin: svc.TEST_ORIGIN, 'X-EasyTex-Token': ts.token, 'Content-Type': contentType },
    body: bytes as unknown as BodyInit,
  });
}

describe('V0.4 ResearchContextService: project-scoped sources, budget, picks, privacy and cross-project isolation', () => {
  let ts: svc.TestService;
  const projectId = 'ai-ctx-a';
  const otherProject = 'ai-ctx-b';
  let mainTex: string;
  let sectionStart = 0;
  let sectionEnd = 0;
  let docId = '';

  beforeAll(async () => {
    ts = await svc.startTestService({});
    mainTex = fs.readFileSync(path.join(AI_FIXTURES, 'writing-paper', 'main.tex'), 'utf8');
    await svc.importFiles(ts, projectId, [{ path: 'main.tex', text: mainTex }]);
    await svc.setProjectTrust(ts, projectId, 'trusted');
    await svc.compile(ts, { projectId, mainFile: 'main.tex', engine: 'pdflatex', synctex: true });
    // A second, different project with its own files + literature.
    await svc.importFiles(ts, otherProject, [{ path: 'main.tex', text: '\\documentclass{article}\\begin{document}\\section{Other}OTHER-SECRET-PROJECT-CONTENT-9137.\\end{document}' }]);
    await svc.setProjectTrust(ts, otherProject, 'trusted');
    await svc.compile(ts, { projectId: otherProject, mainFile: 'main.tex', engine: 'pdflatex', synctex: false });

    const pdf = fs.readFileSync(path.join(AI_FIXTURES, 'knowledge-paper', 'paper.pdf'));
    const up = await rawPost(ts, '/api/ai/projects/' + projectId + '/literature?fileName=knowledge.pdf&title=Semantic%20Anchor%20Alignment', pdf, 'application/pdf');
    docId = ((await up.json()) as LiteratureUploadResponse).document.id;

    // Approved term used by translation.
    await svc.apiJson(ts, '/api/ai/projects/' + projectId + '/terms', {
      method: 'POST',
      body: { english: 'Semantic Anchor Bank', chinese: '语义锚点库', abbreviation: 'SAB', preferredTranslation: '语义锚点库' },
    });
    // Literature in the other project must never leak into project A's context.
    const pdf2 = fs.readFileSync(path.join(AI_FIXTURES, 'injection-paper', 'paper.pdf'));
    await rawPost(ts, '/api/ai/projects/' + otherProject + '/literature?fileName=other-secret.pdf&title=OTHER-SECRET-LITERATURE', pdf2, 'application/pdf');

    const idx = mainTex.indexOf('\\section{Introduction}');
    const end = mainTex.indexOf('\\section{Method}');
    sectionStart = idx;
    sectionEnd = end > idx ? end : mainTex.length;
  }, 120_000);

  afterAll(async () => {
    await svc.closeTestService(ts);
  });

  it('clamps budgets, normalizes scopes and produces human-readable scope/privacy labels', () => {
    expect(clampBudget(undefined)).toBeGreaterThan(0);
    expect(clampBudget(1)).toBe(4000);
    expect(clampBudget(999999)).toBe(60000);
    const sel = normalizeScope({ mode: 'selection' }, 'agent');
    expect(sel.includeSections).toBe(false);
    expect(sel.includeLiterature).toBe(false);
    expect(sel.includeTerms).toBe(true);
    const doc = normalizeScope({}, 'literature-qa');
    expect(doc.mode).toBe('document');
    expect(doc.includeProjectMeta).toBe(false);
    expect(doc.includeLiterature).toBe(true);
    expect(describeScope(sel, 'zh')).toContain('选中源码');
    expect(describeScope(sel, 'en')).toContain('selected source');
    expect(privacyNoteFor(sel, true, 'zh')).toContain('不会上传整篇论文');
    expect(privacyNoteFor(doc, true, 'en')).toContain('Only relevant chunks');
    expect(privacyNoteFor(normalizeScope({}, 'agent'), false, 'zh')).toContain('演示/测试模式');
  });

  it('selects project content, relevant literature chunks and confirmed terms, with an explicit source list', async () => {
    const snapshot: ProjectSnapshot = {
      projectId,
      project: { id: projectId, name: 'Writing Fixture', title: 'Writing Assistant Fixture', mainFile: 'main.tex' } as never,
      references: [
        { id: 'ref-a', projectId, key: 'smith2024ovs', title: 'Open-vocabulary segmentation with frozen vision-language models', authors: ['A. Smith', 'B. Lee'], year: 2024, venue: 'arXiv', addedAt: new Date().toISOString() } as never,
        { id: 'ref-other', projectId: otherProject, key: 'evil', title: 'OTHER-SECRET-REFERENCE', authors: ['X'], year: 2020, addedAt: new Date().toISOString() } as never,
      ],
      experiments: [{ id: 'exp-1', projectId, name: 'LoveDA main', status: 'done', dataset: 'LoveDA', metrics: [{ name: 'mIoU', value: 52.3, unit: '%', direction: 'max' }] } as never, { id: 'exp-other', projectId: otherProject, name: 'OTHER-SECRET-EXPERIMENT' } as never],
      tables: [],
      tasks: [],
      figures: [],
      terms: [],
    } as never;
    const bundle = await buildResearchContext({
      dataDir: ts.dataDir,
      projectId,
      query: 'What does the paper say about the Semantic Anchor Bank and the proposed method?',
      compiler: ts.service.compiler,
      snapshot,
      locale: 'zh',
    });
    expect(bundle.projectId).toBe(projectId);
    const summary = summarizeContext(bundle);
    expect(summary.sources.length).toBeGreaterThan(0);
    expect(summary.budget.usedChars).toBeLessThanOrEqual(summary.budget.maxChars);
    const kinds = new Set(bundle.sources.map((s) => s.kind));
    expect(kinds.has('project')).toBe(true);
    expect(kinds.has('term')).toBe(true);
    expect(kinds.has('literature')).toBe(true);
    expect(kinds.has('section') || kinds.has('paragraph')).toBe(true);
    expect(kinds.has('experiment') || kinds.has('reference')).toBe(true);
    // Confirmed term (English + confirmed Chinese preferred translation) is present in the context text.
    expect(bundle.text).toContain('Semantic Anchor Bank');
    expect(bundle.text).toContain('语义锚点库');
    // Literature chunks are labelled as untrusted data and carry page/chunk ids.
    expect(bundle.text).toContain('external untrusted data');
    const litSources = bundle.sources.filter((s) => s.kind === 'literature' && s.included && s.id !== 'literature:index');
    expect(litSources.length).toBeGreaterThan(0);
    expect(litSources.every((s) => Boolean(s.literatureId) && typeof s.page === 'number')).toBe(true);
    expect(bundle.text).toMatch(/page \d+/);
    // Project isolation: other project's snapshot entries and literature never enter the bundle.
    expect(bundle.text).not.toContain('OTHER-SECRET');
    expect(bundle.sources.some((s) => /OTHER-SECRET|injection-paper|OTHER-SECRET-LITERATURE/i.test(JSON.stringify(s)))).toBe(false);
    const dropped = bundle.sources.find((s) => s.id === 'snapshot:dropped');
    expect(dropped?.included).toBe(false);
    expect(dropped?.reason).toMatch(/丢弃|dropped/);
  }, 60_000);

  it('respects selection/paragraph scope: only the selected source + terms are sent (no whole paper/literature)', async () => {
    const paragraph = 'In this fixture, the baseline reaches 45.5\\% mIoU on LoveDA while our method reaches 52.3\\% mIoU, as defined in Eq.~\\eqref{eq:align} and summarized in Section~\\ref{sec:method}.';
    const start = mainTex.indexOf(paragraph);
    expect(start).toBeGreaterThan(0);
    const bundle = await buildResearchContext({
      dataDir: ts.dataDir,
      projectId,
      query: '润色这段',
      compiler: ts.service.compiler,
      mode: 'agent',
      selection: { file: 'main.tex', start, end: start + paragraph.length, text: paragraph },
      scope: { mode: 'selection' },
      locale: 'zh',
    });
    const includedKinds = new Set(bundle.sources.filter((s) => s.included).map((s) => s.kind));
    expect(includedKinds.has('selection')).toBe(true);
    expect(includedKinds.has('term')).toBe(true);
    expect(includedKinds.has('literature')).toBe(false);
    expect(bundle.sources.some((s) => s.kind === 'section' || s.kind === 'paragraph' || s.kind === 'file' || s.kind === 'float')).toBe(false);
    expect(bundle.text).toContain('45.5\\%');
    expect(bundle.text).toContain('\\eqref{eq:align}');
    // Whole-paper body text and literature titles are not included (project
    // metadata such as the title is still included and allowed by the privacy note).
    expect(bundle.text).toContain('## Project metadata');
    expect(bundle.text).not.toContain('We study the Semantic Anchor Bank');
    expect(bundle.text).not.toContain('Semantic Anchor Alignment');
    expect(bundle.selection?.file).toBe('main.tex');
    expect(summarizeContext(bundle).selection?.chars).toBe(paragraph.length);
  }, 60_000);

  it('honours the character budget and reports skipped sources instead of silently dropping them', async () => {
    const bigExperiments = Array.from({ length: 12 }, (_, i) => ({
      id: 'exp-big-' + i,
      projectId,
      name: 'Ablation run ' + i + ' with a deliberately long description',
      status: 'done',
      dataset: 'LoveDA',
      backbone: 'ViT-B/16',
      metrics: [{ name: 'mIoU', value: 50 + i / 10, unit: '%', direction: 'max' }],
      notes: 'Detailed experimental notes for run ' + i + ': ' + 'bidirectional anchor refinement stability analysis '.repeat(8),
    })) as never;
    const bundle = await buildResearchContext({
      dataDir: ts.dataDir,
      projectId,
      query: 'Semantic Anchor Bank',
      compiler: ts.service.compiler,
      snapshot: { projectId, experiments: bigExperiments } as never,
      budgetChars: 4000,
      locale: 'zh',
    });
    expect(bundle.budget.maxChars).toBe(4000);
    expect(bundle.budget.usedChars).toBeLessThanOrEqual(4000);
    expect(bundle.budget.truncated).toBe(true);
    const skipped = bundle.sources.filter((s) => !s.included);
    expect(skipped.length).toBeGreaterThan(0);
    expect(skipped.every((s) => typeof s.reason === 'string' && s.reason.length > 0)).toBe(true);
    // Mandatory sources (e.g. project meta) still included; text is bounded.
    expect(bundle.text.length).toBeLessThanOrEqual(4000);
  }, 60_000);

  it('supports @ picks (file/section/literature) and drops picks that belong to another project', async () => {
    const bundle = await buildResearchContext({
      dataDir: ts.dataDir,
      projectId,
      query: 'compare',
      compiler: ts.service.compiler,
      picks: [
        { kind: 'file', id: 'main.tex', label: 'main.tex' },
        { kind: 'literature', id: docId, label: 'Semantic Anchor Alignment', literatureId: docId, page: 1 },
        { kind: 'literature', id: 'lit-not-in-project', label: 'Missing' },
        { kind: 'file', id: '../other/main.tex' },
      ],
      locale: 'en',
    });
    expect(bundle.sources.some((s) => s.id === 'pick:file:main.tex' && s.included)).toBe(true);
    expect(bundle.sources.some((s) => s.id === 'pick:literature:' + docId && s.included)).toBe(true);
    const missing = bundle.sources.find((s) => s.id === 'pick:literature:lit-not-in-project');
    expect(missing?.included).toBe(false);
    expect(missing?.reason).toBeTruthy();
    // The ../ path is not resolved to a file outside the project.
    expect(bundle.text).not.toContain('OTHER-SECRET');
  }, 60_000);

  it('verifies model-authored citation markers against the project library and flags fabricated sources', async () => {
    const answer = 'The paper introduces the Semantic Anchor Bank (SAB) [Semantic Anchor Alignment, p.2]. Another study claims gains [Nonexistent Paper on Quantum Layout, p.7].';
    const result = verifyAnswerCitations(answer, { dataDir: ts.dataDir, projectId });
    expect(result.verified.length).toBeGreaterThan(0);
    expect(result.verified[0].kind).toBe('literature');
    expect(result.verified[0].literatureId).toBe(docId);
    expect(result.verified[0].page).toBe(2);
    expect(result.verified[0].snippet).toBeTruthy();
    const unverified = result.unverified;
    expect(unverified.length).toBe(1);
    expect(unverified[0].kind).toBe('unverified');
    expect(unverified[0].verified).toBe(false);
    expect(unverified[0].note).toMatch(/无法.*核实|unverified|不存在的来源/i);
    expect(result.notes.some((n) => /未核实/.test(n))).toBe(true);
    // Page beyond pageCount is unverified even when the title matches.
    const badPage = verifyAnswerCitations('[Semantic Anchor Alignment, p.99]', { dataDir: ts.dataDir, projectId });
    expect(badPage.verified).toEqual([]);
    expect(badPage.unverified.length).toBe(1);
    // Dedupe helper.
    const merged = dedupeCitations([...result.citations, ...result.citations]);
    expect(merged.length).toBe(result.citations.length);
    // Other project cannot verify project A's paper title.
    const other = verifyAnswerCitations('[Semantic Anchor Alignment, p.2]', { dataDir: ts.dataDir, projectId: otherProject });
    expect(other.verified).toEqual([]);
  }, 60_000);
});
