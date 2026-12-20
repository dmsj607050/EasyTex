import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, Languages, LoaderCircle, RefreshCw, Settings2, X } from 'lucide-react';
import type { WritingModelInfo, WritingRequest } from '@shared/aiContracts';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { useAppStore } from '@/store/useAppStore';
import { toastSuccess } from '@/store/useToastStore';
import { runAiWriting } from '@/services/aiClient';
import { hashText } from './textTools';
import {
  LIVE_TRANSLATION_MAX_CHARS,
  interpretLiveTranslationResult,
  resolveLiveTranslationTarget,
  type LiveTranslationCursor,
  type LiveTranslationSelection,
} from './liveTranslation';
import './liveTranslation.css';

export interface LiveTranslationCardProps {
  projectId: string;
  file: string;
  content: string;
  selection: LiveTranslationSelection | null;
  cursor: LiveTranslationCursor | null;
  onClose: () => void;
}

type LiveTranslationStatus = 'idle' | 'loading' | 'done' | 'error';

function errorCodeOf(error: unknown): string {
  return String((error as { code?: unknown } | null)?.code ?? '');
}

function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

/**
 * Floating Chinese translation for the paragraph under the cursor (or the
 * current selection). It is a read-only preview: it never patches source.
 * Its surface is deliberately inverted against the editor theme (white on a
 * dark editor, black on a light editor) so it never blends into the text.
 */
export function LiveTranslationCard({
  projectId,
  file,
  content,
  selection,
  cursor,
  onClose,
}: LiveTranslationCardProps) {
  const { t, locale } = useI18n();
  const theme = useAppStore((state) => state.settings.theme);
  const [status, setStatus] = useState<LiveTranslationStatus>('idle');
  const [candidate, setCandidate] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [model, setModel] = useState<WritingModelInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const cacheRef = useRef<Map<string, { candidate: string; notes: string[] }>>(new Map());
  const copiedTimerRef = useRef<number | null>(null);

  const resolved = useMemo(
    () => resolveLiveTranslationTarget(content, selection, cursor),
    [content, selection?.start, selection?.end, selection?.text, cursor?.line, cursor?.column],
  );
  const target = resolved.target;
  const targetKey = target ? target.kind + ':' + target.start + ':' + target.end + ':' + hashText(target.text) : '';
  const targetText = target?.text ?? '';
  const targetStart = target?.start ?? -1;
  const targetEnd = target?.end ?? -1;
  const targetKind = target?.kind;
  const targetLine = target?.line ?? 0;

  const localizeError = useCallback(
    (code: string, message: string): string => {
      if (code === 'not-configured' || code === 'ai-writing-not-ready' || code === 'writing-deps-missing') {
        return t('editor.liveTranslation.error.notConfigured');
      }
      if (code === 'rate-limit') return t('editor.aiWriting.error.rateLimit');
      if (code === 'timeout') return t('editor.aiWriting.error.timeout');
      if (code === 'auth') return t('editor.aiWriting.error.auth');
      if (code === 'network') return t('editor.aiWriting.error.network');
      if (code === 'context-length') return t('editor.aiWriting.error.contextLength');
      if (code === 'invalid-response') return t('editor.aiWriting.error.invalidResponse');
      if (code === 'server') return t('editor.aiWriting.error.service');
      return message || t('editor.liveTranslation.error.generic');
    },
    [t],
  );

  useEffect(() => {
    if (!target) {
      setStatus('idle');
      setCandidate('');
      setNotes([]);
      setError('');
      setErrorCode('');
      setModel(null);
      return;
    }
    const cacheKey = projectId + '|' + hashText(targetText) + '|zh';
    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setCandidate(cached.candidate);
      setNotes(cached.notes);
      setError('');
      setErrorCode('');
      setStatus('done');
      return;
    }

    setStatus('loading');
    setError('');
    setErrorCode('');
    setCandidate('');
    setNotes([]);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const request: WritingRequest = {
        projectId,
        action: 'translate',
        mode: 'bilingual',
        realtime: true,
        targetLanguage: 'zh',
        file,
        start: targetStart,
        end: targetEnd,
        text: targetText,
        createPlan: false,
        autoTrial: false,
        locale,
      };
      runAiWriting(request, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return;
          const outcome = interpretLiveTranslationResult(result);
          if (outcome.kind === 'error') {
            setErrorCode(outcome.code || 'unknown');
            setError(localizeError(outcome.code, outcome.message));
            setModel(result?.model ?? null);
            setStatus('error');
            return;
          }
          if (outcome.kind === 'blocked') {
            setErrorCode(outcome.code);
            setError(outcome.message || t('editor.liveTranslation.error.unsupported'));
            setModel(result?.model ?? null);
            setStatus('error');
            return;
          }
          cacheRef.current.set(cacheKey, { candidate: outcome.candidate, notes: outcome.notes });
          setCandidate(outcome.candidate);
          setNotes(outcome.notes);
          setModel(result?.model ?? null);
          setStatus('done');
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted || (err as Error)?.name === 'AbortError') return;
          const code = errorCodeOf(err);
          setErrorCode(code);
          setError(localizeError(code, errorMessageOf(err)));
          setStatus('error');
        });
    }, 700);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, file, targetKey, targetText, targetStart, targetEnd, targetKind, locale, retryNonce]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback(() => {
    if (!candidate) return;
    void navigator.clipboard
      .writeText(candidate)
      .then(() => {
        setCopied(true);
        toastSuccess(t('editor.liveTranslation.copied'));
        if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => {
        /* Clipboard permission can be denied; the text stays selectable. */
      });
  }, [candidate, t]);

  const contrast = theme === 'dark' ? 'light' : 'dark';
  const modelName = model?.model || model?.provider || '';
  let body: ReactNode;
  if (!target) {
    const reason = resolved.reason;
    const message =
      reason === 'chinese'
        ? t('editor.liveTranslation.emptyChinese')
        : reason === 'too-long'
          ? t('editor.liveTranslation.tooLong', { max: LIVE_TRANSLATION_MAX_CHARS })
          : t('editor.liveTranslation.empty');
    body = (
      <div className="ltc-empty" data-testid="live-translation-empty">
        {message}
      </div>
    );
  } else if (status === 'loading') {
    body = (
      <div className="ltc-loading" data-testid="live-translation-loading" role="status">
        <LoaderCircle className="ltc-spin" aria-hidden="true" />
        <span>{t('editor.liveTranslation.loading')}</span>
      </div>
    );
  } else if (status === 'error') {
    body = (
      <div className="ltc-error-wrap">
        <div className="ltc-error" data-testid="live-translation-error" role="alert">
          <span>{error}</span>
          {errorCode ? (
            <code className="ltc-error-code" data-testid="live-translation-error-code">
              {errorCode}
            </code>
          ) : null}
        </div>
        <div className="ltc-error-actions">
          {errorCode === 'not-configured' ? (
            <button
              type="button"
              className="ltc-btn ltc-btn-primary"
              data-testid="live-translation-open-settings"
              onClick={() => useAppStore.getState().setSettingsOpen(true)}
            >
              <Settings2 aria-hidden="true" />
              <span>{t('editor.liveTranslation.openSettings')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="ltc-btn"
            data-testid="live-translation-retry"
            onClick={() => setRetryNonce((value) => value + 1)}
          >
            <RefreshCw aria-hidden="true" />
            <span>{t('editor.liveTranslation.retry')}</span>
          </button>
        </div>
      </div>
    );
  } else if (status === 'done' && candidate) {
    body = (
      <>
        {notes.length > 0 ? (
          <div className="ltc-notes" data-testid="live-translation-notes" role="note">
            {notes.map((note, index) => (
              <div key={index}>{note}</div>
            ))}
          </div>
        ) : null}
        <div className="ltc-result" data-testid="live-translation-text">
          {candidate}
        </div>
      </>
    );
  } else {
    body = <div className="ltc-empty">{t('editor.liveTranslation.empty')}</div>;
  }

  return (
    <aside
      className={cn('live-translation-card')}
      data-testid="live-translation-card"
      data-contrast={contrast}
      data-source-theme={theme}
      data-status={status}
      data-target-kind={target?.kind ?? 'none'}
      data-error-code={errorCode || undefined}
      aria-label={t('editor.liveTranslation.title')}
      aria-live="polite"
    >
      <header className="ltc-head">
        <span className="ltc-icon" aria-hidden="true">
          <Languages />
        </span>
        <div className="ltc-heading">
          <span className="ltc-title">{t('editor.liveTranslation.title')}</span>
          <span className="ltc-scope" data-testid="live-translation-scope">
            {target
              ? target.kind === 'selection'
                ? t('editor.liveTranslation.scopeSelection', { count: target.text.length })
                : t('editor.liveTranslation.scopeParagraph', { line: targetLine })
              : t('editor.liveTranslation.scopeEmpty')}
          </span>
        </div>
        <button
          type="button"
          className="ltc-close"
          data-testid="live-translation-close"
          aria-label={t('editor.liveTranslation.close')}
          title={t('editor.liveTranslation.close')}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <div className="ltc-body">{body}</div>
      <footer className="ltc-foot">
        <span>{t('editor.liveTranslation.previewOnly')}</span>
        {modelName ? (
          <span className="ltc-model" title={t('editor.liveTranslation.modelTitle')}>
            {modelName}
          </span>
        ) : null}
        {status === 'done' && candidate ? (
          <button
            type="button"
            className="ltc-btn"
            data-testid="live-translation-copy"
            onClick={handleCopy}
            title={t('editor.liveTranslation.copy')}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? t('editor.liveTranslation.copied') : t('editor.liveTranslation.copy')}</span>
          </button>
        ) : null}
      </footer>
    </aside>
  );
}

export default LiveTranslationCard;
