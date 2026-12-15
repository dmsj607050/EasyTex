/**
 * Helpers for the V0.4 AI tool registry / plan integration tests.
 *
 * Tests drive the real local service + real TeX Live installation through an
 * isolated temp data dir; no production .eastex data is touched.
 */
import type { AiEditPlan, AiToolExecutionRequest, AiToolExecutionResult, ProjectSnapshot } from '../../shared/aiContracts';
import type { CompileRequest, CompileResult } from '../../shared/contracts';
import type { SourcePatch } from '../../shared/visualContracts';
import { parsePaperDocument } from '../../shared/paperObjects';
import type { PaperDocumentModel } from '../../shared/visualContracts';
import { computeProjectFingerprint, listProjectFiles, readProjectTextFile } from '../../server/projectFiles';
import { executeTool as runTool } from '../../server/ai/tools';
import * as svc from './localService';

/* ------------------------------------------------------------------ */
/* Small generated LaTeX fixtures                                      */
/* ------------------------------------------------------------------ */

/** Simple compiling article used for untrusted-project probes. */
export const UNTRUSTED_TEX = [
  '\\documentclass{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\begin{document}',
  '\\section{Intro}',
  'Untrusted project paragraph with a unique phrase QUARTZ-UNTRUSTED-7 and a sentence to edit.',
  '\\end{document}',
  '',
].join('\n');

/** Untrusted project with a manual (user-triggered) official build. */
export const UNTRUSTED_BUILT_TEX = [
  '\\documentclass{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\begin{document}',
  '\\section{Intro}',
  'Untrusted built paragraph with a unique phrase QUARTZ-BUILT-7 and a sentence to edit quickly.',
  '\\end{document}',
  '',
].join('\n');

/** Compiling article with an undefined reference warning; a \\label fix resolves it. */
export const WARNING_FIX_TEX = [
  '\\documentclass{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\begin{document}',
  '\\section{Introduction}\\label{sec:intro}',
  'See Section~\\ref{sec:missing} for details of the experiment.',
  '\\end{document}',
  '',
].join('\n');

/** Compiling baseline for the stale compile-fix draft test. */
export const STALE_FIX_BASELINE_TEX = [
  '\\documentclass{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\begin{document}',
  '\\section{Results}',
  'The measured accuracy is 91.5 percent on the benchmark.',
  '\\end{document}',
  '',
].join('\n');

/** Broken variant: an unbalanced brace makes the current source fail to compile. */
export const STALE_FIX_BROKEN_TEX = [
  '\\documentclass{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\begin{document}',
  '\\section{Results}',
  'The measured accuracy is 91.5 percent on the benchmark. \\textbf{unfinished',
  '\\end{document}',
  '',
].join('\n');

/** Custom metrics table project (no compile needed for read/validation tools). */
export const METRICS_TABLE_TEX = [
  '\\documentclass{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\usepackage{booktabs}',
  '\\begin{document}',
  '\\section{Metrics}',
  'Some prose before the metrics table.',
  '\\begin{table}[t]',
  '\\centering',
  '\\caption{METRICS-TABLE-CAPTION: metric direction heuristics.}',
  '\\label{tab:metrics}',
  '\\begin{tabular}{lccccc}',
  '\\toprule',
  'Method & Params (M) & FPS & Latency (ms) & Accuracy & Mystery \\\\',
  '\\midrule',
  'Alpha & 12.5 & 30.2 & 8.4 & 91.2 & 3.1 \\\\',
  'Beta & 10.2 & 28.7 & 9.9 & 92.5 & 4.4 \\\\',
  '\\bottomrule',
  '\\end{tabular}',
  '\\end{table}',
  '\\begin{table}[t]',
  '\\centering',
  '\\caption{COMPLEX-METRICS-CAPTION: read-only.}',
  '\\label{tab:metrics-complex}',
  '\\begin{tabular}{lc}',
  '\\toprule',
  '\\multicolumn{2}{c}{Grouped} \\\\',
  '\\midrule',
  'Alpha & 1.0 \\\\',
  '\\bottomrule',
  '\\end{tabular}',
  '\\end{table}',
  '\\end{document}',
  '',
].join('\n');

/** Compiled article with columns whose metric directions are uncertain (Alpha/Beta) and known (FPS). */
export const CONFIRM_TABLE_TEX = [
  '\\documentclass[10pt]{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\usepackage{booktabs}',
  '\\title{Table Direction Confirmation Fixture}',
  '\\author{Tool Tester}',
  '\\date{December 2026}',
  '\\begin{document}',
  '\\maketitle',
  '\\section{Evaluation}',
  'The confirmation fixture exercises uncertain numeric metric columns whose directions must be confirmed by the user before highlights are computed and a trial compile runs.',
  '\\begin{table}[t]',
  '\\centering',
  '\\caption{CONFIRM-TABLE-CAPTION: Alpha and Beta need explicit metric directions; FPS is known.}',
  '\\label{tab:confirm}',
  '\\begin{tabular}{lccc}',
  '\\toprule',
  'Method & Alpha & Beta & FPS \\\\',
  '\\midrule',
  'Baseline & 39.4 & 75.1 & 24.3 \\\\',
  'SCLIP & 42.8 & 77.6 & 23.9 \\\\',
  'CLIPSeg & 36.2 & 72.4 & 28.4 \\\\',
  'GeoAnchor & 48.6 & 81.2 & 21.8 \\\\',
  '\\bottomrule',
  '\\end{tabular}',
  '\\end{table}',
  '\\section{Discussion}',
  'Discussion text keeps the document long enough for a stable single-page layout in the trial compile.',
  '\\end{document}',
  '',
].join('\n');

/* ------------------------------------------------------------------ */
/* Service helpers                                                     */
/* ------------------------------------------------------------------ */

export function tool(
  ts: svc.TestService,
  projectId: string,
  name: string,
  args: Record<string, unknown> = {},
  extra: Partial<AiToolExecutionRequest> = {},
  deps?: Parameters<typeof runTool>[3],
): Promise<AiToolExecutionResult> {
  return runTool(ts.dataDir, ts.service.compiler, { projectId, tool: name, args, ...extra }, deps);
}

export async function compileProject(
  ts: svc.TestService,
  projectId: string,
  extra: Partial<CompileRequest> = {},
): Promise<svc.CompileStreamResult> {
  return svc.compile(ts, {
    projectId,
    mainFile: 'main.tex',
    engine: 'pdflatex',
    bibliography: 'auto',
    synctex: true,
    timeoutMs: 120_000,
    trust: 'trusted',
    ...extra,
  });
}

export function readSource(ts: svc.TestService, projectId: string, file = 'main.tex'): string {
  return readProjectTextFile(ts.dataDir, projectId, file);
}

export function currentFingerprint(ts: svc.TestService, projectId: string, mainFile = 'main.tex'): string {
  return computeProjectFingerprint(ts.dataDir, projectId, { mainFile });
}

export function paperFor(ts: svc.TestService, projectId: string): PaperDocumentModel {
  const files = listProjectFiles(ts.dataDir, projectId, true)
    .filter((file) => typeof file.text === 'string')
    .map((file) => ({ path: file.path, content: file.text as string }));
  return parsePaperDocument({
    projectId,
    mainFile: 'main.tex',
    fingerprint: currentFingerprint(ts, projectId),
    files,
  });
}

export function findRange(source: string, needle: string, occurrence = 0): { start: number; end: number; originalText: string } {
  let from = 0;
  let index = -1;
  for (let i = 0; i <= occurrence; i += 1) {
    index = source.indexOf(needle, from);
    if (index < 0) throw new Error('Needle not found in source: ' + JSON.stringify(needle));
    from = index + needle.length;
  }
  return { start: index, end: index + needle.length, originalText: needle };
}

export function patchInvariants(source: string, patches: SourcePatch[]): void {
  let lastEnd = -1;
  for (const patch of patches) {
    if (patch.start < 0 || patch.end < patch.start || patch.end > source.length) throw new Error('Patch range out of bounds for ' + patch.file);
    if (source.slice(patch.start, patch.end) !== patch.originalText) throw new Error('Patch originalText mismatch at ' + patch.start + ' in ' + patch.file);
    if (patch.start < lastEnd) throw new Error('Overlapping patches in ' + patch.file);
    lastEnd = patch.end;
  }
}

export function planOf(result: AiToolExecutionResult): AiEditPlan {
  if (!result.plan) throw new Error('Tool result has no plan: ' + JSON.stringify(result.error ?? result.warnings));
  return result.plan;
}

export function makeSnapshot(projectId: string, overrides: Partial<ProjectSnapshot> = {}): ProjectSnapshot {
  return {
    projectId,
    project: { id: projectId, name: 'Snapshot ' + projectId, title: 'Snapshot ' + projectId, mainFile: 'main.tex' },
    references: [
      { id: 'ref-1', key: 'geoanchor2026', title: 'GeoAnchor: Geometry-Aware Segmentation', authors: ['A. Researcher'], year: 2026, venue: 'CVPR', projectId },
    ],
    experiments: [
      {
        id: 'exp-1',
        name: 'Main comparison',
        status: 'done',
        dataset: 'GeoAnchor',
        backbone: 'ViT-B',
        projectId,
        metrics: [
          { name: 'Accuracy', value: 92.5, unit: '%', direction: 'higher' },
          { name: 'Latency', value: 9.9, unit: 'ms' },
          { name: 'Mystery Metric', value: 4.4 },
        ],
        params: [{ key: 'epochs', value: '100' }],
      },
    ],
    tables: [
      {
        id: 'tab:standard',
        label: 'tab:standard',
        caption: 'STANDARD-TABLE-CAPTION: standard booktabs numbers for source table editing.',
        projectId,
        columns: [
          { key: 'method', label: 'Method' },
          { key: 'miou', label: 'mIoU (%)', direction: 'max' },
          { key: 'oa', label: 'OA (%)', direction: 'max' },
          { key: 'fps', label: 'FPS', direction: 'max' },
        ],
        rows: [{ label: 'GeoAnchor', values: { miou: 48.6, oa: 81.2, fps: 21.8 } }],
      },
    ],
    tasks: [{ id: 'task-1', title: 'Draft evaluation', status: 'in_progress', projectId }],
    figures: [{ id: 'fig-1', name: 'Teaser', kind: 'figure', projectId }],
    terms: [
      { id: 'term-1', zh: '语义分割', en: 'semantic segmentation', abbr: 'SS', status: 'approved', projectId },
      { id: 'term-2', zh: '视觉排版', en: 'visual layout', abbr: 'VL', status: 'pending', projectId },
    ],
    ...overrides,
  };
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function latestOfficial(ts: svc.TestService, projectId: string): CompileResult | null {
  const latest = ts.service.compiler.latest(projectId);
  return latest.result ?? null;
}

export { svc };
