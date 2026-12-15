/* ============================================================
 * EasyTex V0.1 — demo dataset
 * A complete computer-vision research project ("GeoAnchor") plus
 * two lightweight secondary projects for multi-project switching.
 * All quantitative results, venue dates, reviews and metadata are
 * simulated demo data. Nothing here should be treated as real
 * experimental, bibliographic or venue information.
 * ============================================================ */
import type {
  AiCitation,
  Document,
  Experiment,
  Figure,
  PaperTable,
  Project,
  Reference,
  ReviewComment,
  Submission,
  Task,
  Term,
} from '@/types';
import geoAnchorMain from './latex/geoanchor-main.tex?raw';
import geoAnchorBib from './latex/geoanchor-references.bib?raw';
import geoAnchorReadme from './latex/geoanchor-readme.md?raw';
import geoAnchorFigArch from './latex/geoanchor-fig-architecture.tex?raw';
import geoAnchorFigQual from './latex/geoanchor-fig-qualitative.tex?raw';
import geoAnchorTableMain from './latex/geoanchor-table-main.tex?raw';
import luminaMain from './latex/lumina-main.tex?raw';
import sketchMain from './latex/sketchmesh-main.tex?raw';
import { seedVenues } from './venues';

export { seedVenues };

export const DEMO_PROJECT_ID = 'proj-geoanchor';
export const DEMO_DATA_NOTICE = 'All results, venue dates, reviews and metrics are simulated demo data.';

/* ----------------------------- Projects ----------------------------- */

export const seedProjects: Project[] = [
  {
    "id": "proj-geoanchor",
    "name": "GeoAnchor",
    "title": "GeoAnchor: Semantic Anchor Alignment for Open-Vocabulary Remote Sensing Segmentation",
    "description": "面向开放词汇遥感分割的语义锚点对齐框架。当前处于返修重写阶段，目标投稿 CVPR 2027（模拟）。",
    "field": "computer-vision",
    "targetVenue": "CVPR 2027",
    "targetVenueId": "conf-cvpr",
    "status": "writing",
    "progress": 72,
    "wordCount": 1840,
    "targetWords": 2600,
    "color": "#6b9bff",
    "createdAt": "2026-02-08T10:20:00+08:00",
    "updatedAt": "2026-12-14T20:40:00+08:00",
    "deadline": "2027-01-18T23:59:00+08:00",
    "tags": [
      "Open-Vocabulary Segmentation",
      "Remote Sensing",
      "Vision-Language Models"
    ],
    "collaborators": [
      {
        "id": "c-lin",
        "name": "Lin Chen",
        "initials": "LC",
        "color": "#5b8def",
        "role": "第一作者"
      },
      {
        "id": "c-yiming",
        "name": "Yiming Zhao",
        "initials": "YZ",
        "color": "#c98b4a",
        "role": "共同作者"
      },
      {
        "id": "c-sofia",
        "name": "Sofia Alvarez",
        "initials": "SA",
        "color": "#5aa99a",
        "role": "实验负责人"
      },
      {
        "id": "c-wei",
        "name": "Wei Zhang",
        "initials": "WZ",
        "color": "#a48bd8",
        "role": "通讯作者"
      }
    ],
    "template": "cvpr",
    "pinned": true,
    "lastOpenedAt": "2026-12-14T20:40:00+08:00"
  },
  {
    "id": "proj-lumina",
    "name": "LumiNet",
    "title": "LumiNet: Luminance-Aware Diffusion Priors for Low-Light Object Detection",
    "description": "将亮度感知扩散先验注入冻结检测器的低光照目标检测工作稿，正在补充消融实验。",
    "field": "computer-vision",
    "targetVenue": "CVPR 2027",
    "targetVenueId": "conf-cvpr",
    "status": "experiments",
    "progress": 36,
    "wordCount": 612,
    "targetWords": 2400,
    "color": "#c98b4a",
    "createdAt": "2026-10-22T09:15:00+08:00",
    "updatedAt": "2026-12-13T17:20:00+08:00",
    "deadline": "2027-01-18T23:59:00+08:00",
    "tags": [
      "Low-Light Vision",
      "Diffusion Models",
      "Object Detection"
    ],
    "collaborators": [
      {
        "id": "c-lin",
        "name": "Lin Chen",
        "initials": "LC",
        "color": "#5b8def",
        "role": "第一作者"
      },
      {
        "id": "c-sofia",
        "name": "Sofia Alvarez",
        "initials": "SA",
        "color": "#5aa99a",
        "role": "共同作者"
      },
      {
        "id": "c-wei",
        "name": "Wei Zhang",
        "initials": "WZ",
        "color": "#a48bd8",
        "role": "通讯作者"
      }
    ],
    "template": "cvpr",
    "lastOpenedAt": "2026-12-13T17:20:00+08:00"
  },
  {
    "id": "proj-sketchmesh",
    "name": "Sketch2Mesh",
    "title": "Sketch2Mesh: Controllable Single-View Mesh Reconstruction with Stroke-Level Priors",
    "description": "基于笔画级先验的单视图可控网格重建，处于投稿准备阶段。",
    "field": "graphics",
    "targetVenue": "SIGGRAPH 2027",
    "targetVenueId": "conf-siggraph",
    "status": "submission",
    "progress": 86,
    "wordCount": 1980,
    "targetWords": 2300,
    "color": "#5aa99a",
    "createdAt": "2026-07-19T14:00:00+08:00",
    "updatedAt": "2026-12-11T11:05:00+08:00",
    "deadline": "2027-02-10T23:59:00+08:00",
    "tags": [
      "Mesh Reconstruction",
      "Sketch",
      "3D Vision"
    ],
    "collaborators": [
      {
        "id": "c-yiming",
        "name": "Yiming Zhao",
        "initials": "YZ",
        "color": "#c98b4a",
        "role": "第一作者"
      },
      {
        "id": "c-lin",
        "name": "Lin Chen",
        "initials": "LC",
        "color": "#5b8def",
        "role": "共同作者"
      },
      {
        "id": "c-wei",
        "name": "Wei Zhang",
        "initials": "WZ",
        "color": "#a48bd8",
        "role": "通讯作者"
      }
    ],
    "template": "acm",
    "lastOpenedAt": "2026-12-11T11:05:00+08:00"
  }
];

/* ----------------------------- Documents ----------------------------- */

const luminaReadme = "# LumiNet — Working Notes\n\nDemo project for multi-project switching.\n\n- Draft: `main.tex`\n- Experiments: low-light detection ablations in progress\n- Target: CVPR 2027 (simulated)\n";
const sketchReadme = "# Sketch2Mesh — Submission Notes\n\nDemo project for a submission-stage workspace.\n\n- Draft: `main.tex`\n- Target: SIGGRAPH 2027 (simulated)\n";

export const seedDocuments: Document[] = [
  {
    id: 'doc-geo-main',
    projectId: 'proj-geoanchor',
    name: 'main.tex',
    path: 'main.tex',
    kind: 'tex',
    language: 'latex',
    content: geoAnchorMain,
    updatedAt: '2026-12-14T20:40:00+08:00',
    wordCount: 1840,
  },
  {
    id: 'doc-geo-bib',
    projectId: 'proj-geoanchor',
    name: 'references.bib',
    path: 'references.bib',
    kind: 'bib',
    language: 'bibtex',
    content: geoAnchorBib,
    updatedAt: '2026-12-10T15:30:00+08:00',
    wordCount: 420,
  },
  {
    id: 'doc-geo-fig-arch',
    projectId: 'proj-geoanchor',
    name: 'architecture.tex',
    path: 'figures/architecture.tex',
    kind: 'figure-tex',
    language: 'latex',
    content: geoAnchorFigArch,
    updatedAt: '2026-12-08T11:20:00+08:00',
  },
  {
    id: 'doc-geo-fig-qual',
    projectId: 'proj-geoanchor',
    name: 'qualitative.tex',
    path: 'figures/qualitative.tex',
    kind: 'figure-tex',
    language: 'latex',
    content: geoAnchorFigQual,
    updatedAt: '2026-12-09T16:45:00+08:00',
  },
  {
    id: 'doc-geo-table',
    projectId: 'proj-geoanchor',
    name: 'main_results.tex',
    path: 'tables/main_results.tex',
    kind: 'table-tex',
    language: 'latex',
    content: geoAnchorTableMain,
    updatedAt: '2026-12-14T20:40:00+08:00',
  },
  {
    id: 'doc-geo-readme',
    projectId: 'proj-geoanchor',
    name: 'README.md',
    path: 'README.md',
    kind: 'markdown',
    language: 'markdown',
    content: geoAnchorReadme,
    updatedAt: '2026-12-01T09:00:00+08:00',
    wordCount: 180,
  },
  {
    id: 'doc-lumina-main',
    projectId: 'proj-lumina',
    name: 'main.tex',
    path: 'main.tex',
    kind: 'tex',
    language: 'latex',
    content: luminaMain,
    updatedAt: '2026-12-13T17:20:00+08:00',
    wordCount: 612,
  },
  {
    id: 'doc-lumina-readme',
    projectId: 'proj-lumina',
    name: 'README.md',
    path: 'README.md',
    kind: 'markdown',
    language: 'markdown',
    content: luminaReadme,
    updatedAt: '2026-11-02T09:00:00+08:00',
  },
  {
    id: 'doc-sketch-main',
    projectId: 'proj-sketchmesh',
    name: 'main.tex',
    path: 'main.tex',
    kind: 'tex',
    language: 'latex',
    content: sketchMain,
    updatedAt: '2026-12-11T11:05:00+08:00',
    wordCount: 1980,
  },
  {
    id: 'doc-sketch-readme',
    projectId: 'proj-sketchmesh',
    name: 'README.md',
    path: 'README.md',
    kind: 'markdown',
    language: 'markdown',
    content: sketchReadme,
    updatedAt: '2026-12-11T11:05:00+08:00',
  },
];

/* ----------------------------- Tables ----------------------------- */

export const seedTables: PaperTable[] = [
  {
    "id": "tab-main",
    "projectId": "proj-geoanchor",
    "label": "tab:main-results",
    "caption": "Zero-shot semantic segmentation on remote sensing benchmarks. Best results are shown in bold; second-best are underlined. All numbers are simulated demo data.",
    "columns": [
      {
        "id": "method",
        "label": "Method",
        "direction": "none",
        "align": "left"
      },
      {
        "id": "miou",
        "label": "mIoU (%)",
        "direction": "higher",
        "align": "center"
      },
      {
        "id": "oa",
        "label": "OA (%)",
        "direction": "higher",
        "align": "center"
      },
      {
        "id": "params",
        "label": "Params (M)",
        "direction": "lower",
        "align": "center"
      },
      {
        "id": "fps",
        "label": "FPS",
        "direction": "higher",
        "align": "center"
      }
    ],
    "rows": [
      {
        "id": "row-1",
        "cells": {
          "method": "MaskCLIP (ViT-B/16)",
          "miou": "39.4",
          "oa": "75.1",
          "params": "86.2",
          "fps": "24.3"
        }
      },
      {
        "id": "row-2",
        "cells": {
          "method": "SCLIP (ViT-B/16)",
          "miou": "42.8",
          "oa": "77.6",
          "params": "86.2",
          "fps": "23.9"
        }
      },
      {
        "id": "row-3",
        "cells": {
          "method": "CLIPSeg (ViT-B/16)",
          "miou": "36.2",
          "oa": "72.4",
          "params": "62.1",
          "fps": "28.4"
        }
      },
      {
        "id": "row-4",
        "cells": {
          "method": "GeoAnchor (ViT-B/16)",
          "miou": "48.6",
          "oa": "81.2",
          "params": "92.4",
          "fps": "21.8"
        }
      },
      {
        "id": "row-5",
        "cells": {
          "method": "GeoAnchor (ViT-L/14)",
          "miou": "52.3",
          "oa": "83.7",
          "params": "308.1",
          "fps": "9.6"
        }
      }
    ],
    "placement": "table*",
    "style": "booktabs",
    "autoHighlight": true,
    "markSecondBest": true,
    "updatedAt": "2026-12-14T20:40:00+08:00",
    "sourceExperimentId": "exp-001",
    "note": "Simulated demo data for the EasyTex prototype."
  }
];

/* ----------------------------- Figures ----------------------------- */

export const seedFigures: Figure[] = [
  {
    "id": "fig-arch",
    "projectId": "proj-geoanchor",
    "name": "Architecture overview",
    "assetUrl": "/figures/architecture.svg",
    "kind": "diagram",
    "caption": "Overview of GeoAnchor. A frozen CLIP image encoder feeds multi-scale tokens into the Semantic Anchor Bank, which interacts with learnable class anchors through bidirectional refinement and produces open-vocabulary masks without mask annotations.",
    "label": "fig:overview",
    "widthPct": 92,
    "columns": "double",
    "placement": "t",
    "section": "Method",
    "layout": {
      "slot": "top",
      "span": "double",
      "column": "left",
      "widthPct": 92
    },
    "tags": [
      "method",
      "diagram"
    ],
    "updatedAt": "2026-12-08T11:20:00+08:00",
    "createdAt": "2026-09-12T10:00:00+08:00"
  },
  {
    "id": "fig-qual",
    "projectId": "proj-geoanchor",
    "name": "Qualitative comparison",
    "assetUrl": "/figures/qualitative.svg",
    "kind": "qualitative",
    "caption": "Qualitative comparison on zero-shot remote sensing segmentation. From left to right: input image, ground truth, strongest baseline, and GeoAnchor. Colored regions denote open-vocabulary categories. Demo illustration.",
    "label": "fig:qualitative",
    "widthPct": 96,
    "columns": "double",
    "placement": "t",
    "section": "Experiments",
    "layout": {
      "slot": "middle",
      "span": "double",
      "column": "left",
      "widthPct": 96
    },
    "tags": [
      "qualitative",
      "experiments"
    ],
    "updatedAt": "2026-12-09T16:45:00+08:00",
    "createdAt": "2026-11-15T10:00:00+08:00"
  },
  {
    "id": "fig-pareto",
    "projectId": "proj-geoanchor",
    "name": "Accuracy–efficiency trade-off",
    "assetUrl": "/figures/pareto.svg",
    "kind": "chart",
    "caption": "Accuracy–efficiency trade-off across open-vocabulary baselines. GeoAnchor (ViT-B/16) improves mIoU without a large throughput penalty. Simulated demo data.",
    "label": "fig:pareto",
    "widthPct": 88,
    "columns": "single",
    "placement": "htbp",
    "section": "Experiments",
    "layout": {
      "slot": "top",
      "span": "single",
      "column": "right",
      "widthPct": 88
    },
    "tags": [
      "chart",
      "efficiency"
    ],
    "updatedAt": "2026-12-10T09:30:00+08:00",
    "createdAt": "2026-12-01T10:00:00+08:00",
    "chartConfig": {
      "chartType": "scatter",
      "title": "Accuracy–efficiency trade-off",
      "subtitle": "Zero-shot mIoU vs. inference throughput (simulated)",
      "xLabel": "FPS",
      "yLabel": "mIoU (%)",
      "showLegend": true,
      "showGrid": true,
      "series": [
        {
          "id": "s-geo",
          "name": "GeoAnchor",
          "color": "#4f84f2",
          "data": [
            {
              "x": 21.8,
              "y": 48.6,
              "label": "ViT-B/16"
            },
            {
              "x": 9.6,
              "y": 52.3,
              "label": "ViT-L/14"
            }
          ]
        },
        {
          "id": "s-sclip",
          "name": "SCLIP",
          "color": "#8794a7",
          "data": [
            {
              "x": 23.9,
              "y": 42.8,
              "label": "ViT-B/16"
            }
          ]
        },
        {
          "id": "s-maskclip",
          "name": "MaskCLIP",
          "color": "#c98b4a",
          "data": [
            {
              "x": 24.3,
              "y": 39.4,
              "label": "ViT-B/16"
            }
          ]
        },
        {
          "id": "s-clipseg",
          "name": "CLIPSeg",
          "color": "#5aa99a",
          "data": [
            {
              "x": 28.4,
              "y": 36.2,
              "label": "ViT-B/16"
            }
          ]
        }
      ]
    }
  },
  {
    "id": "fig-teaser",
    "projectId": "proj-geoanchor",
    "name": "Teaser — anchor intuition",
    "assetUrl": "/figures/teaser.svg",
    "kind": "diagram",
    "caption": "Anchor intuition. Object-centric CLIP features blur small land-cover regions, while semantic anchors preserve geographic context and boundaries.",
    "label": "fig:teaser",
    "widthPct": 94,
    "columns": "double",
    "placement": "t",
    "section": "Introduction",
    "layout": {
      "slot": "top",
      "span": "double",
      "column": "left",
      "widthPct": 94
    },
    "tags": [
      "teaser",
      "concept"
    ],
    "updatedAt": "2026-10-20T14:00:00+08:00",
    "createdAt": "2026-09-20T10:00:00+08:00"
  },
  {
    "id": "fig-lumina",
    "projectId": "proj-lumina",
    "name": "LumiNet overview",
    "assetUrl": "/figures/architecture.svg",
    "kind": "diagram",
    "caption": "LumiNet overview placeholder using the shared demo illustration. Secondary project demo asset.",
    "label": "fig:lumina",
    "widthPct": 90,
    "columns": "double",
    "placement": "t",
    "section": "Method",
    "layout": {
      "slot": "top",
      "span": "double",
      "column": "left",
      "widthPct": 90
    },
    "tags": [
      "diagram"
    ],
    "updatedAt": "2026-12-10T10:00:00+08:00"
  }
];

/* ----------------------------- References ----------------------------- */

const rawSeedReferences = [
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 5,
    "status": "cited",
    "citedIn": [
      "Introduction",
      "Related Work"
    ],
    "id": "ref-clip",
    "key": "radford2021clip",
    "title": "Learning Transferable Visual Models From Natural Language Supervision",
    "authors": [
      "Alec Radford",
      "Jong Wook Kim",
      "Chris Hallacy",
      "Aditya Ramesh",
      "Gabriel Goh",
      "Sandhini Agarwal",
      "Girish Sastry",
      "Amanda Askell",
      "Pamela Mishkin",
      "Jack Clark",
      "Gretchen Krueger",
      "Ilya Sutskever"
    ],
    "year": 2021,
    "venue": "International Conference on Machine Learning (ICML)",
    "venueShort": "ICML",
    "type": "conference",
    "abstract": "We study whether scaling natural language supervision can produce transferable visual representations. Contrastive pretraining on 400M image–text pairs yields a model that performs zero-shot classification and retrieval across diverse visual domains without task-specific fine-tuning.",
    "summary": "Contrastive image–text pretraining enables strong zero-shot visual transfer, but global pooled features limit dense prediction.",
    "tags": [
      "vision-language",
      "contrastive-learning",
      "foundation-model"
    ],
    "notes": "Core CLIP reference. Useful for framing the shared image–text embedding space and the limits of zero-shot transfer on dense tasks.",
    "doi": "10.48550/arXiv.2103.00020",
    "url": "https://arxiv.org/abs/2103.00020",
    "citationCount": 28400,
    "addedAt": "2026-02-11T10:00:00+08:00",
    "lastReadAt": "2026-12-09T21:10:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 4,
    "status": "read",
    "citedIn": [
      "Related Work"
    ],
    "id": "ref-sam",
    "key": "kirillov2023sam",
    "title": "Segment Anything",
    "authors": [
      "Alexander Kirillov",
      "Eric Mintun",
      "Nikhila Ravi",
      "Hanzi Mao",
      "Chloe Rolland",
      "Laura Gustafson",
      "Tete Xiao",
      "Spencer Whitehead",
      "Alexander C. Berg",
      "Wan-Yen Lo",
      "Piotr Dollár",
      "Ross Girshick"
    ],
    "year": 2023,
    "venue": "IEEE/CVF International Conference on Computer Vision (ICCV)",
    "venueShort": "ICCV",
    "type": "conference",
    "abstract": "We introduce the Segment Anything project: a new task, model, and dataset for promptable image segmentation. A data engine collects a 1B-mask dataset, and the resulting model transfers zero-shot to novel image distributions and prompts.",
    "summary": "Promptable segmentation foundation model with a large-scale mask dataset and strong zero-shot transfer.",
    "tags": [
      "segmentation",
      "promptable-model",
      "foundation-model"
    ],
    "notes": "Promptable segmentation baseline; motivates avoiding mask proposals in GeoAnchor. Check inference cost comparison for the reviewer response.",
    "doi": "10.48550/arXiv.2304.02643",
    "url": "https://arxiv.org/abs/2304.02643",
    "citationCount": 12100,
    "addedAt": "2026-02-12T10:20:00+08:00",
    "lastReadAt": "2026-11-28T16:40:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 5,
    "status": "cited",
    "citedIn": [
      "Related Work",
      "Experiments"
    ],
    "id": "ref-maskclip",
    "key": "zhou2022maskclip",
    "title": "Extract Free Dense Labels from CLIP",
    "authors": [
      "Chong Zhou",
      "Chen Change Loy",
      "Bo Dai"
    ],
    "year": 2022,
    "venue": "European Conference on Computer Vision (ECCV)",
    "venueShort": "ECCV",
    "type": "conference",
    "abstract": "We show that CLIP can produce dense pseudo-labels by modifying the final attention layer to preserve spatial information. The resulting MaskCLIP pipeline improves zero-shot semantic segmentation without additional training.",
    "summary": "A simple modification to CLIP’s last attention layer recovers dense features for zero-shot segmentation.",
    "tags": [
      "clip",
      "dense-prediction",
      "segmentation"
    ],
    "notes": "MaskCLIP is our primary dense CLIP baseline. Cite precisely when describing dense feature extraction and compare its final-layer value projection with our anchor bank.",
    "doi": "10.48550/arXiv.2112.10003",
    "url": "https://arxiv.org/abs/2112.10003",
    "citationCount": 1420,
    "addedAt": "2026-02-12T11:00:00+08:00",
    "lastReadAt": "2026-12-05T20:30:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 4,
    "status": "read",
    "citedIn": [
      "Related Work"
    ],
    "id": "ref-groupvit",
    "key": "xu2022groupvit",
    "title": "GroupViT: Semantic Segmentation Emerges from Text Supervision",
    "authors": [
      "Jiarui Xu",
      "Shalini De Mello",
      "Sifei Liu",
      "Wonmin Byeon",
      "Thomas Breuel",
      "Jan Kautz",
      "Xiaolong Wang"
    ],
    "year": 2022,
    "venue": "IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)",
    "venueShort": "CVPR",
    "type": "conference",
    "abstract": "GroupViT learns to group image regions using only text supervision. Hierarchical grouping tokens progressively merge pixels into semantic segments, enabling zero-shot transfer to unseen categories.",
    "summary": "Hierarchical visual grouping with text supervision yields emergent semantic segmentation.",
    "tags": [
      "segmentation",
      "vision-language",
      "grouping"
    ],
    "notes": "Good example of text-supervised grouping; use it to position our anchor-based approach as a lightweight alternative to two-stage mask proposals.",
    "doi": "10.48550/arXiv.2202.11094",
    "url": "https://arxiv.org/abs/2202.11094",
    "citationCount": 980,
    "addedAt": "2026-04-03T09:30:00+08:00",
    "lastReadAt": "2026-10-18T15:20:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 4,
    "status": "cited",
    "citedIn": [
      "Related Work",
      "Experiments"
    ],
    "id": "ref-sclip",
    "key": "wang2024sclip",
    "title": "SCLIP: Rethinking Self-Attention for Dense Vision-Language Inference",
    "authors": [
      "Feng Wang",
      "Jieru Zhou",
      "Shilin Xu",
      "et al."
    ],
    "year": 2024,
    "venue": "European Conference on Computer Vision (ECCV)",
    "venueShort": "ECCV",
    "type": "conference",
    "abstract": "SCLIP revisits the self-attention mechanism in CLIP’s vision encoder for dense vision-language inference. By introducing a correlation-based attention refinement, it improves open-vocabulary segmentation while keeping the encoder frozen.",
    "summary": "Refines CLIP self-attention for dense inference; a strong response to MaskCLIP-style feature extraction.",
    "tags": [
      "clip",
      "self-attention",
      "segmentation"
    ],
    "notes": "SCLIP is our strongest dense baseline. Compare its attention modification with anchor-feature refinement and verify the final author list before camera-ready.",
    "doi": "10.48550/arXiv.2411.17000",
    "url": "https://arxiv.org/abs/2411.17000",
    "citationCount": 210,
    "addedAt": "2026-05-15T14:10:00+08:00",
    "lastReadAt": "2026-12-07T19:05:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 5,
    "status": "cited",
    "citedIn": [
      "Related Work",
      "Experiments"
    ],
    "id": "ref-remoteclip",
    "key": "liu2024remoteclip",
    "title": "RemoteCLIP: A Vision Language Foundation Model for Remote Sensing",
    "authors": [
      "Fan Liu",
      "Ke Chen",
      "et al."
    ],
    "year": 2024,
    "venue": "IEEE Transactions on Geoscience and Remote Sensing",
    "venueShort": "TGRS",
    "type": "journal",
    "abstract": "RemoteCLIP adapts CLIP-style contrastive pretraining to remote sensing by constructing a large-scale image–text dataset from heterogeneous annotations. The model improves zero-shot classification, retrieval and grounding on overhead imagery.",
    "summary": "A remote-sensing vision-language foundation model built with curated image–text data.",
    "tags": [
      "remote-sensing",
      "vision-language",
      "foundation-model"
    ],
    "notes": "Backbone candidate for GeoAnchor. Verify TGRS volume and page numbers for the final bibliography.",
    "doi": "10.1109/TGRS.2024.3394736",
    "url": "https://arxiv.org/abs/2306.11025",
    "citationCount": 760,
    "addedAt": "2026-02-20T09:45:00+08:00",
    "lastReadAt": "2026-12-10T22:15:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 4,
    "status": "reading",
    "citedIn": [
      "Related Work"
    ],
    "id": "ref-catseg",
    "key": "cho2024catseg",
    "title": "CAT-Seg: Cost Aggregation for Open-Vocabulary Semantic Segmentation",
    "authors": [
      "Seokju Cho",
      "et al."
    ],
    "year": 2024,
    "venue": "IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)",
    "venueShort": "CVPR",
    "type": "conference",
    "abstract": "CAT-Seg aggregates image–text cost volumes with a vision-language model and a cost aggregation module. It achieves strong open-vocabulary segmentation by refining dense correspondences rather than adapting the backbone.",
    "summary": "Cost-volume aggregation provides an effective, lightweight route to open-vocabulary segmentation.",
    "tags": [
      "segmentation",
      "cost-aggregation",
      "open-vocabulary"
    ],
    "notes": "Cost aggregation is orthogonal to anchor alignment; good candidate for related work and a future combination experiment.",
    "doi": "10.48550/arXiv.2401.07080",
    "url": "https://arxiv.org/abs/2401.07080",
    "citationCount": 480,
    "addedAt": "2026-08-09T11:30:00+08:00",
    "lastReadAt": "2026-12-02T18:00:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 3,
    "status": "unread",
    "citedIn": [
      "Related Work"
    ],
    "id": "ref-groundedsam",
    "key": "ren2024groundedsam",
    "title": "Grounded SAM: Assembling Open-World Models for Diverse Visual Tasks",
    "authors": [
      "Tianhe Ren",
      "Shilong Liu",
      "Ailing Zeng",
      "Jing Lin",
      "Kunchang Li",
      "Han Cao",
      "Jiayu Chen",
      "Xinyu Huang",
      "Yukang Chen",
      "Feng Yan",
      "Zhaoyang Zeng",
      "Hao Zhang",
      "Fanyi Feng",
      "Lanqing Hong",
      "Wenqi Li",
      "et al."
    ],
    "year": 2024,
    "venue": "arXiv preprint",
    "venueShort": "arXiv",
    "type": "preprint",
    "abstract": "Grounded SAM combines open-set detectors with the Segment Anything Model to build a strong open-world segmentation pipeline. The framework supports diverse tasks with minimal adaptation and provides a practical baseline for grounded segmentation.",
    "summary": "Compositional open-world segmentation pipeline combining grounding detectors and SAM.",
    "tags": [
      "segmentation",
      "grounding",
      "open-vocabulary"
    ],
    "notes": "Two-stage reference; relevant to the efficiency discussion and the detection-based baseline comparison.",
    "url": "https://arxiv.org/abs/2401.14159",
    "citationCount": 690,
    "addedAt": "2026-09-02T15:20:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 4,
    "status": "read",
    "citedIn": [
      "Related Work"
    ],
    "id": "ref-groundingdino",
    "key": "liu2024groundingdino",
    "title": "Grounding DINO: Marrying DINO with Grounded Pre-Training for Open-Set Object Detection",
    "authors": [
      "Shilong Liu",
      "Zhaoyang Zeng",
      "Tianhe Ren",
      "Feng Li",
      "Hao Zhang",
      "Jie Yang",
      "Chunyuan Li",
      "Jianwei Yang",
      "Hang Su",
      "Jun Zhu",
      "Lei Zhang"
    ],
    "year": 2024,
    "venue": "European Conference on Computer Vision (ECCV)",
    "venueShort": "ECCV",
    "type": "conference",
    "abstract": "Grounding DINO extends DINO with grounded pretraining to support open-set object detection from language queries. It demonstrates strong zero-shot detection by tightly fusing language and visual modalities.",
    "summary": "Open-set detector with grounded pretraining; often paired with SAM in two-stage pipelines.",
    "tags": [
      "detection",
      "grounding",
      "open-vocabulary"
    ],
    "notes": "Could be a stronger open-vocabulary baseline; mention it as a two-stage alternative and cite in the efficiency discussion.",
    "doi": "10.48550/arXiv.2303.05499",
    "url": "https://arxiv.org/abs/2303.05499",
    "citationCount": 2300,
    "addedAt": "2026-06-12T10:00:00+08:00",
    "lastReadAt": "2026-10-29T14:50:00+08:00"
  },
  {
    "projectId": "proj-geoanchor",
    "isMock": true,
    "rating": 4,
    "status": "read",
    "citedIn": [
      "Related Work"
    ],
    "id": "ref-denseclip",
    "key": "rao2022denseclip",
    "title": "DenseCLIP: Language-Guided Dense Prediction with Context-Aware Prompting",
    "authors": [
      "Yongming Rao",
      "Wenliang Zhao",
      "Guangyi Chen",
      "Yansong Tang",
      "Zheng Zhu",
      "Guan Huang",
      "Jie Zhou",
      "Jiwen Lu"
    ],
    "year": 2022,
    "venue": "IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)",
    "venueShort": "CVPR",
    "type": "conference",
    "abstract": "DenseCLIP transfers CLIP knowledge to dense prediction tasks by converting the image–text matching problem into pixel–text matching and introducing context-aware prompting. It improves segmentation and detection under limited supervision.",
    "summary": "Language-guided dense prediction via pixel–text matching and context-aware prompting.",
    "tags": [
      "clip",
      "prompt-learning",
      "dense-prediction"
    ],
    "notes": "Contrast prompt-based adaptation with learnable semantic anchors in the related-work section; avoids claiming novelty over prompt learning.",
    "doi": "10.48550/arXiv.2112.01518",
    "url": "https://arxiv.org/abs/2112.01518",
    "citationCount": 910,
    "addedAt": "2026-03-18T16:30:00+08:00",
    "lastReadAt": "2026-11-12T20:10:00+08:00"
  },
  {
    "projectId": "proj-lumina",
    "isMock": true,
    "rating": 4,
    "status": "read",
    "citedIn": [
      "Introduction"
    ],
    "id": "ref-lumi-dark",
    "key": "chen2018dark",
    "title": "Learning to See in the Dark",
    "authors": [
      "Chen Chen",
      "Qifeng Chen",
      "Jia Xu",
      "Vladlen Koltun"
    ],
    "year": 2018,
    "venue": "IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)",
    "venueShort": "CVPR",
    "type": "conference",
    "abstract": "A fully convolutional network processes raw short-exposure images to produce bright, clean photographs, trained on paired low-light and long-exposure data.",
    "summary": "End-to-end low-light enhancement with paired short/long exposure data.",
    "tags": [
      "low-light",
      "image-enhancement"
    ],
    "notes": "Classic low-light enhancement baseline; useful for the perception-vs-detection argument.",
    "citationCount": 2100,
    "addedAt": "2026-10-25T10:00:00+08:00",
    "lastReadAt": "2026-12-03T19:30:00+08:00"
  },
  {
    "projectId": "proj-lumina",
    "isMock": true,
    "rating": 4,
    "status": "reading",
    "citedIn": [
      "Method"
    ],
    "id": "ref-lumi-diff",
    "key": "dhariwal2021diffusion",
    "title": "Diffusion Models Beat GANs on Image Synthesis",
    "authors": [
      "Prafulla Dhariwal",
      "Alex Nichol"
    ],
    "year": 2021,
    "venue": "Conference on Neural Information Processing Systems (NeurIPS)",
    "venueShort": "NeurIPS",
    "type": "conference",
    "abstract": "We show that diffusion models with improved architecture and sampling can outperform GANs on conditional image synthesis, and introduce classifier guidance for trade-offs between diversity and fidelity.",
    "summary": "Strong diffusion image synthesis; motivates our luminance-conditioned prior.",
    "tags": [
      "diffusion",
      "generative-models"
    ],
    "notes": "Useful for diffusion architecture and guidance; need to justify why we do not hallucinate textures.",
    "citationCount": 4500,
    "addedAt": "2026-11-04T12:00:00+08:00",
    "lastReadAt": "2026-12-12T21:00:00+08:00"
  },
  {
    "projectId": "proj-sketchmesh",
    "isMock": true,
    "rating": 4,
    "status": "reading",
    "citedIn": [
      "Introduction"
    ],
    "id": "ref-sketch-survey",
    "key": "xu2023sketch",
    "title": "Deep Learning for Free-Hand Sketch: A Survey",
    "authors": [
      "Peng Xu",
      "Timothy M. Hospedales",
      "Qiyuan Ma",
      "Yijie Lu",
      "Xiaodan Zhang",
      "Jie Song",
      "Tao Xiang"
    ],
    "year": 2023,
    "venue": "IEEE Transactions on Pattern Analysis and Machine Intelligence",
    "venueShort": "TPAMI",
    "type": "journal",
    "abstract": "A comprehensive survey of deep learning methods for free-hand sketches, covering recognition, retrieval, generation and sketch-based modeling.",
    "summary": "Survey covering sketch recognition, generation and 3D modeling.",
    "tags": [
      "sketch",
      "survey",
      "deep-learning"
    ],
    "notes": "Background reading for stroke-level priors; check section on sketch-based 3D reconstruction.",
    "citationCount": 380,
    "addedAt": "2026-08-01T09:00:00+08:00",
    "lastReadAt": "2026-12-08T16:00:00+08:00"
  }
];

function parseBibEntries(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  const regex = /@\w+\{([^,]+),[\s\S]*?\n\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    map[match[1].trim()] = match[0].trim();
  }
  return map;
}

function fallbackBibtex(ref: Reference): string {
  const authors = ref.authors.join(' and ');
  const type = ref.type === 'journal' ? 'article' : ref.type === 'preprint' ? 'misc' : 'inproceedings';
  const venueField = ref.type === 'journal' ? 'journal' : ref.type === 'preprint' ? 'howpublished' : 'booktitle';
  return '@' + type + '{' + ref.key + ',\n  title = {' + ref.title + '},\n  author = {' + authors + '},\n  ' + venueField + ' = {' + ref.venue + '},\n  year = {' + ref.year + '}\n}';
}

const bibEntryMap = parseBibEntries(geoAnchorBib);

export const seedReferences: Reference[] = (rawSeedReferences as Array<Omit<Reference, 'bibtex'> & { bibtex?: string }>).map((ref) => ({
  ...ref,
  bibtex: ref.bibtex ?? bibEntryMap[ref.key] ?? fallbackBibtex(ref as unknown as Reference),
}));

/* ----------------------------- Terms ----------------------------- */

export const seedTerms: Term[] = [
  {
    "id": "term-ovs",
    "projectId": "proj-geoanchor",
    "zh": "开放词汇分割",
    "en": "open-vocabulary segmentation",
    "abbr": "OVS",
    "sourcePaper": "SCLIP (ECCV 2024)",
    "sourceRefId": "ref-sclip",
    "note": "全文统一使用全称，首次出现给出缩写 OVS。",
    "status": "approved",
    "updatedAt": "2026-12-10T10:00:00+08:00"
  },
  {
    "id": "term-anchor",
    "projectId": "proj-geoanchor",
    "zh": "语义锚点",
    "en": "semantic anchor",
    "abbr": "SA",
    "sourcePaper": "GeoAnchor (本文)",
    "note": "首次定义位于 Sec. 3.2；正文中 “anchor” 与 “semantic anchor” 需统一。",
    "status": "pending",
    "updatedAt": "2026-12-12T14:20:00+08:00"
  },
  {
    "id": "term-alignment",
    "projectId": "proj-geoanchor",
    "zh": "锚点对齐",
    "en": "anchor alignment",
    "abbr": "AA",
    "sourcePaper": "GeoAnchor (本文)",
    "note": "与 “anchor-feature alignment” 为同一概念，建议保留 “anchor alignment”。",
    "status": "pending",
    "updatedAt": "2026-12-12T14:25:00+08:00"
  },
  {
    "id": "term-rsi",
    "projectId": "proj-geoanchor",
    "zh": "遥感图像",
    "en": "remote sensing image",
    "abbr": "RSI",
    "sourcePaper": "RemoteCLIP (TGRS 2024)",
    "sourceRefId": "ref-remoteclip",
    "note": "遥感领域通用缩写，正文首段使用全称。",
    "status": "approved",
    "updatedAt": "2026-12-08T09:10:00+08:00"
  },
  {
    "id": "term-vlm",
    "projectId": "proj-geoanchor",
    "zh": "视觉-语言模型",
    "en": "vision-language model",
    "abbr": "VLM",
    "sourcePaper": "CLIP (ICML 2021)",
    "sourceRefId": "ref-clip",
    "note": "连字符写法需与 Related Work 保持一致。",
    "status": "approved",
    "updatedAt": "2026-12-08T09:15:00+08:00"
  },
  {
    "id": "term-prompt",
    "projectId": "proj-geoanchor",
    "zh": "提示学习",
    "en": "prompt learning",
    "abbr": "—",
    "sourcePaper": "DenseCLIP (CVPR 2022)",
    "sourceRefId": "ref-denseclip",
    "note": "审稿人 R1 提到与 prompt-based adaptation 的区分，需在 Related Work 明确说明。",
    "status": "needs_review",
    "updatedAt": "2026-12-11T17:40:00+08:00"
  },
  {
    "id": "term-zero",
    "projectId": "proj-geoanchor",
    "zh": "零样本迁移",
    "en": "zero-shot transfer",
    "abbr": "ZST",
    "sourcePaper": "CLIP (ICML 2021)",
    "sourceRefId": "ref-clip",
    "note": "实验中 zero-shot protocol 的定义需与 Sec. 4.1 一致。",
    "status": "approved",
    "updatedAt": "2026-12-09T11:00:00+08:00"
  },
  {
    "id": "term-miou",
    "projectId": "proj-geoanchor",
    "zh": "平均交并比",
    "en": "mean Intersection over Union",
    "abbr": "mIoU",
    "sourcePaper": "通用评价指标",
    "note": "首次出现给出全称；表头使用 mIoU (%)。",
    "status": "approved",
    "updatedAt": "2026-12-07T16:20:00+08:00"
  },
  {
    "id": "term-maskdecoder",
    "projectId": "proj-geoanchor",
    "zh": "掩码解码器",
    "en": "mask decoder",
    "abbr": "—",
    "sourcePaper": "SAM (ICCV 2023)",
    "sourceRefId": "ref-sam",
    "note": "不与 “segmentation head” 混用。",
    "status": "approved",
    "updatedAt": "2026-12-07T16:30:00+08:00"
  },
  {
    "id": "term-consistency",
    "projectId": "proj-geoanchor",
    "zh": "语义一致性",
    "en": "semantic consistency",
    "abbr": "SC",
    "sourcePaper": "GeoAnchor (本文)",
    "note": "loss 名称统一为 semantic consistency loss (L_cons)。",
    "status": "pending",
    "updatedAt": "2026-12-13T10:10:00+08:00"
  },
  {
    "id": "term-lumina",
    "projectId": "proj-lumina",
    "zh": "低光照目标检测",
    "en": "low-light object detection",
    "abbr": "LLOD",
    "sourcePaper": "LumiNet (本文)",
    "note": "标题中保持 “Low-Light Object Detection” 大写。",
    "status": "approved",
    "updatedAt": "2026-11-20T10:00:00+08:00"
  },
  {
    "id": "term-sketch",
    "projectId": "proj-sketchmesh",
    "zh": "笔画级先验",
    "en": "stroke-level prior",
    "abbr": "—",
    "sourcePaper": "Sketch2Mesh (本文)",
    "note": "与 stroke embedding 区分使用。",
    "status": "pending",
    "updatedAt": "2026-11-25T10:00:00+08:00"
  }
];

/* ----------------------------- Experiments ----------------------------- */

export const seedExperiments: Experiment[] = [
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "main",
      "zero-shot",
      "vit-b"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-001",
    "name": "GeoAnchor · ViT-B/16 · 1.2M anchors",
    "runId": "GA-B16-1201",
    "status": "completed",
    "backbone": "ViT-B/16",
    "createdAt": "2026-11-26T09:10:00+08:00",
    "updatedAt": "2026-11-26T13:05:00+08:00",
    "duration": "3h 42m",
    "seed": 42,
    "notes": "主结果 ViT-B/16 运行，对应 Table 1 第 4 行。所有数值为演示模拟数据。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 48.6,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 81.2,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 92.4,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 21.8,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      }
    ],
    "tableId": "tab-main"
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "main",
      "zero-shot",
      "vit-l"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-002",
    "name": "GeoAnchor · ViT-L/14 · 1.2M anchors",
    "runId": "GA-L14-1202",
    "status": "completed",
    "backbone": "ViT-L/14",
    "createdAt": "2026-11-28T10:00:00+08:00",
    "updatedAt": "2026-11-28T17:35:00+08:00",
    "duration": "6h 18m",
    "seed": 42,
    "notes": "ViT-L/14 主结果，对应 Table 1 第 5 行；FPS 下降明显，需在 Discussion 中说明。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 52.3,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 83.7,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 308.1,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 9.6,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Backbone",
        "value": "ViT-L/14 (frozen)"
      },
      {
        "key": "Batch size",
        "value": "8"
      }
    ],
    "tableId": "tab-main"
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "baseline",
      "zero-shot",
      "vit-b"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-003",
    "name": "MaskCLIP baseline · ViT-B/16",
    "runId": "MC-B16-1103",
    "status": "completed",
    "backbone": "ViT-B/16",
    "createdAt": "2026-11-24T14:20:00+08:00",
    "updatedAt": "2026-11-24T17:52:00+08:00",
    "duration": "3h 32m",
    "seed": 42,
    "notes": "复现 MaskCLIP 作为 dense baseline；仅作演示对比。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 39.4,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 75.1,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 86.2,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 24.3,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Anchor count",
        "value": "0 (baseline)"
      }
    ]
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "baseline",
      "zero-shot",
      "vit-b"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-004",
    "name": "SCLIP baseline · ViT-B/16",
    "runId": "SC-B16-1104",
    "status": "completed",
    "backbone": "ViT-B/16",
    "createdAt": "2026-11-25T09:00:00+08:00",
    "updatedAt": "2026-11-25T12:40:00+08:00",
    "duration": "3h 40m",
    "seed": 42,
    "notes": "最强 dense baseline，对应 Table 1 第 2 行。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 42.8,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 77.6,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 86.2,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 23.9,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Anchor count",
        "value": "0 (baseline)"
      }
    ]
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "baseline",
      "zero-shot",
      "vit-b"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-005",
    "name": "CLIPSeg baseline · ViT-B/16",
    "runId": "CS-B16-1105",
    "status": "completed",
    "backbone": "ViT-B/16",
    "createdAt": "2026-11-22T10:10:00+08:00",
    "updatedAt": "2026-11-22T13:00:00+08:00",
    "duration": "2h 50m",
    "seed": 42,
    "notes": "轻量 CLIP 分割基线，对应 Table 1 第 3 行。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 36.2,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 72.4,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 62.1,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 28.4,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Anchor count",
        "value": "0 (baseline)"
      }
    ]
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "ablation",
      "vit-b"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-006",
    "name": "Ablation · w/o anchor alignment",
    "runId": "GA-ABL-1206",
    "status": "completed",
    "backbone": "ViT-B/16",
    "createdAt": "2026-12-01T09:40:00+08:00",
    "updatedAt": "2026-12-01T13:15:00+08:00",
    "duration": "3h 35m",
    "seed": 42,
    "notes": "移除 anchor alignment 后 mIoU 下降 4.5 点，对应 Sec. 4.3。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 44.1,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 78.9,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 91.8,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 22.1,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Alignment loss",
        "value": "0.0 (disabled)"
      }
    ]
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "ablation",
      "vit-b"
    ],
    "loggedBy": "Lin Chen",
    "color": "#6b9bff",
    "id": "exp-007",
    "name": "Ablation · w/o bidirectional refinement",
    "runId": "GA-ABL-1207",
    "status": "completed",
    "backbone": "ViT-B/16",
    "createdAt": "2026-12-02T09:40:00+08:00",
    "updatedAt": "2026-12-02T13:05:00+08:00",
    "duration": "3h 25m",
    "seed": 42,
    "notes": "使用单向 token-to-anchor attention，mIoU 进一步下降 1.9 点。",
    "metrics": [
      {
        "name": "mIoU",
        "value": 42.2,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "OA",
        "value": 77.2,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "Params",
        "value": 90.6,
        "unit": "M",
        "direction": "lower"
      },
      {
        "name": "FPS",
        "value": 22.6,
        "unit": "FPS",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Refinement",
        "value": "one-way attention"
      }
    ]
  },
  {
    "projectId": "proj-geoanchor",
    "dataset": "LoveDA → DeepGlobe (zero-shot)",
    "isMock": true,
    "tags": [
      "ablation",
      "running",
      "vit-l"
    ],
    "loggedBy": "Lin Chen",
    "color": "#c98b4a",
    "id": "exp-008",
    "name": "Scaling · ViT-L/14 · 2.4M anchors",
    "runId": "GA-L14-1208",
    "status": "running",
    "backbone": "ViT-L/14",
    "createdAt": "2026-12-13T22:10:00+08:00",
    "updatedAt": "2026-12-14T20:40:00+08:00",
    "duration": "—",
    "seed": 42,
    "progress": 62,
    "notes": "锚点数量缩放消融，当前 epoch 8/12；完成后补充到审稿回复与 Table 2。",
    "metrics": [],
    "params": [
      {
        "key": "Backbone",
        "value": "ViT-B/16 (frozen)"
      },
      {
        "key": "Input resolution",
        "value": "512 × 512"
      },
      {
        "key": "Anchor count",
        "value": "1.2M"
      },
      {
        "key": "Optimizer",
        "value": "AdamW"
      },
      {
        "key": "Learning rate",
        "value": "2e-4"
      },
      {
        "key": "Batch size",
        "value": "16"
      },
      {
        "key": "Epochs",
        "value": "12"
      },
      {
        "key": "Seed",
        "value": "42"
      },
      {
        "key": "Backbone",
        "value": "ViT-L/14 (frozen)"
      },
      {
        "key": "Anchor count",
        "value": "2.4M"
      },
      {
        "key": "Epochs",
        "value": "12 (running)"
      }
    ]
  },
  {
    "projectId": "proj-lumina",
    "dataset": "LOL-Det (simulated)",
    "isMock": true,
    "tags": [
      "baseline"
    ],
    "loggedBy": "Sofia Alvarez",
    "color": "#c98b4a",
    "id": "exp-lumi-001",
    "name": "LumiNet baseline · YOLOv8-s",
    "runId": "LN-BASE-1201",
    "status": "completed",
    "backbone": "YOLOv8-s",
    "createdAt": "2026-12-04T10:00:00+08:00",
    "updatedAt": "2026-12-04T12:20:00+08:00",
    "duration": "1h 20m",
    "seed": 7,
    "notes": "低光照检测基线，演示数据。",
    "metrics": [
      {
        "name": "mAP@50",
        "value": 31.2,
        "unit": "%",
        "direction": "higher"
      },
      {
        "name": "PSNR",
        "value": 14.8,
        "unit": "dB",
        "direction": "higher"
      }
    ],
    "params": [
      {
        "key": "Backbone",
        "value": "YOLOv8-s"
      },
      {
        "key": "Input resolution",
        "value": "640 × 640"
      },
      {
        "key": "Seed",
        "value": "7"
      }
    ]
  },
  {
    "projectId": "proj-lumina",
    "dataset": "LOL-Det (simulated)",
    "isMock": true,
    "tags": [
      "main",
      "running"
    ],
    "loggedBy": "Sofia Alvarez",
    "color": "#c98b4a",
    "id": "exp-lumi-002",
    "name": "LumiNet · diffusion prior v1",
    "runId": "LN-DIFF-1202",
    "status": "running",
    "backbone": "YOLOv8-s + diffusion adapter",
    "createdAt": "2026-12-13T15:00:00+08:00",
    "updatedAt": "2026-12-13T17:20:00+08:00",
    "duration": "—",
    "seed": 7,
    "progress": 48,
    "notes": "扩散先验 v1 运行中（epoch 6/12）。演示数据。",
    "metrics": [],
    "params": [
      {
        "key": "Backbone",
        "value": "YOLOv8-s"
      },
      {
        "key": "Diffusion steps",
        "value": "8"
      },
      {
        "key": "Input resolution",
        "value": "640 × 640"
      }
    ]
  }
];

/* ----------------------------- Tasks ----------------------------- */

export const seedTasks: Task[] = [
  {
    "id": "task-1",
    "projectId": "proj-geoanchor",
    "title": "Verify Table 1 main results and ablation numbers",
    "titleZh": "核对 Table 1 主结果与消融数值",
    "status": "in_progress",
    "priority": "high",
    "dueDate": "2026-12-17T18:00:00+08:00",
    "category": "experiment",
    "relatedId": "tab-main",
    "createdAt": "2026-12-08T09:00:00+08:00",
    "description": "Cross-check every cell against exp-001–exp-007 and flag any mismatch before updating the manuscript.",
    "descriptionZh": "逐项核对 exp-001 至 exp-007 的指标，并在更新正文前标记不一致项。"
  },
  {
    "id": "task-2",
    "projectId": "proj-geoanchor",
    "title": "Rewrite the contribution paragraph in Introduction",
    "titleZh": "重写 Introduction 贡献段落",
    "status": "in_progress",
    "priority": "high",
    "dueDate": "2026-12-18T18:00:00+08:00",
    "category": "writing",
    "createdAt": "2026-12-09T10:00:00+08:00",
    "description": "Sharpen the novelty claim against prompt-based adaptation and remove repetitive phrasing.",
    "descriptionZh": "强化相对于提示学习的新颖性表述，并压缩重复句式。"
  },
  {
    "id": "task-3",
    "projectId": "proj-geoanchor",
    "title": "Finalize qualitative figure and unify palette",
    "titleZh": "补充定性对比图并统一色板",
    "status": "todo",
    "priority": "medium",
    "dueDate": "2026-12-19T18:00:00+08:00",
    "category": "figure",
    "relatedId": "fig-qual",
    "createdAt": "2026-12-09T11:00:00+08:00",
    "description": "Align category colors across Fig. 2 and the text; leave room for captions in print size.",
    "descriptionZh": "统一 Fig. 2 与正文中的类别配色，确保印刷尺寸下标题清晰。"
  },
  {
    "id": "task-4",
    "projectId": "proj-geoanchor",
    "title": "Respond to Reviewer 2 on anchor-bank overhead",
    "titleZh": "回复 Reviewer 2：锚点库计算开销",
    "status": "todo",
    "priority": "high",
    "dueDate": "2026-12-16T18:00:00+08:00",
    "category": "review",
    "submissionId": "sub-iccv-2026",
    "reviewCommentId": "rc-005",
    "createdAt": "2026-12-10T09:00:00+08:00",
    "description": "Add peak GPU memory, FLOPs and a latency breakdown; summarize the response in the rebuttal.",
    "descriptionZh": "补充显存、FLOPs 与延迟拆解，并在 Rebuttal 中概括回应。"
  },
  {
    "id": "task-5",
    "projectId": "proj-geoanchor",
    "title": "Add component-level ablations for Reviewer 2",
    "titleZh": "补充 Reviewer 2 的组件级消融",
    "status": "todo",
    "priority": "high",
    "dueDate": "2026-12-20T18:00:00+08:00",
    "category": "experiment",
    "submissionId": "sub-iccv-2026",
    "reviewCommentId": "rc-006",
    "createdAt": "2026-12-10T09:20:00+08:00",
    "description": "Separate anchor initialization, bidirectional refinement and orthogonality loss contributions.",
    "descriptionZh": "分别评估锚点初始化、双向精炼与正交约束的贡献。"
  },
  {
    "id": "task-6",
    "projectId": "proj-geoanchor",
    "title": "Update Related Work with 2025–2026 references",
    "titleZh": "整理 Related Work 新增文献",
    "status": "todo",
    "priority": "low",
    "dueDate": "2026-12-23T18:00:00+08:00",
    "category": "literature",
    "createdAt": "2026-12-11T09:00:00+08:00",
    "description": "Screen recent open-vocabulary remote sensing papers and annotate the term bank.",
    "descriptionZh": "筛选近期开放词汇遥感分割论文，并同步更新术语库。"
  },
  {
    "id": "task-7",
    "projectId": "proj-geoanchor",
    "title": "Audit terminology: semantic anchor / anchor alignment",
    "titleZh": "核查术语表：semantic anchor / anchor alignment",
    "status": "todo",
    "priority": "medium",
    "dueDate": "2026-12-21T18:00:00+08:00",
    "category": "writing",
    "createdAt": "2026-12-11T09:30:00+08:00",
    "description": "Confirm two pending terms in the terminology bank and align their usage across Method and Abstract.",
    "descriptionZh": "确认术语库中的待审核词条，并统一 Method 与摘要中的用法。"
  },
  {
    "id": "task-8",
    "projectId": "proj-geoanchor",
    "title": "Prepare CVPR 2027 submission checklist",
    "titleZh": "准备 CVPR 2027 投稿材料清单",
    "status": "todo",
    "priority": "medium",
    "dueDate": "2027-01-06T18:00:00+08:00",
    "category": "submission",
    "submissionId": "sub-cvpr-2027",
    "createdAt": "2026-12-12T09:00:00+08:00",
    "description": "Check anonymization, supplementary material, reproducibility statement and paper length.",
    "descriptionZh": "检查匿名化、补充材料、可复现性声明与论文页数。"
  },
  {
    "id": "task-9",
    "projectId": "proj-geoanchor",
    "title": "Complete the 2.4M-anchor scaling ablation",
    "titleZh": "完成 2.4M 锚点规模消融",
    "status": "in_progress",
    "priority": "medium",
    "dueDate": "2026-12-22T18:00:00+08:00",
    "category": "experiment",
    "relatedId": "exp-008",
    "createdAt": "2026-12-13T09:00:00+08:00",
    "description": "Current run is at epoch 8/12; add results to Table 2 and to the rebuttal response.",
    "descriptionZh": "当前运行至 epoch 8/12；完成后补充到 Table 2 与 Rebuttal 回复中。"
  },
  {
    "id": "task-10",
    "projectId": "proj-geoanchor",
    "title": "Triage ICCV 2026 reviews into the revision plan",
    "titleZh": "整理 ICCV 2026 审稿意见并分类",
    "status": "done",
    "priority": "high",
    "dueDate": "2026-06-23T18:00:00+08:00",
    "category": "review",
    "submissionId": "sub-iccv-2026",
    "createdAt": "2026-06-21T09:00:00+08:00",
    "completedAt": "2026-06-23T16:30:00+08:00",
    "description": "Categorize all reviewer points, tag severity and create follow-up tasks.",
    "descriptionZh": "对全部审稿意见分类、标注严重程度并创建跟进任务。"
  },
  {
    "id": "task-11",
    "projectId": "proj-geoanchor",
    "title": "Draft the point-by-point rebuttal",
    "titleZh": "撰写逐条 Rebuttal 初稿",
    "status": "in_progress",
    "priority": "high",
    "dueDate": "2026-12-19T18:00:00+08:00",
    "category": "review",
    "submissionId": "sub-iccv-2026",
    "createdAt": "2026-12-12T14:00:00+08:00",
    "description": "Use the revised experiments and the new overhead breakdown to answer R2 and R1.",
    "descriptionZh": "结合新增实验与开销拆解，回应 R2 与 R1 的主要质疑。"
  },
  {
    "id": "task-lumi-1",
    "projectId": "proj-lumina",
    "title": "Complete diffusion prior ablation",
    "titleZh": "完成扩散先验消融实验",
    "status": "in_progress",
    "priority": "high",
    "dueDate": "2026-12-22T18:00:00+08:00",
    "category": "experiment",
    "relatedId": "exp-lumi-002",
    "createdAt": "2026-12-13T10:00:00+08:00"
  },
  {
    "id": "task-lumi-2",
    "projectId": "proj-lumina",
    "title": "Expand low-light detection baseline table",
    "titleZh": "扩充低光照检测基线表",
    "status": "todo",
    "priority": "medium",
    "dueDate": "2026-12-24T18:00:00+08:00",
    "category": "experiment",
    "createdAt": "2026-12-13T10:10:00+08:00"
  },
  {
    "id": "task-sketch-1",
    "projectId": "proj-sketchmesh",
    "title": "Finalize supplementary video storyboard",
    "titleZh": "完善补充视频分镜",
    "status": "todo",
    "priority": "medium",
    "dueDate": "2026-12-30T18:00:00+08:00",
    "category": "submission",
    "createdAt": "2026-12-11T11:00:00+08:00"
  }
];

/* ----------------------------- Submissions & reviews ----------------------------- */

export const seedSubmissions: Submission[] = [
  {
    "id": "sub-iccv-2026",
    "projectId": "proj-geoanchor",
    "venueId": "conf-iccv",
    "venueName": "ICCV 2026",
    "venueShort": "ICCV",
    "venueKind": "conference",
    "paperTitle": "GeoAnchor: Semantic Anchor Alignment for Open-Vocabulary Remote Sensing Segmentation",
    "track": "Main Conference",
    "status": "major_revision",
    "submittedAt": "2026-03-02T23:59:00+08:00",
    "decisionDue": "2026-06-12T23:59:00+08:00",
    "decisionDate": "2026-06-20T18:00:00+08:00",
    "submissionId": "ICCV26-1047",
    "isMock": true,
    "isPrimary": false,
    "decisionNote": "Major revision (simulated demo decision). Reviewers found the anchor alignment idea promising but requested stronger evidence on overhead, zero-shot protocol clarity and component-level ablations. Resubmission to CVPR 2027 is planned.",
    "metaReview": "The paper addresses an interesting problem and the anchor alignment mechanism is lightweight and plausible. However, the empirical evidence is not yet convincing: the zero-shot protocol must be specified precisely, the computational overhead of the anchor bank should be reported in detail, and the ablation study should isolate the contribution of each component. The writing is generally clear but the novelty relative to prompt-based adaptation needs sharper positioning. We encourage the authors to revise and resubmit.",
    "rebuttal": "We thank all reviewers for their careful reading and constructive feedback. Below we summarize our revisions and respond to the main concerns.\n\nR1.1 — Novelty relative to prompt-based adaptation. We have rewritten the contribution paragraph and added an explicit comparison with CoOp/DenseCLIP-style prompting. Our anchors are spatially refined by image tokens and are not a prompt-tuning method; the new Table 2 will isolate this difference.\n\nR2.1 — Zero-shot protocol. We now specify the class splits in Sec. 4.1 and include per-class results in the supplementary material. Classes evaluated zero-shot were excluded from anchor initialization.\n\nR2.2 — Computational overhead. We will report peak GPU memory, FLOPs and a latency breakdown in the revision. On ViT-B/16 the anchor bank adds only 6.2M parameters and 1.4 ms per image.\n\nR2.3 — Component ablations. We are running the 2.4M-anchor scaling experiment and will separate anchor initialization, bidirectional refinement and orthogonality regularization.\n\nR3.1 — Additional benchmark. We are adding Potsdam and iSAID under the same zero-shot protocol and will include them before resubmission.",
    "notes": "All review content, dates and scores are simulated demo data for EasyTex V0.1.",
    "history": [
      {
        "id": "h-1",
        "label": "Submission created",
        "date": "2026-03-02T23:59:00+08:00",
        "note": "Submitted to ICCV 2026 (simulated).",
        "done": true
      },
      {
        "id": "h-2",
        "label": "Reviews released",
        "date": "2026-06-12T23:59:00+08:00",
        "note": "3 reviewers + meta-review received.",
        "done": true
      },
      {
        "id": "h-3",
        "label": "Author response drafted",
        "date": "2026-06-19T18:00:00+08:00",
        "note": "Rebuttal draft prepared from eight review points.",
        "done": true
      },
      {
        "id": "h-4",
        "label": "Major revision decision",
        "date": "2026-06-20T18:00:00+08:00",
        "note": "Resubmission encouraged after strengthening evidence.",
        "done": true
      },
      {
        "id": "h-5",
        "label": "Revision plan created",
        "date": "2026-06-24T10:00:00+08:00",
        "note": "Nine follow-up tasks created in EasyTex.",
        "done": true
      },
      {
        "id": "h-6",
        "label": "CVPR 2027 resubmission target set",
        "date": "2026-12-08T09:00:00+08:00",
        "note": "Mock target deadline: 2027-01-18 (AoE).",
        "done": false
      }
    ],
    "revisionLog": [
      {
        "id": "rev-1",
        "date": "2026-06-23T16:30:00+08:00",
        "summary": "Triage all ICCV 2026 review comments",
        "detail": "Classified eight points by category and severity; created follow-up tasks.",
        "author": "Lin Chen",
        "files": [
          "reviews/iccv-2026"
        ]
      },
      {
        "id": "rev-2",
        "date": "2026-06-28T11:20:00+08:00",
        "summary": "Rewrite contribution paragraph in Introduction",
        "detail": "Sharpened novelty claim against prompt-based adaptation and removed repetitive phrasing.",
        "author": "Lin Chen",
        "files": [
          "main.tex"
        ]
      },
      {
        "id": "rev-3",
        "date": "2026-07-04T15:40:00+08:00",
        "summary": "Clarify zero-shot protocol in Sec. 4.1",
        "detail": "Defined held-out class splits and excluded evaluation classes from anchor vocabulary.",
        "author": "Yiming Zhao",
        "files": [
          "main.tex"
        ]
      },
      {
        "id": "rev-4",
        "date": "2026-07-12T17:10:00+08:00",
        "summary": "Refine Eq. (2)–(4) notation and complexity discussion",
        "detail": "Unified symbol definitions and added a short complexity paragraph.",
        "author": "Lin Chen",
        "files": [
          "main.tex",
          "figures/architecture.tex"
        ]
      },
      {
        "id": "rev-5",
        "date": "2026-08-03T10:00:00+08:00",
        "summary": "Launch 2.4M-anchor scaling ablation",
        "detail": "Run GA-L14-1208 is in progress; results pending.",
        "author": "Sofia Alvarez",
        "files": [
          "main.tex",
          "tables/main_results.tex"
        ]
      },
      {
        "id": "rev-6",
        "date": "2026-12-08T09:00:00+08:00",
        "summary": "Set CVPR 2027 as the resubmission target",
        "detail": "Updated venue target and created submission checklist.",
        "author": "Lin Chen",
        "files": [
          "main.tex"
        ]
      }
    ]
  },
  {
    "id": "sub-cvpr-2027",
    "projectId": "proj-geoanchor",
    "venueId": "conf-cvpr",
    "venueName": "CVPR 2027",
    "venueShort": "CVPR",
    "venueKind": "conference",
    "paperTitle": "GeoAnchor: Semantic Anchor Alignment for Open-Vocabulary Remote Sensing Segmentation",
    "track": "Main Conference",
    "status": "draft",
    "decisionDue": "2027-01-18T23:59:00+08:00",
    "isMock": true,
    "isPrimary": true,
    "notes": "Primary target for the revised manuscript. Deadline is simulated demo data — always confirm on the official venue site.",
    "coverLetter": "Dear CVPR 2027 Program Chairs, we are pleased to submit our revised work on open-vocabulary remote sensing segmentation... (draft)",
    "history": [
      {
        "id": "hc-1",
        "label": "Target venue selected",
        "date": "2026-12-08T09:00:00+08:00",
        "note": "CVPR 2027 (simulated target).",
        "done": true
      },
      {
        "id": "hc-2",
        "label": "Revision in progress",
        "date": "2026-12-14T20:40:00+08:00",
        "note": "Addressing remaining review items and expanding ablations.",
        "done": false
      },
      {
        "id": "hc-3",
        "label": "Planned submission",
        "date": "2027-01-16T23:59:00+08:00",
        "note": "Submit before the simulated deadline.",
        "done": false
      }
    ],
    "revisionLog": []
  },
  {
    "id": "sub-cvpr-lumina",
    "projectId": "proj-lumina",
    "venueId": "conf-cvpr",
    "venueName": "CVPR 2027",
    "venueShort": "CVPR",
    "venueKind": "conference",
    "paperTitle": "LumiNet: Luminance-Aware Diffusion Priors for Low-Light Object Detection",
    "track": "Main Conference",
    "status": "draft",
    "decisionDue": "2027-01-18T23:59:00+08:00",
    "isMock": true,
    "isPrimary": true,
    "notes": "Target venue draft for the LumiNet project. Simulated data.",
    "history": [
      {
        "id": "hl-1",
        "label": "Target venue selected",
        "date": "2026-11-02T09:00:00+08:00",
        "note": "CVPR 2027 (simulated target).",
        "done": true
      }
    ],
    "revisionLog": []
  },
  {
    "id": "sub-siggraph-2027",
    "projectId": "proj-sketchmesh",
    "venueId": "conf-siggraph",
    "venueName": "SIGGRAPH 2027",
    "venueShort": "SIGGRAPH",
    "venueKind": "conference",
    "paperTitle": "Sketch2Mesh: Controllable Single-View Mesh Reconstruction with Stroke-Level Priors",
    "track": "Technical Papers",
    "status": "draft",
    "decisionDue": "2027-02-10T23:59:00+08:00",
    "isMock": true,
    "isPrimary": true,
    "notes": "Submission preparation in progress. Simulated target data.",
    "history": [
      {
        "id": "hs-1",
        "label": "Target venue selected",
        "date": "2026-11-18T09:00:00+08:00",
        "note": "SIGGRAPH 2027 (simulated target).",
        "done": true
      }
    ],
    "revisionLog": []
  }
];

export const seedReviewComments: ReviewComment[] = [
  {
    "id": "rc-001",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 1",
    "reviewerRole": "领域专家",
    "confidence": 4,
    "category": "novelty",
    "severity": "minor",
    "quote": "The anchor bank is conceptually simple, and its advantage over prompt-based adaptation is not fully articulated.",
    "content": "The paper introduces a semantic anchor bank, but its novelty relative to prompt-based adaptation methods such as CoOp and DenseCLIP is not sufficiently articulated. The current Related Work reads as a list of methods rather than a positioning argument.",
    "contentZh": "论文提出了语义锚点库，但相对于 CoOp、DenseCLIP 等提示学习方法的创新性论述不够充分；Related Work 更像方法罗列而非定位论证。",
    "suggestion": "Add an explicit comparison table or paragraph and state clearly what is new: anchor refinement, not prompt tuning.",
    "status": "in_progress",
    "response": "We thank Reviewer 1 for this helpful point. We rewrote the contribution paragraph and added a direct comparison with prompt-based adaptation in Sec. 2.2. The anchor bank is refined by image tokens and is not a prompt-tuning method; we now make this distinction explicit.",
    "createdAt": "2026-06-12T09:00:00+08:00",
    "section": "Related Work"
  },
  {
    "id": "rc-002",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 1",
    "reviewerRole": "领域专家",
    "confidence": 4,
    "category": "method",
    "severity": "major",
    "quote": "Equation (3) is difficult to follow.",
    "content": "Equation (3) is hard to follow. The bidirectional refinement needs a step-by-step explanation, clear notation for queries/keys/values, and a complexity analysis of the extra modules.",
    "contentZh": "公式 (3) 难以理解，双向精炼过程需要逐步解释，明确 Q/K/V 符号，并补充额外模块的复杂度分析。",
    "suggestion": "Walk through one refinement step, define every symbol at first use, and report FLOPs and parameter overhead.",
    "status": "open",
    "response": "",
    "createdAt": "2026-06-12T09:05:00+08:00",
    "section": "Method"
  },
  {
    "id": "rc-003",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 1",
    "reviewerRole": "领域专家",
    "confidence": 4,
    "category": "clarity",
    "severity": "minor",
    "quote": "Figure 1 is too dense at print size.",
    "content": "Figure 1 is too dense at print size. Consider enlarging the anchor-bank block and moving implementation details to the caption.",
    "contentZh": "Figure 1 在印刷尺寸下过于密集，建议放大锚点库模块并将实现细节移至图注。",
    "suggestion": "Simplify arrows and use consistent module colors in the figure.",
    "status": "addressed",
    "response": "We enlarged the anchor-bank block and moved implementation details to the caption. The updated illustration is included in the revision.",
    "createdAt": "2026-06-12T09:10:00+08:00",
    "section": "Method"
  },
  {
    "id": "rc-004",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 2",
    "reviewerRole": "实验审稿人",
    "confidence": 4,
    "category": "experiment",
    "severity": "major",
    "quote": "The zero-shot protocol is not clearly defined.",
    "content": "The zero-shot protocol is not clearly defined. Were the evaluation classes excluded from the anchor vocabulary? Please clarify the splits and provide per-class results, especially for rare land-cover categories.",
    "contentZh": "零样本协议定义不清：评测类别是否从锚点词表中排除？请说明数据划分并提供逐类结果，尤其是稀有地物类别。",
    "suggestion": "State the exact class splits, exclusion rules and evaluation prompts in Sec. 4.1 and the supplement.",
    "status": "in_progress",
    "response": "We clarified the protocol in Sec. 4.1: evaluation classes are excluded from both anchor initialization and text prompts used during training. Per-class results are being added to the supplementary material.",
    "createdAt": "2026-06-12T10:00:00+08:00",
    "section": "Experiments"
  },
  {
    "id": "rc-005",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 2",
    "reviewerRole": "实验审稿人",
    "confidence": 4,
    "category": "reproducibility",
    "severity": "major",
    "quote": "How expensive is the anchor bank at inference time?",
    "content": "The anchor bank adds learnable parameters and extra memory. The paper reports Params and FPS but omits peak GPU memory, FLOPs and a latency breakdown across modules.",
    "contentZh": "锚点库在推理时究竟增加多少开销？论文仅报告参数量与 FPS，缺少显存峰值、FLOPs 及模块级延迟拆解。",
    "suggestion": "Report peak GPU memory, FLOPs and per-module latency on the same hardware; compare with MaskCLIP and SCLIP.",
    "status": "open",
    "response": "",
    "createdAt": "2026-06-12T10:05:00+08:00",
    "section": "Experiments"
  },
  {
    "id": "rc-006",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 2",
    "reviewerRole": "实验审稿人",
    "confidence": 4,
    "category": "experiment",
    "severity": "question",
    "quote": "Which component contributes most?",
    "content": "The ablation only removes the anchor bank as a whole. Which component contributes most: anchor initialization, bidirectional refinement, or the orthogonality loss? A component-level ablation would make the design more convincing.",
    "contentZh": "消融仅整体移除锚点库，尚未区分锚点初始化、双向精炼与正交损失的各自贡献，建议补充组件级消融。",
    "suggestion": "Add one row per component and keep the same training budget.",
    "status": "open",
    "response": "",
    "createdAt": "2026-06-12T10:10:00+08:00",
    "section": "Experiments"
  },
  {
    "id": "rc-007",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 3",
    "reviewerRole": "遥感应用专家",
    "confidence": 3,
    "category": "experiment",
    "severity": "minor",
    "quote": "Only two remote sensing datasets are evaluated.",
    "content": "Only two remote sensing datasets are evaluated. Adding one more benchmark (e.g., Potsdam or iSAID) would strengthen the generality claim for overhead imagery.",
    "contentZh": "仅在两个遥感数据集上评测；补充 Potsdam 或 iSAID 等基准能增强对遥感场景泛化性的说服力。",
    "suggestion": "Report at least one additional benchmark under the same zero-shot protocol.",
    "status": "in_progress",
    "response": "We agree and are adding Potsdam and iSAID under the same zero-shot protocol. Results will be included in the revision.",
    "createdAt": "2026-06-12T11:00:00+08:00",
    "section": "Experiments"
  },
  {
    "id": "rc-008",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 3",
    "reviewerRole": "遥感应用专家",
    "confidence": 3,
    "category": "writing",
    "severity": "minor",
    "quote": "Several sentences in the Introduction are repetitive.",
    "content": "Several sentences in the Introduction are repetitive and could be tightened by 15–20%. In particular, the motivation is restated three times before the contributions.",
    "contentZh": "Introduction 中若干句子重复，可压缩 15–20%；动机在贡献之前重复了三次。",
    "suggestion": "Tighten the motivation to two paragraphs and lead with a concrete remote sensing scenario.",
    "status": "addressed",
    "response": "We tightened the Introduction by roughly 18% and removed repeated motivation statements. The updated draft leads with a concrete disaster-response scenario.",
    "createdAt": "2026-06-12T11:05:00+08:00",
    "section": "Introduction"
  },
  {
    "id": "rc-009",
    "projectId": "proj-geoanchor",
    "submissionId": "sub-iccv-2026",
    "reviewer": "Reviewer 3",
    "reviewerRole": "遥感应用专家",
    "confidence": 3,
    "category": "clarity",
    "severity": "question",
    "quote": "Failure cases are not discussed.",
    "content": "The paper would benefit from a short failure-case analysis, especially for small objects and ambiguous category names in overhead imagery. Which categories remain difficult and why?",
    "contentZh": "建议增加失败案例分析，特别是小目标与语义歧义类别；哪些类别仍然困难，原因是什么？",
    "suggestion": "Add a failure-case paragraph or supplementary figure and connect it to limitations.",
    "status": "deferred",
    "response": "",
    "createdAt": "2026-06-12T11:10:00+08:00",
    "section": "Discussion"
  }
];

/* ----------------------------- Defaults & helpers ----------------------------- */

export const DEFAULT_AI_CITATIONS: AiCitation[] = [
  { kind: 'file', id: 'doc-geo-main', label: 'main.tex', detail: 'GeoAnchor working manuscript' },
];

export const seedMeta = {
  version: '0.1.0',
  dataNotice: DEMO_DATA_NOTICE,
  updatedAt: '2026-12-14T20:40:00+08:00',
};
