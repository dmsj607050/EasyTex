import { describe, expect, it } from 'vitest';
import {
  BENIGN_COMMANDS,
  COMPILE_FIX_ALLOWED_NEW_COMMANDS,
  FORBIDDEN_COMMANDS,
  checkAndRestore,
  checkProtectedContent,
  compileFixProtectionOptions,
  formatPlaceholderLegend,
  isBenignCommandName,
  isForbiddenCommandName,
  isKnownCommandName,
  parseUndefinedControlSequences,
  placeholderFor,
  protectedSignature,
  protectionStats,
  restoreFromModel,
  tokenizeForModel,
} from '../shared/latexProtection';

function violationKinds(original: string, suggested: string, options?: Parameters<typeof checkProtectedContent>[2]): string[] {
  return checkProtectedContent(original, suggested, options).violations.map((v) => v.kind);
}

/* ========================================================================== */
/* 1. Tokenization                                                             */
/* ========================================================================== */

describe('tokenizeForModel — placeholders and protected kinds', () => {
  it('replaces protected spans with stable ⟦E#⟧ placeholders in order', () => {
    const text = 'We achieve 95\\% accuracy with \\cite{smith2024} on 3 datasets.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.id, t.placeholder, t.kind, t.protected])).toEqual([
      ['E1', '⟦E1⟧', 'percent', true],
      ['E2', '⟦E2⟧', 'cite', true],
      ['E3', '⟦E3⟧', 'number', true],
    ]);
    expect(result.promptText).toBe('We achieve ⟦E1⟧ accuracy with ⟦E2⟧ on ⟦E3⟧ datasets.');
    expect(result.promptText).not.toContain('95');
    expect(result.promptText).not.toContain('cite');
    expect(result.protectedKinds).toEqual(['percent', 'cite', 'number']);
    expect(result.issues).toEqual([]);
    expect(placeholderFor(7)).toBe('⟦E7⟧');
  });

  it('is deterministic across repeated calls', () => {
    const text = 'Results: 95\\% on \\cite{a} with $x^2$ and \\ref{fig:1}.';
    expect(tokenizeForModel(text)).toEqual(tokenizeForModel(text));
    expect(tokenizeForModel(text).promptText).toBe('Results: ⟦E1⟧ on ⟦E2⟧ with ⟦E3⟧ and ⟦E4⟧.');
  });

  it('returns empty tokens and no issues for plain prose or empty input', () => {
    expect(tokenizeForModel('')).toEqual({ promptText: '', tokens: [], protectedKinds: [], issues: [] });
    expect(tokenizeForModel('Plain prose without LaTeX.')).toEqual({
      promptText: 'Plain prose without LaTeX.',
      tokens: [],
      protectedKinds: [],
      issues: [],
    });
  });
});

describe('tokenizeForModel — math', () => {
  it('protects all math delimiters as whole math tokens', () => {
    const text = 'Inline $a^2 + b$ and display $$c = d$$ and paren \\(e\\) and bracket \\[f\\] plus \\$5.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['math', '$a^2 + b$'],
      ['math', '$$c = d$$'],
      ['math', '\\(e\\)'],
      ['math', '\\[f\\]'],
      ['escape', '\\$'],
      ['number', '5'],
    ]);
    expect(result.promptText).toBe('Inline ⟦E1⟧ and display ⟦E2⟧ and paren ⟦E3⟧ and bracket ⟦E4⟧ plus ⟦E5⟧⟦E6⟧.');
    expect(result.issues).toEqual([]);
  });

  it('handles escaped dollars inside math', () => {
    const result = tokenizeForModel('Cost $a \\$ b$ is fixed.');
    expect(result.tokens.map((t) => t.raw)).toEqual(['$a \\$ b$']);
    expect(result.promptText).toBe('Cost ⟦E1⟧ is fixed.');
  });

  it('protects equation/align/gather environments as whole blocks including labels and nested envs', () => {
    const text =
      'Before \\begin{equation}\\label{eq:1} E = mc^2 \\end{equation} middle ' +
      '\\begin{align} a &= b \\\\ c &= d \\end{align} after ' +
      '\\begin{gather} x = 1 \\end{gather}.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => t.kind)).toEqual(['math', 'math', 'math']);
    expect(result.tokens[0].raw).toBe('\\begin{equation}\\label{eq:1} E = mc^2 \\end{equation}');
    expect(result.tokens[1].raw).toBe('\\begin{align} a &= b \\\\ c &= d \\end{align}');
    expect(result.tokens[2].raw).toBe('\\begin{gather} x = 1 \\end{gather}');
    expect(result.promptText).toBe('Before ⟦E1⟧ middle ⟦E2⟧ after ⟦E3⟧.');
    expect(result.issues).toEqual([]);

    const nested = tokenizeForModel('\\begin{equation}\\begin{aligned} a &= b \\\\ c &= d \\end{aligned}\\end{equation}');
    expect(nested.tokens.map((t) => t.kind)).toEqual(['math']);
    expect(nested.issues).toEqual([]);
  });

  it('protects display math with internal line breaks', () => {
    const text = '$$\\begin{aligned} a &= b \\\\[2pt] c &= d \\end{aligned}$$';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => t.kind)).toEqual(['math']);
    expect(result.tokens[0].raw).toBe(text);
    expect(result.issues).toEqual([]);
  });
});

describe('tokenizeForModel — citations, refs, labels', () => {
  it('protects citation commands with optional notes, stars and multiple keys', () => {
    const text = 'Prior work \\citep[see][p.~3]{smith2024,lee2025} and \\citet*{smith2024} and \\nocite{*} agree.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['cite', '\\citep[see][p.~3]{smith2024,lee2025}'],
      ['cite', '\\citet*{smith2024}'],
      ['cite', '\\nocite{*}'],
    ]);
    expect(result.promptText).toBe('Prior work ⟦E1⟧ and ⟦E2⟧ and ⟦E3⟧ agree.');
    expect(result.issues).toEqual([]);
  });

  it('protects cross-reference commands and keeps hyperref link text translatable', () => {
    const text =
      'See \\cref{fig:a,tab:b}, \\ref{sec:intro}, \\eqref{eq:1}, \\autoref{fig:1}, ' +
      '\\crefrange{eq:1}{eq:2} and \\hyperref[sec:intro]{the introduction}.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => t.kind)).toEqual(['ref', 'ref', 'ref', 'ref', 'ref', 'ref']);
    expect(result.tokens[0].raw).toBe('\\cref{fig:a,tab:b}');
    expect(result.tokens[4].raw).toBe('\\crefrange{eq:1}{eq:2}');
    expect(result.tokens[5].raw).toBe('\\hyperref[sec:intro]');
    expect(result.promptText).toContain('⟦E6⟧{the introduction}');
    expect(result.promptText).not.toContain('sec:intro');
    expect(result.issues).toEqual([]);
  });

  it('protects labels', () => {
    const result = tokenizeForModel('Text \\label{sec:intro} more.');
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([['label', '\\label{sec:intro}']]);
    expect(result.promptText).toBe('Text ⟦E1⟧ more.');
  });
});

describe('tokenizeForModel — paths and URLs', () => {
  it('protects includegraphics options+path, input paths and URL commands', () => {
    const text =
      'See \\url{https://example.com/a?x=1&y=2}, \\href{https://example.com}{the site}, ' +
      '\\includegraphics[width=0.5\\textwidth]{figs/arch.pdf}; read \\input{sections/intro}; ' +
      'raw URL https://example.org/path.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['url', '\\url{https://example.com/a?x=1&y=2}'],
      ['url', '\\href{https://example.com}{the site}'],
      ['path', '\\includegraphics[width=0.5\\textwidth]{figs/arch.pdf}'],
      ['structure', '\\input{sections/intro}'],
      ['url', 'https://example.org/path'],
    ]);
    expect(result.promptText).toContain('⟦E5⟧.');
    expect(result.issues).toEqual([]);
  });

  it('protects bare URLs and DOIs while trimming sentence punctuation', () => {
    const result = tokenizeForModel('Data at https://example.org/data, doi:10.1000/xyz123.');
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['url', 'https://example.org/data'],
      ['url', 'doi:10.1000/xyz123'],
    ]);
  });
});

describe('tokenizeForModel — numbers, percentages and units', () => {
  it('protects percentages, ranges, decimals, scientific notation, units and ordinals', () => {
    const text =
      'Results: 95\\%, +3.2\\%, 1--5, 10--20\\%, 3.5\\times10^{-3}, 1.5e-5, -2.5\\,ms, 4K, 2D, ' +
      '21st, 1,234.56, 5 GB, 25°C over 5 epochs.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['percent', '95\\%'],
      ['percent', '+3.2\\%'],
      ['number', '1--5'],
      ['percent', '10--20\\%'],
      ['number', '3.5\\times10^{-3}'],
      ['number', '1.5e-5'],
      ['number', '-2.5\\,ms'],
      ['number', '4K'],
      ['number', '2D'],
      ['number', '21st'],
      ['number', '1,234.56'],
      ['number', '5 GB'],
      ['number', '25°C'],
      ['number', '5'],
    ]);
    expect(result.promptText).toContain('⟦E14⟧ epochs.');
  });

  it('does not absorb ordinary words that merely start with a unit letter', () => {
    const result = tokenizeForModel('We test 5 methods on 3 models with 2 metrics.');
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['number', '5'],
      ['number', '3'],
      ['number', '2'],
    ]);
    expect(result.promptText).toBe('We test ⟦E1⟧ methods on ⟦E2⟧ models with ⟦E3⟧ metrics.');
  });

  it('handles identifiers embedded in model names and versions', () => {
    const result = tokenizeForModel('ResNet-50 and GPT-4 and V0.4 and A100 and Llama-3-8B.');
    expect(result.tokens.map((t) => t.raw)).toEqual(['50', '4', '0.4', '100', '3-8B']);
  });
});

describe('tokenizeForModel — escapes and comments', () => {
  it('protects escaped special characters and spacing commands', () => {
    const text = 'A \\% B \\& C \\_ D \\# E \\{x\\} F \\\\ G \\$5 and \\, thin.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['escape', '\\%'],
      ['escape', '\\&'],
      ['escape', '\\_'],
      ['escape', '\\#'],
      ['escape', '\\{'],
      ['escape', '\\}'],
      ['escape', '\\\\'],
      ['escape', '\\$'],
      ['number', '5'],
      ['escape', '\\,'],
    ]);
    expect(result.issues).toEqual([]);
  });

  it('protects comments verbatim to end of line and does not confuse escaped percent with comments', () => {
    const text = 'Accuracy is 95\\% % TODO: check 42\\% and \\cite{hidden}\nSecond line is 50\\% done.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['percent', '95\\%'],
      ['comment', '% TODO: check 42\\% and \\cite{hidden}'],
      ['percent', '50\\%'],
    ]);
    expect(result.promptText).toBe('Accuracy is ⟦E1⟧ ⟦E2⟧\nSecond line is ⟦E3⟧ done.');
    expect(result.issues).toEqual([]);
  });

  it('keeps line-break spacing arguments inside the escape token', () => {
    const result = tokenizeForModel('Line one\\\\[2pt] line two\\\\ line three.');
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['escape', '\\\\[2pt]'],
      ['escape', '\\\\'],
    ]);
  });
});

describe('tokenizeForModel — custom macros and structure', () => {
  it('protects unknown commands together with their immediate arguments', () => {
    const result = tokenizeForModel('We use \\mycmd[opt]{arg} and \\another plus \\LaTeX{} and \\textbf{bold}.');
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['macro', '\\mycmd[opt]{arg}'],
      ['macro', '\\another'],
      ['command', '\\LaTeX'],
      ['command', '\\textbf'],
    ]);
    expect(result.promptText).toBe('We use ⟦E1⟧ and ⟦E2⟧ plus ⟦E3⟧{} and ⟦E4⟧{bold}.');
  });

  it('protects macro definitions and preamble commands as whole structural tokens', () => {
    const text =
      '\\newcommand{\\foo}[2][x]{Hello #1 and #2}\\def\\bar#1{#1!}\\let\\a\\b ' +
      '\\catcode\\`\\@=11';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['structure', '\\newcommand{\\foo}[2][x]{Hello #1 and #2}'],
      ['structure', '\\def\\bar#1{#1!}'],
      ['structure', '\\let\\a\\b'],
      ['structure', '\\catcode\\`\\@=11'],
    ]);
    expect(result.issues).toEqual([]);
  });

  it('keeps section/caption arguments translatable while protecting the command and optional short form', () => {
    const text = '\\section[Short]{Long title}\\caption[Short cap]{A long \\textbf{caption}.}';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['structure', '\\section[Short]'],
      ['structure', '\\caption[Short cap]'],
      ['command', '\\textbf'],
    ]);
    expect(result.promptText).toBe('⟦E1⟧{Long title}⟦E2⟧{A long ⟦E3⟧{caption}.}');
  });

  it('protects item markers, optional labels, footnotes, textcolor prefixes and bibitem keys', () => {
    const text =
      '\\begin{itemize}\\item[Key] First point.\\item Second\\footnote{Note.}\\end{itemize}' +
      '\\textcolor{red}{Warn} \\bibitem[K]{k1} Entry.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['env', '\\begin{itemize}'],
      ['command', '\\item[Key]'],
      ['command', '\\item'],
      ['command', '\\footnote'],
      ['env', '\\end{itemize}'],
      ['command', '\\textcolor{red}'],
      ['command', '\\bibitem[K]{k1}'],
    ]);
    expect(result.promptText).toContain('{Warn}');
    expect(result.promptText).toContain(' First point.');
    expect(result.promptText).not.toContain('Key');
  });

  it('protects author metadata as a whole and heading commands as tokens', () => {
    const result = tokenizeForModel('\\author{Alice \\and Bob}\\title{A Study}\\date{\\today}');
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['structure', '\\author{Alice \\and Bob}'],
      ['structure', '\\title'],
      ['structure', '\\date'],
      ['macro', '\\today'],
    ]);
  });
});

describe('tokenizeForModel — environments, verbatim and preamble', () => {
  it('protects environment markers with structural args and leaves content translatable', () => {
    const text =
      '\\begin{figure}[htbp]\\centering\\includegraphics[width=0.5\\linewidth]{figs/a.png}' +
      '\\caption{A \\textbf{good} result.}\\label{fig:a}\\end{figure}';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['env', '\\begin{figure}[htbp]'],
      ['command', '\\centering'],
      ['path', '\\includegraphics[width=0.5\\linewidth]{figs/a.png}'],
      ['structure', '\\caption'],
      ['command', '\\textbf'],
      ['label', '\\label{fig:a}'],
      ['env', '\\end{figure}'],
    ]);
    expect(result.promptText).toContain('{A ⟦E5⟧{good} result.}');
    expect(result.issues).toEqual([]);
  });

  it('keeps tabular column specs inside the env marker and protects rows/cells', () => {
    const text = '\\begin{table}[t]\\begin{tabular}{lcc}\\hline A & 1 & 2 \\\\ \\hline\\end{tabular}\\end{table}';
    const result = tokenizeForModel(text);
    expect(result.tokens[0].raw).toBe('\\begin{table}[t]');
    expect(result.tokens[1].raw).toBe('\\begin{tabular}{lcc}');
    expect(result.tokens.map((t) => t.kind)).toContain('number');
    expect(result.tokens.map((t) => t.raw)).toContain('\\\\');
    expect(result.tokens.map((t) => t.raw)).toContain('\\end{tabular}');
    expect(result.issues).toEqual([]);
  });

  it('protects verbatim environments as opaque blocks', () => {
    const text = 'Before\\begin{verbatim}a_b $x$ % not a comment\\end{verbatim}After.';
    const result = tokenizeForModel(text);
    expect(result.tokens.map((t) => [t.kind, t.raw])).toEqual([
      ['verbatim', '\\begin{verbatim}a_b $x$ % not a comment\\end{verbatim}'],
    ]);
    expect(result.promptText).toBe('Before⟦E1⟧After.');
    expect(result.issues).toEqual([]);
  });

  it('collapses the whole preamble before \\begin{document} into one structure token', () => {
    const doc =
      '\\documentclass[11pt]{article}\n\\usepackage{amsmath}\n\\newcommand{\\x}{X}\n' +
      '\\begin{document}\nHello \\x.\n\\end{document}\n';
    const result = tokenizeForModel(doc);
    expect(result.tokens.map((t) => t.kind)).toEqual(['structure', 'env', 'macro', 'env']);
    expect(result.tokens[0].raw).toBe('\\documentclass[11pt]{article}\n\\usepackage{amsmath}\n\\newcommand{\\x}{X}\n');
    expect(result.promptText).toBe('⟦E1⟧⟦E2⟧\nHello ⟦E3⟧.\n⟦E4⟧\n');
    expect(result.issues).toEqual([]);
  });

  it('can disable preamble collapsing', () => {
    const doc = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\nHi.\n\\end{document}';
    const result = tokenizeForModel(doc, { protectPreamble: false });
    expect(result.tokens.map((t) => t.kind)).toEqual(['structure', 'structure', 'env', 'env']);
    expect(result.tokens[0].raw).toBe('\\documentclass{article}');
    expect(result.tokens[1].raw).toBe('\\usepackage{amsmath}');
  });
});

describe('tokenizeForModel — unsupported / fragile constructs', () => {
  it('flags \\verb, unbalanced braces and unbalanced math as issues', () => {
    const result = tokenizeForModel('Broken \\textbf{brace and \\verb|x| and $unclosed math.');
    expect(result.tokens.map((t) => t.raw)).toEqual(['\\textbf']);
    const issueKinds = result.issues.map((i) => i.kind);
    expect(issueKinds).toContain('unsupported-structure');
    expect(issueKinds).toContain('unbalanced');
    expect(result.issues.some((i) => i.message.includes('\\verb'))).toBe(true);
    expect(result.issues.some((i) => i.message.includes('math'))).toBe(true);
  });

  it('flags \\lstinline and \\mintinline as fragile', () => {
    expect(tokenizeForModel('Code \\lstinline|a_b| here.').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
    expect(tokenizeForModel('Code \\mintinline{python}|x=1| here.').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
  });

  it('flags unmatched math delimiters and stray closing delimiters', () => {
    expect(tokenizeForModel('Cost is $5.').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
    expect(tokenizeForModel('Display $$x').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
    expect(tokenizeForModel('Text \\) here').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
    expect(tokenizeForModel('Text \\] here').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
  });

  it('flags mismatched and unclosed environments', () => {
    const mismatched = tokenizeForModel('\\begin{itemize}\\item A\\end{enumerate}');
    expect(mismatched.issues.map((i) => i.kind)).toEqual(['env-mismatch', 'env-mismatch']);
    expect(mismatched.issues[0].message).toContain('expected \\end{itemize}');
    expect(mismatched.issues[1].message).toContain('Unclosed environment \\begin{itemize}');

    const unclosed = tokenizeForModel('\\begin{itemize}\\item A');
    expect(unclosed.issues.map((i) => i.kind)).toEqual(['env-mismatch']);

    const strayEnd = tokenizeForModel('Text \\end{itemize}');
    expect(strayEnd.issues.map((i) => i.kind)).toEqual(['env-mismatch']);
  });

  it('flags unclosed math environments and unclosed verbatim blocks', () => {
    const eq = tokenizeForModel('\\begin{equation} a = b');
    expect(eq.issues.some((i) => i.kind === 'unsupported-structure' && i.message.includes('equation'))).toBe(true);
    expect(eq.tokens.map((t) => t.kind)).toEqual(['math']);

    const vb = tokenizeForModel('\\begin{verbatim} code');
    expect(vb.issues.some((i) => i.kind === 'unsupported-structure' && i.message.includes('verbatim'))).toBe(true);
  });

  it('flags unbalanced braces in both directions and stray placeholder brackets', () => {
    expect(tokenizeForModel('Text } here').issues.map((i) => i.kind)).toEqual(['unbalanced']);
    expect(tokenizeForModel('Text { here').issues.map((i) => i.kind)).toEqual(['unbalanced']);
    expect(tokenizeForModel('Text ⟦ here').issues.some((i) => i.kind === 'unsupported-structure')).toBe(true);
  });
});

/* ========================================================================== */
/* 2. Placeholder validation and restoration                                   */
/* ========================================================================== */

describe('restoreFromModel', () => {
  const original = 'As shown in \\cite{smith2024}, accuracy is 95\\% on 3 datasets.';
  const tokens = tokenizeForModel(original).tokens;
  const [p1, p2, p3] = tokens.map((t) => t.placeholder);

  it('restores exact protected raw text and allows reordering placeholders', () => {
    const output = '在' + p3 + '个数据集上达到' + p2 + '，如' + p1 + '所示。';
    const result = restoreFromModel(output, tokens);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.restoredText).toBe('在3个数据集上达到95\\%，如\\cite{smith2024}所示。');
  });

  it('rejects a missing placeholder and omits restoredText', () => {
    const result = restoreFromModel(p1 + ' ' + p2, tokens);
    expect(result.ok).toBe(false);
    expect(result.restoredText).toBeUndefined();
    expect(result.violations.map((v) => [v.kind, v.tokenId])).toEqual([['missing-token', 'E3']]);
  });

  it('rejects duplicated placeholders', () => {
    const result = restoreFromModel(p1 + p1 + p2 + p3, tokens);
    expect(result.ok).toBe(false);
    expect(result.restoredText).toBeUndefined();
    expect(result.violations.map((v) => [v.kind, v.tokenId])).toEqual([['duplicated-token', 'E1']]);
  });

  it('rejects unknown placeholders and malformed placeholder brackets', () => {
    const unknown = restoreFromModel(p1 + p2 + p3 + '⟦E9⟧', tokens);
    expect(unknown.ok).toBe(false);
    expect(unknown.violations.map((v) => v.kind)).toEqual(['modified-token']);

    const malformed = restoreFromModel(p1.replace('⟧', ' ⟧') + p2 + p3, tokens);
    expect(malformed.ok).toBe(false);
    expect(malformed.violations.map((v) => v.kind)).toEqual(['modified-token', 'missing-token']);

    const stray = restoreFromModel(p1 + p2 + p3 + ' ⟦', tokens);
    expect(stray.ok).toBe(false);
    expect(stray.violations.map((v) => v.kind)).toEqual(['modified-token']);
  });

  it('flags ASCII-bracket fallbacks such as [[E1]]', () => {
    const result = restoreFromModel('[[E1]]' + p2 + p3, tokens);
    expect(result.ok).toBe(false);
    const kindsFound = result.violations.map((v) => v.kind);
    expect(kindsFound).toContain('missing-token');
    expect(kindsFound).toContain('modified-token');
    expect(result.violations.some((v) => v.message.includes('[[E1]]'))).toBe(true);
  });

  it('passes plain text through unchanged when there are no tokens', () => {
    expect(restoreFromModel('Plain output.', [])).toEqual({ ok: true, restoredText: 'Plain output.', violations: [] });
  });
});

/* ========================================================================== */
/* 3. checkProtectedContent — clean transformations                            */
/* ========================================================================== */

describe('checkProtectedContent — clean translations and polish pass', () => {
  it('accepts a translation that keeps all protected content and reorders prose-bound tokens', () => {
    const original = 'As shown in \\cite{smith2024}, accuracy is 95\\% on 3 datasets.';
    const suggested = '如 \\cite{smith2024} 所示，在 3 个数据集上准确率达到 95\\%。';
    const check = checkProtectedContent(original, suggested);
    expect(check.ok).toBe(true);
    expect(check.mode).toBe('protected');
    expect(check.violations).toEqual([]);
    expect(check.restoredText).toBe(suggested);
    expect(check.tokens.map((t) => t.raw)).toEqual(['\\cite{smith2024}', '95\\%', '3']);
    expect(check.protectedKinds).toEqual(['cite', 'percent', 'number']);
    expect(check.summary).toContain('Protected content preserved');
    expect(protectedSignature(original).digest).toBe(protectedSignature(suggested).digest);
  });

  it('accepts polish that adds benign formatting commands', () => {
    const original = 'This is a good result and it is clear.';
    const suggested = 'This is \\emph{indeed} a \\textbf{strong} result, and it is \\textit{clear}.';
    const check = checkProtectedContent(original, suggested);
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  it('accepts new escaped characters in output', () => {
    const check = checkProtectedContent('We test A and B.', 'We test A \\& B.');
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  it('accepts prose around protected content with existing benign formatting preserved', () => {
    const original = 'We use \\textbf{deep} learning with 3 layers and \\emph{good} accuracy.';
    const suggested = 'We apply \\textbf{deep} learning with 3 layers and \\emph{strong} accuracy.';
    const check = checkProtectedContent(original, suggested);
    expect(check.ok).toBe(true);
    expect(check.violations).toEqual([]);
  });

  it('accepts a source selection (empty original) with plain prose', () => {
    const check = checkProtectedContent('', 'A brand new sentence without numbers.');
    expect(check.ok).toBe(true);
    expect(check.protectedKinds).toEqual([]);
  });
});

/* ========================================================================== */
/* 4. checkProtectedContent — protected content violations                     */
/* ========================================================================== */

describe('checkProtectedContent — changed / new / missing protected elements', () => {
  it('rejects changed and added numbers and percentages', () => {
    const changed = checkProtectedContent('Accuracy is 95\\%.', 'Accuracy is 96\\%.');
    expect(changed.ok).toBe(false);
    expect(changed.mode).toBe('suggestion');
    expect(changed.violations.map((v) => v.kind)).toEqual(['changed-number', 'changed-number']);
    expect(changed.violations[0].before).toBe('95\\%');
    expect(changed.violations[1].after).toBe('96\\%');

    const added = checkProtectedContent('We use several datasets.', 'We use 4 datasets.');
    expect(added.violations.map((v) => v.kind)).toEqual(['changed-number']);

    const removed = checkProtectedContent('We use 4 datasets.', 'We use several datasets.');
    expect(removed.violations.map((v) => v.kind)).toEqual(['changed-number']);

    const percentToPlain = checkProtectedContent('Accuracy is 95\\%.', 'Accuracy is 95.');
    expect(percentToPlain.ok).toBe(false);
    expect(percentToPlain.violations.every((v) => v.kind === 'changed-number')).toBe(true);
  });

  it('rejects changed and newly introduced math', () => {
    const changed = checkProtectedContent('We compute $x^2 + y^2$.', 'We compute $x^2 + y^3$.');
    expect(changed.ok).toBe(false);
    expect(changed.violations.map((v) => v.kind)).toEqual(['changed-math', 'changed-math']);

    const added = checkProtectedContent('We compute the distance.', 'We compute $d = 1$.');
    expect(added.violations.map((v) => v.kind)).toEqual(['changed-math']);

    const removed = checkProtectedContent('We compute $d = 1$.', 'We compute the distance.');
    expect(removed.violations.map((v) => v.kind)).toEqual(['changed-math']);
  });

  it('rejects changed, added and removed citations', () => {
    const changed = checkProtectedContent('See \\cite{smith2024}.', 'See \\cite{smith2025}.');
    expect(changed.ok).toBe(false);
    expect(changed.violations.map((v) => v.kind)).toEqual(['changed-citation', 'changed-citation']);

    const added = checkProtectedContent('See the paper.', 'See \\cite{smith2024}.');
    expect(added.violations.map((v) => v.kind)).toEqual(['changed-citation']);

    const removed = checkProtectedContent('See \\cite{smith2024}.', 'See the paper.');
    expect(removed.violations.map((v) => v.kind)).toEqual(['changed-citation']);
  });

  it('rejects changed, added and removed cross-references', () => {
    const changed = checkProtectedContent('See \\ref{fig:a}.', 'See \\ref{fig:b}.');
    expect(changed.violations.map((v) => v.kind)).toEqual(['changed-ref', 'changed-ref']);
    expect(checkProtectedContent('See the figure.', 'See \\ref{fig:a}.').violations.map((v) => v.kind)).toEqual(['changed-ref']);
    expect(checkProtectedContent('See \\ref{fig:a}.', 'See the figure.').violations.map((v) => v.kind)).toEqual(['changed-ref']);
  });

  it('rejects changed, added and removed labels', () => {
    const changed = checkProtectedContent('\\label{sec:a}', '\\label{sec:b}');
    expect(changed.violations.map((v) => v.kind)).toEqual(['changed-label', 'changed-label']);
    expect(checkProtectedContent('Text.', 'Text \\label{sec:a}').violations.map((v) => v.kind)).toEqual(['changed-label']);
    expect(checkProtectedContent('\\label{sec:a}', '').violations.map((v) => v.kind)).toEqual(['changed-label']);
  });

  it('rejects newly introduced unknown commands, sections, URLs, paths and environments', () => {
    expect(violationKinds('Text.', 'Text \\foo{bar}.')).toEqual(['new-command']);
    expect(violationKinds('Text.', 'Text \\section{New}.')).toEqual(['new-command']);
    expect(violationKinds('Text.', 'Text \\includegraphics{a.png}.')).toEqual(['new-command']);
    expect(violationKinds('Text.', 'Text https://example.com.')).toEqual(['new-command']);
    expect(violationKinds('Text.', 'Text \\url{https://example.com}.')).toEqual(['new-command']);
    expect(violationKinds('Text.', 'Text \\begin{center}more\\end{center}.')).toEqual(['new-command', 'new-command']);
    expect(violationKinds('Text.', 'Text \\item more.')).toEqual(['new-command']);
  });

  it('rejects new comments in normal writing actions but allows additions in compile-fix', () => {
    const normal = checkProtectedContent('Some text', 'Some text%');
    expect(normal.ok).toBe(false);
    expect(normal.violations.map((v) => v.kind)).toEqual(['new-command']);
    const compileFix = checkProtectedContent('Some text', 'Some text%', { action: 'compile-fix' });
    expect(compileFix.ok).toBe(true);
  });

  it('allows adding benign formatting commands but still protects existing ones from removal', () => {
    expect(violationKinds('Plain text.', 'Plain \\textbf{text} with \\emph{emphasis} and \\textit{italics}.')).toEqual([]);
    const removed = checkProtectedContent('We use \\textbf{bold} text.', 'We use bold text.');
    expect(removed.ok).toBe(false);
    expect(removed.violations.map((v) => [v.kind, v.tokenId])).toEqual([['missing-token', 'E1']]);
  });
});

describe('checkProtectedContent — forbidden commands and [H] placement', () => {
  it('rejects every forbidden template / IO / page-break / layout command', () => {
    const forbiddenCommands = [
      '\\usepackage{evil}',
      '\\documentclass{article}',
      '\\RequirePackage{x}',
      '\\input{secret}',
      '\\include{chapter}',
      '\\bibliography{refs}',
      '\\bibliographystyle{plain}',
      '\\addbibresource{refs.bib}',
      '\\printbibliography',
      '\\graphicspath{{figs/}}',
      '\\newcommand{\\x}{y}',
      '\\renewcommand{\\x}{y}',
      '\\providecommand{\\x}{y}',
      '\\newenvironment{e}{b}{e}',
      '\\def\\x{y}',
      '\\gdef\\x{y}',
      '\\let\\x\\y',
      '\\catcode\\`\\@=11',
      '\\makeatletter',
      '\\makeatother',
      '\\write18{rm}',
      '\\openout1{x}',
      '\\read1 to\\x',
      '\\clearpage',
      '\\newpage',
      '\\pagebreak',
      '\\enlargethispage{2cm}',
      '\\vspace{1mm}',
      '\\hspace{1em}',
      '\\vfill',
      '\\maketitle',
      '\\tableofcontents',
      '\\appendix',
      '\\setlength{\\parindent}{0pt}',
      '\\geometry{margin=1in}',
      '\\hypersetup{colorlinks=true}',
    ];
    for (const cmd of forbiddenCommands) {
      const check = checkProtectedContent('Some text.', 'Some text. ' + cmd);
      expect(check.ok, cmd).toBe(false);
      expect(check.violations.map((v) => v.kind), cmd).toContain('forbidden-command');
    }
  });

  it('rejects [H] float placement added to a float (and [H!])', () => {
    const original = '\\begin{figure}[htbp]\\includegraphics{a.png}\\end{figure}';
    const withH = '\\begin{figure}[H]\\includegraphics{a.png}\\end{figure}';
    const check = checkProtectedContent(original, withH);
    expect(check.ok).toBe(false);
    expect(check.violations.some((v) => v.kind === 'forbidden-command' && v.message.includes('[H]'))).toBe(true);
    expect(check.violations.some((v) => v.kind === 'env-mismatch')).toBe(true);

    const appended = checkProtectedContent(original, '\\begin{figure}[htbp][H]\\includegraphics{a.png}\\end{figure}');
    expect(appended.violations.some((v) => v.kind === 'forbidden-command' && v.message.includes('[H]'))).toBe(true);
  });

  it('preserves existing [H] placement when the original already contains it', () => {
    const original = '\\begin{figure}[H]\\includegraphics{a.png}\\end{figure}';
    expect(checkProtectedContent(original, original).ok).toBe(true);
    expect(checkProtectedContent(original, original.replace('[H]', '[H!]')).ok).toBe(false);
  });

  it('rejects a new document boundary', () => {
    const check = checkProtectedContent('Hello.', 'Hello. \\end{document}');
    expect(check.ok).toBe(false);
    expect(check.violations.some((v) => v.kind === 'forbidden-command')).toBe(true);
  });
});

describe('checkProtectedContent — environment structure and unsupported input', () => {
  it('rejects changed or removed environment markers', () => {
    const original = '\\begin{itemize}\\item A\\item B\\end{itemize}';
    const changed = '\\begin{enumerate}\\item A\\item B\\end{enumerate}';
    const check = checkProtectedContent(original, changed);
    expect(check.ok).toBe(false);
    const kindsFound = check.violations.map((v) => v.kind);
    expect(kindsFound).toContain('env-mismatch');
    expect(kindsFound).toContain('new-command');
  });

  it('puts unbalanced braces, unbalanced math and \\verb into suggestion-only mode', () => {
    const braces = checkProtectedContent('\\textbf{hello', '\\textbf{hello}');
    expect(braces.ok).toBe(false);
    expect(braces.mode).toBe('suggestion');
    expect(braces.violations.map((v) => v.kind)).toContain('unbalanced');

    const math = checkProtectedContent('Cost is $5.', 'Cost is $5.');
    expect(math.ok).toBe(false);
    expect(math.mode).toBe('suggestion');
    expect(math.violations.map((v) => v.kind)).toContain('unsupported-structure');

    const verb = checkProtectedContent('A \\verb|x| B', 'A \\verb|x| B');
    expect(verb.ok).toBe(false);
    expect(verb.mode).toBe('suggestion');
    expect(verb.violations.map((v) => v.kind)).toContain('unsupported-structure');

    const newVerb = checkProtectedContent('Hello.', 'Hello \\verb|x|.');
    expect(newVerb.ok).toBe(false);
    expect(newVerb.mode).toBe('suggestion');
  });

  it('does not auto-fix unbalanced environments even in compile-fix', () => {
    const original = '\\begin{itemize}\\item A';
    const check = checkProtectedContent(original, original, { action: 'compile-fix' });
    expect(check.ok).toBe(false);
    expect(check.violations.map((v) => v.kind)).toContain('env-mismatch');
  });

  it('rejects unbalanced candidate braces even when the original was balanced', () => {
    const check = checkProtectedContent('Hello world.', 'Hello \\textbf{world.');
    expect(check.ok).toBe(false);
    expect(check.violations.map((v) => v.kind)).toContain('unbalanced');
  });
});

/* ========================================================================== */
/* 5. Compile-fix policy                                                       */
/* ========================================================================== */

describe('compile-fix policy — additions, changes and undefined macros', () => {
  it('allows adding missing labels, refs, citations, graphics, textbackslash and comments', () => {
    const figure = '\\begin{figure}[htbp]\\includegraphics{figs/a.png}\\caption{A result.}\\end{figure}';
    const fixed = '\\begin{figure}[htbp]\\includegraphics{figs/a.png}\\caption{A result.}\\label{fig:a}\\end{figure}';
    expect(checkProtectedContent(figure, fixed, { action: 'compile-fix' }).ok).toBe(true);

    expect(checkProtectedContent('See page.', 'See page \\ref{sec:a}.', { action: 'compile-fix' }).ok).toBe(true);
    expect(checkProtectedContent('Text.', 'Text \\cite{a}.', { action: 'compile-fix' }).ok).toBe(true);
    expect(checkProtectedContent('Text.', 'Text \\includegraphics{a.png}.', { action: 'compile-fix' }).ok).toBe(true);
    expect(checkProtectedContent('Value 50\\%.', 'Value 50\\%\\textbackslash', { action: 'compile-fix' }).ok).toBe(true);
    expect(checkProtectedContent('Some text', 'Some text%', { action: 'compile-fix' }).ok).toBe(true);
    expect(checkProtectedContent('Text.', 'Text \\textbf{new}.', { action: 'compile-fix' }).ok).toBe(true);
  });

  it('still rejects forbidden commands, [H] and new math in compile-fix', () => {
    for (const cmd of ['\\usepackage{evil}', '\\input{secret}', '\\newpage', '\\vspace{2mm}', '\\newcommand{\\x}{y}', '\\bibliography{refs}']) {
      const check = checkProtectedContent('Text.', 'Text. ' + cmd, { action: 'compile-fix' });
      expect(check.ok, cmd).toBe(false);
      expect(check.violations.some((v) => v.kind === 'forbidden-command'), cmd).toBe(true);
    }
    const h = checkProtectedContent('\\begin{figure}[htbp]\\end{figure}', '\\begin{figure}[H]\\end{figure}', { action: 'compile-fix' });
    expect(h.ok).toBe(false);
    expect(h.violations.some((v) => v.kind === 'forbidden-command')).toBe(true);
    expect(violationKinds('Text.', 'Text $x$.', { action: 'compile-fix' })).toContain('changed-math');
  });

  it('never allows number changes in compile-fix', () => {
    const check = checkProtectedContent('Accuracy is 95\\%.', 'Accuracy is 96\\%.', { action: 'compile-fix' });
    expect(check.ok).toBe(false);
    expect(check.violations.map((v) => v.kind)).toEqual(['changed-number', 'changed-number']);
  });

  it('allows fixing unbalanced braces only when the suggested text is fully balanced', () => {
    const fixed = checkProtectedContent('\\textbf{hello', '\\textbf{hello}', { action: 'compile-fix' });
    expect(fixed.ok).toBe(true);
    expect(fixed.mode).toBe('protected');

    const stillBroken = checkProtectedContent('\\textbf{hello', '\\textbf{hello', { action: 'compile-fix' });
    expect(stillBroken.ok).toBe(false);
    expect(stillBroken.violations.map((v) => v.kind)).toContain('unbalanced');

    const math = checkProtectedContent('Cost is $5', 'Cost is $5', { action: 'compile-fix' });
    expect(math.ok).toBe(false);
    expect(math.violations.map((v) => v.kind)).toContain('unsupported-structure');

    expect(checkProtectedContent('\\textbf{hello', '\\textbf{hello}').ok).toBe(false);
  });

  it('rejects changed citations/refs/labels unless the diagnostic authorizes the matching fix', () => {
    const cite = '\\cite{smith2024}';
    const citeFixed = '\\cite{smith2025}';
    expect(checkProtectedContent(cite, citeFixed, { action: 'compile-fix' }).ok).toBe(false);

    const citeDiag = compileFixProtectionOptions({ message: "Citation `smith2024' on page 1 undefined", category: 'undefined-citation' });
    expect(citeDiag.allowChangedCommands).toContain('cite');
    expect(checkProtectedContent(cite, citeFixed, citeDiag).ok).toBe(true);

    const refDiag = compileFixProtectionOptions({ message: "Reference `fig:a' on page 1 undefined", category: 'undefined-reference' });
    expect(checkProtectedContent('\\ref{fig:a}', '\\ref{fig:b}', refDiag).ok).toBe(true);
    expect(checkProtectedContent('\\ref{fig:a}', '\\ref{fig:b}', { action: 'compile-fix' }).ok).toBe(false);

    const labelDiag = compileFixProtectionOptions({ message: "Label `sec:a' multiply defined", category: 'undefined-reference' });
    expect(labelDiag.allowChangedCommands).toContain('label');
    expect(checkProtectedContent('\\label{sec:a}', '\\label{sec:b}', labelDiag).ok).toBe(true);

    const fileDiag = compileFixProtectionOptions({ message: "File `figs/a.png' not found.", category: 'missing-file' });
    expect(fileDiag.allowChangedCommands).toContain('includegraphics');
    expect(checkProtectedContent('\\includegraphics{figs/a.png}', '\\includegraphics{figs/b.png}', fileDiag).ok).toBe(true);

    const generic = compileFixProtectionOptions({ message: 'Missing $ inserted.', category: 'syntax' });
    expect(generic.allowChangedCommands).toEqual([]);
    expect(generic.allowRemovedCommands).toBeUndefined();
    expect(checkProtectedContent(cite, citeFixed, generic).ok).toBe(false);
  });

  it('rejects deleting a citation even when the diagnostic authorizes citation fixes', () => {
    const citeDiag = compileFixProtectionOptions({ message: "Citation `a' undefined", category: 'undefined-citation' });
    const check = checkProtectedContent('See \\cite{a}.', 'See.', citeDiag);
    expect(check.ok).toBe(false);
    expect(check.violations.map((v) => v.kind)).toContain('changed-citation');
  });

  it('removes an undefined custom macro when the diagnostic identifies it (message form)', () => {
    const options = compileFixProtectionOptions({ message: 'Undefined control sequence: \\badmacro', category: 'syntax' });
    expect(options.allowRemovedCommands).toEqual(['badmacro']);
    expect(options.allowChangedCommands).toContain('badmacro');
    const check = checkProtectedContent('\\badmacro here', 'good text here', options);
    expect(check.ok).toBe(true);
    expect(check.mode).toBe('protected');
    expect(check.violations).toEqual([]);
    expect(check.summary).toContain('Compile-fix removed erroring command(s)');
    expect(check.summary).toContain('\\badmacro');
  });

  it('removes an undefined custom macro parsed from TeX raw log context', () => {
    const fromLog = compileFixProtectionOptions({
      message: 'Undefined control sequence.',
      raw: '! Undefined control sequence.\nl.12 \\badmacro here\n',
    });
    expect(fromLog.allowRemovedCommands).toEqual(['badmacro']);
    expect(checkProtectedContent('\\badmacro here', 'good text here', fromLog).ok).toBe(true);

    const fromRawLine = compileFixProtectionOptions({ message: 'Undefined control sequence.', raw: 'l.12 \\badmacro here' });
    expect(fromRawLine.allowRemovedCommands).toEqual(['badmacro']);
    expect(checkProtectedContent('\\badmacro here', 'good text here', fromRawLine).ok).toBe(true);
  });

  it('removes a macro with arguments and keeps other protected content intact', () => {
    const options = compileFixProtectionOptions({ message: 'Undefined control sequence: \\badmacro' });
    const original = '\\badmacro{arg} achieves 95\\% on 3 datasets \\cite{a}.';
    const fixed = 'Our method achieves 95\\% on 3 datasets \\cite{a}.';
    const check = checkProtectedContent(original, fixed, options);
    expect(check.ok).toBe(true);
    expect(protectedSignature(original).percents).toEqual(['95\\%']);
    expect(protectedSignature(fixed).percents).toEqual(['95\\%']);

    // Removing the undefined macro must not relax numbers, citations or forbidden commands.
    const changedNumber = checkProtectedContent(original, 'Our method achieves 96\\% on 3 datasets \\cite{a}.', options);
    expect(changedNumber.ok).toBe(false);
    expect(changedNumber.violations.map((v) => v.kind)).toContain('changed-number');
    const addedPkg = checkProtectedContent('\\badmacro here', 'good \\usepackage{x} here', options);
    expect(addedPkg.ok).toBe(false);
    expect(addedPkg.violations.some((v) => v.kind === 'forbidden-command')).toBe(true);
  });

  it('does not remove a non-error custom macro under a generic diagnostic', () => {
    const generic = compileFixProtectionOptions({ message: 'Missing $ inserted.', category: 'syntax' });
    const check = checkProtectedContent('keep \\SAB{} ok', 'keep ok', generic);
    expect(check.ok).toBe(false);
    expect(check.violations.map((v) => v.kind)).toContain('missing-token');

    const undefinedDiag = compileFixProtectionOptions({ message: 'Undefined control sequence: \\SAB' });
    const allowed = checkProtectedContent('keep \\SAB{} ok', 'keep ok', undefinedDiag);
    expect(allowed.ok).toBe(true);
    expect(allowed.summary).toContain('removed erroring command');
  });

  it('never removes math, citations, refs, labels, numbers or structure via allowRemovedCommands', () => {
    const options = {
      action: 'compile-fix' as const,
      allowNewCommands: [...COMPILE_FIX_ALLOWED_NEW_COMMANDS],
      allowRemovedCommands: ['cite', 'ref', 'label', 'section', 'math', 'number'],
      allowChangedCommands: [] as string[],
    };
    expect(checkProtectedContent('See \\cite{a}.', 'See.', options).ok).toBe(false);
    expect(checkProtectedContent('See \\ref{a}.', 'See.', options).ok).toBe(false);
    expect(checkProtectedContent('\\label{a}', '', options).ok).toBe(false);
    expect(checkProtectedContent('\\section{X}', 'X', options).ok).toBe(false);
    expect(checkProtectedContent('Value 95\\%.', 'Value.', options).ok).toBe(false);
    expect(checkProtectedContent('Compute $x$.', 'Compute.', options).ok).toBe(false);
  });

  it('allows explicit allowRemovedCommands for custom macros without a diagnostic parser', () => {
    const explicit = { action: 'compile-fix' as const, allowRemovedCommands: ['SAB'] };
    expect(checkProtectedContent('keep \\SAB{} ok', 'keep ok', explicit).ok).toBe(true);
    expect(checkProtectedContent('keep \\OTHER{} ok', 'keep ok', explicit).ok).toBe(false);
  });

  it('parses undefined control sequences and filters known commands', () => {
    expect(parseUndefinedControlSequences({ message: 'Undefined control sequence: \\badmacro' })).toEqual(['badmacro']);
    expect(parseUndefinedControlSequences({ raw: '! Undefined control sequence.\nl.12 \\badmacro here\n' })).toEqual(['badmacro']);
    expect(parseUndefinedControlSequences({ message: 'Undefined control sequence.', raw: 'l.12 \\badmacro here' })).toEqual(['badmacro']);
    expect(parseUndefinedControlSequences({ message: 'Undefined control sequence.', raw: '! Undefined control sequence.\nl.12 See \\section{X} \\badmacro\n' })).toEqual(['badmacro']);
    expect(parseUndefinedControlSequences({ message: 'Undefined control sequence: \\textbf' })).toEqual([]);
    expect(parseUndefinedControlSequences({ message: 'Missing $ inserted.' })).toEqual([]);
    expect(parseUndefinedControlSequences(null)).toEqual([]);
    expect(isKnownCommandName('\\section')).toBe(true);
    expect(isKnownCommandName('\\badmacro')).toBe(false);
  });

  it('exposes the compile-fix allow list', () => {
    expect([...COMPILE_FIX_ALLOWED_NEW_COMMANDS]).toEqual(['label', 'ref', 'cite', 'includegraphics', 'textbackslash', '%']);
    expect(compileFixProtectionOptions(null).action).toBe('compile-fix');
    expect(compileFixProtectionOptions(null).allowUnbalancedBraceFix).toBe(true);
    expect(compileFixProtectionOptions(null).allowNewCommands).toEqual([...COMPILE_FIX_ALLOWED_NEW_COMMANDS]);
  });
});

/* ========================================================================== */
/* 6. checkAndRestore — end-to-end model output handling                       */
/* ========================================================================== */

describe('checkAndRestore — end-to-end writing flow', () => {
  const original = 'As shown in \\cite{smith2024}, accuracy is 95\\% on 3 datasets.';
  const tokens = tokenizeForModel(original).tokens;
  const [p1, p2, p3] = tokens.map((t) => t.placeholder);

  it('restores a clean translation with reordered placeholders and produces an equal protected signature', () => {
    const output = '在' + p3 + '个数据集上达到' + p2 + '，如' + p1 + '所示。';
    const result = checkAndRestore(original, output, tokens);
    expect(result.check.ok).toBe(true);
    expect(result.check.mode).toBe('protected');
    expect(result.restoredText).toBe('在3个数据集上达到95\\%，如\\cite{smith2024}所示。');
    expect(result.check.restoredText).toBe(result.restoredText);
    expect(result.bestEffortText).toBe(result.restoredText);
    expect(result.check.violations).toEqual([]);
    expect(protectedSignature(original).digest).toBe(protectedSignature(result.restoredText as string).digest);
  });

  it('returns the restored suggestion for review but flags semantic violations when placeholders are valid', () => {
    const output = '如' + p1 + '所示，准确率为' + p2 + '，在' + p3 + '个数据集上提升了 3\\%。';
    const result = checkAndRestore(original, output, tokens);
    expect(result.check.ok).toBe(false);
    expect(result.check.mode).toBe('suggestion');
    expect(result.check.violations.map((v) => v.kind)).toEqual(['changed-number']);
    expect(result.restoredText).toBe('如\\cite{smith2024}所示，准确率为95\\%，在3个数据集上提升了 3\\%。');
    expect(result.check.restoredText).toBe(result.restoredText);
  });

  it('flags newly introduced citations and forbidden commands even with valid placeholders', () => {
    const citeOut = '如' + p1 + '所示，在' + p3 + '个数据集上达到' + p2 + ' \\cite{other}。';
    const citeRes = checkAndRestore(original, citeOut, tokens);
    expect(citeRes.check.ok).toBe(false);
    expect(citeRes.check.violations.some((v) => v.kind === 'changed-citation' && v.after === '\\cite{other}')).toBe(true);
    expect(citeRes.restoredText).toBeDefined();

    const pkgOut = '如' + p1 + '所示，\\usepackage{evil}在' + p3 + '个数据集上达到' + p2 + '。';
    const pkgRes = checkAndRestore(original, pkgOut, tokens);
    expect(pkgRes.check.ok).toBe(false);
    expect(pkgRes.check.violations.some((v) => v.kind === 'forbidden-command')).toBe(true);
    expect(pkgRes.restoredText).toBeDefined();
  });

  it('flags a missing placeholder together with the changed protected element and omits restoredText', () => {
    const output = '在' + p2 + '个数据集上达到，如' + p1 + '所示。';
    const result = checkAndRestore(original, output, tokens);
    expect(result.check.ok).toBe(false);
    expect(result.check.mode).toBe('suggestion');
    expect(result.restoredText).toBeUndefined();
    expect(result.check.restoredText).toBeUndefined();
    const ids = result.check.violations.map((v) => [v.kind, v.tokenId]);
    expect(ids).toContainEqual(['missing-token', 'E3']);
    expect(ids).toContainEqual(['changed-number', 'E3']);
    expect(result.bestEffortText).toBe('在95\\%个数据集上达到，如\\cite{smith2024}所示。');
  });

  it('flags duplicated placeholders and duplicate protected content, omitting restoredText', () => {
    const output = p1 + p1 + p2 + p3;
    const result = checkAndRestore(original, output, tokens);
    expect(result.check.ok).toBe(false);
    expect(result.restoredText).toBeUndefined();
    expect(result.check.violations.some((v) => v.kind === 'duplicated-token' && v.tokenId === 'E1')).toBe(true);
    expect(result.check.violations.some((v) => v.kind === 'changed-citation')).toBe(true);
    expect(result.bestEffortText).toBe('\\cite{smith2024}\\cite{smith2024}95\\%3');
  });

  it('flags a model that rewrites a protected element instead of using its placeholder', () => {
    const output = '在' + p2 + '个数据集上达到，如 \\cite{smith2025} 所示。';
    const result = checkAndRestore(original, output, tokens);
    expect(result.check.ok).toBe(false);
    expect(result.restoredText).toBeUndefined();
    const kindsFound = result.check.violations.map((v) => v.kind);
    expect(kindsFound).toContain('missing-token');
    expect(kindsFound).toContain('changed-citation');
    expect(result.bestEffortText).toContain('\\cite{smith2025}');

    const numberOut = '在' + p3 + '个数据集上达到 96\\%，如' + p1 + '所示。';
    const numberRes = checkAndRestore(original, numberOut, tokens);
    expect(numberRes.check.ok).toBe(false);
    expect(numberRes.restoredText).toBeUndefined();
    expect(numberRes.check.violations.some((v) => v.kind === 'missing-token' && v.tokenId === 'E2')).toBe(true);
    expect(numberRes.check.violations.some((v) => v.kind === 'changed-number')).toBe(true);
  });

  it('catches adjacent text that merges into a control word after restoration', () => {
    const mergeOriginal = 'Version \\LaTeX is used.';
    const mergeTokens = tokenizeForModel(mergeOriginal).tokens;
    expect(mergeTokens.map((t) => t.raw)).toEqual(['\\LaTeX']);
    const result = checkAndRestore(mergeOriginal, '版本' + mergeTokens[0].placeholder + 's被使用。', mergeTokens);
    expect(result.check.ok).toBe(false);
    const kindsFound = result.check.violations.map((v) => v.kind);
    expect(kindsFound).toContain('missing-token');
    expect(kindsFound).toContain('new-command');
  });

  it('rejects reordered environment markers', () => {
    const envOriginal = '\\begin{itemize}\\item A\\end{itemize}';
    const envTokens = tokenizeForModel(envOriginal).tokens;
    const [e1, e2, e3] = envTokens.map((t) => t.placeholder);
    const clean = checkAndRestore(envOriginal, e1 + e2 + ' 甲 ' + e3, envTokens);
    expect(clean.check.ok).toBe(true);
    expect(clean.restoredText).toBe('\\begin{itemize}\\item 甲 \\end{itemize}');

    const swapped = checkAndRestore(envOriginal, e3 + e2 + ' 甲 ' + e1, envTokens);
    expect(swapped.check.ok).toBe(false);
    expect(swapped.check.mode).toBe('suggestion');
    expect(swapped.check.violations.map((v) => v.kind)).toEqual(['env-mismatch', 'env-mismatch']);
    expect(swapped.restoredText).toBeDefined();
  });

  it('handles unknown placeholders and ASCII fallbacks', () => {
    const unknown = checkAndRestore(original, p1 + p2 + p3 + '⟦E9⟧', tokens);
    expect(unknown.check.ok).toBe(false);
    expect(unknown.restoredText).toBeUndefined();
    expect(unknown.check.violations.map((v) => v.kind)).toEqual(['modified-token']);
    expect(unknown.bestEffortText).toBe('\\cite{smith2024}95\\%3⟦E9⟧');

    const ascii = checkAndRestore(original, p1 + p2 + p3 + ' [[E1]]', tokens);
    expect(ascii.check.ok).toBe(false);
    expect(ascii.check.violations.some((v) => v.kind === 'modified-token')).toBe(true);
  });

  it('rejects plain-text fallback without placeholders (all protected content missing)', () => {
    const output = 'We observe high accuracy across three datasets.';
    const result = checkAndRestore(original, output, tokens);
    expect(result.check.ok).toBe(false);
    expect(result.restoredText).toBeUndefined();
    const kindsFound = result.check.violations.map((v) => v.kind);
    expect(kindsFound).toContain('missing-token');
    expect(kindsFound).toContain('changed-citation');
    expect(kindsFound).toContain('changed-number');
    expect(result.bestEffortText).toBe(output);
  });

  it('protects a full document translation including the preamble, section command and env markers', () => {
    const doc =
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n' +
      '\\section{Introduction}\nWe achieve 95\\% accuracy on 3 benchmarks \\cite{smith2024}.\n\\end{document}\n';
    const docTokens = tokenizeForModel(doc).tokens;
    const ids = new Map(docTokens.map((t) => [t.raw, t.placeholder]));
    const preamble = docTokens[0].placeholder;
    const beginDoc = ids.get('\\begin{document}');
    const section = ids.get('\\section');
    const percent = ids.get('95\\%');
    const number = ids.get('3');
    const cite = ids.get('\\cite{smith2024}');
    const endDoc = ids.get('\\end{document}');
    const output =
      preamble + beginDoc + section + '{引言}\n我们在' + number + '个基准上达到了' + percent + '的准确率' + cite + '。\n' + endDoc + '\n';
    const result = checkAndRestore(doc, output, docTokens);
    expect(result.check.ok).toBe(true);
    expect(result.check.mode).toBe('protected');
    expect(result.restoredText).toBe(
      '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\\section{引言}\n我们在3个基准上达到了95\\%的准确率\\cite{smith2024}。\n\\end{document}\n',
    );
    expect(protectedSignature(doc).digest).toBe(protectedSignature(result.restoredText as string).digest);

    const rewritten =
      '\\documentclass{article}\n\\usepackage{evil}\n\\begin{document}\n' +
      '我们在' + number + '个基准上达到了' + percent + '的准确率' + cite + '。\n' + endDoc + '\n';
    const bad = checkAndRestore(doc, rewritten, docTokens);
    expect(bad.check.ok).toBe(false);
    expect(bad.check.violations.some((v) => v.kind === 'forbidden-command')).toBe(true);
    expect(bad.check.violations.some((v) => v.kind === 'missing-token' && v.tokenId === 'E1')).toBe(true);
  });

  it('supports compile-fix citation correction through checkAndRestore and rejects deletion', () => {
    const cfOriginal = 'See \\cite{smith2024} for details.';
    const cfTokens = tokenizeForModel(cfOriginal).tokens;
    const options = compileFixProtectionOptions({ message: "Citation `smith2024' on page 1 undefined", category: 'undefined-citation' });

    const fixed = checkAndRestore(cfOriginal, 'See \\cite{smith2025} for details.', cfTokens, options);
    expect(fixed.check.ok).toBe(true);
    expect(fixed.check.mode).toBe('protected');
    expect(fixed.restoredText).toBe('See \\cite{smith2025} for details.');
    expect(fixed.check.violations).toEqual([]);
    expect(fixed.check.summary).toContain('Compile-fix updated protected element(s)');

    const deleted = checkAndRestore(cfOriginal, 'See  for details.', cfTokens, options);
    expect(deleted.check.ok).toBe(false);
    expect(deleted.check.violations.some((v) => v.kind === 'missing-token' && v.tokenId === 'E1')).toBe(true);
    expect(deleted.check.violations.some((v) => v.kind === 'changed-citation' && v.tokenId === 'E1')).toBe(true);

    const sameRaw = checkAndRestore(cfOriginal, 'See \\cite{smith2024} for details.', cfTokens, options);
    expect(sameRaw.check.ok).toBe(true);
    expect(sameRaw.restoredText).toBe('See \\cite{smith2024} for details.');
  });

  it('accepts a compile-fix replacement that removes the undefined macro placeholder', () => {
    const cfOriginal = '\\badmacro here';
    const cfTokens = tokenizeForModel(cfOriginal).tokens;
    expect(cfTokens.map((t) => t.raw)).toEqual(['\\badmacro']);
    const options = compileFixProtectionOptions({ message: 'Undefined control sequence: \\badmacro' });
    const fixed = checkAndRestore(cfOriginal, 'good text here', cfTokens, options);
    expect(fixed.check.ok).toBe(true);
    expect(fixed.check.mode).toBe('protected');
    expect(fixed.restoredText).toBe('good text here');
    expect(fixed.check.summary).toContain('removed erroring command(s)');

    const noDiag = checkAndRestore(cfOriginal, 'good text here', cfTokens, { action: 'compile-fix' });
    expect(noDiag.check.ok).toBe(false);
    expect(noDiag.restoredText).toBeUndefined();

    const kept = checkAndRestore(cfOriginal, cfTokens[0].placeholder + ' here', cfTokens, { action: 'compile-fix' });
    expect(kept.check.ok).toBe(true);
    expect(kept.restoredText).toBe('\\badmacro here');
  });

  it('rejects new numbers for an empty original (default strict numeric policy)', () => {
    const result = checkAndRestore('', 'A sentence with 2 numbers.', []);
    expect(result.check.ok).toBe(false);
    expect(result.check.violations.map((v) => v.kind)).toEqual(['changed-number']);
    expect(checkAndRestore('', 'A sentence without numbers.', []).check.ok).toBe(true);
  });
});

/* ========================================================================== */
/* 7. protectedSignature and helpers                                           */
/* ========================================================================== */

describe('protectedSignature', () => {
  it('summarizes protected elements deterministically', () => {
    const text = 'We get 95\\% on 3 datasets, 1--5 runs, \\cite{a} and \\cite{b} in \\ref{fig:1} \\label{fig:1} $x^2$ \\textbf{bold} \\includegraphics[width=1cm]{a.png}.';
    const sig = protectedSignature(text);
    expect(sig.math).toEqual(['$x^2$']);
    expect(sig.citations).toEqual(['\\cite{a}', '\\cite{b}']);
    expect(sig.refs).toEqual(['\\ref{fig:1}']);
    expect(sig.labels).toEqual(['\\label{fig:1}']);
    expect(sig.numbers).toEqual(['1--5', '3']);
    expect(sig.percents).toEqual(['95\\%']);
    expect(sig.paths).toEqual(['\\includegraphics[width=1cm]{a.png}']);
    expect(sig.environments).toEqual([]);
    expect(sig.commands).toEqual(['\\textbf']);
    // paths are reported in `paths`, not duplicated in `commands`.
    expect(sig.balanced).toBe(true);
    expect(sig.digest).toMatch(/^fnv1a64:[0-9a-f]{16}$/);
    expect(protectedSignature(text)).toEqual(sig);
  });

  it('is invariant to prose changes and token reordering, but changes when protected content changes', () => {
    const a = 'We get 95\\% on 3 datasets \\cite{x}.';
    const b = '\\cite{x} reports 95\\% across 3 datasets.';
    expect(protectedSignature(a).digest).toBe(protectedSignature(b).digest);
    expect(protectedSignature(a).digest).not.toBe(protectedSignature('We get 96\\% on 3 datasets \\cite{x}.').digest);
    expect(protectedSignature(a).digest).not.toBe(protectedSignature('We get 95\\% on 4 datasets \\cite{x}.').digest);
  });

  it('tracks environment order and structural balance', () => {
    const good = protectedSignature('\\begin{itemize}\\item A\\end{itemize}\\begin{enumerate}\\item B\\end{enumerate}');
    expect(good.envSequence).toEqual(['\\begin{itemize}', '\\end{itemize}', '\\begin{enumerate}', '\\end{enumerate}']);
    expect(good.balanced).toBe(true);

    const bad = protectedSignature('\\begin{itemize}\\item A');
    expect(bad.balanced).toBe(false);
    expect(bad.environments).toEqual(['\\begin{itemize}']);
  });

  it('includes preamble structure and verbatim blocks', () => {
    const doc = '\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}';
    const sig = protectedSignature(doc);
    expect(sig.structure).toEqual(['\\documentclass{article}\n']);
    expect(sig.environments).toEqual(['\\begin{document}', '\\end{document}']);
    expect(sig.balanced).toBe(true);
  });
});

describe('helpers', () => {
  it('formats a placeholder legend with truncated long blocks', () => {
    const tokens = tokenizeForModel('Use \\cite{a} and 95\\% and \\begin{verbatim}' + 'x'.repeat(120) + '\\end{verbatim}').tokens;
    const legend = formatPlaceholderLegend(tokens, { maxRawLength: 40 });
    expect(legend).toContain('⟦E1⟧ = \\cite{a}');
    expect(legend).toContain('⟦E2⟧ = 95\\%');
    expect(legend).toContain('⟦E3⟧ = [verbatim block,');
    const stats = protectionStats(tokens);
    expect(stats.count).toBe(3);
    expect(stats.kinds).toEqual(['cite', 'percent', 'verbatim']);
  });

  it('exposes command classification helpers', () => {
    expect(isBenignCommandName('\\textbf')).toBe(true);
    expect(isBenignCommandName('textbf')).toBe(true);
    expect(isBenignCommandName('\\input')).toBe(false);
    expect(isForbiddenCommandName('\\input')).toBe(true);
    expect(isForbiddenCommandName('\\emph')).toBe(false);
    expect(BENIGN_COMMANDS.has('emph')).toBe(true);
    expect(FORBIDDEN_COMMANDS.has('usepackage')).toBe(true);
    expect(FORBIDDEN_COMMANDS.has('includegraphics')).toBe(false);
  });
});

describe('compile-fix — undefined control sequences without a macro name', () => {
  it('enables wildcard removal of unknown macros when the diagnostic reports undefined control sequence', () => {
    const options = compileFixProtectionOptions({ message: 'Undefined control sequence.', raw: './main.tex:15: Undefined control sequence.', category: 'syntax' });
    expect(options.allowUndefinedMacroRemoval).toBe(true);
    expect(options.allowRemovedCommands).toBeUndefined();
    expect(options.allowChangedCommands).toEqual([]);
    const check = checkProtectedContent('\\badmacro here', 'good text here', options);
    expect(check.ok).toBe(true);
    expect(check.mode).toBe('protected');
    expect(check.summary).toContain('removed erroring command(s)');
    expect(check.summary).toContain('\\badmacro');
  });

  it('still protects built-in commands, math, citations, numbers and structure under the wildcard', () => {
    const options = compileFixProtectionOptions({ message: 'Undefined control sequence.', raw: './main.tex:15: Undefined control sequence.' });
    const good = checkProtectedContent('\\badmacro achieves 95\\% on 3 datasets \\cite{a}.', 'Our method achieves 95\\% on 3 datasets \\cite{a}.', options);
    expect(good.ok).toBe(true);

    expect(checkProtectedContent('\\badmacro achieves 95\\%.', 'Our method achieves 96\\%.', options).ok).toBe(false);
    expect(checkProtectedContent('\\badmacro \\cite{a}', 'text', options).ok).toBe(false);
    expect(checkProtectedContent('\\badmacro $x^2$', 'text', options).ok).toBe(false);
    expect(checkProtectedContent('\\badmacro \\label{x}', 'text', options).ok).toBe(false);

    const known = checkProtectedContent('\\badmacro \\textbf{bold} text', 'bold text', options);
    expect(known.ok).toBe(false);
    expect(known.violations.some((v) => v.kind === 'missing-token' && v.before === '\\textbf')).toBe(true);
    expect(checkProtectedContent('\\badmacro \\section{X}', 'X', options).ok).toBe(false);

    const pkg = checkProtectedContent('\\badmacro here', 'good \\usepackage{x} here', options);
    expect(pkg.ok).toBe(false);
    expect(pkg.violations.some((v) => v.kind === 'forbidden-command')).toBe(true);
  });

  it('does not enable the wildcard for generic diagnostics', () => {
    const generic = compileFixProtectionOptions({ message: 'Missing $ inserted.', category: 'syntax' });
    expect(generic.allowUndefinedMacroRemoval).toBeUndefined();
    expect(checkProtectedContent('\\badmacro here', 'good text here', generic).ok).toBe(false);
  });

  it('allows removing the unnamed error macro through checkAndRestore while still rejecting other changes', () => {
    const original = '\\badmacro here';
    const tokens = tokenizeForModel(original).tokens;
    const options = compileFixProtectionOptions({ message: 'Undefined control sequence.', raw: './main.tex:15: Undefined control sequence.' });
    const result = checkAndRestore(original, 'good text here', tokens, options);
    expect(result.check.ok).toBe(true);
    expect(result.restoredText).toBe('good text here');
    expect(result.check.summary).toContain('removed erroring command(s)');

    const bad = checkAndRestore('\\badmacro 95\\% here', 'good 96\\% here', tokenizeForModel('\\badmacro 95\\% here').tokens, options);
    expect(bad.check.ok).toBe(false);
    expect(bad.check.violations.some((v) => v.kind === 'changed-number')).toBe(true);
  });
});
