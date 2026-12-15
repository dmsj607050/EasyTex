import type { LocaleMessages } from '../types';

/* ============================================================
 * EasyTex V0.2 — Problems panel (structured LaTeX diagnostics) messages
 * Keys are namespaced under diagnostics.*. Category keys mirror the
 * DiagnosticCategory union in shared/contracts.ts; location text is
 * never fabricated by the UI (unmapped diagnostics stay unfiled).
 * ============================================================ */

export const diagnosticsMessages: LocaleMessages = {
  /* ----------------------------- panel chrome ----------------------------- */
  'diagnostics.aria': { zh: '编译问题面板', en: 'Compile problems panel' },
  'diagnostics.title': { zh: '编译问题', en: 'Problems' },
  'diagnostics.listAria': { zh: '编译问题列表', en: 'Problem list' },
  'diagnostics.error': { zh: '{n} 个错误', en: '{n} error' },
  'diagnostics.errors': { zh: '{n} 个错误', en: '{n} errors' },
  'diagnostics.warning': { zh: '{n} 个警告', en: '{n} warning' },
  'diagnostics.warnings': { zh: '{n} 个警告', en: '{n} warnings' },

  /* ----------------------------- filters ----------------------------- */
  'diagnostics.filter.aria': { zh: '按严重级别筛选问题', en: 'Filter problems by severity' },
  'diagnostics.filter.all': { zh: '全部', en: 'All' },
  'diagnostics.filter.errors': { zh: '错误', en: 'Errors' },
  'diagnostics.filter.warnings': { zh: '警告', en: 'Warnings' },

  /* ----------------------------- categories ----------------------------- */
  'diagnostics.category.syntax': { zh: '语法', en: 'Syntax' },
  'diagnostics.category.undefined-reference': { zh: '未定义引用', en: 'Undefined reference' },
  'diagnostics.category.undefined-citation': { zh: '未定义文献', en: 'Undefined citation' },
  'diagnostics.category.missing-file': { zh: '缺失文件', en: 'Missing file' },
  'diagnostics.category.missing-package': { zh: '缺失宏包', en: 'Missing package' },
  'diagnostics.category.box': { zh: '排版盒', en: 'Box' },
  'diagnostics.category.font': { zh: '字体', en: 'Font' },
  'diagnostics.category.other': { zh: '其他', en: 'Other' },

  /* ----------------------------- row details ----------------------------- */
  'diagnostics.severity.error': { zh: '错误', en: 'Error' },
  'diagnostics.severity.warning': { zh: '警告', en: 'Warning' },
  'diagnostics.unmapped': { zh: '未定位', en: 'Unmapped' },
  'diagnostics.unmappedTitle': {
    zh: '无法可靠定位到源文件与行号，已保留原始日志；点击查看详情。',
    en: 'No reliable source file/line could be derived; the raw log is preserved. Click for details.',
  },
  'diagnostics.rawLabel': { zh: '原始日志：', en: 'Raw log:' },
  'diagnostics.openMapped': { zh: '打开 {file}:{line}', en: 'Open {file}:{line}' },
  'diagnostics.rowAriaMapped': {
    zh: '{severity} · {category}：{message}（{file}:{line}）',
    en: '{severity} · {category}: {message} ({file}:{line})',
  },
  'diagnostics.rowAriaUnmapped': {
    zh: '{severity} · {category}：{message}（未定位，保留原始日志）',
    en: '{severity} · {category}: {message} (unmapped; raw log retained)',
  },

  /* ----------------------------- states & actions ----------------------------- */
  'diagnostics.compiling': { zh: '正在编译…', en: 'Compiling…' },
  'diagnostics.compilingDesc': {
    zh: '正在等待 LaTeX 引擎返回诊断结果。',
    en: 'Waiting for the LaTeX engine to report diagnostics.',
  },
  'diagnostics.emptyTitle': { zh: '没有编译问题', en: 'No problems found' },
  'diagnostics.emptyDesc': {
    zh: '当前构建没有错误或警告。',
    en: 'The current build reported no errors or warnings.',
  },
  'diagnostics.filteredEmptyTitle': { zh: '没有符合筛选的问题', en: 'No problems match this filter' },
  'diagnostics.filteredEmptyDesc': {
    zh: '当前筛选条件下没有结果，可清除筛选查看全部问题。',
    en: 'Nothing matches the current filter. Clear it to see all problems.',
  },
  'diagnostics.clearFilter': { zh: '清除筛选', en: 'Clear filter' },
  'diagnostics.recompile': { zh: '重新编译', en: 'Recompile' },
  'diagnostics.showLog': { zh: '查看构建日志', en: 'View build log' },
};
