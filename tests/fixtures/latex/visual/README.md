# V0.3 Visual Layout Engine fixtures

All fixtures compile with real TeX Live 2025 (pdfLaTeX). They exercise the paper object model, object↔PDF mapping, layout intents, trial compilation and source-backed Smart Table editing. Image assets come from `../assets/figure.png` (imported as `figures/figure.png`).

| Fixture | Purpose | Expected real behaviour |
| --- | --- | --- |
| `fig-single/main.tex` | Workflow A (image width/caption edit), single-column figure | One `figure[ht]`, width `0.42\\linewidth`, label `fig:single`, caption `SINGLE-FIGURE-CAPTION`; two pages; real image bbox measurable in PDF |
| `twocol-floats/main.tex` | Workflow B (single↔double switch), multiple floats, one vs two column | Two-column article with `figure*`, `table*`, single `figure`, single `table`, two pages; starred floats span text width, single floats stay in one column |
| `cross-page/main.tex` | Cross-page / deferred floats | Two-column article with bottom floats and long filler; LaTeX may defer a float to a later page; mapping must bind it to the actual page |
| `dup-missing/main.tex` | Ambiguity handling: duplicate captions, missing labels, caption-less table | Two identical captions without labels → ambiguous mapping; manual object selection required; table without caption must not be guessed |
| `complex-custom/main.tex` | Complex nesting, comments, escapes, custom macros/environments | `notebox` environment, itemize, comments containing fake figure/end tokens, custom `\\datanum` macro, `\\figwidth` custom width expression; object ranges must stay exact and untouched text preserved |
| `tables/main.tex` | Workflow D: standard and complex tables | 1) standard booktabs `table` (editable, numeric); 2) `table*` with direction arrows `↑/↓` (editable, direction inference); 3) complex table with `\\multicolumn` and custom macros → read-only with reasons |
| `multifile/main.tex` + `sections/analysis.tex` | Multi-file paper objects | Figure + table defined in an included file; POM resolves `\\input`, source ranges point at `sections/analysis.tex`, and patches/moves edit only that included file (never `main.tex`) |
| `restricted-template/main.tex` + `eastex-template.md` | Template constraints | Profile allows only `[t]` placements, disallows starred floats, width and centering edits; EasyTex must block incompatible intents and show template notes |

Notes:
- The fixtures intentionally do not use `[H]`, forced page breaks or template rewrites; EasyTex must never introduce them.
- `eastex-template.md` is a supported project text file (included in the source fingerprint) and is never compiled.
- Table fixtures contain simulated demo numbers, consistent with the rest of the project.
