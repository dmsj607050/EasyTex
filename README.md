# EasyTex V0.2 — Real LaTeX Engine

> **Write like Word. Typeset like LaTeX. Research with AI.**

EasyTex 是面向科研人员的 AI 原生科研集成开发环境（AI-Native Research IDE）。V0.1 用完整可交互原型搭好了项目工作台；**V0.2 把核心链路换成真实能力**：真实本地项目文件系统、本地 TeX Live 编译服务、PDF.js 真实 PDF 预览、真实编译日志与问题诊断、双向 SyncTeX、智能表格真实编译校验，以及真实 LaTeX 集成测试与端到端验收。

> V0.1 的主要功能与交互全部保留；仍为模拟的能力（AI 助手、会议目录、示例文献/实验/审稿数据）继续在界面中逐处标注“演示/模拟”，**不会把模拟结果冒充成真实结果**。能力清单见下方 [真实能力 vs 模拟能力](#真实能力-vs-模拟能力)。

![EasyTex V0.2 Editor — real PDF.js preview with build log](docs/screenshots/editor-real.png)

## V0.2 新增能力一览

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
| 文档与测试 | 本 README、[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)、真实 LaTeX 集成测试 23 项、解析单元测试 37 项、Playwright E2E 66 项 | 见 [验证与质量](#验证与质量) |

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
npm test           # 全部 Vitest：188 项 / 7 个文件（含 23 项真实 LaTeX 集成测试，约 70–90 秒）
npm run test:latex # 只跑真实 LaTeX 集成测试（tests/real-compile.test.ts，23 项）

# 端到端验收（先运行 npm run preview，另开终端；默认针对 http://127.0.0.1:4173）
npm run test:e2e   # Playwright 66 项；会先在设置中“恢复演示数据”以获得干净的种子项目与构建缓存
# 针对开发服务器：
# PowerShell: $env:E2E_BASE_URL='http://127.0.0.1:5173'; npm run test:e2e
npm run capture    # 重新生成 docs/screenshots 截图（需先启动 preview）
```

可选环境变量：`EASYTEX_DATA_DIR`（数据目录，默认 `.eastex/`）、`EASYTEX_SERVICE_PORT`（默认 4317）、`EASYTEX_ALLOWED_ORIGINS`（逗号分隔的允许来源，默认包含 5173/4173 的 127.0.0.1 与 localhost）、`EASYTEX_USE_LATEXMK=1`（启用可选的 latexmk 路径，默认走直接多遍编排）、`E2E_BASE_URL`、`CAPTURE_BASE_URL`。

> **注意**：`npm run test:e2e` 会通过界面“恢复演示数据”，清理本地 `.eastex` 中当前演示项目的文件与构建缓存并重新导入种子项目；如你本地有要保留的演示改动，请先导出项目 ZIP 或备份 `.eastex/`。测试脚本使用本机 Edge headless；若环境无 Edge，可把 `scripts/e2e.mjs` 的 `channel: 'msedge'` 改为 `chromium.launch()` 并安装 Playwright Chromium。

首次打开会自动载入完整示例项目 **GeoAnchor**（开放词汇遥感分割 / CVPR 2027 模拟投稿）到真实文件系统，并附带 LumiNet、Sketch2Mesh 两个轻量项目。项目文件位于 `.eastex/projects/`，编译产物位于 `.eastex/builds/`（均已加入 `.gitignore`）。

## 界面预览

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

更多截图见 [`docs/screenshots/`](docs/screenshots/)：`experiment.png`、`venue-detail.png`、`settings.png`、`settings-en.png`、`dashboard-1280.png` 等。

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
| AI 助手 | 模拟 | 本地规则 + 项目上下文；不调用真实模型，界面持续标注“演示模式/演示数据” |
| 会议/期刊目录 | 模拟 | 离线模拟数据，未连接 CCFDDL；详情显示模拟数据源与更新时间 |
| 文献/实验/审稿/项目内容 | 示例数据 | 示例论文、实验、审稿意见与决定不对应真实研究或投稿；表格数值为演示数据 |
| 文献 PDF 导入预览 | 会话内 | 浏览器会话对象 URL；刷新后仅保留元数据 |
| Shell Escape | **强制禁用** | `-no-shell-escape` + `shell_escape=f`；不提供开关，无法通过设置开启 |

## 功能总览

### 全局工作台
- **菜单栏**：File / Edit / View / Research / Tools / Help；File 支持新建、导入（文件/文件夹/ZIP/粘贴）、导出项目 ZIP；Tools 提供自动编译开关与清理项目构建缓存；其余菜单项连接到真实操作或明确提示。
- **Activity Bar**：Dashboard、Editor、Literature、Experiment、Figure、Venue、Review、Settings 八个模块。
- **左侧工作区**：Editor 中为真实项目文件树（含嵌套目录、主入口/生成镜像徽标、资源预览、导入/导出、本地保存状态）+ 章节大纲 + 智能表格/图表入口；其余模块保留各自的导航与概览。
- **右侧 AI 研究助手**：上下文、快捷操作、对话、引用与跨模块桥接；明确标注模拟。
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
- **Layout Studio / 可视化模式 / 公式 / 双语**：保留 V0.1 全部交互；公式（KaTeX）与双语写作仍为本地辅助（双语明确标注演示）；Layout Studio 的拖拽/意图/LaTeX 片段与可视化编辑写回源码。
- **导入与信任**：导入项目（文件/文件夹/ZIP/粘贴）默认标记 `origin: imported` 与 `trust: untrusted`，首次编译弹出确认；查看/编辑源码不需要确认，但编译外部工程前必须确认；确认后信任状态持久化。未信任项目编译时限 30 秒并显示提示。

### 2. Smart Table（Editor 内）
- 保留 V0.1：单元格编辑、增删行列、指标方向、自动高亮（并列/缺失值）、三线表/网格、`table`/`table*`、转义、标题/标签、实时源码、复制、撤销/重做、纸面预览与“演示数据”标注。
- **V0.2 权威链路**：`% >>> EasyTex table:<key>` / `% <<< EasyTex table:<key>` 标记块位于 `main.tex`；`tables/<key>.tex` 由主文件同步生成；重复插入只替换标记块；没有标记块时在 `\end{document}` 前插入并包裹标记（避免重复）。
- **真实编译验证**：在种子项目上把 GeoAnchor (ViT-B/16) mIoU 改为 55.5 后插入并编译，PDF 文本层包含 55.5 与 52.3，`main.tex` 仅包含一个 `table*` 与一组标记；集成测试另验证双栏 `table*` 与单栏 `table` 的真实栏宽、居中位置与加粗/下划线字体差异。

### 3. Settings 设置中心
- **LaTeX 环境（真实）**：检测并展示 TeX 发行版/版本、操作系统、可用引擎（pdfLaTeX/XeLaTeX/LuaLaTeX）、文献工具（BibTeX/Biber）、SyncTeX、扫描到的工具路径与缺失状态、本地服务地址与状态；支持“重新检测环境”；引擎（XeLaTeX/pdfLaTeX/LuaLaTeX）、文献工具（自动/BibTeX/Biber）、SyncTeX 开关真实生效；Shell Escape 强制关闭且不可开启；自动编译开关与延迟；编译超时（5–180 秒）；清理项目构建缓存；说明工作目录与源文件隔离。
- **信任模型与安全说明**：说明项目来源/信任状态、首次编译确认、Shell Escape 禁用与“非容器级沙箱”的边界。
- **外观 / 编辑器 / AI / 文献数据源 / 快捷键 / 存储与备份**：保留 V0.1；AI 与文献数据源仍为接口预留并明确标注；恢复演示数据现在会同时清理本地项目文件、构建缓存并重新导入种子项目。

### 4. Dashboard / Literature / Experiment / Figure / Venue / Review
- 保留 V0.1 全部交互与视觉；数据声明保持诚实：示例论文、表格数值、实验、文献、审稿与投稿均为演示/示例数据；会议目录为离线模拟；图表导出为真实文件；论文首页、工作台快捷操作与事件桥接保持可用。
- 恢复演示数据后，Dashboard、大纲（跟随主入口）、计数与项目内容从真实文件/种子重新计算或还原。

## 架构概览

完整架构、API、数据流、编译管线、诊断解析、PDF.js 与 SyncTeX 设计、安全边界与测试策略见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**。核心要点：

- **三块代码**：`src/` 前端（React 19 + Vite）、`server/` 本地服务（Node + tsx）、`shared/` 前后端共享契约与纯函数（文件类型/限制、编译/诊断/SyncTeX 类型、LaTeX 日志解析器）。
- **项目文件系统适配层**：`ProjectFileSystem` 接口（本地服务实现 / 浏览器回退实现）；启动时把 Store 中的种子文档迁移到真实文件系统，此后文件操作以真实文件为准，Store 保留 UI/文档副本并通过防抖自动保存写回磁盘。
- **本地服务**：仅监听 `127.0.0.1`；`/api/auth` 校验允许的 Origin/Referer 后发放本轮随机 Token（`X-EasyTex-Token`）；`/api/fs/*` 管理项目文件；`/api/compile` 以 SSE 流式推送 `job/log/done`；`/api/synctex/*` 正反向定位；`/api/environment` 真实环境检测。
- **编译管线**：复制项目源文件到 `.eastex/builds/<projectId>/<jobId>/work`；工作目录内按需执行 Pass 1 → BibTeX/Biber → Pass 2 → Pass 3；参数数组直接调用（不经过 shell）；启用 `-no-shell-escape`、`-file-line-error`、`-synctex=1`（可配）、`openout_any=p` 等；支持超时预算、进程树取消、缓存、latest 与新任务替换。
- **PDF.js**：`pdfjs-dist` 与本地 worker 打包在懒加载编辑器分包中；仅加载真实产物；文本层/搜索/同步高亮/缩放叠加层与 PDF 坐标换算。
- **SyncTeX**：`synctex view`（前向）与 `synctex edit`（反向）；把工作目录路径映射回项目相对路径并验证候选，无法可靠映射时明确返回未定位。
- **智能表格**：`main.tex` 标记块权威；镜像单向生成；插入/同步在文件落盘与编译前执行。
- **国际化**：中英双语覆盖新增的文件树、PDF 预览、诊断、导入、信任确认、环境检测等全部文案。

## 安全与信任模型

- **网络面**：本地服务只监听回环地址（`127.0.0.1`）；CORS 仅允许配置的来源；所有 `/api/*`（除 `/api/auth` 与健康检查）要求 `X-EasyTex-Token`；Token 每次服务启动随机生成，写入 `.eastex/runtime.json`；不使用 Cookie。
- **路径与文件**：项目 ID 严格校验；文件路径拒绝绝对路径、盘符、`..`、空字节、符号链接；每个文件/项目/导入设置大小与数量上限；导入跳过垃圾/不支持文件。
- **编译**：强制禁用 Shell Escape（`-no-shell-escape`、`shell_escape=f`，无设置开关）；不通过 shell 拼接命令；编译在项目副本工作目录进行，源码不被中间产物污染；超时与取消会终止整个进程树；项目级互斥，新编译替换旧任务并保留最新产物。
- **不可信项目**：导入/粘贴的项目默认 `untrusted`，首次编译需用户明确确认；未信任项目限制 30 秒超时并提示。信任后按普通项目编译。
- **诚实边界（重要）**：**这不是容器级/系统级沙箱**。TeX 引擎以当前操作系统用户身份运行，仍可读取该用户可读的文件、加载本机 TeX 配置与字体；`openout_any=p`、禁用 Shell Escape 与工作目录隔离只能降低风险，不能阻止恶意 TeX 读取敏感文件或消耗资源（超时/取消限制资源消耗）。请只编译你信任的 LaTeX 源码；不要把本服务暴露到公网或多人共享环境。详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#12-安全边界与已知缺口)。

## 验证与质量

最近一次验证（2026-12-15，Windows 11 + Node 22.17 + TeX Live 2025 + Edge headless；生产构建 `dist/`）：

- **类型检查**：`npx tsc --noEmit` 通过，0 错误（含 `src/`、`shared/`、`server/`、`tests/`）。
- **单元与集成测试**：`npm test` —— **7 个测试文件 / 188 项全部通过**（约 70 秒）：
  - `tests/real-compile.test.ts`：**23 项真实 LaTeX 集成测试**（约 66 秒）——启动临时数据目录的本地服务，真实调用 TeX Live 2025：
    - 环境检测（发行版、8 个工具、引擎、文献工具、SyncTeX、宏包、Shell Escape 策略）；
    - 认证与安全（Origin/Token/CORS、路径穿越/绝对路径/盘符拒绝、真实 `\write18` 不产生文件、Shell Escape 禁用）；
    - 真实文件系统（嵌套导入、读写/重命名/删除/清理、ZIP 导出字节一致、主入口识别、项目删除清空文件与产物）；
    - 真实编译夹具：article（pdfLaTeX）、双栏 Unicode（XeLaTeX）、数学（LuaLaTeX）、PNG+PDF 图片、BibTeX、Biber/biblatex、多文件 `\input`/`\include` + 真实 SyncTeX 正反向、Smart Table（标记替换、PDF 文本与加粗/下划线字体、`table*` vs `table` 真实几何）、错误/缺失宏包/缺失图片/子文件行号映射、Overfull 映射；
    - 编译编排（缓存命中、强制重建、latest、取消死循环、超时与旧 PDF 保留、ZIP 导出再导入编译）。
  - `shared/latexDiagnostics.test.ts`：37 项日志解析测试（真实 TeX 日志片段，含 epstopdf 抑制、续行、汇总去重、字体/文献/多文件/保守未定位策略）；
  - 现有 V0.1 测试：智能表格 LaTeX 68、实验对比 21、CSV 17、编辑器核心 14、编辑器辅助 8。
- **端到端验收**：`npm run test:e2e` 对**生产 preview 构建**执行 —— **66 / 66 项全部通过，0 控制台错误**。覆盖：
  - V0.1 全模块（8 模块导航、首页、搜索/任务、AI 桥接、命令面板、侧栏/AI 面板、主题/语言、项目创建/模板/粘贴导入、文献/实验/图表/投稿/审稿/设置/备份/恢复演示数据、响应式 1280/1440/1920、持久化）；
  - 真实编译流式日志与 PDF.js：日志在编译中实时到达、最终状态 success/warning、`data-source=local`、真实 PDF 渲染、文本层、原生文本选中、翻页、缩放、适应页宽 394px vs 适应整页 305px、搜索 `1 / 21`、下载 PDF；
  - SyncTeX：源码第 61 行前向定位到第 2 页并高亮；PDF 点击 “Introduction” 反向跳到 `main.tex` 第 23 行；
  - 诊断与恢复：注入 `\badmacro` → 构建失败、Problems 自动激活并映射 `main.tex:138`、点击跳到第 138 行、保留旧 PDF 并显示过期提示；撤销后重编译恢复、过期提示清除；
  - 智能表格真实校验：编辑 55.5 → 插入 → 编译 → 真实 PDF 文本含 55.5/52.3；`main.tex` 仅一个 `table*` 与一组标记；镜像同步；
  - 文件系统：恢复演示数据还原种子文件并清空缓存；文件树嵌套/徽标/本地同步；新建、重命名/移动、手动设主入口与恢复、删除（磁盘/树/Store 一致）；PDF 资源预览与下载；导出 ZIP（8 个条目）；ZIP 导入保留嵌套目录、检测主入口、PDF 资产；未信任项目编译弹出确认，确认后真实编译含 BibTeX 引用与图片；自动编译（保存后去抖重建并更新 PDF 标题）；环境检测/Shell Escape 策略展示/清理构建缓存；恢复演示数据清理导入项目文件与构建；
  - 无控制台错误（每套件断言）。
- **构建**：`npm run build` 通过（`tsc --noEmit && vite build`，4.4 秒）。Editor 懒加载分包约 **5.09 MB（gzip ≈ 1.34 MB）**，含本地 Monaco 与 PDF.js/worker；首屏不加载；后续可裁剪 Monaco 语言包。PDF.js worker 作为独立资源随构建输出（无 CDN/运行时外部请求）。
- **视觉走查**：深色/浅色、中文/English、1280×800 / 1440×900 / 1920×1080 截图，见 [`docs/screenshots/`](docs/screenshots/)。

复现：`npm run build && npm run preview`，另开终端 `npm run test:e2e`；`npm test` 可独立运行；`npm run capture` 重新生成截图。E2E 会先恢复演示数据，结束时同样恢复干净种子状态。

## 已知限制与后续路线

- **非容器沙箱**：本地 TeX 以当前用户身份运行；禁用 Shell Escape 与工作目录限制不能替代容器/低权限账户隔离（见 [安全与信任模型](#安全与信任模型)）。
- **PDF.js 资源**：未打包 cMaps/standard_fonts/wasm；TeX 嵌入字体的 PDF 正常渲染；依赖非嵌入 base-14 字体或预定义 CMap 的 PDF 可能回退系统字体；无批注/链接层；超长文档（>30 页）会释放远离视口的画布/文本层并在滚动时重建。
- **SyncTeX**：仅真实编译 PDF 可用；演示预览不支持；多文件已由集成测试覆盖（pdflatex 夹具），XeLaTeX/LuaLaTeX 的 SyncTeX 走同一 CLI，未逐一覆盖；前向定位按源码光标行。
- **编译路径**：默认直接多遍编排已完整测试；`EASYTEX_USE_LATEXMK=1` 为可选路径，未纳入自动化测试；未实现 latexmk 全量 `.latexmkrc` 语义/自定义 build 规则。
- **信任模型**：未信任项目 30 秒限制与首次确认已实现；没有按项目隔离的 OS 用户/文件系统权限；同步/异步任务在同一服务进程串行/并发管理（项目级互斥，新任务替换旧任务）。
- **单机单用户**：服务仅为本机单用户设计，无账户系统、无远程访问认证；不要暴露到公网。`X-EasyTex-Token` 存于本地运行时文件，本机同用户进程可读取。
- **AI / 会议 / 文献 / 实验 / 审稿**：仍为本地模拟/示例；真实模型与 CCFDDL/Crossref 等接入留待后续（接口与演示标注已就绪）。
- **文献 PDF 预览**：仍为会话内临时对象 URL；刷新后仅保留元数据；未实现全文检索/批注。
- **可视化编辑**：覆盖常见论文结构，复杂自定义环境保留在源码中。
- **图表导出**：SVG/Canvas PNG/jsPDF 嵌入为本地真实文件，但未做印刷级字体嵌入/CMYK 校验。
- **浏览器回退**：当本地服务不可达时文件管理回退到浏览器存储并明确标注“浏览器存储（回退）”；此时真实编译不可用，演示预览仍可用。
- **依赖体积**：Editor 分包约 5.09 MB（gzip ≈ 1.34 MB）；后续可裁剪 Monaco 语言包与 PDF.js 组件。
- **导入路径细节**：导入时以点开头的路径（如 `../evil.tex` 或隐藏文件）被分类为 `junk` 跳过；文件系统 API 对危险路径返回 400；两种方式都不会写入项目目录。

## 项目目录结构

```text
EasyTex/
├─ shared/                        # 前后端共享契约与纯函数
│  ├─ contracts.ts                # API / 领域类型（项目文件、编译、诊断、SyncTeX、认证…）
│  ├─ fileTypes.ts                # 扩展名、大小/数量限制、路径校验、主入口识别、缓存常量
│  ├─ latexDiagnostics.ts         # 真实 TeX 日志解析器（保守映射、去重、分类）
│  └─ latexDiagnostics.test.ts    # 37 项解析测试
├─ server/                        # 本地 LaTeX 服务（Node + tsx）
│  ├─ index.ts / app.ts           # 启动、路由、SSE、静态产物读取、CORS/Token
│  ├─ auth.ts                     # Origin 白名单 + 每轮随机 Token
│  ├─ config.ts                   # 端口、数据目录、限制、环境变量
│  ├─ paths.ts / projectFiles.ts  # 安全路径、项目文件 CRUD/导入/导出/ZIP/指纹
│  ├─ environment.ts              # TeX 发行版/工具/宏包检测（并行探测 + 缓存）
│  ├─ compiler.ts                 # 直接多遍编译、流式日志、缓存、取消、超时、进程树
│  ├─ jobStore.ts                 # 构建目录、latest、产物、清理与保留策略
│  └─ synctex.ts                  # 正向/反向 SyncTeX 与文件映射
├─ tests/
│  ├─ real-compile.test.ts        # 23 项真实 LaTeX 集成测试
│  ├─ helpers/                    # 临时本地服务引导、真实 PDF 文本/几何/绘制提取
│  └─ fixtures/latex/             # 22 个真实 LaTeX 夹具 + README
├─ scripts/
│  ├─ dev.mjs / preview.mjs       # 启动/复用本地服务 + Vite dev/preview
│  ├─ e2e.mjs                     # Playwright 端到端（V0.1 回归 + V0.2 真实链路）
│  ├─ e2e-v02.mjs                 # 文件系统 / ZIP 导入 / 信任 / 自动编译 / 环境套件
│  ├─ capture.mjs                 # 生成 docs/screenshots
│  └─ fixtures/e2e-import/        # E2E ZIP 导入夹具（嵌套目录 + 图 + BibTeX）
├─ docs/
│  ├─ ARCHITECTURE.md             # V0.2 架构、API、数据流、安全边界与测试策略
│  └─ screenshots/                # README 与验收截图
├─ src/
│  ├─ services/                   # localServiceClient、projectFileSystem（本地/浏览器）、sourceMapping、compiler(demo)、AI/会议等
│  ├─ lib/                        # projectFiles 桥接、tableMirrors、sourceInsert、compileController、editorActions…
│  ├─ store/                      # Zustand：app / project / editor / runtime / ai / toast
│  ├─ modules/editor/             # EditorWorkspace、PreviewPane、RealPdfPreview、DemoPdfPreview、ProblemsPanel、
│  │                              # CompileLogPanel、ProjectFileExplorer + file-explorer/、SourceEditor、Smart Table、Layout Studio
│  ├─ modules/{dashboard,literature,experiment,figure,venue,review,settings}/
│  ├─ components/layout/          # AppShell、MenuBar、ActivityBar、ModuleSidebars、StatusBar、Dialogs、Toast…
│  ├─ i18n/                       # 中英消息（含 files / pdfPreview / diagnostics / latex 模块）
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

React 19 · TypeScript 7 · Vite 8 · Tailwind CSS v4 · Zustand 5 · Monaco Editor · **PDF.js（pdfjs-dist 6.5，本地 worker）** · KaTeX · lucide-react · jsPDF · fflate · Node.js 22 + tsx（本地服务）· TeX Live 2025（XeLaTeX/pdfLaTeX/LuaLaTeX/BibTeX/Biber/SyncTeX）· Vitest 5 · Playwright 1.66。

字体：Geist Variable、Geist Mono Variable、Source Serif 4 Variable（本地打包，离线可用）。

## License

[MIT](LICENSE) © 2026 Guansen Chang
