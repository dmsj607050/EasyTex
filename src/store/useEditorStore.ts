import { create } from 'zustand';
import type {
  CompileLogLine,
  InsertRequest,
  LatexDiagnostic,
  LatexEngine,
  RevealRequest,
} from '@/types';

export type CompileStatus = 'idle' | 'compiling' | 'success' | 'warning' | 'error' | 'cancelled' | 'timeout';

export interface CompileState {
  status: CompileStatus;
  logs: CompileLogLine[];
  /** Structured diagnostics from the last real compile (V0.2). */
  diagnostics: LatexDiagnostic[];
  lastCompiledAt: string | null;
  durationMs: number | null;
  /** Page count of the currently previewed document (real PDF when available). */
  pages: number;
  currentPage: number;
  warnings: number;
  errors: number;
  /** Job id of the latest compile attempt (success or failure). */
  jobId: string | null;
  /** Job id of the latest successful PDF artifact used by preview + SyncTeX. */
  pdfJobId: string | null;
  pdfPages: number;
  pdfCompiledAt: string | null;
  pdfEngine: LatexEngine | null;
  /** True when the available PDF does not match the current source files. */
  stale: boolean;
  cached: boolean;
  exitCode: number | null;
  dockTab: 'log' | 'problems';
  mainFile: string | null;
  message: string | null;
  startedAt: string | null;
  compileSource: 'local' | 'demo' | null;
  cancelRequested: boolean;
}

interface EditorState {
  insertRequest: InsertRequest | null;
  revealRequest: RevealRequest | null;
  cursor: { documentId: string; line: number; column: number } | null;
  /** Persistent source range highlight for a selected layout object (V0.3). */
  sourceHighlight: SourceHighlight | null;
  compile: CompileState;
  requestInsert: (req: Omit<InsertRequest, 'token'>) => number;
  consumeInsert: (token: number) => void;
  requestReveal: (req: Omit<RevealRequest, 'token'>) => number;
  consumeReveal: (token: number) => void;
  setCursor: (cursor: EditorState['cursor']) => void;
  setSourceHighlight: (highlight: Omit<SourceHighlight, 'nonce'> | null) => void;
  setCompile: (patch: Partial<CompileState>) => void;
  appendCompileLog: (line: CompileLogLine) => void;
  resetCompile: () => void;
  resetTransient: () => void;
}

export interface SourceHighlight {
  documentId: string;
  /** 0-based JS string offsets into the document content. */
  start: number;
  end: number;
  nonce: number;
}

let tokenCounter = 1;
export const initialCompile = (): CompileState => ({
  status: 'idle',
  logs: [],
  diagnostics: [],
  lastCompiledAt: null,
  durationMs: null,
  pages: 2,
  currentPage: 1,
  warnings: 0,
  errors: 0,
  jobId: null,
  pdfJobId: null,
  pdfPages: 0,
  pdfCompiledAt: null,
  pdfEngine: null,
  stale: false,
  cached: false,
  exitCode: null,
  dockTab: 'log',
  mainFile: null,
  message: null,
  startedAt: null,
  compileSource: null,
  cancelRequested: false,
});

export const useEditorStore = create<EditorState>((set) => ({
  insertRequest: null,
  revealRequest: null,
  cursor: null,
  sourceHighlight: null,
  compile: initialCompile(),

  requestInsert: (req) => {
    const token = tokenCounter++;
    set({ insertRequest: { ...req, token } });
    return token;
  },

  consumeInsert: (token) =>
    set((state) => (state.insertRequest?.token === token ? { insertRequest: null } : {})),

  requestReveal: (req) => {
    const token = tokenCounter++;
    set({ revealRequest: { ...req, token } });
    return token;
  },

  consumeReveal: (token) =>
    set((state) => (state.revealRequest?.token === token ? { revealRequest: null } : {})),

  setCursor: (cursor) => set({ cursor }),

  setSourceHighlight: (highlight) =>
    set({ sourceHighlight: highlight ? { ...highlight, nonce: tokenCounter++ } : null }),

  setCompile: (patch) => set((state) => ({ compile: { ...state.compile, ...patch } })),

  appendCompileLog: (line) =>
    set((state) => ({ compile: { ...state.compile, logs: [...state.compile.logs, line] } })),

  resetCompile: () => set({ compile: initialCompile() }),

  resetTransient: () => set({ insertRequest: null, revealRequest: null, cursor: null, sourceHighlight: null }),
}));
