import { useCallback, useLayoutEffect, useRef, type ElementType, type KeyboardEvent, type ClipboardEvent, type FocusEvent, type FormEvent, type DragEvent } from 'react';
import { htmlToLatex } from './latexInline';

export type EditableTag = 'h1' | 'h2' | 'h3' | 'p' | 'div' | 'li' | 'span';

interface EditableInlineProps {
  /** Initial rendered HTML produced by latexToHtml(raw, visualCtx). */
  html: string;
  /** Original raw LaTeX for this editable range. */
  raw: string;
  tag: EditableTag;
  className?: string;
  placeholder?: string;
  ariaLabel: string;
  testId?: string;
  /** Commit serialized LaTeX. Return false when the source range is stale. */
  onCommit: (nextRaw: string) => boolean;
}

function insertPlainText(text: string): void {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * In-place rich text editor for a single LaTeX range (paragraph, heading,
 * abstract, author line or list item).
 *
 * The DOM is managed imperatively (no React children) so typing never causes
 * cursor jumps. On blur the subtree is serialized back to LaTeX; `data-latex`
 * tokens (citations, refs, math, escapes) round-trip verbatim, and a clean
 * focus/blur without edits never touches the source. Escape reverts the edit.
 */
export function EditableInline({
  html,
  raw,
  tag,
  className,
  placeholder,
  ariaLabel,
  testId,
  onCommit,
}: EditableInlineProps) {
  const elementRef = useRef<HTMLElement | null>(null);
  const focusedRef = useRef(false);
  const dirtyRef = useRef(false);
  const skipBlurRef = useRef(false);
  const lastHtmlRef = useRef<string | null>(null);
  const lastRawRef = useRef<string | null>(null);
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const rawRef = useRef(raw);
  rawRef.current = raw;

  /* Apply external updates (initial mount, store write-back, layout changes). */
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    if (focusedRef.current) return;
    if (lastHtmlRef.current === html && lastRawRef.current === raw) return;
    element.innerHTML = html;
    lastHtmlRef.current = html;
    lastRawRef.current = raw;
    dirtyRef.current = false;
  }, [html, raw]);

  const restoreOriginal = useCallback(() => {
    const element = elementRef.current;
    if (!element) return;
    element.innerHTML = lastHtmlRef.current ?? '';
    dirtyRef.current = false;
  }, []);

  const handleFocus = useCallback(() => {
    focusedRef.current = true;
    dirtyRef.current = false;
    skipBlurRef.current = false;
  }, []);

  const handleInput = useCallback((_event: FormEvent<HTMLElement>) => {
    dirtyRef.current = true;
  }, []);

  const handleBlur = useCallback((event: FocusEvent<HTMLElement>) => {
    focusedRef.current = false;
    const element = event.currentTarget as HTMLElement;
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      dirtyRef.current = false;
      return;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    const serialized = htmlToLatex(element);
    if (serialized === rawRef.current) return;
    const committed = onCommitRef.current(serialized);
    if (!committed) {
      restoreOriginal();
    } else {
      lastRawRef.current = serialized;
    }
  }, [restoreOriginal]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      skipBlurRef.current = true;
      restoreOriginal();
      (event.currentTarget as HTMLElement).blur();
      return;
    }
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      (event.currentTarget as HTMLElement).blur();
    }
  }, [restoreOriginal]);

  const handlePaste = useCallback((event: ClipboardEvent<HTMLElement>) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain').replace(/\r?\n+/g, ' ');
    if (!text) return;
    if (typeof document.execCommand === 'function') {
      try {
        if (document.execCommand('insertText', false, text)) {
          dirtyRef.current = true;
          return;
        }
      } catch {
        /* fall through */
      }
    }
    insertPlainText(text);
    dirtyRef.current = true;
  }, []);

  const handleDrop = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
  }, []);

  const Tag = tag as ElementType;
  return (
    <Tag
      ref={elementRef as never}
      className={className}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-label={ariaLabel}
      aria-multiline="false"
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      data-editable="true"
      data-placeholder={placeholder}
      data-testid={testId}
      onFocus={handleFocus}
      onInput={handleInput}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onDrop={handleDrop}
    />
  );
}
