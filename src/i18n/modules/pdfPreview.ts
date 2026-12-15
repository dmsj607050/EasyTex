import type { LocaleMessages } from '../types';

/* ============================================================
 * Real PDF preview module messages (zh / en).
 * Keys are namespaced under pdfPreview.*; the PDF document
 * content itself is never translated.
 * ============================================================ */

export const pdfPreviewMessages: LocaleMessages = {
  /* ----------------------------- shell / toolbar ----------------------------- */
  'pdfPreview.aria': { zh: '真实 PDF 预览', en: 'Real PDF preview' },
  'pdfPreview.toolbarAria': { zh: 'PDF 预览工具栏', en: 'PDF preview toolbar' },
  'pdfPreview.documentAria': { zh: 'PDF 文档页面', en: 'PDF document pages' },
  'pdfPreview.scrollAria': { zh: 'PDF 页面滚动区域', en: 'PDF pages scroll area' },
  'pdfPreview.realBadge': { zh: '真实 PDF', en: 'Real PDF' },
  'pdfPreview.jobTitle': { zh: '编译任务 {jobId}（真实 LaTeX 编译产物）', en: 'Compile job {jobId} (real LaTeX output)' },
  'pdfPreview.footerAria': { zh: 'PDF 预览状态', en: 'PDF preview status' },
  'pdfPreview.rendererNote': { zh: 'PDF.js 本地渲染', en: 'PDF.js local render' },

  /* ----------------------------- stale banner ----------------------------- */
  'pdfPreview.staleDefault': {
    zh: '当前显示的是上一次成功编译的 PDF，并非最新源码的编译结果；请重新编译。',
    en: 'Showing the last successfully compiled PDF, not the latest source. Recompile to refresh.',
  },
  'pdfPreview.staleAria': { zh: 'PDF 已过期', en: 'PDF is out of date' },

  /* ----------------------------- page navigation ----------------------------- */
  'pdfPreview.pageNavAria': { zh: '页码导航', en: 'Page navigation' },
  'pdfPreview.prevPage': { zh: '上一页', en: 'Previous page' },
  'pdfPreview.nextPage': { zh: '下一页', en: 'Next page' },
  'pdfPreview.pageOf': { zh: '第 {page} / {total} 页', en: 'Page {page} of {total}' },
  'pdfPreview.pageOfUnknown': { zh: '— / —', en: '— / —' },
  'pdfPreview.pageLabel': { zh: '第 {page} 页', en: 'Page {page}' },
  'pdfPreview.pageLoading': { zh: '正在渲染第 {page} 页…', en: 'Rendering page {page}…' },
  'pdfPreview.pageError': { zh: '第 {page} 页渲染失败', en: 'Page {page} failed to render' },
  'pdfPreview.pageRetry': { zh: '重新渲染', en: 'Retry page' },

  /* ----------------------------- zoom / fit ----------------------------- */
  'pdfPreview.zoomAria': { zh: '缩放', en: 'Zoom' },
  'pdfPreview.zoomOut': { zh: '缩小', en: 'Zoom out' },
  'pdfPreview.zoomIn': { zh: '放大', en: 'Zoom in' },
  'pdfPreview.zoomReset': { zh: '重置为适应页宽（100%）', en: 'Reset to fit width (100%)' },
  'pdfPreview.fitAria': { zh: '页面适配', en: 'Page fit' },
  'pdfPreview.fitWidth': { zh: '适应页宽', en: 'Fit width' },
  'pdfPreview.fitPage': { zh: '适应整页', en: 'Fit page' },
  'pdfPreview.fitWidthTitle': { zh: '适应页宽（100%）', en: 'Fit page width (100%)' },
  'pdfPreview.fitPageTitle': { zh: '适应整页（100%）', en: 'Fit whole page (100%)' },

  /* ----------------------------- search ----------------------------- */
  'pdfPreview.searchAria': { zh: '在 PDF 中搜索', en: 'Search in PDF' },
  'pdfPreview.searchToggle': { zh: '搜索 PDF', en: 'Search PDF' },
  'pdfPreview.searchToggleTitle': { zh: '搜索 PDF 文本', en: 'Search PDF text' },
  'pdfPreview.searchInputLabel': { zh: '搜索 PDF 文本', en: 'Search PDF text' },
  'pdfPreview.searchPlaceholder': { zh: '搜索全文…', en: 'Search document…' },
  'pdfPreview.searchCountAria': { zh: '搜索匹配计数', en: 'Search match count' },
  'pdfPreview.searchPrev': { zh: '上一个匹配（Shift+Enter）', en: 'Previous match (Shift+Enter)' },
  'pdfPreview.searchNext': { zh: '下一个匹配（Enter）', en: 'Next match (Enter)' },
  'pdfPreview.searchClose': { zh: '关闭搜索', en: 'Close search' },
  'pdfPreview.searching': { zh: '正在搜索 PDF 文本…', en: 'Searching PDF text…' },
  'pdfPreview.searchNoResults': { zh: '未找到匹配项', en: 'No matches found' },
  'pdfPreview.searchMatchTitle': { zh: '第 {current} 个匹配，共 {total} 个', en: 'Match {current} of {total}' },
  'pdfPreview.searchHighlightLabel': { zh: '搜索高亮', en: 'Search highlight' },

  /* ----------------------------- download ----------------------------- */
  'pdfPreview.download': { zh: '下载 PDF', en: 'Download PDF' },
  'pdfPreview.downloading': { zh: '正在下载 PDF…', en: 'Downloading PDF…' },
  'pdfPreview.downloadStarted': { zh: '已开始下载 {filename}', en: 'Download started: {filename}' },
  'pdfPreview.downloadStartedDesc': { zh: '由本地服务提供的真实编译产物。', en: 'Real compiled artifact served by the local service.' },
  'pdfPreview.downloadFailed': { zh: '下载 PDF 失败', en: 'Could not download the PDF' },

  /* ----------------------------- sync / SyncTeX ----------------------------- */
  'pdfPreview.syncToggle': { zh: '同步定位', en: 'Sync' },
  'pdfPreview.syncToggleTitle': { zh: '同步定位：开启后点击 PDF 定位源码（Ctrl/Cmd+点击始终可用）', en: 'Sync to source: when on, click the PDF to locate source (Ctrl/Cmd+click always works)' },
  'pdfPreview.syncToggleActiveTitle': { zh: '同步定位已开启：点击 PDF 定位源码（Ctrl/Cmd+点击始终可用）', en: 'Sync mode on: click the PDF to locate source (Ctrl/Cmd+click always works)' },
  'pdfPreview.syncHintOff': { zh: 'Ctrl/⌘ + 点击 PDF 定位源码', en: 'Ctrl/Cmd + click PDF to locate source' },
  'pdfPreview.syncHintOn': { zh: '同步定位已开启 · 点击 PDF 定位源码', en: 'Sync mode on · click PDF to locate source' },
  'pdfPreview.syncBusy': { zh: '正在定位源码…', en: 'Locating source…' },
  'pdfPreview.syncHighlightAria': { zh: 'SyncTeX 定位位置', en: 'SyncTeX target location' },

  /* ----------------------------- loading / refresh / error / empty ----------------------------- */
  'pdfPreview.loading': { zh: '正在加载 PDF…', en: 'Loading PDF…' },
  'pdfPreview.loadingHint': { zh: '正在从本地服务获取编译产物并解析', en: 'Fetching and parsing the compiled artifact from the local service' },
  'pdfPreview.refreshing': { zh: '正在更新 PDF…', en: 'Updating PDF…' },
  'pdfPreview.errorTitle': { zh: '无法加载 PDF', en: 'Could not load the PDF' },
  'pdfPreview.errorDesc': { zh: '未能获取或解析编译后的 PDF 文件。请检查本地 LaTeX 服务状态，或重新编译后重试。', en: 'The compiled PDF could not be fetched or parsed. Check the local LaTeX service or recompile, then retry.' },
  'pdfPreview.errorServiceDesc': { zh: '无法连接本地 LaTeX 服务。请确认 EasyTex 本地服务已启动后重试。', en: 'The EasyTex local LaTeX service is not reachable. Make sure it is running, then retry.' },
  'pdfPreview.errorEmptyDesc': { zh: '服务返回了空的 PDF 数据，请重新编译后再试。', en: 'The service returned an empty PDF payload. Recompile and try again.' },
  'pdfPreview.errorParseDesc': { zh: '编译产物不是有效的 PDF 文件，可能已损坏。请重新编译后再试。', en: 'The artifact is not a valid PDF (it may be corrupted). Recompile and try again.' },
  'pdfPreview.errorDetail': { zh: '错误详情', en: 'Error details' },
  'pdfPreview.retry': { zh: '重试', en: 'Retry' },
  'pdfPreview.emptyTitle': { zh: '暂无编译结果', en: 'No compiled PDF yet' },
  'pdfPreview.emptyDesc': { zh: '编译成功后，这里将显示真实的 PDF 页面。', en: 'Once a compile succeeds, the real PDF pages will appear here.' },
};
