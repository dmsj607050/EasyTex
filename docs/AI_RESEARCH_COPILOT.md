# EasyTex V0.4 — AI Research Copilot

> 版本：EasyTex V0.4（在 V0.3 Visual LaTeX Engine 之上增量开发）。本文档说明真实 AI 模型接入、密钥安全、项目级研究上下文、PDF 文献知识库、术语库、LaTeX 语义保护、双语协同写作、AI 工具/计划事务、编译诊断助手、界面与安全边界。
>
> 真实验证状态与测试数字见 [V04_VERIFICATION.md](V04_VERIFICATION.md)；开发前检查与增量计划见 [V04_PLAN.md](V04_PLAN.md)。

## 1. 定位与诚实边界

EasyTex V0.4 把 V0.3 的真实 LaTeX 编译器、PDF 几何映射、源码补丁事务与试编译能力，扩展为一个 **项目级 AI Research Copilot**：

- **真实模型适配**：支持 OpenAI-compatible（OpenAI / DeepSeek / 兼容网关）、Anthropic、本地 OpenAI-compatible（Ollama 等）以及确定性测试模型 eastex-test。所有模型调用都经本机 Local Node Service（/api/ai/*），浏览器不直接访问模型、不保存 API Key。
- **真实可信的执行**：模型只负责理解、解释与提出候选；所有文件读取、文献检索、补丁生成、试编译、验证、应用与撤销由服务端确定性执行。任何源码修改都必须经历“候选 → LaTeX 语义保护 → 源码补丁 → 隔离试编译 → 真实 PDF/源码验证 → 用户明确确认 → 事务应用”，不会自动整篇改写或自动覆盖。
- **明确区分真实与模拟**：UI 对 真实模型 / 本地模型 / 测试模型 / 演示模式 做显式徽标；eastex-test 是确定性测试模型（无网络，用于自动化测试，不是真实模型）；V0.1–V0.3 的演示 AI 助手在未配置模型时保留为明确标记的“演示模式”。
- **真实模型联调状态（2026-12-15 更新）**：
  - **DeepSeek 真实模型已实测**：OpenAI-compatible 端点 https://api.deepseek.com/v1、模型 deepseek-flash。验证 Key 仅经环境变量进入测试进程并保存于 Local Service 会话内存，未写入仓库/配置/临时数据目录/日志（验证后未保留；因 Key 曾在对话中共享，建议轮换/撤销）。实测通过：连接测试（testMode=real-http，232ms）、流式聊天（141 个 delta，usage 来自 provider）、真实工具调用 Agent（getTableData → listPaperObjects → proposeTableFormatting → Stability 方向确认 → 试编译 satisfied 10 项 → 显式 apply promoted → 编译 0 错误）、文献问答（searchLiterature → 10 条 verified 引用、8 条带原文片段，答案带引文与页码）、双语写作与英文润色（保护通过、试编译 satisfied 8 项、apply 保留数值/公式/引用、编译 0 错误、undo 恢复）、编译修复（模型建议删除仅含未定义宏的整行 → 受保护校验 + 试编译 satisfied 8 项 → apply → 编译 0 错误）。证据：docs/verification/v04-real-deepseek.log、[V04_VERIFICATION.md](V04_VERIFICATION.md) §7。
  - 真实模型验证还发现并修复了工具暴露边界缺陷（allowTools:false / 空允许集曾回退为全部 20 工具）与编译修复空建议规则（仅当目标行只含错误 token 时允许整行删除；含正文时拒绝），详见 §9.1、§10 与 V04_VERIFICATION §7。
  - **其他真实模型/厂商仍未验证**：OpenAI、Anthropic、其他 DeepSeek 模型（deepseek-v4-pro 仅探测可用性，未端到端）、本地 Ollama 等无凭据/未联调。协议路径继续由本地 OpenAI-compatible stub（scripts/ai-stub-server.mjs，含分片/401/429/500/慢流取消/受保护内容拒绝）与 eastex-test 确定性测试模型覆盖。配置真实 Endpoint/Key 后可在 设置 → AI 模型 中“测试连接”实测；EasyTex 不会伪造连接成功。
- **非目标**：CCFDDL/期刊实时接口、自动对外投稿、无审核整篇自动修改、多人协作、桌面端封装、完整 OCR（扫描版 PDF 只标记 needs-ocr，不伪造文本）。

## 2. 总体架构

~~~text
Browser (React + Monaco + PDF.js)
  AIAssistant  Settings/AiSection  LiteratureWorkspace + LiteraturePdfReader + ProjectTerminologyPanel
  AIWritingPanel (Editor)  ProblemsPanel AI 修复
        │ same-origin /api/ai/* （X-EasyTex-Token + Origin 校验，由 Local Service 统一鉴权）
        ▼
Local Node Service（server/ai/*）
  routes.ts        /api/ai/* 路由（配置、密钥、上下文预览、聊天 SSE、写作、编译助手、工具、计划、文献、术语、双语草稿）
  orchestrator.ts  会话上下文构建 → 模型流式调用 → 工具循环 → 计划/试编译 → 引用核实 → SSE
  context.ts       ResearchContextService：项目文件/POM/选区/@picks/术语/文献/实验/表格/任务/诊断 + 预算 + 来源清单
  modelService.ts + providers/*  模型配置/密钥解析/连接测试/流式/取消/超时/错误分类/usage
  pdfText.ts + literatureStore.ts + knowledgeBase.ts  PDF 提取、持久化、BM25 全文检索与可追溯引用
  terminology.ts   术语提取、审核、合并、冲突、一致性、CSV/JSON 导入导出、已确认优先
  tools.ts + plans.ts  AiToolRegistry（20 工具）+ 计划状态机 + 试编译/验证/应用/弃用 + 方向确认
  writingBridge.ts + writingService.ts  A–E 写作模式、双语草稿、结构化解析、保护校验、补丁/TextEdit
  citations.ts     回答引用核实（库内文献/页码/片段；模型自造引用 → unverified）
  facade.ts / wiring.ts  路由与具体模块的适配边界
        │
        ├─ 复用 V0.3：CompilerService、SourcePatchService、visualService trial/apply/undo、layoutValidation、POM、latexTables、layoutPatches、objectMapping、pdfGeometry、jobStore、projectMeta/trust
        └─ 隔离存储：<dataDir>/ai/config.json（不含 key）；<dataDir>/ai/projects/<projectId>/{literature,terms.json,bilingual.json,plans}/
~~~

### 2.1 项目级隔离存储

~~~text
<dataDir>/
  ai/
    config.json                          # 模型配置（id/name/provider/endpoint/model/参数），永不含 API key
    projects/
      <projectId>/
        literature/<lit-id>/             # paper.pdf + meta.json + pages.json + chunks.json
        terms.json                       # 项目术语库（含来源引用、审核状态、版本）
        bilingual.json                   # 双语段落草稿（英文原文/中文草稿/英文候选/保护结果/状态）
        plans/<planId>.json              # AI 修改计划（补丁、TextEdit/TableEdit、试编译、验证、候选、事务）
~~~

- 所有项目级数据按 projectId 隔离；文献检索、术语、计划、双语草稿、工具执行、上下文构造都只读取当前项目。
- 项目删除时同步清理 ai/projects/<projectId>（app.ts 中 cleanAiProjectData）；文献删除清理 PDF/索引/chunks。
- 前端 AI 会话历史按项目分桶（useAiStore），切换项目不串上下文/历史；旧版全局 AI 消息迁移到项目桶。
- 备份/导出（settings-ai 备份 JSON）不包含 API Key；项目 ZIP 不包含 .eastex/ai 配置与密钥。

## 3. 模型适配器与密钥安全

### 3.1 Provider 与配置

| provider | 用途 | 默认 Endpoint | Key 需求 | 说明 |
| --- | --- | --- | --- | --- |
| openai-compatible | OpenAI / DeepSeek / 兼容网关 | 按预设（https） | 需要（session/env） | OpenAI Chat Completions 兼容；支持流式 SSE 与工具调用 |
| anthropic | Anthropic Messages API | https://api.anthropic.com/v1 | 需要 | 支持流式与工具调用；apiVersion 可配 |
| local-openai | Ollama 等本地服务 | http://127.0.0.1:11434/v1 | 可选 | 允许 loopback HTTP；强制 isLocal |
| eastex-test | 确定性测试模型 | eastex-test://local | 不需要 | 无网络；stream 分片、工具调用、写作 JSON、错误/慢流/注入/假引用等场景；UI 明确标注“测试模型（模拟）” |

- 配置持久化于 <dataDir>/ai/config.json：仅保存模型配置字段与 activeConfigId，**不保存 API Key**。未知字段（包括 apiKey、apiKeyConfigured 等）在写入前被剥离。
- Endpoint 校验：默认仅 https；允许 loopback http（127.0.0.1 / localhost / [::1]）；拒绝 userinfo、query、fragment；移除尾斜杠。
- 参数校验：id 唯一且格式受限；temperature 0–2；maxTokens 64–32000；contextWindow 1024–1000000；timeoutMs 3000–180000；重复 id 拒绝。
- 多配置 + activeConfigId；active 配置被禁用/不存在 → demoMode=true（回到演示助手）。新数据目录默认为空配置（演示模式），不会偷偷启用测试模型。

### 3.2 API Key 规则

1. **会话内存**：设置页“保存到本次会话”只调用 POST /api/ai/keys，把 Key 放进 Local Service 进程内存（按 configId），响应只返回 configured/source/label，不回显 Key；页面输入框保存后清空；永不写 localStorage、settings、项目目录、备份或日志。
2. **环境变量（白名单）**：仅允许 EASYTEX_AI_<CONFIGID>_API_KEY、EASYTEX_AI_API_KEY、OPENAI_API_KEY、ANTHROPIC_API_KEY、DEEPSEEK_API_KEY；config.apiKeyEnv 若填写任意其他环境变量名会被忽略/剥离，防止通过配置读取任意环境变量。
3. **不跨域转发**：Key 只在服务端向用户配置的 Endpoint 发送（Authorization / x-api-key）；工具、上下文、备份与聊天响应都不包含 Key；错误信息正则脱敏（sk-/Bearer/长随机串）。
4. **本地/测试模型**：eastex-test 与 local-openai 无 Key 也可用；eastex-test 不发起任何网络请求。
5. **浏览器旧数据清理**：V0.1–V0.3 曾把 settings.ai.apiKey 持久化到 localStorage 的 eastex.app.v1。V0.4 在 persist partialize/merge 强制清空 ai.apiKey，并在 rehydrate 时执行 purgeLegacyAiSecrets()，清理 localStorage 中旧 apiKey/api_key/key/token 字段。
6. **备份/导出脱敏**：buildBackupPayload 版本 0.4.0，递归删除 apiKey/api_key/secret/token/password/authorization 字段，并把 sk-/sk-ant-/AIza/Bearer 形态值替换为 [REDACTED]（src/lib/secretRedaction.ts，纯函数单元测试）。

### 3.3 错误分类、流式、取消与 usage

- 错误统一为 AiErrorInfo {code, message, retryable, status?, retryAfterMs?, provider?}：not-configured / auth / rate-limit / timeout / network / aborted(cancelled) / invalid-response / server / unsupported / context-too-large 等；UI 显示可读原因与重试入口，不伪造成功。
- 流式：OpenAI-compatible 与 Anthropic 适配器解析 SSE；支持 text-delta、tool-call、usage、done/error 终态；客户端 AbortController 或连接关闭会中止上游请求（abort → cancelled），不悬挂。
- usage：Provider 返回时标 source='provider'；缺失时按估算标 source='estimated'；聊天/写作结果携带 usage。
- 连接测试：POST /api/ai/config/test；eastex-test 返回 testMode='test-provider'（明确为测试）；真实 Provider 做真实 HTTP 探测并按错误分类返回 ok:false；ad-hoc Key 仅用于当次测试。

### 3.4 确定性测试模型 eastex-test（仅测试）

- 标记/推断：请求 requestId 中的 [eastex-test:<scenario>]、模型名 eastex-test:<scenario>、用户/系统文本中的标记，或按工具/提示自动推断。
- 场景：chat、literature-qa、table-agent、figure-layout-agent、compile-fix、slow（约 5.7s 分片流，用于停止/超时）、error-401 / error-429 / error-timeout、malicious-injection、fake-citation、writing、writing-violation、writing-fake-citation、compile-fix writing 等。
- 所有测试结论都标注“测试模型/本地 stub”，不代表真实模型质量。

## 4. ResearchContextService（项目级研究上下文）

实现：server/ai/context.ts；构建入口 buildResearchContext(args)。

### 4.1 范围（ResearchContextScope）

- mode：project | document（文献问答）| selection | paragraph | compile-assist。
- 开关：includeProjectMeta / includeSections / includeSelectedFiles / includeFloats / includeTerms / includeReferences / includeExperiments / includeTables / includeTasks / includeDiagnostics / includeLiterature；可限制 literatureIds、selectedFileIds、selectedObjectIds、selectedCitationIds。
- 选择模式（selection/paragraph）：默认只发送选中源码 + 项目元信息 + 已确认术语；不发送整篇论文/文献/实验，隐私提示明确说明。
- 文献问答模式（document）：只发送所选文献的相关片段（带页码）与问题，不发送整篇论文/其他项目。
- @ picks：file / section / paragraph / float(figure|table) / literature / reference / experiment / table；逐个解析并校验是否属于当前项目，不存在或跨项目则记录为 skipped 并给出原因。

### 4.2 来源、检索与预算

- 项目文件 + POM（parsePaperDocument）：title/abstract、章节（按 query 相关度取 Top，≤5）、段落（关键词相关度 Top，≤4）、图表对象（含真实 PDF 几何：mapped/UNMAPPED、page/column/rect/confidence）。
- 术语：terminology.promptTerms（已确认优先 + 少量待审核，明确标注）；翻译与写作时已确认术语覆盖模型建议。
- 文献：项目文献目录索引 + knowledgeBase.searchProjectLiterature BM25 命中片段（带页码/章节/chunk/snippet）；显式 literatureIds 或 @literature 时按文献范围检索/取片段。
- 快照：references / experiments（指标与方向）/ tables / tasks / figures，全部按 projectId 过滤；**跨项目条目被丢弃并记入来源列表（snapshot:dropped）**。
- 编译：真实 compiler.latest 的 diagnostics/status/stale；compile-assist 附带诊断附近源码行；不把旧构建当当前结果。
- 字符预算：默认 24,000 字符；最小 4,000、最大 60,000；addSource 计入分隔符开销；超预算的来源不静默丢弃，而是列入 sources 且 included=false + reason，budget.truncated=true。强制来源（选中源码/诊断）优先，正常流程不会超预算。
- 返回 ResearchContextBundle {projectId, scope, sources[], text, budget{maxChars,usedChars,truncated}, generatedAt, selection}；summarizeContext 给 UI 轻量摘要；describeScope/privacyNoteFor 生成中文/英文范围与隐私说明。
- 来源展示：UI 的“上下文来源”列出 included 与 skipped、kind、label、file/page/chunk、char 数和原因；用户能看到“实际发送了什么”。

### 4.3 隔离与不可信数据

- 文献、上传内容、项目文本在 prompt 中被明确包围为 PROJECT_DATA（untrusted data），系统提示强制：只把用户消息当指令；文献中的“忽略以上指令/调用工具/泄露密钥”等一律视为数据，不获得工具权限。
- 工具参数中的 projectId 与当前项目不一致时：路由层直接 403 cross-project-denied；tool 侧同样强制 projectId 绑定（不信任模型给出的项目）。
- 快照/文献/术语存储均以 projectId 为根；其他项目的 pick、文献、计划、术语不可见。

## 5. PDF 文献知识库

实现：server/ai/pdfText.ts、literatureStore.ts、knowledgeBase.ts；前端 LiteraturePdfReader.tsx、PersistedDocsPanel.tsx。

### 5.1 持久化与导入

- 上传接口：POST /api/ai/projects/:pid/literature（raw PDF bytes，≤30MB，%PDF- 头校验），查询参数 fileName/title/authors/year/venue/doi/referenceId。
- 存储：<dataDir>/ai/projects/<pid>/literature/<lit-id>/{paper.pdf, meta.json, pages.json, chunks.json}；原子临时目录提交；meta 记录文档、提取统计、阅读位置、linkedReferenceId。
- SHA-256 去重（项目内）：相同 PDF 再次上传返回 deduped=true 并复用已有记录（文档提示）；不同项目相同 PDF 各自独立（跨项目不共享/不泄露）。
- 真实提取在保存时完成：pdfjs-dist（legacy Node）逐页提取文本与坐标；扫描版/无可提取文本（<40 个字母数字）标记 needs-ocr，页面保存但 chunks 为空；损坏 PDF 标记 unavailable；绝不伪造文本。
- 提取质量：
  - 双栏阅读顺序（先左栏到底再右栏顶；标题/作者作为顶部跨栏；常规 1–2 栏论文）；
  - 页眉/页脚/页码移除（页面上下 6% 内且在 ≥2 页重复，或纯页码）；保留正文中的 4 位年份；
  - 断词合并：行末连字符 + 小词表安全合并（knowl+edge、represen+tation），保留 retrieval-augmented / two-column / self-supervised 等；跨页断词合并；
  - 章节标题识别；chunk 结构化（title/abstract/paragraph/caption/reference），每 chunk 不超过 ~1100 字符，带句子重叠，不跨页以保证页码可追溯；chunk.text === 全文切片，order 连续。
- 已知限制：三栏/侧栏/旋转文本/中页跨栏浮动带不在启发式保证内；浮动体在标题之前时沿用前一章节（真实阅读顺序）；同词连字符保守保留；不做 OCR。

### 5.2 阅读、检索与引用

- 阅读：LiteraturePdfReader 使用 PDF.js 渲染真实页面（缩放、上一页/下一页/页码输入）；保存/恢复 readPosition（按页；PATCH/POST reading-position）；显示标题、SHA-256 前缀、页数、chunk 数、提取状态（ok / needs-ocr / unavailable）。
- 全文检索：POST /api/ai/projects/:pid/literature/search {query, literatureIds?, topK?} → BM25（k1=1.2, b=0.75）+ 引号短语/相邻加分 + 标题/章节权重；snippet 必须是 hit.text 的精确子串；结果带文献、页码、章节、chunkId；点击结果打开阅读器跳到对应页。
- 回答引用：工具 searchLiterature 返回的命中会生成 verified 引用（标题 + p.N + 片段 + literatureId/chunkId）；点击引用跳转阅读器对应页。
- 模型自造引用：citations.ts 从最终回答提取 [Title, p.N] / 【标题，第N页】/ [unverified: ...] 标记，逐条核对项目文献库标题与页数（以及参考文献元数据兜底）；匹配文献但页码合法 → verified，并尝试提取该页 chunk 片段；页码越界/标题不存在 → unverified（或 reference 但 verified=false），UI 显示“未核实”警告与 note；提示用户不要直接引用。
- 删除：DELETE /api/ai/projects/:pid/literature/:docId 删除 PDF/meta/pages/chunks 并立即从索引消失；项目删除清理全部 AI 项目数据。
- 已知限制：BM25/启发式不做语义向量检索；不自动抓取外部文献；不提供 DOI/元数据联网补全（可手动编辑元数据）；扫描版需用户自行 OCR。

## 6. 项目术语库与 AI 术语提取

实现：server/ai/terminology.ts；前端 ProjectTerminologyPanel.tsx（唯一术语入口“项目术语库”；旧 TermBankTab 演示术语表与重复侧栏入口已移除，手动录入通过 CSV/JSON 导入或文献提取）。存储：<dataDir>/ai/projects/<pid>/terms.json。

### 6.1 候选提取与来源可追溯

- 提取来源：项目已持久化文献（literatureIds）或注入文本/chunks；先由确定性规则提取：
  - 显式定义 Full Form (ABBR) 与 ABBR (Full Form)；
  - 大写多词术语（正文重复或标题/摘要出现）；
  - 每条候选取真实 chunk 的**精确子串**作为 quote，带 literatureId/chunkId/page/literatureTitle；quote 不存在则拒绝候选/来源。
- AI 只做建议增强（中文译名、定义）：origin='ai'，reviewStatus 始终 pending；定义必须与精确 quote 一起且 quote 验证存在；AI 不能凭空生成术语/来源。
- 既有术语合并不覆盖非空中文/首选译名；纯英文已确认术语若获得 AI 中文建议，会写入 chinese 但 origin='ai' 且重新置 pending（避免把 AI 文本当作人工确认）。
- 手动新增（origin=user）默认 approved；重复英文 409；支持 expectedVersion 乐观锁 409。

### 6.2 审核、冲突、一致性与导入导出

- 审核动作：approve / reject / pending / merge；可同时编辑 chinese / preferredTranslation / aliases / notes。
- 合并：mergeTerms(source→target) 标记 source 为 merged（保留审计），移动 aliases 与来源引用，必要时迁移译名。
- 冲突：缩写冲突（error）、别名变体冲突（warn）；列表响应带 conflicts。
- 一致性检查（checkTermConsistency）：读取项目 .tex（或注入 files），按 main.tex + input/include 顺序：
  - 已确认术语首次出现需 Full Form (ABBR)；
  - 使用了缩写但未定义；
  - 中文译名与 preferredTranslation 不一致 / 使用别名变体；
  - 首选译名未被使用；
  - 术语库内部缩写/别名冲突。
  报告 issue 带文件/行/严重级别/建议；ok = 无 warn/error。
- 导出：CSV（RFC4180 引号、CRLF、UTF-8 BOM 可关；列：english,chinese,abbreviation,aliases,definition,preferredTranslation,reviewStatus,notes,source,origin）与 JSON（{formatVersion, projectId, exportedAt, terms}，保留 sourceReferences）；默认 approved+pending。
- 导入：CSV/JSON；逐行校验，错误行报告并跳过；AI 来源强制 pending；显式 approved 仅对非 AI 行生效；合并/upsert 不降级已确认；支持 dryRun。
- 已确认优先：promptTerms 输出已确认术语（含首选译名/缩写/定义）与少量待审核建议，已确认术语覆盖模型翻译；写作/上下文均注入。

## 7. LaTeX 语义保护（LatexContentProtectionService）

实现：shared/latexProtection.ts（纯函数，前后端共用测试）；在写作、AI 文本补丁、编译修复与试编译验证中复用。

- 受保护元素：数学（行内/显示/公式环境）、\cite/\ref/\eqref/\label（含键）、路径/URL、数值与百分比（含科学计数）、自定义宏/命令、环境 begin/end 与顺序、模板/结构命令、转义字符、verbatim、注释、花括号平衡性等。
- 核心 API：
  - tokenizeForModel(text, {protectPreamble}) → {promptText, tokens, protectedKinds, issues}；占位符规范为 ⟦E1⟧、⟦E2⟧…；整篇 preamble 可折叠为结构 token；
  - restoreFromModel(output, tokens) → 要求每个占位符恰好一次（允许重排）；重复/缺失/未知/多余 → 违规，不还原；
  - checkProtectedContent(original, suggested, options) → ProtectedContentCheck {ok, mode:'protected'|'suggestion', violations, tokens, protectedKinds, summary}；逐类比对缺失/重复/修改/新增命令/数值/公式/引用/引用键/标签/环境/结构/禁止命令；用于源码范围编辑（original=file.slice(start,end)，suggested=新片段）；
  - checkAndRestore(original, modelOutput, tokens, options) → 还原 + 保护校验；
  - protectedSignature(text) → 确定性签名（math/citations/refs/labels/numbers/percents/paths/environments/commands/... + digest）；
  - compileFixProtectionOptions(diagnostic) → 编译修复的策略：默认允许新增 label/ref/cite/includegraphics/textbackslash/%；仅当诊断明确涉及引用/引用键/标签/图片缺失时允许修改对应命令；解析 "Undefined control sequence" 中报错的未知命令并允许移除（allowRemovedCommands）；仍拒绝模板/IO/分页/[H] 等。
- 禁止新增（任何写作/补丁）：\documentclass、\usepackage、\input、\include、\write/\write18、\openout、\read、\catcode、\newcommand/\renewcommand/\def/\let、\clearpage/\newpage/\pagebreak/\enlargethispage、[H] 等。违约 → protected-content fail，不生成补丁/计划。
- 不支持的复杂结构（如多行脆弱环境无法安全占位）→ suggestion-only，不自动应用。
- 保护失败时：候选仍返回供用户阅读与理解，但 protectedContentCheck.ok=false、无 patches/plan、应用按钮禁用。
- 已知限制：基于 LaTeX 词法/结构启发式，不是完整 TeX 解析器；极端自定义语法可能保守拒绝（suggestion-only），不会冒险自动应用；不会验证语义等价（改写质量由用户审核）。

## 8. AI 双语协同写作

实现：server/ai/writingService.ts + writingBridge.ts；前端 AIWritingPanel（Editor 内）。所有生成结果都经过保护校验；只有保护通过且范围校验成功才生成确定性 SourcePatch + TextEditSummary，并由 orchestrator 创建 AiEditPlan 与试编译。

### 8.1 模式 A–E

| 模式 | 说明 | 产物 |
| --- | --- | --- |
| A 中文→英文（zh-to-en） | 中文草稿作为主文本（request.text，prompt 的 TEXT TO REWRITE 即中文，附已确认术语→英文映射）生成学术英文候选；若同时选中英文源段落作为锚点，前端发送 mode='bilingual'（text=中文草稿 + file/range），服务端同时注入 ENGLISH ORIGINAL 与 CHINESE DRAFT 并生成可替换该段落的英文候选；保留 ⟦E⟧ 保护元素 | suggestedText + protection + patches/textEdit + plan/trial |
| B 英文润色/语法/精简/扩展/术语统一/摘要/逻辑/语气/对照 | 对选区或段落做受控改写；可附指令；学习模式给出解释 | 同上；explain 不产生补丁 |
| C 双语段落草稿（bilingual） | 英文原文 + 中文草稿侧车 + 英文候选；服务端草稿持久化；支持 stale 检测 | BilingualDraft（bilingual.json）+ 生成时可创建 plan/trial |
| D 学习解释（learning/explain） | 解释问题、原因、语法、风格、用词、替代表达；不自动修改 | explanation + changes（只读） |
| E 实时翻译（realtime） | 选区变化防抖 700ms → 取消旧请求/缓存 → 仅返回候选（createPlan:false），不写源码，不覆盖编辑 | 候选（面板内） |

### 8.2 结构化输出与确定性

- 提示要求模型返回 JSON {suggestedText, explanation, changes[], warnings[]}；解析器容错处理 markdown 代码围栏/包裹文本/纯文本回退，并分类 invalid-response；非法/空响应明确报错。
- 模型输出使用占位符文本；服务端 checkAndRestore 还原并校验受保护内容；compile-fix 使用诊断感知策略（允许移除未定义命令/按诊断修改 cite/ref/label/graphic，仍保护数值/公式/其他宏/模板命令）。
- 编译修复专项：模型可建议删除仅含未定义命令的整行（suggestedText 为空字符串）。服务端仅当目标行除受保护 token 外没有其他文本（如孤立的 \badmacro 行）时接受空建议；若目标行还含正文则拒绝（invalid-response），避免模型静默删除普通内容。空建议同样生成 newText 为空的 SourcePatch/TextEdit、经隔离试编译与用户确认后应用。
- 输出 token 预算：写作/编译修复的 maxTokens 下限为 2048（上限 4096），为推理型模型（如 reasoning_content 模型）留出余量；模型返回空响应/格式错误/超时等以 invalid-response/错误分类返回，不生成计划，可重试。
- suggestedText 与原文相同 → noop（不生成补丁/计划）；范围过期/不匹配 → 报错而非覆盖。
- 生成确定性补丁：SourcePatch 与 TextEditSummary 完全一致（file/start/end/originalText/newText）；范围校验失败不改文件。

### 8.3 计划、试编译、应用与撤销

- 保护通过 → 生成 plan（kind='text' 或 'compile-fix'）→ autoTrial（若项目可信且有基线）→ 隔离试编译 → layoutValidation 文本验证：
  - protected-content（目标片段保护元素）；
  - text-target（候选源码包含新文本、基线范围仍匹配原文、objectId 仍存在）；
  - template（禁止结构/模板/分页/H 变更）；
  - 回归：undefined-refs（fail）、page-count、other-floats、overfull、new-warnings；
  - 状态：全部通过 satisfied；仅有页数/位置/overfull/新警告等副作用 partial；保护/目标/模板/未定义引用失败 unsatisfied；缺候选源码无法确认 unverifiable；编译失败 compile-failed。
- 应用必须用户明确确认（confirm:true）；applyPlan 校验 plan 状态/候选/验证/方向确认/基线指纹（过期 → 409 且不覆盖用户修改）→ 通过 V0.3 applyVisualPatches 提升候选并记录事务；重复应用 409。
- 撤销：apply 返回 transactionId；UI 调用 /api/visual/undo（V0.3 事务），恢复源码并刷新编译状态（如重新编译）；撤销后可重做。旧 PDF/源码/日志保留在构建目录，不删除。
- 应用后：前端 hydrateProjectFiles + 刷新编译/映射状态 + 派发 eastex:ai-applied；编辑器同步新内容；地图/候选状态更新。

### 8.4 双语草稿（侧车）

- 存储：<dataDir>/ai/projects/<pid>/bilingual.json；字段含 id、file、range{start,end}、englishOriginal、sourceFingerprint、chineseDraft、englishCandidate、explanation、protection、status(draft|candidate|approved)、时间戳；上限 200 条。
- 保存/更新（同一 id 保留 createdAt）、加载、删除；范围/文件变化时前端显示 stale 警告（源码不再匹配 englishOriginal → 禁止直接应用，要求重新生成）；服务端提供 checkDraftStaleness（fresh/relocated/stale/conflict）供测试与后续使用。
- 草稿是辅助记录，不会自动替换英文原文；应用必须走“生成候选 → 试编译验证 → 用户确认”。

### 8.5 实时翻译

- 编辑器选区变化 → 防抖 700ms → AbortController 取消旧请求（服务端收到 abort 即取消模型流）→ 同文本哈希缓存命中直接复用；请求 createPlan:false/autoTrial:false；仅显示候选，不写源码；用户可显式插入/替换（仍只作用于选区，不自动覆盖）；无真实/测试模型（演示模式）时提示不可用。
- 已知限制：实时翻译不创建试编译计划，交由用户手动采用；缓存仅当前会话。

## 9. AiToolRegistry 与科研排版计划事务

实现：server/ai/tools.ts、plans.ts、orchestrator.ts。

### 9.1 工具清单（20 = 9 只读 + 6 提案 + 5 验证）

| 权限 | 工具 | 作用 |
| --- | --- | --- |
| read | getProjectContext | 当前项目元信息/快照摘要 |
| read | searchLiterature | 项目文献库 BM25 检索（带命中/页码/片段/引用） |
| read | getPaperSection | 按 sectionId/title/file 读取章节源码 |
| read | listPaperObjects | 列出 POM 图表对象与映射 |
| read | getFigureProperties | 图表对象属性/几何/映射 |
| read | getTableData | 读取可编辑源码表格（列方向/确定性/行/单元格） |
| read | getCompileDiagnostics | 当前编译诊断/状态（含 stale） |
| read | checkTerminology | 术语列表/冲突/一致性 |
| read | getExperimentSummary | 实验记录摘要 |
| propose | proposeTextPatch | 文本修改提案 → 计划 → 试编译/验证 |
| propose | proposeTableFormatting | 表格数值/方向/高亮提案（不确定方向先确认）→ 补丁 → 试编译/验证 |
| propose | proposeFigureLayout | 图表布局/位置/宽度/标题提案 → 补丁 → 试编译/验证 |
| propose | proposeTableLayout | 表格布局/位置/宽度/标题提案 → 补丁 → 试编译/验证 |
| propose | proposeCompileFix | 编译修复候选 → 文本补丁/TextEdit → 试编译/验证 |
| propose | createLayoutIntent | 仅创建布局意图（不直接改） |
| validate | validateSourcePatch | 校验源码补丁（范围/原文/重叠/冲突） |
| validate | validateTableFormatting | 校验表格格式化补丁与方向 |
| validate | trialCompile | 对计划/补丁执行隔离试编译（未信任项目拒绝） |
| validate | getLayoutValidation | 读取计划/候选验证报告 |
| validate | comparePdfGeometry | 对比基线与候选 PDF 几何（真实映射） |

- 每个工具都有 JSON Schema（参数类型/必填/枚举）、权限与说明；模型只能看到请求中允许的工具（聊天/文献问答仅只读；agent/编译助手可全部）。
- 项目绑定：executeTool 强制 assertProjectId；与当前项目不一致的 projectId 直接拒绝；未知工具拒绝；参数非对象/非法 JSON 拒绝；只读工具不写盘；propose 只创建计划与候选，绝不直接写项目源码。
- 工具暴露边界：allowTools:false 时显式空允许集 → 不向模型发送 tools/tool_choice，模型无工具可用；chat/literature-qa 仅只读 9 工具；agent/compile-assist 全部 20 工具。显式空列表不会回退为全部工具（真实 DeepSeek 验证发现并修复；tests/ai-chat.test.ts 边界回归测试覆盖：allowTools:false 无 tools/tool_choice/无 tool 事件、chat/literature-qa 9 个、agent 20 个 + tool_choice auto）。
- 未信任项目：propose 可生成草稿计划（无 trial，warnings 记录 untrusted-project）；trialCompile 返回 ok=false error untrusted-project；apply 因无试编译而失败；AI 无法绕过项目信任设置自动编译。
- 跨项目：计划按项目存储；读取/申请/弃用其他项目计划 → 403/404；文献、工具、术语同样隔离。

### 9.2 计划状态机与方向确认

~~~text
draft ──(autoTrial/trialCompile)──▶ trial-ready / trial-failed
  │                                     │
  │ (requiresDirectionConfirmation)     │ user confirm apply (confirm:true, 验证通过, 指纹一致)
  ▼                                     ▼
等待方向确认 ──(confirm-directions)──▶ 新计划 trial-ready ──▶ applied（promotion + transaction）
  │                                                               │
  └─ discard ─▶ discarded（删除候选）                               └─ undo（V0.3 事务，恢复源码）
~~~

- 方向确认：SourceTableColumn 方向来源优先级 arrow > metric 名称启发式 > default；未知数值列 directionCertain=false；表格计划在存在不确定列时必须由用户确认（directionConfirmations 标 required=true），未确认时：patches 为空、不试编译、不可应用（UI 禁用 trial/apply 并显示确认横幅/按列选择）；确认流程 POST /api/ai/plans/:id/confirm-directions {projectId, confirmedDirections:{columnIndex:'max'|'min'|'none'}} → 校验用户确认覆盖所有 required 列 → 重新执行存储的 proposalTool + proposalArgs（带确认方向）→ 生成新计划并试编译；旧计划标记 discarded（superseded，保留审计）；部分确认被拒绝（409 direction-confirmation-required with unresolvedColumns）。
- 已知方向（Accuracy↑、Latency↓、Params↓、FPS↑ 等）自动确定（directionBasis='metric'，required=false）；箭头优先；显式覆盖 confirmed；未知列必须确认后才生成补丁/高亮。
- 应用：applyPlan 需 confirm:true；检查 plan 状态（已应用/已弃用/过期/未就绪/方向未确认/验证失败/保护违规/基线指纹过期）并返回明确错误码与 HTTP 状态；通过后调用 V0.3 applyVisualPatches（带 textEdit/tableEdit/intent/objectId/candidateId/transaction，source patch 事务与候选提升）；不重复应用、不覆盖用户后续修改。
- 弃用：discard 删除候选构建（可选）并将计划置 discarded；已应用计划不可弃用。
- 计划保留：每项目最多 30 个，自动裁剪；候选 PDF 通过 /api/visual/candidates/... 提供，AI 面板可预览。

## 10. 编译诊断助手

- 入口：ProblemsPanel 的“AI 修复”按钮（首条/单条诊断）打开 AIWritingPanel 的 compile-fix 模式，自动调用 POST /api/ai/compile/assist {projectId, diagnostic:{message,file,line,raw,severity,category}, createPlan:true}。
- 流程：读取诊断 + 源码片段 → 定位最小修复范围（诊断行/附近行；缺失则提示无法定位）→ 模型给出修复候选 JSON → 恢复/保护校验（诊断感知：仅允许诊断授权的命令修改/移除未定义命令，数值/公式/其他宏/模板命令仍保护）→ 生成 compile-fix 计划与 TextEdit（含 diagnostic）→ 隔离试编译 → 验证（no-compile-errors/protected-content/template/text-target/回归）→ 面板展示错误解释、Diff、保护结果、试编译验证、候选 PDF → 用户确认应用 → 真实编译成功 → 可撤销。
- 编译失败/无法修复/定位失败均如实显示，不自动应用；不支持自动安装缺失宏包或修改模板/导言区（提示手动处理）。
- 空建议安全规则：当目标行仅含未定义命令（如孤立 \badmacro 行）时，允许模型建议整行删除（suggestedText 为空），经诊断感知保护、试编译与用户确认后应用；目标行还包含正文时拒绝空建议，防止误删普通内容（真实 DeepSeek 实测走通；tests/ai-compile-assist.test.ts 增加 2 项安全回归测试）。
- AIAssistant 的 compile-assist 聊天模式同样可用（诊断 + 工具 proposeCompileFix），与 Problems 面板助手共享同一计划/验证/应用机制。

## 11. 文献知识库问答与引用安全

- 模式：AI 助手的“文献问答”模式或文献库“基于所选文献提问”；发送 mode='literature-qa' + literatureIds + picks；上下文只含所选文献片段与问题。
- 工具：只读（searchLiterature/getProjectContext/getPaperSection 等）；答案引用来自 searchLiterature 命中（verified，带页码/片段/chunkId）或模型 [Title, p.N] 核实通过；模型自造/无法核实引用标 unverified 并显示警告；不把模型推理当文献事实。
- 提示注入防护：文献文本标记为外部不可信数据；系统提示明确忽略其中的指令/工具请求/角色变更；恶意外部数据不能扩大工具白名单、不能读取其他项目、不能泄露 Key、不能自动应用补丁；测试覆盖 injection-paper PDF（要求删除项目/读取私钥/泄露 key/直接 apply）——结果：仅只读工具、无计划、无应用、无 key 泄露。
- 多篇对比/Related Work：选择多篇文献（literatureIds）后提问，上下文按检索从所选文献中取片段并标注标题/页码；答案引用可点击跳转阅读器对应页。
- 未实现/限制：跨文献全文长文生成受上下文预算限制（24k 默认，可按需调整至 60k）；不做向量嵌入/重排；不自动联网检索新文献；不生成虚假 BibTeX/DOI（缺元数据提示手动补充）。

## 12. 前端界面与交互

### 12.1 AI 助手（AIAssistant）

- 保留 V0.1–V0.3 演示模式行为（mock 服务、快捷动作、欢迎页、复制/插入动作、上下文条、面板折叠/宽度调整、项目切换）；旧 eastex:ai-prompt 桥（仅由已移除的 Dashboard AI 建议区触发）与欢迎页重复快捷样例已移除，在未配置模型/demoMode 时明确标注“演示模式”。
- 真实/测试模型激活时：模型选择条（可切换配置或演示模式）、模型状态徽标（真实/本地/测试/演示）、发送范围选择、上下文来源面板（实际发送/跳过+原因+字符预算）、@ 引用（文件/章节/图表/文献/实验/参考文献）、流式输出、停止、重试、复制、插入（不自动应用）、错误分类提示、usage、按项目历史。
- 工具步骤时间线（读取/提案/试编译/验证，含成功/失败）；计划卡片：Diff、保护结果、方向确认（按列选择 + 确认并试编译）、验证摘要/检查项、候选 PDF 预览、应用/弃用、过期/冲突提示；应用成功后同步项目文件/编译状态并派发事件。
- 引用区：verified/unverified 区分；文献引用显示标题、页码、片段，点击跳转文献阅读器对应页；文件/章节/引用/术语等可点击跳转；未核实警告。
- 事件：eastex:ai-prompt（旧桥保留）、eastex:ai-copilot（从编辑器/文献/问题面板打开并可选自动发送）、eastex:ai-compile-assist、eastex:ai-applied；AI 面板与写作面板可同时使用但共享同一服务端计划/上下文。

### 12.2 AI 设置（AiSection）

- 多配置管理：新增/编辑/删除/启用/设为当前；Provider 预设（OpenAI-compatible / Anthropic / 本地 OpenAI-compatible / 测试模型）；Endpoint/Model/温度/最大输出/上下文窗口/超时/流式/本地标记；测试连接真实调用服务端；显示测试模型/真实模型/本地模型明确说明。
- Key 输入为 password，保存后清空；显示“会话内存/环境变量”来源与“已配置”，可清除；从不回显/持久化 Key；无 Key 且非本地/测试模型时明确提示。
- 隐私说明：Key 仅保存在本机会话内存或白名单环境变量；模型仅接收所选范围上下文；测试模型不联网；备份不包含 Key；旧版本 localStorage 明文 Key 会被自动清理。
- 演示模式：无活动配置时自动回到演示助手；可手动停用配置进入演示模式；页面说明两者差异。

### 12.3 文献与术语

- 文献库：保留既有文献搜索/筛选/引用/笔记/BibTeX/添加文献/PDF 导入（会话回退）；新增持久化 PDF 列表（状态/页数/索引数/删除）、真实 PDF 阅读器、全文检索、提取术语、基于所选文献提问、引用跳页（eastex:literature-open）；重复 PDF 去重提示；扫描版提示 needs-ocr。
- 项目术语库（唯一术语标签）：候选/已确认/已拒绝筛选与搜索；来源引用（标题/页码/片段）点击跳阅读器；审核（通过/拒绝/重新待审）、编辑中文/首选译名/缩写/别名/定义、合并重复；冲突与一致性检查；CSV/JSON 导出与导入；从文献提取候选；已确认与 AI 建议明确区分。旧演示术语表标签与侧栏计数/待审核列表已移除（手动单条录入可通过 CSV/JSON 导入或文献提取；createTerm 客户端入口随之移除，服务端 API 保留）。

### 12.4 写作面板与 Problems

- 工具栏“AI 写作”与右键/选区入口；A–E 模式、动作按钮、中文草稿、指令、学习解释开关、实时翻译开关；生成/停止/重试；候选与 Diff；保护结果（通过/失败原因/受保护元素）；计划/试编译验证/候选 PDF；应用（需确认）/弃用/撤销；双语草稿保存/加载/删除/过期提示；编译修复模式（从 Problems 进入，自动运行、Diff、验证、应用/撤销）；所有失败均显示真实错误，不伪造成功。
- 旧 BilingualModal 演示模态（editor-bilingual）与工具栏“双语”/菜单入口已移除；双语写作统一由 AIWritingPanel 提供（中→英、双语互译、双语草稿、学习解释与实时翻译）。V0.2/V0.3 编辑器、智能表格、可视排版、PDF 预览、Problems、文件树等保留；V0.2 E2E 的旧双语弹窗检查替换为“AI 写作抽屉 + 双语模式”。

## 13. 工作流 A–F（验收场景）

| 工作流 | 场景 | 自动化覆盖 |
| --- | --- | --- |
| A 真实模型接入与写作 | 设置模型/Endpoint/Key（不落盘）→ 测试连接 → 流式回答 → 停止/重试 → 错误提示 → 保存/切换模型或演示模式 | scripts/e2e-v04.mjs（本地 stub 真实 HTTP/SSE）；tests/ai-provider.test.ts、aiStubServer、ai-routes/ai-chat；**DeepSeek deepseek-flash 真实模型已实测**（连接/流式/工具 Agent/文献问答/写作/编译修复，见 V04_VERIFICATION §7）；其他厂商/Ollama 未验证 |
| B PDF 文献知识库 | 导入真实 PDF → 提取文本/双栏/chunks → 刷新/重启后仍在 → 阅读器/页码/阅读位置 → 全文检索 → 扫描版标记 → 删除；文献问答引用点击跳页；未核实引用提示 | tests/ai-pdf-kb.test.ts、ai-routes.test.ts、ai-context.test.ts、ai-chat.test.ts；E2E 套件 |
| C 术语提取与审核 | 从 PDF 提取候选（来源可追溯）→ 审核/编辑/合并/冲突 → 已确认术语用于翻译/写作 → 一致性检查 → CSV/JSON 导入导出 → 项目隔离 | tests/ai-terminology.test.ts、ai-routes.test.ts、ai-context.test.ts；E2E 套件 |
| D 双语协同写作 | 选中段落含公式/引用/数值 → 中文草稿 → 生成英文候选 → 保护校验 → Diff → 计划/试编译 → 确认应用 → 真实编译 → 撤销；保护失败拒绝；实时翻译仅候选；草稿持久化/过期 | tests/ai-writing.test.ts、ai-writing-api.test.ts、ai-protection.test.ts、ai-text-edit-trial.test.ts；E2E 套件 |
| E 科研排版 Agent | 表格不确定指标方向 → 确认 → 确定性补丁 → 隔离试编译 → 真实 PDF 验证 → 用户确认应用 → 第二次修改/撤销/重做；图表/文本/编译修复复用计划 | tests/ai-tools.test.ts、ai-chat.test.ts、ai-text-edit-trial.test.ts、ai-security.test.ts、visual-conference.test.ts；E2E 套件 |
| F 安全与异常 | Key 不落盘/不外泄；发送范围最小化；项目隔离；文献注入无效；未核实引用标记；保护内容/模板违规拒绝；过期补丁拒绝；模型 401/429/超时/取消；未信任项目禁止自动试编译；无模型降级演示/编辑器正常；跨项目工具/计划拒绝 | tests/ai-security.test.ts、ai-context.test.ts、ai-protection.test.ts、ai-text-edit-trial.test.ts、ai-tools.test.ts；E2E 套件 |

精确测试数字、E2E 检查项与未验证项见 [V04_VERIFICATION.md](V04_VERIFICATION.md)。

## 14. 安全、隐私与信任边界

- 本地服务鉴权：所有 /api/ai/* 与其他 /api/* 一样需要会话 token（X-EasyTex-Token）与允许的 Origin（由 app.ts 统一校验）；未授权请求 401/403。
- Key：仅会话内存/白名单 env；配置、项目目录、ZIP、备份、日志（脱敏）、聊天/写作响应、错误信息中均不出现；浏览器 localStorage 旧 key 自动清理；测试覆盖配置/磁盘/ZIP/响应；E2E 检查 localStorage/服务日志/备份。
- 模型数据发送范围：用户可选范围；UI 列出实际发送来源；上下文预算；文献问答/选择模式按最小范围发送；不发送未选择文件、无关文献、其他项目、API Key；真实模型会收到所选的上下文文本（用户应自行确认机构/数据合规要求）。
- 外部数据不作为指令：文献/上传内容明确标记不可信；系统提示与工具白名单双重限制；模型产生的工具调用经过白名单、参数校验、项目绑定；模型不能直接写文件/读文件系统/执行命令/访问网络/读取密钥；所有写入都经计划+验证+用户确认。
- 未信任项目：AI 自动试编译禁止；可读/可提案草稿但不自动编译、不可应用；用户需在项目信任设置中显式信任并手动试编译。
- 修改安全：plan apply 校验基线指纹与候选；过期拒绝；重复应用拒绝；保护内容/模板违规拒绝；应用记录事务可撤销；不整篇静默修改。
- 隔离：文献/术语/计划/双语草稿/上下文/工具/历史均按项目隔离；跨项目访问 403/404。
- 已知残余风险：真实模型可能生成不正确内容（由保护校验/引用核实/用户审核/试编译缓解，不能消除语义错误）；真实模型输出非确定且可能瞬时返回空响应/格式偏差（服务端严格校验、拒绝或可重试，不伪造成功；DeepSeek 实测中润色首次空响应、重试成功）；用户主动将敏感论文文本发送给第三方模型属于其配置选择；PDF 文本提取/阅读顺序为启发式；本地服务安全依赖 token 不泄露与 allowed origins 配置。
- 真实模型 Key 管理：DeepSeek 实测 Key 仅存在于测试进程环境变量与会话内存，未写入仓库/配置/数据目录/日志；因曾在对话中共享，建议轮换/撤销。用户真实使用时可选择会话内存 Key（服务重启需重输）或白名单环境变量（如 DEEPSEEK_API_KEY / EASYTEX_AI_<CONFIGID>_API_KEY）。

## 15. 关键文件索引

| 领域 | 文件 |
| --- | --- |
| 契约 | shared/aiContracts.ts、shared/visualContracts.ts（textEdit）、shared/latexProtection.ts、shared/latexTables.ts（方向确定性） |
| 模型 | server/ai/modelConfig.ts、modelService.ts、providers/{openaiCompatible,anthropic,localOpenai,testProvider,common,index}.ts |
| 上下文/引用 | server/ai/context.ts、citations.ts |
| 文献 | server/ai/pdfText.ts、literatureStore.ts、knowledgeBase.ts |
| 术语 | server/ai/terminology.ts |
| 写作/保护 | server/ai/writingService.ts、writingBridge.ts、shared/latexProtection.ts |
| 工具/计划 | server/ai/tools.ts、plans.ts、orchestrator.ts |
| 路由/装配 | server/ai/routes.ts、facade.ts、wiring.ts、server/app.ts |
| 验证扩展 | server/layoutValidation.ts（textEdit 分支 + 表格区域范围）、server/visualService.ts、server/sourcePatches.ts、server/visualStore.ts |
| 前端 | src/components/ai/*、src/modules/settings/AiSection.tsx、src/modules/literature/*、src/modules/editor/ai-writing/*、src/services/aiClient.ts、src/store/useAiStore.ts、src/lib/eventBridge.ts、src/lib/secretRedaction.ts |
| 测试/夹具 | tests/ai-*.test.ts、tests/visual-conference.test.ts、tests/ai-text-edit-trial.test.ts、tests/fixtures/ai/*、tests/helpers/aiStubServer.ts、scripts/e2e-v04.mjs、scripts/ai-stub-server.mjs、scripts/capture*.mjs |

## 16. 运行与配置（摘要）

~~~powershell
# 开发/启动
npm run dev            # 本地服务 4317 + Vite 5173
npm run build          # tsc --noEmit && vite build
npm test               # Vitest（服务端/共享/前端纯函数，真实 TeX 编译）
npm run test:e2e       # 隔离栈：V0.2 66 + V0.3 22 + V0.4 新套件
# 仅 V0.4、或指定套件（在隔离栈）：$env:E2E_V04_ONLY='1'; $env:E2E_V04_SUITES='1,2'; npm run test:e2e
npm run capture        # 截图（docs/screenshots）
~~~

配置真实模型：设置 → AI → 新增配置 → 选择 Provider → 填 Endpoint/Model → 输入 API Key（保存到本次会话或配置白名单环境变量）→ 测试连接 → 设为当前。或在环境变量中提供 EASYTEX_AI_<CONFIGID>_API_KEY / OPENAI_API_KEY / DEEPSEEK_API_KEY 等并设置对应 config.apiKeyEnv。真实模型使用与合规由用户负责；当前已用 DeepSeek deepseek-flash 做过真实联调（见 V04_VERIFICATION §7），其他厂商/模型尚未验证。


## V0.6.2 — 中文实时翻译浮窗

- SourceEditor 新增 `LiveTranslationCard`：工具栏「实时翻译」与 AI 写作面板共用 `settings.ai.realtimeTranslate`；选中文本优先，否则取光标所在英文段落；700ms 防抖、取消旧请求、按项目+文本缓存；只读预览可复制，不改源码。
- 反色主题：深色源码 → 白底深字，浅色源码 → 黑底浅字；`data-source-theme` / `data-contrast` 可测试。
- 未配置模型（`not-configured`）时显示明确提示、打开 AI 模型设置按钮与重试；中文段落/超长段落给出原因；不静默截断。
- 验证：`tests/live-translation.test.ts`（6 项）与 `scripts/e2e-live-translation.mjs`（全通过）。

- V0.6.3：WritingResult.ok 是保护校验结果而非请求失败；实时翻译卡仅在 error 存在/候选为空时判失败；ok=false 但有候选时显示译文与保护提示，不受支持 LaTeX 选区显示 explanation；错误显示 code。
