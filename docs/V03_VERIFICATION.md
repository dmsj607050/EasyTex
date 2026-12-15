# EasyTex V0.3 — Verification Report

验证环境：Windows 11 · Node.js 22.17 · TeX Live 2025（XeLaTeX / pdfLaTeX / LuaLaTeX / BibTeX / Biber / SyncTeX）· Microsoft Edge headless（Playwright）· 生产构建 dist/。日期：2026-12-15。
架构与边界说明见 [VISUAL_LAYOUT_ENGINE.md](VISUAL_LAYOUT_ENGINE.md) 与 [ARCHITECTURE.md](ARCHITECTURE.md)；用户向说明见 [README](../README.md)。

> 所有自动化测试均使用隔离临时数据目录；开发用的仓库 .eastex/ 与 4173/4317 preview 未被测试触碰。E2E/capture 的隔离验证结果见 §4。

## 1. 汇总

| 验证 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | npx tsc --noEmit | 通过，0 错误 |
| 全量 Vitest | npm test | **15 个文件 / 409 项全部通过**，最终运行 73.06 s（高负载下约 83 s）（含真实 TeX 集成 57 项：real-compile 23、pdfMapping 22、visual-layout 12） |
| V0.3 真实 TeX 工作流 | tests/visual-layout.test.ts | **12 / 12 通过**（约 69.5 s） |
| 真实 PDF 映射 | tests/pdfMapping.test.ts | **22 / 22 通过**（约 35.8 s） |
| 开发前质量回归 | tests/quality-v03.test.ts | **3 / 3 通过**（约 30.9 s） |
| 单元测试 | POM 37、layoutPatches 30、latexTables 63、fallback 26、trust 28、既有 V0.1/V0.2 单元（diagnostics 37、smart-table latex 68、experiment 21/17、editor 14/8） | 全部通过 |
| 生产构建 | npm run build | 通过（4.39 s）；EditorWorkspace 分包 5.31 MB（gzip 1.39 MB） |
| E2E（隔离） | npm run test:e2e | 见 §4；V0.2 66 项 + V0.3 22 项（6 套件） |
| 截图 | npm run capture | 见 §5；生成 docs/screenshots（含 V0.3 5 张） |

## 2. 真实 TeX 工作流验证（tests/visual-layout.test.ts，12 项）

全部使用真实 pdflatex 编译、真实 PDF 几何/文本提取与隔离本地服务；不 mock 编译/映射/验证。

| 工作流 | 真实结果（关键断言） |
| --- | --- |
| A 图片编辑（fig-single） | 基线图 body 宽 ≈ 0.42×textWidth（真实 image paint）；0.65\linewidth 生成 1 个宽度 patch；试编译候选真实 body ≈ 0.65×textWidth（期望 304.2pt）；validation satisfied；apply 提升复用候选且源码仅宽度变化 |
| B 单栏→双栏（twocol-floats） | 基线单栏图约 249pt；figure* + 0.62\linewidth 后真实 full ≈ 0.93×textWidth、body ≈ 0.62×textWidth；页数 +1 且其他浮动体移动 → validation **partial**（完整报告）；apply/promote；undo→stale、redo→stale=false |
| C 拖拽意图（cross-page） | tab:crosspage 从 p2 页底 → page-top 锚点 before + [t]：候选真实顶部 y 位于顶部带内（textTop 约 52pt）；validation satisfied；源码移动至锚点前且 [t]；无 [H]/clearpage/newpage/页边距/宏包修改；未涉及文本保持不变 |
| C2 受限模板（restricted-template） | allowStar=false/只允许 [t]/禁止宽度与居中/允许题注：layoutPatches 与 trial 服务端 400 拒绝不合规意图；合规题注编辑通过 |
| D 源表格编辑（tables） | 标准表 48.6→55.5 + 自动最优/次优高亮 → 6 个最小单元格 patch；候选真实 PDF 文本含 55.5；apply 后源码含加粗 55.5、complex 表逐字节不变；wide 表方向推断；validation satisfied；promote 后 PDF 同时含其他表 52.3 |
| E1 坏补丁/取消 | 破坏编译的补丁 → trial error + compile-failed；官方 latest/PDF/源码不变；取消 trial（无限循环补丁）→ 取消/超时，官方不变 |
| E2 apply→undo→redo→冲突 | apply 后 undo 源码逐字节恢复、stale=true；redo 回到提升 job、stale=false；外部编辑后 undo → 409 undo-conflict 且不覆盖 |
| E3 过期映射/冲突 | 外部编辑后 map=409 stale-build、trial=409 stale-base、apply=409 base-fingerprint-mismatch；外部编辑保留 |
| E4 诚实验证 | 新增未定义引用 → 不满足 satisfied（fail 检查）；页数增加/其他浮动体移动 → partial；未映射目标 → unverifiable/unsatisfied |
| F1 多文件（multifile） | 对象解析/映射到 sections/analysis.tex；宽度编辑只改该文件，main.tex 逐字节不变；候选/apply 正常；锚点覆盖主文件与子文件 |
| F2 歧义（dup-missing） | 两个相同 caption 无 label 图：ambig=true、low/medium、score<0.9、绝不 high；captionless 表 medium 且警告；两个图分别映射到不同真实图像矩形 |
| F3 复杂源（complex-custom） | 注释/itemize 中的假环境被忽略；转义 % 保留；自定义宽度宏不误改；编辑题注后对象 ID 稳定 |

## 3. 真实 PDF 几何与映射验证（真实数字）

来自 tests/pdfMapping.test.ts、tests/visual-layout.test.ts 与开发期探针（真实 pdflatex/XeLaTeX 编译；坐标 top-left pts）：

| 夹具 | 对象 | 真实 PDF 几何 | 置信度/说明 |
| --- | --- | --- | --- |
| fig-single | fig:single | full 468.0×147.6 @p1；body 196.56×110.57（=0.42×468.01 image paint）；caption 468.0×24.4 | high；方法 image+caption+sync |
| fig-single（0.65） | fig:single | body 304.21×110.6（期望 304.2） | 候选/提升后实测 |
| twocol-floats | fig:wide | p2 full 467×199.2，body 315.2×177.3，wr 0.919，double | high |
| twocol-floats | tab:wide | p2 full 420.8×71.8，body 203.4×58.9，double | high |
| twocol-floats | fig:single | p2 full 249.2×154.4，body 214.3×120.5，wr 0.49，single | high |
| twocol-floats | tab:single | p2 full 249.2×71.8，single | high |
| twocol-floats（切换后） | fig:single → figure* | p3 full 474.88×199.2，body 315.17，wr 0.934，double | 页数 2→3，validation partial |
| cross-page | fig:crosspage p1；tab:crosspage p2 | table p2 y=668.3（页底）；拖至页顶后候选 y=58.8（textTop 51.8，textBottom 740.2） | high；page-top satisfied |
| dup-missing | 两个无 label 同 caption 图 | p1 两个不同图像矩形；图1 medium/ambiguous，图2 low/ambiguous；captionless table medium | 不猜测 high |
| tables | standard / wide / complex | p1 standard 249.2×95.7 single；p2 wide 431.4×71.8 double；p2 complex 249.2×71.8 single | high |
| restricted-template | fig / table | p2 fig 359.2×155.1；tab 324.1×66.8 | high |
| multifile | fig:included | 子文件对象，0.65\linewidth 后 body ≈ 0.65×textWidth；main.tex 未变 | high |
| GeoAnchor（pdflatex 4 页） | fig:overview / tab:main-results / fig:qualitative | p3 form 508.3×232.9；p4 table 508.3×107.9；p4 form 508.3×209.0 | high；43 anchors；冷映射约 1.1–2.2 s |
| GeoAnchor（XeLaTeX 5 页） | 同上 3 对象 | p3 508×233；p4 table/page；p4 定性图；叠加层 5 页 3 对象 | high；E2E 实测 |

缓存/失效：map.json 仅当 jobId + fingerprint + model.fingerprint 匹配且 PDF/SyncTeX mtime 未更新时复用；源码编辑 → 409 stale-build；无 SyncTeX → 409 synctex-required；候选 map 使用候选快照。生成镜像（tables/*.tex）不参与 v3 源码指纹：模拟客户端同步镜像后指纹不变，表格 apply→undo→redo 与第二次 trial 均成功（集成/E2E 覆盖）。

## 4. E2E 与隔离验证

### 4.1 隔离机制

- scripts/e2e-stack.mjs：mkdtemp 临时数据目录；独立 preview（web 4183 / service 4327，动态回退）；启动前快照仓库 .eastex；结束时验证临时目录被使用、清理、端口释放、仓库 .eastex 文件/目录/内容指纹不变；live 4173/4317 preview 不受影响。
- scripts/e2e.mjs 默认隔离并先跑 V0.2 66 项，再在同一栈跑 V0.3 套件；E2E_V03_ONLY=1 / E2E_SKIP_V03=1 / E2E_V03_SUITES=n / EASYTEX_E2E_DIST_DIR / E2E_KEEP=1 可选。
- scripts/capture.mjs 默认隔离；CAPTURE_OUT_DIR 可重定向；不触碰仓库数据。
- 已独立验证：V0.2 66/66，隔离结果 PASS（repo .eastex 13 files/8 dirs，fingerprint d904035bd81d1a6d00edc3054fbcb9e1ef4c6105466fc1ee631fb738b468d947 前后一致；temp used+cleaned；ports released；live preview untouched）；capture 隔离运行 25 张（V0.2 19 + V0.3 6）DONE（2m47.1s；repo `.eastex` 未变；temp used+cleaned）；dev.mjs 隔离；启动失败路径清理；E2E_KEEP 保留路径。

### 4.2 V0.3 E2E 套件（6 套件 / 22 项）

| 套件 | 检查内容 |
| --- | --- |
| 1/6 GeoAnchor 布局编辑（6 项） | 真实编译→排版模式→覆盖层/对象列表/检查器/源码高亮；宽度预设 0.62 + 题注草稿（源码不动）；试编译→候选 PDF+验证+源码 Diff；apply→提升+map 刷新+源码；undo→stale/pending bar→redo；候选期并发编辑→冲突弹窗（不覆盖）；无 [H]/clearpage/控制台错误 |
| 2/6 源表格（tables，5 项） | 标准表打开（5×4、方向、6 highlights、初始 apply 禁用）；编辑 39.4→60.0→最佳/次优翻转、变更预览、源码不变；试编译→验证→确认 apply→真实 PDF 文本含 60.0；复杂表只读+原因+控件禁用；无禁用命令/控制台错误 |
| 3/6 双栏/拖拽（3 项） | twocol 单栏图→figure*（trial partial、确认 apply、promoted、PDF/map 刷新）；cross-page 拖到页顶（ghost/zone→自动 trial→placement/位置检查→确认 apply→移到顶部、figure*[t]）；无 [H]/clearpage/控制台错误 |
| 4/6 受限模板（3 项） | notes/仅 [t]/禁用宽度/居中/star、题注可编辑；页底 blocked zone 阻止（无 trial、源码不变、blocked 提示）→题注编辑 trial satisfied；源码保持 [t] 且无 figure*/table*/[H]/clearpage |
| 5/6 歧义（dup-missing，2 项） | 两图 ambiguous+low+manual warning+置信度+映射警告；captionless 表 untitled + 警告；手动选择源码高亮/选中；不修改源码；无控制台错误 |
| 6/6 视图/徽标/语言（3 项） | 最大化源码/PDF/还原、隐藏侧栏/AI；zh/en 布局标签、候选/官方/过期状态；无控制台错误 |

> 套件 1 单独运行 6/6 通过（shots/e2e-v03-suite1.log）；V0.3-only 全量运行在修复题注断言后 20/22（两项失败均为测试断言/级联：题注原文 "produces" 拼写与后续级联；已修正）；最终 canonical 运行见 §4.3。

### 4.3 最终 canonical E2E 结果

最终运行（2026-12-15，`npm run test:e2e`，隔离栈）：

- **E2E RESULT: 88 passed, 0 failed**（V0.2 **66/66** + V0.3 **22/22**，6 套件）；exit 0。
- 总耗时 **9m 23.8s**（stack startup 3.9s；含多次真实 TeX 编译与 V0.2 固定等待；V0.3 六套件约 4 分钟）。
- 隔离验证 PASS：临时数据目录被使用（12 个 project 目录，runtime.json port 4327，projects/builds 初始化）并清理；端口 4183/4327 释放；仓库 `.eastex` 前后均为 13 files / 8 dirs，fingerprint `d904035bd81d1a6d00edc3054fbcb9e1ef4c6105466fc1ee631fb738b468d947` 未变；live 4173/4317 preview 未受影响。
- 日志与证据：`docs/verification/e2e-final.log`、`docs/verification/e2e-report.json`；V0.3 套件截图在 `shots/e2e/v03/`。
- **回归与修复记录**：第一次 canonical 运行 87/88（仅 V0.2 “SyncTeX forward and reverse” 反向失败，V0.3 22/22 通过）。根因：V0.3 新增工具栏按钮导致编辑器工具栏与 PDF 工具栏在 1440 布局下换行，PDF 视口高度从约 633px 降到 549px（fit-page 305→240），反向点击的 “Introduction” 落到视口外/被底部提示条遮挡。修复：PDF 面板 ≤560px 时模式按钮图标化（保留 title/aria-label/testid），编辑器工具栏窄容器隐藏次要文字并让右侧控件单行（保留 V0.3 排版按钮文字）。修复后 PDF 视口恢复约 633px、fit-page 305px；反向 SyncTeX 返回 `main.tex:23`（API 200），最终 88/88 通过。
- V0.2 关键数字（最终运行）：fit-width 394px / fit-page 305px；forward 第 2/5 页；reverse line 23；真实编译 final warning；Smart Table 55.5/52.3；错误映射 `main.tex:138`；ZIP 8 entries；自动编译 job 成功。


## 5. 截图

`npm run capture`（隔离栈，临时数据目录 + 4183/4327，结束后验证 repo `.eastex` 未变）生成 **25 张**截图到 `docs/screenshots/`：V0.2 既有 19 张全部刷新（编辑器真实预览/Problems/诊断/Smart Table/Layout Studio/文献/实验/图表/投稿/审稿/设置/导入/深色浅色/中英/1280），以及 **6 张 V0.3 新截图**：

| 文件 | 内容 |
| --- | --- |
| `v03-layout-mode.png` | PDF 排版编辑模式：第 3 页 figure* 真实对象覆盖层（选中高亮/标签）、对象列表（3/3 已定位）、检查器（真实几何 508×233pt、置信度 high、映射方法 form+caption+sync、题注/宽度/placement/居中/单双栏）、源码精确范围高亮 |
| `v03-layout-draft.png` | 宽度 0.92→0.8、题注草稿与 intent 摘要/模板检查（源码尚未修改） |
| `v03-trial-candidate.png` | 候选 PDF 原位显示（候选徽标/横幅、页 3/5 保留）、试编译面板 satisfied 状态、逐项检查、before/after 几何、应用修改/放弃候选/重试与源码 Diff 入口 |
| `v03-source-diff.png` | 源码 Diff 弹窗：仅 width/caption 两处修改的增删行 |
| `v03-applied-promoted.png` | 应用并复用候选 PDF（promoted、stale=false）、检查器刷新宽度 0.8、撤销/重做可用 |
| `v03-source-table-editor.png` | GeoAnchor 标准 table* 的源表格编辑器：5 列 × 6 行（表头 + 5 数据行）、方向推断（mIoU/OA/Params 最大、FPS 最小）、自动高亮 best/second、9 处高亮变更/9 个补丁、主源码区域高亮与真实 PDF 预览 |

> 说明：截图中的表格数值（GeoAnchor 等）为演示数据；对象位置/尺寸/置信度/验证结果来自真实编译 PDF 与映射，不是占位图。V0.3 初期截图曾在 PDF 第 1 页而选中对象在第 3 页；已调整 capture 在选中后翻到对象所在页，使真实覆盖层可见。

## 6. 安全与质量修复回归

| 项 | 验证 |
| --- | --- |
| 服务端信任权威 | tests/quality-v03.test.ts（导入→trusted 请求仍受限→显式 trust→trusted→再导入重置→受限）；projectTrust 28 项矩阵；E2E V0.2 trust 弹窗+真实编译 |
| SyncTeX 过期 | tests/quality-v03.test.ts：源码修改后 forward/reverse 返回 stale 不返回位置；前端 stale 禁用；集成测试 stale 冲突 |
| 最后一次成功 PDF/失败尝试 | tests/quality-v03.test.ts：成功→失败→多次失败→旧 PDF/latest 保留；回退源码后缓存命中复用；失败尝试持久化；prune 保护 |
| 浏览器回退冲突 | fallbackReconcile 26 项；隔离浏览器探针 11/11（迁移/冲突副本/种子保护/磁盘优先/幂等/清理）；真实 API 探针 |
| 智能表格权威 | 既有 68 项 smart-table latex 测试 + 真实编译 23 项中 GeoAnchor 表格；V0.2 E2E 表格校验；V0.3 源表路径只改真实表格范围；无向标记块写入源表补丁 |
| 生成镜像指纹（v3） | 探针：apply 后模拟镜像同步→指纹不变；undo 200 stale=true；redo 200 stale=false；E2E 表格 apply→undo→redo/第二次 trial 通过 |
| E2E/capture 隔离 | 见 §4.1 与最终隔离结果 |
| 工具栏压缩回归修复 | 初次 canonical E2E 发现 V0.2 反向 SyncTeX 失败：V0.3 工具栏换行使 PDF 视口 633→549px；紧凑化后恢复 633px/fit-page 305px，反向 SyncTeX 通过；最终 88/88（见 §4.3） |

## 7. 诚实边界与未覆盖项

- 映射是启发式：标准 figure*/table*（PNG/PDF/Form、booktabs/hline）验证充分；TikZ/复杂矢量、无 caption/label、重复 caption、多页长表、复杂表格等可能低置信度/歧义/未映射；不会伪装成 high 或自动猜测编辑。
- 验证基于真实 PDF 几何 + 诊断 + 模板；LaTeX 浮动规则仍可能移动对象；partial/unsatisfied/unverifiable 会如实显示并需确认；不提供任意像素定位，不生成 [H]/强制分页/模板改写。
- 高亮加粗的字体级验证受 PDF.js 子集字体名限制：以“最小源包装 + 真实编译 + PDF 文本存在”为主，字体名可区分时附加检查，无法判定时已明确说明；下划线为矢量规则不做字形检测。
- 无锚点页面上的页顶/页底拖拽退化为 placement-only（warning），不能跨页移动源码；已映射锚点取 SyncTeX 首条记录，极端跨页长段落可能只代表起始页。
- 复杂表格（multicolumn/multirow/p{} /tabularx 等）只读；不编辑 longtable 跨页长表；不自动推断期刊 class 规则。
- 自动化的真实映射/验证主要在 pdflatex 夹具 + GeoAnchor(pdflatex) 上完成；XeLaTeX 下 GeoAnchor 由 E2E 覆盖对象/布局/试编译，但 XeLaTeX/LuaLaTeX 的映射细节未逐一建立独立断言。
- 仍非容器级沙箱；未在 macOS/Linux 上执行本验证；latexmk 可选路径未纳入自动化；PDF.js 未打包 cMaps/standard_fonts。
- 截图与 E2E 使用 Edge headless；1280/1440/1920 视口；暗色中文为主，另验证浅色 English。

---

*本报告在最终测试/E2E/截图运行后更新；所有数字来自实际命令输出与真实 PDF 提取，未虚报未运行的验证。*
