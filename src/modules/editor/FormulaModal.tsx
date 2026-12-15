import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import { AlertTriangle, Check, Copy, CornerDownLeft, Sigma } from 'lucide-react';
import { Button, Kbd, Modal, Segmented } from '@/components/ui';
import type { Document } from '@/types';
import { useI18n } from '@/i18n';
import { toastError, toastSuccess } from '@/store/useToastStore';
import { cn } from '@/lib/cn';
import { buildFormulaSnippet, copyToClipboard } from './editorUtils';
import { KatexSpan } from './KatexSpan';

interface FormulaModalProps {
  open: boolean;
  onClose: () => void;
  /** Document that will receive the formula via the insertion bridge. */
  targetDoc: Document | null;
  onInsert: (snippet: string, mode: 'inline' | 'display') => void;
}

type FormulaMode = 'inline' | 'display';

const TEMPLATES: Array<{ id: string; labelKey: string; snippet: string }> = [
  { id: 'frac', labelKey: 'editor.formula.tpl.frac', snippet: '\\frac{a}{b}' },
  { id: 'sum', labelKey: 'editor.formula.tpl.sum', snippet: '\\sum_{i=1}^{n} x_i' },
  { id: 'integral', labelKey: 'editor.formula.tpl.integral', snippet: '\\int_{0}^{1} f(x)\\,dx' },
  { id: 'matrix', labelKey: 'editor.formula.tpl.matrix', snippet: '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}' },
  { id: 'cases', labelKey: 'editor.formula.tpl.cases', snippet: 'f(x) = \\begin{cases} x^2, & x \\ge 0 \\\\ 0, & x < 0 \\end{cases}' },
  { id: 'align', labelKey: 'editor.formula.tpl.align', snippet: '\\begin{aligned} a &= b + c \\\\ d &= e + f \\end{aligned}' },
  { id: 'sqrt', labelKey: 'editor.formula.tpl.sqrt', snippet: '\\sqrt{x^2 + y^2}' },
  { id: 'script', labelKey: 'editor.formula.tpl.script', snippet: 'x_{i}^{2}' },
];

const SYMBOL_GROUPS: Array<{ id: string; labelKey: string; symbols: string[] }> = [
  {
    id: 'greek',
    labelKey: 'editor.formula.groups.greek',
    symbols: ['\\alpha', '\\beta', '\\gamma', '\\delta', '\\epsilon', '\\theta', '\\lambda', '\\mu', '\\pi', '\\sigma', '\\tau', '\\phi', '\\omega', '\\Gamma', '\\Delta', '\\Theta', '\\Lambda', '\\Sigma', '\\Phi', '\\Omega'],
  },
  {
    id: 'operators',
    labelKey: 'editor.formula.groups.operators',
    symbols: ['\\times', '\\cdot', '\\pm', '\\mp', '\\div', '\\sum', '\\prod', '\\int', '\\oint', '\\partial', '\\nabla', '\\infty', '\\forall', '\\exists', '\\in', '\\notin', '\\subset', '\\subseteq', '\\cup', '\\cap', '\\ldots', '\\cdots', '\\sqrt{}', '\\left( x \\right)'],
  },
  {
    id: 'relations',
    labelKey: 'editor.formula.groups.relations',
    symbols: ['\\le', '\\ge', '\\neq', '\\approx', '\\equiv', '\\sim', '\\propto', '\\ll', '\\gg'],
  },
  {
    id: 'arrows',
    labelKey: 'editor.formula.groups.arrows',
    symbols: ['\\to', '\\rightarrow', '\\leftarrow', '\\Rightarrow', '\\Leftrightarrow', '\\mapsto', '\\uparrow', '\\downarrow'],
  },
];

type PreviewState =
  | { kind: 'empty' }
  | { kind: 'ok'; html: string }
  | { kind: 'error'; message: string };

/**
 * Formula editor: live KaTeX preview, templates, Greek/operator palette and
 * inline/display modes. Insertion goes through the workspace insertion bridge
 * so it works from source, split and visual modes.
 */
export function FormulaModal({ open, onClose, targetDoc, onInsert }: FormulaModalProps) {
  const { t } = useI18n();
  const [latex, setLatex] = useState('');
  const [mode, setMode] = useState<FormulaMode>('inline');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setLatex('');
      setMode('inline');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 70);
    return () => window.clearTimeout(timer);
  }, [open]);

  const preview = useMemo<PreviewState>(() => {
    const trimmed = latex.trim();
    if (!trimmed) return { kind: 'empty' };
    try {
      const html = katex.renderToString(trimmed, {
        displayMode: mode === 'display',
        throwOnError: true,
        strict: 'ignore',
        trust: false,
        output: 'html',
      });
      return { kind: 'ok', html };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return { kind: 'error', message: raw.replace(/^KaTeX parse error:\s*/i, '') };
    }
  }, [latex, mode]);

  const snippet = useMemo(() => buildFormulaSnippet(latex, mode), [latex, mode]);
  const canCopy = latex.trim().length > 0;
  const canInsert = latex.trim().length > 0 && preview.kind === 'ok' && Boolean(targetDoc);

  const focusTextarea = useCallback((caret?: number) => {
    window.requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      if (caret !== undefined) element.setSelectionRange(caret, caret);
    });
  }, []);

  const insertAtCursor = useCallback((snippetText: string) => {
    const element = textareaRef.current;
    if (!element) {
      setLatex((current) => current + snippetText);
      return;
    }
    const start = element.selectionStart ?? latex.length;
    const end = element.selectionEnd ?? start;
    const next = latex.slice(0, start) + snippetText + latex.slice(end);
    setLatex(next);
    focusTextarea(start + snippetText.length);
  }, [focusTextarea, latex]);

  const applyTemplate = useCallback(
    (template: string) => {
      const element = textareaRef.current;
      if (!latex.trim()) {
        setLatex(template);
        focusTextarea(template.length);
        return;
      }
      if (element && document.activeElement === element) {
        insertAtCursor(template);
        return;
      }
      const separator = latex.endsWith(' ') || latex.endsWith('\n') ? '' : ' ';
      const next = latex + separator + template;
      setLatex(next);
      focusTextarea(next.length);
    },
    [focusTextarea, insertAtCursor, latex],
  );

  const applySymbol = useCallback(
    (symbol: string) => {
      const element = textareaRef.current;
      if (element && document.activeElement === element) {
        insertAtCursor(symbol);
        return;
      }
      const next = latex + symbol;
      setLatex(next);
      focusTextarea(next.length);
    },
    [focusTextarea, insertAtCursor, latex],
  );

  const handleCopy = useCallback(async () => {
    if (!canCopy) return;
    const ok = await copyToClipboard(snippet);
    if (ok) toastSuccess(t('editor.formula.toastCopied'));
    else toastError(t('editor.toast.copyFailed'));
  }, [canCopy, snippet, t]);

  const handleInsert = useCallback(() => {
    if (!canInsert) return;
    onInsert(snippet, mode);
  }, [canInsert, mode, onInsert, snippet]);

  const handleTextareaKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      handleInsert();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      icon={<Sigma className="h-4 w-4" aria-hidden="true" />}
      title={t('editor.formula.title')}
      description={t('editor.formula.description')}
      bodyClassName="ed-formula-body"
      footer={
        <>
          <span className="mr-auto hidden items-center gap-1.5 text-[11px] text-muted sm:flex">
            <CornerDownLeft className="h-3 w-3" aria-hidden="true" />
            <Kbd>Ctrl+Enter</Kbd>
            <span>{t('editor.formula.footerHint')}</span>
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={Copy}
            disabled={!canCopy}
            onClick={handleCopy}
            data-testid="formula-copy"
          >
            {t('editor.formula.copy')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={Check}
            disabled={!canInsert}
            onClick={handleInsert}
            title={targetDoc ? t('editor.formula.insertTitle') : t('editor.formula.noTarget')}
            data-testid="formula-insert"
          >
            {t('editor.formula.insert')}
          </Button>
        </>
      }
    >
      <div className="ed-formula-grid">
        <div className="ed-formula-left">
          <label htmlFor="ed-formula-input" className="ed-field-label">
            {t('editor.formula.latexLabel')}
          </label>
          <textarea
            id="ed-formula-input"
            ref={textareaRef}
            className={cn('ed-formula-textarea', preview.kind === 'error' && 'is-invalid')}
            rows={4}
            value={latex}
            placeholder={t('editor.formula.placeholder')}
            aria-label={t('editor.formula.latexLabel')}
            aria-invalid={preview.kind === 'error'}
            spellCheck={false}
            onChange={(event) => setLatex(event.target.value)}
            onKeyDown={handleTextareaKeyDown}
            data-testid="formula-input"
          />

          <div className="ed-formula-section">
            <div className="ed-field-label">{t('editor.formula.templates')}</div>
            <div className="ed-formula-templates">
              {TEMPLATES.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  className="ed-formula-template"
                  title={t(template.labelKey)}
                  onClick={() => applyTemplate(template.snippet)}
                  data-testid={'formula-template-' + template.id}
                >
                  {t(template.labelKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="ed-formula-section">
            <div className="ed-formula-symbols-head">
              <span className="ed-field-label">{t('editor.formula.symbols')}</span>
              <span className="text-[10.5px] text-faint">{t('editor.formula.symbolsHint')}</span>
            </div>
            <div className="ed-formula-symbols">
              {SYMBOL_GROUPS.map((group) => (
                <div key={group.id} className="ed-formula-group">
                  <div className="ed-formula-group-label">{t(group.labelKey)}</div>
                  <div className="ed-formula-symbol-grid">
                    {group.symbols.map((symbol) => (
                      <button
                        key={symbol}
                        type="button"
                        className="ed-formula-symbol"
                        aria-label={t('editor.formula.symbolAria', { symbol })}
                        title={t('editor.formula.symbolAria', { symbol })}
                        data-symbol={symbol}
                        onClick={() => applySymbol(symbol)}
                      >
                        <KatexSpan tex={symbol} />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="ed-formula-right">
          <div className="ed-formula-preview-head">
            <span className="ed-field-label">{t('editor.formula.preview')}</span>
            <div data-testid="formula-mode">
              <Segmented<FormulaMode>
                value={mode}
                onChange={setMode}
                size="xs"
                ariaLabel={t('editor.formula.modeAria')}
                options={[
                  { value: 'inline', label: t('editor.formula.inline') },
                  { value: 'display', label: t('editor.formula.display') },
                ]}
              />
            </div>
          </div>
          <div
            className={cn('ed-formula-preview', preview.kind === 'error' && 'is-error')}
            data-testid="formula-preview"
            aria-live="polite"
          >
            {preview.kind === 'empty' ? (
              <div className="ed-formula-empty">{t('editor.formula.emptyPreview')}</div>
            ) : preview.kind === 'error' ? (
              <div className="ed-formula-error" data-testid="formula-error" role="alert">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-medium">{t('editor.formula.previewErrorTitle')}</div>
                  <div className="mt-0.5 break-words text-[11px]">{preview.message}</div>
                  <code className="ed-formula-error-raw">{latex}</code>
                </div>
              </div>
            ) : (
              <div className="ed-formula-render" dangerouslySetInnerHTML={{ __html: preview.html }} />
            )}
          </div>
          <div className="ed-formula-snippet-wrap">
            <div className="ed-field-label">{t('editor.formula.snippetLabel')}</div>
            <pre className="ed-formula-snippet">{snippet || t('editor.formula.emptyPreview')}</pre>
          </div>
          <div className={cn('ed-formula-target', !targetDoc && 'is-missing')}>
            {targetDoc ? t('editor.formula.target', { name: targetDoc.name }) : t('editor.formula.noTarget')}
          </div>
          <p className="ed-formula-note">{t('editor.formula.insertHint')}</p>
        </div>
      </div>
    </Modal>
  );
}
