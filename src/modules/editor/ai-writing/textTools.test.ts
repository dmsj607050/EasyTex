import { describe, expect, it } from 'vitest';
import type { BilingualDraft, WritingResult } from '@shared/aiContracts';
import {
  buildProjectSnapshot,
  buildTextDiff,
  draftStaleAgainstSource,
  evaluateApplyGate,
  extractParagraphs,
  hashText,
  lineRangeAt,
  looksChinese,
  modelBadge,
  parseLearningExplanation,
  protectionSummary,
} from './textTools';

function makeResult(overrides: Partial<WritingResult> = {}): WritingResult {
  return {
    ok: true,
    projectId: 'proj-test',
    action: 'polish',
    mode: 'en-polish',
    originalText: 'Original text with 45.5% mIoU.',
    suggestedText: 'Revised text with 45.5% mIoU.',
    explanation: 'Clarified the sentence.',
    changes: [],
    warnings: [],
    evidenceReferences: [],
    protectedContentCheck: {
      ok: true,
      mode: 'suggestion',
      tokens: [],
      violations: [],
      summary: 'ok',
    },
    model: { provider: 'eastex-test', model: 'eastex-test', isTest: true, simulated: true },
    ...overrides,
  } as WritingResult;
}

const readyPlan = {
  planId: 'plan-1',
  projectId: 'proj-test',
  baseFingerprint: 'base',
  title: 'Polish paragraph',
  summary: 'One text patch',
  status: 'trial-ready',
  kind: 'edit',
  patches: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  candidateId: 'cand-1',
  candidatePdfUrl: '/api/visual/candidates/cand-1/pdf',
} as unknown as NonNullable<WritingResult['plan']>;

const satisfiedTrial = {
  candidateId: 'cand-1',
  validation: {
    status: 'satisfied',
    summary: 'all good',
    checks: [],
  },
} as unknown as NonNullable<WritingResult['trial']>;

describe('buildTextDiff', () => {
  it('marks identical text as unchanged', () => {
    const diff = buildTextDiff('Same words.', 'Same words.');
    expect(diff.changed).toBe(false);
    expect(diff.additions).toBe(0);
    expect(diff.deletions).toBe(0);
    expect(diff.tokens).toEqual([{ kind: 'same', text: 'Same words.' }]);
  });

  it('produces add/del tokens and word counts for a rewrite', () => {
    const diff = buildTextDiff('The baseline reaches 45.5% mIoU.', 'The baseline achieves 46.0% mIoU.');
    expect(diff.changed).toBe(true);
    expect(diff.additions).toBeGreaterThan(0);
    expect(diff.deletions).toBeGreaterThan(0);
    const del = diff.tokens.filter((t) => t.kind === 'del').map((t) => t.text).join('');
    const add = diff.tokens.filter((t) => t.kind === 'add').map((t) => t.text).join('');
    expect(del).toContain('reaches');
    expect(del).toContain('45');
    expect(add).toContain('achieves');
    expect(add).toContain('46');
  });

  it('handles empty inputs', () => {
    const diff = buildTextDiff('', 'New text.');
    expect(diff.changed).toBe(true);
    expect(diff.additions).toBeGreaterThan(0);
    expect(diff.tokens.every((t) => t.kind !== 'del')).toBe(true);
  });
});

describe('hashText / looksChinese', () => {
  it('is stable and length-sensitive', () => {
    expect(hashText('selected paragraph')).toBe(hashText('selected paragraph'));
    expect(hashText('selected paragraph')).not.toBe(hashText('selected paragraph!'));
    expect(hashText('a')).not.toBe(hashText('b'));
  });

  it('detects Chinese text', () => {
    expect(looksChinese('本文其余部分组织如下')).toBe(true);
    expect(looksChinese('The remainder of this paper')).toBe(false);
    expect(looksChinese('A 中 B')).toBe(false);
  });
});

describe('parseLearningExplanation', () => {
  it('parses the structured JSON learning payload', () => {
    const raw = JSON.stringify({
      summary: 'Wordy passage.',
      problems: ['Too wordy.'],
      reasons: ['Clear prose reads better.'],
      style: 'Formal academic English.',
      wordChoice: ['Prefer precise verbs.'],
      'word-choice': ['duplicate key fallback'],
      grammar: ['Split run-ons.'],
      alternatives: ['Use an explicit transition.'],
    });
    const parsed = parseLearningExplanation(raw);
    expect(parsed.structured).not.toBeNull();
    expect(parsed.structured?.summary).toBe('Wordy passage.');
    expect(parsed.structured?.problems).toEqual(['Too wordy.']);
    expect(parsed.structured?.reasons).toEqual(['Clear prose reads better.']);
    expect(parsed.structured?.style).toBe('Formal academic English.');
    expect(parsed.structured?.wordChoice).toEqual(['Prefer precise verbs.']);
    expect(parsed.structured?.grammar).toEqual(['Split run-ons.']);
    expect(parsed.structured?.alternatives).toEqual(['Use an explicit transition.']);
  });

  it('falls back to plain text and parses fenced JSON', () => {
    expect(parseLearningExplanation('Plain explanation.').structured).toBeNull();
    const fenced = 'Here you go:\n```json\n{"summary":"Fenced summary","problems":["One issue"]}\n```';
    expect(parseLearningExplanation(fenced).structured?.summary).toBe('Fenced summary');
    expect(parseLearningExplanation('{"broken": ').structured).toBeNull();
  });
});

describe('extractParagraphs', () => {
  const sample = [
    '\\documentclass{article}',
    '\\usepackage{amsmath}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '\\section{Introduction}',
    '\\label{sec:intro}',
    '',
    'First paragraph with \\cite{a} and 45.5\\% mIoU.',
    '',
    'Second paragraph here.',
    '',
    '\\section{Method}',
    '\\label{sec:method}',
    '',
    'Third paragraph with $x_i$.',
    '',
    '\\begin{equation}',
    '\\mathcal{L} = a + b',
    '\\end{equation}',
    '',
    '\\end{document}',
    '',
  ].join('\n');

  it('skips preamble, structure commands and environment-only blocks', () => {
    const paragraphs = extractParagraphs(sample);
    expect(paragraphs.map((p) => p.text)).toEqual([
      'First paragraph with \\cite{a} and 45.5\\% mIoU.',
      'Second paragraph here.',
      'Third paragraph with $x_i$.',
    ]);
    expect(paragraphs[0].label.startsWith('1. First paragraph')).toBe(true);
    expect(paragraphs[0].line).toBe(9);
    expect(sample.slice(paragraphs[0].start, paragraphs[0].end)).toBe(paragraphs[0].text);
    expect(paragraphs.every((p) => p.id === 'para-' + p.index)).toBe(true);
  });

  it('returns nothing for empty or command-only content', () => {
    expect(extractParagraphs('')).toEqual([]);
    expect(extractParagraphs('\\documentclass{article}\n\\begin{document}\n\\end{document}')).toEqual([]);
  });
});

describe('lineRangeAt', () => {
  it('locates a 1-based source line and clamps out-of-range lines', () => {
    const content = 'line one\nline two\nline three';
    expect(lineRangeAt(content, 1)).toEqual({ start: 0, end: 8, text: 'line one', line: 1 });
    expect(lineRangeAt(content, 2)).toEqual({ start: 9, end: 17, text: 'line two', line: 2 });
    expect(lineRangeAt(content, 99)?.text).toBe('line three');
    expect(lineRangeAt(content, 0)?.line).toBe(1);
    expect(lineRangeAt('', 3)).toBeNull();
  });
});

describe('draftStaleAgainstSource', () => {
  const baseDraft: BilingualDraft = {
    id: 'draft-1',
    projectId: 'proj-test',
    file: 'main.tex',
    range: { start: 6, end: 17 },
    sourceFingerprint: 'fp',
    englishOriginal: 'Hello world',
    chineseDraft: '你好世界',
    status: 'draft',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const doc = { path: 'main.tex', content: 'prefixHello world suffix' };

  it('is false when the range still matches the saved English original', () => {
    expect(draftStaleAgainstSource(baseDraft, doc)).toBe(false);
  });

  it('is true when the source at the saved range changed', () => {
    const changed = { path: 'main.tex', content: 'prefixHello there suffix' };
    expect(draftStaleAgainstSource(baseDraft, changed)).toBe(true);
  });

  it('ignores drafts for another file and out-of-bounds ranges are stale', () => {
    expect(draftStaleAgainstSource(baseDraft, { path: 'other.tex', content: doc.content })).toBe(false);
    expect(draftStaleAgainstSource({ ...baseDraft, range: { start: 0, end: 999 } }, doc)).toBe(true);
    expect(draftStaleAgainstSource(baseDraft, null)).toBe(false);
  });
});

describe('evaluateApplyGate', () => {
  it('requires a result', () => {
    expect(evaluateApplyGate(null)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.noResult' });
  });

  it('blocks when protected content failed', () => {
    const result = makeResult({
      protectedContentCheck: { ok: false, mode: 'suggestion', tokens: [], violations: [], protectedKinds: [], summary: 'failed' },
      plan: readyPlan,
      trial: satisfiedTrial,
    });
    expect(evaluateApplyGate(result)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.protection' });
  });

  it('never applies learning/explain or realtime results', () => {
    const explain = makeResult({ action: 'explain', mode: 'learning', plan: null });
    expect(evaluateApplyGate(explain).allowed).toBe(false);
    expect(evaluateApplyGate(explain).reasonKey).toBe('editor.aiWriting.gate.noApplyExplain');
    const realtime = makeResult({ mode: 'realtime', plan: null });
    expect(evaluateApplyGate(realtime).reasonKey).toBe('editor.aiWriting.gate.realtime');
  });

  it('allows a trial-ready plan with satisfied validation', () => {
    const result = makeResult({ plan: readyPlan, trial: satisfiedTrial });
    expect(evaluateApplyGate(result)).toEqual({ allowed: true, reasonKey: '', requiresConfirmNote: false });
  });

  it('allows partial validation but marks the confirmation note', () => {
    const partialTrial = {
      ...satisfiedTrial,
      validation: { ...satisfiedTrial.validation, status: 'partial', summary: 'side effects' },
    } as unknown as NonNullable<WritingResult['trial']>;
    const result = makeResult({ plan: readyPlan, trial: partialTrial });
    expect(evaluateApplyGate(result)).toEqual({ allowed: true, reasonKey: '', requiresConfirmNote: true });
  });

  it('blocks trial-failed plans, failed/unsatisfied validation, applied plans and missing candidates', () => {
    const trialFailed = makeResult({ plan: { ...readyPlan, status: 'trial-failed' }, trial: satisfiedTrial });
    expect(evaluateApplyGate(trialFailed)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.trialFailed' });

    const compileFailed = makeResult({
      plan: readyPlan,
      trial: { ...satisfiedTrial, validation: { ...satisfiedTrial.validation, status: 'compile-failed' } } as unknown as NonNullable<WritingResult['trial']>,
    });
    expect(evaluateApplyGate(compileFailed)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.trialFailed' });

    const unsatisfied = makeResult({
      plan: readyPlan,
      trial: { ...satisfiedTrial, validation: { ...satisfiedTrial.validation, status: 'unsatisfied' } } as unknown as NonNullable<WritingResult['trial']>,
    });
    expect(evaluateApplyGate(unsatisfied)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.validationNotMet' });

    const applied = makeResult({ plan: { ...readyPlan, status: 'applied' }, trial: satisfiedTrial });
    expect(evaluateApplyGate(applied)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.applied' });

    const noCandidate = makeResult({
      plan: { ...readyPlan, candidateId: undefined, candidatePdfUrl: undefined },
      trial: { ...satisfiedTrial, candidateId: undefined } as unknown as NonNullable<WritingResult['trial']>,
    });
    expect(evaluateApplyGate(noCandidate)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.noCandidate' });

    const noPlan = makeResult({ plan: null });
    expect(evaluateApplyGate(noPlan)).toMatchObject({ allowed: false, reasonKey: 'editor.aiWriting.gate.noPlan' });
  });
});

describe('modelBadge / protectionSummary', () => {
  it('maps model info to demo/local/test/real badges', () => {
    expect(modelBadge(null).kind).toBe('demo');
    expect(modelBadge({ provider: 'eastex-demo', model: 'demo', isTest: false, simulated: true } as never).kind).toBe('demo');
    expect(modelBadge({ provider: 'eastex-test', model: 'eastex-test', isTest: true, simulated: true }).kind).toBe('test');
    expect(modelBadge({ provider: 'local-openai', model: 'qwen', isTest: false, simulated: false }).kind).toBe('local');
    expect(modelBadge({ provider: 'openai-compatible', model: 'gpt-x', isTest: false, simulated: false }).kind).toBe('real');
  });

  it('summarises protection checks', () => {
    expect(protectionSummary(null)).toEqual({ ok: false, tokens: 0, violations: 0, mode: 'suggestion' });
    expect(
      protectionSummary({
        ok: true,
        mode: 'suggestion',
        tokens: [{ placeholder: '⟦E1⟧', kind: 'ref', raw: '\\ref{a}' } as never],
        violations: [],
        protectedKinds: ['ref'],
        summary: '',
      }),
    ).toEqual({ ok: true, tokens: 1, violations: 0, mode: 'suggestion' });
  });
});

describe('buildProjectSnapshot', () => {
  it('builds a lightweight project-scoped snapshot', () => {
    const snapshot = buildProjectSnapshot({
      project: {
        id: 'proj-test',
        name: 'Test',
        title: 'Test Paper',
        description: 'Desc',
        field: 'CV',
        targetVenue: 'CVPR',
        status: 'writing',
        progress: 50,
        wordCount: 100,
        targetWords: 1000,
        color: '#000',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
        tags: [],
        collaborators: [],
        mainFile: 'main.tex',
        origin: 'created',
        trust: 'trusted',
        template: 'article',
      } as never,
      references: [
        { id: 'r1', projectId: 'proj-test', key: 'smith2024', title: 'Paper', authors: ['A'], year: 2024, venue: 'CVPR', venueShort: 'CVPR', type: 'conference', abstract: 'Abs', tags: ['x'], notes: '', status: 'read', bibtex: '' } as never,
      ],
      experiments: [
        { id: 'e1', projectId: 'proj-test', name: 'Exp', runId: 'run-1', status: 'completed', dataset: 'DS', createdAt: '', updatedAt: '', metrics: [{ name: 'mIoU', value: 52.3, unit: '%' }], params: [], tags: [] } as never,
      ],
      tables: [
        { id: 't1', projectId: 'proj-test', label: 'tab:main', caption: 'Main', columns: [{ id: 'c1', label: 'Method', direction: 'higher' }], rows: [{ id: 'row1', cells: { c1: 'Ours' } }] } as never,
      ],
      tasks: [
        { id: 'k1', projectId: 'proj-test', title: 'Write intro', status: 'todo', priority: 'high', category: 'writing', createdAt: '' } as never,
      ],
      figures: [
        { id: 'f1', projectId: 'proj-test', name: 'fig1', kind: 'figure', caption: 'Fig', src: 'figures/a.pdf' } as never,
      ],
      terms: [
        { id: 'tm1', projectId: 'proj-test', zh: '语义锚点', en: 'semantic anchor', abbr: 'SA', sourcePaper: 'ours', status: 'approved', updatedAt: '' } as never,
      ],
    });
    expect(snapshot.projectId).toBe('proj-test');
    expect(snapshot.project?.title).toBe('Test Paper');
    expect(snapshot.references?.[0]).toMatchObject({ key: 'smith2024', year: 2024 });
    expect(snapshot.experiments?.[0]?.metrics?.[0]).toMatchObject({ name: 'mIoU', value: 52.3 });
    expect(snapshot.tables?.[0]?.rows?.[0]).toMatchObject({ label: 'Ours', values: { c1: 'Ours' } });
    expect(snapshot.tasks?.[0]).toMatchObject({ title: 'Write intro', status: 'todo' });
    expect(snapshot.figures?.[0]).toMatchObject({ name: 'fig1', caption: 'Fig' });
    expect(snapshot.terms?.[0]).toMatchObject({ zh: '语义锚点', en: 'semantic anchor', abbr: 'SA' });
  });
});
