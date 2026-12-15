/* ============================================================
 * Inline LaTeX renderer + DOM serializer
 * Renders the inline subset used by manuscripts as safe HTML:
 * bold/emph, citations as chips, refs, inline KaTeX math, escapes
 * and spacing commands. Every non-text token that is not plain
 * typography is wrapped in a data-latex span so contentEditable
 * editing can round-trip back to the original LaTeX verbatim.
 * ============================================================ */

import katex from 'katex';

export interface InlineContext {
  mode: 'visual' | 'paper';
  citeLabel: (keys: string[]) => string;
  citeTitle?: (keys: string[]) => string;
  refLabel: (label: string) => string;
}

const FORMATTING: Record<string, { tag: string; cmd: string }> = {
  textbf: { tag: 'strong', cmd: 'textbf' },
  emph: { tag: 'em', cmd: 'emph' },
  textit: { tag: 'i', cmd: 'textit' },
  underline: { tag: 'u', cmd: 'underline' },
  texttt: { tag: 'code', cmd: 'texttt' },
};

const CITE_COMMANDS = new Set(['cite', 'citep', 'citet', 'citealp', 'citeauthor', 'Cite']);
const REF_COMMANDS = new Set(['ref', 'autoref', 'eqref', 'pageref', 'cref', 'Cref']);
const INVISIBLE_COMMANDS = new Set([
  'noindent',
  'small',
  'footnotesize',
  'scriptsize',
  'normalsize',
  'large',
  'centering',
  'hfill',
  'par',
  'relax',
  'maketitle',
  'medskip',
  'bigskip',
  'smallskip',
  'protect',
]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(text: string): string {
  return escapeHtml(text).replace(/\n/g, '&#10;');
}

export function renderKatexHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
      trust: false,
      output: 'html',
    });
  } catch {
    try {
      return katex.renderToString(tex, {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
        trust: false,
        output: 'html',
      });
    } catch {
      return '<code class="katex-raw-fallback">' + escapeHtml(tex) + '</code>';
    }
  }
}

function findInlineClose(raw: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < raw.length; i += 1) {
    const ch = raw[i];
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

function readOptionalArgs(raw: string, start: number): { end: number; found: boolean } {
  let cursor = start;
  let found = false;
  for (let n = 0; n < 2; n += 1) {
    let probe = cursor;
    while (probe < raw.length && /\s/.test(raw[probe])) probe += 1;
    if (raw[probe] !== '[') break;
    let depth = 0;
    let close = -1;
    for (let i = probe; i < raw.length; i += 1) {
      const ch = raw[i];
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '[') depth += 1;
      else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close === -1) break;
    found = true;
    cursor = close + 1;
  }
  return { end: cursor, found };
}

function readBraceArg(raw: string, start: number): { end: number; inner: string; innerStart: number; innerEnd: number } | null {
  let cursor = start;
  while (cursor < raw.length && /\s/.test(raw[cursor])) cursor += 1;
  if (raw[cursor] !== '{') return null;
  const close = findInlineClose(raw, cursor);
  if (close === -1) return null;
  return { end: close + 1, inner: raw.slice(cursor + 1, close), innerStart: cursor + 1, innerEnd: close };
}

function tokenSpan(kind: string, rawToken: string, label: string, title?: string): string {
  const titleAttr = title ? ' title="' + escapeAttr(title) + '"' : '';
  return (
    '<span class="latex-' + kind + '" data-latex="' + escapeAttr(rawToken) + '" contenteditable="false"' + titleAttr + '>' +
    label +
    '</span>'
  );
}

function paperSpan(kind: string, label: string, title?: string): string {
  const titleAttr = title ? ' title="' + escapeAttr(title) + '"' : '';
  return '<span class="paper-' + kind + '"' + titleAttr + '>' + label + '</span>';
}

export function latexToHtml(raw: string, ctx: InlineContext): string {
  const visual = ctx.mode === 'visual';
  let out = '';
  let i = 0;

  const plain = (text: string): string => {
    if (!text) return '';
    if (visual) return escapeHtml(text);
    return escapeHtml(text.replace(/\s*\n\s*/g, ' '));
  };

  while (i < raw.length) {
    const ch = raw[i];

    /* Inline math $...$ */
    if (ch === '$') {
      let close = -1;
      for (let j = i + 1; j < raw.length; j += 1) {
        if (raw[j] === '\\') {
          j += 1;
          continue;
        }
        if (raw[j] === '$') {
          close = j;
          break;
        }
      }
      if (close !== -1 && close > i + 1) {
        const tex = raw.slice(i + 1, close);
        const rawToken = raw.slice(i, close + 1);
        const html = renderKatexHtml(tex, false);
        if (visual) {
          out += '<span class="latex-math" data-latex="' + escapeAttr(rawToken) + '" contenteditable="false">' + html + '</span>';
        } else {
          out += '<span class="paper-math">' + html + '</span>';
        }
        i = close + 1;
        continue;
      }
      out += '$';
      i += 1;
      continue;
    }

    /* Tilde = non-breaking space */
    if (ch === '~') {
      if (visual) out += '<span class="latex-tilde" data-latex="~" contenteditable="false">&nbsp;</span>';
      else out += '&nbsp;';
      i += 1;
      continue;
    }

    /* Grouping braces: preserved in visual mode so edits never drop them */
    if (ch === '{' || ch === '}') {
      if (visual) {
        out += '<span class="latex-brace" data-latex="' + ch + '" contenteditable="false">' + ch + '</span>';
      }
      i += 1;
      continue;
    }

    if (ch !== '\\') {
      let end = i + 1;
      while (end < raw.length && raw[end] !== '\\' && raw[end] !== '$' && raw[end] !== '~' && raw[end] !== '{' && raw[end] !== '}') {
        end += 1;
      }
      out += plain(raw.slice(i, end));
      i = end;
      continue;
    }

    /* Backslash sequences */
    const next = raw[i + 1];
    if (next === undefined) {
      out += visual
        ? '<span class="latex-raw-token" data-latex="\\" contenteditable="false">\\</span>'
        : '';
      i += 1;
      continue;
    }

    if (next === '\\') {
      if (visual) out += '<br data-latex="\\\\">';
      else out += '<br>';
      i += 2;
      continue;
    }

    if ('%&_$#{}'.includes(next)) {
      const rawToken = '\\' + next;
      if (visual) out += tokenSpan('escape', rawToken, escapeHtml(next));
      else out += escapeHtml(next);
      i += 2;
      continue;
    }

    if (',;! '.includes(next)) {
      const rawToken = '\\' + next;
      if (visual) out += '<span class="latex-thinspace" data-latex="' + escapeAttr(rawToken) + '" contenteditable="false">&thinsp;</span>';
      else out += ' ';
      i += 2;
      continue;
    }

    /* Command name */
    const nameMatch = /^([A-Za-z]+)(\*?)/.exec(raw.slice(i + 1));
    if (!nameMatch) {
      if (visual) out += tokenSpan('raw-token', '\\', '\\');
      else out += '\\';
      i += 1;
      continue;
    }
    const cmd = nameMatch[1];
    const star = nameMatch[2] || '';
    const cmdEnd = i + 1 + nameMatch[0].length;

    /* Formatting commands */
    const fmt = FORMATTING[cmd];
    if (fmt) {
      const arg = raw[cmdEnd] === '{' ? readBraceArg(raw, cmdEnd) : null;
      if (arg) {
        const inner = latexToHtml(arg.inner, ctx);
        const dataCmd = ' data-cmd="' + fmt.cmd + '"';
        out += '<' + fmt.tag + dataCmd + '>' + inner + '</' + fmt.tag + '>';
        i = arg.end;
        continue;
      }
    }

    /* Citations */
    if (CITE_COMMANDS.has(cmd)) {
      const optional = readOptionalArgs(raw, cmdEnd);
      const arg = readBraceArg(raw, optional.end);
      if (arg) {
        const keys = arg.inner.split(',').map((k) => k.trim()).filter(Boolean);
        const rawToken = raw.slice(i, arg.end);
        const label = ctx.citeLabel(keys);
        const title = ctx.citeTitle ? ctx.citeTitle(keys) : rawToken;
        if (visual) out += tokenSpan('cite', rawToken, escapeHtml(label), title);
        else out += paperSpan('cite', escapeHtml(label), title);
        i = arg.end;
        continue;
      }
    }

    /* References */
    if (REF_COMMANDS.has(cmd)) {
      const arg = raw[cmdEnd] === '{' ? readBraceArg(raw, cmdEnd) : null;
      if (arg) {
        const key = arg.inner.trim();
        const rawToken = raw.slice(i, arg.end);
        const label = ctx.refLabel(key);
        if (visual) out += tokenSpan('ref', rawToken, escapeHtml(label), rawToken);
        else out += paperSpan('ref', escapeHtml(label), rawToken);
        i = arg.end;
        continue;
      }
    }

    if (cmd === 'label') {
      const arg = raw[cmdEnd] === '{' ? readBraceArg(raw, cmdEnd) : null;
      if (arg) {
        if (visual) {
          out += '<span class="latex-invisible" data-latex="' + escapeAttr(raw.slice(i, arg.end)) + '" contenteditable="false"></span>';
        }
        i = arg.end;
        continue;
      }
    }

    if (cmd === 'quad' || cmd === 'qquad') {
      const rawToken = '\\' + cmd + star;
      if (visual) {
        out += '<span class="latex-quad" data-latex="' + escapeAttr(rawToken) + '" contenteditable="false">&nbsp;&nbsp;</span>';
      } else {
        out += '<span class="paper-quad"></span>';
      }
      i = cmdEnd;
      continue;
    }

    if (INVISIBLE_COMMANDS.has(cmd)) {
      const rawToken = '\\' + cmd + star;
      if (visual) out += '<span class="latex-invisible" data-latex="' + escapeAttr(rawToken) + '" contenteditable="false"></span>';
      i = cmdEnd;
      continue;
    }

    /* Unknown command: preserve raw in visual mode, render inner text on paper */
    let cursor = cmdEnd;
    let rawEnd = cmdEnd;
    let innerArg: string | null = null;
    for (let guard = 0; guard < 3; guard += 1) {
      let probe = cursor;
      while (probe < raw.length && /\s/.test(raw[probe])) probe += 1;
      if (raw[probe] === '[') {
        const opt = readOptionalArgs(raw, cursor);
        if (opt.found) {
          cursor = opt.end;
          rawEnd = opt.end;
          continue;
        }
        break;
      }
      if (raw[probe] === '{') {
        const arg = readBraceArg(raw, cursor);
        if (arg) {
          innerArg = arg.inner;
          cursor = arg.end;
          rawEnd = arg.end;
          break;
        }
        break;
      }
      break;
    }
    const rawToken = raw.slice(i, rawEnd);
    if (visual) {
      out += tokenSpan('raw-token', rawToken, escapeHtml(rawToken));
    } else if (innerArg !== null) {
      out += latexToHtml(innerArg, ctx);
    }
    i = rawEnd;
  }

  return out;
}

/** Serialize a contentEditable DOM subtree back into LaTeX source. */
export function htmlToLatex(root: HTMLElement): string {
  const walk = (node: Node): string => {
    if (node.nodeType === 3) {
      return (node.nodeValue ?? '').replace(/\u00a0/g, ' ');
    }
    if (node.nodeType !== 1) return '';
    const el = node as HTMLElement;
    const raw = el.getAttribute('data-latex');
    if (raw !== null) return raw;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') return '\\\\';
    const inner = Array.from(el.childNodes).map(walk).join('');
    if (tag === 'strong' || tag === 'b') return '\\textbf{' + inner + '}';
    if (tag === 'em') return '\\emph{' + inner + '}';
    if (tag === 'i') return (el.getAttribute('data-cmd') === 'textit' ? '\\textit{' : '\\emph{') + inner + '}';
    if (tag === 'u') return '\\underline{' + inner + '}';
    if (tag === 'code') return '\\texttt{' + inner + '}';
    return inner;
  };
  let out = '';
  for (const child of Array.from(root.childNodes)) out += walk(child);
  return out;
}

/** Plain text version of an inline LaTeX paragraph (used by bilingual drafts). */
export function latexToPlainText(
  raw: string,
  options?: { citeNumber?: (key: string) => number | undefined; refLabel?: (key: string) => string },
): string {
  if (!raw) return '';
  let text = raw;
  text = text.replace(/\\cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]*)\}/g, (_m, keys: string) => {
    const list = keys
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean)
      .map((k) => {
        const n = options?.citeNumber?.(k);
        return n !== undefined ? String(n) : '?';
      });
    return '[' + list.join(', ') + ']';
  });
  text = text.replace(/\\(?:ref|autoref|eqref|pageref)\{([^}]*)\}/g, (_m, key: string) => options?.refLabel?.(key.trim()) ?? '??');
  for (let i = 0; i < 4; i += 1) {
    text = text.replace(/\\(?:textbf|emph|textit|underline|texttt|textsc|textrm|textsf|mbox)\s*\{([^{}]*)\}/g, '$1');
  }
  text = text.replace(/\\(?:noindent|small|footnotesize|scriptsize|normalsize|centering|maketitle|par|hfill|relax)\b/g, '');
  text = text.replace(/\\(?:quad|qquad)\b/g, ' ');
  text = text.replace(/\\\\/g, ' ');
  text = text.replace(/\\[,;! ]/g, ' ');
  text = text.replace(/\\([%&#_{}$])/g, '$1');
  text = text.replace(/~/g, ' ');
  text = text.replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, '');
  text = text.replace(/[{}]/g, '');
  text = text.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  return text;
}
