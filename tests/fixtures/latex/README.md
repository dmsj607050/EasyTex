# Real LaTeX integration fixtures (EasyTex V0.2)

These are real, compilable LaTeX sources used by `tests/real-compile.test.ts`.
Every test compiles them through the real local service and the installed TeX Live
distribution; nothing here is a mock log or a fake PDF.

| Fixture | Engine | Purpose |
| --- | --- | --- |
| `article/main.tex` | pdflatex | Single-column article with title, abstract, paragraphs, math and cross-references. |
| `twocolumn/main.tex` | xelatex | Two-column article with Unicode punctuation and a booktabs table in one column. |
| `math/main.tex` | lualatex | Display equations (Gaussian integral, Maxwell equations, quadratic formula). |
| `image/main.tex` + `assets/figure.png` / `assets/figure.pdf` | pdflatex | PNG and PDF graphics via `\includegraphics`. |
| `bibtex/main.tex` + `references.bib` | pdflatex + bibtex | Classic BibTeX with `\bibliographystyle{ieeetr}` and `\bibliography`. |
| `biber/main.tex` + `references.bib` | pdflatex + biber | `biblatex` with `backend=biber` and `\printbibliography`. |
| `multifile/main.tex` + `sections/method.tex` + `sections/results.tex` | pdflatex | `\input` and `\include` from subdirectories; SyncTeX forward/reverse targets. |
| `smart-table/twocolumn.tex` | pdflatex | Marker block where a generated `PaperTable` is inserted (table vs table*). |
| `diagnostics/main.tex` + `sections/foo.tex` | pdflatex | Diagnostics inside an included file (undefined macro, undefined reference, overfull box). |
| `diagnostics/warnings.tex` | pdflatex | Overfull box mapped to main.tex plus an unmapped package warning. |
| `errors/undefined-control.tex` | pdflatex | Intentional undefined control sequence. |
| `errors/missing-package.tex` | pdflatex | Missing package (`notapackagexyz`). |
| `errors/missing-image.tex` | pdflatex | Missing graphic file. |
| `errors/infinite-loop.tex` | pdflatex | Infinite TeX loop used for cancel and timeout tests. |
| `security/shell-escape.tex` | pdflatex | `\write18` probe proving shell escape is forced off. |

`assets/figure.png` is a small real PNG raster; `assets/figure.pdf` is a copy of
`public/figures/architecture.pdf` from the EasyTex project.
