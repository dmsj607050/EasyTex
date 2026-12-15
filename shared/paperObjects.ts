/**
 * EasyTex V0.3 — Paper Object Model (POM) parser.
 *
 * `parsePaperDocument` turns project source files into a deterministic, source-
 * located model of the paper: floats, sections, paragraphs, equations, captions,
 * labels, references, include edges and the template profile.
 *
 * Design notes:
 * - Parsing uses the MIT-licensed `latex-utensils` PEG parser for the AST and
 *   exact source locations. We never regex-parse LaTeX structure; string
 *   scanning is only used on exact AST slices (caption argument content, wide
 *   option entries, tabular descriptors).
 * - The parser is synchronous and pure: it performs no I/O and only reads the
 *   supplied `files`. `parsedAt` is the single clock-dependent field.
 * - Unparseable files are degraded safely: a warning is recorded and no objects
 *   or ranges are guessed from them.
 * - `parsePaperDocument` is the only entry point in this file that imports
 *   `latex-utensils`. Pure template helpers live in `shared/templateProfile.ts`
 *   and layout patching lives in `shared/layoutPatches.ts` (browser-safe).
 */
import { latexParser } from 'latex-utensils';
import type {
  Confidence,
  FloatEditCapability,
  PaperDocumentModel,
  ParsedCaption,
  ParsedEquation,
  ParsedFloatObject,
  ParsedLabel,
  ParsedParagraph,
  ParsedReference,
  ParsedSection,
  ParsedTabularSummary,
  PaperIncludeEdge,
  SourceRange,
  TemplateProfile,
} from './visualContracts';
import {
  TEMPLATE_FILE_NAME,
  createDefaultTemplateProfile,
  parseTemplateProfileWithWarnings,
} from './templateProfile';

export {
  DEFAULT_ALLOWED_PLACEMENTS,
  DEFAULT_TEMPLATE_NAME,
  DEFAULT_TEMPLATE_NOTES,
  DEFAULT_TEMPLATE_PROFILE,
  TEMPLATE_FILE_NAME,
  createDefaultTemplateProfile,
  normalizeAllowedPlacementEntry,
  normalizePlacementForCompare,
  normalizePlacementTokens,
  normalizedAllowedPlacements,
  parseTemplateProfile,
  parseTemplateProfileWithWarnings,
} from './templateProfile';
export type { TemplateProfileParseResult } from './templateProfile';

/* ========================================================================== */
/* AST helpers                                                                */
/* ========================================================================== */

type AstNode = latexParser.Node;
type AstLocation = latexParser.Location;
type AnyEnvNode = latexParser.Environment | latexParser.MathEnv | latexParser.MathEnvAligned;
type FloatEnvName = 'figure' | 'figure*' | 'table' | 'table*';

function rawName(node: AstNode): string {
  const value = (node as unknown as { name?: unknown }).name;
  return typeof value === 'string' ? value : '';
}

function nodeArgs(node: AstNode): AstNode[] {
  const value = (node as unknown as { args?: unknown }).args;
  return Array.isArray(value) ? (value as AstNode[]) : [];
}

function nodeContent(node: AstNode): AstNode[] {
  const value = (node as unknown as { content?: unknown }).content;
  return Array.isArray(value) ? (value as AstNode[]) : [];
}

function nodeLocation(node: AstNode): AstLocation | undefined {
  const loc = (node as unknown as { location?: AstLocation }).location;
  if (!loc || !loc.start || !loc.end) return undefined;
  if (typeof loc.start.offset !== 'number' || typeof loc.end.offset !== 'number') return undefined;
  return loc;
}

function nodeLine(node: AstNode): number {
  const loc = nodeLocation(node);
  return loc ? loc.start.line : 0;
}

function isGroupArg(node: AstNode): node is latexParser.Group {
  return node.kind === 'arg.group';
}

function isOptionalArg(node: AstNode): node is latexParser.OptionalArg {
  return node.kind === 'arg.optional';
}

function isAnyEnv(node: AstNode): node is AnyEnvNode {
  return node.kind === 'env' || node.kind === 'env.math.align' || node.kind === 'env.math.aligned';
}

function isFloatEnvName(name: string): name is FloatEnvName {
  return name === 'figure' || name === 'figure*' || name === 'table' || name === 'table*';
}

const FLOAT_ENV_NAMES: ReadonlySet<string> = new Set(['figure', 'figure*', 'table', 'table*']);

const DISPLAY_MATH_ENV_NAMES: ReadonlySet<string> = new Set([
  'equation', 'equation*',
  'align', 'align*',
  'gather', 'gather*',
  'multline', 'multline*',
  'eqnarray', 'eqnarray*',
  'alignat', 'alignat*',
  'flalign', 'flalign*',
  'displaymath', 'displaymath*',
]);

const LIST_ENV_NAMES: ReadonlySet<string> = new Set([
  'itemize', 'itemize*',
  'enumerate', 'enumerate*',
  'description', 'list',
  'compactitem', 'compactenum', 'compactdesc',
  'asparaenum', 'inparaenum', 'inlinelist', 'tasks',
]);

/** Environments whose raw content is committed text (never parsed for objects). */
const SKIP_ENV_NAMES: ReadonlySet<string> = new Set([
  'verbatim', 'Verbatim', 'verbatim*',
  'lstlisting', 'lstlisting*',
  'minted', 'alltt', 'comment', 'filecontents', 'filecontents*',
]);

/** Environments that hold non-prose content: annotations are collected, paragraphs are not. */
const SKIP_TEXT_ENV_NAMES: ReadonlySet<string> = new Set([
  'tikzpicture', 'pgfpicture', 'picture', 'axis',
  'tabular', 'tabular*', 'tabularx', 'tabularx*', 'tabulary', 'longtable', 'longtable*', 'array',
  'thebibliography',
  'algorithm', 'algorithm*', 'algorithmic', 'algorithm2e',
]);

const TABULAR_ENV_NAMES: ReadonlySet<string> = new Set([
  'tabular', 'tabular*', 'tabularx', 'tabularx*', 'tabulary', 'longtable', 'longtable*', 'array',
]);

const SECTION_COMMANDS: Readonly<Record<string, { level: 1 | 2 | 3; type: 'section' | 'subsection' }>> = {
  section: { level: 1, type: 'section' },
  'section*': { level: 1, type: 'section' },
  subsection: { level: 2, type: 'subsection' },
  'subsection*': { level: 2, type: 'subsection' },
  subsubsection: { level: 3, type: 'subsection' },
  'subsubsection*': { level: 3, type: 'subsection' },
};

const DEF_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'newcommand', 'renewcommand', 'providecommand',
  'def', 'edef', 'gdef', 'xdef', 'let',
  'newenvironment', 'renewenvironment',
  'DeclareMathOperator', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand',
  'DeclareRobustCommand', 'newif', 'newlength', 'newcounter', 'newtheorem', 'newtoks',
  'makeatletter', 'makeatother',
]);

/** Declarations that end the current paragraph and are not paragraph text. */
const STRUCTURAL_SKIP_COMMANDS: ReadonlySet<string> = new Set([
  'maketitle', 'tableofcontents', 'listoffigures', 'listoftables', 'appendix',
  'bibliography', 'bibliographystyle', 'printbibliography',
  'newpage', 'clearpage', 'cleardoublepage', 'pagebreak', 'nopagebreak',
  'vspace', 'bigskip', 'medskip', 'smallskip', 'centering', 'raggedright', 'raggedleft',
  'documentclass', 'usepackage', 'title', 'author', 'date',
  'geometry', 'hypersetup', 'graphicspath', 'captionsetup',
  'setlength', 'addtolength', 'setcounter', 'addtocounter', 'pagestyle', 'thispagestyle', 'pagenumbering',
  'includeonly', 'makeatletter', 'makeatother',
]);

function baseCommandName(name: string): string {
  return name.endsWith('*') ? name.slice(0, -1) : name;
}

function isDefCommandName(name: string): boolean {
  return DEF_COMMAND_NAMES.has(baseCommandName(name));
}

function isSkipEnvName(name: string): boolean {
  return SKIP_ENV_NAMES.has(name);
}

const REFERENCE_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar', 'nocite',
  'pageref', 'nameref', 'vref', 'Vref', 'cpageref', 'Cpageref', 'Cref', 'cref', 'autoref', 'eqref', 'ref',
]);

function isReferenceCommandName(name: string): boolean {
  return REFERENCE_COMMAND_NAMES.has(baseCommandName(name));
}

const FLOAT_TABULAR_RULE_NOISE: ReadonlySet<string> = new Set([
  'toprule', 'midrule', 'bottomrule', 'hline',
  'cline', 'cmidrule', 'hhline', 'addlinespace', 'specialrule', 'morecmidrules',
  'rowcolor', 'cellcolor', 'color', 'noalign',
]);

const FLOAT_TABULAR_SPACING_COMMANDS: ReadonlySet<string> = new Set([
  'vspace', 'hspace', 'smallskip', 'medskip', 'bigskip', 'rule',
  'newpage', 'clearpage', 'pagebreak', 'nopagebreak', 'par',
  'centering', 'raggedright', 'raggedleft', 'hfill', 'vfill',
  'phantom', 'hphantom', 'vphantom', 'caption',
]);

const FLOAT_TABULAR_COMPLEX_COMMANDS: Readonly<Record<string, string>> = {
  multicolumn: 'multicolumn: multi-column cell',
  multirow: 'multirow: multi-row cell',
  makecell: 'nested environment: makecell',
  shortstack: 'nested environment: shortstack',
  parbox: 'nested environment: parbox',
  textcolor: 'unsupported color command: \\textcolor',
  rotatebox: 'cell macro: \\rotatebox',
  resizebox: 'cell macro: \\resizebox',
  scalebox: 'cell macro: \\scalebox',
  substack: 'cell macro: \\substack',
};

const TABULAR_RULE_COMPLEX_REASONS: Readonly<Record<string, string>> = {
  cline: 'unsupported rule: \\cline',
  cmidrule: 'unsupported rule: \\cmidrule',
  hhline: 'unsupported rule: \\hhline',
  addlinespace: 'unsupported rule: \\addlinespace',
  specialrule: 'unsupported rule: \\specialrule',
  morecmidrules: 'unsupported rule: \\morecmidrules',
  rowcolor: 'unsupported color command: \\rowcolor',
  cellcolor: 'unsupported color command: \\cellcolor',
  color: 'unsupported color command: \\color',
  noalign: 'unsupported command: \\noalign',
};

const ALLOWED_DATA_CELL_ESCAPES: ReadonlySet<string> = new Set([
  '%', '&', '_', '#', '$', '{', '}', ' ', '~', '^',
  'textbackslash', 'textasciitilde', 'textasciicircum',
]);

/* ========================================================================== */
/* Plain-text conversion (best-effort, used for captions, titles, previews)   */
/* ========================================================================== */

const TEXT_SYMBOLS: Readonly<Record<string, string>> = {
  '%': '%', '&': '&', '_': '_', '#': '#', '$': '$', '{': '{', '}': '}',
  ' ': ' ', ',': ' ', ';': ' ', ':': ' ', '!': '', '~': ' ', '\\': ' ',
  textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textunderscore: '_',
  textbar: '|', textless: '<', textgreater: '>', textquotesingle: "'", textquotedbl: '"',
  textendash: '–', textemdash: '—', ldots: '…', dots: '…', textellipsis: '…',
  LaTeX: 'LaTeX', TeX: 'TeX', copyright: '©', S: '§', P: '¶', dag: '†', ddag: '‡',
  euro: '€', pounds: '£', textregistered: '®', texttrademark: '™', textdegree: '°',
  textbullet: '•', textperiodcentered: '·', textvisiblespace: ' ',
  quad: ' ', qquad: ' ', enspace: ' ', thinspace: ' ', hfill: '', vfill: '',
  relax: '', protect: '', xspace: '', noindent: '', indent: '',
};

const MATH_SYMBOLS: Readonly<Record<string, string>> = {
  '%': '%', '&': '&', '_': '_', '#': '#', '$': '$', '{': '{', '}': '}',
  pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', ast: '∗', star: '⋆',
  uparrow: '↑', downarrow: '↓', rightarrow: '→', leftarrow: '←', to: '→', gets: '←',
  leftrightarrow: '↔', Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', sim: '∼', simeq: '≃',
  propto: '∝', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩',
  infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮', ddots: '⋱',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν',
  xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ',
  chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ',
  Psi: 'Ψ', Omega: 'Ω',
  top: '⊤', bot: '⊥', perp: '⊥', odot: '⊙', oplus: '⊕', otimes: '⊗', circ: '∘',
  quad: ' ', qquad: ' ', ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', '~': ' ', '\\': ' ',
  left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', bigl: '', bigr: '', Bigl: '', Bigr: '',
  displaystyle: '', textstyle: '', scriptstyle: '', limits: '', nolimits: '',
};

const OMIT_TEXT_COMMANDS: ReadonlySet<string> = new Set([
  'label', 'ref', 'eqref', 'autoref', 'cref', 'Cref', 'pageref', 'nameref', 'vref', 'Vref', 'cpageref', 'Cpageref',
  'cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar', 'nocite',
  'includegraphics', 'vspace', 'hspace', 'bibliography', 'bibliographystyle', 'documentclass', 'usepackage',
  'geometry', 'hypersetup', 'graphicspath', 'captionsetup', 'setlength', 'addtolength', 'setcounter', 'addtocounter',
  'pagestyle', 'thispagestyle', 'pagenumbering', 'maketitle', 'tableofcontents', 'listoffigures', 'listoftables',
  'appendix', 'newpage', 'clearpage', 'cleardoublepage', 'pagebreak', 'nopagebreak', 'centering', 'raggedright',
  'raggedleft', 'footnotemark', 'index', 'printbibliography', 'includeonly', 'title', 'author', 'date', 'thanks',
  'item', 'noindent', 'indent', 'vfill', 'hfill', 'newline', 'linebreak', 'pagebreak', 'nolinebreak',
  'includegraphics*',
]);

function plainCommand(node: AstNode): string {
  const name = rawName(node);
  const base = baseCommandName(name);
  if (OMIT_TEXT_COMMANDS.has(name) || OMIT_TEXT_COMMANDS.has(base)) return '';
  if (name in TEXT_SYMBOLS) return TEXT_SYMBOLS[name];
  if (base in TEXT_SYMBOLS) return TEXT_SYMBOLS[base];
  const args = nodeArgs(node);
  const groups = args.filter(isGroupArg);
  if (base === 'frac') {
    return groups.length >= 2 ? plainNodes(nodeContent(groups[0])) + '/' + plainNodes(nodeContent(groups[1])) : groups.map((g) => plainNodes(nodeContent(g))).join('');
  }
  if (base === 'sqrt') return groups.map((g) => plainNodes(nodeContent(g))).join('');
  if (base === 'textcolor' || base === 'colorbox') {
    const last = groups[groups.length - 1];
    return last ? plainNodes(nodeContent(last)) : '';
  }
  if (base === 'multicolumn' || base === 'multirow') {
    const last = groups[groups.length - 1];
    return last ? plainNodes(nodeContent(last)) : '';
  }
  if (groups.length > 0) return groups.map((g) => plainNodes(nodeContent(g))).join('');
  return '';
}

function plainMathCommand(node: AstNode): string {
  const name = rawName(node);
  const base = baseCommandName(name);
  if (name in MATH_SYMBOLS) return MATH_SYMBOLS[name];
  if (base in MATH_SYMBOLS) return MATH_SYMBOLS[base];
  const args = nodeArgs(node);
  const groups = args.filter(isGroupArg);
  if (base === 'frac') {
    return groups.length >= 2 ? plainMathNodes(nodeContent(groups[0])) + '/' + plainMathNodes(nodeContent(groups[1])) : '';
  }
  if (base === 'sqrt') return groups.map((g) => plainMathNodes(nodeContent(g))).join('');
  if (groups.length > 0) return groups.map((g) => plainMathNodes(nodeContent(g))).join('');
  return '';
}

function plainMathNode(node: AstNode): string {
  switch (node.kind) {
    case 'math.character':
      return node.content;
    case 'space':
    case 'softbreak':
    case 'parbreak':
    case 'alignmentTab':
      return ' ';
    case 'text.string':
      return node.content;
    case 'arg.group':
    case 'arg.optional':
      return plainMathNodes(node.content);
    case 'inlineMath':
    case 'displayMath':
    case 'math.matching_delimiters':
    case 'math.math_delimiters':
      return plainMathNodes(node.content);
    case 'superscript':
    case 'subscript':
      return node.arg ? plainMathNode(node.arg) : '';
    case 'command.label':
      return '';
    case 'command.text':
      return plainNodes([node.arg]);
    case 'command':
      return plainMathCommand(node);
    default:
      return '';
  }
}

function plainMathNodes(nodes: AstNode[]): string {
  let out = '';
  for (const node of nodes) out += plainMathNode(node);
  return out;
}

function plainNode(node: AstNode): string {
  switch (node.kind) {
    case 'text.string':
      return node.content.replace(/---/g, '—').replace(/--/g, '–');
    case 'space':
    case 'softbreak':
    case 'parbreak':
    case 'activeCharacter':
    case 'alignmentTab':
      return ' ';
    case 'linebreak':
      return ' ';
    case 'inlineMath':
    case 'displayMath':
      return plainMathNodes(node.content);
    case 'math.character':
      return node.content;
    case 'math.matching_delimiters':
    case 'math.math_delimiters':
      return plainMathNodes(node.content);
    case 'superscript':
    case 'subscript':
      return node.arg ? plainNode(node.arg) : '';
    case 'arg.group':
    case 'arg.optional':
      return plainNodes(node.content);
    case 'command.label':
      return '';
    case 'command.url':
      return node.url;
    case 'command.href':
      return plainNodes(node.content);
    case 'command.text':
      return plainNodes([node.arg]);
    case 'command.def':
      return '';
    case 'verb':
      return node.content;
    case 'env.verbatim':
    case 'env.minted':
    case 'env.lstlisting':
      return '';
    case 'env':
    case 'env.math.align':
    case 'env.math.aligned':
      return isSkipEnvName(node.name) ? '' : plainNodes(node.content);
    case 'command':
      return plainCommand(node);
    default:
      return '';
  }
}

function plainNodes(nodes: AstNode[]): string {
  let out = '';
  for (const node of nodes) out += plainNode(node);
  return out;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Best-effort plain-text rendering of a raw LaTeX fragment (caption, title,
 * label text). Math delimiters are stripped and common symbols are mapped;
 * references and citations are omitted because their numbers are not known here.
 */
export function plainLatexToText(raw: string): string {
  const source = String(raw ?? '');
  try {
    const ast = latexParser.parse(source);
    if (ast.kind !== 'ast.root') return '';
    return collapseWhitespace(plainNodes(ast.content));
  } catch {
    return collapseWhitespace(
      source
        .replace(/\\[a-zA-Z]+\*?/g, ' ')
        .replace(/[{}]/g, ' ')
        .replace(/\$/g, ' '),
    );
  }
}

/* ========================================================================== */
/* Source ranges and hashing                                                  */
/* ========================================================================== */

class LineIndex {
  readonly content: string;
  private readonly lineStarts: number[];

  constructor(content: string) {
    this.content = content;
    const starts = [0];
    for (let i = 0; i < content.length; i++) {
      if (content.charCodeAt(i) === 10) starts.push(i + 1);
    }
    this.lineStarts = starts;
  }

  point(offset: number): { offset: number; line: number; column: number } {
    const clamped = Math.max(0, Math.min(offset, this.content.length));
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= clamped) lo = mid;
      else hi = mid - 1;
    }
    return { offset: clamped, line: lo + 1, column: clamped - this.lineStarts[lo] + 1 };
  }

  range(file: string, start: number, end: number): SourceRange {
    const s = this.point(start);
    const e = this.point(end);
    return {
      file,
      start: s.offset,
      end: e.offset,
      startLine: s.line,
      startColumn: s.column,
      endLine: e.line,
      endColumn: e.column,
    };
  }
}

/** Deterministic 64-bit-ish content hash used as a per-file source version. */
export function computeSourceVersion(content: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

function normalizeFilePath(path: string): string {
  return String(path ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
}

function dirnameOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

function normalizePosixPath(path: string): string | null {
  const stack: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
}

function resolveIncludeTarget(
  target: string,
  fromFile: string,
  filesByPath: Map<string, string>,
  mainFile: string,
): string | null {
  const cleaned = target.trim().replace(/\\/g, '/').replace(/^["']|["']$/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return null;
  const order: string[] = [];
  const addVariants = (prefix: string, targetPath: string): void => {
    const joined = prefix ? prefix + '/' + targetPath : targetPath;
    const normalized = normalizePosixPath(joined);
    if (!normalized) return;
    if (/\.tex$/i.test(normalized)) {
      order.push(normalized);
    } else {
      order.push(normalized + '.tex');
      order.push(normalized);
    }
  };
  addVariants('', cleaned);
  const fromDir = dirnameOf(normalizeFilePath(fromFile));
  if (fromDir) addVariants(fromDir, cleaned);
  const mainDir = dirnameOf(normalizeFilePath(mainFile));
  if (mainDir && mainDir !== fromDir) addVariants(mainDir, cleaned);
  for (const candidate of order) {
    if (candidate === TEMPLATE_FILE_NAME) continue;
    if (!/\.tex$/i.test(candidate) && candidate.includes('.')) continue;
    if (filesByPath.has(candidate)) return candidate;
  }
  return null;
}

function rangeWithin(inner: SourceRange, outer: SourceRange): boolean {
  return inner.file === outer.file && inner.start >= outer.start && inner.end <= outer.end;
}

function hasUnescapedPercent(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '%') continue;
    let backslashes = 0;
    for (let j = i - 1; j >= 0 && raw[j] === '\\'; j--) backslashes += 1;
    if (backslashes % 2 === 0) return true;
  }
  return false;
}

/* ========================================================================== */
/* Generic AST search                                                        */
/* ========================================================================== */

function searchNodes(nodes: AstNode[], predicate: (node: AstNode) => boolean): AstNode[] {
  const hits: AstNode[] = [];
  const visit = (list: AstNode[]): void => {
    for (const node of list) {
      if (predicate(node)) hits.push(node);
      switch (node.kind) {
        case 'env':
        case 'env.math.align':
        case 'env.math.aligned': {
          if (FLOAT_ENV_NAMES.has(node.name)) continue; // never descend into nested floats
          if (isSkipEnvName(node.name)) continue;
          visit(node.content);
          continue;
        }
        case 'command': {
          if (isDefCommandName(node.name)) continue;
          visit(node.args as AstNode[]);
          continue;
        }
        case 'command.href': {
          if (node.arg) visit([node.arg]);
          visit(node.content);
          continue;
        }
        case 'command.text': {
          visit([node.arg]);
          continue;
        }
        case 'command.def':
        case 'command.label':
        case 'command.url':
        case 'env.verbatim':
        case 'env.minted':
        case 'env.lstlisting':
        case 'verb':
          continue;
        case 'arg.group':
        case 'arg.optional':
          visit(node.content);
          continue;
        case 'inlineMath':
        case 'displayMath':
        case 'math.matching_delimiters':
        case 'math.math_delimiters':
          visit(node.content);
          continue;
        case 'superscript':
        case 'subscript':
          if (node.arg) visit([node.arg]);
          continue;
        default:
          continue;
      }
    }
  };
  visit(nodes);
  return hits;
}

function firstGroupInner(node: AstNode, content: string): string {
  const group = nodeArgs(node).find(isGroupArg);
  const loc = group ? nodeLocation(group) : undefined;
  if (!loc) return '';
  return content.slice(loc.start.offset + 1, loc.end.offset - 1);
}

/* ========================================================================== */
/* Parser                                                                     */
/* ========================================================================== */

export interface PaperDocumentInput {
  projectId: string;
  mainFile: string;
  fingerprint: string;
  files: { path: string; content: string }[];
}

interface ParagraphDraft {
  file: string;
  nodes: AstNode[];
  firstStart: number;
  lastEnd: number;
  sectionId?: string;
}

interface AnnotationOptions {
  attachSectionId?: string;
}

interface WidthEntry {
  raw: string;
  value: string;
  range: SourceRange;
}

class PaperParser {
  private readonly projectId: string;
  private readonly mainFile: string;
  private readonly fingerprint: string;
  private readonly filesByPath: Map<string, string>;
  private readonly template: TemplateProfile;
  private readonly templateWarnings: string[];
  private readonly indexes = new Map<string, LineIndex>();
  private readonly astCache = new Map<string, { body: AstNode[] | null }>();
  private readonly warnings: string[] = [];
  private readonly includes: PaperIncludeEdge[] = [];
  private readonly objects: ParsedFloatObject[] = [];
  private readonly sections: ParsedSection[] = [];
  private readonly paragraphs: ParsedParagraph[] = [];
  private readonly equations: ParsedEquation[] = [];
  private readonly captions: ParsedCaption[] = [];
  private readonly labels: ParsedLabel[] = [];
  private readonly references: ParsedReference[] = [];
  private readonly fileOrder: string[] = [];
  private readonly expanded = new Set<string>();
  private readonly stack: string[] = [];
  private readonly sectionHints = new WeakMap<object, string | undefined>();
  private readonly refCounts = new Map<string, number>();
  private readonly floatIdCounts = new Map<string, number>();
  private readonly sectionStack: ParsedSection[] = [];
  private readonly draftRef: { current: ParagraphDraft | null } = { current: null };
  private mainPath: string | null = null;
  private sectionOrdinal = 0;
  private paragraphOrdinal = 0;
  private equationOrdinal = 0;
  private readonly floatOrdinals: Record<'figure' | 'table', number> = { figure: 0, table: 0 };
  private currentSectionId: string | undefined;
  private sectionOpen = false;

  constructor(
    projectId: string,
    mainFile: string,
    fingerprint: string,
    files: { path: string; content: string }[],
    template: TemplateProfile,
    templateWarnings: string[],
  ) {
    this.projectId = projectId;
    this.mainFile = mainFile;
    this.fingerprint = fingerprint;
    this.template = template;
    this.templateWarnings = templateWarnings;
    this.filesByPath = new Map();
    for (const file of files) {
      const path = normalizeFilePath(file.path);
      if (!path) continue;
      this.filesByPath.set(path, typeof file.content === 'string' ? file.content : '');
    }
  }

  run(): PaperDocumentModel {
    this.warnings.push(...this.templateWarnings);
    const mainPath = this.resolveMainPath();
    this.mainPath = mainPath;
    if (!mainPath) {
      this.warnings.push('Main file "' + this.mainFile + '" was not found in the project files; no paper objects were parsed.');
    } else {
      const body = this.loadBody(mainPath, true);
      if (body) {
        this.expanded.add(mainPath);
        this.stack.push(mainPath);
        this.walkBody(body, mainPath, false);
        this.stack.pop();
      }
    }
    this.finalize();
    return this.buildModel();
  }

  private resolveMainPath(): string | null {
    const normalized = normalizeFilePath(this.mainFile);
    if (this.filesByPath.has(normalized)) return normalized;
    if (!/\.tex$/i.test(normalized)) {
      const withExt = normalized + '.tex';
      if (this.filesByPath.has(withExt)) return withExt;
    }
    return null;
  }

  private sourceOf(file: string): string {
    return this.filesByPath.get(file) ?? '';
  }

  private indexOf(file: string): LineIndex {
    let index = this.indexes.get(file);
    if (!index) {
      index = new LineIndex(this.sourceOf(file));
      this.indexes.set(file, index);
    }
    return index;
  }

  private rangeOf(file: string, start: number, end: number): SourceRange {
    return this.indexOf(file).range(file, start, end);
  }

  private rangeOfNode(file: string, node: AstNode): SourceRange | null {
    const loc = nodeLocation(node);
    if (!loc) return null;
    return this.rangeOf(file, loc.start.offset, loc.end.offset);
  }

  private loadBody(path: string, isMain: boolean): AstNode[] | null {
    const cached = this.astCache.get(path);
    if (cached) return cached.body;
    const content = this.sourceOf(path);
    this.indexOf(path);
    if (!this.fileOrder.includes(path)) this.fileOrder.push(path);
    try {
      const ast = latexParser.parse(content, {
        enableComment: true,
        enableMathCharacterLocation: true,
        timeout: 15000,
      });
      if (ast.kind !== 'ast.root') {
        this.warnings.push('Parser returned only a preamble for ' + path + '; no objects were extracted from it.');
        this.astCache.set(path, { body: null });
        return null;
      }
      const rootNodes = ast.content;
      const documentEnv = rootNodes.find((node): node is AnyEnvNode => isAnyEnv(node) && node.name === 'document');
      let body: AstNode[] | null;
      if (documentEnv) {
        body = nodeContent(documentEnv);
      } else {
        const strayBeginDocument = rootNodes.some(
          (node) => node.kind === 'command' && rawName(node) === 'begin' && firstGroupInner(node, content).trim() === 'document',
        );
        if (strayBeginDocument) {
          this.warnings.push(
            path + ': found \\begin{document} without a matching \\end{document}; the file is malformed and no objects were extracted from it.',
          );
          body = null;
        } else {
          if (isMain) {
            this.warnings.push(path + ': no \\begin{document} environment found; parsing top-level content as the document body.');
          }
          body = rootNodes;
        }
      }
      this.astCache.set(path, { body });
      return body;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.warnings.push('Failed to parse ' + path + ': ' + message.split('\n')[0] + '; no objects were extracted from this file.');
      this.astCache.set(path, { body: null });
      return null;
    }
  }

  /* ------------------------------ Body walker ------------------------------ */

  private walkBody(nodes: AstNode[], file: string, inList: boolean): void {
    let i = 0;
    while (i < nodes.length) {
      const node = nodes[i];
      const location = nodeLocation(node);

      if (node.kind === 'command' && rawName(node) === 'iffalse') {
        const skipTo = this.findIffalseEnd(nodes, i);
        if (skipTo !== -1) {
          if (!inList) this.flushParagraph();
          i = skipTo + 1;
          continue;
        }
      }

      if (node.kind === 'command') {
        const name = rawName(node);
        if (SECTION_COMMANDS[name]) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          this.handleSection(node, file, name);
          i += 1;
          continue;
        }
        if (name === 'input' || name === 'include') {
          if (!inList) this.flushParagraph();
          this.handleInclude(node, file, inList);
          i += 1;
          continue;
        }
        if (name === 'caption' || name === 'caption*') {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          this.collectAnnotationsFromNode(node, file);
          i += 1;
          continue;
        }
        if (isDefCommandName(name)) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          i += 1;
          continue;
        }
        if (STRUCTURAL_SKIP_COMMANDS.has(name)) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          i += 1;
          continue;
        }
        if (name === 'par') {
          if (!inList) this.flushParagraph();
          i += 1;
          continue;
        }
        if (name === 'item') {
          this.collectAnnotationsFromNode(node, file);
          if (!inList) this.addParagraphNode(node, file);
          i += 1;
          continue;
        }
        if (name === 'begin' || name === 'end') {
          const envArg = firstGroupInner(node, this.sourceOf(file)).trim();
          if (name === 'begin' && envArg) {
            // The parser falls back to literal \begin/\end commands when an environment is
            // unclosed. Never guess objects from the malformed block: skip it through its
            // matching \end{...} (or up to the next section) and record a warning.
            let skipTo = -1;
            let j = i + 1;
            while (j < nodes.length) {
              const current = nodes[j];
              if (current.kind === 'command') {
                const currentName = rawName(current);
                if (currentName === 'end' && firstGroupInner(current, this.sourceOf(file)).trim() === envArg) {
                  skipTo = j;
                  break;
                }
                if (SECTION_COMMANDS[currentName]) break;
              }
              if (current.kind === 'displayMath') break;
              j += 1;
            }
            this.warnings.push(
              'Unmatched \\begin{' + envArg + '} in ' + file + ':' + (location ? location.start.line : 0) +
                (skipTo !== -1
                  ? '; skipped the unclosed block through its \\end{' + envArg + '} (no objects were guessed from it).'
                  : '; skipped the unclosed block to the next section (no objects were guessed from it).'),
            );
            if (!inList) this.flushParagraph();
            this.sectionOpen = false;
            i = skipTo !== -1 ? skipTo + 1 : j;
            continue;
          }
          if (envArg) {
            this.warnings.push('Unmatched \\' + name + '{' + envArg + '} in ' + file + ':' + (location ? location.start.line : 0) + '; skipped.');
          }
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          i += 1;
          continue;
        }
        this.collectAnnotationsFromNode(node, file);
        if (!inList) this.addParagraphNode(node, file);
        i += 1;
        continue;
      }

      if (node.kind === 'command.label') {
        if (node.name === 'label') {
          const attach = this.sectionOpen && this.currentSectionId ? this.currentSectionId : undefined;
          this.collectAnnotationsFromNode(node, file, { attachSectionId: attach });
          if (!attach && !inList) this.addParagraphNode(node, file);
        } else {
          this.collectAnnotationsFromNode(node, file);
          if (!inList) this.addParagraphNode(node, file);
        }
        i += 1;
        continue;
      }

      if (node.kind === 'displayMath' || (isAnyEnv(node) && DISPLAY_MATH_ENV_NAMES.has(node.name))) {
        if (!inList) this.flushParagraph();
        this.sectionOpen = false;
        this.handleEquation(node, file);
        i += 1;
        continue;
      }

      if (isAnyEnv(node)) {
        const envName = node.name;
        if (isFloatEnvName(envName)) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          this.handleFloat(node, file, envName);
          i += 1;
          continue;
        }
        if (isSkipEnvName(envName)) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          i += 1;
          continue;
        }
        if (LIST_ENV_NAMES.has(envName)) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          this.walkBody(nodeContent(node), file, true);
          i += 1;
          continue;
        }
        if (SKIP_TEXT_ENV_NAMES.has(envName) || TABULAR_ENV_NAMES.has(envName)) {
          if (!inList) this.flushParagraph();
          this.sectionOpen = false;
          this.walkBody(nodeContent(node), file, true);
          i += 1;
          continue;
        }
        if (!inList) this.flushParagraph();
        this.walkBody(nodeContent(node), file, inList);
        i += 1;
        continue;
      }

      if (node.kind === 'env.verbatim' || node.kind === 'env.minted' || node.kind === 'env.lstlisting' || node.kind === 'verb') {
        if (!inList) this.flushParagraph();
        this.sectionOpen = false;
        i += 1;
        continue;
      }

      if (node.kind === 'parbreak') {
        if (!inList) this.flushParagraph();
        i += 1;
        continue;
      }

      if (
        node.kind === 'arg.group' ||
        node.kind === 'arg.optional' ||
        node.kind === 'inlineMath' ||
        node.kind === 'superscript' ||
        node.kind === 'subscript' ||
        node.kind === 'math.matching_delimiters' ||
        node.kind === 'math.math_delimiters' ||
        node.kind === 'command.href' ||
        node.kind === 'command.text'
      ) {
        this.collectAnnotationsFromNode(node, file);
      }
      if (!inList) this.addParagraphNode(node, file);
      i += 1;
    }
    if (!inList) this.flushParagraph();
  }

  private findIffalseEnd(nodes: AstNode[], startIndex: number): number {
    let depth = 0;
    for (let i = startIndex + 1; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.kind !== 'command') continue;
      const name = rawName(node);
      if (
        name === 'iffalse' || name === 'iftrue' || name === 'ifdefined' || name === 'ifx' ||
        name === 'ifnum' || name === 'ifdim' || name === 'ifmmode' || name === 'ifcase' ||
        name === 'ifcat' || name === 'ifodd' || name === 'ifvmode' || name === 'ifhmode' ||
        name === 'ifinner' || name === 'ifvoid' || name === 'ifeof' || name === 'ifcsname' ||
        name === 'ifpackageloaded' || name === 'ifclassloaded'
      ) {
        depth += 1;
      } else if (name === 'else' && depth === 0) {
        return -1;
      } else if (name === 'fi') {
        if (depth === 0) return i;
        depth -= 1;
      }
    }
    return -1;
  }

  /* ------------------------------- Sections -------------------------------- */

  private handleSection(node: AstNode, file: string, name: string): void {
    const spec = SECTION_COMMANDS[name];
    const range = this.rangeOfNode(file, node);
    if (!spec || !range) return;
    const groups = nodeArgs(node).filter(isGroupArg);
    const group = groups[groups.length - 1];
    const groupLoc = group ? nodeLocation(group) : undefined;
    if (!group || !groupLoc) {
      this.warnings.push('\\' + name + ' without a braced title in ' + file + ':' + range.startLine + '; skipped.');
      return;
    }
    const titleRange = this.rangeOf(file, groupLoc.start.offset + 1, groupLoc.end.offset - 1);
    const title = collapseWhitespace(plainNodes(nodeContent(group)));
    while (this.sectionStack.length > 0 && this.sectionStack[this.sectionStack.length - 1].level >= spec.level) {
      this.sectionStack.pop();
    }
    const parent = this.sectionStack[this.sectionStack.length - 1];
    const ordinal = ++this.sectionOrdinal;
    const section: ParsedSection = {
      id: 'sec:' + file + '#' + ordinal,
      type: spec.type,
      projectId: this.projectId,
      file,
      range,
      titleRange,
      sourceVersion: this.fingerprint,
      title,
      level: spec.level,
      ordinal,
      confidence: title ? 'high' : 'medium',
    };
    if (parent) section.parentId = parent.id;
    if (!title) {
      this.warnings.push('Empty section title in ' + file + ':' + range.startLine + '.');
    }
    this.sections.push(section);
    this.sectionStack.push(section);
    this.currentSectionId = section.id;
    this.collectAnnotationsFromNode(node, file);
    this.sectionOpen = true;
  }

  /* ------------------------------ Equations -------------------------------- */

  private handleEquation(node: AstNode, file: string): void {
    const range = this.rangeOfNode(file, node);
    if (!range) return;
    const envName = node.kind === 'displayMath' ? 'displaymath' : rawName(node);
    const raw = this.sourceOf(file).slice(range.start, range.end);
    const ordinal = ++this.equationOrdinal;
    const equation: ParsedEquation = {
      id: 'eq:' + file + '#' + ordinal,
      type: 'equation',
      projectId: this.projectId,
      file,
      range,
      sourceVersion: this.fingerprint,
      raw,
      envName,
      confidence: 'high',
    };
    this.equations.push(equation);
    this.collectAnnotationsFromNode(node, file);
  }

  /* -------------------------------- Floats --------------------------------- */

  private handleFloat(env: AnyEnvNode, file: string, envName: FloatEnvName): void {
    const range = this.rangeOfNode(file, env);
    if (!range) return;
    const content = this.sourceOf(file);
    const raw = content.slice(range.start, range.end);
    const type: 'figure' | 'table' = envName.startsWith('figure') ? 'figure' : 'table';
    const columns: 'single' | 'double' = envName.endsWith('*') ? 'double' : 'single';
    const ordinal = ++this.floatOrdinals[type];
    const envContent = nodeContent(env);
    const warnings: string[] = [];
    let penalty = 0;

    // Annotations inside the float (captions, labels, references) in document order.
    const labelStart = this.labels.length;
    const captionStart = this.captions.length;
    this.collectAnnotationsFromNode(env, file);
    const addedLabels = this.labels.slice(labelStart).filter((label) => rangeWithin(label.range, range));
    const addedCaptions = this.captions.slice(captionStart).filter((caption) => rangeWithin(caption.range, range));

    // Placement optional argument.
    const placementArg = nodeArgs(env).find(isOptionalArg);
    let placement = '';
    let placementRaw: string | null = null;
    let placementRange: SourceRange | undefined;
    if (placementArg) {
      const pLoc = nodeLocation(placementArg);
      if (pLoc) {
        placementRaw = content.slice(pLoc.start.offset, pLoc.end.offset);
        placement = placementRaw.slice(1, -1).trim();
        placementRange = this.rangeOf(file, pLoc.start.offset, pLoc.end.offset);
      }
    }
    if (placement.includes('H')) {
      warnings.push('[H] placement is not generated by EasyTex; consider replacing it with a standard placement token');
    }

    // Caption.
    const captionNodes = searchNodes(envContent, (node) => node.kind === 'command' && (rawName(node) === 'caption' || rawName(node) === 'caption*'));
    const captionNode = captionNodes[0];
    const caption: ParsedCaption | null = addedCaptions[0] ?? null;
    if (captionNode && !caption) {
      warnings.push('caption command could not be parsed (missing braced argument); edit the caption in source');
      penalty += 1;
    } else if (!captionNode && !caption) {
      warnings.push('missing \\caption');
      penalty += 1;
    } else if (caption && caption.text.trim() === '') {
      warnings.push('caption text is empty');
      penalty += 1;
    }

    // Label.
    const label: ParsedLabel | null = addedLabels[0] ?? null;
    if (addedLabels.length > 1) {
      warnings.push('multiple \\label commands inside ' + envName + '; using "' + addedLabels[0].name + '" for the object id');
      penalty += 1;
    } else if (!label) {
      warnings.push('missing \\label');
      penalty += 1;
    }

    // Centering.
    const centeringHits = searchNodes(envContent, (node) => node.kind === 'command' && rawName(node) === 'centering');
    const centering = centeringHits.length > 0;
    let centeringRange: SourceRange | undefined;
    if (centering) {
      const cRange = this.rangeOfNode(file, centeringHits[0]);
      if (cRange) centeringRange = cRange;
      if (centeringHits.length > 1) {
        warnings.push('multiple \\centering commands; only the first is managed');
        penalty += 1;
      }
    }

    // Figure image + width expression.
    let image: ParsedFloatObject['image'];
    let widthExpression: ParsedFloatObject['widthExpression'];
    let includegraphicsCount = 0;
    if (type === 'figure') {
      const graphicsHits = searchNodes(
        envContent,
        (node) => node.kind === 'command' && (rawName(node) === 'includegraphics' || rawName(node) === 'includegraphics*'),
      );
      includegraphicsCount = graphicsHits.length;
      if (includegraphicsCount === 0) {
        warnings.push('no \\includegraphics command found; width editing disabled — edit in source');
        penalty += 1;
      } else {
        const graphicsNode = graphicsHits[0];
        const graphicsLoc = nodeLocation(graphicsNode);
        const graphicsArgs = nodeArgs(graphicsNode);
        const pathGroup = graphicsArgs.find(isGroupArg);
        const optionsArg = graphicsArgs.find(isOptionalArg);
        const pathLoc = pathGroup ? nodeLocation(pathGroup) : undefined;
        if (graphicsLoc && pathLoc) {
          const pathRaw = content.slice(pathLoc.start.offset + 1, pathLoc.end.offset - 1).trim();
          const optionsLoc = optionsArg ? nodeLocation(optionsArg) : undefined;
          const options = optionsLoc ? content.slice(optionsLoc.start.offset + 1, optionsLoc.end.offset - 1) : undefined;
          image = {
            path: pathRaw,
            raw: content.slice(graphicsLoc.start.offset, graphicsLoc.end.offset),
            range: this.rangeOf(file, graphicsLoc.start.offset, graphicsLoc.end.offset),
          };
          if (options !== undefined) image.options = options;
          if (!pathRaw) {
            warnings.push('\\includegraphics has an empty path');
            penalty += 1;
          }
          if (optionsLoc) {
            const widthResult = this.extractWidthOption(options ?? '', optionsLoc.start.offset + 1, file);
            if (widthResult.entry) widthExpression = widthResult.entry;
            if (widthResult.warning) warnings.push(widthResult.warning);
            if (widthResult.entry && widthResult.entry.value === '') {
              warnings.push('empty width expression in \\includegraphics options');
              penalty += 1;
            }
          }
        } else {
          warnings.push('\\includegraphics command is malformed (missing path argument)');
          penalty += 1;
        }
        if (includegraphicsCount > 1) {
          warnings.push('multiple \\includegraphics commands (' + includegraphicsCount + '); width editing disabled — edit in source');
          penalty += 1;
        }
      }
    }

    // Table tabular summary.
    let tabular: ParsedTabularSummary | undefined;
    if (type === 'table') {
      tabular = this.analyzeTabular(envContent, file);
      if (!tabular) {
        warnings.push('no tabular environment found; table-data editing disabled — edit in source');
        penalty += 1;
      } else if (tabular.complex) {
        warnings.push('tabular is complex (' + tabular.complexReasons.join('; ') + '); table-data editing disabled');
        penalty += 1;
      }
    }

    const confidence: Confidence = penalty === 0 ? 'high' : penalty <= 2 ? 'medium' : 'low';
    const sourceOnly = type === 'figure'
      ? includegraphicsCount !== 1 || !image
      : !tabular || tabular.complex;

    const capabilities: FloatEditCapability[] = ['move', 'placement', 'columns'];
    if (type === 'figure' && includegraphicsCount === 1 && image) capabilities.push('width');
    if (caption) capabilities.push('caption');
    capabilities.push('centering');
    if (type === 'table' && tabular && !tabular.complex) capabilities.push('table-data');
    if (sourceOnly || confidence === 'low') capabilities.push('source-only');

    let id: string;
    if (label) {
      const base = (type === 'figure' ? 'fig' : 'tab') + ':label:' + label.name;
      const count = (this.floatIdCounts.get(base) ?? 0) + 1;
      this.floatIdCounts.set(base, count);
      id = count === 1 ? base : base + '#' + count;
      if (count > 1) {
        this.warnings.push('Duplicate float label "' + label.name + '"; disambiguated id is "' + id + '" (ordinal ' + count + ').');
      }
    } else {
      id = (type === 'figure' ? 'fig' : 'tab') + ':file:' + file + '#' + ordinal;
    }

    const floatObject: ParsedFloatObject = {
      id,
      type,
      projectId: this.projectId,
      file,
      range,
      sourceVersion: this.fingerprint,
      raw,
      envName,
      environment: envName,
      columns,
      placement,
      placementRaw,
      caption,
      label,
      centering,
      confidence,
      capabilities,
      ordinal,
      warnings,
    };
    if (placementRange) floatObject.placementRange = placementRange;
    if (centeringRange) floatObject.centeringRange = centeringRange;
    if (widthExpression) floatObject.widthExpression = widthExpression;
    if (image) floatObject.image = image;
    if (tabular) floatObject.tabular = tabular;
    this.objects.push(floatObject);
  }

  private extractWidthOption(inner: string, innerStartOffset: number, file: string): { entry?: WidthEntry; warning?: string } {
    const segments: { start: number; end: number }[] = [];
    let braceDepth = 0;
    let bracketDepth = 0;
    let segStart = 0;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (ch === '\\') { i += 1; continue; }
      if (ch === '{') braceDepth += 1;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === '[') bracketDepth += 1;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === ',' && braceDepth === 0 && bracketDepth === 0) {
        segments.push({ start: segStart, end: i });
        segStart = i + 1;
      }
    }
    segments.push({ start: segStart, end: inner.length });
    let found: WidthEntry | undefined;
    let count = 0;
    for (const segment of segments) {
      let s = segment.start;
      let e = segment.end;
      while (s < e && /\s/.test(inner[s])) s += 1;
      while (e > s && /\s/.test(inner[e - 1])) e -= 1;
      if (s >= e) continue;
      let brace = 0;
      let bracket = 0;
      let eq = -1;
      for (let i = s; i < e; i++) {
        const ch = inner[i];
        if (ch === '\\') { i += 1; continue; }
        if (ch === '{') brace += 1;
        else if (ch === '}') brace = Math.max(0, brace - 1);
        else if (ch === '[') bracket += 1;
        else if (ch === ']') bracket = Math.max(0, bracket - 1);
        else if (ch === '=' && brace === 0 && bracket === 0) { eq = i; break; }
      }
      if (eq === -1) continue;
      const key = inner.slice(s, eq).trim();
      if (key !== 'width') continue;
      count += 1;
      if (found) continue;
      let vs = eq + 1;
      while (vs < e && /\s/.test(inner[vs])) vs += 1;
      let ve = e;
      while (ve > vs && /\s/.test(inner[ve - 1])) ve -= 1;
      const raw = inner.slice(s, ve);
      const value = inner.slice(vs, ve);
      found = {
        raw,
        value,
        range: this.rangeOf(file, innerStartOffset + s, innerStartOffset + ve),
      };
    }
    if (count > 1) return { entry: found, warning: 'multiple width options in \\includegraphics; using the first one' };
    return { entry: found };
  }

  private analyzeTabular(envContent: AstNode[], file: string): ParsedTabularSummary | undefined {
    const content = this.sourceOf(file);
    const tabEnvs = searchNodes(envContent, (node) => isAnyEnv(node) && TABULAR_ENV_NAMES.has(node.name)) as AnyEnvNode[];
    if (tabEnvs.length === 0) return undefined;
    const tabEnv = tabEnvs[0];
    const tabLoc = nodeLocation(tabEnv);
    if (!tabLoc) return undefined;
    const envRange = this.rangeOf(file, tabLoc.start.offset, tabLoc.end.offset);
    const tabRaw = content.slice(envRange.start, envRange.end);
    const reasons: string[] = [];
    const addReason = (reason: string): void => {
      if (!reasons.includes(reason)) reasons.push(reason);
    };

    if (tabEnv.name !== 'tabular') addReason('table uses ' + tabEnv.name + ' instead of tabular');
    if (tabEnvs.length > 1) addReason('multiple tabular environments inside the table float');

    const groups = nodeArgs(tabEnv).filter(isGroupArg);
    const colGroup = groups[groups.length - 1];
    const colLoc = colGroup ? nodeLocation(colGroup) : undefined;
    let colSpec = '';
    if (colLoc) colSpec = content.slice(colLoc.start.offset + 1, colLoc.end.offset - 1).trim();
    if (!colLoc) addReason('missing column specification');
    const simpleSpec = /^[lcr|\s]+$/.test(colSpec) && /[lcr]/.test(colSpec);
    if (colLoc && !simpleSpec) addReason('colspec: ' + (colSpec || '(empty)'));
    const columnCount = simpleSpec ? (colSpec.match(/[lcr]/g) ?? []).length : 0;

    let rowCells = 1;
    let rowHasContent = false;
    let rowMultiLine = false;
    let rowPrevEndLine: number | null = null;
    let pendingSpacing: string | null = null;
    let rowIndex = 0;
    let rowCount = 0;
    let cellCount = 0;
    let currentCell: AstNode[] = [];
    let rowCellNodes: AstNode[][] = [];
    const rowCellsList: AstNode[][][] = [];
    let midruleRowsBefore: number | null = null;
    let hlineRowsBefore: number | null = null;

    const trackSpan = (node: AstNode): void => {
      const loc = nodeLocation(node);
      if (!loc) return;
      if (rowPrevEndLine !== null && loc.start.line !== rowPrevEndLine) rowMultiLine = true;
      if (loc.end.line !== loc.start.line) rowMultiLine = true;
      rowPrevEndLine = loc.end.line;
    };

    const finalizeRow = (terminated: boolean): void => {
      if (rowHasContent) {
        rowCellNodes.push(currentCell);
        rowCellsList.push(rowCellNodes);
        rowCount += 1;
        cellCount += rowCells;
        rowIndex += 1;
        if (columnCount > 0 && rowCells !== columnCount) {
          addReason('ragged row: row ' + rowIndex + ' has ' + rowCells + ' cells, expected ' + columnCount);
        }
        if (!terminated) addReason('row without \\\\ terminator');
        if (rowMultiLine) addReason('multi-line cell');
      } else if (pendingSpacing) {
        addReason('unsupported top-level command: \\' + pendingSpacing);
      }
      rowCells = 1;
      rowHasContent = false;
      rowMultiLine = false;
      rowPrevEndLine = null;
      pendingSpacing = null;
      currentCell = [];
      rowCellNodes = [];
    };

    const handleNode = (node: AstNode, nested: boolean): void => {
      switch (node.kind) {
        case 'linebreak': {
          if (nested) {
            rowHasContent = true;
            rowMultiLine = true;
            addReason('multi-line cell');
            trackSpan(node);
            return;
          }
          finalizeRow(true);
          return;
        }
        case 'alignmentTab': {
          rowCells += 1;
          if (!nested) {
            rowCellNodes.push(currentCell);
            currentCell = [];
          }
          trackSpan(node);
          return;
        }
        case 'space':
        case 'softbreak':
        case 'parbreak':
          return;
        case 'command': {
          const name = rawName(node);
          const base = baseCommandName(name);
          if (base === 'tabularnewline' || base === 'cr' || base === 'crcr') {
            if (nested) {
              rowHasContent = true;
              rowMultiLine = true;
              addReason('multi-line cell');
              trackSpan(node);
              return;
            }
            finalizeRow(true);
            return;
          }
          if (base === 'midrule') {
            if (midruleRowsBefore === null && rowCount >= 1) midruleRowsBefore = rowCount;
          } else if (base === 'hline') {
            if (hlineRowsBefore === null && rowCount >= 1) hlineRowsBefore = rowCount;
          }
          if (FLOAT_TABULAR_RULE_NOISE.has(base)) {
            const reason = TABULAR_RULE_COMPLEX_REASONS[base];
            if (reason) addReason(reason);
            return;
          }
          if (isDefCommandName(base)) {
            addReason('cell macro: \\' + base);
            return;
          }
          if (base === 'input' || base === 'include') {
            addReason('cell macro: \\input');
            return;
          }
          if (FLOAT_TABULAR_SPACING_COMMANDS.has(base)) {
            if (!rowHasContent) pendingSpacing = base;
            return;
          }
          const complexReason = FLOAT_TABULAR_COMPLEX_COMMANDS[base];
          if (complexReason) addReason(complexReason);
          currentCell.push(node);
          rowHasContent = true;
          trackSpan(node);
          return;
        }
        case 'command.def':
          addReason('cell macro: \\def');
          return;
        case 'env':
        case 'env.math.align':
        case 'env.math.aligned': {
          const envName = rawName(node);
          if (TABULAR_ENV_NAMES.has(envName)) addReason('nested tabular environment');
          else addReason('nested environment: ' + envName);
          currentCell.push(node);
          rowHasContent = true;
          trackSpan(node);
          return;
        }
        case 'env.verbatim':
        case 'env.minted':
        case 'env.lstlisting':
        case 'verb': {
          currentCell.push(node);
          rowHasContent = true;
          trackSpan(node);
          return;
        }
        case 'arg.group':
        case 'arg.optional': {
          currentCell.push(node);
          for (const child of nodeContent(node)) handleNode(child, true);
          return;
        }
        default: {
          currentCell.push(node);
          rowHasContent = true;
          trackSpan(node);
          return;
        }
      }
    };

    for (const node of nodeContent(tabEnv)) handleNode(node, false);
    finalizeRow(false);

    if (hasUnescapedPercent(tabRaw)) addReason('comment inside table body');

    // Header rows: rows before the first separating midrule (or grid hline), else the first row.
    const totalRows = rowCount;
    let headerCount: number;
    if (midruleRowsBefore !== null && midruleRowsBefore < totalRows) headerCount = midruleRowsBefore;
    else if (hlineRowsBefore !== null && hlineRowsBefore < totalRows) headerCount = hlineRowsBefore;
    else headerCount = totalRows > 0 ? 1 : 0;

    // Data cells: only plain text, escaped characters and whole-cell \textbf / \underline
    // wrappers are losslessly editable (mirrors the Smart Table editable subset).
    const inspectCellNodes = (nodes: AstNode[]): void => {
      for (const node of nodes) {
        switch (node.kind) {
          case 'space':
          case 'softbreak':
          case 'parbreak':
          case 'alignmentTab':
          case 'linebreak':
            continue;
          case 'command': {
            const base = baseCommandName(rawName(node));
            if (base === 'textbf' || base === 'underline') {
              for (const arg of nodeArgs(node)) inspectCellNodes(nodeContent(arg));
              continue;
            }
            if (ALLOWED_DATA_CELL_ESCAPES.has(base)) continue;
            if (FLOAT_TABULAR_COMPLEX_COMMANDS[base] || FLOAT_TABULAR_RULE_NOISE.has(base)) continue;
            if (isDefCommandName(base) || base === 'input' || base === 'include') continue;
            if (base !== '') addReason('cell macro: \\' + base);
            continue;
          }
          case 'command.def':
          case 'env':
          case 'env.math.align':
          case 'env.math.aligned':
          case 'env.verbatim':
          case 'env.minted':
          case 'env.lstlisting':
          case 'verb':
            continue;
          case 'inlineMath':
          case 'displayMath': {
            addReason('math in data cell');
            continue;
          }
          case 'arg.group':
          case 'arg.optional': {
            inspectCellNodes(nodeContent(node));
            continue;
          }
          default:
            continue;
        }
      }
    };

    const inspectDataCell = (cellNodes: AstNode[]): void => {
      const nodes = cellNodes.filter((node) => node.kind !== 'space' && node.kind !== 'softbreak' && node.kind !== 'parbreak');
      if (nodes.length === 0) return;
      const first = nodes[0];
      const firstLoc = nodeLocation(first);
      const last = nodes[nodes.length - 1];
      const lastLoc = nodeLocation(last);
      if (first.kind === 'command') {
        const base = baseCommandName(rawName(first));
        if (base === 'textbf' || base === 'underline') {
          const wholeCell = !!firstLoc && !!lastLoc && firstLoc.end.offset >= lastLoc.end.offset;
          if (wholeCell) {
            for (const arg of nodeArgs(first)) inspectCellNodes(nodeContent(arg));
            return;
          }
          addReason('partial cell wrapper: \\' + base);
        }
      }
      inspectCellNodes(nodes);
    };

    for (let r = headerCount; r < rowCellsList.length; r++) {
      for (const cell of rowCellsList[r]) inspectDataCell(cell);
    }

    return {
      range: envRange,
      envRange,
      colSpec,
      raw: tabRaw,
      rowCount,
      cellCount,
      complex: reasons.length > 0,
      complexReasons: reasons,
    };
  }

  /* ------------------------------ Includes --------------------------------- */

  private handleInclude(node: AstNode, file: string, inList: boolean): void {
    const source = this.sourceOf(file);
    const name = rawName(node);
    const location = nodeLocation(node);
    const line = location ? location.start.line : 0;
    const group = nodeArgs(node).find(isGroupArg);
    const groupLoc = group ? nodeLocation(group) : undefined;
    if (!group || !groupLoc) {
      this.warnings.push('\\' + name + ' without a braced path in ' + file + ':' + line + '; skipped.');
      return;
    }
    const target = source.slice(groupLoc.start.offset + 1, groupLoc.end.offset - 1).trim();
    const resolved = resolveIncludeTarget(target, file, this.filesByPath, this.mainPath ?? this.mainFile);
    this.includes.push({ from: file, target, resolved, line });
    if (!resolved) {
      this.warnings.push('Unresolved \\' + name + '{' + target + '} in ' + file + ':' + line + '; included file was not found.');
      return;
    }
    if (this.stack.includes(resolved)) {
      this.warnings.push('Circular include of ' + resolved + ' from ' + file + ':' + line + '; skipped.');
      return;
    }
    if (this.expanded.has(resolved)) {
      this.warnings.push(resolved + ' is included more than once (from ' + file + ':' + line + '); only the first expansion was parsed.');
      return;
    }
    this.expanded.add(resolved);
    this.stack.push(resolved);
    const body = this.loadBody(resolved, false);
    if (body) this.walkBody(body, resolved, inList);
    this.stack.pop();
  }

  /* ----------------------------- Paragraphs -------------------------------- */

  private addParagraphNode(node: AstNode, file: string): void {
    if (!this.draftRef.current || this.draftRef.current.file !== file) {
      if (this.draftRef.current) this.flushParagraph();
      this.draftRef.current = {
        file,
        nodes: [],
        firstStart: Number.POSITIVE_INFINITY,
        lastEnd: -1,
        sectionId: this.currentSectionId,
      };
    }
    const draft = this.draftRef.current;
    draft.nodes.push(node);
    const loc = nodeLocation(node);
    if (loc) {
      if (loc.start.offset < draft.firstStart) draft.firstStart = loc.start.offset;
      if (loc.end.offset > draft.lastEnd) draft.lastEnd = loc.end.offset;
    }
    if (this.sectionOpen && plainNodes([node]).trim() !== '') this.sectionOpen = false;
  }

  private flushParagraph(): void {
    const draft = this.draftRef.current;
    this.draftRef.current = null;
    if (!draft) return;
    if (!Number.isFinite(draft.firstStart) || draft.lastEnd <= draft.firstStart) return;
    const plain = collapseWhitespace(plainNodes(draft.nodes));
    if (plain === '') return;
    const range = this.rangeOf(draft.file, draft.firstStart, draft.lastEnd);
    const ordinal = ++this.paragraphOrdinal;
    const preview = plain.length > 160 ? plain.slice(0, 159) + '…' : plain;
    const paragraph: ParsedParagraph = {
      id: 'para:' + draft.file + '#' + ordinal,
      type: 'paragraph',
      projectId: this.projectId,
      file: draft.file,
      range,
      sourceVersion: this.fingerprint,
      startLine: range.startLine,
      endLine: range.endLine,
      preview,
      confidence: 'high',
    };
    if (draft.sectionId) paragraph.sectionId = draft.sectionId;
    this.paragraphs.push(paragraph);
  }

  /* ----------------------------- Annotations -------------------------------- */

  private collectAnnotationsFromNode(node: AstNode, file: string, options: AnnotationOptions = {}): void {
    switch (node.kind) {
      case 'command.label': {
        if (node.name === 'label') {
          this.recordLabel(node, file, options.attachSectionId);
        } else {
          this.recordReference(baseCommandName(node.name), (node.label ?? '').trim(), node, file);
        }
        return;
      }
      case 'command': {
        const name = rawName(node);
        const base = baseCommandName(name);
        if (name === 'caption' || name === 'caption*') {
          this.recordCaption(node, file);
          for (const arg of nodeArgs(node)) this.collectAnnotationsFromNode(arg, file);
          return;
        }
        if (isReferenceCommandName(name)) {
          const groups = nodeArgs(node).filter(isGroupArg);
          const keyGroup = groups[groups.length - 1];
          const keyLoc = keyGroup ? nodeLocation(keyGroup) : undefined;
          const source = this.sourceOf(file);
          if (!keyGroup || !keyLoc) {
            this.warnings.push('\\' + name + ' without a braced key in ' + file + ':' + nodeLine(node) + '; skipped.');
            return;
          }
          const key = source.slice(keyLoc.start.offset + 1, keyLoc.end.offset - 1).trim();
          this.recordReference(base, key, node, file);
          return;
        }
        if (isDefCommandName(name)) return;
        for (const arg of nodeArgs(node)) this.collectAnnotationsFromNode(arg, file);
        return;
      }
      case 'command.def':
      case 'command.url':
        return;
      case 'command.href': {
        if (node.arg) this.collectAnnotationsFromNode(node.arg, file);
        for (const child of node.content) this.collectAnnotationsFromNode(child, file);
        return;
      }
      case 'command.text': {
        this.collectAnnotationsFromNode(node.arg, file);
        return;
      }
      case 'env':
      case 'env.math.align':
      case 'env.math.aligned': {
        if (isSkipEnvName(node.name)) return;
        for (const child of node.content) this.collectAnnotationsFromNode(child, file);
        return;
      }
      case 'env.verbatim':
      case 'env.minted':
      case 'env.lstlisting':
      case 'verb':
        return;
      case 'inlineMath':
      case 'displayMath':
      case 'math.matching_delimiters':
      case 'math.math_delimiters':
      case 'arg.group':
      case 'arg.optional': {
        for (const child of node.content) this.collectAnnotationsFromNode(child, file);
        return;
      }
      case 'superscript':
      case 'subscript': {
        if (node.arg) this.collectAnnotationsFromNode(node.arg, file);
        return;
      }
      default:
        return;
    }
  }

  private recordLabel(node: AstNode, file: string, attachSectionId?: string): void {
    const range = this.rangeOfNode(file, node);
    if (!range) return;
    const name = ((node as latexParser.LabelCommand).label ?? '').trim();
    if (!name) {
      this.warnings.push('Empty \\label in ' + file + ':' + range.startLine + '; skipped.');
      return;
    }
    const raw = this.sourceOf(file).slice(range.start, range.end);
    const label: ParsedLabel = {
      id: '',
      type: 'label',
      projectId: this.projectId,
      file,
      range,
      sourceVersion: this.fingerprint,
      raw,
      name,
      confidence: 'high',
    };
    if (attachSectionId) label.parentId = attachSectionId;
    this.sectionHints.set(label, this.currentSectionId);
    this.labels.push(label);
  }

  private recordReference(command: string, key: string, node: AstNode, file: string): void {
    const range = this.rangeOfNode(file, node);
    if (!range) return;
    if (!key) {
      this.warnings.push('\\' + command + ' without a key in ' + file + ':' + range.startLine + '; skipped.');
      return;
    }
    const raw = this.sourceOf(file).slice(range.start, range.end);
    const baseId = 'ref:' + command + ':' + key;
    const count = (this.refCounts.get(baseId) ?? 0) + 1;
    this.refCounts.set(baseId, count);
    const reference: ParsedReference = {
      id: baseId + '#' + count,
      type: 'reference',
      projectId: this.projectId,
      file,
      range,
      sourceVersion: this.fingerprint,
      raw,
      command,
      key,
      confidence: 'high',
    };
    this.sectionHints.set(reference, this.currentSectionId);
    this.references.push(reference);
  }

  private recordCaption(node: AstNode, file: string): void {
    const range = this.rangeOfNode(file, node);
    if (!range) return;
    const groups = nodeArgs(node).filter(isGroupArg);
    const group = groups[groups.length - 1];
    const groupLoc = group ? nodeLocation(group) : undefined;
    if (!group || !groupLoc) {
      this.warnings.push('\\caption without a braced argument in ' + file + ':' + range.startLine + '; skipped.');
      return;
    }
    const content = this.sourceOf(file);
    const raw = content.slice(range.start, range.end);
    const text = content.slice(groupLoc.start.offset + 1, groupLoc.end.offset - 1);
    const plain = collapseWhitespace(plainNodes(nodeContent(group)));
    const caption: ParsedCaption = {
      id: '',
      type: 'caption',
      projectId: this.projectId,
      file,
      range,
      sourceVersion: this.fingerprint,
      raw,
      text,
      plain,
      confidence: plain ? 'high' : 'medium',
    };
    this.sectionHints.set(caption, this.currentSectionId);
    this.captions.push(caption);
  }

  /* ------------------------------- Finalize -------------------------------- */

  private finalize(): void {
    // 1. Deterministic label ids; duplicate labels get an ordinal suffix + warning.
    const labelCounts = new Map<string, number>();
    for (const label of this.labels) {
      const count = (labelCounts.get(label.name) ?? 0) + 1;
      labelCounts.set(label.name, count);
      label.id = count === 1 ? 'label:' + label.name : 'label:' + label.name + '#' + count;
      if (count > 1) {
        this.warnings.push('Duplicate \\label{' + label.name + '} in ' + label.file + ':' + label.range.startLine + '; assigned disambiguated id "' + label.id + '".');
      }
    }

    // 2. Captions: ids and parent float links.
    const captionsPerFloat = new Map<string, number>();
    const captionsPerFile = new Map<string, number>();
    for (const caption of this.captions) {
      const float = this.findContaining(this.objects, caption.range);
      if (float) {
        caption.parentId = float.id;
        const count = (captionsPerFloat.get(float.id) ?? 0) + 1;
        captionsPerFloat.set(float.id, count);
        caption.id = count === 1 ? 'caption:' + float.id : 'caption:' + float.id + '#' + count;
        if (count > 1) {
          this.warnings.push('Multiple captions in ' + float.id + '; assigned disambiguated id "' + caption.id + '".');
        }
      } else {
        const count = (captionsPerFile.get(caption.file) ?? 0) + 1;
        captionsPerFile.set(caption.file, count);
        caption.id = 'caption:' + caption.file + '#' + count;
      }
    }

    // 3. Equation labels.
    for (const equation of this.equations) {
      const inside = this.labels.find((label) => rangeWithin(label.range, equation.range));
      if (inside) equation.label = inside.name;
    }

    // 4. Parent ids: float > equation > paragraph > section > current section hint.
    const assignParent = (item: { parentId?: string; range: SourceRange }): void => {
      if (item.parentId) return;
      const float = this.findContaining(this.objects, item.range);
      if (float) {
        item.parentId = float.id;
        return;
      }
      const equation = this.findContaining(this.equations, item.range);
      if (equation) {
        item.parentId = equation.id;
        return;
      }
      const paragraph = this.findContaining(this.paragraphs, item.range);
      if (paragraph) {
        item.parentId = paragraph.id;
        return;
      }
      const section = this.findContaining(this.sections, item.range);
      if (section) {
        item.parentId = section.id;
        return;
      }
      const hint = this.sectionHints.get(item as object);
      if (hint) item.parentId = hint;
    };
    for (const label of this.labels) assignParent(label);
    for (const reference of this.references) assignParent(reference);
    for (const caption of this.captions) assignParent(caption);
  }

  private findContaining<T extends { range: SourceRange }>(items: T[], range: SourceRange): T | null {
    let best: T | null = null;
    for (const item of items) {
      const itemRange = item.range;
      if (itemRange.file !== range.file) continue;
      if (range.start < itemRange.start || range.end > itemRange.end) continue;
      if (!best || itemRange.end - itemRange.start < best.range.end - best.range.start) best = item;
    }
    return best;
  }

  private buildModel(): PaperDocumentModel {
    const files = this.fileOrder.map((path) => {
      const content = this.sourceOf(path);
      return { path, version: computeSourceVersion(content), bytes: utf8ByteLength(content) };
    });
    return {
      projectId: this.projectId,
      mainFile: this.mainPath ?? this.mainFile,
      fingerprint: this.fingerprint,
      files,
      includes: this.includes,
      objects: this.objects,
      sections: this.sections,
      paragraphs: this.paragraphs,
      equations: this.equations,
      captions: this.captions,
      labels: this.labels,
      references: this.references,
      template: this.template,
      warnings: this.warnings,
      parsedAt: new Date().toISOString(),
    };
  }
}

/**
 * Parse the paper object model for a project snapshot.
 *
 * Synchronous and pure: all inputs come from `input.files`; no project files are
 * read or written. Nothing is guessed when a file fails to parse — the file is
 * skipped with a warning. `input.fingerprint` is recorded as `sourceVersion` on
 * every object and returned as `model.fingerprint` (include `eastex-template.md`
 * in the project fingerprint on the server side).
 */
export function parsePaperDocument(input: PaperDocumentInput): PaperDocumentModel {
  const files = Array.isArray(input?.files) ? input.files : [];
  const projectId = typeof input?.projectId === 'string' ? input.projectId : '';
  const mainFile = normalizeFilePath(typeof input?.mainFile === 'string' ? input.mainFile : 'main.tex');
  const fingerprint = typeof input?.fingerprint === 'string' ? input.fingerprint : '';
  const templateResult = parseTemplateProfileWithWarnings(files, mainFile);
  const parser = new PaperParser(projectId, mainFile, fingerprint, files, templateResult.template, templateResult.warnings);
  return parser.run();
}

/** Default template profile used when eastex-template.md is absent or malformed. */
export function defaultTemplateProfile(): TemplateProfile {
  return createDefaultTemplateProfile();
}
