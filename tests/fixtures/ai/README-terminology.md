# AI terminology test fixtures

`consistency-main.tex` + `consistency-analysis.tex` are copied into a temporary project
(`main.tex` and `sections/analysis.tex`, included via `\input{sections/analysis}`) by
`tests/ai-terminology.test.ts` to exercise `checkTermConsistency`.

Seeded confirmed terms and expected findings:

| Term | Abbr | Notes | Expected finding |
| --- | --- | --- | --- |
| Semantic Anchor Bank | SAB | first use `Semantic Anchor Bank (SAB)` on main:4; alias `Semantic Anchor Memory` used on main:6; preferred `语义锚库`, candidate `语义锚点库` | `alias-variant` main:6; `inconsistent-translation` main:5 (comment uses `语义锚点库`; `语义锚库` also present) |
| open-vocabulary segmentation | OVS | first bare use `OVS` on main:4; definition appears later in sections/analysis.tex:2 | `first-use-full-form` main:4 |
| Cross-modal Alignment Graph | CAG | used on main:9, full form never appears | `abbreviation-undefined` main:9 |
| Anchor Alignment Module | AAM | first use defined on sections/analysis.tex:2; preferred `锚点对齐模块` never used while Chinese exists in main:5 | `preferred-term-unused` (info) sections/analysis.tex:2 |

The `SAB` term is compliant at first use, so it produces no `first-use-full-form` issue.
