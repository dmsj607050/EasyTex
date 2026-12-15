import type { LocaleMessages } from '../types';

/*
 * Smart Table module copy. Every visible chrome string in
 * src/modules/editor/smart-table/** must resolve through useI18n().t('smartTable.*').
 * Table/caption/label content is user data and is NOT stored here.
 *
 * Note: LaTeX snippets embedded in titles/hints use escaped backslashes (\\toprule).
 */
export const smartTableMessages: LocaleMessages = {
  'smartTable.title': { zh: '智能表格', en: 'Smart Table' },
  'smartTable.subtitle': {
    zh: '编辑表格数据，自动标注最优与次优结果，并实时生成可发表的 LaTeX 表格。',
    en: 'Edit table data, auto-mark best and second-best results, and generate publication-ready LaTeX as you type.',
  },
  'smartTable.demoBadge': { zh: '模拟演示数据', en: 'Simulated demo data' },
  'smartTable.demoHint': { zh: '原型演示：表格、指标与结论均为模拟数据', en: 'Prototype demo: table, metrics and results are simulated data' },
  'smartTable.autosaveHint': { zh: '更改自动保存到本地', en: 'Changes save locally' },

  /* Toolbar */
  'smartTable.toolbarAria': { zh: '表格操作工具栏', en: 'Table actions' },
  'smartTable.undoTitle': { zh: '撤销 (Ctrl+Z)', en: 'Undo (Ctrl+Z)' },
  'smartTable.redoTitle': { zh: '重做 (Ctrl+Shift+Z / Ctrl+Y)', en: 'Redo (Ctrl+Shift+Z / Ctrl+Y)' },
  'smartTable.addRow': { zh: '添加行', en: 'Add Row' },
  'smartTable.addCol': { zh: '添加列', en: 'Add Column' },
  'smartTable.addRowTitle': { zh: '在末尾添加一行', en: 'Append a row to the table' },
  'smartTable.addColTitle': { zh: '在末尾添加一个指标列', en: 'Append a metric column' },
  'smartTable.addRowNeedsColumn': { zh: '请先添加一列', en: 'Add a column first' },
  'smartTable.autoBold': { zh: '自动加粗最优', en: 'Auto-bold' },
  'smartTable.autoBoldTitle': { zh: '按指标方向自动加粗每列最优值', en: 'Bold the best value in each metric column using its direction' },
  'smartTable.secondBest': { zh: '标注次优', en: 'Second-best' },
  'smartTable.secondBestTitle': { zh: '为每列次优值添加下划线', en: 'Underline the second-best value in each metric column' },
  'smartTable.secondBestDisabledTitle': { zh: '先开启“自动加粗最优”才能标注次优', en: 'Turn on Auto-bold before marking second-best values' },
  'smartTable.styleLabel': { zh: '样式', en: 'Style' },
  'smartTable.styleAria': { zh: '表格样式', en: 'Table style' },
  'smartTable.style.booktabs': { zh: '三线表', en: 'Three-line' },
  'smartTable.style.booktabsTitle': { zh: '三线表（booktabs：\\toprule / \\midrule / \\bottomrule）', en: 'Three-line booktabs (\\toprule / \\midrule / \\bottomrule)' },
  'smartTable.style.grid': { zh: '网格线', en: 'Grid' },
  'smartTable.style.gridTitle': { zh: '网格线（\\hline 与竖线）', en: 'Grid with \\hline rules and vertical bars' },
  'smartTable.styleToken.booktabs': { zh: 'booktabs', en: 'booktabs' },
  'smartTable.styleToken.grid': { zh: 'grid', en: 'grid' },
  'smartTable.placementLabel': { zh: '位置', en: 'Placement' },
  'smartTable.placementAria': { zh: '排版位置', en: 'Table placement' },
  'smartTable.placement.table': { zh: '单栏', en: 'Single-column' },
  'smartTable.placement.tableTitle': { zh: '单栏 table 环境', en: 'Single-column table environment' },
  'smartTable.placement.tableStar': { zh: '双栏', en: 'Double-column' },
  'smartTable.placement.tableStarTitle': { zh: '双栏 table* 环境（跨栏）', en: 'Double-column table* environment (full width)' },
  'smartTable.env.table': { zh: 'table', en: 'table' },
  'smartTable.env.tableStar': { zh: 'table*', en: 'table*' },
  'smartTable.generate': { zh: '生成 LaTeX', en: 'Generate LaTeX' },
  'smartTable.generateTitle': { zh: '聚焦并高亮下方的 LaTeX 源码', en: 'Focus and highlight the generated LaTeX source' },
  'smartTable.copy': { zh: '复制 LaTeX', en: 'Copy LaTeX' },
  'smartTable.copyShort': { zh: '复制', en: 'Copy' },
  'smartTable.copied': { zh: '已复制', en: 'Copied' },
  'smartTable.copyAria': { zh: '复制 LaTeX 源码', en: 'Copy LaTeX source' },
  'smartTable.insert': { zh: '插入到 main.tex', en: 'Insert into main.tex' },
  'smartTable.insertTitle': { zh: '用当前 LaTeX 替换 main.tex 中的表格标记块', en: 'Replace the EasyTex table block in main.tex with the current LaTeX' },
  'smartTable.insertNeedsColumn': { zh: '请先添加至少一列', en: 'Add at least one column first' },

  /* Metadata fields */
  'smartTable.captionLabel': { zh: '表格标题', en: 'Caption' },
  'smartTable.captionPlaceholder': { zh: '输入表格标题（写入 \\caption）', en: 'Enter the table caption (written to \\caption)' },
  'smartTable.captionHint': { zh: '自动转义 LaTeX 特殊字符', en: 'LaTeX specials are escaped automatically' },
  'smartTable.labelLabel': { zh: '引用标签', en: 'Label' },
  'smartTable.labelPlaceholder': { zh: '例如 tab:main-results', en: 'e.g. tab:main-results' },
  'smartTable.labelHint': { zh: '留空则不生成 \\label', en: 'Leave empty to omit \\label' },

  /* Grid editor */
  'smartTable.grid.title': { zh: '表格编辑', en: 'Table editor' },
  'smartTable.grid.hint': { zh: '编辑单元格、列名与指标方向', en: 'Edit cells, column labels and metric directions' },
  'smartTable.grid.aria': { zh: '表格网格编辑器', en: 'Table grid editor' },
  'smartTable.grid.labelColumn': { zh: '标签列', en: 'Label column' },
  'smartTable.grid.labelColumnTag': {
    zh: '第一列为方法 / 标签列：不参与最优标注，不设置优化方向，也不可删除。',
    en: 'First column is the method/label column: never highlighted, no direction, cannot be deleted.',
  },
  'smartTable.grid.labelColumnAria': { zh: '标签列（方法列）的列名', en: 'Label column title' },
  'smartTable.grid.labelColumnPlaceholder': { zh: '方法 / 标签', en: 'Method / label' },
  'smartTable.grid.columnLabelAria': { zh: '第 {n} 列的列名', en: 'Label for column {n}' },
  'smartTable.grid.columnLabelPlaceholder': { zh: '指标名称', en: 'Metric label' },
  'smartTable.grid.columnN': { zh: '第 {n} 列', en: 'Column {n}' },
  'smartTable.grid.rowN': { zh: '第 {n} 行', en: 'Row {n}' },
  'smartTable.grid.cellAria': { zh: '{column}，{row}', en: '{column}, {row}' },
  'smartTable.grid.directionAria': { zh: '{column} 的优化方向', en: 'Optimization direction for {column}' },
  'smartTable.grid.firstColumnLocked': { zh: '标签列不设置优化方向', en: 'The label column has no optimization direction' },
  'smartTable.grid.deleteColumnAria': { zh: '删除列 {column}', en: 'Delete column {column}' },
  'smartTable.grid.deleteColumnTitle': { zh: '删除此列', en: 'Delete this column' },
  'smartTable.grid.keepOneMetric': { zh: '至少保留一个指标列', en: 'Keep at least one metric column' },
  'smartTable.grid.cannotDeleteLabel': { zh: '标签列不可删除', en: 'The label column cannot be deleted' },
  'smartTable.grid.deleteRowAria': { zh: '删除行 {row}', en: 'Delete row {row}' },
  'smartTable.grid.deleteRowTitle': { zh: '删除此行', en: 'Delete this row' },
  'smartTable.grid.keepOneRow': { zh: '至少保留一行', en: 'Keep at least one row' },
  'smartTable.grid.emptyTitle': { zh: '尚无列', en: 'No columns yet' },
  'smartTable.grid.emptyDesc': {
    zh: '添加一列开始编辑；第一列会作为方法 / 标签列，其余列作为指标列参与最优标注。',
    en: 'Add a column to start editing. The first column becomes the method/label column; the rest are ranked metrics.',
  },
  'smartTable.grid.emptyRows': { zh: '暂无数据行，点击“添加行”开始填写。', en: 'No rows yet — use Add Row to start entering data.' },
  'smartTable.grid.footerHint': {
    zh: '最优 / 次优按数值与指标方向自动计算；标签列不参与标注，—、N/A 等非数值会被忽略。',
    en: 'Best and second-best are computed from numeric values and metric direction. The label column is never highlighted; non-numeric cells such as — or N/A are ignored.',
  },

  /* Directions */
  'smartTable.direction.higher': { zh: '越高越好', en: 'Higher is better' },
  'smartTable.direction.lower': { zh: '越低越好', en: 'Lower is better' },
  'smartTable.direction.none': { zh: '无方向', en: 'None' },

  /* Legend */
  'smartTable.legend.best': { zh: '最优', en: 'Best' },
  'smartTable.legend.second': { zh: '次优', en: 'Second best' },
  'smartTable.legend.off': { zh: '自动加粗已关闭，不标注最优与次优', en: 'Auto-bold is off — no cells are highlighted' },
  'smartTable.legend.secondOff': { zh: '次优下划线已关闭', en: 'Second-best underline is off' },
  'smartTable.legend.hint': { zh: '按指标方向与数值自动计算，标签列不参与', en: 'Computed from metric direction and numeric values; label column excluded' },

  /* Preview */
  'smartTable.preview.title': { zh: '渲染预览', en: 'Rendered preview' },
  'smartTable.preview.aria': { zh: '表格渲染预览', en: 'Rendered table preview' },
  'smartTable.preview.demoBadge': { zh: '演示渲染', en: 'Demo render' },
  'smartTable.preview.demoHint': { zh: '模拟纸张排版效果，并非真实编译结果', en: 'Simulated paper typesetting — not a real compile' },
  'smartTable.preview.empty': { zh: '暂无可渲染的表格内容', en: 'Nothing to render yet' },
  'smartTable.preview.legendAria': { zh: '高亮图例', en: 'Highlight legend' },
  'smartTable.preview.labelAria': { zh: 'LaTeX 引用标签', en: 'LaTeX label' },

  /* LaTeX code panel */
  'smartTable.code.title': { zh: 'LaTeX 源码', en: 'LaTeX source' },
  'smartTable.code.live': { zh: '实时同步', en: 'Live' },
  'smartTable.code.meta': { zh: '{lines} 行 · {chars} 字符', en: '{lines} lines · {chars} chars' },
  'smartTable.code.aria': { zh: '已生成的 LaTeX 源码', en: 'Generated LaTeX source' },
  'smartTable.code.copyAria': { zh: '复制 LaTeX 源码', en: 'Copy LaTeX source' },
  'smartTable.code.targetHint': {
    zh: '目标文件 main.tex：插入会替换 % >>> EasyTex table:… 与 % <<< EasyTex table:… 标记之间的表格块。',
    en: 'Target file: main.tex. Insert replaces the block between the % >>> EasyTex table:… and % <<< EasyTex table:… markers.',
  },

  /* Missing table */
  'smartTable.missing.title': { zh: '未找到表格', en: 'Table not found' },
  'smartTable.missing.desc': { zh: '该表格可能已被删除，或不属于当前项目。请从侧栏的智能表格列表重新打开。', en: 'This table may have been deleted or does not belong to the current project. Reopen it from the Smart tables list in the sidebar.' },
  'smartTable.missing.openMain': { zh: '打开 main.tex', en: 'Open main.tex' },
  'smartTable.missing.idLabel': { zh: '表格 ID：{id}', en: 'Table ID: {id}' },

  /* Toasts */
  'smartTable.toast.generated': { zh: '已生成 LaTeX', en: 'LaTeX generated' },
  'smartTable.toast.generatedDesc': { zh: '下方源码已是最新，可复制或插入到 main.tex。', en: 'The source below is up to date; copy it or insert it into main.tex.' },
  'smartTable.toast.copied': { zh: '已复制 LaTeX', en: 'LaTeX copied' },
  'smartTable.toast.copiedDesc': { zh: 'LaTeX 源码已复制到剪贴板。', en: 'The LaTeX source was copied to the clipboard.' },
  'smartTable.toast.copyFailed': { zh: '复制失败', en: 'Copy failed' },
  'smartTable.toast.copyFailedDesc': { zh: '浏览器拒绝了剪贴板访问，请手动选中代码复制。', en: 'Clipboard access was denied; select the code and copy it manually.' },
  'smartTable.toast.inserted': { zh: '已插入到 main.tex', en: 'Inserted into main.tex' },
  'smartTable.toast.insertedDesc': { zh: 'main.tex 中的表格标记块已更新，并已在编辑器中打开。', en: 'The EasyTex table block in main.tex was updated and opened in the editor.' },
  'smartTable.toast.insertFailed': { zh: '插入失败', en: 'Could not insert into main.tex' },
  'smartTable.toast.insertFailedDesc': { zh: '当前项目中未找到可用的 main.tex 文档。', en: 'No main.tex document was found in this project.' },

  /* Keyboard shortcuts */
  'smartTable.shortcuts.aria': { zh: '键盘快捷键', en: 'Keyboard shortcuts' },
  'smartTable.shortcuts.undo': { zh: '撤销', en: 'Undo' },
  'smartTable.shortcuts.redo': { zh: '重做', en: 'Redo' },
  'smartTable.key.ctrl': { zh: 'Ctrl', en: 'Ctrl' },
  'smartTable.key.shift': { zh: 'Shift', en: 'Shift' },
  'smartTable.key.z': { zh: 'Z', en: 'Z' },
};
