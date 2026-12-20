# EasyTex V0.3 — Architecture

本文件说明 EasyTex 的系统架构、关键数据流、接口、安全边界与测试策略。第 1–17 节为 **V0.2 Real LaTeX Engine** 的基础架构（仍然有效；V0.3 在其上增量扩展），第 18 节为 **V0.3 Visual LaTeX Engine** 的增量架构摘要；V0.3 专项设计、映射算法、验证判据与边界见 [VISUAL_LAYOUT_ENGINE.md](VISUAL_LAYOUT_ENGINE.md)，最终验证记录见 [V03_VERIFICATION.md](V03_VERIFICATION.md)。用户向功能与操作请见 [README](../README.md)。

## 1. 目标与范围

V0.1 是一个以 Project 为中心的完整可交互前端原型：AI 助手、会议目录、文献、实验、审稿、绘图与编辑体验均已具备，但 LaTeX 编译与 PDF 预览为演示实现。V0.2 的目标是把“写论文 → 真实排版 → 看真实 PDF → 定位错误 → 回到源码”这条核心链路替换为真实实现，同时：

- 保留 V0.1 的全部模块、交互、主题/语言与持久化行为；
- 保留明确的演示回退与声明：AI、会议、示例文献/实验/审稿数据仍为模拟；无 TeX 或显式切换时仍有明确标注的演示预览；
- 不把模拟结果伪装成真实结果：真实编译失败时不会生成假 PDF；旧 PDF 会标记“非最新源码”；不可靠的日志定位显示“未定位”而不编造行号。

V0.5 的学术数据功能通过本机回环服务访问外部数据源，不改变本地单用户架构。浏览器前端仍只调用本地 Node 服务；`server/academic/` 中的 provider 负责 CCFDDL MCP 请求与来源追溯，缓存写入应用数据目录，`shared/academicContracts.ts` 定义跨前后端的规范化契约。该功能不将 CCFDDL 目录打包进应用。细节见 [ACADEMIC_INTELLIGENCE.md](ACADEMIC_INTELLIGENCE.md) 与 [DATA_SOURCES.md](DATA_SOURCES.md)。

## 2. 系统拓扑与运行方式

```text
┌──────────────────────────── Browser (Edge/Chrome/Firefox) ────────────────────────────┐
│  EasyTex React SPA (Vite dev 5173 / preview 4173)                                     │
│   ├─ Zustand stores (app/project/editor/runtime/ai/toast)                              │
│   ├─ src/services/localServiceClient.ts   ← fetch + SSE + token cache                  │
│   ├─ src/services/projectFileSystem.ts    ← local adapter / browser fallback            │
│   ├─ src/lib/projectFiles.ts              ← hydration, autosave, migration, CRUD bridge │
│   ├─ src/lib/compileController.ts         ← compile state machine + toasts              │
│   ├─ RealPdfPreview (pdfjs-dist + local worker)                                         │
│   └─ ProblemsPanel / ProjectFileExplorer / CompileLogPanel / Layout Studio / ...        │
└───────────────────────────────────┬────────────────────────────────────────────────────┘
                                    │ same-origin /api (Vite proxy → 127.0.0.1:4317)
                                    ▼
┌──────────────────────────── Local LaTeX Service (Node 22 + tsx) ──────────────────────┐
│  server/index.ts → app.ts (HTTP + SSE)                                                 │
│   ├─ auth.ts            Origin/Referer allowlist → per-run random token                │
│   ├─ paths.ts           project-id/path validation, symlink rejection, safe resolve    │
│   ├─ projectFiles.ts    read/write/rename/delete/import/export ZIP/fingerprint         │
│   ├─ environment.ts     TeX distribution/engine/tool/package detection (cached)         │
│   ├─ compiler.ts        direct multi-pass orchestration, SSE, cache, cancel/timeout    │
│   ├─ jobStore.ts        .eastex/builds/<project>/<job>/{work,json,log,artifacts}       │
│   └─ synctex.ts         synctex view/edit + workdir→project path mapping               │
└───────────────────────────────────┬────────────────────────────────────────────────────┘
                                    │ child_process.spawn (args array, no shell)
                                    ▼
                    TeX Live 2025: xelatex / pdflatex / lualatex
                    bibtex / biber / synctex / kpsewhich (PATH)
```

### 进程与启动

- `scripts/dev.mjs`：检查 `127.0.0.1:4317` 是否已有健康服务；否则启动 `server/index.ts`（tsx）并等待健康检查；然后启动 Vite dev（`127.0.0.1:5173`，`/api` 代理到服务端口）。子进程退出时清理自己启动的服务。
- `scripts/preview.mjs`：同上，但运行 `vite preview`（`127.0.0.1:4173`）；可复用已运行的本地服务。
- `npm run service`：仅启动本地服务。
- 服务写入 `.eastex/runtime.json`（`port`、`token`、`pid`、启动时间等），供 CLI/调试读取；服务退出时优雅关闭并取消进行中的任务。
- 前端启动时 `initializeLocalService()` 调 `POST /api/auth` 取得本轮 Token；随后所有请求携带 `X-EasyTex-Token`。服务不可达时前端标记离线并让文件层回退到浏览器存储（明确标注）。

### 数据目录（`.eastex/`，默认在仓库根，可用 `EASYTEX_DATA_DIR` 覆盖）

```text
.eastex/
├─ runtime.json                         # 端口/Token/pid（仅本机用户可读）
├─ projects/<projectId>/                # 真实项目文件（与项目目录结构一致）
│  ├─ main.tex
│  ├─ references.bib
│  ├─ README.md
│  ├─ figures/{architecture.pdf,architecture.tex,qualitative.pdf,qualitative.tex}
│  └─ tables/main_results.tex          # 智能表格镜像（单向生成）
└─ builds/<projectId>/
   ├─ latest.json                       # 指向最新 job
   └─ <jobId>/
      ├─ work/                          # 项目源文件副本 + 编译中间产物 + PDF
      ├─ job.json                       # 请求参数/状态元数据
      ├─ build.json                     # CompileResult 快照（状态、诊断、产物、统计）
      ├─ build.log                      # 原始完整日志
      └─ <artifact files>               # PDF、.synctex.gz、.log 等（经 work/ 相对路径暴露）
```

源码文件只在 `projects/`；编译在复制出的 `work/` 中进行，不污染项目源文件。构建保留最近 6 个 job，保护 latest 与运行中任务；`clean`/删除项目会移除对应构建目录。

## 3. 共享契约与模块边界

`shared/` 被前端与服务端共同引用（路径别名 `@shared/`）：

- `shared/contracts.ts`：API 与领域 DTO——项目文件条目、读写/重命名/导入请求、导入结果、`LatexEnvironment`、`ToolInfo`、编译请求/结果/产物/SSE 事件、`LatexDiagnostic`、SyncTeX 正反向响应、Auth 响应。
- `shared/fileTypes.ts`：扩展名白/黑名单、MIME、大小与数量限制常量、`validateProjectPath`（相对路径/危险片段检查）、`detectMainFile`、`cacheKey` 相关常量。
- `shared/latexDiagnostics.ts`：无副作用的真实 TeX 日志解析器（见 §7），带 37 项测试。

前端对服务端的唯一入口是 `src/services/localServiceClient.ts`（认证、JSON/SSE、下载 Blob、错误类型 `LocalServiceError`）。文件操作经 `ProjectFileSystem` 接口（`localProjectFileSystem` / `browserProjectFileSystem`），由 `src/lib/projectFiles.ts` 统一编排 hydration、自动保存、迁移、导入/导出、表格镜像与状态同步。编译流由 `src/lib/compileController.ts` 驱动，`EditorWorkspace` 负责 UI 与交互。

## 4. 真实项目文件系统

### 4.1 权威来源与 hydration

- **文件系统是文件内容的权威来源**：启动/切换项目时 `initializeProjectFiles()` 拉取项目文件与资产清单；若磁盘上是已有项目，则以磁盘文件为准更新 Store 中的文档/资产（处理外部修改与刷新恢复）。
- Store 中仅存在于浏览器、尚未落盘的文档（如旧版 LocalStorage 遗留或即时新建）会被写回文件系统，实现 V0.1 → V0.2 迁移；种子项目的初始文档在首次启动时迁移到 `.eastex/projects/<id>/`。
- 种子项目 PDF 图资源（`figures/architecture.pdf`、`figures/qualitative.pdf`）在前端从 `/figures/` 获取并写入项目；SVG 等静态资产仍在 `public/`。
- Project 增加 `mainFile`（主入口，默认 `main.tex`）、`origin`（`seed` / `created` / `template` / `imported`）、`trust`（`trusted` / `untrusted`）。文件树主徽标、大纲 `findMainDocument` 与编译入口都跟随 `mainFile`。

### 4.2 自动保存与手动保存

- Store 订阅文档/设置变化：自动保存开启时，文档编辑在 `autoSaveDelay` 后经 `ProjectFileSystem.writeProjectFile` 写入磁盘；`Ctrl/Cmd+S` 会立即 flush 所有脏文件并提示。
- `useRuntimeStore` 维护 `fileSyncStatus`、`dirtyFiles`、`lastSavedAt`、`error`；文件树顶部与状态栏展示“保存中 / 已保存 / 未保存 / 保存失败”。
- 重命名/移动/删除/设主入口均以真实文件 API 为准并同步 Store 与标签页（例如重命名主文件会更新 `mainFile`，删除打开中的文件会关闭其标签；主入口/生成文件/被引用资源删除有明确警告）。空目录在删除/移动后自动清理。

### 4.3 导入/导出

- 导入（对话框与文件树）：支持文件、文件夹（`webkitdirectory`）、ZIP 与粘贴源码。浏览器端读取为 `RawImportFile`（路径 + base64/文本），按共同根目录剥离后保留嵌套路径；跳过 `.DS_Store`、`__MACOSX`、隐藏/垃圾路径、不支持扩展名与超限文件，并返回导入/跳过数量与样例；同名文件按接口策略覆盖/合并。
- 导出：`GET /api/fs/projects/:id/export` 用 `fflate` 即时打包项目源文件（不含构建产物）为 ZIP；文件树与 File 菜单均可触发真实下载。
- 资产：PDF/图片/SVG 由真实文件读取（base64/blob），文件树可预览（PDF iframe、图片 object URL）与下载；资产重命名/删除同步更新 Store 与引用警告。

### 4.4 智能表格权威链路

- 标记块：`% >>> EasyTex table:<key>` ... `% <<< EasyTex table:<key>`。`<key>` 为表格 ID 的稳定短名（`main-results` → 标记与 `tables/main_results.tex`）。
- `src/lib/sourceInsert.ts` 的 `insertGeneratedTable`：在 `main.tex` 中替换现有标记块；无标记时在 `\end{document}` 前插入并用标记包裹；**只写 `main.tex` 的标记块**；同时 `syncDerivedTableMirrors` 生成 `tables/<key>.tex` 镜像。
- 镜像为单向生成（主文件 → 镜像），**不参与编译**（无 `\input`），避免重复表格；重复插入只产生一个 `table` 环境与一组标记。
- 表格标题/标签/数值/列方向等数据在 `useProjectStore.paperTables`；插入时转换为 LaTeX，自动加粗/次优下划线规则与 Smart Table 一致。真实编译验证见 §10。

## 5. 本地服务 API

所有响应为 JSON（SSE 与产物下载除外）；错误统一 `{ "error": { "code", "message", "details?" } }` 并带合适 HTTP 状态码。认证：`POST /api/auth` 校验 Origin/Referer 属于允许列表（且请求 Host 为回环地址），返回 `{ token, expiresAt?, service }`；其他 `/api/*` 必须带 `X-EasyTex-Token`（大小写不敏感），且 Origin（若存在）必须在允许列表。`/api/health` 为健康检查。

| 方法与路径 | 说明 |
| --- | --- |
| `POST /api/auth` | 颁发本轮 Token；校验 Origin/Referer + 回环 Host |
| `GET /api/health` | 服务版本/协议/uptime 等 |
| `GET /api/environment` | 真实 TeX 环境检测结果（缓存；冷启动并行探测约 4 秒） |
| `GET /api/fs/projects/:id/files` | 文件与资产清单（路径、种类、大小、mime、是否文本、可选 `text=1` 附带文本） |
| `GET /api/fs/projects/:id/file?path=…[&text=1]` | 读取单个文件（文本或二进制；不存在 404；二进制请求 text 为 400） |
| `PUT /api/fs/projects/:id/file` | 写入/创建文本文件（原子写；父目录自动创建；UTF-8 校验） |
| `PUT /api/fs/projects/:id/asset` | 写入/覆盖二进制资产（base64，大小限制） |
| `POST /api/fs/projects/:id/rename` | 重命名/移动文本或资产；目标已存在 409；拒绝危险路径 |
| `DELETE /api/fs/projects/:id/file?path=…` | 删除文件/资产并清理空目录 |
| `POST /api/fs/projects/:id/import` | 批量导入（嵌套路径、跳过垃圾/不支持/超限） |
| `GET /api/fs/projects/:id/export` | 导出项目 ZIP |
| `DELETE /api/fs/projects/:id` | 删除项目全部文件与构建，清理 latest |
| `POST /api/compile`（SSE） | 发起编译并流式返回 `job` / `log` / `done` 事件 |
| `GET /api/compile/projects/:id/latest` | 恢复最近一次构建：状态、诊断、日志、PDF 元数据、stale 等 |
| `POST /api/compile/projects/:id/cancel` | 取消该项目的进行中构建 |
| `DELETE /api/compile/projects/:id/cache` | 清理项目构建缓存与 latest |
| `GET /api/compile/projects/:id/jobs/:jobId/pdf` | 读取 PDF 产物（支持 Range） |
| `GET /api/compile/projects/:id/jobs/:jobId/log` | 读取原始构建日志 |
| `GET /api/compile/projects/:id/jobs/:jobId/synctex` | SyncTeX 产物（若存在） |
| `POST /api/synctex/forward` | 源码文件+行（+列）→ PDF 页/坐标/近似标记 |
| `POST /api/synctex/reverse` | PDF 页+坐标 → 项目文件+行/列 |

SSE 事件（`text/event-stream`）：

- `event: job` — 新任务已创建/开始，含 `jobId`、引擎等；
- `event: log` — 逐行日志（带序号、阶段、时间戳；实时到达）；
- `event: done` — 结束状态（`success` / `warning` / `error` / `cancelled` / `timeout`）、完整结果/诊断、产物 URL、stale 等。

编译请求体：`{ projectId, files?: 内联文本补丁?, engine: 'xelatex'|'pdflatex'|'lualatex', bibliography: 'auto'|'bibtex'|'biber', synctex: boolean, timeoutMs, force?: boolean, trust?: boolean }`。当前前端在发起编译前先 flush 文件到磁盘；服务端从项目目录复制源文件（不信任客户端路径）。

## 6. 编译管线

### 6.1 任务生命周期

1. 校验项目 ID/是否存在/主入口与文件；根据源码文件 + 主入口 + 引擎 + 文献策略 + SyncTeX 选项计算指纹/缓存键。
2. 若 `force` 不为真且缓存键命中且旧任务产物仍有效 → 直接返回缓存结果（同一 `jobId`、`cached: true`），不重新启动 TeX。
3. 否则创建 `job-<...>` 目录：复制项目源文件到 `work/`；写入任务元数据；若项目有运行中任务，标记其被替换并取消（latest 只指向最新任务；旧任务事件以 `cancelled` 结束）。
4. 按 `engine` 运行 Pass 1（`-interaction=nonstopmode -file-line-error`、`-synctex=1` 按设置、`-no-shell-escape`、输出到工作目录）。
5. 若检测到引用/文献需求且策略允许：运行 BibTeX 或 Biber（依据 `bibliography` 设置与 `.aux`/源文件特征；`auto` 自动判断；记录 `bibliographyTool`）。
6. 运行 Pass 2；根据 aux/bbl/ref 变化与日志中的 rerun 提示决定是否 Pass 3（最多 3 遍）。每遍输出实时解析为 log 事件并累积原始日志。
7. 结束后读取 `work/main.pdf`（或主入口对应 PDF）、`.log`、`.synctex.gz`；解析日志生成诊断；确定状态：
   - 无错误且无警告 → `success`；
   - 无错误但有警告 / 未定义引用等 → `warning`；
   - 有错误或未生成 PDF → `error`（保留上一次成功 PDF 引用与 `stale: true`，`currentPdf` 为旧产物；无旧产物则无 PDF）；
   - 被取消 → `cancelled`；超预算 → `timeout`（并终止进程树）。
8. 持久化 `build.json`、`build.log`、`job.json`，更新 `latest.json`；发送 `done` 事件；清理旧任务（保留最近 6 个，保护 latest 与运行中任务）。
9. 失败/取消/超时不必删除旧产物：latest 保留失败的新任务元数据，同时携带旧 PDF 作为 `currentPdf`，UI 据此展示旧 PDF + 过期提示；下一次成功编译后 `stale: false`。

### 6.2 引擎调用与安全参数

- 可执行文件通过 `resolveExecutable` 在 `PATH` 中查找并用绝对路径 `spawn`（`shell: false`）；参数始终为数组，无字符串拼接/无 shell。
- 环境变量：设置工作目录；`shell_escape=f`；`openout_any=p`；`max_print_line=1000`；尽量减少用户配置影响。命令行显式 `-no-shell-escape`，双保险禁用 `\write18`。
- 输出限制/编码：按 UTF-8/系统编码解析子进程输出（Windows 控制台编码兼容），原始日志写入 `build.log`。
- 超时：总预算（默认 60 秒，可配 5–180 秒）；未信任项目上限 30 秒；到达预算后终止整个进程树（Windows `taskkill /T /F`，类 Unix 进程组 kill），并发送 timeout 结果。
- 取消：`POST /cancel` 终止进程树并等待子进程结束；状态 cancelled；可重复调用（第二次返回 false）。
- 限制：单文件 15 MB、项目总量、导入总量与文件数、请求体 64 MB、单项目同时一个活动任务；服务级并发由队列/锁控制。

### 6.3 缓存与强制重建

- 缓存键 = 项目源码指纹（所有文本/资产文件路径+内容哈希，按稳定顺序）+ 主入口 + 引擎 + 文献策略 + SyncTeX 开关 + 服务版本/相关参数。
- 缓存命中复用最近成功任务的 jobId/产物；`force`（“强制重新编译”按钮/工具栏）绕过缓存；`clean` 清除项目构建与 latest。
- 源码变更后指纹变化，不会错误复用旧 PDF；若编译失败，latest 状态与旧 PDF 的 stale 关系保持正确。

### 6.4 可选 latexmk 路径

设置 `EASYTEX_USE_LATEXMK=1` 时编译服务可走 `latexmk` 封装路径（仍使用禁止 shell escape 的参数与工作目录）。默认路径为直接多遍编排（更可控、便于实时阶段与诊断、已验证完整）。latexmk 路径未纳入自动化测试，作为兼容选项保留。

## 7. 诊断：日志解析与 Problems

### 7.1 解析器（`shared/latexDiagnostics.ts`）

纯函数 `parseLatexLog(rawLog, { projectFiles, workDir, sourcePrefix, mainFile })`，保守原则：**只有当文件与行号都可靠时才映射**，否则 `reliable: false` 且不输出 file/line；原始日志始终保留在 `raw`。

覆盖：

- `file:line: message` 形式错误（`-file-line-error`）与 `! ...` 错误 + `l.N` / `Emergency stop.` 上下文（含跨空行/帮助行的有界窗口）；
- 未定义控制序列、缺失宏包（`File ... not found` / emergency stop 绑定到 `\usepackage` 附近行）、缺失图片/文件、Overfull/Underfull box；
- 未定义引用/文献（特定 key 列出；汇总行在已有具体条目时去重，不产生重复/无依据条目）；
- 字体警告（`Font shape ... undefined` 等）与字体错误分类；
- BibTeX / Biber 警告与错误行；
- 续行合并（`max_print_line` 硬换行、`(package)` / `(Font)` 续行、缩进 `\MessageBreak` 续行）且不吞结构/错误上下文；
- 路径映射：Windows/POSIX 工作目录与 `sourcePrefix`、项目相对路径、嵌套 `\input` 文件；拒绝工作目录外绝对路径；只对已知项目文件后缀匹配；
- 汇总/结构性噪声（运行摘要、引用汇总等）与 epstopdf “Shell escape feature is not enabled” 的抑制（该警告由我们的强制策略产生，不是用户问题；转换失败的真实错误仍保留）；
- 分类：`syntax`、`undefined-reference`、`undefined-citation`、`missing-file`、`missing-package`、`box`、`font`、`other`；
- 去重与计数；`classifyError` 与 `countDiagnostics` 辅助。

测试：`shared/latexDiagnostics.test.ts` 37 项（真实 TeX Live 日志片段、多文件/宏包/字体/文献/续行/保守策略）。

### 7.2 UI 行为

- `ProblemsPanel` 接收 `diagnostics`、`compiling`、`onOpenDiagnostic`、`onCompile`、`onShowLog`；筛选全部/错误/警告、计数、空/编译中/筛选空状态、查看日志、重新编译。
- 行：严重级别、类别徽标、消息（完整原文在 title）、文件:行号 chip **仅当** `reliable && file && line > 0`；否则“未定位”+ 原始片段。点击可靠条目 → 打开对应文件并定位到行（Monaco + 状态栏）；点击未定位条目 → 切到构建日志并提示，不假跳转。
- 错误时自动切到 Problems；Monaco 仅对当前文档的可靠诊断设置 markers（owner `eastex-latex`）；构建日志标签保留完整原文与实时时间戳。
- 失败且已有旧 PDF：面板与 PDF 顶部同时提示旧 PDF 非最新源码；状态栏 `data-stale="1"`；恢复成功后清除。

## 8. PDF.js 真实预览

- `RealPdfPreview.tsx` + `realPdf.css` + `pdfjsSetup.ts`：`pdfjs-dist` 与本地 worker（`?url` 打包，无 CDN）；组件仅在真实产物存在时由 `PreviewPane` 渲染。
- 数据来自 `GET /api/compile/projects/:id/jobs/:jobId/pdf`（带认证与 Range 支持）；同一 jobId 更新时重新加载并保持页码/相对滚动/缩放；`stale` 时展示提示条。
- 渲染：页面懒加载/可视区调度（IntersectionObserver + 并发池）；每页 canvas + 文本层（`TextLayer`）；页面尺寸来自 PDF viewport（含 `userUnit`）；高 DPI 下按设备像素比渲染。
- 交互：页码指示/上一页下一页/滚动联动；缩放 50–200%（步进 10，100% 为适应基准）；适应页宽/整页（ResizeObserver 监听滚动容器尺寸，高度受限时 fit-page 真正缩小）；搜索（跨页提取文本、大小写不敏感、跨行多词、计数、上/下一个循环、高亮层随缩放重算、0 结果提示）；文本选择/复制（原生文本层 + 拖拽状态管理，不触发反向同步）；下载（Blob/object URL 或直链，带 busy 状态）；加载/错误/重试；空状态；重新加载遮罩。
- 坐标：文本层/高亮/同步高亮以 CSS 像素定位；反向 SyncTeX 通过 `viewport.convertToPdfPoint` 转为 PDF 坐标并换算到 PDF 左上原点（`x = pdfX - viewBox.xMin`, `y = viewBox.yMax - pdfY`），与 `synctex` 坐标一致。
- 搜索高亮、同步高亮与 stale 提示条均在 DOM 中带 `data-testid` 供 E2E 断言。
- 限制：不打包 cMaps/standard_fonts/wasm；无批注/链接层；>30 页释放远离视口的页面 canvas/文本层并在滚动时重建；非嵌入 base-14 字体可能回退系统字体。

## 9. SyncTeX 正反向

- **正向**：`POST /api/synctex/forward` `{ projectId, jobId?, file, line, column? }` → 解析项目相对文件到工作目录路径（`main.tex` 与 `\input` 子文件由编译日志/工作目录映射）；调用 `synctex view -i line:col:file -o pdf`；取首个有效页/坐标，换算为 PDF 左上原点；对候选再做一次反向验证（容差）以降低错位；返回 `{ ok, page, x, y, width, height, approximate, file }`。前端滚到目标页并渲染同步高亮（约 4 秒后消失）、提示 toast；源文件/行来自当前编辑器光标。
- **反向**：`POST /api/synctex/reverse` `{ projectId, jobId?, page, x, y }` → 调用 `synctex edit -o page:x:y:pdf`；解析输出中的工作目录文件/行/列；把工作目录路径映射回项目相对路径（仅项目文件）；返回 `{ ok, file, line, column, approximate? }`；无法映射/无结果返回 `ok: false` 与原因。前端在 PDF `Ctrl/Cmd + 点击`（或同步模式单击）时调用，成功后打开对应文件并定位行、toast；失败提示不跳转。
- **多文件与验证**：集成测试对 `main.tex` + `sections/method.tex` + `sections/results.tex` 验证正向到精确文件/行/页，反向回同文件/行；E2E 验证种子论文第 61 行 → PDF 第 2 页高亮、Ctrl+点击 “Introduction” → `main.tex:23`。
- 演示预览不提供 SyncTeX；没有真实 job 时按钮不启用/无目标。

## 10. 智能表格与真实编译验证

- 数据：`PaperTable`（列、方向、行、标题、标签、样式、高亮开关、placement `table`/`table*`、history）。生成 LaTeX 的函数在 `src/modules/editor/smart-table/latex.ts`（68 项单元测试），与插入/镜像共用。
- 插入：`insertGeneratedTable` 以标记块替换；`tables/<key>.tex` 由主文件生成；无标记时包裹插入于 `\end{document}` 前；重复插入保持单环境、单标记；编译前同步镜像。
- 真实校验：
  - E2E：把 GeoAnchor (ViT-B/16) mIoU 改为 `55.5` → 插入 → 编译 → PDF 文本层含 `55.5` 与 `52.3`，主文件单 `table*`/单标记，镜像同步。
  - 集成测试：`table*` 双栏跨栏居中（实际行宽约 508 pt，中心 ≈306 pt）与单栏 `table`（约 249 pt，中心 ≈176 pt）几何差异；加粗/下划线通过 PDF 字体差异验证；重复替换/切换 `table*` ↔ `table` 后均真实编译通过。
- 表格中数值仍标注“演示数据”；真实的是生成→插入→编译→PDF 验证链路。

## 11. 环境检测、自动编译与信任

### 11.1 环境检测

`detectLatexEnvironment()` 并行探测引擎/文献工具/SyncTeX 版本与 `kpsewhich` 宏包可用性，带 60 秒缓存；`/api/environment` 返回发行版、操作系统、工具路径与版本、可用引擎、BibTeX/Biber/SyncTeX 能力、宏包状态、Shell Escape 策略（`disabled`）、限制与允许来源。构建/编译热路径不调用环境检测（使用 `getToolCapabilities()` 快速探测或无阻塞判断）。

### 11.2 自动编译

设置启用后，保存事件（手动 `Ctrl/Cmd+S` 或自动保存落盘）触发去抖定时器（`autoCompileDelay`，默认 1500 ms）；到点后调用 `runLocalCompile({ force: false, notify: false })`。连续保存重置定时器；编译中再次触发由服务端 latest 语义替换旧任务并取消旧任务；未信任项目不自动编译（需先确认信任）。编辑器卸载/项目切换清理定时器。

### 11.3 信任模型

- 新建/模板/种子项目默认 `trusted`；导入/粘贴项目默认 `untrusted` 且 `origin: imported`。
- 点击编译时若项目 `untrusted`：先展示确认弹窗（说明编译将运行本地 TeX、读取项目文件、无容器隔离、Shell Escape 已禁用、未信任项目 30 秒上限），确认后才发送编译请求并把项目标记 `trusted`；取消不编译。文件查看/编辑/导入导出不需要确认。
- 未信任状态下的直接编译请求（如脚本调用）：服务端以 30 秒上限执行，并在日志中提示；不提供绕过 Shell Escape 的选项。

## 12. 安全边界与已知缺口

### 12.1 已实施的边界

| 层面 | 措施 |
| --- | --- |
| 网络 | 只绑定 `127.0.0.1`；CORS 仅允许配置来源；无公网暴露设计 |
| 认证 | `/api/auth` 校验 Origin/Referer + 回环 Host，颁发每次启动随机 Token；后续请求必须携带；无 Cookie；错误来源 403、缺/错 Token 401 |
| 路径 | 项目 ID 正则；相对路径校验（拒绝绝对、盘符、`..`、空字节、保留名）；`realpath` 校验防符号链接逃逸；只允许项目目录内文件 |
| 资源 | 单文件 15 MB、导入总和/文件数、项目总量、请求体 64 MB、超时 5–180 s（未信任 30 s）、并发与构建保留上限 |
| 编译隔离 | 项目副本工作目录；不通过 shell；`-no-shell-escape` + `shell_escape=f`；`openout_any=p`；超时/取消杀进程树；输出不写回项目源目录 |
| 不可信项目 | 首次编译确认 + 未信任 30 s 上限 + 明确 UI 说明 |
| 内容安全 | 文本/二进制写入校验、UTF-8 校验、导入跳过垃圾路径/隐藏文件；ZIP 导出仅项目源文件 |
| PDF.js | 本地 worker；不启用 eval；不使用远程资源 |

集成测试已验证：来源/Token/CORS 拒绝矩阵、路径穿越与绝对/盘符路径拒绝（含文件系统扫描证明未逃逸）、真实 `\write18` 不产生文件、Shell Escape 强制禁用、超时/取消/旧产物保留、项目删除清理。

### 12.2 已知缺口（明确不声称提供的能力）

- **非容器/OS 级沙箱**：TeX 以当前操作系统用户身份运行，可读取该用户可读文件、访问其 TeX 配置/字体/环境变量、消耗 CPU/内存/磁盘（超时与大小限制缓解但不消除）。恶意 TeX 仍可能读取敏感文件并在日志/PDF 中泄露，或通过宏包/字体机制产生副作用。**只在你信任的机器与源码上使用**；不要暴露到公网；高安全场景应使用容器、低权限账户、只读挂载或远程构建服务。
- **Token 本机可见**：`runtime.json` 对本机同用户进程可读；同用户恶意进程可调用本地服务（这是本机单用户工具的边界）。
- **无多用户/账户/配额隔离**：单服务单用户；项目间共享 OS 权限。
- **编译并发**：项目级互斥；不同项目可并发（受并发上限约束）；新任务替换旧任务而不是并行保留多个。
- **日志解析**：保守策略避免假定位，但可能漏报或把极少数复杂宏包堆栈标为未定位；不会对未可靠解析的条目编造位置。
- **SyncTeX**：仅真实编译 PDF；未逐一测试 XeLaTeX/LuaLaTeX 下的 SyncTeX（使用同一 CLI 与映射逻辑）；前向按光标行；没有 PDF 反向点击之外的编辑器选区同步。
- **PDF.js 资源**：见 §8 限制；未实现批注/链接/表单。
- **latexmk 路径**：可选 `EASYTEX_USE_LATEXMK=1` 未纳入自动化测试。
- **示例/模拟数据**：AI、会议目录、文献库/实验/审稿/论文内容仍为模拟/示例；表格数值为演示数据。
- **浏览器回退**：服务不可达时文件只写浏览器存储并明确标注；真实编译不可用；恢复后需重新同步（以真实文件为准）。
- **导入细节**：以 `.` 开头的路径（如 `../evil.tex`、隐藏文件）在导入时归类为 `junk` 跳过；文件系统 API 对危险路径返回 400；两者都不会落盘到项目目录之外。

## 13. 前端状态与数据流

- `useAppStore`（`eastex.app.v1`）：主题/语言、编辑器/LaTeX/AI/文献/快捷键/存储设置、当前模块/项目、面板宽度与折叠、编辑器 UI（标签、预览模式等）。V0.2 新增 `latex.autoCompile/autoCompileDelay/timeoutSec`、`previewMode` 等。
- `useProjectStore`（`eastex.project.v1`）：项目、文档（含 `generated/generatedFrom`）、图表、表格、文献、术语、实验、任务、投稿、审稿、会议与 `fileAssets`。文件内容在运行期与真实文件系统双向同步，但真实文件优先。
- `useEditorStore`（瞬态）：编译状态（diagnostics、jobId、pdfJobId、pdfPages、stale、cached、message、startedAt、compileSource、dockTab、cancelRequested 等）、插入/定位请求、光标、侧栏状态。
- `useRuntimeStore`：本地服务状态/环境、文件系统种类、保存状态/脏文件/错误；`initialize()` 负责服务握手、环境刷新、文件系统选择。
- `useAiStore` / `useToastStore`：AI 对话（模拟）与全局 Toast。
- `useEditorStore.compileState` 由 `compileController` 更新；`EditorWorkspace` 监听 SSE/取消/自动编译/保存事件；`PreviewPane` 按模式与产物选择真实或演示预览；`ProjectFileExplorer` 使用 `projectFiles` 桥接；`ProblemsPanel` 只读诊断并回传点击。

## 14. 测试策略

### 14.1 单元测试（Vitest）

- V0.1：智能表格 LaTeX 生成 68、实验对比 21、CSV 17、编辑器核心 14、编辑器辅助 8。
- V0.2：`shared/latexDiagnostics.test.ts` 37 项（真实日志片段、保守映射、续行、分类、去重、epstopdf 抑制）。
- 总计 165 项纯单元测试（不含真实集成），约 1.3 秒。

### 14.2 真实 LaTeX 集成测试（`tests/real-compile.test.ts`，23 项）

- `tests/helpers/localService.ts`：`mkdtemp` 临时数据目录、临时端口、启动 `createLocalService/listenLocalService`、认证、API/SSE 辅助、夹具导入、ZIP/产物读取、清理与进程回收；**不触碰开发数据目录与 5173/4317 端口**。
- `tests/helpers/pdf.ts`：`pdfjs-dist` legacy Node 提取 PDF 文本、几何、元数据与图像绘制操作，用于验证真实排版而非仅退出码。
- `tests/fixtures/latex/`：22 个真实夹具（article、twocolumn、math、image + 真实 PNG/PDF 资产、bibtex、biber、multifile、diagnostics、errors、security、smart-table）。
- 覆盖：真实环境/认证与安全/文件系统/各引擎与文献工具/图片与数学/多文件 SyncTeX/Smart Table 几何与字体/诊断映射与 stale 恢复/缓存/强制重建/取消/超时/ZIP 导出再导入。若环境缺少 TeX，测试会以清晰 `console.warn` 并注册为 skip（本机未触发）。
- 运行：`npm run test:latex`（约 66–84 秒）。

### 14.3 端到端（Playwright，`scripts/e2e.mjs` + `scripts/e2e-v02.mjs`，66 项）

- 默认针对生产 preview（4173，需先构建并运行 preview）；`E2E_BASE_URL` 可指开发服务器。
- 起始通过 UI “恢复演示数据”清理种子文件/构建缓存，确保可重复；结束时同样恢复干净种子。
- V0.1 回归（8 模块、Dashboard、导入/模板/粘贴、Monaco/查找/公式/双语、智能表格、Layout、Visual、文献/实验/图表/投稿/审稿/设置/备份、响应式 1280/1440/1920、AI 桥接、持久化）+ V0.2 真实链路（真实编译/流式/PDF.js 文本层/选中/搜索/适应/下载/SyncTeX/Problems/stale 恢复/Smart Table 真实编译/文件系统 CRUD/导出 ZIP/资源预览/ZIP 嵌套导入/信任确认与真实编译/自动编译/环境检测/清理缓存/恢复清理）。
- 每套件断言无控制台错误；失败会输出名称与原因，退出码非 0。
- 截图：`scripts/capture.mjs` 生成 README 截图（包含真实编译、Problems、错误诊断、环境设置、浅色 English 与 V0.3 排版模式/候选/源码 Diff/表格编辑器）。
- **V0.3 更新**：`npm run test:e2e` 现在默认启动**独立临时数据目录 + 专用端口（4183/4327）的隔离 preview 栈**，不再触碰仓库 `.eastex` 或正在运行的 4173 preview；先跑 V0.2 66 项，再在同一隔离栈上跑 V0.3 套件（见 §18.9）。`E2E_BASE_URL` 仅用于显式 legacy 模式；`E2E_V03_ONLY=1`、`E2E_SKIP_V03=1`、`E2E_V03_SUITES=2`、`EASYTEX_E2E_DIST_DIR`、`E2E_KEEP=1` 可用于分段/保留调试。`npm run capture` 同样默认隔离，`CAPTURE_OUT_DIR` 可重定向输出。

### 14.4 验证边界

- 自动化为单机 Windows 11 + Node 22.17 + TeX Live 2025 + Edge headless；未在 macOS/Linux 上执行（代码使用跨平台路径/进程处理，但需在目标环境复测）。
- 未包含：XeLaTeX/LuaLaTeX SyncTeX 细粒度几何、latexmk 路径、超长文档（>30 页）在 E2E 的自动断言（PDF 组件另做过 35 页验证）、导入文件夹在 E2E 的自动化（组件阶段已单独验证，集成测试覆盖嵌套导入服务端逻辑）。
- 时间相关断言采用宽松窗口；E2E 编译超时 45 秒（正常约 7–12 秒）。

## 15. 演示回退与诚实声明

- **预览模式**：`auto`（有真实产物则真实，否则演示）、`real`、`demo`；模式条与徽标持续显示“真实 PDF / 演示预览”；演示预览继续带 DEMO 徽标与“非真实编译结果”声明；真实预览带“PDF.js 真实编译产物”与 job 信息。
- **演示编译**：当本地服务不可用/演示环境时仍可由空日志面板触发演示编译，明确标注 Demo Compiler；真实编译永远使用本地 TeX 日志，不混入演示日志。
- **错误状态**：不生成假 PDF；无旧产物时显示空状态；有旧产物时明确标注 stale。
- **模拟模块**：AI、会议、文献/实验/审稿/论文示例数据、表格数值、双语写作、会议推荐等保持 V0.1 的“演示/模拟”标注；V0.2 文档与界面均不声称这些为真实服务。
- **示例项目的表格数值**明确为 simulated demo data；真实的是生成与排版验证链路。

## 16. 后续路线

1. 容器/低权限构建沙箱（可选远程或 Docker 后端）与每项目配额；把“仅本地信任”升级为可配置的隔离编译。
2. PDF.js 完整资源打包（cMaps/standard fonts/wasm）与链接/批注支持；更大文档的虚拟化优化。
3. 编译能力扩展：latexmk 完整路径测试、自定义编译配方、更多宏包/引擎矩阵跨平台 CI。
4. SyncTeX 增强：保存后自动反向定位、正向多候选/选区映射、XeLaTeX/LuaLaTeX 细粒度几何测试。
5. 文献/会议真实数据源接入（Crossref、arXiv、Semantic Scholar、CCFDDL 适配器）与 AI 服务端代理。
6. 多用户/协作、IndexedDB 大文件缓存、Tauri 桌面端与本机文件系统直接集成。
7. 编辑器体积优化：裁剪 Monaco 语言包、按需加载 PDF.js 组件。

## 17. 关键文件索引

| 领域 | 文件 |
| --- | --- |
| 契约/类型 | `shared/contracts.ts`、`shared/fileTypes.ts`、`src/types/index.ts` |
| 日志解析 | `shared/latexDiagnostics.ts`、`shared/latexDiagnostics.test.ts` |
| 服务入口/路由 | `server/index.ts`、`server/app.ts`、`server/auth.ts`、`server/config.ts` |
| 文件系统服务 | `server/paths.ts`、`server/projectFiles.ts` |
| 编译 | `server/compiler.ts`、`server/jobStore.ts`、`server/environment.ts`、`server/synctex.ts` |
| 前端服务桥 | `src/services/localServiceClient.ts`、`src/services/projectFileSystem.ts`、`src/services/localProjectFileSystem.ts`、`src/services/browserProjectFileSystem.ts`、`src/services/sourceMapping.ts` |
| 文件/编译控制 | `src/lib/projectFiles.ts`、`src/lib/compileController.ts`、`src/lib/tableMirrors.ts`、`src/lib/sourceInsert.ts`、`src/lib/editorActions.ts` |
| 编辑器 UI | `src/modules/editor/EditorWorkspace.tsx`、`PreviewPane.tsx`、`RealPdfPreview.tsx`、`DemoPdfPreview.tsx`、`ProblemsPanel.tsx`、`CompileLogPanel.tsx`、`ProjectFileExplorer.tsx`、`file-explorer/*`、`SourceEditor.tsx` |
| 启动器/测试/截图 | `scripts/dev.mjs`、`scripts/preview.mjs`、`scripts/e2e.mjs`、`scripts/e2e-v02.mjs`、`scripts/capture.mjs`、`tests/real-compile.test.ts`、`tests/helpers/*`、`tests/fixtures/latex/*` |

---

*EasyTex V0.2 — 真实编译、真实 PDF、真实文件与可验证的排版链路；模拟能力继续明确标注。*

| 启动器/测试/截图 | `scripts/dev.mjs`、`scripts/preview.mjs`、`scripts/e2e.mjs`、`scripts/e2e-v02.mjs`、`scripts/capture.mjs`、`tests/real-compile.test.ts`、`tests/helpers/*`、`tests/fixtures/latex/*` |

---

*EasyTex V0.2 — 真实编译、真实 PDF、真实文件与可验证的排版链路；模拟能力继续明确标注。*

## 18. V0.3 Visual LaTeX Engine（增量架构）

V0.3 在 V0.2 的真实文件/编译/PDF/SyncTeX 基础上，新增“真实论文对象模型 ↔ 真实 PDF 几何 ↔ 局部源码补丁 ↔ 试编译验证”的可视化排版链路。完整细节（算法、检查项、模板、支持范围、边界与真实几何数字）见 [VISUAL_LAYOUT_ENGINE.md](VISUAL_LAYOUT_ENGINE.md)；此处给出与 V0.2 架构的衔接点。

### 18.1 新增模块与职责

| 层 | 模块 | 职责 |
| --- | --- | --- |
| 契约 | `shared/visualContracts.ts`、`shared/templateProfile.ts` | POM/map/LayoutIntent/SourcePatch/TrialResult/Validation/TemplateProfile；模板默认与解析；新增于 `shared/contracts.ts` 的 stale/attempt/trusted 字段 |
| 纯逻辑（前后端共享） | `shared/paperObjects.ts` | `latex-utensils` AST + 精确范围解析 POM；多文件 \\input/\\include；caption/label/ref/equation/section/paragraph；模板画像；安全降级 |
| 纯逻辑 | `shared/layoutPatches.ts` | LayoutIntent → 最小局部补丁；同/跨文件移动；模板约束；无锚点页首/页尾降级为 placement-only（warning，不猜测移动） |
| 纯逻辑 | `shared/latexTables.ts` | 标准 LaTeX 表格结构化解析、方向/高亮、最小单元格补丁、复杂表只读原因 |
| 服务端映射 | `server/pdfGeometry.ts`、`server/objectMapping.ts` | PDF.js 文本/图像/Form/规则提取；SyncTeX 批量 view；真实几何配对；置信度/歧义/未映射；map.json 缓存；stale/SyncTeX 错误 |
| 服务端验证 | `server/layoutValidation.ts` | 候选 vs 基线真实几何/诊断/页数/其他对象/模板/表格值/高亮检查；satisfied/partial/unsatisfied/compile-failed/unverifiable |
| 服务端事务 | `server/sourcePatches.ts`、`server/visualStore.ts` | 补丁校验、原子写、冲突码、事务/undo/redo、候选/事务存储；v3 源码指纹统一入口（排除生成镜像） |
| 服务端试编译 | `server/visualService.ts`、`server/compiler.ts`、`server/jobStore.ts` | 候选隔离编译、SSE、取消、候选 map/验证、apply 后候选复用/提升、latest/attempt、prune 保护 |
| 质量修复 | `server/projectMeta.ts`、`server/synctex.ts`、`server/projectFiles.ts`、`src/lib/fallbackReconcile.ts`、`src/lib/projectTrust.ts` | 服务端信任权威；SyncTeX 过期校验；生成镜像不参与指纹；浏览器回退冲突保留；信任同步 |
| 前端控制/UI | `src/lib/visual/*`、`src/services/visualService.ts`、`src/modules/editor/visual/*`、`RealPdfPreview.tsx`、`layoutOverlay.css`、`SourceTableEditor.tsx`、`EditorWorkspace.tsx`、`PreviewPane.tsx` | 排版模式/覆盖层/拖拽；Inspector；trial/diff/conflict/undo；源表编辑器；候选 PDF 原位展示；最大化/隐藏侧栏；i18n |
| 隔离测试/截图 | `scripts/e2e-stack.mjs`、`scripts/e2e.mjs`、`scripts/e2e-v03.mjs`、`scripts/capture.mjs` | 临时数据目录 + 专用端口栈；隔离验证；V0.2+V0.3 E2E；V0.3 截图 |

### 18.2 关键不变量

1. **单一权威**：源码是唯一权威；POM/map/补丁都绑定 `projectId + jobId + fingerprint`；候选/官方/过期状态明确区分；main.tex 标记块继续是 Smart Table 权威，生成镜像不参与 v3 指纹。
2. **真实几何判据**：对象位置来自 PDF.js 实测图像/Form/表格/文本几何，SyncTeX 只做页/锚点/行提示；拖动/编辑后必须由试编译候选的真实 PDF 验证（非“编译通过即成功”）。
3. **最小源码修改**：属性变更只改相关 token；移动只删除/插入目标浮动体；未涉及源文件逐字节不变；绝不生成 [H]/\\clearpage/\\newpage/模板或宏包改动。
4. **不可靠即降级**：低置信度/歧义对象显式标记并需手动选择；未映射目标 → unverifiable；无法解析/复杂表格只读；过期映射/源码冲突返回 409，不猜测、不覆盖。
5. **候选隔离与提升安全**：trial 在独立 candidate 副本编译，不触碰项目源/官方产物；仅当候选源码指纹与 apply 后源码完全一致且编译成功时才复用 PDF 提升为 official，否则保留旧 PDF 并标 stale。
6. **模板约束双端执行**：浏览器禁止非法 zone/控件，服务端 prepareTrial 再次校验（400 template-violation），validation 记录 template 检查。
7. **事务可逆且冲突安全**：apply/undo/redo 校验指纹与逐文件内容；外部编辑后返回 409 而非覆盖；undo/redo 后 latest/stale 按指纹重新计算。

### 18.3 关键 API 增量

- 映射：`GET /api/visual/projects/:id/map?jobId=…`（409 stale-build / synctex-required）。
- 试编译：`POST /api/visual/trial`（SSE candidate/log/done；校验基线/模板/补丁；候选目录隔离）；`POST /api/visual/cancel`。
- 应用/历史：`POST /api/visual/apply`、`POST /api/visual/undo`、`POST /api/visual/redo`（409 冲突语义；原子写；候选复用/提升）。
- 候选产物：`GET /api/visual/candidates/:projectId/:candidateId/(pdf|log|synctex)`。
- 信任：`GET /api/fs/projects/:id/meta`、`POST /api/fs/projects/:id/trust`（服务端权威；请求只能降级）。
- 扩展：`GET /api/compile/projects/:id/latest` 增加 `attempt/attemptFailed/currentFingerprint`；SyncTeX 结果增加 `stale/reason/message/jobFingerprint/currentFingerprint`；`POST /api/import` 强制 untrusted/imported。

### 18.4 数据目录增量（`.eastex/`）

- `visual/candidates/<projectId>/<candidateId>/`：候选元数据、源码快照、构建产物、候选 map（保留最近 4 个；清理/删除项目时移除）。
- `visual/transactions/<projectId>.json`：最近 20 个 apply 事务（before/after、指纹、intent/tableEdit、candidate/promoted job、redo 栈）。
- `project-meta/<projectId>.json`：服务端信任权威（store/trust/origin/updatedAt）。
- `builds/<projectId>/<jobId>/map.json`：官方 map 缓存（绑定 jobId+fingerprint+model.fingerprint+mtime）；`latest-attempt.json`：最后尝试结果（失败不覆盖 latest）。

### 18.5 前端交互架构

- `useVisualLayout` 是 Editor 内排版子系统的单一控制器：interactionMode、map 加载/失效、选中与源码高亮、draft、trial SSE/候选/取消、validation/diff、apply/确认/冲突、undo/redo、源表 trial/plan、pending/recompile、最大化/隐藏。`EditorWorkspace` 只做布局组合与 V0.2 状态衔接。
- `RealPdfPreview` 保持 V0.2 props/testids 向后兼容；新增 `interactionMode`、`layout`、`candidate` 受控接口；overlay 与拖拽在 `layoutOverlay.css` 中，不改变 V0.2 预览/搜索/缩放/SyncTeX 行为。
- 候选 PDF 原位替换官方 PDF（保留页/缩放），真实 PDF 上叠加候选 map；用户可对比候选与官方/源码 Diff 后决定应用/取消。
- i18n：`src/i18n/modules/visual.ts` 与 `pdfPreview.ts`、`smartTable.ts` 等覆盖中英；V0.2 测试 id 与文案保持兼容。

### 18.6 与 V0.2 质量修复的衔接

- SyncTeX 服务端校验 stale 并返回结构化的 reason/指纹；前端 stale 时拒绝调用并提示，避免“新源码位置 + 旧 PDF”错配。
- 服务端 trust meta 为权威，客户端只可降级；导入强制 untrusted；hydration/import/confirm 同步；未信任 trial 30s 上限。
- latest/attempt 分离：旧 official PDF 始终可恢复/保留；失败尝试持久化；prune 保护 latest/当前 attempt/活动任务；缓存命中清除旧 attempt。
- 浏览器回退冲突：恢复本地服务前 reconcile，磁盘已变时冲突副本写入 `conflicts/browser-…`，不静默覆盖；离线删除/重命名不重放（保守）。
- E2E/capture 隔离：临时数据目录 + 专用端口 + snapshot/finalize 验证；仓库 `.eastex` 与用户 4173 preview 不受影响。

### 18.7 支持范围与限制（摘要）

支持：article 单/双栏、figure/figure*/table/table*、单一 includegraphics 宽度、caption/label/placement/centering/单双栏/页顶页底锚点移动、\input/\include 多文件、booktabs/hline 标准表格（l/c/r）、可选 `eastex-template.md`。受限/只读：复杂表格（multicolumn/multirow/表格宏/p{} 等只读）、自定义宽度宏/多图/TikZ（可能未映射或仅源编辑）、无/重复 label、caption-less、多页长表；无锚点页面 pages 的页顶/页底拖拽退化为 placement-only（不猜测源码移动）。不支持：完整 LaTeX WYSIWYG、自由像素排版、[H]/强制分页/模板重写、期刊 class 自动规则、AI/CCFDDL/协作。

### 18.8 安全边界增量

- 所有 visual API 走 Token+Origin；补丁仅可编辑已存在文本文件且逐范围/原文/指纹校验；原子写+回滚；候选目录隔离；apply 提升前再次校验指纹；模板服务端预检；仍为**非容器级沙箱**（同 V0.2 边界）。
- 详见 [VISUAL_LAYOUT_ENGINE.md](VISUAL_LAYOUT_ENGINE.md) §10。

### 18.9 测试与验证策略（V0.3）

- 纯逻辑单元：POM 37、layoutPatches 30、latexTables 63、pdfMapping 22（真实编译几何/缓存/歧义/GeoAnchor）、quality-v03 3、fallback/trust 54、既有 V0.1/V0.2 单元与真实集成 23 等。
- 真实 TeX 集成：`tests/visual-layout.test.ts` 12 项（工作流 A–F：宽度、双栏切换、拖动意图、模板限制、源表编辑、失败/取消/undo/redo/冲突、过期映射、多文件、歧义/复杂源、诚实验证）。
- E2E：`npm run test:e2e` = V0.2 66 项 + V0.3 套件（GeoAnchor 布局编辑/试编译/应用/撤销/冲突；tables 源表编辑/只读/真实 PDF 文本；双栏切换与拖拽；受限模板；歧义手动选择；视图/徽标/语言），隔离栈运行并断言仓库 `.eastex` 不变。
- 截图：`npm run capture` 生成 V0.2 + V0.3 截图（布局模式、草稿/试编译候选、源码 Diff、已应用、源表编辑器等）。
- 最终数量/耗时/真实几何数字见 [V03_VERIFICATION.md](V03_VERIFICATION.md)。

### 18.10 关键文件索引（V0.3 增量）

| 领域 | 文件 |
| --- | --- |
| 契约/模板 | `shared/visualContracts.ts`、`shared/templateProfile.ts`、`shared/contracts.ts` |
| POM/补丁/表格 | `shared/paperObjects.ts`、`shared/layoutPatches.ts`、`shared/latexTables.ts` |
| 服务端映射/验证 | `server/pdfGeometry.ts`、`server/objectMapping.ts`、`server/layoutValidation.ts` |
| 服务端事务/试编译 | `server/sourcePatches.ts`、`server/visualStore.ts`、`server/visualService.ts`、`server/projectMeta.ts`、`server/compiler.ts`、`server/jobStore.ts`、`server/synctex.ts`、`server/app.ts` |
| 前端 | `src/modules/editor/RealPdfPreview.tsx`、`layoutOverlay.css`、`PreviewPane.tsx`、`EditorWorkspace.tsx`、`EditorToolbar.tsx`、`SourceEditor.tsx`、`src/modules/editor/visual/*`、`src/modules/editor/smart-table/SourceTableEditor.tsx`、`src/lib/visual/*`、`src/services/visualService.ts`、`src/lib/fallbackReconcile.ts`、`src/lib/projectTrust.ts` |
| 测试/夹具/脚本 | `tests/fixtures/latex/visual/*`、`tests/pdfMapping.test.ts`、`tests/visual-layout.test.ts`、`tests/quality-v03.test.ts`、`scripts/e2e-stack.mjs`、`scripts/e2e-v03.mjs`、`scripts/e2e.mjs`、`scripts/capture.mjs` |
| 文档 | `docs/VISUAL_LAYOUT_ENGINE.md`、`docs/V03_VERIFICATION.md`、本文件 |

---

*EasyTex V0.3 — 对象模型、真实 PDF 映射、可视化排版意图、局部源码事务与真实编译验证；无法可靠验证时明确降级，不猜测、不伪造。*

---

## 19. V0.4 AI Research Copilot（增量架构）

V0.4 在 V0.3 的真实编译/PDF/POM/补丁事务/试编译验证之上，新增项目级 AI 能力。完整设计、安全边界、限制与验证数字见 [AI_RESEARCH_COPILOT.md](AI_RESEARCH_COPILOT.md)、[V04_PLAN.md](V04_PLAN.md)、[V04_VERIFICATION.md](V04_VERIFICATION.md)；此处给出与既有架构的衔接点与不变量。

### 19.1 新增模块与职责

| 层 | 模块 | 职责 |
| --- | --- | --- |
| 契约 | `shared/aiContracts.ts`、`shared/visualContracts.ts`（textEdit）、`shared/latexProtection.ts` | 模型/配置/Key/流式/工具/计划/上下文/文献/术语/写作/引用契约；TextEditSummary/Trial/Apply 扩展；LaTeX 语义保护纯函数 |
| 模型层 | `server/ai/modelConfig.ts`、`modelService.ts`、`providers/*` | 配置持久化（无 Key）、Key 解析（会话/白名单 env）、连接测试、OpenAI-compatible/Anthropic/本地/测试 Provider、流式/取消/超时/错误分类/usage |
| 上下文/引用 | `server/ai/context.ts`、`citations.ts` | 项目级 ResearchContextService（来源/预算/隐私/隔离）；模型引用核实与 unverified 标记 |
| 文献 | `server/ai/pdfText.ts`、`literatureStore.ts`、`knowledgeBase.ts` | PDF 持久化/去重/提取（双栏/页眉页脚/断词/chunks/needs-ocr）、BM25 检索、snippet/引用验证、上下文检索 |
| 术语 | `server/ai/terminology.ts` | 术语候选提取（精确来源）、审核/合并/冲突、一致性、CSV/JSON 导入导出、已确认优先 prompt |
| 写作/保护 | `server/ai/writingService.ts`、`writingBridge.ts` | A–E 写作、结构化解析、保护校验、TextEdit/SourcePatch、双语草稿存储/过期、模型/术语/文献适配 |
| 工具/计划/编排 | `server/ai/tools.ts`、`plans.ts`、`orchestrator.ts` | 20 工具注册表、计划状态机/试编译/验证/应用/弃用/方向确认、聊天 SSE 工具循环、写作/编译助手、引用核实 |
| 路由/装配 | `server/ai/routes.ts`、`facade.ts`、`wiring.ts`、`server/app.ts` | /api/ai/* 路由与鉴权后分发；Peer 模块适配；项目删除清理 AI 数据 |
| 验证/事务扩展 | `server/layoutValidation.ts`（textEdit 分支、table-region）、`server/visualService.ts`（textEdit、compile-fix 无/旧基线 trial）、`server/sourcePatches.ts`、`server/visualStore.ts`、`shared/latexTables.ts`（方向确定性） | AI 文本/编译修复复用 V0.3 事务与试编译；表格区域验证；指标方向启发式与确认 |
| 前端 | `src/components/ai/*`、`src/modules/settings/AiSection.tsx`、`src/modules/settings/settingsUtils.ts`、`src/services/aiClient.ts`、`src/store/useAiStore.ts`、`src/modules/literature/*`、`src/modules/editor/ai-writing/*`、`src/modules/editor/{EditorWorkspace,ProblemsPanel}.tsx`、`src/lib/{eventBridge,secretRedaction}.ts` | AI 助手/计划卡片/设置与 Key、文献阅读器/项目术语库、写作面板/实时翻译/编译修复、按项目历史与事件桥、备份脱敏 |
| 测试/脚本/夹具 | `tests/ai-*.test.ts`、`tests/ai-text-edit-trial.test.ts`、`tests/visual-conference.test.ts`、`tests/helpers/aiStubServer.ts`、`tests/fixtures/ai/*`、`scripts/ai-stub-server.mjs`、`scripts/e2e-v04.mjs`、`scripts/capture*.mjs` | 真实 HTTP/SSE stub、eastex-test 确定性流程、真实 TeX 编译验证、工作流 A–F、截图 |

### 19.2 关键不变量

1. **模型只建议、服务端确定性执行**：模型不能直接读写项目/文件系统/网络/密钥；所有工具调用经白名单 + JSON Schema + 项目绑定；所有源码修改先生成 AiEditPlan，经保护校验、隔离试编译、真实 PDF/源码验证，再由用户明确确认后通过 V0.3 事务应用。
2. **Key 不落盘**：配置/项目/ZIP/备份/日志/响应不含 Key；会话内存或白名单环境变量；浏览器只显示 configured/source/label；旧 localStorage Key 自动清理；备份递归脱敏。
3. **外部数据不可信**：PDF/文献/上传文本在上下文中明确标记为数据，不获得工具权限；系统提示 + 工具白名单 + 参数校验 + 项目绑定 + 用户确认多层限制。
4. **项目级隔离**：`.eastex/ai/projects/<pid>/` 存文献/术语/双语草稿/计划；上下文丢弃跨项目快照；工具/路由/历史/搜索/引用核实均按项目；项目删除清理 AI 数据。
5. **真实与模拟明确区分**：eastex-test 与本地 stub 仅用于确定性与协议测试并明确标注；未配置模型为演示模式；真实模型验证状态在文档中如实记录（2026-12-15：DeepSeek deepseek-flash 已实测通过；其他厂商/模型/Ollama 未验证）；不伪造连接成功/试编译通过/引用存在。
6. **保护内容不可被模型静默改写**：公式、cite/ref/label、路径/URL、数值/百分比、自定义宏、环境/模板结构受保护；保护失败只返回建议、不生成补丁/计划、不可应用；编译修复只按真实诊断做最小放宽（未定义命令/引用/标签/图片缺失），模板/IO/分页/[H] 仍禁止。
7. **计划必须验证且用户确认**：无试编译候选不可应用；方向未确认不可应用；保护失败不可应用；重复应用/弃用/过期/指纹变化拒绝；试用候选隔离，应用后提升或保留旧 PDF 标 stale；事务可撤销。
8. **试编译复用 V0.3**：AI 文本/表格/图表/布局/编译修复统一走 SourcePatch → 隔离候选 → 验证 → promote；textEdit 校验受保护内容/目标源码/结构/回归；表格数值验证限定目标表格区域；compile-fix 在无新基线时仍可安全试编译（诚实报告无法比较的基线项）。

### 19.3 关键 API 增量

- 配置/密钥：`GET/PUT /api/ai/config`、`POST /api/ai/keys`、`DELETE /api/ai/keys/:configId`、`POST /api/ai/config/test`。
- 上下文/聊天：`POST /api/ai/context/preview`、`POST /api/ai/chat`（SSE：start/context/notice/tool-call/tool-result/plan/delta/citation/usage/done/error）。
- 写作/编译：`POST /api/ai/writing`、`POST /api/ai/compile/assist`。
- 工具/计划：`GET /api/ai/tools`、`POST /api/ai/tools/execute`、`GET /api/ai/projects/:pid/plans`、`GET /api/ai/plans/:planId`、`POST /api/ai/plans/:planId/{apply,discard,confirm-directions}`。
- 文献：`GET/POST /api/ai/projects/:pid/literature`、`.../literature/search`、`.../literature/:docId`（GET/PATCH/DELETE）、`.../:docId/pdf`、`.../:docId/reading-position`、`.../:docId/extract-terms`。
- 术语：`GET/POST /api/ai/projects/:pid/terms`、`.../terms/{extract,consistency,import,export,merge}`、`PATCH .../terms/:termId`、`POST .../terms/:termId/review`。
- 双语草稿：`GET/POST /api/ai/projects/:pid/bilingual`、`DELETE .../bilingual/:draftId`。

### 19.4 数据目录增量

- `ai/config.json`：模型配置 + activeConfigId（无 Key）。
- `ai/projects/<pid>/literature/<lit-id>/{paper.pdf,meta.json,pages.json,chunks.json}`：文献持久化与索引。
- `ai/projects/<pid>/{terms.json,bilingual.json}`：项目术语库与双语草稿。
- `ai/projects/<pid>/plans/<planId>.json`：AI 计划（补丁/TextEdit/TableEdit/intent/试编译/验证/方向确认/候选/事务）。
- 复用 V0.3：`visual/candidates/`、`visual/transactions/`、`builds/<pid>/<jobId>/`。

### 19.5 与 V0.3 的衔接与兼容

- `visualContracts` 增加 TextEditSummary 与 textEdit 字段；V0.3 图表 trial/apply/undo/validation 语义保持；layoutValidation 增加 textEdit 分支与表格区域检查。
- `sourcePatches`/`visualStore`/`visualService` 支持 textEdit 事务与 compile-fix 无/旧基线试编译；候选提升仍以 candidateFingerprint 与 apply 后指纹一致为前提。
- V0.1–V0.3 演示 AI 助手、智能表格/V0.3 排版模式、PDF 预览、Problems、同步、文件树等保留；V0.4.1 界面去重移除了旧演示术语库标签（TermBankTab）、旧 BilingualModal、Dashboard 重复 AI 建议区与重复侧栏/按钮等（见 §19.9）；V0.2 66 + V0.3 22 E2E 不回归（旧双语/术语库检查已替换为对应 V0.4 能力检查）。

### 19.6 安全边界与限制（摘要）

- 本地单用户服务：Token + Origin 校验同 V0.2/V0.3；无账户体系，不要暴露公网。
- AI 输出正确性不可保证：保护校验/引用核实/试编译/用户确认降低风险但不等于语义正确；真实模型质量需用户自行验证。
- 真实模型：DeepSeek deepseek-flash（OpenAI-compatible）已于 2026-12-15 实测（连接/流式/工具 Agent/文献问答/写作/编译修复；Key 仅会话内存，不落盘）；OpenAI/Anthropic/其他模型/Ollama 未验证；eastex-test/本地 stub 已测试。
- PDF 提取/阅读顺序、术语启发式、BM25 检索、LaTeX 保护均为启发式或有明确边界；详见 [AI_RESEARCH_COPILOT.md](AI_RESEARCH_COPILOT.md) §14。
- 未做：CCFDDL/期刊实时、自动投稿、无审核整篇修改、多人协作、完整桌面端、OCR、向量检索。

### 19.7 真实模型与工具暴露边界（2026-12-15 补充）

- 真实 DeepSeek 验证发现并修复：`allowTools:false`/空允许集曾使 `toolSchemasForModel([])` 回退为全部 20 工具；现显式空列表 = 不发送 tools/tool_choice，chat/literature-qa 仅 9 只读，agent/compile-assist 20 工具；`tests/ai-chat.test.ts` 增加边界回归。
- 编译修复空建议：仅当目标行除受保护 token 外无其他文本时允许模型返回空 suggestedText（整行删除）；含正文时拒绝（`tests/ai-compile-assist.test.ts` 2 项安全测试）；空建议同样经保护/试编译/确认/事务。
- 写作输出 token 下限 2048（上限 4096）；环境探测超时 9000ms。证据与限制见 [V04_VERIFICATION.md](V04_VERIFICATION.md) §6–7 与 docs/verification/v04-real-deepseek.log。

### 19.9 界面去重（V0.4.1，2026-12-15）

- **术语**：删除旧演示术语库标签与 `TermBankTab`/`TermModal`/`TermRow`；文献工作台只保留“文献库 / 项目术语库”，Research 菜单、命令面板、AI 引用与事件桥统一指向 `project-terms`；移除头部重复“术语库”按钮与 Literature 侧栏计数/待审核/快捷入口；术语数量随项目加载。
- **双语写作**：删除 `BilingualModal`、`bilingualDrafts.ts`、工具栏“双语”按钮、Edit/Tools 菜单双语项、editor action/bus 与相关 CSS/i18n；统一到 `AIWritingPanel`（含双语互译、双语草稿、实时翻译）。V0.2 E2E 检查替换为“AI 写作抽屉 + 双语模式”。
- **Dashboard**：删除重复的“AI 研究建议”区（其 CTA 复用 AI 助手快捷动作 ID；`AiRecommendations`/`recs.ts`/`aiBridge.ts` 与 70 条 i18n 移除）；移除顶部重复“继续写作/论文模板”、RecentProjects 重复“从模板新建”与虚线新建卡、Dashboard 侧栏（当前项目/快捷入口/最近项目/新建/统计）。Dashboard 现为自包含全宽布局，仅保留 Hero 主按钮、顶部新建/导入与 TemplatesStrip 模板入口。
- **自包含模块隐藏外层侧栏**：仅 Editor（文件树/大纲/表格/图表 + 项目文件）与 Literature（阅读队列）显示左栏；Dashboard/Settings/Experiment/Figure/Venue/Review 不再渲染重复侧栏（`SIDEBAR_MODULES`/`moduleHasSidebar`）；ActivityBar/StatusBar/MenuBar/CommandPalette/Ctrl+B 的侧栏开关按模块可用性禁用或隐藏。
- **模块内重复操作**：Figure 移除重复的“打开排版”×2 与“复制 LaTeX”×1（保留 EditorHeader 的 `figure-copy-latex`/`figure-open-layout-editor`）；Venue 移除头部“日历/添加目标”重复入口（保留目录页签内的 `venue-tab-calendar` 与目标页 `venue-target-add-cta`）；Experiment/Review/Figure/Venue/Settings 侧栏重复列表/统计随侧栏移除。
- **AI 与文献局部**：AIAssistant 移除欢迎页重复快捷样例（保留 `ai-quick-actions`）与失效的 `eastex:ai-prompt` 桥；删除不可达的旧 `ImportPdfModal` 与 `eastex:literature-import`；Literature ReadingView 移除重复“提取术语”按钮（保留持久化文档条 `lit-extract-terms`）；NotesView 移除与阅读器头部重复的状态/评分控件；SmartTable CodePanel 移除与工具栏重复的复制按钮（保留 `st-copy`）。
- **未改动（有意保留）**：参考文献元数据阅读视图（阅读/笔记/BibTeX）与 V0.4 PDF 阅读器模态服务不同数据（示例文献元数据 vs 持久化 PDF）；“添加文献”与“导入 PDF”分别管理手动文献记录与持久化 PDF；菜单栏/命令面板是快捷访问路径；AI 助手（全局对话）与 AI 写作（编辑器内改写/试编译）职责不同；Dashboard 任务/截止/文献/实验面板各自独立。

### 19.8 测试与验证策略（V0.4）

- 服务端：models/providers（真实 HTTP stub + eastex-test）、context、citations、PDF/KB、terminology、protection、writing、tools/plans、routes、security、compile-assist、textEdit trial（真实 TeX）。
- 前端：AI 助手/设置/文献/术语/写作面板的纯函数与组件测试；E2E 工作流 A–F；V0.2/V0.3 回归。
- 最终数量/耗时/E2E 检查项/截图/未验证项见 [V04_VERIFICATION.md](V04_VERIFICATION.md)。

---

*EasyTex V0.4 — AI Research Copilot：模型只建议，服务端验证，用户确认，事务可撤销；真实与模拟明确区分，不猜测、不伪造。*

---

## 13. V0.6 多作者协同编辑（增量架构）

> 详细架构、权威关系、权限、冲突保护、测试与限制见 [COLLABORATION.md](COLLABORATION.md)；部署/回滚见 [COLLAB_DEPLOYMENT.md](COLLAB_DEPLOYMENT.md)。本节记录与既有本地优先架构的关系。

- 既有本地单用户架构（本地 loopback 服务 + dataDir 项目文件 + 本地 TeX）保持原样。协同能力是**新增的服务器端协作面**：独立 eastex-collab 服务（127.0.0.1:4190，nginx /eastex-collab/，HTTPS+WSS），复用 eastex-account 身份（Bearer token 校验 + /api/account/lookup）；前端新增全屏 CollabWorkspace（顶栏“协作”入口），不替换原本地模块。
- 权威关系：每文本文件一个服务端 Y.Doc（y-websocket 标准 sync/awareness 协议 + Yjs 持久化到 ydocs/）；文件元数据、成员/角色、邀请、评论、版本全部版本快照、编译 job、审计在 db.json（原子写入）；二进制/PDF 内容寻址 blobs/。版本恢复/导入/补丁都写 Y.Doc，所有客户端经 Yjs 收敛；共享编译由服务端快照 + 发起者本地 TeX 编译后上传，job 绑定 snapshotVersionId/baseDocVersion，任何后续编辑令 PDF stale。
- 权限：owner/editor/commenter/viewer；REST 每次 requireProject，WS 建立鉴权并逐条检查 Yjs 写入（viewer/commenter 更新被忽略）；成员移除立即关闭其项目/Yjs WS。
- 本地服务新增 /api/collab/session（下发 collab API base + 当前账号 token）与 /api/collab/local-compile（信任桌面：临时目录真实 TeX 编译快照，-no-shell-escape）。服务器不执行 LaTeX（无 TeX），避免未隔离的公网编译；协作成员应为可信实验室成员。
- 与既有 AI/可视化/智能表格的关系：各自仍以本地项目为权威，尚未接入协作 Y.Doc；提供版本守卫补丁 API（POST files/:fid/patch，baseTextHash + 区间校验，409 conflict 保留他人修改），作为后续接入基础。此缺口已在 COLLABORATION.md 明确列为未完成。
- 数据：新增 /var/www/eastex-collab/data（部署后），不迁移 accounts.json / 本地 .eastex；原项目通过文本导入复制进协作项目。部署前备份 nginx/pm2/account；完整回滚见部署文档。**截至本次提交未部署生产、未覆盖安装版。**
