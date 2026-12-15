# EasyTex V0.4 — AI Research Copilot 增量开发计划

> 状态：本文件是 V0.4 的开发前检查结论与增量计划；最终实现、真实模型验证状态、测试数字与安全边界见 [AI_RESEARCH_COPILOT.md](AI_RESEARCH_COPILOT.md) 与 [V04_VERIFICATION.md](V04_VERIFICATION.md)。
>
> 后续更新（2026-12-15）：已用真实 DeepSeek 凭据（deepseek-flash，Key 仅会话内存/环境变量、不落盘）完成连接、流式聊天、工具 Agent、文献问答、双语写作/润色与编译修复的真实联调，并据此修复工具暴露边界与编译修复空建议规则；详见 [V04_VERIFICATION.md](V04_VERIFICATION.md) §7。

## 1. 开发前检查结论（对 V0.3 基线的审计）

| 检查项 | 发现 | 处理 |
| --- | --- | --- |
| 智能表格指标方向 | shared/latexTables.ts 仅识别 ↑/↓ 箭头；无箭头数值列一律 max/default。Params/FPS/Latency/Accuracy 等无箭头时方向不可靠（Params/FPS/Latency 会错判为 max） | 增加指标名启发式（max/min 词典）+ directionCertain/directionBasis/directionReason；不确定数值列要求用户确认（SourceTableEditor + AI proposeTableFormatting 均阻止 trial/apply 直至确认）；保留显式覆盖与箭头优先 |
| PDF 表格数值验证范围 | server/layoutValidation.ts 的 cell-values / highlight-styles 在整篇 PDF 文本上搜索，正文/其他表格出现相同值即可“通过” | 将 candidate PDF text runs（含坐标）限定到目标表格区域（full rect / body rect，外扩 12pt）；新增 table-region 检查；缺失值若只出现在目标区域外则明确失败；无坐标时回退全篇并 warn |
| 会议模板编译/可视化兼容 | 仅测试 article 单/双栏；真实会议 .cls 未测试；.cls/.sty/.bst 已允许导入但无夹具覆盖 | 新增自研会议风格类 tests/fixtures/latex/visual/conference/eastexconf.cls（双栏、跨栏标题、图*、表*、单栏图表）；真实 pdflatex 编译 + POM + 映射 + 试编译验证；不捆绑第三方版权 .cls，记录边界 |
| API Key 存储 | settings.ai.apiKey 明文持久化在 localStorage eastex.app.v1；备份导出包含 settings.ai.apiKey；AiSection “测试连接”为 700ms 模拟 | 改为服务端会话内存/环境变量（可选白名单 env）；配置持久化不含 key；localStorage 迁移清理旧 key；备份/导出递归脱敏；AI 设置页重写；测试 key 不出现于 localStorage/项目/ZIP/备份/日志/错误 |
| 项目隔离 | references/terms/documents 带 projectId 并按项目过滤；但 AI 会话全局持久化、切换即清空、历史不保留；文献 PDF 仅浏览器会话 URL | 所有 AI 存储按 <dataDir>/ai/projects/<projectId>/ 隔离（文献/块/术语/计划/双语草稿）；上下文构造丢弃跨项目 snapshot 项；工具强制 projectId 绑定与跨项目拒绝；AI 会话按项目分桶保存；切换项目清空当前上下文并加载对应历史；文献 PDF 持久化到项目专属目录 |
| 复用 V0.3 事务/试编译 | V0.3 patch/trial 仅支持 intent/tableEdit 图表；正文文本编辑无 textEdit 语义 | 扩展 SourcePatch/Trial/Validation/Apply 支持 textEdit（保护内容、目标源码、结构约束、回归检查）；AI 计划（文本/表格/图表/布局/编译修复）统一经 SourcePatchService + trial + applyVisualPatches 提升；apply 需用户显式确认 |

## 2. 增量架构（不重构既有模块）

~~~text
Browser（AIAssistant / Settings / Literature+Reader / TermBank / AIWritingPanel / Problems）
   │  same-origin /api/ai/* (token auth)
   ▼
Local Node AI Service（server/ai/*）
   ├─ modelService + providers（openai-compatible / anthropic / local-openai / eastex-test）
   │     config 持久化（无 key）；session/env key 解析；流式/取消/超时/错误分类/usage
   ├─ ResearchContextService（context.ts）：项目文件/POM/选区/@picks/术语/文献/实验/表格/任务/诊断 + 预算 + 来源清单
   ├─ LiteratureStore + pdfText + KnowledgeBase：PDF 持久化、哈希去重、双栏阅读顺序、页眉页脚/断词、chunks、全文检索
   ├─ TerminologyService：术语候选提取/审核/合并/冲突/一致性/CSV-JSON/已确认优先
   ├─ LatexContentProtectionService（shared/latexProtection.ts）：占位符 + 受保护元素比对 + 结构/模板安全
   ├─ WritingService：A 中→英 / B 英润色 / C 双语句段 / D 学习解释 / E 实时翻译；结构化结果 + patches/textEdit
   ├─ AiToolRegistry + plans/orchestrator：20 个白名单工具、计划/试编译/确认/应用/撤销；只读→提案→验证→用户确认
   └─ citations：文献引用核实（chunk+page+snippet）；模型自造引用标 unverified
   │
   ├─ 复用 V0.3：SourcePatchService、visualService trial/apply/undo、layoutValidation、POM、latexTables、layoutPatches、compiler
   └─ 隔离存储：<dataDir>/ai/config.json（无 key）；<dataDir>/ai/projects/<pid>/{literature,terms.json,bilingual.json,plans}/
~~~

## 3. 分阶段工作

### P0 — 真实 AI 学术写作闭环
1. 模型适配器/配置/密钥/测试连接/流式/取消/错误分类/usage/多模型/本地与远端切换；设置页重写与密钥迁移清理。
2. PDF 持久化 + 真实文本提取（双栏阅读顺序、页眉页脚、断词、扫描件 needs-ocr）、真实阅读器、全文检索、阅读位置、项目关联、删除清理。
3. 术语提取候选（来源页码/片段可追溯）→ 审核 → 项目术语库；去重/合并/缩写冲突/首次全称/一致性/CSV-JSON；确认术语优先。
4. 双语协同写作（A–E 模式）：段落选择、中文草稿侧车、英文候选、LaTeX 语义保护、Diff、局部补丁、试编译、确认应用、撤销；实时翻译防抖/缓存/取消/仅候选。
5. 写作辅助动作（翻译/润色/语法/精简/扩展/术语统一/摘要/逻辑/语气/对照/解释）与学习模式解释；结构化结果与 protectedContentCheck。
6. 编译诊断助手：诊断解释 → 最小修复候选 → Diff → 试编译 → 确认；旧 PDF/源码/日志保留。

### P1 — 项目级知识与 AI 工具
7. ResearchContextService：@ 引用文件/章节/图表/文献/实验；上下文预算、相关性召回、实际来源列表、发送范围隐私提示、项目隔离。
8. 文献知识库问答：来源引用（文献名/页码/片段）可点击跳转阅读器；多篇对比/指定范围/Related Work；未核实引用提示；文献内容视为外部数据。
9. AiToolRegistry（9 只读 + 6 提案 + 5 验证）：参数 Schema、权限、项目绑定、版本校验、错误码、白名单；未信任项目禁止 AI 自动编译。
10. 科研排版 Agent：表格方向确认（不确定时强制）→ 确定性补丁 → 试编译 → 真实 PDF 验证 → 用户确认；图表布局/文本/编译修复复用同一计划/事务。
11. AI 助手界面升级：模型选择/状态、流式、停止、重试、上下文来源、工具步骤、修改计划/Diff/试编译/候选 PDF/允许拒绝、引用、历史、复制/插入。

### 自动化与验收
12. 确定性测试模型：eastex-test（无网络、明确标注）+ 本地 OpenAI-compatible stub HTTP 服务器（真实 HTTP/SSE 协议测试）；真实模型联调仅在提供真实 Endpoint/凭据时执行，否则在报告中明确“未验证”。
13. 工作流 A–F：真实模型连接（stub 协议 + 可选真实凭据）；PDF 知识提取/重启持久化/检索/引用跳转；术语审核与翻译使用；双语段落保护/Diff/真实编译；表格 Agent 方向确认/试编译/应用；安全与异常（key/范围/隔离/恶意外部数据/未核实引用/保护内容/过期补丁/模型失败/未信任项目/无模型降级）。
14. V0.1–V0.3 回归（409 项 Vitest + 88 项 E2E）与新 V0.4 E2E；生产构建；截图；README/ARCHITECTURE/AI_RESEARCH_COPILOT/V04_VERIFICATION。

## 4. 非目标（本阶段不做）
- CCFDDL/期刊实时接口、自动对外投稿、无需审核的整篇自动修改、多人协作、完整桌面端封装。
- 完整 OCR（扫描版 PDF 仅标记 needs-ocr，不伪造文本）。
- 把模型推理伪装为已验证执行结果；所有工具执行/试编译/应用结果由服务端确定性返回。
