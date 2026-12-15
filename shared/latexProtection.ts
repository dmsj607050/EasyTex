/**
 * EasyTex V0.4 — LaTeX content protection for AI writing.
 *
 * Pure, deterministic, browser + server safe (no Node imports).
 *
 * The model never edits protected LaTeX directly: protected spans are replaced
 * with unambiguous placeholders (`⟦E1⟧`, `⟦E2⟧`, ...) before the text is sent to
 * the model, and restored afterwards. Validation then checks the restored text:
 *
 *   - every placeholder appears exactly once (reordering across translation is
 *     allowed for prose-bound tokens; env markers are separately checked for
 *     balanced nesting);
 *   - every protected token's raw LaTeX is preserved byte-for-byte
 *     (math, citations, cross-refs, labels, paths, URLs, numbers/percentages,
 *     escaped characters, custom macros, environment markers, preamble/template
 *     structure, comments, verbatim blocks, protected commands);
 *   - no unauthorized new math / citation / ref / label / number / path / URL /
 *     custom macro is introduced;
 *   - benign inline formatting (e.g. `\textbf`, `\emph`, `\textit`) may be
 *     added, but preamble/template/IO/page-break commands and `[H]` float
 *     placement are rejected (`forbidden-command`);
 *   - unbalanced braces/environments/math or fragile constructs (`\verb`) put
 *     the result in suggestion-only mode (never auto-applied).
 *
 * Compile-fix policy (`action: 'compile-fix'` or `compileFixProtectionOptions`):
 * adding missing `\label`/`\ref`/`\cite`/`\includegraphics`/`\textbackslash`
 * and trailing `%` comments is allowed; a changed citation/ref/label/path is
 * allowed only when the diagnostic indicates the matching error (see
 * `compileFixProtectionOptions`); removing an undefined custom macro is allowed
 * when the diagnostic names it (`allowRemovedCommands`) or, when the diagnostic
 * says `Undefined control sequence` without naming it, for unknown custom
 * macros/commands on the target line (`allowUndefinedMacroRemoval` wildcard —
 * built-in commands, math, cites, refs, labels, numbers, paths, environments and
 * structure stay protected); fixing unbalanced braces is allowed only when the
 * suggested text is fully balanced. Forbidden commands and `[H]` stay forbidden.
 */
import type {
  ProtectedContentCheck,
  ProtectedToken,
  ProtectedTokenKind,
  ProtectedViolation,
  WritingAction,
} from './aiContracts';

/* ========================================================================== */
/* Placeholder format & public option types                                    */
/* ========================================================================== */

/** Canonical placeholder: `⟦E1⟧`, `⟦E2⟧`, ... (1-based, order of appearance). */
export const PLACEHOLDER_OPEN = '⟦';
export const PLACEHOLDER_CLOSE = '⟧';

export function placeholderFor(index: number): string {
  return PLACEHOLDER_OPEN + 'E' + index + PLACEHOLDER_CLOSE;
}

export interface TokenizeOptions {
  /** Collapse everything before `\begin{document}` into one protected structure token. Default true. */
  protectPreamble?: boolean;
  /** Record an issue when the input contains reserved placeholder brackets. Default true. */
  flagReservedBrackets?: boolean;
}

export interface TokenizeResult {
  promptText: string;
  tokens: ProtectedToken[];
  protectedKinds: ProtectedTokenKind[];
  /** Structural problems in the input that make automatic application unsafe. */
  issues: ProtectedViolation[];
}

export interface ProtectionCheckOptions {
  action?: WritingAction;
  /** Command names (without backslash) that may be added; `%` allows new comments. */
  allowNewCommands?: string[];
  /** Allow new numbers/percentages (default false for every writing action). */
  allowNewNumbers?: boolean;
  /** Allow fixing unbalanced braces when the suggested text is fully balanced. Defaults to true for compile-fix. */
  allowUnbalancedBraceFix?: boolean;
  /** Command families whose ORIGINAL tokens may be replaced (compile-fix diagnostics only). */
  allowChangedCommands?: string[];
  /** Erroring custom macros/commands that may be removed or replaced without a replacement token (compile-fix). */
  allowRemovedCommands?: string[];
  /**
   * Compile-fix wildcard: the diagnostic reports an undefined control sequence but
   * does not name it (e.g. `main.tex:15: Undefined control sequence.`). Unknown
   * macro/command tokens (not built-in/known/benign/forbidden) on the target may be
   * removed or replaced; math, cites, refs, labels, numbers, paths and structure
   * stay protected.
   */
  allowUndefinedMacroRemoval?: boolean;
  /** Pre-computed original tokens (defaults to tokenizing `original`). */
  tokens?: ProtectedToken[];
}

/** Alias used by server-side callers (e.g. layoutValidation). */
export type CheckOptions = ProtectionCheckOptions;

export interface RestoreResult {
  ok: boolean;
  restoredText?: string;
  violations: ProtectedViolation[];
}

export interface RestoreAndCheckResult {
  check: ProtectedContentCheck;
  /** Present only when every placeholder was placed correctly (or an allowed compile-fix replacement). */
  restoredText?: string;
  /** Best-effort candidate text for review even when placeholder validation failed. */
  bestEffortText: string;
}

export interface ProtectedSignature {
  math: string[];
  citations: string[];
  refs: string[];
  labels: string[];
  numbers: string[];
  percents: string[];
  paths: string[];
  environments: string[];
  /** Raws of command-like tokens: `command`, `macro`, `structure` and `url`. */
  commands: string[];
  macros: string[];
  structure: string[];
  urls: string[];
  comments: string[];
  escapes: string[];
  verbatim: string[];
  /** Environment markers in document order (begin/end sequence matters). */
  envSequence: string[];
  /** True when no structural issues (unbalanced braces/math/envs, `\verb`, ...) were found. */
  balanced: boolean;
  /** Stable FNV-1a 64-bit digest over the sorted token multiset + structure issues. */
  digest: string;
}

/* ========================================================================== */
/* Command & environment knowledge                                             */
/* ========================================================================== */

/**
 * Benign inline/formatting commands. Existing occurrences are protected tokens;
 * NEW occurrences in model output are allowed (model may format prose), and
 * removing an existing one is still a missing-token violation.
 */
export const BENIGN_COMMANDS: ReadonlySet<string> = new Set([
  // text formatting
  'textbf', 'textit', 'texttt', 'textrm', 'textsf', 'textsl', 'textsc', 'textup', 'textmd', 'textnormal', 'text',
  'emph', 'underline', 'uline', 'sout', 'textsuperscript', 'textsubscript', 'mbox', 'hbox',
  // declarations / font sizes
  'bf', 'it', 'tt', 'rm', 'sf', 'sl', 'sc', 'em', 'bfseries', 'itshape', 'ttfamily', 'rmfamily', 'sffamily',
  'mdseries', 'upshape', 'normalfont', 'small', 'footnotesize', 'scriptsize', 'tiny', 'large', 'Large', 'LARGE', 'huge', 'Huge', 'normalsize',
  // spacing & line breaking inside prose
  'noindent', 'par', 'medskip', 'smallskip', 'bigskip', 'newline', 'linebreak', 'nolinebreak', 'allowbreak', 'nobreak',
  'centering', 'raggedright', 'quad', 'qquad', 'enspace', 'thinspace', 'negthinspace',
  // typographic symbols
  'ldots', 'dots', 'textellipsis', 'LaTeX', 'TeX', 'BibTeX', 'XeLaTeX', 'LuaLaTeX', 'pdfLaTeX',
]);

/** Commands that may never be introduced (or changed into) by model output. */
export const FORBIDDEN_COMMANDS: ReadonlySet<string> = new Set([
  // template / preamble
  'documentclass', 'usepackage', 'RequirePackage', 'makeatletter', 'makeatother', 'AtBeginDocument', 'AtEndDocument',
  // definitions & macros
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newenvironment', 'renewenvironment',
  'DeclareMathOperator', 'newtheorem', 'def', 'gdef', 'edef', 'xdef', 'let', 'catcode',
  // IO / shell-adjacent
  'input', 'include', 'includeonly', 'subfile', 'inputminted', 'lstinputlisting', 'verbatiminput', 'includepdf', 'graphicspath',
  'bibliography', 'bibliographystyle', 'addbibresource', 'printbibliography',
  'write', 'openout', 'openin', 'read', 'closeout', 'closein', 'immediate', 'special', 'directlua',
  // page / layout / template styling
  'clearpage', 'cleardoublepage', 'newpage', 'pagebreak', 'nopagebreak', 'enlargethispage',
  'vspace', 'hspace', 'vskip', 'hskip', 'vfill', 'hfill',
  'pagestyle', 'thispagestyle', 'pagenumbering', 'setcounter', 'addtocounter', 'setlength', 'addtolength',
  'geometry', 'hypersetup', 'maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'appendix',
  'setmainfont', 'setsansfont', 'setmonofont', 'usetikzlibrary', 'usepgfplotslibrary', 'definecolor', 'colorlet',
  'captionsetup', 'numberwithin', 'titleformat', 'titlespacing',
]);

const CITE_COMMANDS: ReadonlySet<string> = new Set([
  'cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar', 'citenum', 'citetitle', 'citedate', 'citeurl',
  'Citep', 'Citet', 'Citealp', 'Citealt', 'Citeauthor', 'Citeyear', 'Citeyearpar', 'Citenum',
  'parencite', 'Parencite', 'textcite', 'Textcite', 'autocite', 'Autocite', 'footcite', 'Footcite', 'footcitetext',
  'smartcite', 'Smartcite', 'supercite', 'fullcite', 'nocite',
]);

const RANGE_REF_COMMANDS: ReadonlySet<string> = new Set([
  'crefrange', 'Crefrange', 'cpagerefrange', 'Cpagerefrange', 'vrefrange', 'Vrefrange',
]);

const REF_COMMANDS: ReadonlySet<string> = new Set([
  'ref', 'eqref', 'autoref', 'Autoref', 'cref', 'Cref', 'cpageref', 'Cpageref', 'pageref', 'nameref', 'namecref', 'nameCref',
  'labelcref', 'vref', 'Vref', 'vpageref', 'Vpageref', ...RANGE_REF_COMMANDS,
]);

const URL_COMMANDS: ReadonlySet<string> = new Set(['url', 'nolinkurl', 'href', 'email']);

/** Commands whose command name is protected but whose brace argument stays translatable prose. */
const HEADING_COMMANDS: ReadonlySet<string> = new Set([
  'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'part', 'chapter', 'caption', 'title', 'date',
]);

interface PathCommandSpec {
  optional: number;
  required: number;
  kind: 'path' | 'structure';
  star?: boolean;
}

const PATH_COMMAND_SPECS: Record<string, PathCommandSpec> = {
  includegraphics: { optional: 1, required: 1, kind: 'path', star: true },
  graphicspath: { optional: 0, required: 1, kind: 'path' },
  lstinputlisting: { optional: 1, required: 1, kind: 'path' },
  verbatiminput: { optional: 1, required: 1, kind: 'path' },
  includepdf: { optional: 1, required: 1, kind: 'path' },
  inputminted: { optional: 1, required: 2, kind: 'path' },
  input: { optional: 0, required: 1, kind: 'structure' },
  include: { optional: 0, required: 1, kind: 'structure' },
  includeonly: { optional: 0, required: 1, kind: 'structure' },
  subfile: { optional: 0, required: 1, kind: 'structure' },
  bibliography: { optional: 0, required: 1, kind: 'structure' },
  bibliographystyle: { optional: 0, required: 1, kind: 'structure' },
  addbibresource: { optional: 1, required: 1, kind: 'structure' },
};

const STRUCTURE_COMMANDS: ReadonlySet<string> = new Set([
  'documentclass', 'usepackage', 'RequirePackage', 'printbibliography',
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'newenvironment', 'renewenvironment',
  'DeclareMathOperator', 'newtheorem', 'def', 'gdef', 'edef', 'xdef', 'let', 'catcode', 'makeatletter', 'makeatother',
  'write', 'openout', 'openin', 'read', 'closeout', 'closein', 'immediate', 'special', 'directlua',
  'clearpage', 'cleardoublepage', 'newpage', 'pagebreak', 'nopagebreak', 'enlargethispage',
  'vspace', 'hspace', 'vskip', 'hskip', 'vfill', 'hfill',
  'pagestyle', 'thispagestyle', 'pagenumbering', 'setcounter', 'addtocounter', 'setlength', 'addtolength',
  'geometry', 'hypersetup', 'maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'appendix',
  'AtBeginDocument', 'AtEndDocument',
  'setmainfont', 'setsansfont', 'setmonofont', 'usetikzlibrary', 'usepgfplotslibrary', 'definecolor', 'colorlet',
  'captionsetup', 'numberwithin', 'titleformat', 'titlespacing',
]);

const STRUCTURE_STAR_COMMANDS: ReadonlySet<string> = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand', 'DeclareMathOperator', 'newtheorem',
  'vspace', 'hspace', 'enlargethispage',
]);

const STRUCTURE_CONTROLSEQ_ARG: ReadonlySet<string> = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'DeclareRobustCommand',
]);

const STRUCTURE_DIGIT_ARG: ReadonlySet<string> = new Set([
  'write', 'openout', 'openin', 'read', 'closeout', 'closein',
]);

const MATH_ENVS: ReadonlySet<string> = new Set([
  'math', 'displaymath', 'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'gather', 'gather*',
  'multline', 'multline*', 'flalign', 'flalign*', 'eqnarray', 'eqnarray*', 'subequations',
  'split', 'aligned', 'gathered', 'alignedat', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix',
  'smallmatrix', 'array',
]);

const VERBATIM_ENVS: ReadonlySet<string> = new Set([
  'verbatim', 'verbatim*', 'lstlisting', 'minted', 'Verbatim', 'Verbatim*', 'alltt', 'comment', 'filecontents', 'filecontents*',
]);

interface EnvArgSpec { optional: number; required: number; }

/** Structural arguments that belong to the env marker (protected), not to translatable content. */
const ENV_ARG_SPECS: Record<string, EnvArgSpec> = {
  figure: { optional: 1, required: 0 }, 'figure*': { optional: 1, required: 0 },
  table: { optional: 1, required: 0 }, 'table*': { optional: 1, required: 0 },
  algorithm: { optional: 1, required: 0 }, 'algorithm*': { optional: 1, required: 0 },
  wrapfigure: { optional: 1, required: 2 }, wraptable: { optional: 1, required: 2 },
  tabular: { optional: 1, required: 1 }, longtable: { optional: 1, required: 1 }, array: { optional: 1, required: 1 },
  'tabular*': { optional: 1, required: 2 }, tabularx: { optional: 1, required: 2 }, tabulary: { optional: 1, required: 2 },
  minipage: { optional: 1, required: 1 }, subfigure: { optional: 1, required: 1 }, subtable: { optional: 1, required: 1 },
  multicols: { optional: 0, required: 1 }, frame: { optional: 1, required: 0 }, columns: { optional: 1, required: 0 },
};

/* ----------------------------- number units ----------------------------- */

const RAW_UNITS: string[] = [
  // multi-character / symbol units
  'GFLOPs', 'TFLOPs', 'PFLOPs', 'MFLOPs', 'FLOPs', 'Gbps', 'Tbps', 'Mbps', 'kbps', 'bps', 'fps',
  'KiB', 'MiB', 'GiB', 'TiB', 'KB', 'MB', 'GB', 'TB', 'PB', 'kWh', 'Wh', 'mW', 'kW', 'mV', 'mA', 'dB',
  'secs', 'sec', 'mins', 'min', 'hrs', 'hr', 'ms',
  // NOTE: natural-language unit words (epochs, tokens, samples, layers, ...) are intentionally
  // NOT absorbed, so translation can localize them while the numeric literal stays protected.
  'kHz', 'MHz', 'GHz', 'THz', 'Hz', 'kg', 'mg', 'μg', 'ug', 'km', 'cm', 'mm', 'nm', 'μm', 'um',
  'm/s', 'km/h', 'mph', 'ppm', 'ppb', 'pp', 'px', 'pt', 'em', 'ex', 'bp', '°C', '°F', '°', '×',
  // single-letter units (only matched at a word boundary)
  's', 'm', 'g', 'h', 'K', 'W', 'V', 'A', 'N', 'J', 'L', 'x', 'X', 'D', 'M', 'B', 'T', 'G', 'k', 'p',
];
const UNITS_SORTED: string[] = [...RAW_UNITS].sort((a, b) => b.length - a.length);

/* ========================================================================== */
/* Small low-level helpers                                                     */
/* ========================================================================== */

function isAsciiLetter(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
}
function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function uniqueKinds(tokens: ProtectedToken[]): ProtectedTokenKind[] {
  const out: ProtectedTokenKind[] = [];
  for (const token of tokens) if (!out.includes(token.kind)) out.push(token.kind);
  return out;
}

function previewRaw(raw: string, max = 80): string {
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  const text = oneLine.length <= max ? oneLine : oneLine.slice(0, max - 1) + '…';
  return '`' + text + '`';
}

interface GroupResult { end: number; closed: boolean; }

/** Consume a balanced `{...}` or `[...]` group starting at `start`. Escaped delimiters are skipped. */
function consumeDelimited(text: string, start: number, open: '{' | '[', close: '}' | ']'): GroupResult {
  let depth = 0;
  let braceDepth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (open === '{') {
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return { end: i + 1, closed: true };
      }
    } else {
      if (c === '{') braceDepth++;
      else if (c === '}') { if (braceDepth > 0) braceDepth--; }
      else if (c === '[' && braceDepth === 0) depth++;
      else if (c === ']' && braceDepth === 0) {
        depth--;
        if (depth === 0) return { end: i + 1, closed: true };
      }
    }
  }
  return { end: text.length, closed: false };
}

/** End index (exclusive) of a control sequence starting at `i` (text[i] === '\\'). */
function consumeControlSequence(text: string, i: number): number {
  let j = i + 1;
  if (j >= text.length) return j;
  if (isAsciiLetter(text[j]) || text[j] === '@') {
    while (j < text.length && (isAsciiLetter(text[j]) || text[j] === '@')) j++;
    return j;
  }
  return j + 1;
}

function findUnescapedSeq(text: string, seq: string, from: number): number {
  let idx = text.indexOf(seq, from);
  while (idx >= 0) {
    let backslashes = 0;
    let j = idx - 1;
    while (j >= 0 && text[j] === '\\') { backslashes++; j--; }
    if (backslashes % 2 === 0) return idx;
    idx = text.indexOf(seq, idx + 1);
  }
  return -1;
}

function findInlineDollarClose(text: string, from: number): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') { i++; continue; }
    if (c === '$') return i;
    if (c === '\n') {
      let j = i + 1;
      while (j < text.length && (text[j] === ' ' || text[j] === '\t' || text[j] === '\r')) j++;
      if (j < text.length && text[j] === '\n') return -1;
    }
  }
  return -1;
}

function findDoubleDollarClose(text: string, from: number): number {
  for (let i = from; i < text.length - 1; i++) {
    if (text[i] === '\\') { i++; continue; }
    if (text[i] === '$' && text[i + 1] === '$') return i;
  }
  return -1;
}

function matchUnitEnd(text: string, i: number): number {
  const tail = text.slice(i, i + 20);
  const sepMatch = /^(?:[ \t]|~|\\,)?/.exec(tail);
  const sepLen = sepMatch ? sepMatch[0].length : 0;
  const afterSep = tail.slice(sepLen);
  for (const unit of UNITS_SORTED) {
    if (!afterSep.startsWith(unit)) continue;
    const nextPos = i + sepLen + unit.length;
    const nextCh = nextPos < text.length ? text[nextPos] : '';
    if (nextCh && /[A-Za-z0-9_@]/.test(nextCh)) continue;
    return nextPos;
  }
  return i;
}

interface NumberCore { end: number; kind: 'number' | 'percent'; }

function scanNumberCore(text: string, start: number, allowSign: boolean): NumberCore | null {
  let i = start;
  if (allowSign && (text[i] === '+' || text[i] === '-' || text[i] === '−' || text[i] === '±')) i++;
  const digits = /^\d+(?:[.,]\d+)*/.exec(text.slice(i));
  if (!digits) return null;
  i += digits[0].length;
  // ordinal suffix: 1st, 2nd, 3rd, 4th, 21st ...
  const ord = /^(?:st|nd|rd|th)(?![A-Za-z])/.exec(text.slice(i));
  if (ord) return { end: i + ord[0].length, kind: 'number' };
  // scientific e-notation: 1.5e-5
  const eNot = /^[eE][+-]?\d+/.exec(text.slice(i));
  if (eNot) i += eNot[0].length;
  // scientific times-ten: 1.5\times10^{3}, 1.5 × 10^3, 1.5×10^{-3}
  const times = /^(?:[ \t]*(?:\\times|×)[ \t]*10[ \t]*\^[ \t]*(?:\{[ \t]*[+\-−]?[0-9]+[ \t]*\}|[+\-−]?[0-9]+))/.exec(text.slice(i));
  if (times) i += times[0].length;
  // percentage: 95\%, 95 \,\%, 95~\%
  const pct = /^(?:[ \t]|~|\\,)?\\%/.exec(text.slice(i));
  if (pct) return { end: i + pct[0].length, kind: 'percent' };
  const unitEnd = matchUnitEnd(text, i);
  if (unitEnd > i) i = unitEnd;
  return { end: i, kind: 'number' };
}

function matchRangeSeparator(text: string, i: number): number {
  const rest = text.slice(i, i + 12);
  const dash = /^[ \t]*(?:--|–|—)[ \t]*/.exec(rest);
  if (dash) return dash[0].length;
  const hyphen = /^-(?=\d)/.exec(rest);
  if (hyphen) return 1;
  return 0;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findMathEnvEnd(text: string, from: number, rootEnv: string): { end: number; closed: boolean; balanced: boolean } {
  const stack: string[] = [rootEnv];
  let balanced = true;
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\') {
      const next = text[i + 1];
      if (next === undefined) { i++; continue; }
      if (next === '\\' || next === '%') { i += 2; continue; }
      if (next === 'b' || next === 'e') {
        const m = next === 'b'
          ? /^\\begin\s*\{([A-Za-z@*][A-Za-z0-9@*_-]*)\}/.exec(text.slice(i))
          : /^\\end\s*\{([A-Za-z@*][A-Za-z0-9@*_-]*)\}/.exec(text.slice(i));
        if (m) {
          const name = m[1];
          if (next === 'b') {
            stack.push(name);
            i += m[0].length;
            continue;
          }
          if (stack[stack.length - 1] === name) {
            stack.pop();
            i += m[0].length;
            if (stack.length === 0) return { end: i, closed: true, balanced };
            continue;
          }
          balanced = false;
          const idx = stack.lastIndexOf(name);
          if (idx >= 0) {
            stack.length = idx;
            i += m[0].length;
            if (stack.length === 0) return { end: i, closed: true, balanced };
            continue;
          }
          i += m[0].length;
          continue;
        }
      }
      i += 2;
      if (next === '@' || isAsciiLetter(next)) {
        while (i < text.length && (isAsciiLetter(text[i]) || text[i] === '@')) i++;
      }
      continue;
    }
    if (c === '%') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    i++;
  }
  return { end: text.length, closed: false, balanced: false };
}

function findVerbatimEnvEnd(text: string, from: number, env: string): number {
  const re = new RegExp('\\\\end\\s*\\{' + escapeRegExp(env) + '\\}', 'g');
  re.lastIndex = from;
  const m = re.exec(text);
  return m ? m.index + m[0].length : -1;
}

function commandNameOfToken(token: ProtectedToken): string {
  const m = /^\\([A-Za-z@]+)/.exec(token.raw);
  if (m) return m[1];
  return '';
}

function envNameOfToken(token: ProtectedToken): string {
  const m = /^\\(?:begin|end)\s*\{([^}]*)\}/.exec(token.raw);
  return m ? m[1].trim() : '';
}

const ACCENT_RAW_RE = /^\\['`^"~=.]/;

function isAccentRaw(raw: string): boolean {
  return ACCENT_RAW_RE.test(raw);
}

/* ========================================================================== */
/* Scanner                                                                     */
/* ========================================================================== */

class ProtectionScanner {
  private readonly text: string;
  private readonly protectPreamble: boolean;
  private readonly flagReservedBrackets: boolean;
  private pos = 0;
  private parts: string[] = [];
  private proseBuf = '';
  private tokens: ProtectedToken[] = [];
  private issues: ProtectedViolation[] = [];
  private envStack: string[] = [];
  private braceDepth = 0;
  private braceUnbalanced = false;
  private reservedBracketFlagged = false;

  constructor(text: string, options: TokenizeOptions = {}) {
    this.text = text;
    this.protectPreamble = options.protectPreamble !== false;
    this.flagReservedBrackets = options.flagReservedBrackets !== false;
  }

  run(): TokenizeResult {
    this.scanPreamble();
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === '\\') { this.scanBackslash(); continue; }
      if (ch === '%') { this.scanComment(); continue; }
      if (ch === '$') { this.scanDollarMath(); continue; }
      if (ch === '⟦' || ch === '⟧') { this.scanReservedBracket(); continue; }
      if (this.isNumberStart(this.pos)) { this.scanNumber(); continue; }
      if (this.isBareUrlStart(this.pos) && this.scanBareUrl()) continue;
      this.pos++;
      this.pushProseChar(ch);
    }
    this.flushProse();
    if (this.braceUnbalanced || this.braceDepth !== 0) {
      const detail = this.braceUnbalanced
        ? 'a closing brace has no matching opening brace'
        : this.braceDepth + ' unclosed opening brace' + (this.braceDepth === 1 ? '' : 's');
      this.issues.push({ kind: 'unbalanced', message: 'Unbalanced braces in text (' + detail + ').' });
    }
    for (const name of this.envStack) {
      this.issues.push({ kind: 'env-mismatch', message: 'Unclosed environment \\begin{' + name + '}.' });
    }
    return {
      promptText: this.parts.join(''),
      tokens: this.tokens,
      protectedKinds: uniqueKinds(this.tokens),
      issues: this.issues,
    };
  }

  private emitToken(raw: string, kind: ProtectedTokenKind, _start: number, end: number): ProtectedToken {
    this.flushProse();
    const index = this.tokens.length + 1;
    const token: ProtectedToken = { id: 'E' + index, placeholder: placeholderFor(index), kind, raw, protected: true };
    this.tokens.push(token);
    this.parts.push(token.placeholder);
    this.pos = end;
    return token;
  }

  private flushProse(): void {
    if (this.proseBuf) {
      this.parts.push(this.proseBuf);
      this.proseBuf = '';
    }
  }

  private pushProseChar(ch: string): void {
    if (ch === '{') this.braceDepth++;
    else if (ch === '}') {
      this.braceDepth--;
      if (this.braceDepth < 0) { this.braceUnbalanced = true; this.braceDepth = 0; }
    }
    this.proseBuf += ch;
  }

  private pushRawProse(raw: string): void {
    this.proseBuf += raw;
  }

  private scanPreamble(): void {
    if (!this.protectPreamble) return;
    const m = /\\begin\s*\{document\}/.exec(this.text);
    if (!m || m.index <= 0) return;
    const prefix = this.text.slice(0, m.index);
    if (!prefix.trim()) return;
    // Everything before \begin{document} in a text that contains it is template/preamble.
    this.emitToken(prefix, 'structure', 0, m.index);
  }

  private scanReservedBracket(): void {
    const text = this.text;
    const start = this.pos;
    if (text[start] === '⟦') {
      const close = text.indexOf('⟧', start + 1);
      if (close >= 0) { this.pushRawProse(text.slice(start, close + 1)); this.pos = close + 1; }
      else { this.pushRawProse('⟦'); this.pos = start + 1; }
    } else {
      this.pushRawProse('⟧');
      this.pos = start + 1;
    }
    if (this.flagReservedBrackets && !this.reservedBracketFlagged) {
      this.reservedBracketFlagged = true;
      this.issues.push({
        kind: 'unsupported-structure',
        message: 'Text contains reserved placeholder brackets (⟦ or ⟧); automatic protection is ambiguous, suggestion only.',
      });
    }
  }

  private scanComment(): void {
    const text = this.text;
    const start = this.pos;
    let end = text.indexOf('\n', start);
    if (end < 0) end = text.length;
    if (end > start && text[end - 1] === '\r') end -= 1;
    this.emitToken(text.slice(start, end), 'comment', start, end);
  }

  private scanDollarMath(): void {
    const text = this.text;
    const start = this.pos;
    if (text[start + 1] === '$') {
      const close = findDoubleDollarClose(text, start + 2);
      if (close >= 0) { this.emitToken(text.slice(start, close + 2), 'math', start, close + 2); return; }
      this.issues.push({ kind: 'unsupported-structure', message: "Unbalanced display math delimiter '$$'." });
      this.pushProseChar('$');
      this.pushProseChar('$');
      this.pos = start + 2;
      return;
    }
    const close = findInlineDollarClose(text, start + 1);
    if (close >= 0) { this.emitToken(text.slice(start, close + 1), 'math', start, close + 1); return; }
    this.issues.push({ kind: 'unsupported-structure', message: "Unbalanced inline math delimiter '$'." });
    this.pushProseChar('$');
    this.pos = start + 1;
  }

  private scanBackslash(): void {
    const text = this.text;
    const start = this.pos;
    const next = text[start + 1];
    if (next === undefined) { this.pushProseChar('\\'); this.pos = start + 1; return; }
    if (next === '\\') {
      let end = start + 2;
      if (text[end] === '*') end++;
      if (text[end] === '[') {
        const g = consumeDelimited(text, end, '[', ']');
        if (g.closed) end = g.end;
      }
      this.emitToken(text.slice(start, end), 'escape', start, end);
      return;
    }
    if ('%&_#{}'.includes(next)) { this.emitToken(text.slice(start, start + 2), 'escape', start, start + 2); return; }
    if (next === ' ' || next === ',' || next === ';' || next === ':' || next === '!' || next === '-' || next === '/' || next === '@') {
      this.emitToken(text.slice(start, start + 2), 'escape', start, start + 2);
      return;
    }
    if (next === '(') { this.scanParenMath(start, '\\(', '\\)'); return; }
    if (next === '[') { this.scanParenMath(start, '\\[', '\\]'); return; }
    if (next === ')' || next === ']') {
      this.issues.push({ kind: 'unsupported-structure', message: 'Unmatched math delimiter \\' + next + '.' });
      this.pushProseChar('\\');
      this.pushProseChar(next);
      this.pos = start + 2;
      return;
    }
    if (next === "'" || next === '`' || next === '^' || next === '"' || next === '~' || next === '=' || next === '.') {
      let end = start + 2;
      if (text[end] === '{') {
        const g = consumeDelimited(text, end, '{', '}');
        if (g.closed) end = g.end;
        else {
          this.issues.push({ kind: 'unsupported-structure', message: 'Unclosed brace in accent command \\' + next + '.' });
          end = text.length;
        }
      } else if (end < text.length && isAsciiLetter(text[end])) {
        end += 1;
      }
      this.emitToken(text.slice(start, end), 'macro', start, end);
      return;
    }
    if (isAsciiLetter(next) || next === '@') { this.scanCommand(); return; }
    // Unknown single non-letter control symbol (e.g. \- or \/): protect verbatim as an escape.
    this.emitToken(text.slice(start, start + 2), 'escape', start, start + 2);
  }

  private scanParenMath(start: number, open: string, close: string): void {
    const text = this.text;
    const idx = findUnescapedSeq(text, close, start + 2);
    if (idx < 0) {
      this.issues.push({ kind: 'unsupported-structure', message: "Unbalanced math delimiter '" + open + "'." });
      this.pushProseChar('\\');
      this.pushProseChar(open[1]);
      this.pos = start + 2;
      return;
    }
    this.emitToken(text.slice(start, idx + 2), 'math', start, idx + 2);
  }

  private scanCommand(): void {
    const text = this.text;
    const start = this.pos;
    const nameMatch = /^[A-Za-z@]+/.exec(text.slice(start + 1));
    if (!nameMatch) { this.pushProseChar('\\'); this.pos = start + 1; return; }
    const name = nameMatch[0];
    const nameEnd = start + 1 + name.length;
    if (name === 'begin') { this.scanEnvBegin(start, nameEnd); return; }
    if (name === 'end') { this.scanEnvEnd(start, nameEnd); return; }
    if (name === 'verb' || name === 'lstinline' || name === 'mintinline') { this.scanFragile(name, start, nameEnd); return; }
    if (CITE_COMMANDS.has(name)) { this.scanCite(start, nameEnd, name); return; }
    if (name === 'hyperref') { this.scanHyperref(start, nameEnd); return; }
    if (REF_COMMANDS.has(name)) { this.scanRef(start, nameEnd, name); return; }
    if (name === 'label') { this.scanLabel(start, nameEnd); return; }
    if (URL_COMMANDS.has(name)) { this.scanUrlCommand(start, nameEnd, name); return; }
    if (PATH_COMMAND_SPECS[name]) { this.scanPathCommand(start, nameEnd, name); return; }
    if (HEADING_COMMANDS.has(name)) { this.scanHeading(start, nameEnd); return; }
    if (name === 'author') { this.scanStructureGroups(start, nameEnd, name); return; }
    if (name === 'textcolor' || name === 'bibitem') { this.scanPrefixArgCommand(start, nameEnd, name); return; }
    if (name === 'item' || name === 'footnote' || name === 'footnotetext') { this.scanOptionalOnlyCommand(start, nameEnd); return; }
    if (BENIGN_COMMANDS.has(name)) { this.emitToken(text.slice(start, nameEnd), 'command', start, nameEnd); return; }
    if (STRUCTURE_COMMANDS.has(name)) { this.scanStructureCommand(start, nameEnd, name); return; }
    this.scanUnknownMacro(start, nameEnd, name);
  }

  private scanFragile(name: string, start: number, nameEnd: number): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '*') end++;
    if (text[end] === '[') {
      const g = consumeDelimited(text, end, '[', ']');
      if (g.closed) end = g.end;
    }
    if (name === 'mintinline' && text[end] === '{') {
      const g = consumeDelimited(text, end, '{', '}');
      if (g.closed) end = g.end;
    }
    if (end < text.length && !/[\s%]/.test(text[end])) {
      const delim = text[end];
      if (delim === '{') {
        const g = consumeDelimited(text, end, '{', '}');
        end = g.closed ? g.end : text.length;
      } else {
        const lineEnd = text.indexOf('\n', end + 1);
        const limit = lineEnd < 0 ? text.length : lineEnd;
        const close = text.indexOf(delim, end + 1);
        end = close >= 0 && close < limit ? close + 1 : limit;
      }
    } else {
      const lineEnd = text.indexOf('\n', end);
      end = lineEnd < 0 ? text.length : lineEnd;
    }
    this.issues.push({
      kind: 'unsupported-structure',
      message: '\\' + name + ' is a fragile inline construct and is not supported for automatic editing (suggestion only).',
    });
    this.pushRawProse(text.slice(start, end));
    this.pos = end;
  }

  private scanCite(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '*') end++;
    let optional = 0;
    while (text[end] === '[' && optional < 3) {
      const g = consumeDelimited(text, end, '[', ']');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'cite'); return; }
      end = g.end;
      optional++;
    }
    if (text[end] === '{') {
      const g = consumeDelimited(text, end, '{', '}');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'cite'); return; }
      end = g.end;
      this.emitToken(text.slice(start, end), 'cite', start, end);
      return;
    }
    this.issues.push({ kind: 'unsupported-structure', message: 'Citation command \\' + name + ' is missing its required {key} argument.' });
    this.emitToken(text.slice(start, end), 'cite', start, end);
  }

  private scanRef(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '*') end++;
    let optional = 0;
    while (text[end] === '[' && optional < 2) {
      const g = consumeDelimited(text, end, '[', ']');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'ref'); return; }
      end = g.end;
      optional++;
    }
    const required = RANGE_REF_COMMANDS.has(name) ? 2 : 1;
    for (let k = 0; k < required; k++) {
      if (text[end] === '{') {
        const g = consumeDelimited(text, end, '{', '}');
        if (!g.closed) { this.emitUnclosedArg(start, name, 'ref'); return; }
        end = g.end;
      } else {
        this.issues.push({ kind: 'unsupported-structure', message: 'Reference command \\' + name + ' is missing a required {key} argument.' });
        this.emitToken(text.slice(start, end), 'ref', start, end);
        return;
      }
    }
    this.emitToken(text.slice(start, end), 'ref', start, end);
  }

  private scanHyperref(start: number, nameEnd: number): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '[') {
      const g = consumeDelimited(text, end, '[', ']');
      if (!g.closed) { this.emitUnclosedArg(start, 'hyperref', 'ref'); return; }
      end = g.end;
      this.emitToken(text.slice(start, end), 'ref', start, end);
      return;
    }
    if (text[end] === '{') {
      const g = consumeDelimited(text, end, '{', '}');
      if (!g.closed) { this.emitUnclosedArg(start, 'hyperref', 'ref'); return; }
      end = g.end;
      this.emitToken(text.slice(start, end), 'ref', start, end);
      return;
    }
    this.issues.push({ kind: 'unsupported-structure', message: '\\hyperref is missing its [label] or {url} argument.' });
    this.emitToken(text.slice(start, end), 'ref', start, end);
  }

  private scanLabel(start: number, nameEnd: number): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '{') {
      const g = consumeDelimited(text, end, '{', '}');
      if (!g.closed) { this.emitUnclosedArg(start, 'label', 'label'); return; }
      end = g.end;
      this.emitToken(text.slice(start, end), 'label', start, end);
      return;
    }
    this.issues.push({ kind: 'unsupported-structure', message: '\\label is missing its required {key} argument.' });
    this.emitToken(text.slice(start, end), 'label', start, end);
  }

  private scanUrlCommand(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    let end = nameEnd;
    if (name === 'href') {
      let groups = 0;
      while (groups < 2 && text[end] === '{') {
        const g = consumeDelimited(text, end, '{', '}');
        if (!g.closed) { this.emitUnclosedArg(start, name, 'url'); return; }
        end = g.end;
        groups++;
      }
      if (groups < 2) this.issues.push({ kind: 'unsupported-structure', message: '\\href is missing its required {url}{text} arguments.' });
      this.emitToken(text.slice(start, end), 'url', start, end);
      return;
    }
    if (name === 'email' && text[end] === '[') {
      const g = consumeDelimited(text, end, '[', ']');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'url'); return; }
      end = g.end;
    }
    if (text[end] === '{') {
      const g = consumeDelimited(text, end, '{', '}');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'url'); return; }
      end = g.end;
      this.emitToken(text.slice(start, end), 'url', start, end);
      return;
    }
    this.issues.push({ kind: 'unsupported-structure', message: '\\' + name + ' is missing its required {argument}.' });
    this.emitToken(text.slice(start, end), 'url', start, end);
  }

  private scanPathCommand(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    const spec = PATH_COMMAND_SPECS[name];
    let end = nameEnd;
    if (spec.star && text[end] === '*') end++;
    for (let k = 0; k < spec.optional; k++) {
      if (text[end] === '[') {
        const g = consumeDelimited(text, end, '[', ']');
        if (!g.closed) { this.emitUnclosedArg(start, name, spec.kind); return; }
        end = g.end;
      }
    }
    let groups = 0;
    for (let k = 0; k < spec.required; k++) {
      if (text[end] === '{') {
        const g = consumeDelimited(text, end, '{', '}');
        if (!g.closed) { this.emitUnclosedArg(start, name, spec.kind); return; }
        end = g.end;
        groups++;
        continue;
      }
      if (name === 'input' && k === 0) {
        let j = end;
        while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
        if (j < text.length && !/[\s%{}]/.test(text[j])) {
          let k2 = j;
          while (k2 < text.length && !/[\s%{}]/.test(text[k2])) k2++;
          end = k2;
          groups++;
          continue;
        }
      }
      if (k === 0) this.issues.push({ kind: 'unsupported-structure', message: 'Command \\' + name + ' is missing its required file argument.' });
      break;
    }
    this.emitToken(text.slice(start, end), spec.kind, start, end);
  }

  private scanHeading(start: number, nameEnd: number): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '*') end++;
    if (text[end] === '[') {
      const g = consumeDelimited(text, end, '[', ']');
      if (g.closed) end = g.end;
    }
    this.emitToken(text.slice(start, end), 'structure', start, end);
  }

  private scanPrefixArgCommand(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '[') {
      const g = consumeDelimited(text, end, '[', ']');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'command'); return; }
      end = g.end;
    }
    if (text[end] === '{') {
      const g = consumeDelimited(text, end, '{', '}');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'command'); return; }
      end = g.end;
      this.emitToken(text.slice(start, end), 'command', start, end);
      return;
    }
    this.issues.push({ kind: 'unsupported-structure', message: 'Command \\' + name + ' is missing its required argument.' });
    this.emitToken(text.slice(start, end), 'command', start, end);
  }

  private scanOptionalOnlyCommand(start: number, nameEnd: number): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '[') {
      const g = consumeDelimited(text, end, '[', ']');
      if (g.closed) end = g.end;
    }
    this.emitToken(text.slice(start, end), 'command', start, end);
  }

  private scanStructureGroups(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '*') end++;
    let consumed = 0;
    while (end < text.length && consumed < 8 && (text[end] === '[' || text[end] === '{')) {
      const open = text[end] as '[' | '{';
      const g = consumeDelimited(text, end, open, open === '[' ? ']' : '}');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'structure'); return; }
      end = g.end;
      consumed++;
    }
    this.emitToken(text.slice(start, end), 'structure', start, end);
  }

  private scanStructureCommand(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    if (name === 'def' || name === 'gdef' || name === 'edef' || name === 'xdef') {
      let end = nameEnd;
      let i = end;
      const limit = Math.min(text.length, end + 240);
      while (i < limit && text[i] !== '{' && text[i] !== '}' && text[i] !== '\n') i++;
      if (i < text.length && text[i] === '{') {
        const g = consumeDelimited(text, i, '{', '}');
        if (!g.closed) { this.emitUnclosedArg(start, name, 'structure'); return; }
        end = g.end;
      } else {
        end = i;
      }
      this.emitToken(text.slice(start, end), 'structure', start, end);
      return;
    }
    if (name === 'let') {
      let end = nameEnd;
      const skipWs = (): void => { while (end < text.length && (text[end] === ' ' || text[end] === '\t')) end++; };
      skipWs();
      if (text[end] === '\\') end = consumeControlSequence(text, end);
      skipWs();
      if (text[end] === '=') { end++; skipWs(); }
      if (text[end] === '\\') end = consumeControlSequence(text, end);
      else if (end < text.length && !/[\r\n]/.test(text[end])) end++;
      this.emitToken(text.slice(start, end), 'structure', start, end);
      return;
    }
    if (name === 'catcode') {
      let end = nameEnd;
      while (end < text.length && !/\s/.test(text[end])) end++;
      this.emitToken(text.slice(start, end), 'structure', start, end);
      return;
    }
    this.scanStructureGroups(start, nameEnd, name);
  }

  private scanUnknownMacro(start: number, nameEnd: number, name: string): void {
    const text = this.text;
    let end = nameEnd;
    if (text[end] === '*') end++;
    let consumed = 0;
    while (end < text.length && consumed < 8 && (text[end] === '[' || text[end] === '{')) {
      const open = text[end] as '[' | '{';
      const g = consumeDelimited(text, end, open, open === '[' ? ']' : '}');
      if (!g.closed) { this.emitUnclosedArg(start, name, 'macro'); return; }
      end = g.end;
      consumed++;
    }
    this.emitToken(text.slice(start, end), 'macro', start, end);
  }

  private emitUnclosedArg(start: number, name: string, kind: ProtectedTokenKind): void {
    this.issues.push({ kind: 'unsupported-structure', message: 'Unclosed brace group in \\' + name + ' argument.' });
    this.emitToken(this.text.slice(start), kind, start, this.text.length);
  }

  private scanEnvBegin(start: number, nameEnd: number): void {
    const text = this.text;
    const m = /^\\begin\s*\{([A-Za-z@*][A-Za-z0-9@*_-]*)\}/.exec(text.slice(start));
    if (!m) {
      this.issues.push({ kind: 'unsupported-structure', message: 'Malformed \\begin command (expected \\begin{environment}).' });
      this.emitToken(text.slice(start, Math.min(text.length, nameEnd)), 'macro', start, Math.min(text.length, nameEnd));
      return;
    }
    const env = m[1];
    const markerEnd = start + m[0].length;
    if (MATH_ENVS.has(env)) {
      const found = findMathEnvEnd(text, markerEnd, env);
      if (!found.closed) {
        this.issues.push({ kind: 'unsupported-structure', message: 'Unclosed math environment \\begin{' + env + '}.' });
        this.emitToken(text.slice(start), 'math', start, text.length);
        return;
      }
      if (!found.balanced) {
        this.issues.push({ kind: 'env-mismatch', message: 'Mismatched environment markers inside math block \\begin{' + env + '}...\\end{' + env + '}.' });
      }
      this.emitToken(text.slice(start, found.end), 'math', start, found.end);
      return;
    }
    if (VERBATIM_ENVS.has(env)) {
      const endPos = findVerbatimEnvEnd(text, markerEnd, env);
      if (endPos < 0) {
        this.issues.push({ kind: 'unsupported-structure', message: 'Unclosed verbatim environment \\begin{' + env + '}.' });
        this.emitToken(text.slice(start), 'verbatim', start, text.length);
        return;
      }
      this.emitToken(text.slice(start, endPos), 'verbatim', start, endPos);
      return;
    }
    const spec = ENV_ARG_SPECS[env];
    let end = markerEnd;
    if (spec) {
      for (let k = 0; k < spec.optional; k++) {
        if (text[end] === '[') {
          const g = consumeDelimited(text, end, '[', ']');
          if (!g.closed) {
            this.issues.push({ kind: 'unsupported-structure', message: 'Unclosed argument in \\begin{' + env + '}.' });
            this.emitToken(text.slice(start), 'env', start, text.length);
            return;
          }
          end = g.end;
        }
      }
      for (let k = 0; k < spec.required; k++) {
        if (text[end] === '{') {
          const g = consumeDelimited(text, end, '{', '}');
          if (!g.closed) {
            this.issues.push({ kind: 'unsupported-structure', message: 'Unclosed argument in \\begin{' + env + '}.' });
            this.emitToken(text.slice(start), 'env', start, text.length);
            return;
          }
          end = g.end;
        } else {
          this.issues.push({ kind: 'unsupported-structure', message: 'Missing required argument in \\begin{' + env + '}.' });
          break;
        }
      }
    }
    this.envStack.push(env);
    this.emitToken(text.slice(start, end), 'env', start, end);
  }

  private scanEnvEnd(start: number, nameEnd: number): void {
    const text = this.text;
    const m = /^\\end\s*\{([A-Za-z@*][A-Za-z0-9@*_-]*)\}/.exec(text.slice(start));
    if (!m) {
      this.issues.push({ kind: 'unsupported-structure', message: 'Malformed \\end command (expected \\end{environment}).' });
      this.emitToken(text.slice(start, Math.min(text.length, nameEnd)), 'macro', start, Math.min(text.length, nameEnd));
      return;
    }
    const env = m[1];
    const end = start + m[0].length;
    const top = this.envStack.length ? this.envStack[this.envStack.length - 1] : null;
    if (top === env) {
      this.envStack.pop();
    } else {
      if (this.envStack.length === 0) {
        this.issues.push({ kind: 'env-mismatch', message: 'Unmatched \\end{' + env + '} (no open environment).' });
      } else {
        this.issues.push({ kind: 'env-mismatch', message: 'Mismatched \\end{' + env + '}; expected \\end{' + top + '}.' });
        const idx = this.envStack.lastIndexOf(env);
        if (idx >= 0) this.envStack.length = idx;
      }
    }
    this.emitToken(text.slice(start, end), 'env', start, end);
  }

  private isNumberStart(i: number): boolean {
    const text = this.text;
    const ch = text[i];
    if (isDigit(ch)) return true;
    if (ch === '-' || ch === '+' || ch === '−' || ch === '±') {
      const next = text[i + 1];
      if (next === undefined || !isDigit(next)) return false;
      const prev = i > 0 ? text[i - 1] : '';
      return !prev || !/[A-Za-z0-9]/.test(prev);
    }
    return false;
  }

  private scanNumber(): void {
    const text = this.text;
    const start = this.pos;
    const first = scanNumberCore(text, start, true);
    if (!first) { this.pushProseChar(text[start]); this.pos = start + 1; return; }
    let end = first.end;
    let kind: 'number' | 'percent' = first.kind;
    const sepLen = matchRangeSeparator(text, end);
    if (sepLen > 0) {
      const second = scanNumberCore(text, end + sepLen, false);
      if (second) {
        end = second.end;
        if (second.kind === 'percent') kind = 'percent';
      }
    }
    this.emitToken(text.slice(start, end), kind, start, end);
  }

  private isBareUrlStart(i: number): boolean {
    const rest = this.text.slice(i, i + 12);
    if (/^(?:https?:\/\/|ftp:\/\/|www\.)/i.test(rest)) return true;
    const prev = i > 0 ? this.text[i - 1] : '';
    if (/^doi:\s*10\./i.test(rest)) return true;
    void prev;
    return false;
  }

  private scanBareUrl(): boolean {
    const text = this.text;
    const start = this.pos;
    const m = /^(?:(?:https?:\/\/|ftp:\/\/|www\.)[^\s<>{}'"`]+|doi:\s*10\.\d{4,}\/[^\s<>{}'"`]+)/i.exec(text.slice(start));
    if (!m) return false;
    let raw = m[0];
    // Trim trailing sentence punctuation and unbalanced closing brackets.
    for (;;) {
      const last = raw[raw.length - 1];
      if (last === undefined) break;
      if ('.,;:!?'.includes(last)) { raw = raw.slice(0, -1); continue; }
      if (last === ')' && countChar(raw, '(') < countChar(raw, ')')) { raw = raw.slice(0, -1); continue; }
      if (last === ']' && countChar(raw, '[') < countChar(raw, ']')) { raw = raw.slice(0, -1); continue; }
      if (last === '}' && countChar(raw, '{') < countChar(raw, '}')) { raw = raw.slice(0, -1); continue; }
      break;
    }
    if (!raw) return false;
    this.emitToken(raw, 'url', start, start + raw.length);
    return true;
  }
}

function countChar(value: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < value.length; i++) if (value[i] === ch) count++;
  return count;
}

/* ========================================================================== */
/* Tokenization                                                                */
/* ========================================================================== */

/**
 * Replace protected LaTeX spans with placeholders for the model.
 * Pure and deterministic: the same input always yields the same placeholders.
 */
export function tokenizeForModel(text: string, options: TokenizeOptions = {}): TokenizeResult {
  return new ProtectionScanner(typeof text === 'string' ? text : String(text ?? ''), options).run();
}

/* ========================================================================== */
/* Placeholder validation & restoration                                        */
/* ========================================================================== */

interface PlaceholderScan {
  violations: ProtectedViolation[];
  occurrences: Map<string, number>;
}

function scanPlaceholders(output: string, tokens: ProtectedToken[]): PlaceholderScan {
  const byPlaceholder = new Map<string, ProtectedToken>();
  const byId = new Map<string, ProtectedToken>();
  for (const token of tokens) {
    byPlaceholder.set(token.placeholder, token);
    byId.set(token.id, token);
  }
  const occurrences = new Map<string, number>();
  const violations: ProtectedViolation[] = [];
  const re = /⟦[^⟦⟧]*⟧|⟦|⟧/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(output)) !== null) {
    const match = m[0];
    if (match.length >= 2 && match[0] === '⟦' && match[match.length - 1] === '⟧') {
      const token = byPlaceholder.get(match);
      if (token) {
        occurrences.set(token.id, (occurrences.get(token.id) ?? 0) + 1);
      } else {
        const inner = match.slice(1, -1);
        const tokenId = byId.has(inner) ? inner : inner.replace(/^\s+|\s+$/g, '');
        violations.push({
          kind: 'modified-token',
          ...(byId.has(tokenId) ? { tokenId } : {}),
          after: match,
          message: 'Unknown or malformed placeholder ' + match + '; only the provided placeholders may be used, copied verbatim.',
        });
      }
    } else {
      violations.push({
        kind: 'modified-token',
        after: match,
        message: 'Malformed placeholder bracket "' + match + '" found; placeholders must be copied verbatim as ⟦E#⟧.',
      });
    }
  }
  for (const token of tokens) {
    const count = occurrences.get(token.id) ?? 0;
    if (count === 0) {
      violations.push({
        kind: 'missing-token',
        tokenId: token.id,
        before: token.raw,
        message: 'Placeholder ' + token.placeholder + ' is missing; protected content ' + previewRaw(token.raw) + ' must be preserved exactly once.',
      });
    } else if (count > 1) {
      violations.push({
        kind: 'duplicated-token',
        tokenId: token.id,
        before: token.raw,
        message: 'Placeholder ' + token.placeholder + ' appears ' + count + ' times; each protected token must appear exactly once.',
      });
    }
  }
  // Common model fallback: ASCII brackets [[E1]]. Report explicitly so the user sees why it failed.
  const asciiRe = /\[\[\s*E(\d+)\s*\]\]/g;
  let am: RegExpExecArray | null;
  while ((am = asciiRe.exec(output)) !== null) {
    const token = byId.get('E' + am[1]);
    if (!token) continue;
    violations.push({
      kind: 'modified-token',
      tokenId: token.id,
      before: token.raw,
      after: am[0],
      message: 'Placeholder ' + am[0] + ' was rewritten with ASCII brackets; it must be copied verbatim as ' + token.placeholder + '.',
    });
  }
  return { violations, occurrences };
}

function buildBestEffortText(output: string, tokens: ProtectedToken[]): string {
  const byPlaceholder = new Map<string, ProtectedToken>();
  for (const token of tokens) byPlaceholder.set(token.placeholder, token);
  return output.replace(/⟦[^⟦⟧]*⟧/g, (match) => {
    const token = byPlaceholder.get(match);
    return token ? token.raw : match;
  });
}

/**
 * Strictly restore placeholders from model output.
 * Every token's placeholder must appear exactly once (order may change);
 * duplicate, missing, unknown or malformed placeholders are violations and
 * `restoredText` is omitted.
 */
export function restoreFromModel(output: string, tokens: ProtectedToken[]): RestoreResult {
  const scan = scanPlaceholders(output, tokens);
  if (scan.violations.length > 0) return { ok: false, violations: scan.violations };
  return { ok: true, restoredText: buildBestEffortText(output, tokens), violations: [] };
}

/* ========================================================================== */
/* Policy, diff and semantic validation                                        */
/* ========================================================================== */

export const COMPILE_FIX_ALLOWED_NEW_COMMANDS: readonly string[] = ['label', 'ref', 'cite', 'includegraphics', 'textbackslash', '%'];

export interface CompileFixDiagnostic {
  message?: string;
  category?: string;
  raw?: string;
  severity?: string;
}

/** Names of all commands the tokenizer classifies as known (never treated as an undefined user macro). */
export function isKnownCommandName(rawOrName: string): boolean {
  const name = rawOrName.trim().replace(/^\\/, '');
  if (!name) return false;
  if (BENIGN_COMMANDS.has(name) || FORBIDDEN_COMMANDS.has(name)) return true;
  if (CITE_COMMANDS.has(name) || REF_COMMANDS.has(name) || URL_COMMANDS.has(name)) return true;
  if (HEADING_COMMANDS.has(name)) return true;
  if (name in PATH_COMMAND_SPECS || STRUCTURE_COMMANDS.has(name)) return true;
  return [
    'begin', 'end', 'verb', 'lstinline', 'mintinline', 'label', 'hyperref', 'author',
    'textcolor', 'bibitem', 'item', 'footnote', 'footnotetext',
  ].includes(name);
}

/**
 * Parse undefined-control-sequence names from a compile diagnostic.
 * Recognizes `Undefined control sequence` messages (e.g. `Undefined control sequence: \\foo`)
 * and TeX log contexts such as `! Undefined control sequence.` followed by `l.12 ... \\foo`.
 * Known commands (formatting, citations, refs, structure, ...) are never returned.
 */
export function parseUndefinedControlSequences(diagnostic?: CompileFixDiagnostic | null): string[] {
  if (!diagnostic) return [];
  const names: string[] = [];
  const addFrom = (text: string): void => {
    const re = /\\[A-Za-z@]+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const name = m[0].slice(1);
      if (!name || names.includes(name) || isKnownCommandName(name)) continue;
      names.push(name);
    }
  };
  const message = typeof diagnostic.message === 'string' ? diagnostic.message : '';
  const raw = typeof diagnostic.raw === 'string' ? diagnostic.raw : '';
  const reportRe = /undefined\s+control\s+sequence/i;
  const messageHas = reportRe.test(message);
  const rawHas = reportRe.test(raw);
  if (!messageHas && !rawHas) return [];
  if (messageHas) addFrom(message);
  if (rawHas) {
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (!reportRe.test(lines[i])) continue;
      const window: string[] = [lines[i]];
      for (let j = i + 1; j < lines.length && window.length < 5; j++) {
        const line = lines[j];
        if (/^\s*!/.test(line)) break;
        if (!line.trim() && window.length > 1) break;
        window.push(line);
      }
      addFrom(window.join('\n'));
    }
  }
  // The raw diagnostic may only carry the offending source line (e.g. `l.12 \\badmacro here`).
  if (names.length === 0 && raw) addFrom(raw.slice(0, 1000));
  return names;
}

/**
 * Protection options for compile-fix. Forbidden template/IO/page-break commands
 * and `[H]` stay rejected; only diagnostics about citations/references/labels/
 * missing graphics/undefined control sequences permit changing or removing the
 * corresponding erroring original token.
 */
export function compileFixProtectionOptions(diagnostic?: CompileFixDiagnostic | null): ProtectionCheckOptions {
  const text = [diagnostic?.message ?? '', diagnostic?.category ?? '', diagnostic?.raw ?? ''].join(' ');
  const allowChangedCommands: string[] = [];
  const allowRemovedCommands: string[] = [];
  if (/citation|cite|bibtex|biber|bibliograph/i.test(text)) allowChangedCommands.push('cite');
  if (/reference|undefined ref|multiply.?defined|label/i.test(text)) {
    if (/reference|undefined ref/i.test(text)) allowChangedCommands.push('ref');
    if (/label|multiply.?defined/i.test(text)) allowChangedCommands.push('label');
  }
  const fileish = /not\s+found|missing|cannot\s+find|does\s+not\s+exist/i.test(text);
  const graphicish = /includegraphics|graphic|\.(?:png|jpe?g|pdf|eps|svg|gif)\b/i.test(text);
  if (fileish && graphicish) allowChangedCommands.push('includegraphics');
  // Undefined control sequences: the erroring custom macro/command may be removed or replaced.
  const undefinedNames = parseUndefinedControlSequences(diagnostic);
  for (const name of undefinedNames) {
    if (!allowChangedCommands.includes(name)) allowChangedCommands.push(name);
    if (!allowRemovedCommands.includes(name)) allowRemovedCommands.push(name);
  }
  // Real compile diagnostics often omit the macro name (`./main.tex:15: Undefined control sequence.`).
  // In that case allow removing unknown custom macros/commands from the target line, while still
  // protecting math, citations, refs, labels, numbers, paths, environments and built-in commands.
  const undefinedReported = /undefined\s+control\s+sequence/i.test([diagnostic?.message ?? '', diagnostic?.raw ?? '', diagnostic?.category ?? ''].join(' '));
  const allowUndefinedMacroRemoval = undefinedReported && undefinedNames.length === 0;
  return {
    action: 'compile-fix',
    allowNewCommands: [...COMPILE_FIX_ALLOWED_NEW_COMMANDS],
    allowUnbalancedBraceFix: true,
    allowChangedCommands,
    ...(allowRemovedCommands.length ? { allowRemovedCommands } : {}),
    ...(allowUndefinedMacroRemoval ? { allowUndefinedMacroRemoval: true } : {}),
  };
}

interface ResolvedPolicy {
  allowNewCommands: Set<string>;
  allowNewNumbers: boolean;
  allowUnbalancedBraceFix: boolean;
  allowChangedCommands: Set<string>;
  allowRemovedCommands: Set<string>;
  allowUndefinedMacroRemoval: boolean;
}

function normalizeCommandList(list: readonly string[] | undefined): Set<string> {
  const set = new Set<string>();
  for (const item of list ?? []) {
    const name = String(item).trim().replace(/^\\/, '');
    if (name) set.add(name);
  }
  return set;
}

function resolvePolicy(options: ProtectionCheckOptions): ResolvedPolicy {
  const compileFix = options.action === 'compile-fix';
  const allowNew = options.allowNewCommands !== undefined
    ? options.allowNewCommands
    : compileFix ? COMPILE_FIX_ALLOWED_NEW_COMMANDS : [];
  return {
    allowNewCommands: normalizeCommandList(allowNew),
    allowNewNumbers: options.allowNewNumbers === true,
    allowUnbalancedBraceFix: options.allowUnbalancedBraceFix !== undefined ? options.allowUnbalancedBraceFix : compileFix,
    allowChangedCommands: normalizeCommandList(options.allowChangedCommands),
    allowRemovedCommands: normalizeCommandList(options.allowRemovedCommands),
    allowUndefinedMacroRemoval: options.allowUndefinedMacroRemoval === true,
  };
}

function isChangedCommandAllowed(token: ProtectedToken, allowChanged: Set<string>): boolean {
  if (allowChanged.size === 0) return false;
  const name = commandNameOfToken(token);
  switch (token.kind) {
    case 'cite': return allowChanged.has('cite') || (!!name && allowChanged.has(name));
    case 'ref': return allowChanged.has('ref') || (!!name && allowChanged.has(name));
    case 'label': return allowChanged.has('label') || (!!name && allowChanged.has(name));
    case 'path': return !!name && allowChanged.has(name);
    case 'url': return allowChanged.has('url') || (!!name && allowChanged.has(name));
    case 'command': case 'macro': case 'structure': return !!name && allowChanged.has(name);
    default: return false;
  }
}

/**
 * Erroring custom macros/commands may be removed outright (undefined control
 * sequence compile-fix) without requiring a replacement token. Only `macro`
 * and `command` tokens qualify; math, cites, refs, labels, numbers and
 * structure are never removed this way.
 */
function isRemovedCommandAllowed(token: ProtectedToken, policy: ResolvedPolicy): boolean {
  if (token.kind !== 'macro' && token.kind !== 'command') return false;
  const name = commandNameOfToken(token);
  if (!name) return false;
  if (policy.allowRemovedCommands.has(name) || policy.allowChangedCommands.has(name)) return true;
  // Undefined-control-sequence diagnostics without a name: only unknown user macros/commands qualify.
  if (policy.allowUndefinedMacroRemoval && !isKnownCommandName(name)) return true;
  return false;
}

function replacementGroup(token: ProtectedToken): string {
  const name = commandNameOfToken(token);
  switch (token.kind) {
    case 'cite': return 'cite';
    case 'ref': return 'ref';
    case 'label': return 'label';
    case 'path': return 'path:' + name;
    case 'url': return 'url:' + name;
    case 'command': case 'macro': case 'structure': return 'cmd:' + name;
    case 'env': return 'env:' + envNameOfToken(token);
    default: return token.kind;
  }
}

function missingTokenViolation(token: ProtectedToken): ProtectedViolation {
  const raw = previewRaw(token.raw);
  const base = { tokenId: token.id, before: token.raw };
  switch (token.kind) {
    case 'math': return { kind: 'changed-math', ...base, message: 'Protected math was removed or altered: expected ' + raw + ' to be preserved exactly.' };
    case 'cite': return { kind: 'changed-citation', ...base, message: 'Protected citation was removed or altered: expected ' + raw + ' to be preserved exactly.' };
    case 'ref': return { kind: 'changed-ref', ...base, message: 'Protected cross-reference was removed or altered: expected ' + raw + ' to be preserved exactly.' };
    case 'label': return { kind: 'changed-label', ...base, message: 'Protected label was removed or altered: expected ' + raw + ' to be preserved exactly.' };
    case 'number': case 'percent': return { kind: 'changed-number', ...base, message: 'Protected number/percentage was removed or altered: expected ' + raw + ' to be preserved exactly.' };
    case 'env': return { kind: 'env-mismatch', ...base, message: 'Protected environment structure was removed or altered: expected ' + raw + ' to be preserved exactly.' };
    case 'path': return { kind: 'missing-token', ...base, message: 'Protected file path/command was not preserved: ' + raw + '.' };
    case 'url': return { kind: 'missing-token', ...base, message: 'Protected URL was not preserved: ' + raw + '.' };
    case 'verbatim': return { kind: 'missing-token', ...base, message: 'Protected verbatim block was not preserved: ' + raw + '.' };
    case 'comment': return { kind: 'missing-token', ...base, message: 'Protected comment was not preserved: ' + raw + '.' };
    case 'escape': return { kind: 'missing-token', ...base, message: 'Protected escape sequence was not preserved: ' + raw + '.' };
    case 'macro': return { kind: 'missing-token', ...base, message: 'Protected custom macro was not preserved: ' + raw + '.' };
    case 'structure': return { kind: 'missing-token', ...base, message: 'Protected structural/template content was not preserved: ' + raw + '.' };
    case 'command': return { kind: 'missing-token', ...base, message: 'Protected command was not preserved: ' + raw + '.' };
  }
}

function evaluateExtraToken(token: ProtectedToken, policy: ResolvedPolicy): ProtectedViolation | null {
  const name = commandNameOfToken(token);
  const raw = previewRaw(token.raw);
  const allow = policy.allowNewCommands;
  switch (token.kind) {
    case 'escape': return null;
    case 'math': return { kind: 'changed-math', after: token.raw, message: 'New math was introduced without authorization: ' + raw + '.' };
    case 'cite':
      if (allow.has('cite') || (!!name && allow.has(name))) return null;
      return { kind: 'changed-citation', after: token.raw, message: 'New or modified citation is not allowed: ' + raw + '.' };
    case 'ref':
      if (allow.has('ref') || (!!name && allow.has(name))) return null;
      return { kind: 'changed-ref', after: token.raw, message: 'New or modified cross-reference is not allowed: ' + raw + '.' };
    case 'label':
      if (allow.has('label') || (!!name && allow.has(name))) return null;
      return { kind: 'changed-label', after: token.raw, message: 'New or modified label is not allowed: ' + raw + '.' };
    case 'number': case 'percent':
      if (policy.allowNewNumbers) return null;
      return { kind: 'changed-number', after: token.raw, message: 'New number or percentage was introduced without authorization: ' + raw + '.' };
    case 'env': {
      const envName = envNameOfToken(token);
      if (envName === 'document') return { kind: 'forbidden-command', after: token.raw, message: 'Document boundary command is not allowed: ' + raw + '.' };
      return { kind: 'new-command', after: token.raw, message: 'New environment marker is not allowed: ' + raw + '.' };
    }
    case 'verbatim': return { kind: 'new-command', after: token.raw, message: 'New verbatim block is not allowed: ' + raw + '.' };
    case 'comment':
      if (allow.has('%')) return null;
      return { kind: 'new-command', after: token.raw, message: 'New LaTeX comment is not allowed: ' + raw + '.' };
    case 'command': {
      if (BENIGN_COMMANDS.has(name)) return null;
      if (!!name && allow.has(name)) return null;
      if (FORBIDDEN_COMMANDS.has(name)) return { kind: 'forbidden-command', after: token.raw, message: 'Forbidden command in protected writing: ' + raw + '.' };
      return { kind: 'new-command', after: token.raw, message: 'New command is not allowed: ' + raw + '.' };
    }
    case 'macro': {
      if (isAccentRaw(token.raw)) return null;
      if (!!name && allow.has(name)) return null;
      if (FORBIDDEN_COMMANDS.has(name)) return { kind: 'forbidden-command', after: token.raw, message: 'Forbidden command in protected writing: ' + raw + '.' };
      return { kind: 'new-command', after: token.raw, message: 'New custom command/macro is not allowed: ' + raw + '.' };
    }
    case 'structure': {
      if (!!name && allow.has(name)) return null;
      if (FORBIDDEN_COMMANDS.has(name)) return { kind: 'forbidden-command', after: token.raw, message: 'Forbidden structural/template command in protected writing: ' + raw + '.' };
      return { kind: 'new-command', after: token.raw, message: 'New structural command is not allowed: ' + raw + '.' };
    }
    case 'path': {
      if (FORBIDDEN_COMMANDS.has(name)) return { kind: 'forbidden-command', after: token.raw, message: 'Forbidden file/IO command in protected writing: ' + raw + '.' };
      if (!!name && allow.has(name)) return null;
      return { kind: 'new-command', after: token.raw, message: 'New file/path command is not allowed: ' + raw + '.' };
    }
    case 'url': {
      if (allow.has('url') || (!!name && allow.has(name))) return null;
      return { kind: 'new-command', after: token.raw, message: 'New URL is not allowed: ' + raw + '.' };
    }
  }
}

interface DiffResult {
  violations: ProtectedViolation[];
  notes: string[];
}

function diffTokens(originalTokens: ProtectedToken[], candidateTokens: ProtectedToken[], policy: ResolvedPolicy): DiffResult {
  const keyOf = (t: ProtectedToken): string => t.kind + '\u0000' + t.raw;
  const origCounts = new Map<string, number>();
  for (const t of originalTokens) origCounts.set(keyOf(t), (origCounts.get(keyOf(t)) ?? 0) + 1);
  const candCounts = new Map<string, number>();
  for (const t of candidateTokens) candCounts.set(keyOf(t), (candCounts.get(keyOf(t)) ?? 0) + 1);
  const missing: ProtectedToken[] = [];
  const seenOrig = new Map<string, number>();
  for (const t of originalTokens) {
    const key = keyOf(t);
    const n = (seenOrig.get(key) ?? 0) + 1;
    seenOrig.set(key, n);
    if (n > (candCounts.get(key) ?? 0)) missing.push(t);
  }
  const extras: ProtectedToken[] = [];
  const seenCand = new Map<string, number>();
  for (const t of candidateTokens) {
    const key = keyOf(t);
    const n = (seenCand.get(key) ?? 0) + 1;
    seenCand.set(key, n);
    if (n > (origCounts.get(key) ?? 0)) extras.push(t);
  }
  const violations: ProtectedViolation[] = [];
  const pending: ProtectedToken[] = [];
  const removed: ProtectedToken[] = [];
  for (const t of missing) {
    if (isRemovedCommandAllowed(t, policy)) removed.push(t);
    else if (isChangedCommandAllowed(t, policy.allowChangedCommands)) pending.push(t);
    else violations.push(missingTokenViolation(t));
  }
  const replaced: { before: ProtectedToken; after: ProtectedToken }[] = [];
  for (const t of extras) {
    const violation = evaluateExtraToken(t, policy);
    if (violation) { violations.push(violation); continue; }
    const group = replacementGroup(t);
    const idx = pending.findIndex((p) => replacementGroup(p) === group);
    if (idx >= 0) {
      const before = pending[idx];
      pending.splice(idx, 1);
      replaced.push({ before, after: t });
    }
  }
  for (const t of pending) violations.push(missingTokenViolation(t));
  const notes: string[] = [];
  if (removed.length) {
    notes.push('Compile-fix removed erroring command(s): ' + removed.map((t) => previewRaw(t.raw, 60)).join(', ') + '.');
  }
  if (replaced.length) {
    notes.push('Compile-fix updated protected element(s): ' + replaced.map((r) => previewRaw(r.before.raw, 40) + ' -> ' + previewRaw(r.after.raw, 40)).join(', ') + '.');
  }
  return { violations, notes };
}

function countHPlacements(text: string): number {
  const matches = text.match(/\[H!?\]/g);
  return matches ? matches.length : 0;
}

interface EvaluateResult {
  violations: ProtectedViolation[];
  notes: string[];
}

function evaluateProtection(
  originalText: string,
  suggestedText: string,
  originalResult: TokenizeResult,
  candidateResult: TokenizeResult,
  tokens: ProtectedToken[],
  policy: ResolvedPolicy,
): EvaluateResult {
  const violations: ProtectedViolation[] = [];
  for (const issue of originalResult.issues) {
    if (policy.allowUnbalancedBraceFix && issue.kind === 'unbalanced') continue;
    violations.push(issue);
  }
  for (const issue of candidateResult.issues) violations.push(issue);
  // [H] float placement is never allowed to be introduced.
  const beforeH = countHPlacements(originalText);
  const afterH = countHPlacements(suggestedText);
  for (let i = beforeH; i < afterH; i++) {
    violations.push({
      kind: 'forbidden-command',
      after: '[H]',
      message: "Float placement '[H]' is not allowed; use a template-approved placement instead.",
    });
  }
  const diff = diffTokens(tokens, candidateResult.tokens, policy);
  violations.push(...diff.violations);
  return { violations, notes: diff.notes };
}

function buildCheck(
  tokens: ProtectedToken[],
  violations: ProtectedViolation[],
  restoredText: string | undefined,
  notes: string[] = [],
): ProtectedContentCheck {
  const ok = violations.length === 0;
  const protectedKinds = uniqueKinds(tokens);
  let summary: string;
  if (ok) {
    summary = 'Protected content preserved (' + tokens.length + ' token' + (tokens.length === 1 ? '' : 's')
      + (protectedKinds.length ? ': ' + protectedKinds.join(', ') : '') + ').';
  } else {
    const kinds: string[] = [];
    for (const v of violations) if (!kinds.includes(v.kind)) kinds.push(v.kind);
    summary = 'Suggestion only (do not auto-apply): ' + violations.length + ' protected-content issue'
      + (violations.length === 1 ? '' : 's') + ' (' + kinds.join(', ') + ').';
  }
  if (notes.length) summary += ' ' + notes.join(' ');
  const check: ProtectedContentCheck = {
    ok,
    mode: ok ? 'protected' : 'suggestion',
    violations,
    tokens,
    protectedKinds,
    summary,
  };
  if (restoredText !== undefined) check.restoredText = restoredText;
  return check;
}

/**
 * Compare RAW original LaTeX with RAW suggested LaTeX (no placeholders needed).
 * Used for writing results, source-range validation and compile-fix review.
 */
export function checkProtectedContent(original: string, suggested: string, options: ProtectionCheckOptions = {}): ProtectedContentCheck {
  const policy = resolvePolicy(options);
  const originalResult = tokenizeForModel(original);
  const candidateResult = tokenizeForModel(suggested);
  const tokens = options.tokens ?? originalResult.tokens;
  const evaluated = evaluateProtection(original, suggested, originalResult, candidateResult, tokens, policy);
  return buildCheck(tokens, evaluated.violations, suggested, evaluated.notes);
}

/**
 * Validate placeholders in model output, restore protected LaTeX, then run the
 * protected-content check on the restored text. Semantic violations are also
 * reported (best effort) when placeholders are missing or malformed.
 */
export function checkAndRestore(
  original: string,
  modelOutput: string,
  tokens: ProtectedToken[],
  options: ProtectionCheckOptions = {},
): RestoreAndCheckResult {
  const policy = resolvePolicy(options);
  const scan = scanPlaceholders(modelOutput, tokens);
  const bestEffortText = buildBestEffortText(modelOutput, tokens);
  const originalResult = tokenizeForModel(original);
  const candidateResult = tokenizeForModel(bestEffortText, { flagReservedBrackets: false });
  const semantic = evaluateProtection(original, bestEffortText, originalResult, candidateResult, tokens, policy);
  const placeholderViolations = scan.violations.filter((v) => {
    if (v.kind !== 'missing-token' || !v.tokenId) return true;
    const token = tokens.find((t) => t.id === v.tokenId);
    if (!token) return true;
    const allowedReplacement = isChangedCommandAllowed(token, policy.allowChangedCommands) || isRemovedCommandAllowed(token, policy);
    if (!allowedReplacement) return true;
    return semantic.violations.some((sv) => sv.tokenId === token.id);
  });
  const placeholderOk = placeholderViolations.length === 0;
  const violations = [...placeholderViolations, ...semantic.violations];
  const restoredText = placeholderOk ? bestEffortText : undefined;
  return {
    check: buildCheck(tokens, violations, restoredText, semantic.notes),
    ...(restoredText !== undefined ? { restoredText } : {}),
    bestEffortText,
  };
}

/* ========================================================================== */
/* Deterministic signature, legend, prompt helpers                             */
/* ========================================================================== */

function fnv1a64Hex(value: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < value.length; i++) {
    hash ^= BigInt(value.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Deterministic summary of protected content; useful for equality diagnostics.
 * Arrays are sorted (duplicates preserved); `envSequence` keeps document order.
 */
export function protectedSignature(text: string): ProtectedSignature {
  const result = tokenizeForModel(text);
  const byKind = (kinds: ProtectedTokenKind[]): string[] =>
    result.tokens.filter((t) => kinds.includes(t.kind)).map((t) => t.raw).sort();
  const signature: ProtectedSignature = {
    math: byKind(['math']),
    citations: byKind(['cite']),
    refs: byKind(['ref']),
    labels: byKind(['label']),
    numbers: byKind(['number']),
    percents: byKind(['percent']),
    paths: byKind(['path']),
    environments: byKind(['env']),
    commands: byKind(['command', 'macro', 'structure', 'url']),
    macros: byKind(['macro']),
    structure: byKind(['structure']),
    urls: byKind(['url']),
    comments: byKind(['comment']),
    escapes: byKind(['escape']),
    verbatim: byKind(['verbatim']),
    envSequence: result.tokens.filter((t) => t.kind === 'env').map((t) => t.raw),
    balanced: result.issues.length === 0,
    digest: '',
  };
  const canonical = JSON.stringify({
    tokens: result.tokens.map((t) => [t.kind, t.raw]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)),
    issues: result.issues.map((i) => i.kind + ':' + i.message).sort(),
  });
  signature.digest = 'fnv1a64:' + fnv1a64Hex(canonical);
  return signature;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Human-readable legend mapping placeholders to their protected raw LaTeX.
 * Long blocks (preamble, verbatim, ...) are summarized instead of dumped.
 */
export function formatPlaceholderLegend(tokens: ProtectedToken[], options: { maxRawLength?: number; maxEntries?: number } = {}): string {
  const maxRawLength = options.maxRawLength ?? 72;
  const maxEntries = options.maxEntries ?? 80;
  const lines: string[] = [];
  for (const token of tokens.slice(0, maxEntries)) {
    const raw = oneLine(token.raw);
    if (raw.length <= maxRawLength) lines.push(token.placeholder + ' = ' + raw);
    else lines.push(token.placeholder + ' = [' + token.kind + ' block, ' + token.raw.length + ' chars: ' + raw.slice(0, maxRawLength) + '…]');
  }
  if (tokens.length > maxEntries) lines.push('… and ' + (tokens.length - maxEntries) + ' more protected placeholders.');
  return lines.join('\n');
}

/** Count of protected placeholders and their kinds, for prompt budgeting. */
export function protectionStats(tokens: ProtectedToken[]): { count: number; kinds: ProtectedTokenKind[] } {
  return { count: tokens.length, kinds: uniqueKinds(tokens) };
}

/** True when a token raw would be accepted as a new benign formatting command. */
export function isBenignCommandName(name: string): boolean {
  return BENIGN_COMMANDS.has(name.replace(/^\\/, ''));
}

/** True when a command name is forbidden in protected writing. */
export function isForbiddenCommandName(name: string): boolean {
  return FORBIDDEN_COMMANDS.has(name.replace(/^\\/, ''));
}
