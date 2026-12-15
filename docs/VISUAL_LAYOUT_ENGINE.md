# EasyTex V0.3 — Visual LaTeX Engine

本文件是 EasyTex V0.3 可视排版引擎的专项架构与验证说明：论文对象模型、对象↔真实 PDF 映射、PDF 交互编辑模式、图表属性检查器、拖拽与 LayoutIntent、局部源码补丁事务、试编译与真实排版验证、既有标准 LaTeX 表格的 Smart Table 双向编辑，以及开发前质量检查与已知边界。用户向说明见 [README](../README.md)，V0.2 系统架构见 [ARCHITECTURE.md](ARCHITECTURE.md)。

> 核心原则：**真实 PDF 几何 + 真实编译诊断共同判断**；拖动/属性修改只表达排版意图并通过局部源码补丁实现；不修改模板、不添加 [H]/强制分页/页边距/宏包；无法可靠解析或映射时降级为只读、手动选择或明确“无法可靠验证”，不猜测、不伪造。

## 1. 数据流总览

~~~text
LaTeX source files (project FS, fingerprint F)
        │  parsePaperDocument()  [shared/paperObjects.ts, latex-utensils AST + exact ranges]
        ▼
PaperDocumentModel (POM: floats, sections, paragraphs, equations, captions, labels, refs, template)
        │
        ├── buildLayoutPatches()  [shared/layoutPatches.ts]
        │       LayoutIntent / inspector draft ──► minimal SourcePatch[] (no writes!)
        │
        └── objectMapping [server/objectMapping.ts]
                POM + real PDF (pdfjs-dist: text/images/forms/rules) + SyncTeX view batch
                ──► DocumentObjectMap { model, template, layout, objects[geometry+confidence], anchors }
                        │ GET /api/visual/projects/:id/map?jobId=… (bound to jobId + fingerprint F)
                        ▼
RealPdfPreview layout edit mode (overlays, hover, select, drag zones) + Inspector
        │  valid drop / "试编译" ──► LayoutIntent + patches
        ▼
POST /api/visual/trial (SSE, isolated candidate copy; project sources + official PDF untouched)
        │  candidate compile: SyncTeX forced on; real logs streamed; candidate PDF under visual/candidates
        ▼
Candidate map + validateLayoutCandidate()  [server/layoutValidation.ts]
        │  real geometry before/after + diagnostics + page count + other floats + template rules
        ▼
TrialResult { candidatePdfUrl, candidateMap, validation{status,checks,before,after,…}, patches }
        │  user reviews candidate PDF, validation checks, source diff
        ├── 取消/放弃 → discard candidate; official PDF/source unchanged
        └── 应用修改 → POST /api/visual/apply
                validates base fingerprint + patch ranges; atomic write; transaction journal
                if candidateFingerprint === new source fingerprint & candidate compiled OK:
                    promote candidate artifacts to official job + latest (no recompile)
                else: official PDF marked stale; user recompiles
        undo/redo: POST /api/visual/undo|redo (inverse source restore; latest/stale recomputed)
~~~

## 2. 论文对象模型（Paper Object Model）

实现：<code>shared/paperObjects.ts</code>（基于 <code>latex-utensils</code> 的 AST + 精确 source location；不使用简单正则重写复杂 LaTeX），模板解析：<code>shared/templateProfile.ts</code>。

### 2.1 解析范围

<code>parsePaperDocument({projectId, mainFile, fingerprint, files})</code> 是同步纯函数：

- 从 main 文件递归解析 <code>\\input{…}</code> / <code>\\include{…}</code>（仅项目内文件；注释中的 include 忽略；未解析引用进入 <code>includes</code>/warnings）；对象与范围保留在各自源文件中的 0-based offset 与 1-based line/column。
- 注释、转义（<code>100\\%</code>、<code>\\{…\\}</code>）、嵌套环境、花括号、数学、自定义命令/环境均交给真实解析器；若某文件解析失败，记录 warning 并安全降级该文件（不猜测对象/范围），不会破坏源码。
- 注释或 verbatim 中的伪 <code>\\begin{figure}</code> 不会成为对象。

### 2.2 对象与字段

| 对象 | 支持范围 | 关键字段 |
| --- | --- | --- |
| Figure / Figure* | figure 环境（figure / figure*） | id、projectId、type、file、range（精确起止）、sourceVersion、raw、envName、columns（single/double）、placement（可选参数）、caption（raw/text/plain/range）、label、centering、widthExpression（includegraphics 的 width 表达式 + range）、image path/options、ordinal、confidence、capabilities、warnings |
| Table / Table* | table 环境 + 首个 tabular | 同上 + tabular 摘要（colSpec、rowCount/cellCount、complex + reasons、range） |
| Section / Subsection | \section / \subsection / \subsubsection（level 1/2/3） | id、title、titleRange、parentId、ordinal、range |
| Paragraph | 正文顶层文本块（parbreak 分隔；排除节标题、浮动体、公式、列表等结构） | id、range、startLine/endLine、preview、sectionId |
| Equation | equation/align/gather 等数学环境、$$…$$ / \[…\] | envName、range、label、raw |
| Caption / Label / Reference | \caption、\label、\ref/\eqref/\autoref/\cref/\pageref/\cite 等（独立 POM 数组 + 父对象引用） | id、parentId、range、raw、caption text/plain 或 label/ref key |

**对象 ID（确定性）**：优先 label，例如 <code>fig:label:fig:single</code>、<code>tab:label:tab:standard</code>；缺少 label 时使用 <code>fig:file:&lt;path&gt;#&lt;ordinal&gt;</code> / <code>tab:file:&lt;path&gt;#&lt;ordinal&gt;</code>；重复 label 用 ordinal 消歧并降置信度；caption/table 无 label 时保持可解析但降低 confidence。属性编辑（宽度/位置/题注/居中/单双栏）不改变 ID；移动对象在带 label 时保持 ID（无 label 时回退到 caption/ordinal 匹配，歧义时验证标记 unverifiable）。

**capabilities**：move、placement、columns、width（仅单一 includegraphics 且宽度表达式可安全改写）、caption、centering、table-data、source-only（复杂对象/表格等）。

### 2.3 模板画像（eastex-template.md）

项目根目录可选文件 <code>eastex-template.md</code>（受支持的文本文件，计入源码 fingerprint，不参与编译；支持 fenced JSON 或原始 JSON）：

~~~json
{
  "name": "Restricted Conference Template (top-only, no starred floats)",
  "allowedPlacements": ["t"],
  "allowPlacementChange": true,
  "allowStar": false,
  "allowAnchorMove": true,
  "allowCenteringChange": false,
  "allowWidthChange": false,
  "allowTableEdit": true,
  "notes": ["Only top-placed floats [t] are permitted.", "..."]
}
~~~

默认画像（无文件时）：允许标准 placement 组合（t,b,h,p,htbp,ht,hb,tb,!t,!b,!htbp,!ht,!tb,tbp；从不允许 H）、允许 starred 环境/移动/宽度/居中/表格编辑；notes 明确“LaTeX 浮动体可能移动、EasyTex 不生成 [H]/强制分页、只修改选中对象”。模板约束同时由浏览器端（zone/禁用控件/violations）与服务端（prepareTrial 返回 400 template-violation；validation 检查 template）强制执行。**本阶段只支持此显式画像文件，不自动猜测期刊/会议 class 的规则**。

## 3. 对象 → 真实 PDF 映射

实现：<code>server/pdfGeometry.ts</code> + <code>server/objectMapping.ts</code>。技术可行性验证表明：SyncTeX 的浮动体 box 对图像/表格并不可靠（graphics 可能报告自然尺寸、表格 end 记录 H 过大），因此 SyncTeX 只用于**页码、锚点与表格行基线提示**；最终矩形来自真实 PDF 几何。

### 3.1 真实几何来源

- **PDF.js（pdfjs-dist legacy Node）**：页面尺寸、文本运行（str、fontName、坐标，统一转换为 PDF 左上原点）、光栅图像 paint 的 CTM 包围盒、嵌入 PDF/矢量图 Form XObject 的 BBox × CTM（过滤被外层包含的内部 form）、表格/矢量水平线 rules。
- **文本/题注匹配**：把 POM caption 转成 plain text，对 PDF 文本运行做规范化（空白/连字符/数学符号近似）匹配，组合换行得到 captionRect。
- **列布局检测**：根据文本 x 分布/页面宽度推断一栏/两栏、文本区、栏宽与 gutter（GeoAnchor pdflatex: textLeft 51.84, textRight 560.17, columnWidth 249.19, gutter 9.96）。
- **SyncTeX 批量 view**：每个浮动体查询 env begin、caption、label、includegraphics、tabular 行、env end 等行；每个 section/paragraph 起始行查询锚点；并发批量执行，不做逐条反向验证以控制耗时（GeoAnchor 冷映射 ~2.2–2.6s，fixtures ~0.5–1.4s）。

### 3.2 映射算法（启发式 + 置信度）

- **Figure**：确定页码（SyncTeX 提示 + caption 所在页投票）→ 收集该页光栅/Form 图簇 → 用 caption 文本匹配 + SyncTeX 锚点距离 + 图像簇与 caption 的垂直邻接关系配对；bodyRect = 图簇包围盒；fullRect = body ∪ caption；captionRect 单独记录。若图像过窄/多图/多候选，标记 ambiguous 并降低分数。矢量/TikZ 等非图像/Form 图形可能无 bodyRect → 降级/未映射。
- **Table**：定位 caption（或无 caption 时用 SyncTeX 行 + 文本行聚类）→ 用 SyncTeX 行基线 + 文本行聚类 + booktabs/hline rules 求表格主体，caption 行宽/栏宽用于 full rect 与列判断；bodyRect 可能窄于题注（表格内容居中）而 fullRect 取并集。无 caption 表格通过行基线聚类映射但降低置信度。
- **Column**：来自 env 单双栏 + 实测宽度/栏区间（column 为测量结果；sourceColumns 为源码请求，用于验证是否一致）。
- **Anchors**：section/subsection/paragraph 起始行经 SyncTeX view 取页码与 top-left 坐标（跳过浮动体内段落）；用于拖拽目标区带与验证“目标段落/章节附近”。
- **置信度**：score ≥ 0.85 → high，≥ 0.55 → medium，其余 low；ambiguous 时分数上限 0.82；方法：image+caption+sync、form+caption+sync、table+sync、caption+sync、sync-only、manual。mapped:false 对象仍出现在 map.objects 中，但不绘制 PDF 覆盖层，只能手动从对象列表选择。
- **缓存与绑定**：DocumentObjectMap 绑定 projectId + jobId + fingerprint + model.fingerprint，缓存为 job 目录下 map.json（PDF/SyncTeX 更新则失效；promotion 时更新 jobId/fingerprint 并复用）。<code>GET /api/visual/projects/:id/map?jobId=…</code> 仅允许当前 official latest job 且当前源码 fingerprint 与 build fingerprint 相同；否则 409 stale-build，缺少 SyncTeX → 409 synctex-required。
- **手动选择**：映射不可靠或 mapped:false 的对象只能从对象列表显式选择，UI 显示“映射不可靠，已手动选择源对象；不会自动修改其他对象”；PDF 低/歧义对象不自动选中（点击提示手动选择）。不会把编辑作用到猜测对象上。

### 3.3 真实定位验证证据

| 夹具 | 对象 | 真实 PDF 几何（top-left pts） | 说明 |
| --- | --- | --- | --- |
| fig-single | fig:single | full 468×147.6 @p1；body 196.6×110.6（=0.42×468.01 image paint） | caption 468×24.4；high |
| twocol-floats | fig:wide / tab:wide / fig:single / tab:single | p2：wide 467×199（col double, wr .919）；table* 420.8×71.8；single fig 249.2×154.4（wr .49）；table 249.2×71.8 | 两栏检测与单/双栏几何与 PDF 文本/图像一致 |
| cross-page | fig:crosspage p1；tab:crosspage p2 | table full 249.2×71.8 @ y=668（页底） | 源码位置 ≠ 实际页；映射绑定真实页 |
| dup-missing | 两个相同 caption 无 label 图 | 图1 medium/ambiguous；图2 low/ambiguous；captionless table medium | 不猜测高置信度 |
| complex-custom | fig:complex | body 210.6×118.5（自定义 \figwidth 宏），caption 421.8 | 注释/自定义环境不干扰 |
| tables | standard / wide / complex | p1 249.2×95.7 single；p2 431.4×71.8 double；p2 249.2×71.8 | 标准表格可定位 |
| restricted-template | fig/table | p2 359.2×155.1；324.1×66.8 | 模板画像解析 |
| GeoAnchor (pdflatex 4p) | fig:overview / tab:main-results / fig:qualitative | p3 form 508.3×232.9；p4 table 508.3×107.9；p4 form 508.3×209 | high，43 anchors，~2.2s |

（完整数值由 tests/pdfMapping.test.ts 与 tests/visual-layout.test.ts 断言；见 §12。）

## 4. PDF 交互编辑模式与 UI

实现：<code>RealPdfPreview.tsx</code> + <code>layoutOverlay.css</code>、<code>PreviewPane.tsx</code>、<code>EditorWorkspace.tsx</code>、<code>useVisualLayout.ts</code>、<code>src/modules/editor/visual/*</code>（Inspector、TrialPanel、DiffModal、ConflictModal、ObjectPicker）、<code>SourceEditor.tsx</code>。

### 4.1 三种交互模式（互斥）

- **浏览（browse）**：默认。文本选择/复制、搜索、缩放、翻页、下载、Ctrl/Cmd+点击反向 SyncTeX；不改变 V0.2 行为。
- **定位（sync）**：点击 PDF 文本即反向 SyncTeX；Ctrl/Cmd+点击仍可用；文本选择仍可用（拖拽/双击不触发同步）。
- **排版编辑（layout）**：文本层 pointer-events:none；对象 hover/select/drag；反向 SyncTeX 与文本选择禁用；搜索/缩放/翻页/下载仍可用。Esc：有拖拽 → 取消拖拽；有选中 → 清除选中；无选中 → 退出排版模式。输入框/检查器/Monaco/对话框中的 Esc 不吞掉。
- 模式按钮在 PDF 头部：pdf-mode-browse、pdf-sync-toggle（保留 V0.2 testid，定位模式）、pdf-layout-toggle（含 pdf-mode-edit）；工具栏 editor-layout-edit 也可进入/退出。切换模式不会相互触发。
- 响应式：当 PDF 面板较窄（容器 ≤560px）时，模式按钮退化为图标（保留 title / aria-label 与 data-testid），以保持工具栏单行、避免挤压 PDF 视口高度；编辑器工具栏在窄容器隐藏次要按钮文字（tooltip/aria 保留）。宽面板（如最大化 PDF 或收起侧栏）保留完整文字。该调整同时修复了 V0.3 初期因工具栏换行导致 PDF 视口变小、V0.2 反向 SyncTeX 点击被底部提示条遮挡的回归（已由 V0.2 E2E 66 项复测）。

### 4.2 对象覆盖层与拖拽

- 每页覆盖层 pdf-layout-layer：按有效缩放（缩放 × fit × userUnit）对齐页面；对象 pdf-object（data-object-id、type、number、label、confidence、selected 等）；高/中置信 solid，低/歧义 dashed warn；显示标签（如 “Figure 1 · fig:overview” + 高/中/低）与悬停 tooltip（类型/编号/label/置信度/页/栏/placement/method/源位置/警告）；未映射对象不绘制。
- **拖拽**：按住对象移动 >6px 出现半透明 ghost（对象副本 + 目标/栏位说明 + “release to express intent; LaTeX floats may still move; [H]/forced breaks never added”）；显示候选区：页顶/页底带（文本区 18%）、单栏左/右区、双栏中央/跨栏区、锚点带（章节/段落锚点）；模板不允许时显示斜线“不可放置”（allowStar=false 阻止 double；placement 不允许阻止 top/bottom；allowAnchorMove=false 阻止锚点与中间栏移动）。在不可放置区松手**不会调用** onLayoutDrop（仅提示/可选 onLayoutBlocked）；页面外松手也不触发。落点转换为 PdfLayoutDrop（PDF 左上点坐标、目标页、column、target{kind,page,anchor,column}、zoneLabel）。
- 目标解析：页顶/页底 → 取该页首个/末个锚点（before/after）；中部 → 最近锚点（24pt 内或最近上方），无锚点时按垂直半区回退；column 由落点 x 判定（双栏：中线带 → double，左/右 → single；单栏：single）。页顶/页底 intent 由客户端设置 placement t/b；锚点移动保留当前 placement（除非用户显式修改）。
- 限制：多页浮动体仅绘制主矩形；无拖拽边缘自动滚动；锚点带标签密集时可能重叠；页面旋转按 0 处理；目标页无 section/paragraph 锚点时，页顶/页底拖拽只修改 placement（`buildLayoutPatches` 发出明确 warning，validation 仍以真实页/位置检查），不会跨页移动源码；锚点移动需页面存在已映射锚点（如 float-only 页无法作为锚点目标）。

### 4.3 图表属性检查器（Layout Inspector）

按需出现（仅排版模式/选中对象时），关闭即释放编辑空间；支持最大化 PDF/源码、快速隐藏项目侧栏/AI 面板（editor-maximize-pdf/source/restore、editor-hide-sidebar/ai）。

| 对象 | 可编辑/展示属性 |
| --- | --- |
| Figure | 图片路径（只读）、题注（raw LaTeX 可编辑）、Label（展示 + 源定位）、宽度表达式（输入 + 常用预设；单一 includegraphics 且模板允许时可编辑）、单栏/双栏（figure ↔ figure*；模板禁止 star 时禁用）、居中（\centering 开关）、浮动位置（按模板允许的 placement 选项）、当前真实排版结果（页、rect/body 尺寸、栏、置信度、method）、源码定位、对象列表（全部 POM 对象，含未映射/低置信度手动选择） |
| Table | 题注、Label、单栏/双栏、居中、浮动位置、实际渲染宽度/栏宽/超栏提示、打开智能表格（源表格编辑器）、源码定位 |

- 修改属性只更新 draft，不写源码；点击“试编译”(layout-trial) 后走 trial 流程；若模板违规/无变化会明确提示。属性 draft 与重编译/切换项目/源码版本失配时会被清理或标记。
- 对象选择 → 打开对应文件、Monaco 精确范围高亮（.ed-layout-range）并滚动；退出选择清除高亮。
- 低置信度/未映射选中显示 manual warning；不自动修改其他对象。

### 4.4 试编译、候选 PDF、Diff 与确认

- 试编译面板 layout-trial-panel：实时日志、阶段/状态、取消按钮（layout-trial-cancel，调用 POST /api/visual/cancel）；候选 PDF 在查看器中原位替换官方 PDF 显示（pdf-candidate-badge、data-pdf-kind="candidate"、候选横幅 layout-candidate-banner，保留页/缩放/相对滚动位置），并可叠加候选 map 覆盖层；官方 PDF 文件与 latest 在应用前始终不变。
- 候选完成后显示：validation 状态与逐项检查、before/after 几何、页数变化、新增错误/警告/Overfull/未定义引用、其他对象移动、模板违规与说明；源码 Diff（layout-diff-modal/layout-diff-content，jsdiff 统一 diff，按文件显示增删；只展示实际修改范围）。
- 操作：**应用修改**（layout-apply）：仅当候选编译成功且非 compile-failed 时可用；partial/unsatisfied/unverifiable 会先显示警告并要求二次确认（layout-apply-confirm）；compile-failed 时禁用。**放弃/取消**（layout-discard）：取消运行中 trial、丢弃候选、恢复官方 PDF，源码不变。**重试**（layout-retry）。冲突弹窗（layout-conflict-modal）显示指纹/原因，绝不静默覆盖。
- 候选与官方状态区分：官方徽标（既有）、候选徽标/横幅、过期徽标/横幅；状态栏 data-source、data-stale 保持 V0.2 语义。
- 撤销/重做：应用后显示“已应用，待重新编译/已复用候选 PDF”状态条；layout-undo/layout-redo 调用服务端事务；撤销后若源码与任何 official job 指纹匹配则 stale=false，否则 stale=true 并禁用/清除排版映射直到重新编译。源码变更使 map 失效时，排版模式显示“请重新编译/重新映射”，不允许对过期 PDF 应用可视化修改。

## 5. LayoutIntent 与局部源码补丁

### 5.1 LayoutIntent

<code>shared/visualContracts.ts</code> 定义 LayoutIntent：projectId、objectId、objectType、baseJobId、baseFingerprint、target{kind: keep|page-top|page-bottom|paragraph|section, page?, anchor?{kind,id,file,line,position: before|after}, column?}、layout(preserve|single|double)、placement(null|''|token 串)、widthExpression(null|expr)、caption(null|raw)、centering(null|bool)、reason。summarizeIntent 生成 UI 摘要。

### 5.2 补丁生成（shared/layoutPatches.ts）

<code>buildLayoutPatches({model, files, objectId, intent}) → {patches, summary, intentSummary, violations, warnings, noop}</code>：

- **属性修改（最小局部 patch）**：仅替换相关 token/range：begin/end 环境名（figure↔figure*、table↔table*）；placement 可选参数（替换/插入/删除）；figure 的 includegraphics width 选项/值（无选项时插入；仅单一 includegraphics 可编辑，否则 violation）；caption 主参数内容（保留可选短题注；允许 raw LaTeX，校验花括号平衡/无换行失控）；centering 插入/移除（\centering 行）。不重写整个环境或文件；未涉及文本逐字节不变（测试验证）。
- **移动**：删除原浮动体环境（安全时连同尾随空行）并在目标锚点（before/after 的原始 offset；支持同文件与跨文件多文件补丁）插入“原 raw + 上述局部修改”的浮动体文本；锚点落入对象范围 → violation；保留合理空行；跨文件时只改两个涉及文件；不移动其他对象、不改 label、不重排正文。无锚点的 page-top/page-bottom 只修改 placement 并给 warning。
- **模板/安全约束**：H 永远拒绝；未知/不允许 placement、allowStar=false 的 double、allowWidthChange=false、allowCenteringChange=false、allowAnchorMove=false 的移动、多 includegraphics 宽度修改、不平衡题注/宽度表达式 → violations（无 patches）。不产生 \clearpage、\newpage、页边距、模板类或宏包修改。
- **noop**：无实际改变 → patches=[]，noop=true。
- 客户端 dry-run 并在 trial/apply 前使用；服务端 apply 时再次按原始文件范围与原文本校验。

## 6. SourcePatchService 与事务

实现：<code>server/sourcePatches.ts</code>、<code>server/visualStore.ts</code>、<code>/api/visual/apply|undo|redo</code>、<code>src/services/visualService.ts</code>、<code>useVisualLayout.ts</code>。

- **补丁模型**：SourcePatch {file, start, end, originalText, newText, reason, objectId?}，坐标基于原文件。校验：路径合法且为文本文件；范围在文件内；不重叠；originalText 与当前文件逐字符一致；base fingerprint 与当前源码一致；补丁数/大小上限。
- **原子应用**：全部校验通过后，先在项目内写临时文件，再逐个 rename；失败时回滚已替换文件并清理临时文件；绝不部分写入。只允许修改已存在的受支持文本文件；不创建/删除文件。
- **事务日志**：<code>.eastex/visual/transactions/&lt;projectId&gt;.json</code> 保存最近 20 个事务（before/after 内容、patches、指纹、intent/tableEdit、candidateId、promotedJobId）；新 apply 清空 redo 栈。
- **撤销/重做**：要求当前 fingerprint 与 after/base 指纹匹配且逐文件内容匹配；否则 409 undo-conflict（不会覆盖更新的编辑）；反向/正向写回后重算 fingerprint；返回更新后的 latest/stale（undo 可回到与旧 official PDF 匹配的指纹使 stale=false；redo 可回到 promoted job 指纹同样恢复匹配）。
- **冲突处理**：409 错误码：base-fingerprint-mismatch、base-text-mismatch、overlap、invalid-range、file-missing、stale-base、undo-conflict、nothing-to-undo/redo、template-violation、unknown-object、official-compile-running、trial-running。错误返回 details（当前/期望指纹、冲突文件等），前端弹冲突提示并刷新/重新映射，**不静默覆盖用户内容**。
- **应用时复用候选产物**：仅当 candidate 的 candidateFingerprint === 应用后实际源码 fingerprint（且 candidate 编译成功、base 指纹匹配）时，才把候选 job 移入 official builds、更新 job/build/map/latest（promoted=true，不重新编译）；否则保留旧 official、标记 stale，提示重新编译。验证：twocol 列切换与 tables 编辑应用后 promoted=true 且 latest 指纹/几何对应；undo → stale=true；redo → stale=false 复用同一 promoted job。
- **并发**：official 编译进行中拒绝 trial/apply；trial 进行中再次 trial 409；apply/undo/redo 前取消该项目的运行中 trial；项目级串行；trial 不影响 official latest 或 active job。

## 7. 试编译（Trial）与 LayoutValidationService

### 7.1 候选编译

<code>POST /api/visual/trial</code>（SSE：candidate、log、done）：prepareTrial 校验 project/baseJobId/baseFingerprint 与当前 official latest 及源码一致、SyncTeX 可用、无 official 编译、补丁/对象/模板合法；计算 candidateFingerprint（项目源码 + 补丁快照，与正式 fingerprint 同算法）；在 <code>.eastex/visual/candidates/&lt;projectId&gt;/cand-…/</code> 中复制项目源码、仅对副本应用补丁、强制 SyncTeX 编译（与 official 相同的直连多遍/文献/安全/超时策略；未信任项目 30s 上限）；finishTrial 用候选 work 快照构建 POM/map、提取候选 PDF 文本/字体，再验证。

候选构建不写项目源码、不写 latest/latest-attempt、不参与 official prune；保留最近 4 个候选；<code>POST /api/visual/cancel</code> 可取消运行中 trial；cache 清空/项目删除清理候选。试编译期间用户可继续编辑源码；候选 map 使用候选快照，避免“编译中编辑”造成候选验证错位；apply 时若源码已变则 409。

### 7.2 验证判据（server/layoutValidation.ts）

不是“编译成功即成功”。输入：baseline/candidate map、真实 PDF 文本/文本运行、页数、诊断、intent/tableEdit、模板。检查项：

| 检查 | 判据 |
| --- | --- |
| no-compile-errors | 候选状态 success/warning 且有 PDF；否则 compile-failed（保留诊断/日志） |
| target-compiled | 目标对象在候选 map 中可靠定位（mapped）且置信度可用；仅存在于 POM 但未映射 → **unverifiable**；不存在 → **unsatisfied** |
| column-layout | 期望环境（figure/table vs starred）与实测栏（single/double；单栏文档特判）一致；env 不符 → fail；仅几何不符/未知 → warn/unknown |
| target-page / placement | page-top：在目标页且对象顶部落于文本区顶部 24% 带；page-bottom 类似；锚点：对象页与锚点页一致且距锚点 y ≤ 38% 页高；相邻页/同页偏移 → warn；远页 → fail；placement 参数与请求比较；仅属性修改时报告页面漂移（0→pass，±1→warn，>1→fail） |
| width | 解析 width 表达式（f\linewidth/f\columnwidth/f\textwidth 或 cm/mm/in/pt；行宽按 env 单/双栏取 column/text width），与真实候选 PDF 图像/Form body 宽度比较（7% 容差，≥3pt）；超出可用宽度 3.5% → fail；不可解析表达 → 仅报告实测变化（unknown） |
| caption / centering | 候选 map/源反映修改；centering 读取候选 POM |
| cell-values（表格） | 每个被修改/渲染的单元格纯文本（去 LaTeX 包装/转义）必须出现在候选真实 PDF 文本中；缺失 → fail |
| highlight-styles | 源补丁必须为新的 best/second 单元格包含受管 \textbf/\underline 包装；对应值出现在 PDF；额外尝试 PDF 字体名判断加粗（子集字体名常为 g_d3_f4 等不可判定时诚实注明：样式以最小源码包装 + 真实编译 + PDF 文本存在验证；下划线为矢量线，不做字形检测） |
| undefined-refs | 新增未定义引用/文献 → fail 检查项（归入部分/未满足，不称 satisfied） |
| page-count | 页数不变/减少 pass；增加 warn（+1 或更多） |
| other-floats | 其他已映射图表换页或 y 偏移 >12pt → warn 并列出 |
| overfull | 新增 Overfull box 警告 → warn；目标双栏跨栏过窄等附加提示 |
| template | 任何模板违规 → fail（并列入 templateViolations）；服务端 trial 前已拒绝不合规 intent |

**状态判定**：模板/主检查 fail → unsatisfied；目标未映射/低置信度且无主检查通过 → unverifiable；主检查 unknown 且部分通过 → partial；主检查通过但存在 warn/页面增加/其他对象移动/Overfull/新增警告 → partial；全部通过且目标非低置信度/歧义 → satisfied；候选无法编译/取消/超时 → compile-failed。验证结果包含 before/after 几何（页、rect、body/caption 宽度、栏）、移动对象列表、新增诊断数组；UI 原样展示，不隐藏 partial/unsatisfied 原因。

**已验证的真实判定样例**：twocol figure single→figure* + width 0.62 → 真实 body 315.2pt、full 474.9pt（93.4% text width, double），但页数 2→3 且其他浮动体 y 变化 → **partial**；fig-single width 0.42→0.65 → body 304.2pt（预期 304.2）页数不变 → **satisfied**；tables 编辑 48.6→55.5 + 高亮 → PDF 文本含 55.5、源码含 \textbf{55.5}、complex table 未变 → **satisfied**；cross-page table 拖至 p2 顶部 → 顶部 y=59（textTop 52）、[t] → **satisfied**；非法/过期补丁 → 409 / compile-failed 且源码/官方 PDF 不变。

## 8. 既有标准 LaTeX 表格与 Smart Table 双向编辑

实现：<code>shared/latexTables.ts</code>、<code>SourceTableEditor.tsx</code>、<code>PaperLayoutInspector</code> 的“打开智能表格”、<code>EditorWorkspace</code> 的 trial/apply 集成。

- **解析**：对选中真实 table 对象的 tabular 做结构化解析（latex-utensils + 精确 raw cell ranges），保留规则、列格式、单元格原始文本与 padding。
- **可编辑子集（full）**：table/table* 内单个 tabular；列格式 l/c/r（可含竖线）；\toprule/\midrule/\bottomrule 或 \hline（含混合/无规则）；\\ / \\* / \\[len] 行分隔；转义数据字符；普通文本/数值（含 \%); 受管 \textbf/\underline（任一顺序）；空单元格；行间注释。表头可含数学/箭头（只读表头，用于方向推断）。
- **只读（readonly + reasons）**：\multicolumn/\multirow/\cline/\cmidrule、p{..}/@{}>{}<{}*{}/tabularx X/siunitx 列、rowcolor/cellcolor/makecell、多行单元格、单元格宏命令、嵌套/多个 tabular、未知命令、未转义特殊字符、行列不齐、未闭合行等。只读时仍可做属性编辑（题注/placement/单双栏等）与源码跳转，但数据网格不写入。
- **方向与高亮**：从表头 \uparrow/\downarrow 推断每列 max/min；无数值/无箭头默认 max（数值列）；用户可逐列改 max/min/none；computeHighlights 计算 best（加粗）/second（下划线）；并列规则与缺失值由测试覆盖；表头不参与。
- **最小补丁**：buildSourceTablePatches({model, edits}) 只对值/高亮状态发生变化的单元格生成 patch；渲染受管包装 + 保留 padding；未变单元格、规则、列格式、题注、label、其他表格逐字节不变；highlightEnabled=false 仅移除受管标记（保留用户额外格式）；补丁后重新解析校验，失败回退/告警；TableEditSummary 列出 changedCells/highlightChanges；无变化 → noChanges。
- **交互**：PDF 选中 table → 检查器“打开智能表格” → SourceTableEditor 网格编辑（修改简单单元格、方向、自动高亮开关）→ 生成补丁/试编译 → 候选 PDF + 验证（cell-values、highlight-styles、回归）→ 应用/取消；只读表显示原因与预览；题注/placement 等仍由检查器处理；E2E 与集成测试覆盖。原 EasyTex marker 表格（V0.2 Smart Table 标签页/store PaperTable + 镜像）保持兼容与回归通过；main.tex 标记块仍为权威，镜像继续单向生成；源表编辑器直接对真实源码范围打补丁，不重生成整个表格环境。
- **已知限制**：不支持跨页长表（longtable/tabularx 自动换页）的表格数据编辑；复杂表格只读；不支持 multicolumn/multirow 的编辑；不自动重排表头/列宽；表格数值为示例/用户数据，不声称真实实验数据。

## 9. 开发前质量检查与修复

按 V0.3 要求先审计 V0.2 的 7 个风险点，确认问题并加入回归测试（tests/quality-v03.test.ts、src/lib/fallbackReconcile.test.ts、src/lib/projectTrust.test.ts、E2E 隔离）：

| 检查项 | 发现 | 修复 / 验证 |
| --- | --- | --- |
| 源码与编译产物版本对应 | CompileResult 有 fingerprint/cacheKey，但失败尝试不持久化；映射未绑定 job 指纹 | 新增 latest-attempt 清单 + CompileLatestResponse.attempt/attemptFailed/currentFingerprint；失败/取消/超时后重载仍展示失败诊断与旧 official PDF/stale；map/trial/apply/undo 全部绑定 jobId+fingerprint；集成测试覆盖 |
| 过期 PDF 的 SyncTeX | V0.2 SyncTeX 只按 jobId+源行映射；源码修改后会对旧 PDF 应用新源码位置 | 服务端在 forward/reverse 前校验 job fingerprint 与当前源码；过期返回 ok:false, stale:true, reason:'source-changed'|'unverifiable-build'（不返回位置）；前端 stale 时拒绝 SyncTeX 并提示重新编译；回归测试覆盖 |
| 最后一次成功产物缓存保留 | V0.2 latest 仅存成功；prune 只保护 latest；失败尝试可丢失；cache 命中需在失败后回退源码仍有效 | latest 仍只写成功（官方 PDF 权威），attempt 单独记录；prune 保护 latest.pdf/currentPdf+attempt.currentPdf+活动任务；缓存命中后清除过期 attempt 状态；测试：成功→失败→7 次失败→旧 job/PDF 仍在→回退源码 cache hit 复用原 job |
| 浏览器回退存储与磁盘冲突 | 服务离线时 browser FS 编辑；恢复后 hydration 用磁盘覆盖 store，离线编辑丢失 | fallback session marker；恢复前 reconcile：磁盘未变→迁移浏览器编辑；磁盘已变→保留磁盘并把浏览器版本无损写入 conflicts/browser-<stamp>-<session>/<path>；toast/explorer 提示；不清空未成功项；离线删除/重命名不重放（保守）；单元测试 + 隔离 Playwright 11 项 |
| 已导入项目服务端信任 | 服务端只看客户端 CompileRequest.trust；重新导入不降级 | 服务端 project-meta：GET/POST /api/fs/projects/:id/meta|trust；POST /import 强制 untrusted/imported；compile 以 meta 为权威，客户端只能降级不能升级；前端 hydration/import/confirm 同步 meta；测试覆盖信任矩阵；E2E trust 弹窗+真实编译通过 |
| 智能表格权威关系 | main.tex 标记块权威，tables/*.tex 单向镜像，不参与编译；外部编辑 marker 会同步镜像 | 审计确认 V0.2 设计一致；V0.3 增加源表编辑模式（直接局部补丁）与 legacy store/marker 模式并存；测试覆盖源表最小补丁、只读复杂表、标记表兼容；不引入双权威 |
| E2E 破坏用户数据 | e2e/capture 对 4173 运行并 reset-demo，重写 repo .eastex | scripts/e2e-stack.mjs 独立临时数据目录 + 专用端口(4183/4327，动态回退)，自动启动 preview、验证 runtime/项目写入临时目录、结束后清理并断言 repo .eastex 指纹未变；e2e/capture 默认隔离；E2E_BASE_URL/CAPTURE_BASE_URL 仅显式 legacy。验证：66/66 通过、repo .eastex 指纹前后一致、live preview 未受影响 |

另修复：server/index.ts runtime.json 写入 resolveDataDir()（E2E 隔离所需）；tableEdit 以 label 寻址时服务端归一化到 POM objectId；模板约束服务端预检；验证高亮检查避免把 PDF.js 子集字体名不可判定误报为真实失败；高亮校验正则转义修复。

## 10. 安全与信任边界

沿用 V0.2 边界（回环服务、Origin + 每轮 Token、路径/符号链接校验、大小/超时/并发限制、Shell Escape 强制禁用、工作目录副本、未信任项目确认与 30s 上限），V0.3 新增：

- 试编译/补丁/映射全部经认证本地 API；补丁只能编辑已存在受支持文本文件；路径/范围/重叠/原文本/指纹校验；原子写 + 回滚；不提供任意 shell/文件写入。
- trial 在独立 candidate 目录构建，不修改项目源码/官方产物；候选编译强制 SyncTeX、继承安全 flags；apply 时再次校验基线与候选指纹才复用产物。
- 模板约束服务端预检；不自动生成 [H]/clearpage/模板改写。
- **仍非容器级沙箱**：TeX 以当前 OS 用户运行，可读取该用户可读文件；恶意 LaTeX 仍可能泄露本机文件/消耗资源。只编译信任源码；不要把本地服务暴露公网。模板约束依赖项目内显式 eastex-template.md，不是对真实期刊 class 的完整语义验证；用户需自行核对期刊规范。

## 11. 支持的 LaTeX 环境与模板范围

- **完整可视化编辑流程**：article 类（单栏/双栏）、标准 figure/figure*/table/table*（含 graphicx 的 PNG/PDF 图、booktabs/hline 标准表格、单一 includegraphics 宽度编辑、caption/label/placement/centering/单双栏/页顶/页底/锚点移动）；\input/\include 多文件；可选模板画像。
- **解析/映射但编辑受限**：自定义宽度宏（如 \figwidth）的图（宽度仅源编辑）；caption 含复杂自定义宏（保留 raw 文本编辑）；TikZ/纯矢量图（无图像/Form 几何 → 可能 low/unmapped，手动选择/源码编辑）；无 caption/无 label/重复 caption（歧义→手动选择）；复杂表格（只读预览 + 属性编辑/源码编辑）；多页/长表（映射尽力，编辑限制）。
- **不支持**：任意自定义环境/宏的语义级 WYSIWYG；TikZ 内部节点编辑；算法/代码块/定理环境对象；期刊 class 自动规则推断；长表跨页拆分编辑；表格 multicolumn/multirow 编辑；自由像素坐标定位；模板自动重写/Label 批量重命名；AI/CCFDDL/协作（按计划暂不开发）。

## 12. 工作流与验证（真实编译）

详见测试：tests/visual-layout.test.ts（真实 TeX 工作流 A–F）、tests/pdfMapping.test.ts、shared/paperObjects.test.ts、shared/layoutPatches.test.ts、shared/latexTables.test.ts、tests/quality-v03.test.ts、scripts/e2e-v03.mjs。最终运行记录见 docs/V03_VERIFICATION.md。

- **A 图片编辑**：fig-single 0.42→0.65\linewidth → 单个 patch；trial 真实 PDF 图像体宽 196.56→304.21pt（期望 304.2），validation satisfied；apply 复用候选产物，源码仅宽度表达式改动。
- **B 双栏切换**：twocol-floats fig:single（249.2pt, single）→ figure* + 0.62\linewidth → 候选 full 474.9pt（93.4% text width, double）、body 315.2pt；因页数 +1 与其他浮动体移动 validation=partial；apply/promote，undo→stale、redo→复用。
- **C 拖动**：cross-page tab:crosspage（p2 y=668 页底）→ page-top 意图 + 锚点 before + [t] → 候选真实目标 y=59pt（textTop 52，顶部带内），validation satisfied；源码移动至锚点前且仅 [t]/环境移动；无 [H]/clearpage；restricted-template 的页底/双栏/宽度意图被 layoutPatches 与服务端 400 拒绝。
- **D 智能表格**：tables 标准表 48.6→55.5 + 自动高亮 → 6 个最小单元格 patch；候选 PDF 文本含 55.5；source \textbf{55.5}；complex 表只读且逐字节不变；wide 表箭头方向推断；validation satisfied；promote 后 PDF 同时保留其他表 52.3。
- **E 失败/取消/撤销**：坏补丁 trial error/compile-failed，官方 PDF/源码不变；取消 trial 不改源码/官方；apply→undo（源码恢复、stale=true）→redo（stale=false、promoted job）；外部编辑后 undo/apply/trial/map 均 409 且保留外部编辑。
- **F 过期映射/冲突**：外部编辑后 map=409 stale-build、trial=409 stale-base、apply=409 base-fingerprint-mismatch；外部编辑保留。
- 更多：multifile 子文件对象/补丁/锚点；dup-missing 歧义/低置信度；complex-custom 注释/自定义环境；模板约束；E2E 真实浏览器流程（对象选择/覆盖层/拖拽/候选 PDF/Diff/应用/撤销/表格编辑/模板阻止/手动选择）。

**最终验证结果（2026-12-15）**：`npm test` → 15 个测试文件 / **409 项全部通过**（约 83 s），其中 `tests/visual-layout.test.ts` 12/12、`tests/pdfMapping.test.ts` 22/22、`tests/quality-v03.test.ts` 3/3、`shared/paperObjects.test.ts` 37/37、`shared/layoutPatches.test.ts` 30/30、`shared/latexTables.test.ts` 63/63、`fallbackReconcile` 26/26、`projectTrust` 28/28；真实 TeX 集成共 57 项（含既有 23 项）。`npm run test:e2e`（隔离栈）→ V0.2 66 项 + V0.3 6 套件 / 22 项，具体通过数/耗时/隔离证据见 docs/V03_VERIFICATION.md §4。`npx tsc --noEmit` 0 错误；`npm run build` 通过。E2E 截图见 docs/screenshots/v03-*.png。

## 13. 已实现 / 部分实现 / 未实现 / 无法可靠验证

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| POM（section/subsection/paragraph/figure*/table*/equation/caption/label/reference，多文件，模板画像） | 已实现 | latex-utensils + 精确范围；解析失败安全降级 |
| 真实 PDF 对象几何与置信度/歧义/未映射 | 已实现（启发式，有限制） | 图像/Form/表格/题注/锚点实测；TikZ/无图对象、复杂表格可能 low/unmapped；置信度与 ambiguous 明示 |
| PDF 排版模式、覆盖层、选择、拖拽意图、模式隔离、候选 PDF | 已实现 | 75 项隔离 harness 断言（组件级）+ 真实 GeoAnchor/twocol/cross-page 集成与 E2E；无边缘自动滚动、多页仅主框；无锚点页面页顶/页底拖拽退化为 placement-only（warning，不猜测移动） |
| 图表属性检查器（图/表字段、源码定位、模板约束、手动选择） | 已实现 | 数据来自 map.model/objects；复杂宽度宏仅源编辑 |
| LayoutIntent → 最小局部补丁（属性 + 同/跨文件移动） | 已实现 | 无 [H]/clearpage/模板改写；多 includegraphics/不平衡输入拒绝 |
| SourcePatchService 事务（原子、冲突、undo/redo、候选复用） | 已实现 | 409 冲突语义；undo/redo 指纹校验；候选指纹严格匹配才复用 |
| 试编译 + 真实排版验证（几何/诊断/页数/其他对象/模板/表格值/高亮） | 已实现 | 状态 satisfied/partial/unsatisfied/compile-failed/unverifiable；加粗字体名检查仅尽力而为（子集字体常不可判定，已诚实说明） |
| 标准 LaTeX 表格 ↔ Smart Table（双向、最小补丁、方向/高亮、只读复杂表） | 已实现 | 支持子集见 §8；复杂表只读；不编辑 multicolumn/multirow；不处理 longtable 跨页 |
| 开发前质量修复（SyncTeX 过期、服务端信任、attempt/旧 PDF、fallback 冲突、E2E 隔离、智能表格权威） | 已实现 | 回归测试 + 隔离 E2E 证据 |
| 真实 PDF 位置验证 | 已实现 | 图像 paint/Form BBox 对账、表格行/规则/题注、页/锚点；见 §3.3 与测试 |
| 期刊/会议模板自动规则 | 未实现 | 仅显式 eastex-template.md；不做 class 语义分析 |
| 完整 LaTeX WYSIWYG / 自由像素排版 / Label 批量重命名 / 自动替换自定义宏 | 未实现（按范围暂不开发） | 保持源码完整性优先 |
| 复杂表格可视编辑（multicolumn/multirow/自定义宏） | 未实现（只读降级） | 仅预览 + 属性编辑/源码跳转 |
| 低置信度/未映射对象的自动验证 | 无法可靠验证 | 明确标 unverifiable/low/manual，不猜测；人工确认后仍可编辑源码 |

## 14. 关键 API 与文件索引

新增/扩展 API（均需 Token + 允许 Origin）：GET /api/visual/projects/:id/map?jobId=、POST /api/visual/trial(SSE)、POST /api/visual/cancel、POST /api/visual/apply、POST /api/visual/undo|redo、GET /api/visual/candidates/:projectId/:candidateId/(pdf|log|synctex)、GET /api/fs/projects/:id/meta、POST /api/fs/projects/:id/trust；GET /api/compile/projects/:id/latest 增加 attempt/attemptFailed/currentFingerprint；SyncTeX 结果增加 stale/reason/message/jobFingerprint/currentFingerprint。

| 领域 | 文件 |
| --- | --- |
| 契约 | shared/visualContracts.ts、shared/contracts.ts、shared/templateProfile.ts |
| POM / 补丁 / 表格 | shared/paperObjects.ts、shared/layoutPatches.ts、shared/latexTables.ts |
| 服务端映射 | server/pdfGeometry.ts、server/objectMapping.ts、server/layoutValidation.ts |
| 服务端事务/试编译 | server/sourcePatches.ts、server/visualStore.ts、server/visualService.ts、server/projectMeta.ts、server/compiler.ts、server/jobStore.ts、server/synctex.ts、server/app.ts |
| 前端 UI/控制 | src/modules/editor/RealPdfPreview.tsx、layoutOverlay.css、PreviewPane.tsx、EditorWorkspace.tsx、EditorToolbar.tsx、SourceEditor.tsx、src/modules/editor/visual/*、src/modules/editor/smart-table/SourceTableEditor.tsx、src/lib/visual/*、src/services/visualService.ts、src/i18n/modules/visual.ts |
| 质量修复 | src/lib/fallbackReconcile.ts、src/lib/projectTrust.ts、scripts/e2e-stack.mjs、scripts/e2e.mjs、scripts/capture.mjs、scripts/preview.mjs、scripts/dev.mjs、server/index.ts |
| 测试/夹具 | tests/fixtures/latex/visual/*、tests/pdfMapping.test.ts、tests/visual-layout.test.ts、tests/quality-v03.test.ts、shared/*.test.ts、scripts/e2e-v03.mjs |

*EasyTex V0.3 — 真实 PDF、真实源码、真实编译验证的可视化排版；无法可靠验证时明确说明，不猜测、不伪造。*
