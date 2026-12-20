# EasyTex V0.6.4

> **Write like Word. Typeset like LaTeX. Research with AI.**

EasyTex 是面向科研人员的本地优先 AI 科研工作台：在一个桌面应用里完成论文写作、真实 LaTeX 编译、PDF 阅读与排版校验、文献与实验管理、会议目标与投稿日历，以及多人实时协同编辑。

![EasyTex 协作工作台](docs/screenshots/v06-collab-workspace.png)

## 当前状态

- **版本**：0.6.4（2026-12-20）；Windows 安装包已构建并安装（EasyTex 0.6.4）。
- **V0.6.4 实时翻译框宽度**：悬浮框从固定 380px 小方框改为**自适应源码编辑区宽度**（左右各留 16px 边距，源码/分栏模式同样生效；例如编辑器宽 830px 时卡片宽 798px），高度自适应内容、最高 40%。
- **V0.6.3 实时翻译修复**：WritingResult.ok 表示“受保护内容校验”而不是请求失败。此前把它当失败会让有保护提示的候选或“不受支持的 LaTeX”选区只显示通用“翻译失败”。现在：有候选仍显示译文并附保护/截断等提示；LaTeX 结构不支持时显示服务端的具体原因；错误行显示错误码，便于定位。
- **V0.6.2 中文实时翻译**：编辑器工具栏新增「实时翻译」按钮（与 AI 写作面板的实时翻译开关共用同一个持久化设置）。开启后，把光标放在英文段落或选中文本，会以防抖实时翻译为中文并显示悬浮框；**深色编辑器 → 白色框，浅色编辑器 → 黑色框**；仅预览、可复制，不修改源码。需要先在“设置 → AI 模型”配置并测试可用模型，未配置时会显示提示并提供“打开 AI 模型设置”。
- **V0.6.1 排版修复**：拖动浮动体时只绘制当前命中的目标（锚点为一条插入细线，栏/页顶为淡轮廓），隐藏其余候选框与对象标签；单栏附录页不再误显示“右栏”目标；关闭拖动时的悬停提示。
- **代码检查**：npm run typecheck、npm run build 通过。
- **自动化测试**：最近一次全量 Vitest 为 960 / 961 通过；唯一失败为依赖外部 CCFDDL 响应的既有网络测试（ccfddlProvider.test.ts）。协作专题：后端集成 8 / 8、真实 LaTeX 快照编译 1 / 1、双浏览器 E2E 13 / 13。
- **线上服务**：账号 https://nucrobot.online/eastex-api/ ；协作 https://nucrobot.online/eastex-collab/ （HTTP + WebSocket）。
- **已上线实测**：真实账号注册（邮箱验证码）→ 按用户名查找 → 创建协作项目 → 项目 WebSocket → Yjs 写入落库 → 无效 token 拒绝；安装版 0.6.0 登录后已打开线上协作项目并加载 main.tex。

## 核心能力

### 1. 协作论文工作台（V0.6）
- 基于 Yjs 的多文件实时协同：远程光标/选区、在线成员与头像、连接状态、离线编辑后重连合并、按用户撤销/重做。
- 项目角色：Owner / Editor / Commenter / Viewer；REST 与 WebSocket 逐条鉴权，Viewer/Commenter 的文档更新不会写入服务端。
- 成员管理、邀请链接/邀请码（可设角色、有效期、次数，可撤销）、移除成员立即断开连接。
- 文件树协作：文本新建/重命名/删除/恢复、主文件、二进制上传与下载、ZIP 导出、本地项目文本导入。
- 源码范围评论与项目评论：回复、解决/重开、筛选、锚点失效识别与跳转。
- 版本：手动/自动/编译绑定/恢复前快照，差异比较、二次确认恢复并广播给在线成员。
- 共享编译：服务端生成绑定 docVersion 的不可变快照，由发起者本机 TeX 编译后上传 PDF/日志；支持取消、超时、并发保护，旧快照 PDF 会明确标记 stale。
- 协作邀请当前支持两种方式：在成员面板按**用户名**添加已注册用户；或创建**邀请链接/邀请码**后复制并自行发送给对方。**尚未实现由服务器直接向填写邮箱发送邀请邮件。**

详见 [协作架构](docs/COLLABORATION.md)、[部署与回滚](docs/COLLAB_DEPLOYMENT.md)、[测试报告](docs/COLLAB_TEST_REPORT.md)。

### 2. 账号系统（V0.5）
- 邮箱验证码注册、登录、修改密码、退出、邮箱验证码找回密码；30 天会话。
- 密码使用加盐 scrypt 哈希；验证码只存哈希、一次性、10 分钟有效；登录、注册、发码有冷却与限流。
- 本地服务代理远程 token，远程 token 不写入 localStorage；账户服务与协作服务均复用该身份。
- 服务端只保存账号身份与协作项目数据；本机的其它项目数据不会自动上传。

详见 [账号系统文档](docs/ACCOUNT_SYSTEM.md)。

### 3. 论文编辑与真实 LaTeX
- 本地项目文件系统（.eastex/projects）、文件树、导入/导出 ZIP、资源预览。
- 多引擎本地编译：XeLaTeX / pdfLaTeX / LuaLaTeX，BibTeX/Biber 编排，流式日志、诊断映射与 Problems 跳转。
- PDF.js 本地 PDF 预览、文本搜索/选择、缩放、页码同步、过期 PDF 保留与重建。
- 双向 SyncTeX：源码 → PDF 定位与 PDF → 源码回跳。
- 自动编译、构建缓存、环境检测、严格的安全边界（回环监听、Origin/Token、禁 Shell Escape、路径/符号链接校验）。

详见 [架构文档](docs/ARCHITECTURE.md)。

### 4. 视觉排版、对象与 Smart Table
- 论文对象模型（POM）与真实 PDF 几何映射、排版编辑覆盖层、图表属性检查器。
- 拖动/属性修改 → LayoutIntent → 局部源码补丁事务；隔离试编译与真实 PDF 校验；冲突检查、撤销/重做。
- LaTeX 表格 ↔ Smart Table 双向编辑（含三线表、栏宽、加粗/下划线、最小单元格补丁）；无法无损编辑的复杂结构只读并给出原因。

详见 [视觉排版引擎](docs/VISUAL_LAYOUT_ENGINE.md)。

### 5. AI Research Copilot
- 多模型配置：OpenAI-compatible、Anthropic、本地 OpenAI-compatible；API Key 仅会话内存或白名单环境变量，不进入项目/备份/日志。
- 项目级上下文、文献 PDF 知识库（全文检索、章节、引用定位）、项目术语库、AI 写作与保护、编译修复助手、工具与计划确认流程。
- 无可用模型/服务时明确提示，不生成伪造结果；每项结果保留来源、状态与是否已核实。

详见 [AI Research Copilot](docs/AI_RESEARCH_COPILOT.md)、[学术数据来源](docs/DATA_SOURCES.md)。

### 6. 学术中心：会议目标、日历与 ICS
- CCFDDL 社区目录检索（关键词、CCF A/B/C 筛选、分页、届次详情与来源链接）。
- 将会议届次加入当前项目目标，记录来源、抓取时间、届次与截止日期；项目之间隔离。
- 当前项目日历仅读取已保存目标的日期；缺失日期保持空状态，不估算。可导出 ICS（含来源链接、时区与“社区数据，请核验官网”说明），可直接导入 Outlook / Apple Calendar / Google Calendar。
- 会议目标可移除，并有按项目展示的目标列表。

### 7. 实验记录、任务与本地数据
- 实验记录：手动创建/编辑实验，维护指标、参数、数据集、备注与标签；实验对比表、CSV 导入、列表 CSV 导出、对比表导出到 Smart Table；界面明确标注为手动记录，不连接训练平台、不自动采集指标。
- 项目任务：项目任务与仪表盘任务面板（状态/到期），任务归属于项目；当前不包含根据投稿日期自动生成任务的流程。
- 本地备份：设置 → 存储 支持 JSON 状态导出与导入（恢复项目状态与写作架构记录，导入前确认替换）；项目文件支持 ZIP 导出与导入（文件树）；写作架构数据归属于项目。当前未实现带覆盖/另存/跳过冲突处理的备份恢复，也未实现浏览器→桌面项目迁移。

### 8. 中文实时翻译（V0.6.2）
- 工具栏「实时翻译」开关；同一设置也驱动 AI 写作面板里的实时翻译。
- 选区优先；无选区时取光标所在英文段落（以空行分段）；700 ms 防抖，取消旧请求，按项目+文本+目标语言缓存。
- 卡片宽度自适应源码编辑区宽度（左右各 16px 边距，不再是固定宽度的小方框）；高度随内容自适应。
- 卡片使用**反色**表面：源码为深色主题时是白底深字，源码为浅色主题时是黑底浅字；切换主题立即更新。
- 只读预览（复制按钮），绝不写回源码；显示来源范围（第 N 行/选区字数）、所用模型；错误可“重试”，未配置模型可直接打开设置。
- 不适用/超长（>1600 字符）/中文段落会给出明确提示；不截断后悄悄翻译。
- 验证：tests/live-translation.test.ts 11 项；npm run test:e2e:live-translation（真实浏览器：无模型错误 → 配置 eastex-test → 重试成功 → 反色切换 → 与 AI 面板开关同步，全部通过）。

![深色编辑器上的中文实时翻译](docs/screenshots/v06-live-translation-dark.png)

![浅色编辑器上的中文实时翻译](docs/screenshots/v06-live-translation-light.png)

## 快速开始

### 环境要求
- Node.js ≥ 22、npm ≥ 10。
- 本地 TeX 发行版（真实编译需要）：XeLaTeX、pdfLaTeX、LuaLaTeX、bibtex、biber、synctex、kpsewhich。缺少 TeX 时应用仍可打开并明确显示不可用状态。
- 推荐视口 1440 × 900；E2E 使用 Microsoft Edge（Playwright）。

### 常用命令

~~~bash
npm install
npm run dev            # 本地服务 + Vite 开发
npm run build          # tsc --noEmit + vite build
npm run preview        # 生产预览
npm run typecheck      # 仅类型检查

npm test               # 全量 Vitest
npm run test:latex     # 真实 LaTeX 集成测试
npm run test:e2e       # 既有全量 E2E（隔离栈）
npm run test:e2e:account
npm run test:e2e:collab
npm run test:e2e:live-translation   # 中文实时翻译浮窗：需先 npm run build
npx vitest run tests/collab.test.ts tests/collab-compile.test.ts

npm run desktop:build  # 构建桌面端（dist + desktop-dist）
npm run desktop:dist   # 生成 Windows NSIS 安装包
~~~

> E2E 默认启动临时数据目录与专用端口的隔离栈，不触碰仓库 .eastex 与正在运行的 preview。测试前先执行 npm run build。
> 打包时 Electron 下载依赖网络；如 GitHub 直连超时，可设置 ELECTRON_MIRROR 与 ELECTRON_BUILDER_BINARIES_MIRROR 使用可用镜像。

## 文档索引

| 文档 | 内容 |
| --- | --- |
| [架构文档](docs/ARCHITECTURE.md) | 整体架构、进程与存储、模块边界、安全边界 |
| [协作架构](docs/COLLABORATION.md) | 权威关系、权限、Yjs/离线、评论、版本、共享编译、限制 |
| [协作部署与回滚](docs/COLLAB_DEPLOYMENT.md) | 部署步骤、备份、nginx/WSS、cron、验证与回滚 |
| [协作测试报告](docs/COLLAB_TEST_REPORT.md) | 后端、真实 LaTeX、双浏览器 E2E、线上与安装版 smoke |
| [账号系统](docs/ACCOUNT_SYSTEM.md) | 注册、邮箱验证码、登录门禁、服务端部署与安全 |
| [AI Research Copilot](docs/AI_RESEARCH_COPILOT.md) | AI 模型、上下文、写作、工具与安全边界 |
| [视觉排版引擎](docs/VISUAL_LAYOUT_ENGINE.md) | POM、PDF 几何映射、排版补丁与校验 |
| [数据来源](docs/DATA_SOURCES.md) | 学术数据来源、可追溯字段与核验说明 |
| [V0.5 验证记录](docs/V05_VERIFICATION.md) | Academic Intelligence 的验证与边界 |

## 验证与质量

- 协作：tests/collab.test.ts 8/8、tests/collab-compile.test.ts 1/1（真实 pdflatex + bibtex + PNG + 多文件 → PDF 文本校验）、scripts/e2e-collab.mjs 13/13（alice/bob/carol 三用户、三套独立本地服务栈，56.1 s，隔离校验通过）。
- 账号：tests/account.test.ts 18/18；真实 QQ 邮箱 SMTP 验证码注册已实测；生产账号与邮箱验证码流程已上线。
- 全量：最近一次 npm test 为 960/961 通过（唯一失败是依赖外部 CCFDDL MCP 响应的既有测试；并非协作功能失败）；V0.6.3 的 tests/live-translation.test.ts 共 11 项（含 ok=false 保护提示/不受支持选区用例）。
- 实时翻译：npm run test:e2e:live-translation 通过（无模型提示 → 配置 eastex-test → 重试得到候选 → 深/浅主题反色 → 与 AI 写作面板开关同步 → 关闭）；typecheck/build 通过。
- 桌面：0.6.0 安装包构建成功并安装；安装版真实登录并打开线上协作项目 main.tex。
- 每次提交前建议执行：npm run typecheck && npm run build && npm test。

## 已知限制

- 中文实时翻译依赖当前可用的 AI 模型：未配置（或模型报错）时只显示明确错误与设置入口，不会伪造翻译。段落超过 1600 字符会提示改用选区；每次只翻译当前段落/选区。

- 协作：单实例 JSON 存档 + 内容寻址 blobs + Yjs 文件；无多实例横向扩展与事务数据库。协作数据在服务器磁盘上不作端到端加密。删除协作项目为软删除，历史数据与每日备份不会立即物理清除。
- 共享编译依赖发起者桌面本机 TeX；服务器不执行 LaTeX。新成员若需编译需在本机具备 TeX 环境。
- AI/可视化/Smart Table 的候选结果尚未接入协作 Y.Doc；目前提供版本守卫补丁 API 与冲突检测，完整 UI 接入未完成。
- 离线编辑只在当前会话内存保留，未接 IndexedDB 刷新持久化；可导出本地副本。
- 邮件邀请尚未实现：当前需自行发送邀请链接或按用户名添加成员。
- 下列能力未在当前代码中实现，因此不在本 README 的能力清单中：按投稿日期自动生成任务、浏览器→桌面项目迁移、带冲突处理的 JSON/ZIP 备份恢复流程、Crossref/OpenAlex 期刊元数据、模板合规检查。
- CCFDDL 为社区维护数据，截止日期、届次、时区、排名与历史录用统计均以官网为准；缺失值保持未知，不估算。
- 部分外部模型、训练平台监控、W&B/MLflow 同步、OCR、商业期刊指标等能力依赖外部 API/授权，未配置时显示不可用；详见相关文档。

## 目录速览

~~~text
src/modules/        协作、编辑器、论文排版、文献、实验、会议、设置等界面模块
src/store/          Zustand 状态与本地持久化
server/             本地 LaTeX/文件服务、AI、学术、账号与协作服务
shared/             前后端共享契约与校验
desktop/            Electron 桌面壳
tests/              单元/集成测试与真实 LaTeX 夹具
scripts/            E2E、截图与开发脚本
docs/               架构、验证与部署文档
~~~

## License

MIT
