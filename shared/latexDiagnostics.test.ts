import { describe, expect, it } from 'vitest';
import { classifyError, countDiagnostics, parseLatexLog } from './latexDiagnostics';
import type { LatexDiagnostic } from './contracts';

/* ============================================================
 * Real-log fixtures.
 * Every `*_LOG` / `*_EXCERPT` constant is a verbatim excerpt from a log
 * captured with TeX Live 2025 on Windows:
 *   latexmk -pdf -interaction=nonstopmode -file-line-error -no-shell-escape
 *           [-synctex=1] main.tex
 * using the same environment as the local service (shell_escape=f,
 * openout_any=p, max_print_line=1000, error_line=254, half_error_line=238).
 * The WRAPPED_* logs were captured with max_print_line=79 to exercise TeX
 * hard line wrapping. XELATEX_* logs use `latexmk -xelatex`. Some unrelated
 * preamble lines are elided between blocks; retained lines are unmodified and
 * every excerpt keeps the file-stack parentheses it needs.
 * ============================================================ */
/* Full clean multi-file build with resolved labels/citations and BibTeX (v-cleanFull.log, 71 lines). */
const CLEAN_FULL_LOG = [
  "This is pdfTeX, Version 3.141592653-2.6-1.40.27 (TeX Live 2025) (preloaded format=pdflatex 2026.2.28)  15 DEC 2026 08:39",
  "entering extended mode",
  " file:line:error style messages enabled.",
  " %&-line parsing enabled.",
  "**main.tex",
  "(./main.tex",
  "LaTeX2e <2024-11-01> patch level 2",
  "L3 programming layer <2025-01-18>",
  "(b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/base/article.cls",
  "Document Class: article 2024/06/29 v1.4n Standard LaTeX document class",
  "(b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/base/size10.clo",
  "File: size10.clo 2024/06/29 v1.4n Standard LaTeX file (size option)",
  ")",
  "\\c@part=\\count196",
  "\\c@section=\\count197",
  "\\c@subsection=\\count198",
  "\\c@subsubsection=\\count199",
  "\\c@paragraph=\\count266",
  "\\c@subparagraph=\\count267",
  "\\c@figure=\\count268",
  "\\c@table=\\count269",
  "\\abovecaptionskip=\\skip49",
  "\\belowcaptionskip=\\skip50",
  "\\bibindent=\\dimen141",
  ") (b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/l3backend/l3backend-pdftex.def",
  "File: l3backend-pdftex.def 2024-05-08 L3 backend support: PDF output (pdfTeX)",
  "\\l__color_backend_stack_int=\\count270",
  "\\l__pdf_internal_box=\\box52",
  ") (./main.aux)",
  "\\openout1 = `main.aux'.",
  "",
  "LaTeX Font Info:    Checking defaults for OML/cmm/m/it on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  "LaTeX Font Info:    Checking defaults for OMS/cmsy/m/n on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  "LaTeX Font Info:    Checking defaults for OT1/cmr/m/n on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  "LaTeX Font Info:    Checking defaults for T1/cmr/m/n on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  "LaTeX Font Info:    Checking defaults for TS1/cmr/m/n on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  "LaTeX Font Info:    Checking defaults for OMX/cmex/m/n on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  "LaTeX Font Info:    Checking defaults for U/cmr/m/n on input line 2.",
  "LaTeX Font Info:    ... okay on input line 2.",
  " (./sections/method.tex) (./main.bbl)",
  "",
  "[1",
  "",
  "{b:/Latex/setup/texlive/2025/texmf-var/fonts/map/pdftex/updmap/pdftex.map}] (./main.aux)",
  " ***********",
  "LaTeX2e <2024-11-01> patch level 2",
  "L3 programming layer <2025-01-18>",
  " ***********",
  " ) ",
  "Here is how much of TeX's memory you used:",
  " 457 strings out of 473190",
  " 8663 string characters out of 5713727",
  " 396067 words of memory out of 5000000",
  " 23782 multiletter control sequences out of 15000+600000",
  " 559788 words of font info for 39 fonts, out of 8000000 for 9000",
  " 1141 hyphenation exceptions out of 8191",
  " 35i,5n,50p,139b,149s stack positions out of 10000i,1000n,20000p,200000b,200000s",
  "<b:/Latex/setup/texlive/2025/texmf-dist/fonts/type1/public/amsfonts/cm/cmbx12.pfb><b:/Latex/setup/texlive/2025/texmf-dist/fonts/type1/public/amsfonts/cm/cmr10.pfb><b:/Latex/setup/texlive/2025/texmf-dist/fonts/type1/public/amsfonts/cm/cmti10.pfb>",
  "Output written on main.pdf (1 page, 39649 bytes).",
  "PDF statistics:",
  " 23 PDF objects out of 1000 (max. 8388607)",
  " 13 compressed objects within 1 object stream",
  " 0 named destinations out of 1000 (max. 500000)",
  " 1 words of extra memory for PDF output out of 10000 (max. 10000000)",
  "",
].join('\n');

/* undefinedMacro.log: ./main.tex:5 Undefined control sequence + l.5 context. */
const UNDEFINED_MACRO_LOG = [
  "(./main.tex",
  "./main.tex:5: Undefined control sequence.",
  "l.5 Here we call \\undefinedmacro",
  "                                 and continue.",
  "The control sequence at the end of the top line",
  "of your error message was never \\def'ed. If you have",
  "misspelled it (e.g., `\\hobx'), type `I' and the correct",
  "spelling (e.g., `I\\hbox'). Otherwise just continue,",
  "and I'll forget about whatever was undefined.",
].join('\n');

/* v-errorInIncluded.log: file-line error inside sections/broken.tex. */
const ERROR_IN_INCLUDED_LOG = [
  "(./main.tex",
  " (./sections/broken.tex",
  "./sections/broken.tex:3: Undefined control sequence.",
  "l.3 Bad macro here: \\notdefinedanywhere",
  "                                       .",
].join('\n');

/* missingPackage.log: bang error, Emergency stop, l.3 and Fatal error. */
const MISSING_PACKAGE_LOG = [
  "(./main.tex",
  "! LaTeX Error: File `notarealpackage.sty' not found.",
  "",
  "Type X to quit or <RETURN> to proceed,",
  "or enter new name. (Default extension: sty)",
  "",
  "Enter file name: ",
  "./main.tex:3: Emergency stop.",
  "<read *> ",
  "         ",
  "l.3 \\begin",
  "          {document}^^M",
  "*** (cannot \\read from terminal in nonstop modes)",
  "./main.tex:3:  ==> Fatal error occurred, no output PDF file produced!",
].join('\n');

/* missingImage.log: LaTeX missing-file warning + pdftex.def error + l.5. */
const MISSING_IMAGE_LOG = [
  "(./main.tex",
  "LaTeX Warning: File `figures/does-not-exist.png' not found on input line 5.",
  "",
  "",
  "./main.tex:5: Package pdftex.def Error: File `figures/does-not-exist.png' not found: using draft setting.",
  "",
  "l.5 \\includegraphics[width=0.5\\linewidth]{figures/does-not-exist.png}",
].join('\n');

/* v-wrappedError.log (max_print_line=79): hard-wrapped missing-file warning. */
const WRAPPED_WARNING_LOG = [
  "(./main.tex",
  "LaTeX Warning: File `figures/a-rather-long-missing-figure-name.png' not found o",
  "n input line 5.",
].join('\n');

/* v-wrappedError.log (max_print_line=79): wrapped warning + wrapped error. */
const WRAPPED_ERROR_LOG = [
  "(./main.tex",
  "LaTeX Warning: File `figures/a-rather-long-missing-figure-name.png' not found o",
  "n input line 5.",
  "",
  "",
  "./main.tex:5: Package pdftex.def Error: File `figures/a-rather-long-missing-fig",
  "ure-name.png' not found: using draft setting.",
].join('\n');

/* boxes.log: Overfull/Underfull boxes in main.tex and sections/boxes.tex. */
const BOXES_LOG = [
  "(./main.tex",
  "Overfull \\hbox (28.91675pt too wide) detected at line 4",
  "\\OT1/cmr/m/n/10 Hello world",
  " []",
  "",
  "",
  "Underfull \\hbox (badness 10000) detected at line 5",
  "\\OT1/cmr/m/n/10 x",
  " []",
  "",
  "(./sections/boxes.tex",
  "Overfull \\hbox (65.05574pt too wide) detected at line 1",
  "\\OT1/cmr/m/n/10 Another very long line",
  " []",
  "",
  "",
  "Underfull \\hbox (badness 10000) detected at line 2",
  "\\OT1/cmr/m/n/10 y",
  " []",
  "",
  ")",
  "Overfull \\hbox (23.36122pt too wide) detected at line 7",
].join('\n');

/* v-paragraphBox.log: Overfull hbox in paragraph at lines 4--7. */
const PARAGRAPH_BOX_LOG = [
  "(./main.tex",
  "Overfull \\hbox (308.43678pt too wide) in paragraph at lines 4--7",
  "\\OT1/cmr/m/n/10 Start of para-graph. Su-per-cal-ifrag-ilis-tic-ex-pi-ali-do-cious-Su-per-cal-ifrag-ilis-tic-ex-pi-alidociousSupercalifragilisticexpialidociousSupercalifragilisticexpialidocious",
  " []",
].join('\n');

/* v-includeMulti.log: \include file warning, then main.tex warning after the stack closes. */
const INCLUDE_MULTI_LOG = [
  "(./main.tex",
  " (./sections/intro.tex",
  "",
  "LaTeX Warning: Reference `fig:included-missing' on page 2 undefined on input line 3.",
  "",
  ")",
  "",
  "[2",
  "",
  "]",
  "",
  "LaTeX Warning: Reference `sec:nowhere' on page 3 undefined on input line 6.",
].join('\n');

/* undefinedRefsIncluded.log: refs/citations in sections/intro.tex and main.tex, plus .bbl and summary. */
const UNDEFINED_REFS_INCLUDED_LOG = [
  "(./main.tex",
  " (./sections/intro.tex",
  "",
  "LaTeX Warning: Reference `sec:missing' on page 1 undefined on input line 4.",
  "",
  "",
  "LaTeX Warning: Citation `ghost2024' on page 1 undefined on input line 4.",
  "",
  ")",
  "",
  "LaTeX Warning: Reference `fig:results' on page 1 undefined on input line 6.",
  "",
  "",
  "LaTeX Warning: Citation `missingkey' on page 1 undefined on input line 6.",
  "",
  "(./main.bbl",
  "",
  "LaTeX Warning: Empty `thebibliography' environment on input line 3.",
  "",
  ")",
  "LaTeX Warning: There were undefined references.",
].join('\n');

/* v-subdir.log: main.tex at paper/main.tex; included file resolves to paper/sections/intro.tex. */
const SUBDIR_LOG = [
  "(./main.tex",
  " (./sections/intro.tex",
  "",
  "LaTeX Warning: Reference `sec:missing-in-subdir' on page 1 undefined on input line 2.",
  "",
  ")",
].join('\n');

/* v-citeOnlyNoBib.log: citation-only build with generic summary. */
const CITE_ONLY_NO_BIB_LOG = [
  "(./main.tex",
  "LaTeX Warning: Citation `missingkey' on page 1 undefined on input line 4.",
  "LaTeX Warning: There were undefined references.",
].join('\n');

/* v-citeOnlyWithBib.log: citation warning, empty-thebibliography warning, summary. */
const CITE_ONLY_WITH_BIB_LOG = [
  "(./main.tex",
  "LaTeX Warning: Citation `missingkey' on page 1 undefined on input line 4.",
  "",
  "(./main.bbl",
  "",
  "LaTeX Warning: Empty `thebibliography' environment on input line 3.",
  "",
  ")",
  "LaTeX Warning: There were undefined references.",
].join('\n');

/* v-fontWarning.log: (Font) continuation warning + run-level size-substitution summary. */
const FONT_WARNING_LOG = [
  "(./main.tex",
  "LaTeX Font Warning: Font shape `OT1/cmr/m/n' in size <4> not available",
  "(Font)              size <5> substituted on input line 4.",
  "{b:/Latex/setup/texlive/2025/texmf-var/fonts/map/pdftex/updmap/pdftex.map}] (./main.aux)",
  " ***********",
  "LaTeX2e <2024-11-01> patch level 2",
  "L3 programming layer <2025-01-18>",
  " ***********",
  "",
  "",
  "LaTeX Font Warning: Size substitutions with differences",
  "(Font)              up to 1.0pt have occurred.",
  "",
  " ) ",
].join('\n');

/* v-fontError.log: pdflatex font not loadable error. */
const FONT_ERROR_LOG = [
  "(./main.tex",
  "./main.tex:3: Font \\badfont=NoSuchFontAtAll at 10.0pt not loadable: Metric (TFM) file not found.",
  "l.3 \\font\\badfont=NoSuchFontAtAll at 10pt",
].join('\n');

/* hyperrefAmbiguous.log: three (hyperref) warnings (first and third identical). */
const HYPERREF_WARNINGS_LOG = [
  "(./main.tex",
  "Package hyperref Warning: Token not allowed in a PDF string (Unicode):",
  "(hyperref)                removing `math shift' on input line 4.",
  "",
  "",
  "Package hyperref Warning: Token not allowed in a PDF string (Unicode):",
  "(hyperref)                removing `superscript' on input line 4.",
  "",
  "",
  "Package hyperref Warning: Token not allowed in a PDF string (Unicode):",
  "(hyperref)                removing `math shift' on input line 4.",
].join('\n');

/* v-xelatexInputenc.log: warning raised while inputenc.sty is on the file stack. */
const XELATEX_INPUTENC_LOG = [
  "(./main.tex",
  "(b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/base/article.cls",
  "Document Class: article 2024/06/29 v1.4n Standard LaTeX document class",
  "(b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/base/size10.clo",
  "File: size10.clo 2024/06/29 v1.4n Standard LaTeX file (size option)",
  ")",
  ") (b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/base/inputenc.sty",
  "Package: inputenc 2024/02/08 v1.3d Input encoding file",
  "\\inpenc@prehook=\\toks17",
  "\\inpenc@posthook=\\toks18",
  "",
  "",
  "Package inputenc Warning: inputenc package ignored with utf8 based engines.",
  "",
  ") (b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/l3backend/l3backend-xetex.def",
].join('\n');

/* v-xelatexMissingFont.log: three identical fontspec errors + Font not loadable error. */
const XELATEX_MISSING_FONT_LOG = [
  "(./main.tex",
  "./main.tex:4: Package fontspec Error: ",
  "(fontspec)                The font \"NoSuchFontXYZ\" cannot be found; this may",
  "(fontspec)                be but usually is not a fontspec bug. Either there",
  "(fontspec)                is a typo in the font name/file, the font is not",
  "(fontspec)                installed (correctly), or there is a bug in the",
  "(fontspec)                underlying font loading engine (XeTeX/luaotfload).",
  "./main.tex:4: Package fontspec Error: ",
  "(fontspec)                The font \"NoSuchFontXYZ\" cannot be found; this may",
  "(fontspec)                be but usually is not a fontspec bug. Either there",
  "(fontspec)                is a typo in the font name/file, the font is not",
  "(fontspec)                installed (correctly), or there is a bug in the",
  "(fontspec)                underlying font loading engine (XeTeX/luaotfload).",
  "./main.tex:4: Package fontspec Error: ",
  "(fontspec)                The font \"NoSuchFontXYZ\" cannot be found; this may",
  "(fontspec)                be but usually is not a fontspec bug. Either there",
  "(fontspec)                is a typo in the font name/file, the font is not",
  "(fontspec)                installed (correctly), or there is a bug in the",
  "(fontspec)                underlying font loading engine (XeTeX/luaotfload).",
  "./main.tex:4: Font TU/NoSuchFontXYZ(0)/m/n/10=NoSuchFontXYZ at 10.0pt not loadable: Metric (TFM) file or installed font not found.",
  "<to be read again> ",
].join('\n');

/* v-epstopdfAfterGraphicxNoEps.log: epstopdf shell-escape warning + grfext info lines. */
const EPSTOPDF_WARNING_EXCERPT = [
  "Package epstopdf Warning: Shell escape feature is not enabled.",
  "",
  "Package epstopdf-base Info: Redefining graphics rule for `.eps' on input line 485.",
  "Package grfext Info: Graphics extension search list:",
  "(grfext)             [.pdf,.png,.jpg,.mps,.jpeg,.jbig2,.jb2,.PDF,.PNG,.JPG,.JPEG,.JBIG2,.JB2,.eps]",
  "(grfext)             \\AppendGraphicsExtensions on input line 504.",
].join('\n');

/* v-epstopdfAfterGraphicx.log: policy warning + converted-PDF error. */
const EPSTOPDF_ERROR_LOG = [
  "(./main.tex",
  "Package epstopdf Warning: Shell escape feature is not enabled.",
  "Package grfext Info: Graphics extension search list:",
  "(grfext)             [.pdf,.png,.jpg,.mps,.jpeg,.jbig2,.jb2,.PDF,.PNG,.JPG,.JPEG,.JBIG2,.JB2,.eps]",
  "(grfext)             \\AppendGraphicsExtensions on input line 504.",
  "./main.tex:5: Package pdftex.def Error: File `figures/plot-eps-converted-to.pdf' not found: using draft setting.",
].join('\n');

/* v-labelChanged2-pass1.log: undefined reference + summary + Label(s) may have changed. */
const LABEL_CHANGED_LOG = [
  "(./main.tex",
  "LaTeX Warning: Reference `sec:one' on page 3 undefined on input line 9.",
  "",
  "",
  "",
  "[3] (./main.aux)",
  " ***********",
  "LaTeX2e <2024-11-01> patch level 2",
  "L3 programming layer <2025-01-18>",
  " ***********",
  "",
  "",
  "LaTeX Warning: There were undefined references.",
  "",
  "",
  "LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.",
].join('\n');


const MAIN_ONLY = { projectFiles: ['main.tex'], workDir: 'C:/work/main', mainFile: 'main.tex' };
const MULTI_FILE = {
  projectFiles: [
    'main.tex',
    'sections/intro.tex',
    'sections/method.tex',
    'sections/boxes.tex',
    'sections/broken.tex',
    'references.bib',
  ],
  workDir: 'C:/work/main',
  mainFile: 'main.tex',
};
const SUBDIR = {
  projectFiles: ['paper/main.tex', 'paper/sections/intro.tex'],
  workDir: 'C:/work/paper',
  sourcePrefix: 'paper',
  mainFile: 'paper/main.tex',
};

/** Unmapped diagnostics must not carry any fabricated file/line. */
function expectUnmapped(diagnostic: LatexDiagnostic): void {
  expect(diagnostic.reliable).toBe(false);
  expect(diagnostic).not.toHaveProperty('file');
  expect(diagnostic).not.toHaveProperty('line');
}

function expectMapped(diagnostic: LatexDiagnostic, file: string, line: number): void {
  expect(diagnostic.reliable).toBe(true);
  expect(diagnostic.file).toBe(file);
  expect(diagnostic.line).toBe(line);
}

describe('parseLatexLog — clean logs', () => {
  it('returns zero diagnostics for a resolved multi-file build with bibliography', () => {
    const diagnostics = parseLatexLog(CLEAN_FULL_LOG, MULTI_FILE);
    expect(diagnostics).toEqual([]);
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 0, warnings: 0 });
  });

  it('returns an empty list for an empty or non-log input', () => {
    expect(parseLatexLog('')).toEqual([]);
    expect(parseLatexLog('   \n\n  ')).toEqual([]);
  });
});

describe('parseLatexLog — real TeX errors', () => {
  it('maps an undefined control sequence in main.tex from file-line-error context', () => {
    const diagnostics = parseLatexLog(UNDEFINED_MACRO_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('error');
    expect(diagnostic.category).toBe('syntax');
    expectMapped(diagnostic, 'main.tex', 5);
    expect(diagnostic.message).toBe('Undefined control sequence.');
    expect(diagnostic.raw).toContain('./main.tex:5: Undefined control sequence.');
    expect(diagnostic.source).toBe('latex');
    expect(diagnostic.id).toBe('diag-1');
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 1, warnings: 0 });
  });

  it('maps an undefined control sequence in an \\input file to that file', () => {
    const diagnostics = parseLatexLog(ERROR_IN_INCLUDED_LOG, MULTI_FILE);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('error');
    expect(diagnostic.category).toBe('syntax');
    expectMapped(diagnostic, 'sections/broken.tex', 3);
    expect(diagnostic.message).toBe('Undefined control sequence.');
    expect(diagnostic.raw).toContain('./sections/broken.tex:3: Undefined control sequence.');
  });

  it('maps a missing package via the file-line Emergency stop (never guesses the \\usepackage line)', () => {
    const diagnostics = parseLatexLog(MISSING_PACKAGE_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('error');
    expect(diagnostic.category).toBe('missing-package');
    // TeX's own file-line-error context says main.tex:3 (the line where it
    // stopped: l.3 \begin{document}); the parser attaches that authoritative
    // location instead of inventing line 2 for the \usepackage command.
    expectMapped(diagnostic, 'main.tex', 3);
    expect(diagnostic.message).toBe("LaTeX Error: File `notarealpackage.sty' not found.");
    expect(diagnostic.raw).toContain("! LaTeX Error: File `notarealpackage.sty' not found.");
    // The trailing Fatal error / Emergency stop entries never duplicate the error.
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 1, warnings: 0 });
  });

  it('keeps one missing-file error for a missing image and drops the duplicate warning', () => {
    const diagnostics = parseLatexLog(MISSING_IMAGE_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('error');
    expect(diagnostic.category).toBe('missing-file');
    expectMapped(diagnostic, 'main.tex', 5);
    expect(diagnostic.message).toBe(
      "Package pdftex.def Error: File `figures/does-not-exist.png' not found: using draft setting.",
    );
    // The preceding `LaTeX Warning: File ... not found on input line 5.` is deduped.
    expect(diagnostics.some((item) => item.severity === 'warning')).toBe(false);
  });

  it('classifies a font that cannot be loaded as font and maps its file-line location', () => {
    const diagnostics = parseLatexLog(FONT_ERROR_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('error');
    expect(diagnostic.category).toBe('font');
    expectMapped(diagnostic, 'main.tex', 3);
    expect(diagnostic.message).toContain('not loadable: Metric (TFM) file not found.');
  });

  it('joins (fontspec) error continuations and dedupes repeated error blocks', () => {
    const diagnostics = parseLatexLog(XELATEX_MISSING_FONT_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(2);
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 2, warnings: 0 });
    const [fontspecError, fontError] = diagnostics;
    expect(fontspecError.category).toBe('font');
    expectMapped(fontspecError, 'main.tex', 4);
    expect(fontspecError.message).toBe(
      'Package fontspec Error: The font "NoSuchFontXYZ" cannot be found; this may be but usually is not a fontspec bug. Either there is a typo in the font name/file, the font is not installed (correctly), or there is a bug in the underlying font loading engine (XeTeX/luaotfload).',
    );
    expect(fontspecError.message).not.toContain('(fontspec)');
    expect(fontspecError.raw).toContain('(fontspec)');
    expect(fontError.category).toBe('font');
    expectMapped(fontError, 'main.tex', 4);
    expect(fontError.message).toBe(
      'Font TU/NoSuchFontXYZ(0)/m/n/10=NoSuchFontXYZ at 10.0pt not loadable: Metric (TFM) file or installed font not found.',
    );
    // `<to be read again>` is TeX error context, not a wrapped error continuation.
    expect(fontError.message).not.toContain('<to be read again>');
  });

  it('maps a bang error through l.N context, and leaves it unfiled without one', () => {
    const withContext = ['(./main.tex', '! Undefined control sequence.', 'l.9 \\badmacro'].join('\n');
    const mapped = parseLatexLog(withContext, MAIN_ONLY);
    expect(mapped).toHaveLength(1);
    expect(mapped[0].category).toBe('syntax');
    expectMapped(mapped[0], 'main.tex', 9);
    expect(mapped[0].raw).toContain('! Undefined control sequence.');

    const withoutContext = ['(./main.tex', '! Undefined control sequence.'].join('\n');
    const unmapped = parseLatexLog(withoutContext, MAIN_ONLY);
    expect(unmapped).toHaveLength(1);
    expect(unmapped[0].message).toBe('Undefined control sequence.');
    expectUnmapped(unmapped[0]);
  });

  it('never maps a file-line error from a non-project path', () => {
    const external = parseLatexLog(
      'b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/foo/foo.sty:12: Undefined control sequence.',
      MAIN_ONLY,
    );
    expect(external).toHaveLength(1);
    expect(external[0].message).toBe('Undefined control sequence.');
    expectUnmapped(external[0]);

    const unknownRelative = parseLatexLog('./sections/ghost.tex:9: Undefined control sequence.', MAIN_ONLY);
    expect(unknownRelative).toHaveLength(1);
    expectUnmapped(unknownRelative[0]);
  });

  it('does not leak the parent file into a bang error raised inside a package file', () => {
    const log = [
      '(./main.tex',
      '(b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/foo/foo.sty',
      '! Package foo Error: bad option',
      'l.12 \\foo',
      ')',
    ].join('\n');
    const diagnostics = parseLatexLog(log, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].severity).toBe('error');
    expect(diagnostics[0].message).toContain('Package foo Error: bad option');
    expectUnmapped(diagnostics[0]);
  });
});

describe('parseLatexLog — wrapped error messages', () => {
  it('rejoins a hard-wrapped warning and maps it to the explicit input line', () => {
    const diagnostics = parseLatexLog(WRAPPED_WARNING_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('warning');
    expect(diagnostic.category).toBe('missing-file');
    expectMapped(diagnostic, 'main.tex', 5);
    expect(diagnostic.message).toBe(
      "File `figures/a-rather-long-missing-figure-name.png' not found on input line 5.",
    );
    expect(diagnostic.raw).toContain('\n');
  });

  it('rejoins a hard-wrapped file-line error verbatim and dedupes its warning', () => {
    const diagnostics = parseLatexLog(WRAPPED_ERROR_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.severity).toBe('error');
    expect(diagnostic.category).toBe('missing-file');
    expectMapped(diagnostic, 'main.tex', 5);
    // The hard-wrapped file name is rejoined without an invented space.
    expect(diagnostic.message).toBe(
      "Package pdftex.def Error: File `figures/a-rather-long-missing-figure-name.png' not found: using draft setting.",
    );
    expect(diagnostic.raw).toContain('missing-fig\nure-name.png');
  });
});

describe('parseLatexLog — multi-file references, citations and stack isolation', () => {
  it('maps undefined references and citations in included files to their own file and line', () => {
    const diagnostics = parseLatexLog(UNDEFINED_REFS_INCLUDED_LOG, MULTI_FILE);
    expect(diagnostics).toHaveLength(5);
    expect(diagnostics.map((d) => [d.category, d.file, d.line, d.reliable])).toEqual([
      ['undefined-reference', 'sections/intro.tex', 4, true],
      ['undefined-citation', 'sections/intro.tex', 4, true],
      ['undefined-reference', 'main.tex', 6, true],
      ['undefined-citation', 'main.tex', 6, true],
      ['other', undefined, undefined, false],
    ]);
    expect(diagnostics[0].message).toBe("Reference `sec:missing' on page 1 undefined on input line 4.");
    expect(diagnostics[1].message).toBe("Citation `ghost2024' on page 1 undefined on input line 4.");
    expect(diagnostics[2].message).toBe("Reference `fig:results' on page 1 undefined on input line 6.");
    expect(diagnostics[3].message).toBe("Citation `missingkey' on page 1 undefined on input line 6.");
    // Generated .bbl content is not a project source file: explicit "on input line 3"
    // must NOT be attached to main.tex, and the raw log line is preserved.
    expect(diagnostics[4].message).toBe("Empty `thebibliography' environment on input line 3.");
    expect(diagnostics[4].raw).toBe("LaTeX Warning: Empty `thebibliography' environment on input line 3.");
    expectUnmapped(diagnostics[4]);
    // The generic summary is dropped because specific reference/citation entries exist.
    expect(diagnostics.some((d) => /There were undefined references/.test(d.message))).toBe(false);
    expect(diagnostics.every((d) => d.severity === 'warning')).toBe(true);
  });

  it('keeps the file stack isolated across \\include boundaries', () => {
    const diagnostics = parseLatexLog(INCLUDE_MULTI_LOG, MULTI_FILE);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0].message).toBe("Reference `fig:included-missing' on page 2 undefined on input line 3.");
    expectMapped(diagnostics[0], 'sections/intro.tex', 3);
    expect(diagnostics[1].message).toBe("Reference `sec:nowhere' on page 3 undefined on input line 6.");
    expectMapped(diagnostics[1], 'main.tex', 6);
    expect(diagnostics.some((d) => /There were undefined references/.test(d.message))).toBe(false);
  });

  it('maps an included file relative to a subdirectory main file (sourcePrefix)', () => {
    const diagnostics = parseLatexLog(SUBDIR_LOG, SUBDIR);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].category).toBe('undefined-reference');
    expectMapped(diagnostics[0], 'paper/sections/intro.tex', 2);
    expect(diagnostics[0].message).toBe("Reference `sec:missing-in-subdir' on page 1 undefined on input line 2.");
  });

  it('drops the generic undefined-references summary when only citations are undefined', () => {
    const diagnostics = parseLatexLog(CITE_ONLY_NO_BIB_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    const [diagnostic] = diagnostics;
    expect(diagnostic.category).toBe('undefined-citation');
    expectMapped(diagnostic, 'main.tex', 4);
    expect(diagnostic.message).toBe("Citation `missingkey' on page 1 undefined on input line 4.");
    // LaTeX emits "There were undefined references." even for citation-only builds;
    // it is redundant once the specific citation entry is present.
    expect(diagnostics.some((d) => /There were undefined references/.test(d.message))).toBe(false);
  });

  it('keeps .bbl warnings unfiled and drops the summary for citation-only builds', () => {
    const diagnostics = parseLatexLog(CITE_ONLY_WITH_BIB_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(2);
    expectMapped(diagnostics[0], 'main.tex', 4);
    expect(diagnostics[1].category).toBe('other');
    expect(diagnostics[1].message).toBe("Empty `thebibliography' environment on input line 3.");
    expectUnmapped(diagnostics[1]);
    expect(diagnostics.some((d) => /There were undefined references/.test(d.message))).toBe(false);
  });

  it('surfaces BibTeX missing-entry warnings as unmapped citation diagnostics', () => {
    const combined = CITE_ONLY_WITH_BIB_LOG + '\n' + 'Warning--I didn\'t find a database entry for "missingkey"';
    const diagnostics = parseLatexLog(combined, MAIN_ONLY);
    expect(diagnostics).toHaveLength(3);
    expectMapped(diagnostics[0], 'main.tex', 4);
    expect(diagnostics[1].category).toBe('other');
    expectUnmapped(diagnostics[1]);
    const bibtexWarning = diagnostics[2];
    expect(bibtexWarning.severity).toBe('warning');
    expect(bibtexWarning.category).toBe('undefined-citation');
    expect(bibtexWarning.message).toBe('Warning--I didn\'t find a database entry for "missingkey"');
    expect(bibtexWarning.source).toBe('bibtex');
    expectUnmapped(bibtexWarning);
    expect(diagnostics.some((d) => /There were undefined references/.test(d.message))).toBe(false);
  });

  it('keeps BibTeX missing-database errors unfiled, sourced as bibtex and ordered first', () => {
    const combined = CITE_ONLY_WITH_BIB_LOG + '\n' + "I couldn't open database file references-missing.bib";
    const diagnostics = parseLatexLog(combined, MAIN_ONLY);
    expect(diagnostics).toHaveLength(3);
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 1, warnings: 2 });
    const [error, citation, bbl] = diagnostics;
    expect(error.severity).toBe('error');
    expect(error.category).toBe('missing-file');
    expect(error.message).toBe("I couldn't open database file references-missing.bib");
    expect(error.source).toBe('bibtex');
    expectUnmapped(error);
    expectMapped(citation, 'main.tex', 4);
    expect(bbl.category).toBe('other');
    expectUnmapped(bbl);
  });
});

describe('parseLatexLog — boxes', () => {
  it('maps Overfull/Underfull boxes across main.tex and an \\input file without leaking', () => {
    const diagnostics = parseLatexLog(BOXES_LOG, MULTI_FILE);
    expect(diagnostics).toHaveLength(5);
    expect(diagnostics.every((d) => d.severity === 'warning' && d.category === 'box' && d.reliable)).toBe(true);
    expect(diagnostics.map((d) => [d.file, d.line])).toEqual([
      ['main.tex', 4],
      ['main.tex', 5],
      ['sections/boxes.tex', 1],
      ['sections/boxes.tex', 2],
      ['main.tex', 7],
    ]);
    expect(diagnostics[0].message).toBe('Overfull \\hbox (28.91675pt too wide) detected at line 4');
    expect(diagnostics[1].message).toBe('Underfull \\hbox (badness 10000) detected at line 5');
    expect(diagnostics[2].message).toBe('Overfull \\hbox (65.05574pt too wide) detected at line 1');
    expect(diagnostics[4].message).toBe('Overfull \\hbox (23.36122pt too wide) detected at line 7');
  });

  it('maps an Overfull box reported "in paragraph at lines N--M"', () => {
    const diagnostics = parseLatexLog(PARAGRAPH_BOX_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].category).toBe('box');
    expectMapped(diagnostics[0], 'main.tex', 4);
    expect(diagnostics[0].message).toBe('Overfull \\hbox (308.43678pt too wide) in paragraph at lines 4--7');
  });

  it('keeps a box warning unfiled when the stack only holds a generated file', () => {
    const log = [
      '(./main.tex',
      '(./main.aux',
      'Overfull \\hbox (10.0pt too wide) detected at line 4',
      ')',
    ].join('\n');
    const diagnostics = parseLatexLog(log, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].category).toBe('box');
    expect(diagnostics[0].message).toBe('Overfull \\hbox (10.0pt too wide) detected at line 4');
    expectUnmapped(diagnostics[0]);
  });
});

describe('parseLatexLog — warnings, summaries and suppression', () => {
  it('joins (Font) continuations, maps the warning with an input line and leaves the run summary unfiled', () => {
    const diagnostics = parseLatexLog(FONT_WARNING_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics.every((d) => d.category === 'font' && d.severity === 'warning')).toBe(true);
    expectMapped(diagnostics[0], 'main.tex', 4);
    expect(diagnostics[0].message).toBe(
      "Font shape `OT1/cmr/m/n' in size <4> not available size <5> substituted on input line 4.",
    );
    expect(diagnostics[0].raw).toContain('(Font)');
    // Run-level font summary has no explicit line: keep it unfiled instead of borrowing main.tex.
    expect(diagnostics[1].message).toBe('Size substitutions with differences up to 1.0pt have occurred.');
    expect(diagnostics[1].raw).toContain('(Font)');
    expectUnmapped(diagnostics[1]);
  });

  it('joins same-package (hyperref) continuations and dedupes identical warnings', () => {
    const diagnostics = parseLatexLog(HYPERREF_WARNINGS_LOG, MAIN_ONLY);
    // The real log has three warnings; the first and third are identical.
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics.every((d) => d.severity === 'warning' && d.category === 'other')).toBe(true);
    expectMapped(diagnostics[0], 'main.tex', 4);
    expectMapped(diagnostics[1], 'main.tex', 4);
    expect(diagnostics[0].message).toBe("Token not allowed in a PDF string (Unicode): removing `math shift' on input line 4.");
    expect(diagnostics[1].message).toBe("Token not allowed in a PDF string (Unicode): removing `superscript' on input line 4.");
    expect(diagnostics[0].raw).toContain('(hyperref)');
  });

  it('suppresses the expected epstopdf shell-escape policy warning from structured diagnostics', () => {
    // EasyTex deliberately disables shell escape, so this warning is expected noise.
    // It stays in the raw Build Log, but must not appear as a structured diagnostic.
    expect(EPSTOPDF_WARNING_EXCERPT).toContain('Package epstopdf Warning: Shell escape feature is not enabled.');
    expect(parseLatexLog(EPSTOPDF_WARNING_EXCERPT, MAIN_ONLY)).toEqual([]);
  });

  it('keeps the epstopdf conversion error while suppressing the policy warning', () => {
    const diagnostics = parseLatexLog(EPSTOPDF_ERROR_LOG, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].severity).toBe('error');
    expect(diagnostics[0].category).toBe('missing-file');
    expectMapped(diagnostics[0], 'main.tex', 5);
    expect(diagnostics[0].message).toBe(
      "Package pdftex.def Error: File `figures/plot-eps-converted-to.pdf' not found: using draft setting.",
    );
    expect(diagnostics.some((d) => /Shell escape feature is not enabled/.test(d.message))).toBe(false);
  });

  it('leaves a warning raised inside a package file unfiled, even with an explicit input line', () => {
    const xelatex = parseLatexLog(XELATEX_INPUTENC_LOG, MAIN_ONLY);
    expect(xelatex).toHaveLength(1);
    expect(xelatex[0].category).toBe('other');
    expect(xelatex[0].message).toBe('inputenc package ignored with utf8 based engines.');
    expect(xelatex[0].raw).toContain('Package inputenc Warning:');
    expectUnmapped(xelatex[0]);

    const syntheticPackageWarning = [
      '(./main.tex',
      '(b:/Latex/setup/texlive/2025/texmf-dist/tex/latex/somepkg/somepkg.sty',
      'Package somepkg Warning: Deprecated option on input line 12.',
      ')',
    ].join('\n');
    const fromPackage = parseLatexLog(syntheticPackageWarning, MAIN_ONLY);
    expect(fromPackage).toHaveLength(1);
    expect(fromPackage[0].message).toBe('Deprecated option on input line 12.');
    // The stack top is somepkg.sty (not a project file), so "on input line 12" must not leak to main.tex.
    expectUnmapped(fromPackage[0]);
  });

  it('does not map a warning when the file stack has an unresolved parenthesis', () => {
    const log = [
      '(./main.tex',
      'Some log text (unclosed parenthesis',
      "LaTeX Warning: Reference `x' on page 1 undefined on input line 7.",
    ].join('\n');
    const diagnostics = parseLatexLog(log, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].category).toBe('undefined-reference');
    expect(diagnostics[0].message).toBe("Reference `x' on page 1 undefined on input line 7.");
    expectUnmapped(diagnostics[0]);
  });

  it('keeps summary warnings unfiled and only drops them when specifics exist', () => {
    // Real two-pass build: the generic summary is dropped, Label(s) may have changed remains unfiled.
    const labelChanged = parseLatexLog(LABEL_CHANGED_LOG, MAIN_ONLY);
    expect(labelChanged).toHaveLength(2);
    expectMapped(labelChanged[0], 'main.tex', 9);
    expect(labelChanged[0].message).toBe("Reference `sec:one' on page 3 undefined on input line 9.");
    expect(labelChanged[1].category).toBe('other');
    expect(labelChanged[1].message).toBe('Label(s) may have changed. Rerun to get cross-references right.');
    expectUnmapped(labelChanged[1]);
    expect(labelChanged.some((d) => /There were undefined references/.test(d.message))).toBe(false);

    // With no specific entries, the generic summaries are retained (still unfiled).
    const onlySummaries = [
      '(./main.tex',
      'LaTeX Warning: There were undefined references.',
      'LaTeX Warning: There were undefined citations.',
      'LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.',
    ].join('\n');
    const summaries = parseLatexLog(onlySummaries, MAIN_ONLY);
    expect(summaries.map((d) => d.category)).toEqual(['undefined-reference', 'undefined-citation', 'other']);
    expect(summaries.every((d) => d.severity === 'warning')).toBe(true);
    for (const diagnostic of summaries) expectUnmapped(diagnostic);
    expect(summaries[0].raw).toBe('LaTeX Warning: There were undefined references.');
  });
});

describe('parseLatexLog — ordering, ids, paths and robustness', () => {
  it('sorts errors before warnings with stable diag-N ids and consistent counts', () => {
    const log = [
      '(./main.tex',
      "LaTeX Warning: Reference `x' on page 1 undefined on input line 4.",
      './main.tex:7: Undefined control sequence.',
    ].join('\n');
    const diagnostics = parseLatexLog(log, MAIN_ONLY);
    expect(diagnostics.map((d) => [d.id, d.severity, d.file, d.line])).toEqual([
      ['diag-1', 'error', 'main.tex', 7],
      ['diag-2', 'warning', 'main.tex', 4],
    ]);
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 1, warnings: 1 });
    expect(new Set(diagnostics.map((d) => d.id)).size).toBe(diagnostics.length);
  });

  it('normalises Windows absolute paths inside workDir and rejects paths outside the project', () => {
    const inside = parseLatexLog(
      'C:/work/main/sections/intro.tex:12: Undefined control sequence.',
      { projectFiles: ['main.tex', 'sections/intro.tex'], workDir: 'C:\\work\\main' },
    );
    expect(inside).toHaveLength(1);
    expectMapped(inside[0], 'sections/intro.tex', 12);

    const outside = parseLatexLog('C:/work/other/secret.tex:9: Undefined control sequence.', {
      projectFiles: ['main.tex', 'sections/intro.tex'],
      workDir: 'C:/work/main',
    });
    expect(outside).toHaveLength(1);
    expectUnmapped(outside[0]);

    // Canonicalised absolute path outside workDir: accepted only via an unambiguous
    // project-file suffix match.
    const canonicalised = parseLatexLog(
      'D:/mirror/project/sections/intro.tex:12: Undefined control sequence.',
      { projectFiles: ['main.tex', 'sections/intro.tex'], workDir: 'C:/work/main' },
    );
    expect(canonicalised).toHaveLength(1);
    expectMapped(canonicalised[0], 'sections/intro.tex', 12);
  });

  it('maps a relative file-line error when projectFiles is omitted', () => {
    const diagnostics = parseLatexLog('./sections/intro.tex:8: Undefined control sequence.');
    expect(diagnostics).toHaveLength(1);
    expectMapped(diagnostics[0], 'sections/intro.tex', 8);
  });

  it('strips ANSI escapes and handles CRLF line endings', () => {
    const log = '\u001b[31m./main.tex:5: Undefined control sequence.\u001b[0m\r\n';
    const diagnostics = parseLatexLog(log, MAIN_ONLY);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].message).toBe('Undefined control sequence.');
    expectMapped(diagnostics[0], 'main.tex', 5);
  });

  it('reports BibTeX and Biber tool errors with their source and no fabricated location', () => {
    const bibtexStyle = parseLatexLog("I couldn't open style file plain.bst\n---line 3 of file main.aux", MAIN_ONLY);
    expect(bibtexStyle).toHaveLength(1);
    expect(bibtexStyle[0].severity).toBe('error');
    expect(bibtexStyle[0].category).toBe('missing-package');
    expect(bibtexStyle[0].source).toBe('bibtex');
    expectUnmapped(bibtexStyle[0]);

    const biberError = parseLatexLog('ERROR - BibTeX subsystem: references.bib, line 3, syntax error', MAIN_ONLY);
    expect(biberError).toHaveLength(1);
    expect(biberError[0].severity).toBe('error');
    expect(biberError[0].category).toBe('other');
    expect(biberError[0].source).toBe('biber');
    expectUnmapped(biberError[0]);

    const bibtexEntry = parseLatexLog('Warning--I didn\'t find a database entry for "ghost"', MAIN_ONLY);
    expect(bibtexEntry).toHaveLength(1);
    expect(bibtexEntry[0].severity).toBe('warning');
    expect(bibtexEntry[0].category).toBe('undefined-citation');
    expect(bibtexEntry[0].source).toBe('bibtex');
    expectUnmapped(bibtexEntry[0]);
  });
});

describe('classifyError and countDiagnostics', () => {
  it('classifies missing packages, missing assets, font problems and syntax errors', () => {
    const cases: Array<[string, string]> = [
      ["LaTeX Error: File `missing.sty' not found.", 'missing-package'],
      ["LaTeX Error: File `custom.cls' not found.", 'missing-package'],
      ["I can't find file `foo.sty'.", 'missing-package'],
      ["LaTeX Error: File `figures/plot.png' not found.", 'missing-file'],
      ["Package pdftex.def Error: File `figures/plot-eps-converted-to.pdf' not found: using draft setting.", 'missing-file'],
      ["I can't find file `chapters/intro.tex'.", 'missing-file'],
      ['Font \\bad=NoSuch at 10.0pt not loadable: Metric (TFM) file not found.', 'font'],
      ['Package fontspec Error: The font "NoSuchFontXYZ" cannot be found; this may be a typo.', 'font'],
      ['Undefined control sequence.', 'syntax'],
      ['Missing $ inserted.', 'syntax'],
      ['LaTeX Error: Environment foo undefined.', 'syntax'],
      ['Package biblatex Error: File `main.bbl\' not created by biblatex.', 'syntax'],
      ["I couldn't open database file references.bib", 'missing-file'],
      ["I couldn't open style file plain.bst", 'missing-package'],
      ["Citation `x' on page 1 undefined on input line 4.", 'undefined-citation'],
      ["Reference `x' on page 1 undefined on input line 4.", 'undefined-reference'],
    ];
    for (const [message, expected] of cases) {
      expect(classifyError(message), message).toBe(expected);
    }
  });

  it('counts errors and warnings and handles an empty list', () => {
    expect(countDiagnostics([])).toEqual({ errors: 0, warnings: 0 });
    const diagnostics = parseLatexLog(MISSING_IMAGE_LOG, MAIN_ONLY);
    expect(countDiagnostics(diagnostics)).toEqual({ errors: 1, warnings: 0 });
    const warnings = parseLatexLog(UNDEFINED_REFS_INCLUDED_LOG, MULTI_FILE);
    expect(countDiagnostics(warnings)).toEqual({ errors: 0, warnings: 5 });
  });
});
