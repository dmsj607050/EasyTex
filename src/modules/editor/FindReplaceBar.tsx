import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Replace,
  ReplaceAll,
  Search,
  X,
} from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import type { Document } from '@/types';
import { useProjectStore } from '@/store/useProjectStore';
import { toastSuccess } from '@/store/useToastStore';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/cn';
import { emitSourceCommand } from './editorBus';
import { applyReplacements, findMatches } from './editorUtils';

interface FindReplaceBarProps {
  doc: Document;
  onClose: () => void;
}

/**
 * Custom compact find & replace bar for the active source document.
 * Avoids Monaco's native find widget; matches are revealed in Monaco via the
 * internal command bus without stealing focus from the find input.
 */
export function FindReplaceBar({ doc, onClose }: FindReplaceBarProps) {
  const { t } = useI18n();
  const updateDocument = useProjectStore((state) => state.updateDocument);
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const findInputRef = useRef<HTMLInputElement>(null);
  const lastQueryKeyRef = useRef('');

  const matches = useMemo(() => findMatches(doc.content, query, caseSensitive), [doc.content, query, caseSensitive]);
  const total = matches.length;
  const safeIndex = total === 0 ? 0 : Math.min(Math.max(0, currentIndex), total - 1);
  const currentMatch = total > 0 ? matches[safeIndex] : null;

  const revealRange = useCallback(
    (start: number, end: number) => {
      emitSourceCommand({ kind: 'select-range', documentId: doc.id, start, end, focus: false });
    },
    [doc.id],
  );

  /* Focus the find input when the bar opens. */
  useEffect(() => {
    const input = findInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, []);

  /* Clamp the current index when matches shrink. */
  useEffect(() => {
    if (total === 0) {
      if (currentIndex !== 0) setCurrentIndex(0);
    } else if (currentIndex > total - 1) {
      setCurrentIndex(total - 1);
    }
  }, [total, currentIndex]);

  /* Reset and reveal the first match when the query, case mode or document changes. */
  useEffect(() => {
    const key = doc.id + '|' + query + '|' + (caseSensitive ? '1' : '0');
    if (lastQueryKeyRef.current === key) return;
    lastQueryKeyRef.current = key;
    setCurrentIndex(0);
    const found = findMatches(doc.content, query, caseSensitive);
    if (found.length > 0) revealRange(found[0].start, found[0].end);
  }, [doc.id, doc.content, query, caseSensitive, revealRange]);

  const go = useCallback(
    (delta: number) => {
      if (matches.length === 0) return;
      const next = (safeIndex + delta + matches.length) % matches.length;
      setCurrentIndex(next);
      revealRange(matches[next].start, matches[next].end);
    },
    [matches, safeIndex, revealRange],
  );

  const replaceOne = useCallback(() => {
    if (!currentMatch) return;
    const content = doc.content;
    const nextContent = content.slice(0, currentMatch.start) + replacement + content.slice(currentMatch.end);
    updateDocument(doc.id, { content: nextContent });
    const nextMatches = findMatches(nextContent, query, caseSensitive);
    const after = currentMatch.start + replacement.length;
    let nextIndex = nextMatches.findIndex((match) => match.start >= after);
    if (nextIndex === -1) nextIndex = 0;
    setCurrentIndex(nextIndex);
    if (nextMatches.length > 0 && nextMatches[nextIndex]) {
      revealRange(nextMatches[nextIndex].start, nextMatches[nextIndex].end);
    }
    toastSuccess(t('editor.find.replacedOne'), t('editor.find.replacedDesc', { name: doc.name }));
  }, [caseSensitive, currentMatch, doc.content, doc.id, doc.name, query, replacement, revealRange, t, updateDocument]);

  const replaceAll = useCallback(() => {
    if (matches.length === 0) return;
    const count = matches.length;
    const nextContent = applyReplacements(doc.content, matches, replacement);
    updateDocument(doc.id, { content: nextContent });
    setCurrentIndex(0);
    toastSuccess(t('editor.find.replacedMany', { n: count }), t('editor.find.replacedDesc', { name: doc.name }));
  }, [doc.content, doc.id, doc.name, matches, replacement, t, updateDocument]);

  const close = useCallback(() => onClose(), [onClose]);

  const handleFindKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      go(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  const handleReplaceKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey) {
        if (matches.length > 0) replaceAll();
      } else {
        replaceOne();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  return (
    <div
      className="ed-find-bar flex flex-wrap items-center gap-1.5 border-b border-line bg-panel-2 px-2.5 py-1.5"
      role="search"
      aria-label={t('editor.find.aria')}
      data-testid="editor-find-bar"
    >
      <Search className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
      <input
        ref={findInputRef}
        type="text"
        className={cn('ed-find-input', query.length > 0 && total === 0 && 'is-no-match')}
        placeholder={t('editor.find.placeholder')}
        aria-label={t('editor.find.findAria')}
        aria-invalid={query.length > 0 && total === 0}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={handleFindKeyDown}
        spellCheck={false}
        autoComplete="off"
        data-testid="find-input"
      />
      <span
        className={cn('ed-find-count', query.length > 0 && total === 0 && 'is-zero')}
        data-testid="find-count"
        aria-live="polite"
      >
        {query.length === 0 ? '—' : total === 0 ? t('editor.find.zeroMatches') : t('editor.find.matchCount', { current: safeIndex + 1, total })}
      </span>
      <div className="ed-find-nav">
        <IconButton
          label={t('editor.find.prev')}
          icon={ChevronUp}
          size="sm"
          disabled={total === 0}
          onClick={() => go(-1)}
          data-testid="find-prev"
        />
        <IconButton
          label={t('editor.find.next')}
          icon={ChevronDown}
          size="sm"
          disabled={total === 0}
          onClick={() => go(1)}
          data-testid="find-next"
        />
        <IconButton
          label={t('editor.find.caseSensitive')}
          icon={CaseSensitive}
          size="sm"
          active={caseSensitive}
          aria-pressed={caseSensitive}
          onClick={() => setCaseSensitive((value) => !value)}
          data-testid="find-case"
        />
      </div>
      <span className="ed-find-sep" aria-hidden="true" />
      <Replace className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden="true" />
      <input
        type="text"
        className="ed-find-input"
        placeholder={t('editor.find.replacePlaceholder')}
        aria-label={t('editor.find.replaceAria')}
        title={t('editor.find.replaceInputTitle')}
        value={replacement}
        onChange={(event) => setReplacement(event.target.value)}
        onKeyDown={handleReplaceKeyDown}
        spellCheck={false}
        autoComplete="off"
        data-testid="find-replace-input"
      />
      <Button
        size="xs"
        variant="secondary"
        icon={Replace}
        disabled={!currentMatch}
        onClick={replaceOne}
        title={t('editor.find.replace')}
        data-testid="find-replace"
      >
        <span className="ed-find-label">{t('editor.find.replace')}</span>
      </Button>
      <Button
        size="xs"
        variant="secondary"
        icon={ReplaceAll}
        disabled={total === 0}
        onClick={replaceAll}
        title={t('editor.find.replaceAll')}
        data-testid="find-replace-all"
      >
        <span className="ed-find-label">{t('editor.find.replaceAll')}</span>
      </Button>
      <span className="ed-find-doc" title={t('editor.find.docLabel', { name: doc.name })}>
        {t('editor.find.docLabel', { name: doc.name })}
      </span>
      <IconButton
        label={t('editor.find.close')}
        icon={X}
        size="sm"
        className="ml-auto"
        onClick={close}
        data-testid="find-close"
      />
    </div>
  );
}
