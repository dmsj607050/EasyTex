import type { CompileLogLine, LatexSettings } from '@/types';

/** Demo compiler result shape (V0.1 simulated pipeline; not a real compile). */
export interface DemoCompileResult {
  ok: boolean;
  logs: CompileLogLine[];
  durationMs: number;
  pages: number;
  warnings: number;
  errors: number;
  outputName: string;
  finishedAt: string;
}

/**
 * Compiler service abstraction.
 * V0.1 ships only the simulated implementation so the editor can demonstrate
 * build feedback without a local TeX installation. A future real compiler can
 * implement the same interface (spawn xelatex, stream logs, map PDF output).
 */
export interface CompileInput {
  projectId: string;
  projectName: string;
  title: string;
  documentName: string;
  engine: LatexSettings['engine'];
  bibliography: LatexSettings['bibliography'];
  lineCount: number;
  tableCount: number;
  figureCount: number;
  referenceCount: number;
}

export interface CompilerService {
  readonly id: string;
  readonly label: string;
  readonly isSimulated: boolean;
  compile(input: CompileInput, onLog?: (line: CompileLogLine) => void): Promise<DemoCompileResult>;
}

function clock(offsetMs: number): string {
  const total = Math.max(0, Math.round(offsetMs / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return m + ':' + s;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export const demoCompilerService: CompilerService = {
  id: 'eastex-demo-compiler',
  label: 'EasyTex Demo Compiler',
  isSimulated: true,
  async compile(input, onLog) {
    const startedAt = Date.now();
    const safeName = (input.projectName || 'paper').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const outputName = safeName + '-demo-preview.pdf';
    const durationMs = 1280;
    const steps: Array<{ delay: number; line: CompileLogLine }> = [
      {
        delay: 60,
        line: {
          time: clock(0),
          level: 'info',
          text: 'EasyTex Demo Compiler 0.1 — simulated build; this is NOT real LaTeX output.',
        },
      },
      {
        delay: 140,
        line: {
          time: clock(120),
          level: 'info',
          text: 'Engine: ' + input.engine + ' (mock) · Bibliography: ' + input.bibliography + ' (mock) · Project: ' + input.projectName,
        },
      },
      {
        delay: 180,
        line: {
          time: clock(300),
          level: 'info',
          text: 'Reading ' + input.documentName + ' (' + input.lineCount + ' lines)',
        },
      },
      {
        delay: 160,
        line: {
          time: clock(470),
          level: 'info',
          text: 'Resolving bibliography: ' + input.referenceCount + ' entries from references.bib',
        },
      },
      {
        delay: 170,
        line: {
          time: clock(640),
          level: 'info',
          text: 'Embedding ' + input.tableCount + ' Smart Table(s) and ' + input.figureCount + ' demo figure asset(s)',
        },
      },
      {
        delay: 190,
        line: {
          time: clock(840),
          level: 'warn',
          text: 'Overfull \\hbox (3.4pt too wide) in paragraph at lines 128--131 [demo warning]',
        },
      },
      {
        delay: 150,
        line: {
          time: clock(1010),
          level: 'info',
          text: 'Output written on ' + outputName + ' (2 pages, 286 KiB) [demo preview]',
        },
      },
      {
        delay: 170,
        line: {
          time: clock(1180),
          level: 'success',
          text: 'Demo build finished in 1.2 s — preview refreshed. Replace with a real TeX engine in production.',
        },
      },
    ];

    const logs: CompileLogLine[] = [];
    for (const step of steps) {
      await wait(step.delay);
      logs.push(step.line);
      onLog?.(step.line);
    }

    return {
      ok: true,
      logs,
      durationMs: Date.now() - startedAt,
      pages: 2,
      warnings: 1,
      errors: 0,
      outputName,
      finishedAt: new Date().toISOString(),
    };
  },
};

/** Convenience wrapper used by the editor. */
export function runDemoCompile(input: CompileInput, onLog?: (line: CompileLogLine) => void): Promise<DemoCompileResult> {
  return demoCompilerService.compile(input, onLog);
}
