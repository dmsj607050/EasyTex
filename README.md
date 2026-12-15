# EasyTex V0.4 — AI Research Copilot

> **Write like Word. Typeset like LaTeX. Research with AI.**

EasyTex 是面向科研人员的 AI 原生科研集成开发环境（AI-Native Research IDE）。V0.1 搭好了完整可交互项目工作台；V0.2 把核心链路换成真实能力（真实本地项目文件、TeX Live 编译、PDF.js 真实 PDF、诊断、双向 SyncTeX、真实编译验证）；V0.3 把“PDF 里看到什么、改什么”推进到真实论文对象与排版验证（POM、对象 ↔ 真实 PDF 几何映射、排版编辑模式、图表属性检查器、拖拽 → LayoutIntent → 源码补丁事务、隔离试编译 + 真实 PDF 验证、Smart Table ↔ LaTeX 表格双向编辑）；**V0.4 将 AI 助手升级为项目级 AI Research Copilot**：真实模型适配器与安全 Key 管理、项目级研究上下文与隔离、PDF 文献持久化/真实阅读器/全文检索/可追溯引用问答、AI 术语提取审核与一致性、A–E 双语协同写作与 LaTeX 语义保护、编译诊断助手、20 个白名单 AI 工具与“计划 → 试编译 → 真实 PDF 验证 → 用户确认 → 事务应用/撤销”的科研排版 Agent，以及开发前检查修复（表格指标方向启发式与确认、PDF 表格区域验证、会议模板真实 .cls 编译映射、API Key 清理/脱敏、项目级 AI 隔离）。

> V0.1/V0.2 的主要功能与交互全部保留；仍为模拟的能力（AI 助手、会议目录、示例文献/实验/审稿数据）继续逐处标注“演示/模拟”，**不会把模拟结果冒充成真实结果**。V0.3 的边界同样明确：无法可靠解析/映射/验证的对象会降级为只读、手动选择或明确标注 `unverifiable`，不猜测、不伪造；拖动/属性编辑只表达排版意图并通过局部源码补丁实现，**不生成 [H]、强制分页或模板改写**。能力清单见 [真实能力 vs 模拟能力](#真实能力-vs-模拟能力)，专项设计见 [docs/VISUAL_LAYOUT_ENGINE.md](docs/VISUAL_LAYOUT_ENGINE.md)，最终验证记录见 [docs/V03_VERIFICATION.md](docs/V03_VERIFICATION.md)。

![EasyTex V0.4 — AI Research Copilot: project-scoped research assistant with verified citations and trial-validated edit plans](docs/screenshots/v04-ai-assistant.png)

> V0.4 专项文档：[docs/AI_RESEARCH_COPILOT.md](docs/AI_RESEARCH_COPILOT.md)（架构与安全边界）、[docs/V04_PLAN.md](docs/V04_PLAN.md)（开发前检查与增量计划）、[docs/V04_VERIFICATION.md](docs/V04_VERIFICATION.md)（验证记录与未验证项）。

## V0.4 新增能力一览（AI Research Copilot）

| 能力 | 实现 | 验证方式 |
| --- | --- | --- |
| 真实 AI 模型适配与安全 Key 管理 | `server/ai/modelConfig.ts`、`modelService.ts`、`providers/*`：OpenAI-compatible / Anthropic / 本地 OpenAI-compatible / 确定性测试模型 eastex-test；多配置 + 当前模型；连接测试、流式/取消/超时、错误分类、usage；Key 仅会话内存或白名单环境变量，配置/项目/ZIP/备份/日志不落 Key；旧 localStorage 明文 Key 自动清理；备份递归脱敏 | `tests/ai-provider.test.ts`、`tests/ai-security.test.ts`、本地 OpenAI-compatible stub 真实 HTTP/SSE 路径、E2E 套件 A/F；**真实 DeepSeek deepseek-flash 已实测**（连接/流式/工具 Agent/文献问答/写作/编译修复，2026-12-15；其他厂商/Ollama 未验证） |
| 项目级 ResearchContextService | `server/ai/context.ts`：项目文件/POM/选区/@picks/术语/文献/实验/表格/任务/诊断 + 相关性检索 + 字符预算 + 实际来源清单 + 隐私说明；跨项目快照丢弃；选择/文献问答最小范围发送 | `tests/ai-context.test.ts`（范围/预算/隔离/@picks/引用核实）、E2E F 发送范围断言 |
| PDF 文献知识库与真实阅读器 | `server/ai/pdfText.ts`、`literatureStore.ts`、`knowledgeBase.ts`：PDF 项目级持久化、SHA-256 去重、双栏阅读顺序/页眉页脚/断词/章节/chunks、扫描版 needs-ocr、BM25 全文检索 + 精确 snippet、阅读位置；真实 PDF.js 阅读器、检索、引用跳页、删除清理 | `tests/ai-pdf-kb.test.ts`（15）、`tests/ai-routes.test.ts`、E2E 套件 B |
| 项目术语库与 AI 术语提取 | `server/ai/terminology.ts`：来源可追溯候选（精确 quote + 页码/chunk）、AI 中文/定义仅 pending 建议、审核/合并/冲突、首次全称/缩写/译名一致性、CSV/JSON 导入导出、已确认优先；ProjectTerminologyPanel | `tests/ai-terminology.test.ts`（48）、`tests/ai-routes.test.ts`、E2E 套件 C |
| LaTeX 语义保护 | `shared/latexProtection.ts`：公式/cite/ref/label/路径/数值/自定义宏/环境/结构保护；⟦E⟧ 占位符 + 还原 + 保护比对 + 签名；模板禁止；编译修复诊断感知（未定义命令、cite/ref/label/graphic 仅按诊断放宽） | `tests/ai-protection.test.ts`（99）、`tests/ai-text-edit-trial.test.ts`、E2E D/F |
| A–E 双语协同写作 | `server/ai/writingService.ts` + `writingBridge.ts`、`AIWritingPanel`：中→英、英文润色/语法/精简/扩展/术语/摘要/逻辑/语气/对照、双语草稿侧车（持久化/过期）、学习解释、实时翻译（防抖/取消/缓存/仅候选）；结构化 JSON、Diff、保护结果、试编译、确认应用/撤销 | `tests/ai-writing.test.ts`（65）、`tests/ai-writing-api.test.ts`、E2E 套件 D |
| 编译诊断助手 | Problems 面板 AI 修复 → 最小修复候选（诊断感知保护）→ Diff → 隔离试编译（无基线也可验证编译修复）→ 确认应用 → 真实编译成功 → 可撤销；无法定位/失败如实提示 | `tests/ai-compile-assist.test.ts`、E2E 套件 D/F |
| AiToolRegistry 与排版 Agent | `server/ai/tools.ts`（9 只读 + 6 提案 + 5 验证）、`plans.ts`、`orchestrator.ts`：白名单 + JSON Schema + 项目绑定；计划状态机；方向确认（不确定指标列强制确认 → confirm-directions 重跑提案/试编译）；试编译、验证、确认应用、弃用、重复应用/过期拒绝；未信任项目禁自动编译 | `tests/ai-tools.test.ts`（40）、`tests/ai-chat.test.ts`（表格 Agent 确认→试编译→应用→PDF 区域验证）、`tests/ai-security.test.ts`、E2E 套件 E |
| 文献问答、引用核实与提示注入防护 | 只读工具检索文献；tool 命中引用 verified（页码/片段/chunk）；模型自造引用核对文献库 → unverified + 警告；文献/PDF 文本视为不可信数据；注入内容不获得工具权限/不泄露 Key/不自动应用 | `tests/ai-context.test.ts`、`tests/ai-chat.test.ts`（文献问答/假引用/注入）、E2E F |
| AI 助手与设置升级 | AIAssistant：模型切换/状态、范围、上下文来源、@ 引用、流式/停止/重试、工具步骤、计划卡片（Diff/方向确认/验证/候选 PDF/应用/弃用）、引用跳转、按项目历史；AiSection：多配置/真实测试连接/Key 会话与环境变量/演示模式/隐私说明；**界面去重**：统一项目术语库（移除旧演示术语库标签/侧栏重复项）、统一 AI 写作（移除旧 BilingualModal 与“双语”按钮）、移除 Dashboard 重复 AI 建议/侧栏/重复按钮、自包含模块隐藏重复侧栏、移除各模块重复操作按钮（详见 [V04_VERIFICATION.md](docs/V04_VERIFICATION.md) §10） | 组件/纯函数测试 + E2E 套件 A–F + V0.2 66 + V0.3 22 回归 |
| 开发前检查修复 | 表格指标方向字典 + `directionCertain/directionBasis/directionReason`（未知数值列确认门禁）；PDF 表格 `table-region` 验证范围；会议模板 `eastexconf.cls` 真实编译/映射/试编译；AI 文本修改（textEdit）复用 V0.3 事务/试编译/验证；Key 清理与脱敏 | `shared/latexTables.test.ts`（170）、`tests/visual-layout.test.ts`（12）、`tests/visual-conference.test.ts`（6）、`tests/ai-text-edit-trial.test.ts`（5） |
| 真实夹具与文档 | `tests/fixtures/ai/`（knowledge-paper/injection-paper/scanned-paper/writing-paper/agent-table，真实 pdflatex PDF）、`scripts/ai-stub-server.mjs`、`scripts/e2e-v04.mjs`、`docs/AI_RESEARCH_COPILOT.md`、`docs/V04_PLAN.md`、`docs/V04_VERIFICATION.md`、V0.4 截图 | 夹具真实编译；全部测试与 E2E 实测见验证文档 |

## V0.3 新增能力一览（Visual LaTeX Engine，V0.4 保留）

| 能力 | 实现 | 验证方式 |
| --- | --- | --- |
| 真实论文对象模型（POM） | `shared/paperObjects.ts` 基于 `latex-utensils` AST + 精确源码范围解析 figure/figure*/table/table*、section/subsection、paragraph、equation、caption、label、reference；支持 `\input`/`\include` 多文件、注释/自定义环境安全处理、确定性对象 ID；解析失败安全降级 | 37 项 POM 单元测试（真实夹具 + 内联文档 + 补丁后重解析）；multifile/dup-missing/complex-custom 集成测试 |
| 对象 ↔ 真实 PDF 几何映射 | `server/pdfGeometry.ts` + `server/objectMapping.ts`：PDF.js 提取文本/光栅图像 paint CTM/嵌入 PDF Form BBox/表格规则；SyncTeX 仅作页码、锚点、表格行基线提示；图像+题注+SyncTeX 配对、表格行/规则聚类；每对象记录真实 body/caption/full rect、页、栏、方法、分数、置信度（high/medium/low）、歧义/未映射/警告 | 22 项真实编译映射测试 + 真实 PDF 文本层对账（fig-single 196.6×110.6 = 0.42×468.01pt；GeoAnchor figure* p3 508×233、table* p4 508×108 等）；缓存/失效/过期 409 |
| PDF 排版编辑模式与覆盖层 | `RealPdfPreview` 三模式（浏览/定位/排版）；每页对象覆盖层、标签/悬停详情、低置信度/歧义提示、未映射提示；拖拽 ghost 与页顶/页底/单栏/双栏/锚点落区；模板不允许时阻止并提示；保留 V0.2 搜索/缩放/翻页/下载/SyncTeX/testid | 75 项隔离 harness 断言 + 真实 GeoAnchor/cross-page 集成拖拽 + E2E 拖拽套件 |
| 图表属性检查器 | 选中真实对象（PDF 覆盖层或对象列表）→ 属性面板：真实几何/页/栏/置信度/映射方法；题注、宽度表达式、单双栏、居中、placement（模板约束下）、Label、源码跳转/精确范围高亮；低置信度/未映射需手动选择并明确提示 | 21 项 E2E 检查（布局/试编译/拖拽/模板/歧义/视图/语言）+ 集成工作流 A–F |
| 拖动 → LayoutIntent → 局部源码补丁 | `shared/layoutPatches.ts`：属性修改只替换相关 token/range；移动只删除/插入目标浮动体（同文件/跨文件）；保留未涉及源码逐字节不变；模板/安全约束（无 [H]/`\clearpage`/`\newpage`/模板/宏包改写）；无锚点页顶/页底仅 placement 请求 + 明确警告 | 30 项 layoutPatches 测试（含正/反向应用重建）+ 集成 C/C2 + E2E 双栏/拖拽 |
| SourcePatch 事务（预览/确认/撤销/重做/冲突） | 服务端校验路径/范围/重叠/原文/指纹；原子写+回滚；事务日志；409 冲突码（`base-fingerprint-mismatch`/`stale-base`/`undo-conflict`/`template-violation` 等）；apply 候选指纹一致时复用候选 PDF 并提升为 official，否则保留旧 PDF 标 stale；undo/redo 后重算 stale | 真实集成 E（坏补丁/取消/undo/redo/外部编辑冲突）+ E2E apply→undo→redo→冲突；v3 指纹排除生成镜像 |
| 隔离试编译 + 真实 PDF 排版验证 | 候选在 `.eastex/visual/candidates/` 独立副本编译（强制 SyncTeX；不写源码/latest/官方产物）；`server/layoutValidation.ts` 以候选真实几何/页数/其他浮动体/诊断/模板/表格值/高亮判定 `satisfied`/`partial`/`unsatisfied`/`compile-failed`/`unverifiable`；候选 PDF 原位展示、逐项检查、源码 Diff、二次确认、取消/重试 | 真实工作流：宽度 0.42→0.65 → 304.2pt satisfied；单栏→双栏 249→475pt 但页数+1/浮动体移动 → partial；拖至页顶 y=59 satisfied；表格 48.6→55.5 + 高亮 satisfied；E2E GeoAnchor/twocol/cross-page/tables |
| 既有标准 LaTeX 表格 ↔ Smart Table 双向编辑 | `shared/latexTables.ts` + `SourceTableEditor`：对真实 `table` 内单个 `tabular` 解析并编辑（l/c/r、booktabs/hline、方向推断、最优加粗/次优下划线、最小单元格补丁）；复杂表格（multicolumn/multirow/p{} 等）只读并列出原因；V0.2 marker 表格/镜像继续兼容 | 63 项源表解析/补丁测试 + 真实集成 D + E2E 源表编辑/只读/真实 PDF 文本 60.0 |
| 模板画像与约束 | 项目内 `eastex-template.md`（JSON）声明允许 placement、是否允许 star/移动/宽度/居中/表格编辑；默认画像安全；浏览器阻止非法落区/控件，服务端 trial 预检 400，validation 记录 template 检查 | restricted-template 集成 C2 + E2E 模板套件（notes/禁用宽度/居中/star/页底拖拽阻止/允许题注试编译） |
| 开发前质量修复 | ① 过期 SyncTeX 服务端校验并拒绝定位；② 服务端 project-meta 信任权威（导入强制 untrusted，只可降级）；③ latest/attempt 分离：失败尝试持久化、旧 PDF 保留、prune/缓存正确；④ 浏览器回退冲突保留（`conflicts/browser-…`）不丢离线编辑；⑤ 智能表格权威审计；⑥ E2E/capture 隔离（临时数据 + 专用端口 + repo `.eastex` 指纹断言）；⑦ v3 指纹排除生成镜像，修复表格 apply→undo 冲突 | `tests/quality-v03.test.ts` 3 项回归 + fallback 26/trust 28 单测 + 隔离 Playwright 11 项 + V0.2 E2E 66/66（repo `.eastex` 不变）+ 表格 undo/redo 复测 |
| 真实夹具与文档 | `tests/fixtures/latex/visual/` 8 组真实可编译夹具（fig-single、twocol-floats、cross-page、dup-missing、complex-custom、tables、restricted-template、multifile）；`docs/VISUAL_LAYOUT_ENGINE.md`、`docs/V03_VERIFICATION.md`、架构与截图更新 | 夹具全部真实 pdflatex 编译；映射/验证/回归实测 |

## V0.2 真实 LaTeX 基础（V0.3 保留）

| 能力 | 实现 | 验证方式 |
| --- | --- | --- |
| 真实项目文件系统 | 本地服务把项目文件写入 `.eastex/projects/<projectId>/`；文件树支持嵌套目录、主入口切换、新建/重命名/移动/删除、PDF/图片资源预览、导入文件夹/文件/ZIP、导出 ZIP | E2E 9 项文件系统检查 + 集成测试 3 项 |
| 真实本地 LaTeX 编译 | 监听 127.0.0.1 的本地编译服务调用已安装的 XeLaTeX / pdfLaTeX / LuaLaTeX；直接多遍编排（Pass 1 → BibTeX/Biber → Pass 2/3），SSE 流式日志与实时构建阶段 | E2E 真实编译/错误恢复/自动编译 + 集成测试 23 项 |
| 真实 PDF.js 预览 | 本地打包 `pdfjs-dist` 与 worker（无 CDN）；文本层选中/复制、跨页搜索、页码同步、缩放、适应页宽/整页、同步定位、下载、过期 PDF 提示、加载错误重试、重新编译后保持阅读位置 | E2E 页导航/缩放/适应/搜索/文本选中/下载 + 集成测试 |
| 编译诊断与 Problems | 解析真实 TeX 日志（file-line 错误、`! ` 错误、未定义引用/文献、缺失图片/宏包、Overfull/Underfull、字体警告、BibTeX/Biber 等），保守映射到项目文件与行号；日志原文保留 | 37 项解析单元测试 + E2E 注入错误→Problems→跳转行→保留旧 PDF→修复并恢复 |
| 双向 SyncTeX | 工具栏“定位”把源码光标定位到 PDF 页面并高亮；在 PDF 上 `Ctrl/Cmd + 点击`（或开启“同步定位”后单击）反向跳回源码文件与行 | E2E 正反向跳转 + 集成测试多文件（main + `\input` 子文件） |
| 智能表格真实编译校验 | `main.tex` 标记块是唯一权威来源；`tables/*.tex` 为单向生成镜像；真实编译验证编辑值进入 PDF、`table*` 与 `table` 的真实栏宽与居中几何、加粗/下划线字体 | E2E 编辑→插入→真实编译→PDF 文本含 55.5；集成测试校验几何/字体 |
| 信任模型与安全边界 | 仅监听回环地址；Origin/Referer 白名单 + 每次启动随机 Token；强制禁用 Shell Escape；工作目录隔离、路径穿越/符号链接拒绝、超时/取消/大小限制；导入/粘贴项目默认“未信任”，首次编译确认，未信任项目 30 秒限制 | 集成测试安全/认证/Shell Escape 100% 拒绝 + E2E 信任确认弹窗 |
| 真实环境检测 | `/api/environment` 检测 TeX 发行版、引擎、BibTeX/Biber/SyncTeX、常用宏包；设置页展示真实状态、版本与路径 | E2E 设置页环境卡片 + 集成测试环境断言 |
| 文件管理增强 | 项目文件树独立面板；`File → Export project ZIP`；导入对话框支持文件/文件夹/ZIP 并保留嵌套目录；资源预览与下载；主入口手动切换 | E2E 新建/移动/设为主入口/删除/资源预览/导出/导入编译 |
| 自动编译 | 保存后按可配置延迟（默认 1500 ms）自动触发真实编译；同一时间只保留最新任务，连续输入去抖 | E2E 启用自动编译→保存→自动重建→PDF 标题更新 |
| 构建缓存与清理 | 相同源码指纹 + 引擎/文献/SyncTeX 配置命中缓存；强制重新编译；清理项目构建缓存；保留最近构建与旧 PDF | E2E 清理缓存 + 集成测试缓存命中/强制重建/最新任务 |
| 文档与测试 | 本 README、[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)、真实 LaTeX 集成测试 23 项、解析单元测试 37 项、Playwright V0.2 E2E 66 项（V0.3 另增 22 项） | 见 [验证与质量](#验证与质量) |

## 快速开始

### 环境要求

- **Node.js ≥ 22**（验证环境：Node 22.17）与 npm ≥ 10。
- **本地 TeX 发行版**（真实编译需要）：验证环境为 **TeX Live 2025（Windows x64）**，需要以下命令在 `PATH` 中：
  `xelatex`、`pdflatex`、`lualatex`、`bibtex`、`biber`、`synctex`、`kpsewhich`；`latexmk` 用于可选路径。
  常用宏包：`booktabs`、`amsmath`、`amssymb`、`graphicx`、`geometry`、`hyperref`、`times`、`natbib`、`biblatex`。
  缺少 TeX 时应用仍可打开，但设置页会明确显示“未检测到可编译环境”，真实编译不可用；演示预览仍可用并持续标注。
- 桌面视口推荐 **1440 × 900** 或更大；1280 × 800 亦可使用（侧栏与 AI 面板可收起/调宽）。
- 浏览器：现代 Chromium/Edge/Firefox；本项目 E2E 使用本机 Microsoft Edge（Playwright `channel: 'msedge'`）。

> 本机验证时 TeX Live 安装在 `B:\Latex\setup\texlive\2025\bin\windows` 并已加入 `PATH`；换机器时请按你的 TeX 安装方式把对应 `bin` 目录加入 `PATH`。

### 启动与常用命令

```bash
npm install

# 开发模式：自动启动本地 LaTeX 服务（127.0.0.1:4317）+ Vite（http://127.0.0.1:5173）
npm run dev

npm run build      # 类型检查（含 server/shared/tests）+ 生产构建到 dist/
npm run preview    # 生产预览（http://127.0.0.1:4173，并复用/启动本地服务）
npm test           # 全部 Vitest（含真实 TeX 集成与 V0.3 映射/工作流测试；见“验证与质量”）
npm run test:latex # 只跑真实 LaTeX 集成测试（tests/real-compile.test.ts，23 项）

# 端到端验收：默认自启动隔离临时数据目录 + 专用端口（4183/4327）的 preview 栈，
# 不触碰仓库 .eastex 与正在运行的 4173 preview；依次跑 V0.2 66 项 + V0.3 22 项 + V0.4 套件（A–F）。
npm run test:e2e
# 仅跑 V0.4、仅跑部分套件、或针对 draft 构建：
#   $env:E2E_V04_ONLY='1'; npm run test:e2e
#   $env:E2E_V04_ONLY='1'; $env:E2E_V04_SUITES='1,2'; npm run test:e2e
#   $env:EASYTEX_E2E_DIST_DIR='shots/v04-dist'; npm run test:e2e
# 仅跑 V0.3：$env:E2E_V03_ONLY='1'; npm run test:e2e
# 跳过 V0.4：$env:E2E_SKIP_V04='1'; npm run test:e2e
# 针对已有 preview/dev（legacy 模式，不再启动隔离栈；注意它会在目标数据上重置演示数据）：
#   $env:E2E_BASE_URL='http://127.0.0.1:4173'; npm run test:e2e

npm run capture    # 默认隔离运行并重新生成 docs/screenshots（V0.2 + V0.3 + V0.4 截图）；CAPTURE_OUT_DIR 可重定向
```

可选环境变量：`EASYTEX_DATA_DIR`（数据目录，默认 `.eastex/`）、`EASYTEX_SERVICE_PORT`（默认 4317）、`EASYTEX_WEB_PORT`/`EASYTEX_DEV_PORT`（隔离 preview/dev 端口）、`EASYTEX_ALLOWED_ORIGINS`（逗号分隔允许来源，默认含 5173/4173 的 127.0.0.1 与 localhost）、`EASYTEX_USE_LATEXMK=1`（启用可选 latexmk 路径，默认直接多遍编排）；AI 密钥（可选、白名单）：`EASYTEX_AI_<CONFIGID>_API_KEY`、`EASYTEX_AI_API_KEY`、`OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY`；E2E/capture：`E2E_V04_ONLY=1`、`E2E_SKIP_V04=1`、`E2E_V04_SUITES=1,2`、`E2E_SKIP_V03=1`、`E2E_V03_ONLY=1`、`E2E_V03_SUITES=2`、`EASYTEX_E2E_DIST_DIR`、`EASYTEX_E2E_WEB_PORT`/`EASYTEX_E2E_SERVICE_PORT`、`E2E_KEEP=1`、`CAPTURE_OUT_DIR`；显式 legacy：`E2E_BASE_URL`、`CAPTURE_BASE_URL`。

> **AI 配置**：首次启动默认进入明确标注的“演示模式”（不调用真实模型，编辑器/编译/排版全部可用）。在 设置 → AI 模型 中新增配置（OpenAI-compatible / Anthropic / 本地 OpenAI-compatible / 测试模型 eastex-test），Endpoint/Model 后输入 API Key 选择“保存到本次会话”（仅服务端内存）或配置白名单环境变量，点击“测试连接”实测，再设为当前模型。**已用 DeepSeek deepseek-flash 做过真实模型联调**（2026-12-15；Key 仅会话内存，不落盘；其他厂商/模型/Ollama 未验证），详见 [docs/AI_RESEARCH_COPILOT.md](docs/AI_RESEARCH_COPILOT.md) 与 [docs/V04_VERIFICATION.md](docs/V04_VERIFICATION.md)。

> **隔离与数据安全**：默认 `npm run test:e2e` 与 `npm run capture` 使用 `mkdtemp` 临时数据目录与独立端口（默认 web 4183 / service 4327，动态回退），启动独立 preview 栈，结束后校验临时目录已写入并被清理、仓库 `.eastex` 指纹未变、正在运行的 4173/4317 preview 未被触碰；`e2e-stack.mjs` 会在失败时报告隔离校验结果。只有显式设置 `E2E_BASE_URL`/`CAPTURE_BASE_URL` 时才会对已有服务运行并重置其演示数据——如你本地有要保留的演示改动，请先导出项目 ZIP 或备份 `.eastex/`。测试脚本使用本机 Edge headless；若环境无 Edge，可把 `scripts/e2e.mjs` 的 `channel: 'msedge'` 改为 `chromium.launch()` 并安装 Playwright Chromium。`E2E_KEEP=1` 可保留临时数据目录用于排查（结束后打印路径）。

首次打开会自动载入完整示例项目 **GeoAnchor**（开放词汇遥感分割 / CVPR 2027 模拟投稿）到真实文件系统，并附带 LumiNet、Sketch2Mesh 两个轻量项目。项目文件位于 `.eastex/projects/`，编译产物位于 `.eastex/builds/`（均已加入 `.gitignore`）。

## 界面预览

### V0.4 AI Research Copilot

| AI 研究助手 · 上下文来源/工具步骤/计划卡片/引用 | AI 模型与 Key 设置 · 会话内存/环境变量 + 真实测试连接 |
| --- | --- |
| ![V0.4 AI assistant](docs/screenshots/v04-ai-assistant.png) | ![V0.4 AI settings](docs/screenshots/v04-ai-settings.png) |
| **AI 写作面板 · 中文草稿/候选/Diff/LaTeX 语义保护** | **指标方向确认 · 试编译验证 + 候选 PDF + 确认应用** |
| ![V0.4 AI writing](docs/screenshots/v04-ai-writing.png) | ![V0.4 plan confirm](docs/screenshots/v04-plan-confirm.png) |
| **文献引用与工具步骤 · 已核实/未核实来源** | **计划草稿与上下文来源（实际发送/跳过 + 预算）** |
| ![V0.4 AI citations](docs/screenshots/v04-ai-citations.png) | ![V0.4 AI plan draft](docs/screenshots/v04-ai-plan-draft.png) |
| **持久化 PDF 阅读器 · 页码/缩放/文内搜索/阅读位置** | **PDF 全文检索 · BM25 命中页码/章节/片段** |
| ![V0.4 literature reader](docs/screenshots/v04-lit-reader.png) | ![V0.4 literature full-text](docs/screenshots/v04-lit-fulltext.png) |
| **项目术语库 · 候选来源/审核/冲突/一致性/导出** | |
| ![V0.4 project terms](docs/screenshots/v04-project-terms.png) | |

> V0.4 截图由 `node scripts/capture-v04.mjs`（或 `npm run capture:v04`）在隔离栈 + 临时数据目录中生成；数据/计划/引用均来自真实服务端流程（测试模型 eastex-test 与本地 stub 明确标注，非真实外部模型）。

### V0.3 可视排版（真实 GeoAnchor 论文）

| PDF 排版编辑模式 · 真实对象覆盖层 + 检查器 + 源码范围高亮 | 试编译候选 PDF · 真实几何/回归验证 + 源码 Diff |
| --- | --- |
| ![V0.3 layout mode](docs/screenshots/v03-layout-mode.png) | ![V0.3 trial candidate](docs/screenshots/v03-trial-candidate.png) |
| **应用并复用候选 PDF · 可撤销/重做** | **源表格编辑器 · 真实 LaTeX 表格最小单元格补丁** |
| ![V0.3 applied](docs/screenshots/v03-applied-promoted.png) | ![V0.3 source table editor](docs/screenshots/v03-source-table-editor.png) |

### V0.2 真实 LaTeX 基础

| 论文编辑器 · 真实 PDF.js 预览 + 真实构建日志（1920） | 问题面板 · 真实编译诊断可点击跳转 |
| --- | --- |
| ![Editor real](docs/screenshots/editor-real.png) | ![Editor problems](docs/screenshots/editor-problems.png) |
| **错误状态 · 保留上一次成功 PDF + Problems 定位行** | **智能表格 · 编辑 → 插入 main.tex → 真实编译校验** |
| ![Editor diagnostics](docs/screenshots/editor-diagnostics.png) | ![Smart Table](docs/screenshots/smart-table.png) |
| **本地 LaTeX 环境 · 真实检测与安全策略** | **项目文件树 · 嵌套目录 / 主入口 / 资源 / 本地同步** |
| ![Settings LaTeX](docs/screenshots/settings-latex.png) | ![Editor light](docs/screenshots/editor-light.png) |
| **科研首页（深色）** | **浅色主题 · English** |
| ![Dashboard dark](docs/screenshots/dashboard-dark.png) | ![Dashboard light EN](docs/screenshots/dashboard-light-en.png) |
| **文献工作台** | **科研绘图中心** |
| ![Literature](docs/screenshots/literature.png) | ![Figure Studio](docs/screenshots/figure.png) |
| **投稿中心** | **审稿返修** |
| ![Venue](docs/screenshots/venue.png) | ![Review](docs/screenshots/review.png) |
| **图表排版 · Layout Studio** | **导入 LaTeX · 文件 / 文件夹 / ZIP** |
| ![Layout Studio](docs/screenshots/layout-studio.png) | ![Import](docs/screenshots/import-dialog.png) |

更多截图见 [`docs/screenshots/`](docs/screenshots/)：V0.3 的 `v03-layout-draft.png`、`v03-source-diff.png`、`v03-applied-promoted.png`、`v03-source-table-editor.png` 等；以及 `experiment.png`、`venue-detail.png`、`settings.png`、`settings-en.png`、`dashboard-1280.png` 等。

## 真实能力 vs 模拟能力

| 能力 | 状态 | 说明 |
| --- | --- | --- |
| LaTeX 编译 | **真实** | 本地 TeX Live 引擎；未安装 TeX 时明确不可用，不回退到假装成功 |
| PDF 预览 | **真实** | `pdfjs-dist` 本地渲染真实编译产物；演示预览仍保留为无构建/显式切换时的明确标注回退 |
| 项目文件 | **真实** | 读写本地 `.eastex/projects/<id>/`；浏览器 LocalStorage 仅保存应用状态与文档编辑态，文件系统为文件权威来源 |
| 导出 ZIP / 下载 PDF / 图表导出 | **真实** | fflate ZIP、真实编译 PDF 下载、SVG/PNG/PDF 实际文件 |
| 编译诊断 / Problems | **真实** | 解析真实 TeX 日志；无法可靠定位的条目明确显示“未定位”，不编造行号 |
| SyncTeX 正反向 | **真实** | 调用本机 `synctex`；演示预览不支持 SyncTeX |
| 智能表格 → PDF 校验 | **真实** | 校验真实编译 PDF 文本、栏宽/居中几何、加粗/下划线字体；表格数值本身仍是演示数据 |
| 论文对象模型 / 对象 ↔ PDF 映射 | **真实（启发式，有边界）** | POM 由真实 LaTeX AST 解析；映射用真实 PDF 图像/Form/表格/文本几何 + SyncTeX 页/锚点；置信度/歧义/未映射如实标注，TikZ/复杂对象可能降级 |
| 排版编辑 → 试编译 → 真实 PDF 验证 | **真实** | 属性/拖拽生成局部源码补丁；候选隔离编译；验证使用候选真实 PDF 几何、页数、其他浮动体、诊断与模板；不是“编译通过即成功”；不可验证时标 `unverifiable` |
| 源表格编辑（标准 LaTeX 表格） | **真实** | 解析/补丁/重编译/PDF 文本与源码验证；复杂表格只读；不编辑 multicolumn/multirow |
| 模板约束（eastex-template.md） | **真实（显式画像）** | 浏览器 + 服务端 + validation 三重执行；不自动推断期刊 class 规则 |
| 图表位置/尺寸的真实 PDF 排版保证 | **验证并报告，不保证** | LaTeX 浮动规则可能移动浮动体；验证报告实际页/几何/副作用；不添加 [H]/强制分页；不提供任意像素定位 |
| AI 模型接入 | **真实 HTTP 适配 + 真实 DeepSeek 实测 + 测试模型** | OpenAI-compatible / Anthropic / 本地 OpenAI-compatible 走真实 HTTP/SSE；**DeepSeek deepseek-flash 已于 2026-12-15 实测**（连接/流式/工具 Agent/文献问答/写作/编译修复；Key 仅会话内存，不落盘）；其他厂商/模型/Ollama 未验证；eastex-test 为明确标注的确定性测试模型，不联网；未配置模型时为明确标注的“演示模式” |
| AI 研究上下文 / 文献知识库 / 术语库 / 写作 / 工具计划 | **真实服务端数据与执行** | 项目级上下文与预算、PDF 持久化+真实文本提取（启发式阅读顺序）、BM25 检索+引用核实、术语提取/审核/一致性、LaTeX 语义保护、隔离试编译+真实 PDF 验证、用户确认后应用/撤销；AI 候选与推理不冒充已验证结果 |
| API Key | **不落盘** | 仅服务端会话内存或配置的白名单环境变量；配置/项目/ZIP/备份/日志不含 Key；本地模型与测试模型无需 Key |
| 会议/期刊目录 | 模拟 | 离线模拟数据，未连接 CCFDDL；详情显示模拟数据源与更新时间 |
| 文献/实验/审稿/项目内容 | 示例数据 | 示例论文、实验、审稿意见与决定不对应真实研究或投稿；表格数值为演示数据 |
| 文献 PDF 导入与阅读 | **真实持久化** | V0.4 导入的 PDF 持久化到项目文献库（真实页渲染/阅读位置/全文检索/引用跳页/扫描版 needs-ocr）；服务不可达时回退会话对象 URL 并明确标注 |
| 术语库 | **真实项目库（唯一术语入口）** | V0.4 项目术语库按项目持久化（来源可追溯/审核/冲突/一致性/CSV·JSON 导入导出/AI 提取），AI 使用已确认术语；旧演示术语库标签与侧栏重复项已移除（手动单条录入可通过 CSV/JSON 导入或由文献提取） |
| Shell Escape | **强制禁用** | `-no-shell-escape` + `shell_escape=f`；不提供开关，无法通过设置开启 |

## 功能总览

### 全局工作台
- **菜单栏**：File / Edit / View / Research / Tools / Help；File 支持新建、导入（文件/文件夹/ZIP/粘贴）、导出项目 ZIP；Tools 提供自动编译开关与清理项目构建缓存；其余菜单项连接到真实操作或明确提示。
- **Activity Bar**：Dashboard、Editor、Literature、Experiment、Figure、Venue、Review、Settings 八个模块。
- **左侧工作区**：仅 Editor（真实项目文件树 + 章节大纲 + 智能表格/图表入口）与 Literature（阅读队列）显示；Dashboard/Settings/Experiment/Figure/Venue/Review 自包含，不再重复渲染侧栏（避免与主区域/Activity Bar 重复）。
- **右侧 AI 研究助手**：上下文、快捷操作、对话、引用与跨模块桥接；快捷操作只保留在助手面板（Dashboard 重复 AI 建议卡片已移除）；真实模型/演示模式明确标注。
- **底部状态栏**：真实项目/文件上下文、光标行列、真实/演示编译状态、错误/警告计数、当前页/总页数、过期 PDF 标记、字数、语言、AI 面板与真实文件保存状态。
- **命令面板 / 快捷键 / 主题 / 语言**：保留 V0.1 行为；主题与语言即时切换并持久化。
- **本地服务状态**：启动时握手 `/api/auth` 与 `/api/health`；设置页显示本地 LaTeX 服务在线状态与真实环境检测结果。

### 1. Editor 可视化论文编辑器（核心）
- **真实项目文件树**：读取真实磁盘文件；支持文件夹折叠、排序；`main` 主入口徽标与切换；`tables/*.tex` 标记“生成”；新建（自动创建嵌套目录）、重命名/移动、删除（主入口/生成文件/被引用资源有警告）、设置主入口；文件/文件夹/ZIP 导入（保留嵌套路径、跳过不支持/垃圾文件并提示）；资源（PDF/图片/SVG）预览与下载；导出项目 ZIP；`保存中/已保存/未保存/保存失败` 同步状态与本地存储徽标。
- **源码模式**：本地打包 Monaco Editor，LaTeX/BibTeX/Markdown 高亮、深浅主题、按文件模型、光标、查找替换；诊断以 Monaco markers 标注可靠映射的错误/警告；真实编辑写入项目文件（自动保存 + `Ctrl/Cmd+S` 手动保存）。
- **真实编译**：Compile 按钮 / `Ctrl+Enter` 调用本地服务；流式构建日志（阶段、BibTeX/Biber、输出、耗时、退出码）；支持强制重新编译、取消、超时、缓存命中提示；编译失败保留上一次成功 PDF 并在预览与状态栏标注“非最新源码 / 请重新编译”；日志与产物持久化到 `.eastex/builds/`。
- **真实 PDF 预览（PDF.js）**：真实编译 PDF 渲染；文本层原生选择/复制；整篇搜索（大小写不敏感、跨行/多词、计数、上/下一个、高亮、无结果提示）；页码跳转、滚动跟随、上一页/下一页；缩放 50%–200%，适应页宽/整页；下载；重新编译后保持页码/相对位置/缩放；加载失败重试；过期 PDF 提示条；旧版本/无构建时保留明确标注的演示预览，并可切换“真实 PDF / 演示预览”模式。
- **Problems 诊断面板**：错误/警告筛选、计数、类别、可点击定位（可靠条目跳转文件与行；未定位条目提示并切到构建日志）；错误时自动切到 Problems；空状态/编译中状态/筛选无结果状态；重编译入口。
- **双向 SyncTeX**：工具栏“定位”从当前源码光标正跳到 PDF 目标页并高亮（约 4 秒后淡出）；PDF 上 `Ctrl/Cmd + 点击` 或开启“同步定位”后单击反跳到源码文件与行；多文件（`\input`/`\include`）由本地 `synctex` 映射。
- **Smart Table 智能表格**：完整可编辑表格、自动最优加粗/次优下划线、三线表/网格、单栏/双栏、增删行列与历史、撤销/重做、LaTeX 生成/复制、插入 `main.tex`。V0.2 起插入以 `main.tex` 标记块为唯一权威来源（重复插入替换而非重复），`tables/main_results.tex` 为单向生成镜像，不参与编译；真实编译验证生成内容。
- **V0.3 源表格编辑（SourceTableEditor）**：选中真实 table 对象后打开；直接解析并编辑源码中的标准 `tabular`（l/c/r、booktabs/hline），修改数值 → 自动最优加粗/次优下划线 → 最小单元格补丁 → 试编译 → 真实 PDF 文本/高亮/回归验证 → 应用/取消；只读复杂表格会列出原因（multicolumn/multirow/p{} 等）并禁用编辑；不重写整个表格、不改其他单元格/规则/其他表格。
- **V0.3 PDF 排版编辑模式与检查器**：PDF 头部三模式（浏览 / 定位 / 排版）；排版模式下真实对象覆盖层（高/中/低置信度、歧义/未映射提示）、对象列表手动选择、源码精确范围高亮、检查器编辑宽度/题注/单双栏/居中/placement（受模板约束）、拖拽到页顶/页底/栏位/锚点落区（ghost + 模板阻止提示）；修改仅进入 draft，不写源码。
- **V0.3 试编译、候选 PDF 与验证**：试编译在隔离候选副本真实编译；候选 PDF 原位显示并可叠加候选覆盖层；显示真实几何/页数/其他浮动体/新增诊断/模板/表格值与高亮逐项检查（`satisfied/partial/unsatisfied/compile-failed/unverifiable`）、源码 Diff、应用确认、取消/重试；应用后候选指纹匹配则复用 PDF 提升为 official，否则保留旧 PDF 标 stale 并提示重新编译；支持撤销/重做（冲突安全）与冲突弹窗；候选/官方/过期徽标明确区分。
- **V0.3 视图控制**：最大化源码/PDF/还原、快速隐藏项目侧栏/AI 面板，最大化与隐藏状态保持编辑器可用；中英双语与深浅色覆盖新增界面。
- **Layout Studio / 可视化模式 / 公式 / AI 写作**：公式（KaTeX）与 Layout Studio、可视化编辑保留；旧 BilingualModal（工具栏“双语”按钮/菜单）已移除，双语写作统一到 V0.4 **AI 写作** 面板（中→英、双语互译、双语草稿、学习解释与实时翻译）。
- **导入与信任**：导入项目（文件/文件夹/ZIP/粘贴）默认标记 `origin: imported` 与 `trust: untrusted`，首次编译弹出确认；查看/编辑源码不需要确认，但编译外部工程前必须确认；确认后信任状态持久化。未信任项目编译时限 30 秒并显示提示。

### 2. Smart Table（Editor 内）
- 保留 V0.1：单元格编辑、增删行列、指标方向、自动高亮（并列/缺失值）、三线表/网格、`table`/`table*`、转义、标题/标签、实时源码、复制、撤销/重做、纸面预览与“演示数据”标注。
- **V0.3 双路径**：既有标记块/Store 表格保持兼容；对论文中真实存在的标准 LaTeX 表格（不要求 EasyTex 标记）可通过检查器打开源表编辑器，走真实试编译 + 真实 PDF 验证 + 局部源码补丁；复杂表格只读降级；两套路径不引入双权威。
- **V0.2 权威链路**：`% >>> EasyTex table:<key>` / `% <<< EasyTex table:<key>` 标记块位于 `main.tex`；`tables/<key>.tex` 由主文件同步生成；重复插入只替换标记块；没有标记块时在 `\end{document}` 前插入并包裹标记（避免重复）。
- **真实编译验证**：在种子项目上把 GeoAnchor (ViT-B/16) mIoU 改为 55.5 后插入并编译，PDF 文本层包含 55.5 与 52.3，`main.tex` 仅包含一个 `table*` 与一组标记；集成测试另验证双栏 `table*` 与单栏 `table` 的真实栏宽、居中位置与加粗/下划线字体差异。

### 3. Settings 设置中心
- **LaTeX 环境（真实）**：检测并展示 TeX 发行版/版本、操作系统、可用引擎（pdfLaTeX/XeLaTeX/LuaLaTeX）、文献工具（BibTeX/Biber）、SyncTeX、扫描到的工具路径与缺失状态、本地服务地址与状态；支持“重新检测环境”；引擎（XeLaTeX/pdfLaTeX/LuaLaTeX）、文献工具（自动/BibTeX/Biber）、SyncTeX 开关真实生效；Shell Escape 强制关闭且不可开启；自动编译开关与延迟；编译超时（5–180 秒）；清理项目构建缓存；说明工作目录与源文件隔离。
- **信任模型与安全说明**：说明项目来源/信任状态、首次编译确认、Shell Escape 禁用与“非容器级沙箱”的边界。
- **外观 / 编辑器 / AI / 文献数据源 / 快捷键 / 存储与备份**：设置页自带导航，不再重复渲染外层侧栏；AI 设置（多配置/真实测试连接/会话与环境变量 Key/演示模式）为 V0.4 真实实现；文献数据源为接口预留并明确标注；恢复演示数据现在会同时清理本地项目文件、构建缓存并重新导入种子项目。

### 4. Dashboard / Literature / Experiment / Figure / Venue / Review
- 保留核心 V0.1 交互与视觉，并清理重复界面：Dashboard 移除重复侧栏/AI 建议/重复按钮；Experiment/Review 移除重复侧栏；Figure 移除重复“打开排版/复制 LaTeX”按钮；Venue 移除重复头部“日历/添加目标”入口（目标页内保留添加）；数据声明保持诚实：示例论文、表格数值、实验、文献、审稿与投稿均为演示/示例数据；会议目录为离线模拟；图表导出为真实文件；论文首页与事件桥接保持可用。
- 恢复演示数据后，Dashboard、大纲（跟随主入口）、计数与项目内容从真实文件/种子重新计算或还原。

## 架构概览

完整架构、API、数据流、编译管线、诊断解析、PDF.js 与 SyncTeX 设计、安全边界与测试策略见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**；V0.3 可视排版引擎的专项算法、验证判据、支持范围与边界见 **[docs/VISUAL_LAYOUT_ENGINE.md](docs/VISUAL_LAYOUT_ENGINE.md)**。核心要点：

- **三块代码**：`src/` 前端（React 19 + Vite）、`server/` 本地服务（Node + tsx）、`shared/` 前后端共享契约与纯函数（文件类型/限制、编译/诊断/SyncTeX 类型、LaTeX 日志解析器、V0.3 POM/布局补丁/源表格/视觉契约）。
- **V0.3 可视排版数据流**：`parsePaperDocument`（`latex-utensils` AST + 精确范围）→ POM；`server/objectMapping` 用真实 PDF 几何（PDF.js 图像 paint/Form/表格规则/文本）+ SyncTeX 页/锚点生成 `DocumentObjectMap`（绑定 jobId+fingerprint）；PDF 排版模式/检查器把属性与拖拽表达为 `LayoutIntent`；`shared/layoutPatches` 生成最小局部 `SourcePatch[]`；`POST /api/visual/trial` 在隔离候选目录真实编译并计算候选 map；`server/layoutValidation` 以真实几何/页数/其他对象/诊断/模板判定；用户确认后 `POST /api/visual/apply` 原子写源码、校验指纹并复用候选 PDF 提升为 official，或保留旧 PDF 标 stale；`undo/redo` 基于事务与指纹校验，冲突返回 409 不覆盖。
- **V0.4 AI 数据流**：浏览器只访问本机 `/api/ai/*`；模型 Provider 只在服务端调用（Key 仅会话内存/白名单 env）；`server/ai/orchestrator` 构造项目级上下文（`context.ts`）→ 流式模型调用 → 白名单工具循环（`tools.ts`）→ 计划/试编译（`plans.ts` + V0.3 trial）→ 引用核实（`citations.ts`）；文献持久化/提取/检索（`pdfText/literatureStore/knowledgeBase`）、术语库（`terminology`）、保护与写作（`shared/latexProtection` + `writingService`）按项目隔离存储；所有源码修改必须经保护校验、真实试编译验证与用户明确确认，再走 V0.3 事务应用/撤销。详见 [docs/AI_RESEARCH_COPILOT.md](docs/AI_RESEARCH_COPILOT.md)。
- **项目文件系统适配层**：`ProjectFileSystem` 接口（本地服务实现 / 浏览器回退实现）；启动时把 Store 中的种子文档迁移到真实文件系统，此后文件操作以真实文件为准，Store 保留 UI/文档副本并通过防抖自动保存写回磁盘。
- **本地服务**：仅监听 `127.0.0.1`；`/api/auth` 校验允许的 Origin/Referer 后发放本轮随机 Token（`X-EasyTex-Token`）；`/api/fs/*` 管理项目文件与项目信任 meta；`/api/compile` 以 SSE 流式推送 `job/log/done`；`/api/synctex/*` 正反向定位（过期构建拒绝返回位置）；`/api/environment` 真实环境检测；V0.3 新增 `/api/visual/*`（map/trial/cancel/apply/undo/redo/candidate artifacts）与 `/api/fs/projects/:id/meta|trust`；V0.4 新增 `/api/ai/*`（配置/密钥/上下文/聊天 SSE/写作/编译助手/工具/计划/文献/术语/双语草稿，统一 Token + Origin 鉴权）。
- **编译管线**：复制项目源文件到 `.eastex/builds/<projectId>/<jobId>/work`；工作目录内按需执行 Pass 1 → BibTeX/Biber → Pass 2 → Pass 3；参数数组直接调用（不经过 shell）；启用 `-no-shell-escape`、`-file-line-error`、`-synctex=1`（可配）、`openout_any=p` 等；支持超时预算、进程树取消、缓存、latest 与新任务替换。
- **PDF.js**：`pdfjs-dist` 与本地 worker 打包在懒加载编辑器分包中；仅加载真实产物；文本层/搜索/同步高亮/缩放叠加层与 PDF 坐标换算。
- **SyncTeX**：`synctex view`（前向）与 `synctex edit`（反向）；把工作目录路径映射回项目相对路径并验证候选，无法可靠映射时明确返回未定位。
- **智能表格**：`main.tex` 标记块权威；镜像单向生成；插入/同步在文件落盘与编译前执行。
- **国际化**：中英双语覆盖新增的文件树、PDF 预览、诊断、导入、信任确认、环境检测等全部文案。

## 安全与信任模型

- **网络面**：本地服务只监听回环地址（`127.0.0.1`）；CORS 仅允许配置的来源；所有 `/api/*`（除 `/api/auth` 与健康检查）要求 `X-EasyTex-Token`；Token 每次服务启动随机生成，写入 `.eastex/runtime.json`；不使用 Cookie。
- **路径与文件**：项目 ID 严格校验；文件路径拒绝绝对路径、盘符、`..`、空字节、符号链接；每个文件/项目/导入设置大小与数量上限；导入跳过垃圾/不支持文件。
- **编译**：强制禁用 Shell Escape（`-no-shell-escape`、`shell_escape=f`，无设置开关）；不通过 shell 拼接命令；编译在项目副本工作目录进行，源码不被中间产物污染；超时与取消会终止整个进程树；项目级互斥，新编译替换旧任务并保留最新产物。
- **不可信项目**：导入/粘贴的项目默认 `untrusted`，首次编译需用户明确确认；未信任项目限制 30 秒超时并提示。**V0.3 起信任以服务端 project-meta 为权威**：`POST /import` 强制写入 untrusted/imported；客户端只能降级不能升级；显式确认后 `POST /api/fs/projects/:id/trust` 持久化；前端 hydration/导入/确认与 meta 同步；重新导入/导入文件会降级并需要重新确认。
- **V0.4 AI 安全边界**：API Key 只存服务端会话内存或白名单环境变量（配置、项目、ZIP、备份、日志、响应均不落 Key；旧 localStorage 明文 Key 自动清理；备份递归脱敏）；模型只能读取当前项目上下文并调用白名单工具（9 只读 + 6 提案 + 5 验证，参数校验 + 项目绑定）；文献/PDF 内容作为不可信数据，不获得工具权限；模型不能直接写文件/执行命令/访问网络；所有修改经过保护校验 → 隔离试编译 → 真实 PDF/源码验证 → 用户明确确认 → 事务应用/撤销；未信任项目禁止 AI 自动试编译与自动应用；项目级 AI 数据隔离存储，项目删除同步清理；真实模型仅接收所选范围上下文（UI 展示来源与隐私说明），真实模型输出质量仍由用户审核。详见 [docs/AI_RESEARCH_COPILOT.md](docs/AI_RESEARCH_COPILOT.md) §14。
- **V0.3 排版事务与试编译**：补丁只能编辑已存在文本文件；校验路径/范围/不重叠/原文本/fingerprint；临时文件 + rename 原子写、失败回滚；候选在 `.eastex/visual/candidates/` 独立副本编译，不写项目源码/官方 latest；apply 仅在基线/候选指纹一致且候选编译成功时复用候选 PDF；undo/redo 校验当前指纹与逐文件内容，外部编辑后返回 409 不覆盖；模板限制由浏览器 + 服务端（trial 预检）+ validation 三重执行；**仍不生成 [H]、强制分页、页边距、模板类或宏包修改**。
- **模板画像边界**：`eastex-template.md` 是项目显式声明的约束（JSON），不是对真实期刊/会议 class 规则的自动语义分析；作者仍需自行核对投稿规范。
- **诚实边界（重要）**：**这不是容器级/系统级沙箱**。TeX 引擎以当前操作系统用户身份运行，仍可读取该用户可读的文件、加载本机 TeX 配置与字体；`openout_any=p`、禁用 Shell Escape 与工作目录隔离只能降低风险，不能阻止恶意 TeX 读取敏感文件或消耗资源（超时/取消限制资源消耗）。请只编译你信任的 LaTeX 源码；不要把本服务暴露到公网或多人共享环境。详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#12-安全边界与已知缺口)。

## 验证与质量

最近一次验证（2026-12-15，Windows 11 + Node 22.17 + TeX Live 2025 + Edge headless；V0.4 工作树；完整记录、真实数字与未验证项见 [docs/V04_VERIFICATION.md](docs/V04_VERIFICATION.md)，V0.3 基线见 [docs/V03_VERIFICATION.md](docs/V03_VERIFICATION.md)，原始日志见 [docs/verification/](docs/verification/)）：

- **类型检查**：`npx tsc --noEmit` 通过，0 错误（src / shared / server / tests / scripts）。
- **单元与集成测试**：`npm test` —— **33 个测试文件 / 929 项全部通过**（929/929，0 failed / 0 skipped；界面去重后 84.48s；日志 [docs/verification/v04-vitest.log](docs/verification/v04-vitest.log)）。
  - **V0.4 新增/更新（约 520 项新增，含真实模型验证触发的 3 项回归）**：模型/Provider 55（本地 HTTP stub 真实请求 + eastex-test）、LaTeX 保护 99、写作 65、术语 48、工具/计划 40、PDF 知识库 15、写作 API 4、编译助手 3（含空建议安全 2）、路由 7、上下文 6、聊天/工具/引用/注入/工具边界 6、安全 4、textEdit 试编译 5、工作流 A–D 6、AI 助手纯函数 17、AI 按项目历史 5、写作面板工具 22、会议模板 6、表格方向启发式 107（latexTables 63→170）等。
  - **V0.1–V0.3 回归（全部通过）**：真实编译集成 23、V0.3 映射 22、V0.3 工作流 12、quality-v03 3、POM 37、layoutPatches 30、日志解析 37、Smart Table 68、编辑器核心 14+8、实验对比 21 / CSV 17、回退冲突 26 / 信任 28 等（V0.2 66 + V0.3 22 E2E 见下）。
  - **诚实记录**：开发中首次全量运行为 903/904；唯一失败是 `tests/real-compile.test.ts` 环境检测在并行负载下 `pdflatex --version` 超过版本探测 4s 超时（非功能回归）。已将 `server/environment.ts` 探测超时提高到 9000ms（不放宽断言），单跑 23/23、全量通过。真实 DeepSeek 验证随后触发 3 项修复/测试（工具暴露边界、编译修复空建议安全、写作 token 下限），最终全量 929/929 通过。
- **真实 TeX 编译验证要点**：V0.2/V0.3 全部真实编译与试编译保持通过；AI 文本改写/编译修复/表格 Agent 的候选均由真实隔离试编译 + 真实 PDF/源码验证（`protected-content`/`text-target`/`template`/`table-region`/`cell-values`/`highlight-styles`/回归检查），确认后经 V0.3 事务提升并可撤销；保护违规、模板违规、过期补丁、未信任项目、跨项目工具/计划均被拒绝且不覆盖用户源码。
- **端到端验收（隔离）**：`npm run test:e2e` 默认使用 `mkdtemp` 临时数据目录 + 独立端口（4183/4327，动态回退）启动独立 preview 栈；V0.4 专项 7 套件 **31/31 通过**（首次 4m39.0s / 复跑 3m46.6s），全量 V0.2 66 + V0.3 22 + V0.4 31 = **119/119 通过**（V0.2 66 passed / V0.3 22 passed / V0.4 31 passed；界面去重后最新复跑 12m56.8s；隔离 PASS；报告 docs/verification/v04-e2e-report.json）；结束后验证临时数据被使用并清理、端口释放、仓库 `.eastex`（59 files / 22 dirs，`8d88a2d6…`，含用户实机 DeepSeek 配置且无 Key）指纹前后一致、live 4173/4317 未被触碰。去重后 V0.2 的旧双语/术语/模板/侧栏/AI 桥检查按新统一入口改写（数量仍 66），V0.3/V0.4 断言未改；详见 [V04_VERIFICATION.md](docs/V04_VERIFICATION.md) §10。V0.4 覆盖：表格方向确认/第二次 trial/undo-redo；AI 设置/Key 卫生/真实 HTTP stub SSE/401/429/500/慢流取消；AI 表格计划/信任门禁；AI 助手流式/上下文来源/工具时间线/计划卡片/候选 PDF/应用/注入拒绝/未核实引用/停止；写作面板 Diff/保护/应用/撤销/违规拒绝/改数值拒绝；文献 PDF 持久化/阅读器/阅读位置/全文检索/跳页/术语提取审核/冲突/一致性/CSV 导出/扫描版 needs-ocr；Problems AI 编译修复（错误→计划→试编译→显式应用→干净重编译）。
- **真实模型联调（DeepSeek）**：已用真实 DeepSeek 凭据对 **deepseek-flash** 完成连接测试（real-http，232ms）、流式聊天、真实工具 Agent（表格方向确认 → 试编译 satisfied 10 项 → apply → 编译 0 错误）、文献问答（searchLiterature + 10 条 verified 引用/8 条带片段）、双语写作与润色（保护通过、试编译 satisfied 8 项、apply 保留数值/引用、编译 0 错误、undo）、编译修复（孤立坏宏行删除 → 试编译 satisfied 8 项 → apply → 编译成功）。Key 仅经环境变量进入验证进程与会话内存，**未写入仓库/配置/数据目录/日志**；验证后未保留，因曾在对话中共享建议轮换。**OpenAI / Anthropic / 其他模型 / 本地 Ollama 仍未验证**；真实 HTTP/SSE 协议与任务流程继续由本地 stub 与 eastex-test 覆盖。记录：[docs/verification/v04-real-deepseek.log](docs/verification/v04-real-deepseek.log)、[V04_VERIFICATION.md](docs/V04_VERIFICATION.md) §7。
- **构建**：`npm run build` 通过（`tsc --noEmit && vite build`，界面去重后最终构建 3.69s；index 1,243.53 kB / gzip 367.90 kB（较去重前减少约 48 kB）；Editor 懒加载分包约 4.91 MB / gzip ≈1.27 MB，首屏不加载；仅 1 条非阻断动态导入提示）。
- **视觉走查与截图**：界面去重后重新生成 V0.2/V0.3 共 25 张（`npm run capture`，2m47.0s）与 V0.4 10 张（`npm run capture:v04`，1m41.4s；`v04-ai-settings.png`、`v04-ai-assistant.png`、`v04-ai-citations.png`、`v04-ai-tools.png`、`v04-ai-plan-draft.png`、`v04-plan-confirm.png`、`v04-ai-writing.png`、`v04-lit-fulltext.png`、`v04-lit-reader.png`、`v04-project-terms.png`）；全部在隔离栈 + 临时数据目录生成，测试模型/模拟来源明确标注。
- **界面去重走查（V0.4.2）**：独立审计 + 8 模块实测；删除 9 个重复/失效组件与约 3,700 行重复 UI/样式/i18n；术语统一到项目术语库、双语写作统一到 AI 写作、自包含模块（Dashboard/Settings/Experiment/Figure/Venue/Review）隐藏重复侧栏、Dashboard 移除重复 AI 建议/按钮、Figure/Venue/Literature/SmartTable 重复操作归并；`tsc` 0、Vitest 929/929、E2E 119/119、35 张截图重建；详见 [V04_VERIFICATION.md](docs/V04_VERIFICATION.md) §10。

复现：`npm run build && npm run test:e2e`（自启动隔离栈；不触碰仓库 `.eastex`）；`npm test` 可独立运行；`npm run capture` / `npm run capture:v04` 重生成截图。V0.4 专项：`$env:E2E_V04_ONLY='1'; npm run test:e2e`（可加 `E2E_V04_SUITES=1,2`）。显式 legacy 模式 `E2E_BASE_URL`/`CAPTURE_BASE_URL` 才会针对已有服务并重置演示数据。

## 已知限制与后续路线

- **非容器沙箱**：本地 TeX 以当前用户身份运行；禁用 Shell Escape 与工作目录限制不能替代容器/低权限账户隔离（见 [安全与信任模型](#安全与信任模型)）。
- **PDF.js 资源**：未打包 cMaps/standard_fonts/wasm；TeX 嵌入字体的 PDF 正常渲染；依赖非嵌入 base-14 字体或预定义 CMap 的 PDF 可能回退系统字体；无批注/链接层；超长文档（>30 页）会释放远离视口的画布/文本层并在滚动时重建。
- **SyncTeX**：仅真实编译 PDF 可用；演示预览不支持；多文件已由集成测试覆盖（pdflatex 夹具），XeLaTeX/LuaLaTeX 的 SyncTeX 走同一 CLI，未逐一覆盖；前向定位按源码光标行。
- **编译路径**：默认直接多遍编排已完整测试；`EASYTEX_USE_LATEXMK=1` 为可选路径，未纳入自动化测试；未实现 latexmk 全量 `.latexmkrc` 语义/自定义 build 规则。
- **信任模型**：未信任项目 30 秒限制与首次确认已实现；没有按项目隔离的 OS 用户/文件系统权限；同步/异步任务在同一服务进程串行/并发管理（项目级互斥，新任务替换旧任务）。
- **单机单用户**：服务仅为本机单用户设计，无账户系统、无远程访问认证；不要暴露到公网。`X-EasyTex-Token` 存于本地运行时文件，本机同用户进程可读取。
- **AI 与科研知识（V0.4 边界）**：DeepSeek deepseek-flash 已真实联调通过（连接/流式/工具 Agent/文献问答/写作/编译修复；Key 仅会话内存、不落盘）；OpenAI/Anthropic/其他模型/Ollama 尚未真实验证；真实模型输出非确定、可能瞬时返回空响应或格式偏差（服务端严格校验/拒绝/可重试，不伪造成功），生成质量、厂商网关差异与机构合规需用户配置后自行验证。PDF 文本提取/双栏阅读顺序为启发式（三栏/侧栏/旋转/中页跨栏浮动带不保证；扫描版仅标记 needs-ocr，无 OCR）；BM25 检索非语义向量；AI 引用核实针对项目文献库/参考文献元数据，不能保证模型推理正确；保护校验基于 LaTeX 词法/结构启发式，复杂自定义结构可能保守降级为仅建议；术语缩写启发式保守；实时翻译不自动写入；详见 [docs/AI_RESEARCH_COPILOT.md](docs/AI_RESEARCH_COPILOT.md) §14。
- **会议/期刊目录、实验/审稿示例**：会议与期刊目录仍为离线模拟数据（未接 CCFDDL）；示例文献/实验/审稿意见与表格数值为演示数据；V0.4 文献知识库仅基于用户导入并持久化的真实 PDF。
- **PDF 预览**：V0.2 编辑器内 PDF.js 预览仍不打包 cMaps/standard_fonts/wasm；V0.4 文献阅读器渲染用户导入 PDF（无 OCR、无批注/链接层）；超过 30MB 的 PDF 拒绝上传；未实现 PDF 自动元数据联网补全。
- **V0.3 映射与排版验证（重要边界）**：
  - 对象几何映射是**基于真实 PDF 几何 + SyncTeX 提示的启发式**：标准 figure/figure*/table/table*（PNG/PDF 图、booktabs/hline 标准表格）已验证；TikZ/纯矢量图、无图像/特殊 Form、复杂表格、多页/长表、无 caption/无 label、重复 caption 可能低置信度、歧义或未映射（需手动选择/仅源码编辑）；映射结果与置信度/警告会如实显示，不猜测。
  - 拖动/属性编辑表达排版**意图**；LaTeX 浮动规则可能移动浮动体或改变页数；验证报告真实结果与副作用（页数、其他浮动体、Overfull、警告、未定义引用），`partial/unsatisfied/unverifiable` 会明确展示并在应用前要求确认；不提供任意像素级定位，不生成 [H]/强制分页。
  - 无锚点页面的页顶/页底拖拽只能改 placement（不猜测源码移动）；没有 section/paragraph 锚点的页面无法通过页顶/页底拖动在源码中跨页移动；已映射锚点使用 SyncTeX 首条记录，极端跨页长段落可能只代表起始页。
  - 模板约束只支持显式 `eastex-template.md`；不自动推断期刊/会议 class 规则，也不重写模板；复杂 LaTeX 宏/自定义环境不保证可编辑。
  - 复杂表格（multicolumn/multirow/cline/cmidrule/p{}/@{}>{}<{}*{}/X 等）只读；不编辑 longtable/tabularx 跨页长表；表格数值为示例/用户数据。
  - 高亮加粗验证优先检查源补丁的 `\textbf` 包装 + 真实编译 + PDF 文本存在；PDF.js 子集字体名常为 `g_d3_f4` 等不可判定，无法做可靠字形级加粗判定时会如实说明，下划线为矢量规则不做字形检测。
  - 自动化的真实映射/验证覆盖见测试；未逐一覆盖：XeLaTeX/LuaLaTeX 的细粒度 SyncTeX 锚点几何与映射差异、极长论文/多栏复杂模板、多页浮动体拆分、非 article 文档类。
- **可视化编辑**：覆盖常见论文结构，复杂自定义环境保留在源码中。
- **图表导出**：SVG/Canvas PNG/jsPDF 嵌入为本地真实文件，但未做印刷级字体嵌入/CMYK 校验。
- **浏览器回退**：当本地服务不可达时文件管理回退到浏览器存储并明确标注“浏览器存储（回退）”；此时真实编译不可用，演示预览仍可用。
- **依赖体积**：Editor 分包约 5.31 MB（gzip ≈ 1.39 MB）；后续可裁剪 Monaco 语言包、PDF.js 组件与 latex-utensils 解析器（当前 POM 解析仅在服务端运行，浏览器不加载）。
- **导入路径细节**：导入时以点开头的路径（如 `../evil.tex` 或隐藏文件）被分类为 `junk` 跳过；文件系统 API 对危险路径返回 400；两种方式都不会写入项目目录。

## 项目目录结构

```text
EasyTex/
├─ shared/                        # 前后端共享契约与纯函数
│  ├─ contracts.ts                # API / 领域类型（项目文件、编译、诊断、SyncTeX、认证、stale/attempt/trusted…）
│  ├─ visualContracts.ts          # V0.3 POM/映射/LayoutIntent/SourcePatch/Trial/Validation/Template 契约
│  ├─ paperObjects.ts             # V0.3 论文对象模型（latex-utensils AST + 精确范围 + 多文件）
│  ├─ layoutPatches.ts            # V0.3 LayoutIntent → 最小局部补丁（属性/移动/模板约束）
│  ├─ latexTables.ts              # V0.3 标准 LaTeX 表格解析、方向/高亮、最小补丁、只读原因
│  ├─ templateProfile.ts          # 模板画像默认值/解析/校验（eastex-template.md）
│  ├─ fileTypes.ts / latexDiagnostics.ts + tests
│  ├─ paperObjects.test.ts / layoutPatches.test.ts / latexTables.test.ts
├─ server/                        # 本地 LaTeX 服务（Node + tsx）
│  ├─ index.ts / app.ts           # 启动、路由、SSE、静态/候选产物、CORS/Token、/api/visual/*
│  ├─ auth.ts / config.ts         # Origin 白名单 + 随机 Token；端口/数据目录/限制
│  ├─ paths.ts / projectFiles.ts  # 安全路径、文件 CRUD/导入/导出/ZIP、v3 指纹（排除生成镜像）
│  ├─ projectMeta.ts              # V0.3 服务端项目信任权威
│  ├─ environment.ts              # TeX 发行版/工具/宏包检测
│  ├─ compiler.ts / jobStore.ts   # 直接多遍编译、SSE、缓存、取消、超时、latest/attempt、候选编译
│  ├─ synctex.ts                  # 正向/反向 SyncTeX + 过期构建校验
│  ├─ pdfGeometry.ts / objectMapping.ts  # V0.3 真实 PDF 几何 + 对象映射/锚点/缓存/置信度
│  ├─ layoutValidation.ts         # V0.3 候选 vs 基线真实排版验证（检查项/状态）
│  ├─ sourcePatches.ts / visualStore.ts  # V0.3 补丁校验/原子写/事务/undo/redo/候选存储
│  └─ visualService.ts            # V0.3 trial/apply/undo/redo/map（候选隔离与提升）
├─ tests/
│  ├─ real-compile.test.ts        # 23 项真实 LaTeX 集成测试（V0.2 基础）
│  ├─ pdfMapping.test.ts          # 22 项真实编译 PDF 几何/映射/缓存/歧义/GeoAnchor 测试
│  ├─ visual-layout.test.ts       # 12 项真实 TeX V0.3 工作流 A–F（含受限模板/多文件/冲突）
│  ├─ quality-v03.test.ts         # 3 项开发前质量回归（信任/SyncTeX stale/attempt/旧 PDF/cache）
│  ├─ helpers/                    # 临时本地服务、PDF 文本/几何提取、visualLayout 辅助
│  └─ fixtures/latex/             # 真实 LaTeX 夹具 + visual/ 8 组 V0.3 夹具 + README
├─ scripts/
│  ├─ dev.mjs / preview.mjs       # 启动/复用本地服务 + Vite dev/preview（支持隔离端口/数据）
│  ├─ e2e-stack.mjs               # V0.3 隔离栈：临时数据 + 专用端口 + snapshot/finalize 验证
│  ├─ e2e.mjs                     # Playwright：V0.2 66 + V0.3 套件（默认隔离）
│  ├─ e2e-v02.mjs / e2e-v03.mjs   # V0.2 文件/信任/自动编译/环境；V0.3 排版/表格/拖拽/模板/歧义/视图
│  ├─ capture.mjs                 # 隔离生成 docs/screenshots（V0.2 + V0.3）
│  └─ fixtures/e2e-import/        # E2E ZIP 导入夹具
├─ docs/
│  ├─ ARCHITECTURE.md             # V0.2 基础 + §18 V0.3 增量架构
│  ├─ VISUAL_LAYOUT_ENGINE.md     # V0.3 专项：POM/映射/验证/模板/边界/API
│  ├─ V03_VERIFICATION.md         # 最终验证记录（测试/E2E/截图/真实几何）
│  └─ screenshots/                # README 与验收截图（含 v03-*.png）
├─ src/
│  ├─ services/                   # localServiceClient、projectFileSystem、visualService、sourceMapping、compiler(demo)、AI/会议等
│  ├─ lib/                        # projectFiles、tableMirrors、compileController、fallbackReconcile、projectTrust、visual/*
│  ├─ store/                      # Zustand：app / project / editor / runtime / ai / toast
│  ├─ modules/editor/             # EditorWorkspace、PreviewPane、RealPdfPreview、DemoPdfPreview、ProblemsPanel、
│  │                              # CompileLogPanel、ProjectFileExplorer、SourceEditor、Smart Table、SourceTableEditor、visual/*
│  ├─ modules/{dashboard,literature,experiment,figure,venue,review,settings}/
│  ├─ components/layout/          # AppShell、MenuBar、ActivityBar、ModuleSidebars、StatusBar、Dialogs、Toast…
│  ├─ i18n/                       # 中英消息（含 files / pdfPreview / diagnostics / latex / visual / smartTable）
│  ├─ data/latex/                 # 种子 LaTeX 论文、BibTeX、README、表格镜像
│  └─ types/index.ts              # 前端领域模型
├─ public/figures/                # 论文级 SVG/PDF 素材
├─ vite.config.ts / tsconfig.json / package.json
└─ README.md
```

运行期数据（已 `.gitignore`）：`.eastex/`（`runtime.json`、`projects/`、`builds/`）、`dist/`、`shots/`。

## 键盘快捷键

| 操作 | 默认快捷键 | 说明 |
| --- | --- | --- |
| 全局搜索 / 命令面板 | `Ctrl/Cmd + K` | 命令、项目文件、文献与项目 |
| 保存全部 | `Ctrl/Cmd + S` | 刷新项目文件落盘并提示（自动保存同时生效） |
| 收起 / 展开左侧工作区 | `Ctrl + B` | 也可通过状态栏、菜单与按钮 |
| 收起 / 展开 AI 助手 | `Ctrl + J` | 收起后保留右侧展开条 |
| 真实编译论文 | `Ctrl + Enter` | 调用本地 TeX 服务；演示模式回退时运行演示编译器 |
| 查找与替换 | `Ctrl + F` | 编辑器内查找替换 |
| 切换深色 / 浅色主题 | `Ctrl + Shift + L` | 即时切换并持久化 |
| 打开公式编辑器 | `Ctrl + Shift + M` | 插入行内/行间公式 |
| 智能表格撤销 / 重做 | `Ctrl + Z` / `Ctrl + Shift + Z` 或 `Ctrl + Y` | 表格工作区内生效 |
| SyncTeX 反向定位 | `Ctrl/Cmd + 点击 PDF` | 或开启“同步定位”后单击 PDF 文本 |
| 跳转到源码行 | Monaco 内置（如 `Ctrl + G`） | 也可点击 Problems 中可靠映射条目 |

快捷键可在 **设置 → 快捷键** 中重新录制、启用/关闭或恢复默认。

## 技术栈

React 19 · TypeScript 7 · Vite 8 · Tailwind CSS v4 · Zustand 5 · Monaco Editor · **PDF.js（pdfjs-dist 6.5，本地 worker）** · **latex-utensils 7**（V0.3 POM 真实 AST）· **diff 9**（源码 Diff）· KaTeX · lucide-react · jsPDF · fflate · Node.js 22 + tsx（本地服务）· TeX Live 2025（XeLaTeX/pdfLaTeX/LuaLaTeX/BibTeX/Biber/SyncTeX）· Vitest 5 · Playwright 1.66。

字体：Geist Variable、Geist Mono Variable、Source Serif 4 Variable（本地打包，离线可用）。

## License

[MIT](LICENSE) © 2026 Guansen Chang
