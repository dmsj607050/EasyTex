/* ============================================================
 * Monaco setup — fully local, no CDN
 * - Bundles monaco-editor through Vite (ESM)
 * - Registers the editor web worker via `?worker`
 * - Feeds the local monaco instance to @monaco-editor/react
 * - Registers 'eastex-latex', 'bibtex' and 'markdown'
 * - Defines 'eastex-dark' / 'eastex-light' themes
 * ============================================================ */

import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';

let configured = false;
let envInstalled = false;

function installEnvironment(): void {
  if (envInstalled) return;
  envInstalled = true;
  globalThis.MonacoEnvironment = {
    getWorker() {
      return new EditorWorker();
    },
  };
}

function ensureLanguage(id: string, extensionPoint: monaco.languages.ILanguageExtensionPoint): void {
  const exists = monaco.languages.getLanguages().some((language) => language.id === id);
  if (!exists) monaco.languages.register({ ...extensionPoint, id });
}

const LATEX_MONARCH: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.latex',
  tokenizer: {
    root: [
      [/%.*$/, 'comment'],
      [/\\(?:begin|end)\s*\{[^}]*\}/, 'keyword.control'],
      [/\\(?:documentclass|usepackage|title|author|date|maketitle|section|subsection|subsubsection|label|ref|autoref|eqref|cite|citep|citet|bibliography|bibliographystyle|caption|includegraphics|centering|item|textbf|emph|textit|underline|texttt|noindent|quad|qquad|small|footnotesize|large|hfill|vspace|hspace|begin|end)\b/, 'keyword'],
      [/\\[a-zA-Z@]+\*?/, 'tag'],
      [/\\[%&#_{}$]/, 'string.escape'],
      [/\$\$?/, { token: 'delimiter.math', next: '@math' }],
      [/\\\[/, { token: 'delimiter.math', next: '@displaymath' }],
      [/[{}]/, 'delimiter.curly'],
      [/[\[\]]/, 'delimiter.square'],
      [/&/, 'operator'],
      [/\\\\/, 'keyword.control'],
      [/\d+(?:\.\d+)?/, 'number'],
      [/\s+/, 'white'],
    ],
    math: [
      [/%.*$/, 'comment'],
      [/\$\$?/, { token: 'delimiter.math', next: '@pop' }],
      [/\\[a-zA-Z@]+\*?/, 'tag'],
      [/[{}]/, 'delimiter.curly'],
      [/[^$\\{}]+/, 'variable.math'],
    ],
    displaymath: [
      [/\\\]/, { token: 'delimiter.math', next: '@pop' }],
      [/\\[a-zA-Z@]+\*?/, 'tag'],
      [/[{}]/, 'delimiter.curly'],
      [/[^\\{}]+/, 'variable.math'],
    ],
  },
};

const BIBTEX_MONARCH: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.bibtex',
  tokenizer: {
    root: [
      [/%.*$/, 'comment'],
      [/@[a-zA-Z]+/, 'keyword'],
      [/[a-zA-Z_][\w-]*(?=\s*=)/, 'attribute.name'],
      [/=/, 'operator'],
      [/\{[^{}]*\}/, 'string'],
      [/"[^"]*",/, 'string'],
      [/\d+/, 'number'],
      [/[{}]/, 'delimiter.curly'],
      [/[(),]/, 'delimiter'],
      [/\s+/, 'white'],
    ],
  },
};

const MARKDOWN_MONARCH: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.markdown',
  tokenizer: {
    root: [
      [/^#{1,6}\s.*$/, 'keyword'],
      [/^\s*[-*+]\s/, 'keyword'],
      [/^\s*\d+\.\s/, 'keyword'],
      [/^>.*$/, 'comment'],
      [/\*\*[^*\n]+\*\*/, 'strong'],
      [/\*[^*\n]+\*/, 'emphasis'],
      [/`[^`\n]+`/, 'string'],
      [/\[[^\]]*\]\([^)]*\)/, 'string.link'],
      [/^---+$/, 'delimiter'],
    ],
  },
};

const LATEX_CONFIG: monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '%' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '$', close: '$' },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '$', close: '$' },
  ],
};

const BIBTEX_CONFIG: monaco.languages.LanguageConfiguration = {
  comments: { lineComment: '%' },
  brackets: [
    ['{', '}'],
    ['[', ']'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '"', close: '"' },
  ],
};

const MARKDOWN_CONFIG: monaco.languages.LanguageConfiguration = {
  brackets: [
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '`', close: '`' },
    { open: '*', close: '*' },
  ],
};

function registerLanguages(): void {
  ensureLanguage('eastex-latex', {
    id: 'eastex-latex',
    extensions: ['.tex', '.sty', '.cls'],
    aliases: ['LaTeX', 'latex', 'tex'],
    mimetypes: ['text/x-latex'],
  });
  ensureLanguage('bibtex', {
    id: 'bibtex',
    extensions: ['.bib'],
    aliases: ['BibTeX', 'bibtex'],
    mimetypes: ['text/x-bibtex'],
  });
  ensureLanguage('markdown', {
    id: 'markdown',
    extensions: ['.md', '.markdown'],
    aliases: ['Markdown', 'markdown'],
    mimetypes: ['text/markdown'],
  });

  monaco.languages.setMonarchTokensProvider('eastex-latex', LATEX_MONARCH);
  monaco.languages.setLanguageConfiguration('eastex-latex', LATEX_CONFIG);
  monaco.languages.setMonarchTokensProvider('bibtex', BIBTEX_MONARCH);
  monaco.languages.setLanguageConfiguration('bibtex', BIBTEX_CONFIG);
  monaco.languages.setMonarchTokensProvider('markdown', MARKDOWN_MONARCH);
  monaco.languages.setLanguageConfiguration('markdown', MARKDOWN_CONFIG);
}

function defineThemes(): void {
  monaco.editor.defineTheme('eastex-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '5f6c7e', fontStyle: 'italic' },
      { token: 'keyword', foreground: '8fb5ff' },
      { token: 'keyword.control', foreground: '9dbdff', fontStyle: 'bold' },
      { token: 'tag', foreground: '7fa9f8' },
      { token: 'attribute.name', foreground: '8fc7d6' },
      { token: 'string', foreground: '9ecb9b' },
      { token: 'string.escape', foreground: 'e3b267' },
      { token: 'string.link', foreground: '6b9bff', fontStyle: 'underline' },
      { token: 'number', foreground: 'e3b267' },
      { token: 'delimiter.curly', foreground: 'c3ccd9' },
      { token: 'delimiter.square', foreground: '8794a7' },
      { token: 'delimiter.math', foreground: 'c9a6ff' },
      { token: 'variable.math', foreground: 'e6d39a' },
      { token: 'operator', foreground: 'e9eef5' },
      { token: 'strong', foreground: 'e9eef5', fontStyle: 'bold' },
      { token: 'emphasis', foreground: 'e9eef5', fontStyle: 'italic' },
      { token: 'delimiter', foreground: '8794a7' },
    ],
    colors: {
      'editor.background': '#0f141b',
      'editor.foreground': '#d7dee8',
      'editorLineNumber.foreground': '#4b5869',
      'editorLineNumber.activeForeground': '#9aa8ba',
      'editorCursor.foreground': '#6b9bff',
      'editor.selectionBackground': '#2b446b',
      'editor.inactiveSelectionBackground': '#22314a',
      'editor.lineHighlightBackground': '#141c26',
      'editorIndentGuide.background1': '#1c2531',
      'editorIndentGuide.activeBackground1': '#2b3747',
      'editorGutter.background': '#0f141b',
      'editorWidget.background': '#141a22',
      'editorWidget.border': '#2b3747',
      'editorSuggestWidget.background': '#141a22',
      'editorSuggestWidget.border': '#2b3747',
      'editorHoverWidget.background': '#141a22',
      'editorHoverWidget.border': '#2b3747',
      'scrollbarSlider.background': '#ffffff1c',
      'scrollbarSlider.hoverBackground': '#ffffff2e',
      'scrollbarSlider.activeBackground': '#ffffff3d',
      'editorBracketMatch.background': '#6b9bff22',
      'editorBracketMatch.border': '#6b9bff66',
      'editorError.foreground': '#ef8181',
      'editorWarning.foreground': '#e3b267',
      'editorInfo.foreground': '#72a7f5',
    },
  });

  monaco.editor.defineTheme('eastex-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '8a94a3', fontStyle: 'italic' },
      { token: 'keyword', foreground: '1c4fbb' },
      { token: 'keyword.control', foreground: '2563d9', fontStyle: 'bold' },
      { token: 'tag', foreground: '1d5dc9' },
      { token: 'attribute.name', foreground: '0f6b7a' },
      { token: 'string', foreground: '137a57' },
      { token: 'string.escape', foreground: '95610f' },
      { token: 'string.link', foreground: '2563d9', fontStyle: 'underline' },
      { token: 'number', foreground: '95610f' },
      { token: 'delimiter.curly', foreground: '344253' },
      { token: 'delimiter.square', foreground: '647387' },
      { token: 'delimiter.math', foreground: '6c5bc7' },
      { token: 'variable.math', foreground: '7a5a12' },
      { token: 'operator', foreground: '121821' },
      { token: 'strong', foreground: '121821', fontStyle: 'bold' },
      { token: 'emphasis', foreground: '121821', fontStyle: 'italic' },
      { token: 'delimiter', foreground: '647387' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.foreground': '#1c2632',
      'editorLineNumber.foreground': '#a4afbd',
      'editorLineNumber.activeForeground': '#4e5d70',
      'editorCursor.foreground': '#2563d9',
      'editor.selectionBackground': '#cfe0fb',
      'editor.inactiveSelectionBackground': '#e3edfc',
      'editor.lineHighlightBackground': '#f5f8fc',
      'editorIndentGuide.background1': '#e5eaf0',
      'editorIndentGuide.activeBackground1': '#c8d1dc',
      'editorGutter.background': '#ffffff',
      'editorWidget.background': '#ffffff',
      'editorWidget.border': '#c8d1dc',
      'editorSuggestWidget.background': '#ffffff',
      'editorSuggestWidget.border': '#c8d1dc',
      'editorHoverWidget.background': '#ffffff',
      'editorHoverWidget.border': '#c8d1dc',
      'scrollbarSlider.background': '#0f172a1f',
      'scrollbarSlider.hoverBackground': '#0f172a33',
      'scrollbarSlider.activeBackground': '#0f172a45',
      'editorBracketMatch.background': '#2563d91a',
      'editorBracketMatch.border': '#2563d966',
      'editorError.foreground': '#c03b3b',
      'editorWarning.foreground': '#95610f',
      'editorInfo.foreground': '#2463c7',
    },
  });
}

/** Idempotent setup: local loader config before any <Editor> mounts. */
export function applyMonacoSetup(): void {
  installEnvironment();
  loader.config({ monaco });
  if (configured) return;
  configured = true;
  registerLanguages();
  defineThemes();
}

// Run as soon as this module is imported by the editor bundle so the loader
// never attempts to fetch monaco from a CDN.
applyMonacoSetup();

export { monaco };
