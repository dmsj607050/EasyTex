# Conference template fixture (EasyConf)

Our own minimal conference-paper class for the V0.4 pre-check
"real conference-paper template compile + visual compatibility". No third-party
venue class is bundled or downloaded.

| File | Purpose |
| --- | --- |
| eastexconf.cls | Own minimal conference class built on article: two-column letterpaper, 0.72in margins, 0.25in gutter, times-like font, full-width title/author/abstract block, compact headings, "Fig. N:" figure captions and "Table N:" table captions. |
| main.tex | EasyConf demo manuscript (simulated demo numbers only): full-width title + abstract + keywords, two-column body, fig:teaser (figure*), fig:method (figure), tab:main (table*), tab:ablation (table), 5 sections + 3 subsections + 16 paragraphs, inline thebibliography references. |
| figures/figure.png | Imported from tests/fixtures/latex/assets/figure.png (320x180 raster) as the shared figure asset. |

Compile: pdfLaTeX (primary, 3 pages) and XeLaTeX (optional compatibility, 3 pages).
The class file must be imported as the project file eastexconf.cls so pdflatex
resolves it from the job working directory; it is a normal project text file and
is part of the source fingerprint.

Expected mapping (pdfLaTeX, TeX Live 2025): two-column layout with text area
51.84..560.16pt, columnWidth 245.16pt, gutter 18pt; fig:teaser page 2 double,
fig:method page 2 single, tab:main page 3 double, tab:ablation page 3 single;
8 section/subsection anchors and 16 paragraph anchors via SyncTeX.

This fixture intentionally covers a class-file template without depending on any
external .sty/.bst files beyond packages shipped with TeX Live (geometry, times,
graphicx, booktabs, amsmath).
