import type { Document, Project } from '@/types';
import { uid } from './format';

export interface ProjectTemplateDef {
  id: string;
  nameKey: string;
  descKey: string;
  venueHint: string;
  accent: string;
  build: (title: string, authors: string) => string;
}

function preamble(columns: boolean): string {
  return [
    '\\documentclass[' + (columns ? '10pt,twocolumn' : '11pt') + ']{article}',
    '\\usepackage[margin=0.8in]{geometry}',
    '\\usepackage{graphicx}',
    '\\usepackage{booktabs}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{hyperref}',
    '',
  ].join('\n');
}

function starterBody(title: string, authors: string, venueLine: string, abstract: string, methodTitle: string): string {
  const lines = [
    '\\title{' + (title || 'Untitled Research Paper') + '}',
    '\\author{' + (authors || 'Author Name') + '}',
    '\\date{' + venueLine + '}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    '\\begin{abstract}',
    abstract,
    '\\end{abstract}',
    '',
    '\\section{Introduction}',
    '\\label{sec:intro}',
    'Start writing your introduction here. Use the EasyTex AI assistant to draft an outline, cite references from your library, and keep terminology consistent.',
    '',
    '\\section{' + methodTitle + '}',
    '\\label{sec:method}',
    'Describe your approach here. You can insert equations with the formula editor and place figures from the Figure studio.',
    '',
    '\\section{Experiments}',
    '\\label{sec:experiments}',
    'Summarize your experimental setup and results. Create a Smart Table to generate publication-ready LaTeX tables.',
    '',
    '\\section{Conclusion}',
    '\\label{sec:conclusion}',
    'Conclude with the main findings and future work.',
    '',
    '\\nocite{placeholder2027}',
    '\\bibliographystyle{ieeetr}',
    '\\bibliography{references}',
    '\\end{document}',
    '',
  ];
  return lines.join('\n');
}

export const PROJECT_TEMPLATES: ProjectTemplateDef[] = [
  {
    id: 'cvpr',
    nameKey: 'dialog.templates.cvpr.name',
    descKey: 'dialog.templates.cvpr.desc',
    venueHint: 'CVPR 2027 (simulated)',
    accent: '#6b9bff',
    build: (title, authors) =>
      preamble(true) +
      starterBody(
        title || 'Semantic Anchors for Open-Vocabulary Segmentation',
        authors || 'Lin Chen \\quad Yiming Zhao \\quad Wei Zhang',
        'Target venue: CVPR 2027 (simulated)',
        'We study open-vocabulary dense prediction and propose a lightweight alignment layer that bridges frozen vision-language features and region-level semantics. This abstract is a starter template; replace it with your own research summary.',
        'Method',
      ),
  },
  {
    id: 'ieee',
    nameKey: 'dialog.templates.ieee.name',
    descKey: 'dialog.templates.ieee.desc',
    venueHint: 'IEEE Transactions (simulated)',
    accent: '#4f84f2',
    build: (title, authors) =>
      preamble(true) +
      starterBody(
        title || 'A Robust Framework for Scientific Image Analysis',
        authors || 'Author One \\quad Author Two',
        'Target venue: IEEE Transactions (simulated)',
        'This manuscript follows a two-column IEEE-style layout for journal submission. Provide a concise summary of the problem, method and key findings here.',
        'Proposed Method',
      ),
  },
  {
    id: 'neurips',
    nameKey: 'dialog.templates.neurips.name',
    descKey: 'dialog.templates.neurips.desc',
    venueHint: 'NeurIPS 2027 (simulated)',
    accent: '#5aa99a',
    build: (title, authors) =>
      preamble(false) +
      starterBody(
        title || 'Scaling Laws for Scientific Foundation Models',
        authors || 'Author One \\quad Author Two',
        'Target venue: NeurIPS 2027 (simulated)',
        'We present a single-column manuscript template suited to machine learning research. Replace this abstract with a clear statement of the problem, approach and results.',
        'Approach',
      ),
  },
  {
    id: 'acm',
    nameKey: 'dialog.templates.acm.name',
    descKey: 'dialog.templates.acm.desc',
    venueHint: 'ACM Multimedia 2027 (simulated)',
    accent: '#c98b4a',
    build: (title, authors) =>
      preamble(true) +
      starterBody(
        title || 'Multimodal Interaction for Creative Research Tools',
        authors || 'Author One \\quad Author Two',
        'Target venue: ACM Multimedia 2027 (simulated)',
        'This two-column ACM-style starter document is suited to multimedia and human-computer interaction research. Replace the placeholder text with your contribution.',
        'System Design',
      ),
  },
  {
    id: 'blank',
    nameKey: 'dialog.templates.blank.name',
    descKey: 'dialog.templates.blank.desc',
    venueHint: 'No target venue yet',
    accent: '#8794a7',
    build: (title, authors) =>
      preamble(false) +
      starterBody(
        title || 'Untitled Research Paper',
        authors || 'Author Name',
        'Working draft',
        'Write a short abstract here.',
        'Method',
      ),
  },
];

export function templateById(id: string): ProjectTemplateDef {
  return PROJECT_TEMPLATES.find((t) => t.id === id) ?? PROJECT_TEMPLATES[0];
}

export function createProjectBundle(input: {
  name: string;
  title: string;
  field?: string;
  venue?: string;
  venueId?: string;
  templateId?: string;
  deadline?: string;
  description?: string;
}): { project: Project; documents: Document[] } {
  const template = templateById(input.templateId ?? 'cvpr');
  const projectId = uid('proj');
  const now = new Date().toISOString();
  const title = input.title.trim() || input.name.trim();
  const mainContent = template.build(title, '');
  const bibContent = [
    '@article{placeholder2027,',
    '  title = {A Starter Reference},',
    '  author = {Author, Example},',
    '  journal = {Demo Journal},',
    '  year = {2027}',
    '}',
    '',
  ].join('\n');
  const readmeContent = [
    '# ' + input.name.trim(),
    '',
    'New EasyTex research project.',
    '',
    '- Main manuscript: main.tex',
    '- Target venue: ' + (input.venue ?? 'Not set'),
    '- Template: ' + template.id,
    '',
  ].join('\n');

  const project: Project = {
    id: projectId,
    name: input.name.trim(),
    title,
    description: input.description?.trim() || '新的科研论文项目，已生成 LaTeX 起始文件与项目工作区。',
    field: input.field ?? 'computer-vision',
    targetVenue: input.venue ?? '未设置',
    targetVenueId: input.venueId,
    status: 'writing',
    progress: 5,
    wordCount: 0,
    targetWords: 6000,
    color: template.accent,
    createdAt: now,
    updatedAt: now,
    deadline: input.deadline || undefined,
    tags: [],
    collaborators: [{ id: 'c-owner', name: 'Lin Chen', initials: 'LC', color: '#5b8def', role: '第一作者' }],
    template: template.id,
    lastOpenedAt: now,
    mainFile: 'main.tex',
    origin: 'created',
    trust: 'trusted',
  };

  const documents: Document[] = [
    {
      id: 'doc-' + projectId + '-main',
      projectId,
      name: 'main.tex',
      path: 'main.tex',
      kind: 'tex',
      language: 'latex',
      content: mainContent,
      updatedAt: now,
      wordCount: 120,
    },
    {
      id: 'doc-' + projectId + '-bib',
      projectId,
      name: 'references.bib',
      path: 'references.bib',
      kind: 'bib',
      language: 'bibtex',
      content: bibContent,
      updatedAt: now,
    },
    {
      id: 'doc-' + projectId + '-readme',
      projectId,
      name: 'README.md',
      path: 'README.md',
      kind: 'markdown',
      language: 'markdown',
      content: readmeContent,
      updatedAt: now,
    },
  ];

  return { project, documents };
}
