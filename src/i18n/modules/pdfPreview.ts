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
  /* ----------------------------- V0.3 interaction modes / layout edit ----------------------------- */
  'pdfPreview.modeAria': { zh: 'PDF 交互模式', en: 'PDF interaction mode' },
  'pdfPreview.mode.browse': { zh: '浏览', en: 'Browse' },
  'pdfPreview.mode.browseTitle': {
    zh: '浏览模式：选择文本、搜索；Ctrl/⌘ + 点击 PDF 定位源码',
    en: 'Browse mode: select text and search; Ctrl/Cmd + click the PDF to locate source',
  },
  'pdfPreview.mode.sync': { zh: '定位', en: 'Locate' },
  'pdfPreview.mode.syncTitle': {
    zh: '定位模式：点击 PDF 定位源码（Ctrl/⌘ + 点击也可用；拖拽仍可选择文本）',
    en: 'Locate mode: click the PDF to locate source (Ctrl/Cmd + click also works; drag still selects text)',
  },
  'pdfPreview.mode.syncActiveTitle': {
    zh: '定位模式已开启：点击 PDF 定位源码（再次点击返回浏览模式）',
    en: 'Locate mode on: click the PDF to locate source (click again to return to browse)',
  },
  'pdfPreview.mode.layout': { zh: '排版', en: 'Layout' },
  'pdfPreview.mode.layoutTitle': {
    zh: '排版模式：选择并拖动图表，在 PDF 上表达排版意图',
    en: 'Layout mode: select and drag figures/tables on the PDF to express layout intent',
  },
  'pdfPreview.mode.layoutActiveTitle': {
    zh: '排版模式已开启：点击对象选择，拖动调整位置，Esc 取消/退出',
    en: 'Layout mode on: click an object to select, drag to reposition, Esc clears/exits',
  },
  'pdfPreview.mode.layoutDisabledTitle': {
    zh: '排版模式需要对象映射（请先编译并获取对象映射）',
    en: 'Layout mode requires an object map (compile and load the object map first)',
  },
  'pdfPreview.candidateBadge': { zh: '候选 PDF', en: 'Candidate PDF' },
  'pdfPreview.candidateTitle': {
    zh: '候选 PDF：由试编译生成，尚未应用到项目源码',
    en: 'Candidate PDF: produced by a trial compile, not yet applied to project sources',
  },

  /* ----------------------------- layout edit hints / banners ----------------------------- */
  'pdfPreview.layout.hint': {
    zh: '排版模式：拖动图表到目标区域表达排版意图；LaTeX 浮动体仍可能移动，不会添加 [H] 或强制分页。',
    en: 'Layout mode: drag a figure/table onto a target zone to express layout intent. LaTeX floats may still move; [H] or forced breaks are never added.',
  },
  'pdfPreview.layout.dragHint': {
    zh: '目标：{target} · {column} — 松开以表达排版意图（LaTeX 浮动体仍可能移动；不会添加 [H] 或强制分页）',
    en: 'Target: {target} · {column} — release to express layout intent (LaTeX floats may still move; [H] or forced breaks are never added)',
  },
  'pdfPreview.layout.dragOutside': {
    zh: '将图表拖到页面的目标区域以表达排版意图（不会修改 PDF 内容）',
    en: 'Drag the figure/table onto a target zone on a page to express layout intent (the PDF itself is not modified)',
  },
  'pdfPreview.layout.dragGhostHint': {
    zh: '松开以表达排版意图（LaTeX 浮动体仍可能移动；不会添加 [H] 或强制分页）',
    en: 'Release to express layout intent (LaTeX floats may still move; [H] or forced breaks are never added)',
  },
  'pdfPreview.layout.ghostTarget': { zh: '目标：{target} · {column}', en: 'Target: {target} · {column}' },
  'pdfPreview.layout.busy': {
    zh: '正在编译候选 PDF，完成后可继续调整排版…',
    en: 'Compiling the candidate PDF; you can continue adjusting when it finishes…',
  },
  'pdfPreview.layout.busyShort': { zh: '正在生成候选 PDF…', en: 'Building candidate PDF…' },
  'pdfPreview.layout.exit': { zh: '退出排版', en: 'Exit layout' },
  'pdfPreview.layout.exitTitle': { zh: '退出排版模式（Esc）', en: 'Exit layout mode (Esc)' },
  'pdfPreview.layout.selected': { zh: '已选 {label}', en: 'Selected {label}' },
  'pdfPreview.layout.selectedLow': {
    zh: '所选对象映射置信度较低，请核对高亮区域，或从对象列表中手动选择。',
    en: 'The selected object was mapped with low confidence; verify the highlighted area or pick it manually from the object list.',
  },
  'pdfPreview.layout.footerHint': {
    zh: '排版模式 · 点击选择 · 拖动调整 · Esc 取消/退出',
    en: 'Layout mode · click to select · drag to move · Esc clears/exits',
  },
  'pdfPreview.layout.objectSelectHint': { zh: '点击选择 · 拖动调整位置', en: 'Click to select · drag to reposition' },
  'pdfPreview.layout.objectAria': {
    zh: '{label}，置信度 {confidence}，{hint}',
    en: '{label}, confidence {confidence}, {hint}',
  },
  'pdfPreview.layout.unmapped.noMap': {
    zh: '尚未获取对象映射，无法在页面上定位图表；请从对象列表中手动选择对象。',
    en: 'No object map is available yet, so figures/tables cannot be located on the page. Select an object manually from the object list.',
  },
  'pdfPreview.layout.unmapped.noGeometry': {
    zh: '对象映射中没有可用的可靠几何信息；请在对象列表中手动选择对象后再编辑。',
    en: 'The object map has no reliable geometry. Select an object manually from the object list before editing.',
  },
  'pdfPreview.layout.unmapped.some': {
    zh: '{count} 个对象未能可靠映射到 PDF 位置（{items}）；请在对象列表中手动选择。',
    en: '{count} object(s) could not be reliably mapped to PDF geometry ({items}); select them manually from the object list.',
  },
  'pdfPreview.layout.unmapped.selected': {
    zh: '所选对象未映射到 PDF 位置，请从对象列表中手动选择。',
    en: 'The selected object is not mapped to a PDF position; select it manually from the object list.',
  },

  /* ----------------------------- layout drop zones / blocks ----------------------------- */
  'pdfPreview.layout.zone.pageTop': { zh: '页顶', en: 'Page top' },
  'pdfPreview.layout.zone.pageBottom': { zh: '页底', en: 'Page bottom' },
  'pdfPreview.layout.zone.section': { zh: '章节：{title}', en: 'Section: {title}' },
  'pdfPreview.layout.zone.sectionUntitled': { zh: '未命名小节', en: 'Untitled section' },
  'pdfPreview.layout.zone.paragraph': { zh: '段落：第 {line} 行', en: 'Paragraph: line {line}' },
  'pdfPreview.layout.zone.paragraphTitle': { zh: '段落：{title}', en: 'Paragraph: {title}' },
  'pdfPreview.layout.zone.before': { zh: '之前', en: 'before' },
  'pdfPreview.layout.zone.after': { zh: '之后', en: 'after' },
  'pdfPreview.layout.zone.columnLeft': { zh: '左栏', en: 'Left column' },
  'pdfPreview.layout.zone.columnRight': { zh: '右栏', en: 'Right column' },
  'pdfPreview.layout.zone.columnSingle': { zh: '单栏', en: 'Single column' },
  'pdfPreview.layout.zone.columnDouble': { zh: '双栏', en: 'Double column' },
  'pdfPreview.layout.zone.columnUnknown': { zh: '未知栏位', en: 'Unknown column' },
  'pdfPreview.layout.zone.blockedTag': { zh: '不可放置', en: 'Not allowed' },
  'pdfPreview.layout.blocked.star': {
    zh: '模板不允许双栏浮动体（figure*/table*）',
    en: 'Template does not allow two-column floats (figure*/table*)',
  },
  'pdfPreview.layout.blocked.placementTop': {
    zh: '模板不允许页顶位置（placement t）',
    en: 'Template does not allow page-top placement (t)',
  },
  'pdfPreview.layout.blocked.placementBottom': {
    zh: '模板不允许页底位置（placement b）',
    en: 'Template does not allow page-bottom placement (b)',
  },
  'pdfPreview.layout.blocked.anchorMove': {
    zh: '模板不允许移动锚点位置',
    en: 'Template does not allow moving anchors',
  },
  'pdfPreview.layout.blocked.busy': {
    zh: '正在生成候选 PDF，请稍候',
    en: 'Candidate PDF is still compiling; please wait',
  },
  'pdfPreview.layout.blockedLegend': {
    zh: '模板限制：{count} 个区域不可放置（斜纹区域）；在这些区域松手不会提交排版意图。',
    en: 'Template limits: {count} zone(s) cannot accept drops (hatched areas); releasing there does not submit layout intent.',
  },
  'pdfPreview.layout.blockedLive': {
    zh: '此处不可放置：{reason}（松开不会提交排版意图）',
    en: 'Cannot drop here: {reason} (releasing does not submit layout intent)',
  },
  'pdfPreview.layout.blockedDrop': {
    zh: '无法将 {object} 放到 {target}（{column}）：{reason}（未提交排版意图）',
    en: 'Could not drop {object} onto {target} ({column}): {reason} (no layout intent submitted)',
  },
  'pdfPreview.layout.blockedBusy': {
    zh: '正在生成候选 PDF，暂不能提交 {object} 的排版意图；请稍候。',
    en: 'Candidate PDF is still compiling; the layout intent for {object} was not submitted. Please wait.',
  },
  'pdfPreview.layout.blockedOutside': {
    zh: '无法将 {object} 放到页面外；请拖放到页面的目标区域内（未提交排版意图）。',
    en: 'Could not drop {object} outside a page; drag it onto a target zone on a page (no layout intent submitted).',
  },

  /* ----------------------------- layout object chrome / tooltip ----------------------------- */
  'pdfPreview.layout.conf.high': { zh: '高', en: 'High' },
  'pdfPreview.layout.conf.medium': { zh: '中', en: 'Medium' },
  'pdfPreview.layout.conf.low': { zh: '低', en: 'Low' },
  'pdfPreview.layout.conf.ambiguous': { zh: '有歧义', en: 'Ambiguous' },
  'pdfPreview.layout.tooltip.type': { zh: '类型', en: 'Type' },
  'pdfPreview.layout.tooltip.number': { zh: '编号', en: 'Number' },
  'pdfPreview.layout.tooltip.label': { zh: '标签', en: 'Label' },
  'pdfPreview.layout.tooltip.confidence': { zh: '置信度', en: 'Confidence' },
  'pdfPreview.layout.tooltip.page': { zh: '页面', en: 'Page' },
  'pdfPreview.layout.tooltip.column': { zh: '栏位', en: 'Column' },
  'pdfPreview.layout.tooltip.placement': { zh: 'placement', en: 'Placement' },
  'pdfPreview.layout.tooltip.method': { zh: '映射方式', en: 'Mapping method' },
  'pdfPreview.layout.tooltip.source': { zh: '源码位置', en: 'Source' },
  'pdfPreview.layout.tooltip.none': { zh: '无', en: 'None' },
  'pdfPreview.layout.tooltip.pageValue': { zh: '第 {page} 页', en: 'Page {page}' },
  'pdfPreview.layout.tooltip.ambiguousSuffix': { zh: '（有歧义）', en: ' (ambiguous)' },
  'pdfPreview.layout.tooltip.score': { zh: '（{score}%）', en: ' ({score}%)' },
};
