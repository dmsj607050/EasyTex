/* ============================================================
 * EasyTex LaTeX structural parser
 * Lightweight, dependency-free parser for the manuscript subset
 * used in the prototype: front matter, abstract, sections,
 * subsections, paragraphs, itemize, equations, figures, tables
 * and source-only environments. Every editable block carries exact
 * source offsets so visual edits can be written back safely.
 * ============================================================ */

export interface ParsedArg {
  /** Inner content (without the surrounding braces / environment). */
  raw: string;
  innerStart: number;
  innerEnd: number;
}

export interface BlockBase {
  start: number;
  end: number;
  raw: string;
}

export interface AbstractBlock extends BlockBase {
  kind: 'abstract';
  editableRaw: string;
  innerStart: number;
  innerEnd: number;
}

export interface ParagraphBlock extends BlockBase {
  kind: 'paragraph';
  editableRaw: string;
  innerStart: number;
  innerEnd: number;
}

export interface HeadingBlock extends BlockBase {
  kind: 'heading';
  level: 1 | 2;
  starred: boolean;
  titleRaw: string;
  innerStart: number;
  innerEnd: number;
  label?: string;
  number: string;
}

export interface ItemizeBlock extends BlockBase {
  kind: 'itemize';
  items: Array<{ raw: string; innerStart: number; innerEnd: number }>;
}

export interface EquationBlock extends BlockBase {
  kind: 'equation';
  env: string;
  tex: string;
  label?: string;
  number: number | null;
  innerStart: number;
  innerEnd: number;
}

export interface FigureBlock extends BlockBase {
  kind: 'figure';
  env: string;
  label?: string;
  caption?: string;
}

export interface TableBlock extends BlockBase {
  kind: 'table';
  env: string;
  label?: string;
  caption?: string;
}

export interface UnsupportedBlock extends BlockBase {
  kind: 'unsupported';
  env?: string;
  reason: 'bibliography' | 'environment' | 'group';
}

export type BodyBlock =
  | AbstractBlock
  | ParagraphBlock
  | HeadingBlock
  | ItemizeBlock
  | EquationBlock
  | FigureBlock
  | TableBlock
  | UnsupportedBlock;

export type SectionEntry =
  | { kind: 'subsection'; heading: HeadingBlock; number: string }
  | { kind: 'block'; block: BodyBlock };

export interface SectionNode {
  key: string;
  heading: HeadingBlock;
  number: string;
  starred: boolean;
  entries: SectionEntry[];
}

export interface ParsedDocument {
  source: string;
  hasDocumentEnv: boolean;
  bodyStart: number;
  bodyEnd: number;
  title: ParsedArg | null;
  author: ParsedArg | null;
  date: ParsedArg | null;
  abstract: AbstractBlock | null;
  keywords: ParagraphBlock | null;
  blocks: BodyBlock[];
  sections: SectionNode[];
  prefaceParagraphs: ParagraphBlock[];
  figures: FigureBlock[];
  tables: TableBlock[];
  equations: EquationBlock[];
}

/* ------------------------------------------------------------------ */
/* Low-level scanning helpers                                          */
/* ------------------------------------------------------------------ */

function isEscapedAt(text: string, index: number): boolean {
  let count = 0;
  let i = index - 1;
  while (i >= 0 && text[i] === '\\') {
    count += 1;
    i -= 1;
  }
  return count % 2 === 1;
}

export function isInComment(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  for (let i = lineStart; i < index; i += 1) {
    if (text[i] === '%' && !isEscapedAt(text, i)) return true;
  }
  return false;
}

/** Find the closing brace matching the opening brace at openIndex. */
export function findMatchingBrace(text: string, openIndex: number, limit = text.length): number {
  let depth = 0;
  for (let i = openIndex; i < limit; i += 1) {
    const ch = text[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function trimRange(source: string, start: number, end: number): { start: number; end: number } {
  let s = Math.max(0, start);
  let e = Math.min(source.length, end);
  while (s < e && /\s/.test(source[s])) s += 1;
  while (e > s && /\s/.test(source[e - 1])) e -= 1;
  return { start: s, end: e };
}

function findCommandArg(source: string, command: string, start: number, end: number): ParsedArg | null {
  const re = new RegExp('\\\\' + command + '(?![A-Za-z])', 'g');
  re.lastIndex = start;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m.index >= end) break;
    if (isInComment(source, m.index)) continue;
    let cursor = m.index + m[0].length;
    while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
    if (source[cursor] !== '{') continue;
    const close = findMatchingBrace(source, cursor, end);
    if (close === -1) continue;
    return { raw: source.slice(cursor + 1, close), innerStart: cursor + 1, innerEnd: close };
  }
  return null;
}

function readEnvCommand(source: string, start: number, end: number, command: string): string | undefined {
  const arg = findCommandArg(source, command, start, end);
  return arg ? arg.raw.trim() : undefined;
}

function isKeywordsParagraph(raw: string): boolean {
  return /^(?:\\noindent\s*)?\\textbf\{\s*Key\s?words?\s*:\s*\}/i.test(raw.trim());
}

function isBlockStarter(trimmed: string): boolean {
  return (
    /^\\(?:section|subsection)\*?\s*\{/.test(trimmed) ||
    /^\\begin\{/.test(trimmed) ||
    /^\\end\{/.test(trimmed) ||
    /^\\bibliography(?:style)?(?![A-Za-z])/.test(trimmed) ||
    /^\{/.test(trimmed) ||
    /^\\maketitle(?![A-Za-z])/.test(trimmed) ||
    /^\\label\{/.test(trimmed)
  );
}

function lineIndexAt(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  let result = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

function lineStartsOf(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

/* ------------------------------------------------------------------ */
/* Plain text extraction (labels, word counts, fallbacks)              */
/* ------------------------------------------------------------------ */

export function plainLatex(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/(^|[^\\])%.*$/gm, '$1');
  for (let i = 0; i < 3; i += 1) {
    text = text.replace(/\\(?:textbf|emph|textit|underline|texttt|textsc|textrm|textsf|mbox)\s*\{([^{}]*)\}/g, '$1');
  }
  text = text.replace(/\\cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]*)\}/g, (_m, keys: string) => {
    const list = keys.split(',').map((k) => k.trim()).filter(Boolean);
    return '[' + list.join(', ') + ']';
  });
  text = text.replace(/\\ref\{([^}]*)\}/g, '??');
  text = text.replace(/\\(?:noindent|small|footnotesize|scriptsize|normalsize|centering|maketitle|par|hfill)\b/g, '');
  text = text.replace(/\\(?:quad|qquad)\b/g, ' ');
  text = text.replace(/\\\\/g, ' ');
  text = text.replace(/\\[,;! ]/g, ' ');
  text = text.replace(/\\([%&#_{}$])/g, '$1');
  text = text.replace(/\$([^$]*)\$/g, (_m, tex: string) =>
    tex
      .replace(/\\[a-zA-Z]+/g, ' ')
      .replace(/[{}^_]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  text = text.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, '');
  text = text.replace(/[{}]/g, '');
  text = text.replace(/~/g, ' ');
  text = text.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  return text;
}

export function estimateWords(raw: string): number {
  const plain = plainLatex(raw);
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}

/* ------------------------------------------------------------------ */
/* Body parsing                                                        */
/* ------------------------------------------------------------------ */

function parseItemize(source: string, innerStart: number, innerEnd: number): ItemizeBlock['items'] {
  const items: ItemizeBlock['items'] = [];
  const re = /\\item(?![A-Za-z])/g;
  re.lastIndex = innerStart;
  const positions: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    if (m.index >= innerEnd) break;
    if (!isInComment(source, m.index)) positions.push(m.index);
  }
  positions.forEach((pos, idx) => {
    const rawStart = pos + '\\item'.length;
    const rawEnd = idx + 1 < positions.length ? positions[idx + 1] : innerEnd;
    const range = trimRange(source, rawStart, rawEnd);
    if (range.end > range.start) {
      items.push({ raw: source.slice(range.start, range.end), innerStart: range.start, innerEnd: range.end });
    }
  });
  return items;
}

function nextLineIndex(lineStarts: number[], offset: number): number {
  let idx = lineIndexAt(lineStarts, offset);
  if (idx < lineStarts.length && lineStarts[idx] < offset) idx += 1;
  return idx;
}

interface BodyParseResult {
  blocks: BodyBlock[];
  figures: FigureBlock[];
  tables: TableBlock[];
  equations: EquationBlock[];
}

function parseBody(source: string, bodyStart: number, bodyEnd: number, lineStarts: number[]): BodyParseResult {
  const blocks: BodyBlock[] = [];
  const figures: FigureBlock[] = [];
  const tables: TableBlock[] = [];
  const equations: EquationBlock[] = [];
  let equationNumber = 0;
  let li = nextLineIndex(lineStarts, bodyStart);

  while (li < lineStarts.length) {
    const lineStart = lineStarts[li];
    if (lineStart >= bodyEnd) break;
    const rawLineEnd = li + 1 < lineStarts.length ? lineStarts[li + 1] - 1 : source.length;
    const lineEnd = Math.min(rawLineEnd, bodyEnd);
    const line = source.slice(lineStart, lineEnd);
    const trimmed = line.trim();
    if (!trimmed) {
      li += 1;
      continue;
    }
    if (trimmed.startsWith('%')) {
      li += 1;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const pos = lineStart + indent;
    if (pos >= bodyEnd) break;
    const rest = source.slice(pos, bodyEnd);

    /* \maketitle and bare \label lines are skipped */
    if (/^\\maketitle(?![A-Za-z])/.test(rest)) {
      li += 1;
      continue;
    }
    if (/^\\label\{/.test(rest)) {
      li += 1;
      continue;
    }

    /* Sections and subsections */
    const headingMatch = /^\\(section|subsection)(\*?)\s*\{/.exec(rest);
    if (headingMatch) {
      const braceOpen = pos + headingMatch[0].length - 1;
      const close = findMatchingBrace(source, braceOpen, bodyEnd);
      if (close === -1) {
        blocks.push({
          kind: 'unsupported',
          reason: 'group',
          start: pos,
          end: bodyEnd,
          raw: source.slice(pos, bodyEnd),
        });
        break;
      }
      const heading: HeadingBlock = {
        kind: 'heading',
        level: headingMatch[1] === 'section' ? 1 : 2,
        starred: headingMatch[2] === '*',
        titleRaw: source.slice(braceOpen + 1, close),
        innerStart: braceOpen + 1,
        innerEnd: close,
        number: '',
        start: pos,
        end: close + 1,
        raw: source.slice(pos, close + 1),
      };
      let after = close + 1;
      let cursor = after;
      while (cursor < bodyEnd && /\s/.test(source[cursor])) cursor += 1;
      if (source.startsWith('\\label{', cursor)) {
        const labelClose = findMatchingBrace(source, cursor + 6, bodyEnd);
        if (labelClose !== -1) {
          heading.label = source.slice(cursor + 7, labelClose).trim();
          heading.end = labelClose + 1;
          after = labelClose + 1;
        }
      }
      blocks.push(heading);
      li = nextLineIndex(lineStarts, Math.max(after, pos + 1));
      continue;
    }

    /* Environments */
    const envMatch = /^\\begin\{([A-Za-z*]+)\}/.exec(rest);
    if (envMatch) {
      const env = envMatch[1];
      const envStart = pos;
      const beginEnd = pos + envMatch[0].length;
      const endToken = '\\end{' + env + '}';
      const endIdx = source.indexOf(endToken, beginEnd);
      if (endIdx === -1 || endIdx >= bodyEnd) {
        blocks.push({
          kind: 'unsupported',
          reason: 'environment',
          env,
          start: pos,
          end: bodyEnd,
          raw: source.slice(pos, bodyEnd),
        });
        break;
      }
      const envEnd = endIdx + endToken.length;
      const raw = source.slice(envStart, envEnd);

      if (env === 'abstract') {
        const range = trimRange(source, beginEnd, endIdx);
        blocks.push({
          kind: 'abstract',
          start: envStart,
          end: envEnd,
          raw,
          editableRaw: source.slice(range.start, range.end),
          innerStart: range.start,
          innerEnd: range.end,
        });
      } else if (env === 'itemize') {
        blocks.push({
          kind: 'itemize',
          start: envStart,
          end: envEnd,
          raw,
          items: parseItemize(source, beginEnd, endIdx),
        });
      } else if (env === 'equation' || env === 'equation*' || env === 'align' || env === 'align*') {
        const starred = env.endsWith('*');
        const fullInner = source.slice(beginEnd, endIdx);
        const labelMatch = /\\label\{([^}]*)\}/.exec(fullInner);
        let tex = fullInner.replace(/\\label\{[^}]*\}/g, '').trim();
        if (env === 'align' || env === 'align*') {
          tex = '\\begin{aligned}' + tex + '\\end{aligned}';
        }
        if (!starred) equationNumber += 1;
        const eq: EquationBlock = {
          kind: 'equation',
          env,
          tex,
          label: labelMatch ? labelMatch[1].trim() : undefined,
          number: starred ? null : equationNumber,
          innerStart: beginEnd,
          innerEnd: endIdx,
          start: envStart,
          end: envEnd,
          raw,
        };
        blocks.push(eq);
        equations.push(eq);
      } else if (env === 'figure' || env === 'figure*') {
        const block: FigureBlock = {
          kind: 'figure',
          env,
          label: readEnvCommand(source, beginEnd, endIdx, 'label'),
          caption: readEnvCommand(source, beginEnd, endIdx, 'caption'),
          start: envStart,
          end: envEnd,
          raw,
        };
        blocks.push(block);
        figures.push(block);
      } else if (env === 'table' || env === 'table*') {
        const block: TableBlock = {
          kind: 'table',
          env,
          label: readEnvCommand(source, beginEnd, endIdx, 'label'),
          caption: readEnvCommand(source, beginEnd, endIdx, 'caption'),
          start: envStart,
          end: envEnd,
          raw,
        };
        blocks.push(block);
        tables.push(block);
      } else {
        blocks.push({
          kind: 'unsupported',
          reason: 'environment',
          env,
          start: envStart,
          end: envEnd,
          raw,
        });
      }
      li = nextLineIndex(lineStarts, envEnd);
      continue;
    }

    /* Braced group such as {\small ... \bibliography{references}} */
    if (rest[0] === '{') {
      const close = findMatchingBrace(source, pos, bodyEnd);
      if (close !== -1) {
        const raw = source.slice(pos, close + 1);
        blocks.push({
          kind: 'unsupported',
          reason: /\\bibliography(?:style)?(?![A-Za-z])/.test(raw) ? 'bibliography' : 'group',
          start: pos,
          end: close + 1,
          raw,
        });
        li = nextLineIndex(lineStarts, close + 1);
        continue;
      }
    }

    /* Standalone bibliography commands */
    if (/^\\bibliography(?:style)?(?![A-Za-z])/.test(rest)) {
      let end = pos;
      while (end < bodyEnd && source[end] !== '\n') end += 1;
      blocks.push({
        kind: 'unsupported',
        reason: 'bibliography',
        start: pos,
        end,
        raw: source.slice(pos, end),
      });
      li = nextLineIndex(lineStarts, Math.max(end, pos + 1));
      continue;
    }

    /* Stray closing tags / braces are skipped rather than corrupting output */
    if (/^\\end\{/.test(rest)) {
      li += 1;
      continue;
    }

    /* Paragraph: consecutive lines until blank line or a block starter */
    let endOffset = lineEnd;
    let nextLi = li + 1;
    while (nextLi < lineStarts.length) {
      const nStart = lineStarts[nextLi];
      if (nStart >= bodyEnd) break;
      const nRawEnd = nextLi + 1 < lineStarts.length ? lineStarts[nextLi + 1] - 1 : source.length;
      const nEnd = Math.min(nRawEnd, bodyEnd);
      const nTrimmed = source.slice(nStart, nEnd).trim();
      if (!nTrimmed) break;
      if (nTrimmed.startsWith('%')) break;
      if (isBlockStarter(nTrimmed)) break;
      endOffset = nEnd;
      nextLi += 1;
    }
    const range = trimRange(source, pos, endOffset);
    if (range.end > range.start) {
      const raw = source.slice(range.start, range.end);
      blocks.push({
        kind: 'paragraph',
        editableRaw: raw,
        innerStart: range.start,
        innerEnd: range.end,
        start: range.start,
        end: range.end,
        raw,
      });
    }
    li = nextLi;
  }

  return { blocks, figures, tables, equations };
}

function buildSections(blocks: BodyBlock[]): { sections: SectionNode[]; preface: BodyBlock[] } {
  const sections: SectionNode[] = [];
  const preface: BodyBlock[] = [];
  let current: SectionNode | null = null;
  let topNumber = 0;
  let subNumber = 0;

  for (const block of blocks) {
    if (block.kind === 'heading' && block.level === 1) {
      if (!block.starred) topNumber += 1;
      block.number = block.starred ? '' : String(topNumber);
      subNumber = 0;
      current = {
        key: 'sec-' + block.start,
        heading: block,
        number: block.number,
        starred: block.starred,
        entries: [],
      };
      sections.push(current);
      continue;
    }
    if (block.kind === 'heading' && block.level === 2) {
      let number = '';
      if (!block.starred) {
        subNumber += 1;
        number = current && current.number ? current.number + '.' + subNumber : String(subNumber);
      }
      block.number = number;
      if (current) current.entries.push({ kind: 'subsection', heading: block, number });
      else preface.push(block);
      continue;
    }
    if (current) current.entries.push({ kind: 'block', block });
    else preface.push(block);
  }
  return { sections, preface };
}

/* ------------------------------------------------------------------ */
/* Public entry point                                                  */
/* ------------------------------------------------------------------ */

export function parseDocument(source: string): ParsedDocument {
  const lineStarts = lineStartsOf(source);
  const beginMatch = /\\begin\{document\}/.exec(source);
  const hasDocumentEnv = Boolean(beginMatch);
  const bodyStart = beginMatch ? beginMatch.index + beginMatch[0].length : 0;
  let bodyEnd = source.length;
  if (beginMatch) {
    const endIdx = source.indexOf('\\end{document}', bodyStart);
    if (endIdx !== -1) bodyEnd = endIdx;
  }
  const frontEnd = beginMatch ? beginMatch.index : source.length;
  const title = findCommandArg(source, 'title', 0, frontEnd);
  const author = findCommandArg(source, 'author', 0, frontEnd);
  const date = findCommandArg(source, 'date', 0, frontEnd);

  const { blocks, figures, tables, equations } = parseBody(source, bodyStart, bodyEnd, lineStarts);
  const { sections, preface } = buildSections(blocks);

  let abstract: AbstractBlock | null = null;
  for (const block of blocks) {
    if (block.kind === 'abstract') {
      abstract = block;
      break;
    }
  }

  let keywords: ParagraphBlock | null = null;
  for (const block of preface) {
    if (block.kind === 'paragraph' && isKeywordsParagraph(block.raw)) {
      keywords = block;
      break;
    }
  }

  const prefaceParagraphs = preface.filter(
    (block): block is ParagraphBlock =>
      block.kind === 'paragraph' && block !== keywords && !isKeywordsParagraph(block.raw),
  );

  return {
    source,
    hasDocumentEnv,
    bodyStart,
    bodyEnd,
    title,
    author,
    date,
    abstract,
    keywords,
    blocks,
    sections,
    prefaceParagraphs,
    figures,
    tables,
    equations,
  };
}

/** Line number (1-based) for a source offset; used for "edit in source" actions. */
export function lineForOffset(source: string, offset: number): number {
  let line = 1;
  const limit = Math.min(Math.max(0, offset), source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}
