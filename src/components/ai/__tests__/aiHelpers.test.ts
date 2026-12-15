import { describe, expect, it } from 'vitest';
import type { AiCitation, Project } from '@/types';
import type { AiEditPlan, SourceCitation } from '@shared/aiContracts';
import {
  activeModelInfo,
  aiErrorKey,
  buildChatHistory,
  buildLiteratureQaScope,
  buildPicks,
  buildProjectSnapshot,
  buildScopeForMode,
  classifyAiError,
  dedupeCitations,
  deriveModelStatus,
  diffPatchLines,
  effectiveScopeMode,
  isStalePlanErrorCode,
  mapSourceCitation,
  mapSourceCitations,
  planApplyGate,
  planNeedsDirectionConfirmation,
  prepareInsertText,
  replacePlanInList,
} from '../aiHelpers';
import type { AiUiMessage } from '@/store/useAiStore';

const project: Project = {
  id: 'proj-a',
  name: 'Alpha',
  title: 'Alpha Paper',
  description: 'desc',
  field: 'cv',
  targetVenue: 'CVPR',
  status: 'writing',
  progress: 40,
  wordCount: 1000,
  targetWords: 6000,
  color: '#fff',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  tags: [],
  collaborators: [],
  template: 'cvpr',
  mainFile: 'main.tex',
  origin: 'seed',
  trust: 'trusted',
};

function citation(partial: Partial<AiCitation> & Pick<AiCitation, 'kind' | 'id' | 'label'>): AiCitation {
  return partial;
}

describe('buildProjectSnapshot', () => {
  it('keeps only rows belonging to the active project', () => {
    const snapshot = buildProjectSnapshot({
      projectId: 'proj-a',
      project,
      references: [
        { id: 'ref-a', projectId: 'proj-a', key: 'a2024', title: 'Ref A', authors: ['A'], year: 2024, venue: 'CVPR', venueShort: 'CVPR', type: 'conference', abstract: '', tags: [], notes: '', status: 'read', bibtex: '', addedAt: '2026-01-01T00:00:00.000Z' },
        { id: 'ref-b', projectId: 'proj-b', key: 'b2024', title: 'Ref B', authors: ['B'], year: 2024, venue: 'ICCV', venueShort: 'ICCV', type: 'conference', abstract: '', tags: [], notes: '', status: 'read', bibtex: '', addedAt: '2026-01-01T00:00:00.000Z' },
      ],
      experiments: [
        { id: 'exp-a', projectId: 'proj-a', name: 'Exp A', runId: 'run-1', status: 'completed', dataset: 'DS', createdAt: '', updatedAt: '', metrics: [{ name: 'FPS', value: 30, unit: 'fps', direction: 'higher' }], params: [{ key: 'lr', value: '1e-4' }], tags: [] },
      ],
      tables: [
        {
          id: 'tab-a',
          projectId: 'proj-a',
          label: 'tab:main',
          caption: 'Main results',
          columns: [
            { id: 'method', label: 'Method', direction: 'none' },
            { id: 'params', label: 'Params', direction: 'lower' },
          ],
          rows: [{ id: 'r1', cells: { method: 'Ours', params: '12.5' } }],
          placement: 'table',
          style: 'booktabs',
          autoHighlight: true,
          markSecondBest: false,
          updatedAt: '',
        },
      ],
      tasks: [{ id: 'task-a', projectId: 'proj-a', title: 'Write intro', status: 'todo', priority: 'high', category: 'writing', createdAt: '' } as never],
      figures: [{ id: 'fig-a', projectId: 'proj-a', name: 'Arch', kind: 'diagram', caption: 'Arch', label: 'fig:arch', widthPct: 80, columns: 'single', placement: 't', tags: [], updatedAt: '' }],
      terms: [{ id: 'term-a', projectId: 'proj-a', zh: '锚点', en: 'anchor', sourcePaper: '', status: 'approved', updatedAt: '' }],
    });
    expect(snapshot.projectId).toBe('proj-a');
    expect(snapshot.references?.map((r) => r.id)).toEqual(['ref-a']);
    expect(snapshot.experiments?.map((e) => e.id)).toEqual(['exp-a']);
    expect(snapshot.experiments?.[0].metrics?.[0]).toMatchObject({ name: 'FPS', value: 30, direction: 'higher' });
    expect(snapshot.tables?.[0].columns).toEqual([
      { key: 'method', label: 'Method', direction: 'none' },
      { key: 'params', label: 'Params', direction: 'min' },
    ]);
    expect(snapshot.tables?.[0].rows?.[0]).toEqual({ label: 'Ours', values: { method: 'Ours', params: '12.5' } });
    expect(snapshot.tasks?.map((t) => t.id)).toEqual(['task-a']);
    expect(snapshot.figures?.map((f) => f.id)).toEqual(['fig-a']);
    expect(snapshot.terms?.map((t) => t.id)).toEqual(['term-a']);
    expect(snapshot.projectIdMismatchDropped).toBe(1);
  });

  it('drops a project object from another project', () => {
    const snapshot = buildProjectSnapshot({ projectId: 'proj-a', project: { ...project, id: 'proj-b' } });
    expect(snapshot.project).toBeUndefined();
    expect(snapshot.projectIdMismatchDropped).toBe(1);
  });
});

describe('picks & citations', () => {
  const docs = [
    { id: 'doc-main', path: 'main.tex' },
    { id: 'doc-ref', path: 'references.bib' },
  ];

  it('maps attached citations to server-resolvable picks', () => {
    const picks = buildPicks(
      [
        citation({ kind: 'file', id: 'doc-main', label: 'main.tex' }),
        citation({ kind: 'literature', id: 'doc-lit:p3', label: 'Paper', literatureId: 'doc-lit', page: 3 }),
        citation({ kind: 'reference', id: 'ref-1', label: 'Ref' }),
        citation({ kind: 'experiment', id: 'exp-1', label: 'Exp' }),
        citation({ kind: 'section', id: 'sec:main.tex#1', label: 'Intro' }),
        citation({ kind: 'paragraph', id: 'para:main.tex#2', label: 'P' }),
        citation({ kind: 'figure', id: 'fig:label:arch', label: 'Arch', objectId: 'fig:label:arch' }),
        citation({ kind: 'table', id: 'tab-main', label: 'Table 1' }),
        citation({ kind: 'term', id: 'term-1', label: 'Term' }),
      ],
      docs,
    );
    expect(picks).toEqual([
      { kind: 'file', id: 'main.tex', label: 'main.tex' },
      { kind: 'literature', id: 'doc-lit', label: 'Paper', literatureId: 'doc-lit', page: 3 },
      { kind: 'reference', id: 'ref-1', label: 'Ref' },
      { kind: 'experiment', id: 'exp-1', label: 'Exp' },
      { kind: 'section', id: 'sec:main.tex#1', label: 'Intro' },
      { kind: 'paragraph', id: 'para:main.tex#2', label: 'P' },
      { kind: 'float', id: 'fig:label:arch', label: 'Arch' },
    ]);
  });

  it('maps verified/unverified literature citations distinctly', () => {
    const verified: SourceCitation = {
      kind: 'literature',
      id: 'doc-lit:p3',
      label: 'Paper Title',
      literatureId: 'doc-lit',
      literatureTitle: 'Paper Title',
      page: 3,
      snippet: 'exact snippet',
      verified: true,
    };
    const unverified: SourceCitation = {
      kind: 'unverified',
      id: 'unverified:fake',
      label: 'Fake Paper',
      detail: 'p.7',
      verified: false,
      note: 'not found',
    };
    const toolUnverified: SourceCitation = {
      kind: 'literature',
      id: 'doc-lit:p999',
      label: 'Paper Title',
      literatureId: 'doc-lit',
      literatureTitle: 'Paper Title',
      page: 999,
      verified: false,
      note: 'page out of range',
    };
    const mapped = mapSourceCitations([verified, unverified, toolUnverified]);
    expect(mapped).toHaveLength(3);
    expect(mapped[0]).toMatchObject({ kind: 'literature', verified: true, page: 3, snippet: 'exact snippet', literatureId: 'doc-lit' });
    expect(mapped[1]).toMatchObject({ kind: 'reference', verified: false, note: 'not found' });
    expect(mapped[2]).toMatchObject({ kind: 'literature', verified: false, page: 999, note: 'page out of range' });
    expect(mapSourceCitation({ kind: 'float', id: 'tab:label:main', label: 'Table 1', verified: true }).kind).toBe('table');
    expect(mapSourceCitation({ kind: 'float', id: 'fig:label:arch', label: 'Fig 1', verified: true }).kind).toBe('figure');
  });

  it('dedupes citations by kind/id/page', () => {
    const a = citation({ kind: 'literature', id: 'doc-lit:p3', label: 'A', page: 3 });
    const b = citation({ kind: 'literature', id: 'doc-lit:p3', label: 'A', page: 3 });
    const c = citation({ kind: 'literature', id: 'doc-lit:p4', label: 'A', page: 4 });
    expect(dedupeCitations([a, b, c])).toHaveLength(2);
  });
});

describe('scopes', () => {
  it('falls back to current document when selection mode has no selection', () => {
    expect(effectiveScopeMode('selection', null)).toBe('document');
    expect(effectiveScopeMode('paragraph', { file: 'main.tex', start: 0, end: 1, text: 'x' })).toBe('paragraph');
    expect(effectiveScopeMode('project', null)).toBe('project');
  });

  it('builds a narrow current-document scope using selectedFileIds', () => {
    const scope = buildScopeForMode('document', { mainFilePath: 'main.tex' });
    expect(scope.mode).toBe('project');
    expect(scope.selectedFileIds).toEqual(['main.tex']);
    expect(scope.includeSelectedFiles).toBe(true);
    expect(scope.includeSections).toBe(true);
    expect(scope.includeReferences).toBe(false);
    expect(scope.includeExperiments).toBe(false);
    expect(scope.includeLiterature).toBe(false);
  });

  it('keeps literature QA scoped to literature chunks + terms only', () => {
    const scope = buildLiteratureQaScope(['doc-1']);
    expect(scope.mode).toBe('document');
    expect(scope.includeLiterature).toBe(true);
    expect(scope.literatureIds).toEqual(['doc-1']);
    expect(scope.includeSections).toBe(false);
    expect(scope.includeSelectedFiles).toBe(false);
    expect(scope.includeReferences).toBe(false);
    expect(scope.includeExperiments).toBe(false);
  });
});

describe('model status', () => {
  it('derives demo / local / test / real from config state', () => {
    expect(deriveModelStatus(true, null)).toBe('demo');
    expect(deriveModelStatus(false, { provider: 'eastex-test', isLocal: true, enabled: true })).toBe('test');
    expect(deriveModelStatus(false, { provider: 'local-openai', isLocal: true, enabled: true })).toBe('local');
    expect(deriveModelStatus(false, { provider: 'openai-compatible', isLocal: false, enabled: true })).toBe('real');
    expect(deriveModelStatus(false, { provider: 'openai-compatible', isLocal: false, enabled: false })).toBe('demo');
  });

  it('treats a disabled active config as demo mode', () => {
    const info = activeModelInfo({
      configs: [
        {
          id: 'cfg-1',
          name: 'Test',
          provider: 'eastex-test',
          endpoint: 'test://eastex-test',
          model: 'eastex-test',
          temperature: 0.2,
          maxTokens: 1000,
          contextWindow: 128000,
          timeoutMs: 60000,
          stream: true,
          isLocal: true,
          enabled: false,
          createdAt: '',
          updatedAt: '',
          apiKeyConfigured: false,
          apiKeySource: 'none',
          apiKeyLabel: 'none',
        },
      ],
      activeConfigId: 'cfg-1',
      demoMode: true,
      testProviderAvailable: true,
      providers: [],
      serverTime: '',
    });
    expect(info.demoMode).toBe(true);
    expect(info.status).toBe('demo');
  });
});

describe('error classification', () => {
  it('maps codes to i18n keys and classifies thrown errors', () => {
    expect(aiErrorKey('auth')).toBe('ai.error.auth');
    expect(aiErrorKey('rate-limit')).toBe('ai.error.rateLimit');
    expect(aiErrorKey('timeout')).toBe('ai.error.timeout');
    expect(aiErrorKey('network')).toBe('ai.error.network');
    expect(aiErrorKey('ai-not-configured')).toBe('ai.error.notConfigured');
    expect(classifyAiError({ name: 'AbortError' })).toMatchObject({ code: 'cancelled' });
    expect(classifyAiError({ code: 'service-unreachable', message: 'down', status: 0 })).toMatchObject({ code: 'service-unreachable', retryable: true });
    expect(isStalePlanErrorCode('base-fingerprint-mismatch')).toBe(true);
    expect(isStalePlanErrorCode('plan-already-applied')).toBe(false);
  });
});

describe('chat history', () => {
  it('excludes pending/error/empty turns and keeps chronological order', () => {
    const messages: AiUiMessage[] = [
      { id: '1', role: 'user', content: 'q1', createdAt: '', projectId: 'p' },
      { id: '2', role: 'assistant', content: 'a1', createdAt: '', projectId: 'p' },
      { id: '3', role: 'assistant', content: '', createdAt: '', pending: true, projectId: 'p' },
      { id: '4', role: 'assistant', content: 'oops', createdAt: '', error: true, projectId: 'p' },
      { id: '5', role: 'user', content: 'q2', createdAt: '', projectId: 'p' },
    ];
    expect(buildChatHistory(messages)).toEqual([
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
      { role: 'user', content: 'q2' },
    ]);
  });
});

describe('plan card helpers', () => {
  const basePlan = (overrides: Partial<AiEditPlan> = {}): AiEditPlan => ({
    planId: 'plan-1',
    projectId: 'proj-a',
    kind: 'table-format',
    status: 'draft',
    title: 'Fix table',
    summary: 'summary',
    patches: [],
    baseFingerprint: 'fp',
    warnings: [],
    createdBy: 'ai-tool',
    createdAt: '',
    updatedAt: '',
    ...overrides,
  });

  it('blocks apply until trial-ready + validation + direction confirmations', () => {
    expect(planApplyGate(basePlan()).reason).toBe('trial-required');
    expect(planApplyGate(basePlan({ status: 'trial-ready' })).reason).toBe('trial-required');
    const validation = {
      status: 'satisfied' as const,
      summary: 'ok',
      checks: [],
      before: null,
      after: null,
      baselineJobId: 'job',
      baseFingerprint: 'fp',
      candidateFingerprint: 'fp2',
      pageCountBefore: 1,
      pageCountAfter: 1,
      newErrors: [],
      newWarnings: [],
      newOverfull: [],
      newUndefinedRefs: [],
      movedObjects: [],
      templateViolations: [],
      notes: [],
      generatedAt: '',
    };
    const ready = basePlan({ status: 'trial-ready', candidateId: 'cand-1', validation });
    expect(planApplyGate(ready)).toEqual({ canApply: true, reason: 'ready' });

    const withDirections = basePlan({
      status: 'trial-ready',
      candidateId: 'cand-1',
      validation,
      requiresDirectionConfirmation: true,
      directionConfirmations: [{ column: 2, header: 'Params', direction: 'max', certain: false, reason: 'no arrow', required: true, confirmed: false }],
    });
    expect(planNeedsDirectionConfirmation(withDirections)).toBe(true);
    expect(planApplyGate(withDirections)).toEqual({ canApply: false, reason: 'directions' });

    const failed = basePlan({ status: 'trial-ready', candidateId: 'cand-1', validation: { ...validation, status: 'compile-failed' } });
    expect(planApplyGate(failed)).toEqual({ canApply: false, reason: 'trial-failed' });

    const protectedFail = basePlan({
      status: 'trial-ready',
      candidateId: 'cand-1',
      validation,
      protectedContentCheck: { ok: false, mode: 'protected', violations: [], tokens: [], protectedKinds: [], summary: 'bad' },
    });
    expect(planApplyGate(protectedFail)).toEqual({ canApply: false, reason: 'protected' });
    expect(planApplyGate(basePlan({ status: 'applied' }))).toEqual({ canApply: false, reason: 'applied' });
  });

  it('replaces a superseded plan in place and appends new plans', () => {
    const oldPlan = { planId: 'plan-old', projectId: 'proj-a', kind: 'table-format', status: 'draft', title: 'Old', summary: '', patches: [], baseFingerprint: 'fp', warnings: [], createdBy: 'ai-tool', createdAt: '', updatedAt: '' } as AiEditPlan;
    const other = { ...oldPlan, planId: 'plan-other' };
    const next = { ...oldPlan, planId: 'plan-new', status: 'trial-ready' as const, title: 'New' };
    const replaced = replacePlanInList([oldPlan, other], next, { previousPlanId: 'plan-old', supersededPlanId: 'plan-old' });
    expect(replaced.map((p) => p.planId)).toEqual(['plan-new', 'plan-other']);
    expect(replacePlanInList([], next)).toEqual([next]);
    expect(replacePlanInList([next], { ...next, title: 'Updated' }).map((p) => p.title)).toEqual(['Updated']);
  });

  it('diffs patch originalText/newText', () => {
    const lines = diffPatchLines('alpha\nbeta', 'alpha\nBETA');
    expect(lines.some((line) => line.kind === 'del' && line.text === 'beta')).toBe(true);
    expect(lines.some((line) => line.kind === 'add' && line.text === 'BETA')).toBe(true);
    expect(lines.some((line) => line.kind === 'context' && line.text === 'alpha')).toBe(true);
    expect(diffPatchLines('', 'only add')).toEqual([{ kind: 'add', text: 'only add' }]);
  });
});

describe('insert text preparation', () => {
  it('inserts fenced LaTeX code verbatim', () => {
    const prepared = prepareInsertText('Here is a fix:\n\n```latex\n\\section{Results}\n50\\% gain\n```\n\nDone.');
    expect(prepared.kind).toBe('code');
    expect(prepared.text).toBe('\\section{Results}\n50\\% gain');
  });

  it('escapes plain prose and preserves inline math', () => {
    const prepared = prepareInsertText('### Suggestion\n- Gain 6.8% & more_math $x_1$ in **bold** text.');
    expect(prepared.kind).toBe('prose');
    expect(prepared.text).toContain('6.8\\%');
    expect(prepared.text).toContain('\\&');
    expect(prepared.text).toContain('more\\_math');
    expect(prepared.text).toContain('$x_1$');
    expect(prepared.text).not.toContain('###');
    expect(prepared.text).not.toContain('**');
  });
});
