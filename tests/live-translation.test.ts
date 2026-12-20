import { describe, expect, it } from 'vitest';
import {
  LIVE_TRANSLATION_MAX_CHARS,
  resolveLiveTranslationTarget,
} from '../src/modules/editor/ai-writing/liveTranslation';

const source = [
  '\\section{Introduction}',
  '',
  'The first paragraph explains the visual layout problem in detail. It should be translated.',
  '',
  'The second paragraph is about routing. The cursor can sit anywhere inside it.',
  '',
  'Third paragraph with a citation \\cite{smith2024}.',
].join('\n');

describe('live translation target resolution', () => {
  it('resolves the paragraph under the cursor', () => {
    const cursor = { line: 5, column: 10 };
    const result = resolveLiveTranslationTarget(source, null, cursor);
    expect(result.reason).toBeNull();
    expect(result.target?.kind).toBe('paragraph');
    expect(result.target?.text).toContain('The second paragraph is about routing.');
    expect(source.slice(result.target!.start, result.target!.end)).toBe(result.target!.text);
    expect(result.target?.line).toBe(5);
  });

  it('prefers a trimmed selection over the paragraph and keeps offsets aligned', () => {
    const start = source.indexOf('The first paragraph');
    const end = source.indexOf('It should be translated.') + 'It should be translated.'.length;
    const result = resolveLiveTranslationTarget(source, { start, end, text: source.slice(start, end) }, { line: 1, column: 1 });
    expect(result.target?.kind).toBe('selection');
    expect(result.target?.text.startsWith('The first paragraph')).toBe(true);
    expect(result.target?.text.endsWith('translated.')).toBe(true);
    expect(source.slice(result.target!.start, result.target!.end)).toBe(result.target!.text);
  });

  it('falls back to the paragraph when the selection text is stale/blank', () => {
    const result = resolveLiveTranslationTarget(source, { start: 0, end: 0, text: '' }, { line: 3, column: 1 });
    expect(result.target?.kind).toBe('paragraph');
    expect(result.target?.text).toContain('The first paragraph');
  });

  it('skips content that is already mostly Chinese', () => {
    const chinese = '\n这里是一段中文内容，用于检查实时翻译不会再次把它翻译成中文。\n';
    const result = resolveLiveTranslationTarget(chinese, null, { line: 2, column: 1 });
    expect(result.target).toBeNull();
    expect(result.reason).toBe('chinese');
  });

  it('reports overly long paragraphs instead of truncating silently', () => {
    const long = 'word '.repeat(Math.ceil(LIVE_TRANSLATION_MAX_CHARS / 5) + 2);
    const result = resolveLiveTranslationTarget(long, null, { line: 1, column: 2 });
    expect(result.target).toBeNull();
    expect(result.reason).toBe('too-long');
  });

  it('returns no-text for empty/whitespace documents', () => {
    expect(resolveLiveTranslationTarget('   \n', null, { line: 1, column: 1 })).toEqual({ target: null, reason: 'no-text' });
  });
});
