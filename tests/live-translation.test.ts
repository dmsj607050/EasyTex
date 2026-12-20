import { describe, expect, it } from 'vitest';
import {
  LIVE_TRANSLATION_MAX_CHARS,
  interpretLiveTranslationResult,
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


describe('live translation result interpretation', () => {
  it('treats a normal candidate as success', () => {
    const outcome = interpretLiveTranslationResult({ ok: true, suggestedText: ' 中文候选 ', warnings: ['提示'] });
    expect(outcome).toEqual({ kind: 'candidate', candidate: '中文候选', notes: ['提示'] });
  });

  it('does NOT turn ok=false into a generic failure: protection-warning candidate stays visible', () => {
    const outcome = interpretLiveTranslationResult({
      ok: false,
      originalText: 'We report 42 results.',
      suggestedText: '我们报告 43 条结果。',
      protectedContentCheck: { ok: false, violations: [{ message: '数字 42 被改为 43' }] },
      warnings: ['受保护内容发生变化'],
    });
    expect(outcome.kind).toBe('candidate');
    if (outcome.kind === 'candidate') {
      expect(outcome.candidate).toContain('43');
      expect(outcome.notes.join(' ')).toContain('保护校验');
      expect(outcome.notes.join(' ')).toContain('数字 42');
    }
  });

  it('reports a blocked unsupported fragment with the server explanation (no generic error)', () => {
    const outcome = interpretLiveTranslationResult({
      ok: false,
      originalText: '\\\\bad {unbalanced',
      suggestedText: '\\\\bad {unbalanced',
      explanation: '无法自动编辑该片段：花括号不平衡。请修正这些结构或手动编辑。',
      protectedContentCheck: { ok: false, violations: [{ message: 'unbalanced brace' }] },
      warnings: ['选中文本包含不受支持或结构不完整的 LaTeX，已仅返回建议模式，不会自动应用。'],
    });
    expect(outcome.kind).toBe('blocked');
    if (outcome.kind === 'blocked') {
      expect(outcome.message).toContain('花括号不平衡');
      expect(outcome.code).toBe('protection');
    }
  });

  it('keeps the model error code and message for real API failures', () => {
    const outcome = interpretLiveTranslationResult({ error: { code: 'timeout', message: '模型请求超时' } });
    expect(outcome).toEqual({ kind: 'error', code: 'timeout', message: '模型请求超时' });
  });

  it('reports an empty candidate as an explicit error', () => {
    const outcome = interpretLiveTranslationResult({ ok: true, suggestedText: '   ' });
    expect(outcome).toEqual({ kind: 'error', code: 'empty', message: '' });
  });
});
