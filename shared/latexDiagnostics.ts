import type { DiagnosticCategory, DiagnosticSeverity, LatexDiagnostic } from './contracts';

export interface LatexLogParseOptions {
  /** Project-relative POSIX paths that exist in the project. */
  projectFiles?: string[];
  /** Compile working directory (absolute path) used while producing the log. */
  workDir?: string;
  /**
   * Project-relative directory that was used as the compile cwd (e.g. "paper"
   * when main.tex was located at paper/main.tex). Used to map SyncTeX-style
   * relative paths such as "./sections/intro.tex" back to project paths.
   */
  sourcePrefix?: string;
  mainFile?: string;
}

interface FileFrame {
  kind: 'file' | 'other';
  raw?: string;
  mapped?: string;
}

interface PendingError {
  severity: DiagnosticSeverity;
  category: DiagnosticCategory;
  message: string;
  raw: string;
  file?: string;
  line?: number;
  reliable: boolean;
  source?: LatexDiagnostic['source'];
  order: number;
}

interface RawDiagnostic extends PendingError {
  /** Physical log line index where this diagnostic started. */
  pushedAt: number;
}

const KNOWN_FILE_EXT = /\.(?:tex|sty|cls|bib|bbl|aux|def|cfg|clo|fd|ldf|bbx|cbx|lbx|toc|out|bcf|log|pdf|png|jpe?g|svg|eps|ltx|dtx|ins|mk|txt|md|bst)$/i;

/**
 * TeX wraps log lines at max_print_line (79 by default; EasyTex's local service
 * sets 1000). A line at/above this width ending in a non-space character is
 * treated as a hard-wrapped fragment and rejoined without an inserted space.
 */
const HARD_WRAP_MIN_LEN = 72;

/** Maximum distance (in physical log lines) an error may wait for its l.N / Emergency stop context. */
const ERROR_CONTEXT_WINDOW = 30;

const STRUCTURAL_LINE_RE =
  /^(?:l\.\d+(?:\s|$)|!|\(|\)|\[|Overfull\b|Underfull\b|LaTeX(?: Font)?\s+(?:Warning|Error|Info)\b|Package\s+\S+\s+(?:Warning|Error|Info)\b|Class\s+\S+\s+(?:Warning|Error|Info)\b|Output written\b|Transcript written\b|Here is how much\b|This is (?:pdfTeX|XeTeX|LuaHBTeX|LuaTeX|TeX)\b|See the\b|Type\s+H\b|For immediate help\b|Try typing\b|If that\b|A font\b|Check the spelling\b|When in doubt\b|<[^>]+>|[^\s].*:\d+:)/;

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/');
}

function stripQuotes(value: string): string {
  return value.replace(/^["']+|["']+$/g, '');
}

function normalizeProjectPath(value: string): string {
  return normalizeSlashes(value).replace(/^\.\//, '');
}

function looksLikeFileToken(token: string): boolean {
  const t = stripQuotes(token);
  if (!t || t.startsWith('http://') || t.startsWith('https://')) return false;
  if (/^[a-zA-Z]:[\\/]/.test(t)) return true;
  if (t.includes('/') || t.includes('\\')) return true;
  return KNOWN_FILE_EXT.test(t);
}

function mapLoggedFile(raw: string, options: LatexLogParseOptions): string | undefined {
  const projectFiles = (options.projectFiles ?? []).map(normalizeProjectPath);
  const projectSet = new Set(projectFiles);
  let value = normalizeSlashes(stripQuotes(raw.trim()));
  if (!value) return undefined;

  const isAbsolute = /^[a-zA-Z]:\//.test(value) || value.startsWith('/');
  if (isAbsolute) {
    let stripped = false;
    if (options.workDir) {
      const workDir = normalizeSlashes(options.workDir).replace(/\/+$/, '');
      const lowerWork = workDir.toLowerCase();
      const lowerValue = value.toLowerCase();
      if (lowerValue.startsWith(lowerWork + '/')) {
        value = value.slice(workDir.length + 1);
        stripped = true;
      } else if (lowerValue === lowerWork) {
        return undefined;
      }
    }
    if (!stripped) {
      // Absolute path outside the compile work directory: only accept an
      // unambiguous suffix match against a known project file (e.g. TeX
      // canonicalised a path differently).
      const lowerValue = value.toLowerCase();
      const candidates = projectFiles
        .filter((p) => lowerValue.endsWith('/' + p.toLowerCase()))
        .sort((a, b) => b.length - a.length);
      return candidates[0];
    }
  }

  value = value.replace(/^\.\//, '');
  // Relative to the compile cwd: prepend sourcePrefix and verify against project files.
  const prefix = normalizeSlashes(options.sourcePrefix ?? '').replace(/^\/+|\/+$/g, '');
  const mapped = (prefix ? prefix + '/' + value : value).replace(/^\.\//, '');
  if (projectSet.size === 0) return mapped;
  if (projectSet.has(mapped)) return mapped;
  // Some tools emit paths relative to the project root even when compiling in a subdir.
  if (projectSet.has(value)) return value;
  return undefined;
}

function cleanLine(line: string): string {
  return line.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
}

function isFileStackToken(text: string, start: number): { token: string; end: number } | null {
  let i = start;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (i >= text.length) return null;
  let j = i;
  while (j < text.length && !/[\s()]/.test(text[j])) j++;
  let token = text.slice(i, j);
  if (!token) return null;
  // Handle quoted paths with spaces (rare).
  if (token.startsWith('"') && !token.endsWith('"')) {
    const close = text.indexOf('"', i + 1);
    if (close > i) {
      token = text.slice(i + 1, close);
      j = close + 1;
    }
  }
  token = stripQuotes(token).replace(/[.,;:]+$/, '');
  if (!looksLikeFileToken(token)) return null;
  return { token, end: j };
}

function scanFileStack(line: string, stack: FileFrame[], options: LatexLogParseOptions): void {
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '(') {
      const found = isFileStackToken(line, i + 1);
      if (found) {
        const mapped = mapLoggedFile(found.token, options);
        stack.push({ kind: 'file', raw: found.token, mapped });
        i = found.end;
        continue;
      }
      stack.push({ kind: 'other' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      if (stack.length) stack.pop();
      i += 1;
      continue;
    }
    i += 1;
  }
}

function topProjectFile(stack: FileFrame[]): string | undefined {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].kind === 'file') return stack[i].mapped;
    // Do not look through non-file parentheses: context would be ambiguous.
    return undefined;
  }
  return undefined;
}

function parseInputLine(text: string): number | undefined {
  // Only explicit TeX line references count; never infer a line from a bare
  // "file:line" fragment inside a message.
  const patterns = [
    /on input line (\d+)/i,
    /at lines? (\d+)(?:--\d+)?/i,
    /detected at line (\d+)/i,
    /in paragraph at lines (\d+)/i,
    /in alignment at lines (\d+)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Math.max(1, Number(match[1]));
  }
  return undefined;
}

function cleanupMessage(message: string): string {
  return message
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}

function extractMissingFile(message: string): string | undefined {
  const patterns = [
    /File\s+`([^']+)'/, 
    /File\s+'([^']+)'/,
    /File\s+"([^"]+)"/,
    /I can't find file\s+`([^']+)'/,
    /I can't find file\s+'([^']+)'/,
    /I couldn't open (?:database|style) file\s+[`'"]?([^\s'"]+)/i,
  ];
  for (const pattern of patterns) {
    const match = message.match(pattern);
    if (match) return match[1];
  }
  return undefined;
}

function packageContext(text: string): string | undefined {
  const match = text.match(/^(?:Package|Class)\s+(\S+)\s+(?:Warning|Error|Info)\b/);
  if (match) return match[1];
  if (/^LaTeX Font Warning\b/.test(text)) return 'Font';
  if (/^LaTeX (?:Warning|Error)\b/.test(text)) return 'LaTeX';
  return undefined;
}

function isStructuralLogLine(rawLine: string): boolean {
  return STRUCTURAL_LINE_RE.test(rawLine.trimStart());
}

interface ContinuationBlock {
  message: string;
  raw: string;
  nextIndex: number;
}

/**
 * Join the continuation lines that belong to one diagnostic message, without
 * ever swallowing the next construct or unrelated log line:
 *  - same-package `(pkg) ...` continuation lines (e.g. (hyperref), (Font));
 *  - hard-wrapped lines produced by TeX's max_print_line (rejoined verbatim);
 *  - indented continuation lines from `\MessageBreak`.
 */
function collectContinuation(
  lines: string[],
  startIndex: number,
  initialMessage: string,
  initialRawLine: string,
  pkg: string | undefined,
  hardWrap = true,
): ContinuationBlock {
  let message = initialMessage;
  const rawLines: string[] = [initialRawLine.trim()];
  let prevRaw = initialRawLine;
  let i = startIndex;
  while (i < lines.length) {
    const nextRaw = lines[i];
    const trimmed = nextRaw.trim();
    if (!trimmed) break;

    // 1) Same-package continuation, e.g. "(hyperref) removing ... on input line 4.".
    const pkgMatch = nextRaw.match(/^\(([^)]+)\)\s*(.*)$/);
    if (pkg && pkgMatch && pkgMatch[1] === pkg) {
      const rest = pkgMatch[2].trim();
      if (rest) message = message ? message + ' ' + rest : rest;
      rawLines.push(trimmed);
      prevRaw = nextRaw;
      i += 1;
      continue;
    }

    // 2) Never swallow the next construct, error context or new message.
    if (isStructuralLogLine(nextRaw)) break;

    // 3) Hard-wrapped log line: join without inventing a space.
    if (hardWrap && prevRaw.length >= HARD_WRAP_MIN_LEN && !/\s$/.test(prevRaw)) {
      if (/^\s/.test(nextRaw) || !message) {
        message = message ? message + ' ' + trimmed : trimmed;
      } else {
        message += nextRaw.replace(/\s+$/, '');
      }
      rawLines.push(trimmed);
      prevRaw = nextRaw;
      i += 1;
      continue;
    }

    // 4) Classic indented continuation (\MessageBreak output).
    if (/^\s{2,}\S/.test(nextRaw)) {
      message = message ? message + ' ' + trimmed : trimmed;
      rawLines.push(trimmed);
      prevRaw = nextRaw;
      i += 1;
      continue;
    }

    // 5) Anything else is not reliably part of this message.
    break;
  }
  return { message: cleanupMessage(message), raw: rawLines.join('\n'), nextIndex: i };
}

export function classifyError(message: string): DiagnosticCategory {
  const msg = message;
  if (/File\s+[`'"][^`'"]+[`'"]\s+not found/i.test(msg)) {
    const file = extractMissingFile(msg) ?? '';
    if (/\.(?:sty|cls)$/i.test(file)) return 'missing-package';
    return 'missing-file';
  }
  if (/I can't find file/i.test(msg)) {
    const file = extractMissingFile(msg) ?? '';
    return /\.(?:sty|cls)$/i.test(file) ? 'missing-package' : 'missing-file';
  }
  if (/couldn't open style file/i.test(msg)) return 'missing-package';
  if (/couldn't open database file/i.test(msg)) return 'missing-file';
  if (/not found/i.test(msg) && /\.(?:sty|cls)\b/i.test(msg)) return 'missing-package';
  if (/not found/i.test(msg) && /\.(?:png|jpe?g|pdf|svg|eps|bmp|gif|tiff?)\b/i.test(msg)) return 'missing-file';
  if (/Font\b.*not loadable|Metric \(TFM\) file|fontspec Error|The font .* cannot be found|cannot be found.*font|LaTeX Font Warning/i.test(msg)) {
    return 'font';
  }
  if (/Citation\s+.*undefined/i.test(msg)) return 'undefined-citation';
  if (/Reference\s+.*undefined/i.test(msg)) return 'undefined-reference';
  if (/Undefined control sequence|Missing \$|Extra \}|Runaway argument|Paragraph ended before|Misplaced|Illegal unit|Emergency stop|LaTeX Error|Package .* Error|Class .* Error|Bad math environment|Double superscript|Double subscript|Missing|Environment .* undefined/i.test(msg)) {
    return 'syntax';
  }
  return 'syntax';
}

/**
 * Parse a LaTeX .log file into structured diagnostics.
 *
 * Mapping policy (conservative):
 *  - file-line-error entries ("path:line: message") map directly when the path
 *    resolves to a known project file (or, without projectFiles, is a relative
 *    path).
 *  - LaTeX/package warnings, font warnings and Overfull/Underfull boxes map to
 *    the current project file only when the file-stack context is unambiguous
 *    (top frame is a project file, not a package or generated file) AND the
 *    message carries an explicit "on input line N" / "at lines N--M".
 *  - A preceding bang error receives its line from the following `l.N` context
 *    or from a file-line "Emergency stop" entry; an Emergency stop location is
 *    only attached when it resolves to a project file.
 *  - Summary warnings ("There were undefined references", "Label(s) may have
 *    changed") are always unfiled.
 *  - Anything else keeps its raw log text with reliable=false and NO file/line.
 *  - Duplicate missing-file warning/error pairs keep the error only.
 *  - `Package epstopdf Warning: Shell escape feature is not enabled.` is
 *    suppressed because EasyTex deliberately disables shell escape; the raw
 *    Build Log still contains the physical line.
 */
export function parseLatexLog(rawLog: string, options: LatexLogParseOptions = {}): LatexDiagnostic[] {
  const text = String(rawLog ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').map(cleanLine);
  const stack: FileFrame[] = [];
  const collected: RawDiagnostic[] = [];
  const pendingErrors: RawDiagnostic[] = [];
  let order = 0;

  const pushDiag = (diag: Omit<RawDiagnostic, 'order' | 'pushedAt'>, atLine: number): RawDiagnostic => {
    const item: RawDiagnostic = { ...diag, order: order++, pushedAt: atLine };
    collected.push(item);
    return item;
  };

  /** Expire pending error context after a bounded window. */
  const expirePending = (currentIndex: number): void => {
    while (pendingErrors.length && currentIndex - pendingErrors[0].pushedAt > ERROR_CONTEXT_WINDOW) {
      pendingErrors.shift();
    }
  };

  for (let idx = 0; idx < lines.length; idx += 1) {
    const startIdx = idx;
    const line = lines[idx];
    expirePending(idx);
    if (!line.trim()) continue;
    // Skip log preamble boilerplate before the document body.
    if (/^This is (?:pdfTeX|XeTeX|LuaHBTeX|LuaTeX|TeX)/i.test(line)) {
      continue;
    }
    // File stack must be updated in log order before interpreting the line's
    // warnings, so opens on this line count for subsequent lines.
    scanFileStack(line, stack, options);

    // ---- Explicit TeX error contexts ("l.N ...") ----
    const lMatch = line.match(/^l\.(\d+)\s?(.*)$/);
    if (lMatch) {
      const lineNo = Math.max(1, Number(lMatch[1]));
      const target = [...pendingErrors].reverse().find((item) => item.line === undefined);
      if (target) {
        target.line = lineNo;
        if (target.file) target.reliable = true;
        if (lMatch[2] && lMatch[2].trim()) {
          target.raw = cleanupMessage(target.raw + ' | ' + line.trim());
        }
      }
      pendingErrors.length = 0;
      continue;
    }

    // ---- File-line errors: ./sections/intro.tex:12: Undefined control sequence. ----
    const fileLine = line.match(/^(.+?):(\d+):\s*(.+)$/);
    if (fileLine && !fileLine[1].startsWith('!') && !/^https?:/i.test(fileLine[1]) && looksLikeFileToken(fileLine[1])) {
      const rawPath = fileLine[1];
      const lineNo = Math.max(1, Number(fileLine[2]));
      const firstMessage = fileLine[3].trim();

      // "Emergency stop" / "Fatal error occurred" duplicate the primary error.
      // They often carry the only reliable source location for a preceding
      // bang error (e.g. a missing package), so attach that location first.
      if (/^(?:Emergency stop\.?|==> Fatal error occurred)/i.test(firstMessage)) {
        const target = [...pendingErrors].reverse().find((item) => item.line === undefined || item.file === undefined);
        if (target) {
          const mappedStop = mapLoggedFile(rawPath, options);
          if (mappedStop) {
            target.file = mappedStop;
            if (target.line === undefined) target.line = lineNo;
          }
          target.reliable = Boolean(target.file && target.line !== undefined);
        }
        continue;
      }

      const joined = collectContinuation(lines, idx + 1, firstMessage, line, packageContext(firstMessage));
      idx = joined.nextIndex - 1;
      const message = joined.message;
      const mapped = mapLoggedFile(rawPath, options);
      const category = classifyError(message);
      const source: LatexDiagnostic['source'] = /^Package\s+\S+/.test(message) && /biblatex|biber/i.test(line) ? 'biber' : 'latex';
      pendingErrors.length = 0;
      const item = pushDiag(
        {
          severity: 'error',
          category,
          message,
          raw: joined.raw,
          file: mapped,
          line: mapped ? lineNo : undefined,
          reliable: Boolean(mapped),
          source,
        },
        startIdx,
      );
      pendingErrors.push(item);
      continue;
    }

    // ---- Bang errors: ! LaTeX Error: ..., ! Undefined control sequence. ----
    if (/^!\s+/.test(line)) {
      const initialMessage = cleanupMessage(line.replace(/^!\s*/, ''));
      if (/^(?:==> Fatal error occurred|Emergency stop\.?)/i.test(initialMessage)) continue;
      const joined = collectContinuation(lines, idx + 1, initialMessage, line, packageContext(initialMessage));
      idx = joined.nextIndex - 1;
      const fullMessage = cleanupMessage(joined.message);
      const contextFile = topProjectFile(stack);
      const category = classifyError(fullMessage);
      pendingErrors.length = 0;
      const item = pushDiag(
        {
          severity: 'error',
          category,
          message: fullMessage,
          raw: joined.raw,
          file: contextFile,
          reliable: false, // line comes from a following l.N / Emergency stop context
          source: 'latex',
        },
        startIdx,
      );
      pendingErrors.push(item);
      continue;
    }

    // ---- LaTeX / Package / Class / Font warnings ----
    const warningMatch = line.match(/^(LaTeX(?: Font)? Warning|Package\s+\S+\s+Warning|Class\s+\S+\s+Warning):\s*(.*)$/);
    if (warningMatch) {
      const kind = warningMatch[1];
      const joined = collectContinuation(lines, idx + 1, warningMatch[2].trim(), line, packageContext(kind));
      idx = joined.nextIndex - 1;
      const message = joined.message;
      const raw = joined.raw;

      // Expected policy noise: EasyTex deliberately compiles with shell escape
      // disabled (-no-shell-escape + shell_escape=f), so epstopdf always reports
      // "Shell escape feature is not enabled." It is not actionable for the user;
      // suppress it from structured diagnostics only. The raw Build Log still
      // contains the physical line.
      if (/^Package\s+epstopdf\s+Warning$/.test(kind) && /^Shell escape feature is not enabled\b/i.test(message)) {
        continue;
      }

      const contextFile = topProjectFile(stack);
      const inputLine = parseInputLine(message);
      const isFont = /^LaTeX Font Warning$/.test(kind);

      // Summary warnings are always unfiled: they describe the whole run.
      if (/There were undefined references\b/i.test(message)) {
        pushDiag({ severity: 'warning', category: 'undefined-reference', message, raw, reliable: false, source: 'latex' }, startIdx);
        continue;
      }
      if (/There were undefined citations\b/i.test(message)) {
        pushDiag({ severity: 'warning', category: 'undefined-citation', message, raw, reliable: false, source: 'latex' }, startIdx);
        continue;
      }
      if (/Label\(s\) may have changed/i.test(message) || /Rerun to get (?:cross-references|citations) right/i.test(message)) {
        pushDiag({ severity: 'warning', category: 'other', message, raw, reliable: false, source: 'latex' }, startIdx);
        continue;
      }

      if (/Citation\s+.*undefined/i.test(message)) {
        const reliable = Boolean(contextFile && inputLine);
        pushDiag(
          {
            severity: 'warning',
            category: 'undefined-citation',
            message,
            raw,
            file: reliable ? contextFile : undefined,
            line: reliable ? inputLine : undefined,
            reliable,
            source: 'latex',
          },
          startIdx,
        );
        continue;
      }
      if (/Reference\s+.*undefined/i.test(message)) {
        const reliable = Boolean(contextFile && inputLine);
        pushDiag(
          {
            severity: 'warning',
            category: 'undefined-reference',
            message,
            raw,
            file: reliable ? contextFile : undefined,
            line: reliable ? inputLine : undefined,
            reliable,
            source: 'latex',
          },
          startIdx,
        );
        continue;
      }

      const missingAssetFile = extractMissingFile(message);
      const missingAsset = Boolean(missingAssetFile) && /not found/i.test(message);
      const isCitation = /Citation/i.test(message) && /undefined/i.test(message);
      const category: DiagnosticCategory = isFont
        ? 'font'
        : missingAsset
          ? /\.(?:sty|cls)$/i.test(missingAssetFile ?? '')
            ? 'missing-package'
            : 'missing-file'
          : isCitation
            ? 'undefined-citation'
            : 'other';
      const reliable = Boolean(contextFile && inputLine);
      pushDiag(
        {
          severity: 'warning',
          category,
          message,
          raw,
          file: reliable ? contextFile : undefined,
          line: reliable ? inputLine : undefined,
          reliable,
          source: 'latex',
        },
        startIdx,
      );
      continue;
    }

    // ---- Overfull / Underfull boxes ----
    const boxMatch = line.match(/^(Overfull|Underfull)\s+\\[hv]box\s*(.*)$/);
    if (boxMatch) {
      // Box diagnostics are followed by the offending content line (e.g. \OT1/...),
      // not by a wrapped message; only indented continuations are joined.
      const joined = collectContinuation(lines, idx + 1, line.trim(), line, undefined, false);
      idx = joined.nextIndex - 1;
      const full = cleanupMessage(joined.message);
      const contextFile = topProjectFile(stack);
      const lineNo = parseInputLine(full);
      const reliable = Boolean(contextFile && lineNo);
      pushDiag(
        {
          severity: 'warning',
          category: 'box',
          message: full,
          raw: joined.raw,
          file: reliable ? contextFile : undefined,
          line: reliable ? lineNo : undefined,
          reliable,
          source: 'latex',
        },
        startIdx,
      );
      continue;
    }

    // ---- BibTeX / Biber messages that may appear in combined output ----
    if (/^\s*Warning--I didn't find a database entry for/i.test(line)) {
      pushDiag(
        {
          severity: 'warning',
          category: 'undefined-citation',
          message: cleanupMessage(line.trim()),
          raw: cleanupMessage(line.trim()),
          reliable: false,
          source: 'bibtex',
        },
        startIdx,
      );
      continue;
    }
    if (/I couldn't open (?:database file|style file)/i.test(line)) {
      pushDiag(
        {
          severity: 'error',
          category: /style file/i.test(line) ? 'missing-package' : 'missing-file',
          message: cleanupMessage(line.trim()),
          raw: cleanupMessage(line.trim()),
          reliable: false,
          source: 'bibtex',
        },
        startIdx,
      );
      continue;
    }
    if (/^ERROR\s+-\s+/.test(line)) {
      pushDiag(
        {
          severity: 'error',
          category: 'other',
          message: cleanupMessage(line.trim()),
          raw: cleanupMessage(line.trim()),
          reliable: false,
          source: 'biber',
        },
        startIdx,
      );
      continue;
    }
  }

  // ---- Post-processing & dedupe ----
  const errorsByMissingAsset = new Map<string, RawDiagnostic>();
  for (const item of collected) {
    if (item.severity === 'error' && item.category === 'missing-file') {
      const asset = extractMissingFile(item.message);
      if (asset) errorsByMissingAsset.set(asset.toLowerCase(), item);
    }
  }
  const seen = new Set<string>();
  let deduped = collected.filter((item) => {
    // Duplicate missing-file warning/error pairs keep the error only.
    if (item.severity === 'warning' && item.category === 'missing-file') {
      const asset = extractMissingFile(item.message);
      if (asset && errorsByMissingAsset.has(asset.toLowerCase())) return false;
    }
    const key = [item.severity, item.category, item.file ?? '', item.line ?? '', cleanupMessage(item.message).toLowerCase()].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Drop generic summary warnings when concrete per-key diagnostics exist.
  const isSummaryRef = (d: RawDiagnostic): boolean => /There were undefined (?:references|citations)\b/i.test(d.message);
  const hasSpecificRefs = deduped.some((d) => d.category === 'undefined-reference' && !isSummaryRef(d));
  const hasSpecificCites = deduped.some((d) => d.category === 'undefined-citation' && !isSummaryRef(d));
  deduped = deduped.filter((item) => {
    // LaTeX reports a single "There were undefined references." summary even
    // when only citations are undefined, so either specific class clears it.
    if (/There were undefined references\b/i.test(item.message) && (hasSpecificRefs || hasSpecificCites)) return false;
    if (/There were undefined citations\b/i.test(item.message) && hasSpecificCites) return false;
    return true;
  });

  // Errors first (stable), then warnings (stable).
  const sorted = [...deduped].sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1;
    return a.order - b.order;
  });

  return sorted.map((item, index) => {
    const mapped = Boolean(item.reliable && item.file && item.line !== undefined);
    const diag: LatexDiagnostic = {
      id: 'diag-' + (index + 1),
      severity: item.severity,
      category: item.category,
      message: cleanupMessage(item.message),
      raw: item.raw,
      reliable: mapped,
    };
    if (mapped && item.file && item.line !== undefined) {
      diag.file = item.file;
      diag.line = item.line;
    }
    if (item.source) diag.source = item.source;
    return diag;
  });
}

/** Convenience summary used by tests and UI badges. */
export function countDiagnostics(diagnostics: LatexDiagnostic[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const d of diagnostics) {
    if (d.severity === 'error') errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}
