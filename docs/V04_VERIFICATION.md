# EasyTex V0.4 — 验证记录（AI Research Copilot）

> 验证时间：2026-12-15（Asia/Shanghai）· 环境：Windows 11 x64、Node.js 22.17、TeX Live 2025（pdflatex/xelatex/lualatex/bibtex/biber/synctex/kpsewhich）、Microsoft Edge headless（Playwright）。
> 代码基线：V0.3 提交 53b9ed2 + V0.4 工作树（未提交时的验证结果；提交后以 git 记录为准）。
> 隔离：所有自动化测试、E2E、截图均在临时 dataDir + 独立端口运行；仓库 .eastex（58 files / 21 dirs，指纹 ed6ddba30582703c…）与正在运行的 4173/4317 preview 未被触碰。
> 真实模型状态（2026-12-15 更新）：**DeepSeek deepseek-flash 已完成真实模型联调**（OpenAI-compatible 端点 https://api.deepseek.com/v1；覆盖连接测试、流式聊天、真实工具调用 Agent、文献问答、双语写作/润色、编译修复；Key 仅经环境变量进入验证进程与会话内存，未写入仓库/配置/数据目录/日志；记录见 §7 与 [docs/verification/v04-real-deepseek.log](verification/v04-real-deepseek.log)）。**OpenAI / Anthropic / 其他模型 / 本地 Ollama 仍未验证**；真实 HTTP/SSE 协议路径继续由本地 OpenAI-compatible stub 验证，任务流程继续由 eastex-test 确定性测试模型覆盖；所有测试模型/模拟输出均明确标注，不冒充真实模型。

复现命令：

~~~powershell
npx tsc --noEmit
npm test
npm run build
npm run test:e2e        # 隔离栈：V0.2 66 + V0.3 22 + V0.4 31
npm run capture         # V0.2 + V0.3 截图（docs/screenshots）
npm run capture:v04     # V0.4 截图（docs/screenshots）
~~~

## 1. 结论摘要

| 项目 | 结果 |
| --- | --- |
| 类型检查 npx tsc --noEmit | **通过，0 错误**（src / shared / server / tests / scripts） |
| Vitest npm test | **33 文件 / 929 项全部通过**（929/929，0 failed，0 skipped；界面去重后最终运行 84.48s） |
| 生产构建 npm run build | **通过**（tsc --noEmit && vite build，界面去重后最终构建 3.69s；index 1,243.53 kB / gzip 367.90 kB，Editor 4,905.89 kB / gzip 1,266.05 kB；仅有 1 条非阻断 Vite 动态导入提示） |
| V0.4 专项 E2E（7 套件） | **31 / 31 通过**（首次 4m39.0s / 复跑 3m46.6s；隔离 PASS；临时数据已用并清理；端口释放；仓库 .eastex 不变） |
| 全量隔离 E2E（V0.2 + V0.3 + V0.4） | **119 / 119 通过**（V0.2 66 + V0.3 22 + V0.4 31；界面去重后最新复跑 12m56.8s；隔离 PASS；报告 docs/verification/v04-e2e-report.json） |
| 真实模型联调 | **DeepSeek deepseek-flash 已实测通过**（2026-12-15；连接/流式/真实工具 Agent/文献问答/双语写作/润色/编译修复；§7）；OpenAI / Anthropic / 其他模型 / Ollama 未验证；本地 stub 与 eastex-test 已验证 |
| 截图 | 界面去重后重新生成：V0.2/V0.3 25 张 + V0.4 10 张（共 35 张；docs/screenshots/） |
| 开发前检查修复 | 表格指标方向 + 确认、PDF 表格区域验证、真实会议 .cls 编译/映射/试编译、Key 清理/脱敏、项目级隔离、textEdit 复用 V0.3 事务/试编译 —— 均有专项验证（§2） |
| 界面去重（V0.4.2） | 删除 9 个重复/失效组件与约 3700 行重复 UI/样式/i18n；术语统一到项目术语库、双语写作统一到 AI 写作、自包含模块隐藏重复侧栏、移除 Dashboard AI 建议与重复按钮、Figure/Venue/Literature/SmartTable 重复操作；tsc 0、929/929 Vitest、119/119 E2E、截图重建（§10） |

> 诚实说明：开发过程中首次全量运行（904 项）为 903/904（唯一失败为 tests/real-compile.test.ts 环境检测在并行 TeX 高负载下 pdflatex --version 超过 4s 探测超时，非产品功能回归）；已把 server/environment.ts 版本探测超时从 4000ms 调整为 9000ms，随后全量通过。最终全量 929 项（含真实模型验证后新增的 3 项回归测试）929/929 通过（详见 §6）。

## 2. 开发前检查修复验证

### 2.1 智能表格指标方向（启发式 + 不确定列确认）

- **实现**：shared/latexTables.ts 增加指标名词典（Accuracy/mIoU/OA/F1/AUC/BLEU/PSNR/FPS/Throughput/Score… → max；Params/FLOPs/Memory/Latency/Time/Loss/Error/FID/RMSE/MAE… → min），每列新增 directionCertain / directionBasis（arrow|metric|default|explicit）/ directionReason；优先级 arrow > metric > default；显式覆盖 confirmed；未知数值列与冲突箭头 → directionCertain=false 并需确认。
- **SourceTableEditor**：不确定列显示 source-table-direction-confirm 横幅、逐列确认按钮/选择；未确认时 trial 与 apply 禁用（data-apply-state='direction-confirm'、data-uncertain-directions=N）；确认后恢复流程；V0.3 原有 mIoU/OA/FPS 指标识别为 certain（directionSource='inferred', basis='metric'），无行为回归。
- **验证**：
  - shared/latexTables.test.ts：**170/170**（原 63，新增 107：100 组启发式参数化 + 列字段/确认/纯度/箭头优先/非数值/动态数值/只读/既有夹具）；
  - src/modules/editor/smart-table/latex.test.ts 68/68（V0.2 不变）；
  - tests/visual-layout.test.ts 12/12（真实 TeX；方向断言更新为 metric basis）；
  - E2E 套件 1（5/5）：真实 SourceTableEditor 中 Stability 列需确认，未确认 trial/apply 禁用；确认后 trial satisfied、apply 写入 textbf{0.84}/underline{0.81} 且真实 PDF 文本含对应值；第二次编辑→trial→apply；inspector undo/redo 无冲突；
  - E2E 套件 3（3/3）与套件 4：AI 表格 Agent 计划在 Stability 未确认前 patches=[]、无 trial、不可应用；confirm-directions {5:max} 重跑提案→10 补丁→trial satisfied（table-region/cell-values/highlight-styles 等 10 项检查）→显式 apply 提升。
- **已记录限制**：确认状态为会话/表模型局部；apply 后重开源码表（源码无方向标注）会再次提示未知列确认（E2E 已按此断言）；词典外指标名保守提示。

### 2.2 PDF 表格区域验证（table-region）

- server/layoutValidation.ts：候选 PDF 文本项带坐标（textItems x/y/width/height）；runsInTableRegion() 以目标表 full rect / body rect 外扩 12pt 限定同页文本；table-region 检查（scoped 通过 / 无坐标回退全篇并 warn）；cell-values 与 highlight-styles 字体检查限定目标区域；值若仅出现在区域外则 fail 且注明 “found only outside target table region”。
- 验证：tests/ai-chat.test.ts 表格 Agent 真实试编译断言 table-region/cell-values/highlight-styles/no-compile-errors 全部 pass；V0.3 tables 工作流（tests/visual-layout.test.ts 12/12、E2E 套件 1）仍 satisfied；无坐标回退路径保留 warning。

### 2.3 会议模板（真实 .cls）编译/映射/试编译

- 自研会议风格类 tests/fixtures/latex/visual/conference/eastexconf.cls（article 双栏、跨栏标题/摘要、Fig./Table 题注前缀、0.25in gutter；仅使用 TeX Live 标准包，不捆绑第三方版权类文件）；3 页真实论文夹具（figure*、单栏 figure、table*、单栏 table、5 引用）。
- tests/visual-conference.test.ts **6/6 通过**（30.79s）：真实 pdflatex 3 页/0 错误；POM 4 对象（fig:teaser、fig:method、tab:main、tab:ablation）全部 high/0.99 映射；24 个锚点；独立 PDF 几何（图像 paint CTM / booktabs 规则）与映射 body/caption rect 对账；图宽 0.85→0.65 试编译 satisfied；apply 提升并映射；.cls 参与源码指纹（修改后旧 map 409 stale-build）；XeLaTeX 可选路径亦验证。
- 限制：仅自研 article-based 会议类；真实第三方 venue class（不同题注样式/非 article 基类/特殊标题宏）可能触发题注前缀或栏检测启发式边界；未捆绑版权 class。

### 2.4 API Key 存储与泄露面修复

- 浏览器：useAppStore partialize/merge 强制 settings.ai.apiKey=''，rehydrate 调 purgeLegacyAiSecrets() 清理 localStorage 旧 eastex.app.v1 中 apiKey/api_key/key/token；备份 buildBackupPayload（0.4.0）+ src/lib/secretRedaction.ts 递归删除敏感字段并脱敏 sk-/sk-ant-/AIza/Bearer；AiSection 重写为服务端会话/环境变量 Key，输入框保存后清空、永不回显。
- 服务端：配置 ai/config.json 不含 Key；会话内存 Key 与白名单 env 解析（EASYTEX_AI_<CONFIGID>_API_KEY / EASYTEX_AI_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY / DEEPSEEK_API_KEY）；任意 apiKeyEnv 被忽略/剥离；错误/响应/日志正则脱敏；ad-hoc 测试 Key 不持久化不回显。
- 验证：tests/ai-security.test.ts 4/4（备份递归脱敏；Key 不出现于 config 响应、磁盘、ZIP、错误、ad-hoc test；会话 Key 保留/清除；env 白名单/非法 env 忽略）；tests/ai-provider.test.ts 55/55（含脱敏 2 项）；tests/ai-workflows.test.ts A（stub 只收到 Authorization 头；401/429/SSE 中 Key 被 [REDACTED]；配置/SSE 无 Key）；E2E 套件 2 断言 Key 不存在于 localStorage/sessionStorage/备份导出/ai-config.json/临时数据目录。
- 限制：会话 Key 仅进程内存，服务重启后需重新输入（env 回退仍可用）；本机同用户进程仍可读运行时 token（既有单机模型边界）。

### 2.5 项目级隔离与 AI 会话

- 存储隔离：<dataDir>/ai/projects/<pid>/{literature,terms.json,bilingual.json,plans}；项目删除清理 AI 数据；上下文丢弃跨项目 snapshot 并记录 skipped；工具/路由/计划/术语/文献/草稿/引用核实均按项目；跨项目访问 403/404。
- 验证：tests/ai-security.test.ts、tests/ai-context.test.ts（跨项目 snapshot/文献/@pick 丢弃）、tests/ai-routes.test.ts（跨项目文献/术语隔离）、tests/ai-workflows.test.ts B（跨项目 404/scoped search）、E2E 套件 3（untrusted 项目禁止自动 trial/apply，源码不变）、套件 2/4/6（Key/注入/假引用/停止/隔离）。

### 2.6 AI 文本修改复用 V0.3 事务/试编译/验证

- shared/visualContracts.ts 增加 TextEditSummary 与 textEdit；sourcePatches/visualStore/visualService 写事务与候选；layoutValidation 增加 textEdit 分支（protected-content、text-target、template、回归检查，状态 satisfied/partial/unsatisfied/compile-failed/unverifiable）；plans + orchestrator 生成/试编译/验证/应用/撤销；compile-fix 在无新基线时也可安全试编译（诚实报告无基线比较项）。
- 验证：tests/ai-text-edit-trial.test.ts **5/5**（保护通过文本改写 trial satisfied → apply 提升 → undo 恢复；修改受保护数值 → protected-content fail / unsatisfied；插入 clearpage 命令 → template + protected fail；试编译后源码被外部修改 → apply 409 stale 不覆盖；全部真实 TeX）；tests/ai-writing-api.test.ts 4/4；tests/ai-compile-assist.test.ts（badmacro → compile-fix plan/trial → apply → 编译 0 错误）；tests/ai-chat.test.ts 表格 Agent；E2E 套件 5/7。

## 3. 自动化测试（Vitest）明细

最终运行（界面去重后）：**npx vitest run → 33 文件 / 929 项全部通过（0 failed / 0 skipped），84.48s**；日志：[docs/verification/v04-vitest.log](verification/v04-vitest.log)。

V0.4 新增/更新测试（共约 520 项新增；V0.3 基线 409 项保留）：

| 文件 | 数量 | 覆盖 |
| --- | --- | --- |
| tests/ai-provider.test.ts | 55 | 配置/Key/脱敏/OpenAI/Anthropic/本地/测试模型/线协议（本地 HTTP stub 真实请求） |
| tests/ai-protection.test.ts | 99 | 受保护元素、占位符、还原、签名、禁止命令、compile-fix 策略、未定义宏、复杂度降级 |
| tests/ai-writing.test.ts | 65 | A–E 写作、结构化解析、保护校验、补丁/TextEdit、双语草稿/过期、实时/学习、错误 |
| tests/ai-terminology.test.ts | 48 | 提取（精确来源）、AI 建议规则、审核/合并、冲突、一致性、CSV/JSON 往返、隔离 |
| tests/ai-tools.test.ts | 40 | 20 工具 Schema/只读/提案/验证、方向确认、计划/试编译/apply/undo、错误码、未信任/跨项目、编译修复（真实 TeX） |
| tests/ai-pdf-kb.test.ts | 15 | 真实双栏 PDF 提取/阅读顺序/页眉页脚/断词/chunks/扫描版/搜索/snippet/引用/上下文/去重/重启/删除/隔离 |
| tests/ai-text-edit-trial.test.ts | 5 | textEdit 复用 V0.3 trial/apply/undo、保护失败、模板失败、过期（真实 TeX） |
| tests/ai-routes.test.ts | 7 | 鉴权、配置/工具、文献上传/搜索/PDF/去重、扫描版、术语提取/审核/冲突/一致性/导出导入、项目隔离与清理 |
| tests/ai-context.test.ts | 6 | 范围/预算/@picks/跨项目丢弃/隐私文案/引用核实/unverified/越界页码 |
| tests/ai-chat.test.ts | 6 | 测试模型连接、SSE 聊天、表格 Agent 方向确认→trial→apply、文献问答/假引用、提示注入、无模型 409、工具暴露边界（allowTools:false 无 tools/tool_choice；chat/lit-qa 仅 9 只读；agent 20） |
| tests/ai-security.test.ts | 4 | 备份脱敏、Key 不落盘/不泄露/环境变量白名单、工具/计划跨项目与未信任、过期计划、确认必需 |
| tests/ai-workflows.test.ts | 6 | 真实 HTTP/SSE stub（A）、重启持久化（B）、术语→写作提示（C）、双语写作/保护/真实编译/实时/草稿（D） |
| tests/ai-writing-api.test.ts | 4 | 写作 API：zh-to-en 计划→trial→apply→undo、保护失败拒绝、实时仅候选、双语草稿 CRUD/隔离 |
| tests/ai-compile-assist.test.ts | 3 | 编译诊断助手：badmacro→受保护修复→trial→apply→编译 0 错误；空建议安全（仅孤立错误 token 行允许整行删除并通过试编译/应用；含正文行拒绝且不生成补丁） |
| src/components/ai/__tests__/aiHelpers.test.ts | 17 | 快照/选择/计划门禁/错误分类/引用/Diff/插入 |
| src/components/ai/__tests__/aiStore.test.ts | 5 | 按项目历史桶/持久化/迁移/备份导出形状/清空 |
| src/modules/editor/ai-writing/textTools.test.ts | 22 | 词级 Diff、学习 JSON、段落提取、轻量快照、草稿过期、模型徽标、应用门禁 |
| tests/visual-conference.test.ts | 6 | 真实会议 .cls 编译/映射/试编译/指纹/SyncTeX/XeLaTeX |
| shared/latexTables.test.ts（更新） | 170 | 原 63 + 107 方向启发式/确认/边界 |
| tests/visual-layout.test.ts（更新） | 12 | V0.3 全工作流回归（方向断言更新） |

真实模型验证后新增的回归测试：`tests/ai-chat.test.ts` +1（工具暴露边界）、`tests/ai-compile-assist.test.ts` +2（空建议安全）；由真实 DeepSeek 实测触发，见 §7。

V0.1–V0.3 回归（全部通过）：tests/real-compile.test.ts 23、tests/pdfMapping.test.ts 22、tests/visual-layout.test.ts 12、tests/quality-v03.test.ts 3、shared/paperObjects.test.ts 37、shared/layoutPatches.test.ts 30、shared/latexDiagnostics.test.ts 37、shared/latexTables.test.ts 170、src/modules/editor/smart-table/latex.test.ts 68、src/modules/editor/__tests__/editorCore.test.ts 14、editorHelpers.test.ts 8、src/modules/experiment/compare.test.ts 21、csv.test.ts 17、src/lib/fallbackReconcile.test.ts 26、projectTrust.test.ts 28。

## 4. 端到端验收（隔离 Playwright，真实 Edge + TeX）

脚本：scripts/e2e.mjs（V0.2 66 + V0.3 22 + V0.4 套件）与 scripts/e2e-v04.mjs（7 套件 / 31 检查）；本地 OpenAI-compatible stub：scripts/ai-stub-server.mjs；隔离栈：scripts/e2e-stack.mjs（临时 dataDir、4183/4327 或动态回退端口、repo .eastex 前后指纹、临时清理与端口释放断言）。

### 4.1 V0.4 专项 E2E（E2E_V04_ONLY=1）

结果：**31 / 31 通过**，首次 4m39.0s（含栈启动 9.1s），最新一次 3m46.6s（含栈启动 5.6s），EXIT 0；隔离 PASS；临时目录已用并清理（项目目录含 ai-agent-table/ai-agent-untrusted 等）；端口释放；仓库 .eastex 58 files / 21 dirs，指纹 ed6ddba30582703c… 前后一致。日志：[docs/verification/v04-e2e-v04only.log](verification/v04-e2e-v04only.log)。

| 套件 | 检查数 | 覆盖要点 |
| --- | --- | --- |
| 1/7 表格 Agent（SourceTableEditor UI） | 5 | 不确定 Stability 列确认横幅/确认门禁；确认后 trial/apply；真实 PDF 文本；第二次 trial；表格 undo/redo 无冲突；无禁止命令/无 console error |
| 2/7 AI 设置与 Provider 协议 | 5 | eastex-test 添加/激活/测试；stub 真实 HTTP/SSE（分片、401/429/500、慢流取消 ~323ms 且 stub 观察到 aborted）；会话 Key 不进 localStorage；Key 清除/重存；Key 不存在于 localStorage/sessionStorage/备份/ai-config.json/临时数据目录；无 console error |
| 3/7 表格 Agent 计划/信任门禁（API） | 3 | 未确认 Stability → plan draft、patches=[]、无 trial、源码不变；confirm-directions → 10 补丁、trial satisfied、显式 confirm 后 apply promoted；未信任项目 plan draft/untrusted 警告/无自动 trial/apply 409/源码不变 |
| 4/7 AI 助手 UI | 6 | 模型条/范围/15 个上下文来源/隐私提示/usage/流式；表格 Agent 工具时间线→方向确认→trial 验证→候选 PDF 预览→apply；提示注入 0 工具/0 计划/无 Key 泄露/源码不变；伪造引用显示未核实与警告；慢流停止取消并恢复；无 console error |
| 5/7 AI 写作面板 | 4 | 润色候选+Diff+解释+保护通过→apply 改源码并 promote→undo 恢复；[eastex-test:writing-violation] 保护拒绝不可应用；stub 改 52.3→99.9 被 changed-number/missing-token 拒绝且不应用；无 console error |
| 6/7 文献知识库与项目术语 | 5 | 上传真实 knowledge-paper.pdf → 2 页/18 chunks 持久化；阅读器翻页/缩放/文内搜索/文本状态/阅读位置持久化；全文检索命中页码/章节/snippet 并跳转阅读器；术语提取（rows=6、sources=24、conflicts=3）→编辑/通过/拒绝/筛选/一致性（issues=1）/CSV 导出（rows=10）；无 console error |
| 7/7 Problems AI 编译修复 | 3 | API 注入 badmacro 行 → 编译 error → Problems 显示 Undefined control sequence；AI 修复自动运行 compile-fix → protection 通过、trial satisfied（8 checks）、apply 前源码不变；显式 apply → 源码移除 badmacro、编译 success、PDF ready、Problems 清空；无 console error |

### 4.2 全量隔离 E2E（V0.2 + V0.3 + V0.4，canonical）

界面去重后最新复跑：**`E2E RESULT: 119 passed, 0 failed`**（`V0.2: 66 passed, 0 failed | V0.3: 22 passed, 0 failed | V0.4: 31 passed, 0 failed`），EXIT 0；**总耗时 12m56.8s**（栈启动 4.1s；preview 模式，web 4183 / service 4327）；针对界面去重后的最终构建 dist/（index 1,243.53 kB）。此前 canonical（真实模型修复后）为 119/119、13m02.8s；两次结果一致，无失败。

- 覆盖：V0.2 66（Shell/导航/项目创建与导入/Editor/文献·实验·图表·投稿·审稿·设置/响应式与主题语言/持久化与 AI 桥/文件系统与 ZIP·信任·自动编译·环境缓存）+ V0.3 22（GeoAnchor 排版编辑/试编译/候选/应用/撤销/冲突；tables 源表编辑与只读；twocol/cross-page 拖拽；restricted-template；dup-missing 歧义；视图/语言）+ V0.4 31（表格方向确认/第二次 trial/undo-redo；AI 设置/Key 卫生/stub 真实 HTTP·SSE·401·429·500·慢流取消；表格 Agent 计划/方向确认/自动 trial/显式 apply/信任门禁；AI 助手流式/上下文来源/工具时间线/计划卡片/候选 PDF/应用/注入拒绝/未核实引用/停止；写作面板 Diff/保护/应用/撤销/违规与改数值拒绝；文献持久化/阅读器/全文检索/跳页/术语审核/冲突/一致性/CSV 导出/扫描版 needs-ocr；Problems AI 编译修复）。
- 去重后的 V0.2 检查适配（数量保持 66）：旧“Research menu opens Terminology bank”改为验证 **项目术语库**（`lit-tab-project-terms` + `lit-panel-project-terms`）；旧“bilingual modal opens”替换为 **AI 写作抽屉 + 双语模式**（`ai-writing-mode-zh-to-en` / `ai-writing-mode-bilingual`）；Literature 检查移除旧演示术语新增；Dashboard 模板按钮改为 `dashboard-templates-all`；AI 桥检查改为“AI rail 重新打开 + 快捷操作”；shell 检查改为断言 Dashboard **不渲染**重复侧栏（侧栏在 Editor 上验证）；侧栏/面板折叠测试移至 Editor；Venue 添加目标使用目标页 `venue-target-add-cta`；Figure 复制使用 `figure-copy-latex`。V0.4 检查无需修改。
- 隔离：临时数据目录（本次 18 个项目目录，含 ai-agent-table/ai-agent-untrusted 等）被使用并清理；端口释放；仓库 `.eastex` 59 files / 22 dirs（含用户实机 DeepSeek 配置 `ai/config.json`，无 Key），指纹 `8d88a2d6cabc1f94…` 前后一致；正在运行的 4173/4317 未被触碰；`ISOLATION RESULT: PASS`。
- 证据：日志 [docs/verification/v04-e2e-final.log](verification/v04-e2e-final.log)、报告 [docs/verification/v04-e2e-report.json](verification/v04-e2e-report.json)（passed 119 / failed 0 / suites {v02:66,v03:22,v04:31} / elapsedMs 776784 / repoDataUnchanged true）；V0.3 基线详见 [V03_VERIFICATION.md](V03_VERIFICATION.md)。
- 另：V0.4 专项（E2E_V04_ONLY=1）复跑 3m46.6s、31/31（去重前）；V0.2 去重前中间态 65/66 仅失败于旧 shell 侧栏断言（已修复并在本次 canonical 中 66/66）。

### 4.3 说明

- V0.2/V0.3 的既有 88 项检查在 V0.4 工作树上保持通过（frontend-lit-terms 独立运行 V0.2 66/66；V0.3 22/22 含在 canonical 运行中）。
- 所有 E2E 运行均使用临时数据目录；仓库 .eastex 指纹前后一致；4173/4317 未被触碰。
- 测试模型与本地 stub 在所有 UI 中明确标注（测试模型/模拟/非真实模型）；没有真实外部模型调用。

## 5. 截图与视觉走查

- **V0.4 新增 10 张**（npm run capture:v04，隔离栈 + 临时数据；默认写入 docs/screenshots）：
  - 必需 6 张：v04-ai-settings.png、v04-ai-assistant.png、v04-plan-confirm.png、v04-ai-writing.png、v04-lit-reader.png、v04-project-terms.png
  - 额外 4 张：v04-ai-citations.png（已核实/未核实引用 + 上下文来源）、v04-ai-tools.png（工具时间线/计划草稿）、v04-ai-plan-draft.png（草稿计划 + 展开上下文来源）、v04-lit-fulltext.png（全文检索命中 + 片段）
- **V0.2/V0.3 既有 25 张**通过 npm run capture 在界面去重后的最终 dist 上重新生成（2m47.0s；隔离 PASS；含 Editor/Problems/Smart Table/PDF 排版模式/试编译/候选/已应用/源表编辑器/设置/文献/图表/投稿/审稿/浅色/English/1280 等）。去重后的界面变化已反映在截图中：Dashboard 无重复侧栏/AI 建议区/重复按钮；文献工作台仅“文献库 / 项目术语库”两个页签；Editor 工具栏无旧“双语”按钮（统一为 AI 写作）；Experiment/Figure/Venue/Review/Settings 为自包含全宽布局；Figure/Venue 重复操作入口已移除。
- 走查要点：V0.4 截图中测试模型徽标明确（“测试模型（模拟）/非真实模型/不联网”或“演示模式”）；计划卡片明确显示“尚未应用/在点击应用前不会改动源码”；候选 PDF 来自真实试编译；方向确认行区分“已确认/需人工确认”；文献引用显示已核实/未核实；术语来源可点击；写作保护与 Diff 可见；无 Key 明文出现在 UI。
- 截图日志：V0.2/V0.3 25 张（2m47.0s）[docs/verification/v04-capture-v02v03.log](verification/v04-capture-v02v03.log)；V0.4 10 张（1m41.4s）[docs/verification/v04-capture-v04.log](verification/v04-capture-v04.log)。两次均在隔离栈 + 临时数据目录生成，临时数据清理、端口释放、仓库 `.eastex` 不变（59 files / 22 dirs，`8d88a2d6…`）。

## 6. 类型检查、构建与偶发失败记录

- **tsc**：npx tsc --noEmit → 0 错误（最终树）；构建日志见 docs/verification/v04-build.log。
- **构建**：npm run build → 通过，界面去重后最终构建 3.69s。产物要点：EditorWorkspace 4,905.89 kB（gzip 1,266.05 kB）；index 1,243.53 kB（gzip 367.90 kB，较去重前 1,291.54 kB / 377.93 kB 减少约 48 kB）；pdfjsSetup 443.83 kB（gzip 133.59 kB）。存在一条非阻断 Vite 提示 INEFFECTIVE_DYNAMIC_IMPORT（aiClient 同时被静态/动态导入；构建成功，不影响产物）——记录为已知构建警告。
- **偶发失败与修复（诚实记录）**：开发中第一次全量 npx vitest run 为 32 文件 / 904 项，903 通过、1 失败：tests/real-compile.test.ts 环境检测在并行 TeX 高负载下 pdflatex --version 超过 runVersionAsync 的 4000ms 硬超时导致 version undefined（可用性/路径其余断言均通过；单独运行 23/23）。**根因修复**：server/environment.ts 版本探测超时 4000ms → 9000ms（不放宽测试断言）；随后 tests/real-compile.test.ts 单独 23/23（135.32s；日志 v04-real-compile-rerun.log），全量通过。另有 editor-core 新增测试文件在 15:20–15:24 短暂造成 10 个 tsc 错误，已由其修复；最终 tsc 0。
- **真实模型验证触发的修复**：① 工具暴露边界（allowTools:false/空允许集曾回退为全部 20 工具；现显式空集 = 无 tools/tool_choice，chat/literature-qa 9 只读，agent 20）；② 编译修复空建议（仅孤立错误 token 行允许整行删除；含正文行拒绝）；③ 写作 maxTokens 下限 800→2048（上限 4096，为推理型模型留余量）；④ 空建议/空响应以 invalid-response 返回并可重试，不伪造成功。新增 3 项回归测试（ai-chat +1、ai-compile-assist +2）。详见 §7。
- **界面去重后的验证**：tsc 0；Vitest 929/929（84.48s）；全量 E2E 119/119（12m56.8s，V0.2 66 + V0.3 22 + V0.4 31，隔离 PASS）；截图 35 张重新生成（§10）。去重仅删除重复/失效 UI，不改后端 AI/编译/事务行为；V0.2 的 2 项旧 UI 检查按新统一入口改写、1 项检查改为断言 Dashboard 无重复侧栏，V0.3/V0.4 未改断言。
- 无其他 flake/skip/unhandled rejection 记录；真实 DeepSeek 润色首次尝试曾出现一次空响应（重试成功），已在 §7 如实记录。

## 7. 真实模型验证状态与未验证项（重要）

### 7.1 DeepSeek 真实模型实测（2026-12-15）

- **配置**：openai-compatible，Endpoint https://api.deepseek.com/v1，模型 **deepseek-flash**（/models 返回 deepseek-flash、deepseek-v4-pro）；隔离临时数据目录 + 临时端口启动本地服务；项目真实 pdflatex 编译/试编译。Key 仅通过环境变量进入验证进程，并通过 POST /api/ai/keys 存入 Local Service 会话内存；**未写入仓库、config.json、项目文件、临时数据目录、日志、截图或文档**。验证用 Key 已不在任何存储中；因 Key 曾在对话中共享，建议其所有者轮换/撤销。
- **完整记录**：[docs/verification/v04-real-deepseek.log](verification/v04-real-deepseek.log)（sanitized，无 Key）。

| 实测项 | 结果（真实 DeepSeek deepseek-flash） |
| --- | --- |
| 连接测试（real-http） | HTTP 200，ok=true，testMode=real-http，latencyMs=232；返回 2 个模型且包含 deepseek-flash；capabilities streaming=true、tools=true、isTestProvider=false；响应无 Key |
| 配置与会话 Key | activeConfigId=deepseek-real，demoMode=false；apiKeyConfigured=true、apiKeySource=session、label=会话内存；GET /api/ai/config、ai/config.json、整个临时数据目录扫描均无 Key |
| 流式聊天（mode=chat，allowTools=false） | HTTP 200；start/context/141×delta/citation/usage/done；**未发送 tools/tool_choice**，无 tool 事件；内容仅依据上下文，正确指出夹具标题/章节并声明上下文中无实验结果（未编造）；usage 756/184/940（provider）；wallMs=1154 |
| 真实工具 Agent（表格排版） | 模型依次调用 getTableData → listPaperObjects → proposeTableFormatting（全部 ok）；生成 draft 计划 requiresDirectionConfirmation=true（Accuracy↑/Latency↓/Params↓/FPS↑ 已确认；Stability 列 required=true、confirmed=false，patches=0、无 trial）；用户确认 {5:"max"} → 新计划 trial-ready、10 补丁、试编译 success；**验证 satisfied（10 项：no-compile-errors/target-compiled/template/table-region/cell-values/highlight-styles/undefined-refs/page-count/other-floats/overfull 全 pass）**；显式 confirm apply → promoted=true、真实源码含高亮、latest 编译 errors=0、stale=false |
| 文献问答（knowledge-paper.pdf，2 页 18 chunks） | 模型调用 searchLiterature → ok；10 条文献引用全部 verified（页码 p1–p2；8 条带精确原文片段）；中文回答给出 SAB 定义/作用及原文引用与页码，无虚构来源 |
| 双语写作（zh→en + 英文段落锚点） | 模型保留 \cite{smith2024ovs}，生成英文学术候选；保护通过（1 token: cite）；trial-ready、1 补丁、试编译 success、验证 satisfied（8 项全 pass）；apply promoted、源码保留引用、latest errors=0；undo ok |
| 英文润色（数值/公式/章节引用） | 首次尝试返回空响应（如实报 invalid-response，无补丁/计划）；重试成功：保留 45.5\%、52.3\%、Eq.~\eqref{eq:align}、Section~\ref{sec:method}，改写 reaches→attains/while→whereas；保护通过；usage 1187/675/1862（provider）；trial/验证 satisfied（8 项）；apply promoted、源码保留全部数值/引用、编译 0 错误 |
| 编译修复（孤立 \badmacro 行，编译 error） | 模型返回 JSON：suggestedText=""（解释目标行仅有未定义宏，最小安全修复是删除该行；changes=remove badmacro；并提示确认该宏无实际输出用途）。经空建议安全增强后：保护通过、compile-fix 计划 trial-ready、1 补丁（newText=""）、试编译 success、验证 satisfied（8 项全 pass）；apply promoted、源码移除 badmacro、latest 编译 status=success/errors=0 |
| Key 卫生 | 全部阶段完成后：临时数据目录递归扫描 0 处 Key；config 响应与 config.json 无 Key；聊天/写作/编译修复响应无 Key；记录日志无 Key |

**真实模型验证发现并修复的缺陷（均已加回归测试并重新跑全量验证）**：
1. **工具暴露边界**：allowTools:false（空允许集）曾因 toolSchemasForModel([]) / wiring 将空数组当作 undefined 而向模型暴露全部 20 个工具（并可能只带 tool_choice 无 tools）。修复：显式 [] → 无工具；undefined → 全部；tool_choice 仅在有 tools 时发送；wiring 透传 []。回归测试 tests/ai-chat.test.ts 新增：allowTools:false 时 provider 请求无 tools/tool_choice、无 tool 事件；chat/literature-qa 仅 9 只读；agent 20 + tool_choice auto。修复后真实 DeepSeek 聊天 promptTokens 从 20702 降至 756，无工具事件。
2. **编译修复空建议**：真实模型对仅含 \badmacro 的行给出空 suggestedText（整行删除）；已支持并加安全护栏——仅当目标行除受保护 token 外无其他文本时接受空建议；含正文时拒绝（invalid-response，无补丁/计划/候选，源码不变）。tests/ai-compile-assist.test.ts 新增 2 项测试（孤立错误 token 删除并 trial/apply；含正文拒绝）。
3. **写作输出预算**：maxTokens 下限由 800 提高到 2048（上限 4096），为可能产生 reasoning 的模型留出余量；空响应/格式错误仍返回错误，不生成计划。
4. 环境探测超时 4000ms→9000ms（见 §6）。

### 7.2 仍未验证 / 诚实边界

1. **其他真实模型/厂商未验证**：OpenAI、Anthropic、其他 DeepSeek 模型（deepseek-v4-pro 仅经原始 HTTP 探测可用性与 reasoning_content，未走 EasyTex 端到端）、本地 Ollama 等均无凭据/未联调；本地 OpenAI-compatible stub 与 Anthropic 适配器由单元/集成测试（55 项 provider 测试 + 本地 stub）覆盖。
2. 真实模型输出具有非确定性：措辞、步骤与工具选择会随运行变化；真实 DeepSeek 润色首次出现一次空响应（重试成功）；EasyTex 对空响应/非法 JSON/保护违规/试编译失败均显式报错或拒绝，不伪造成功。
3. 真实模型语义正确性不可保证：保护校验、引用核实、真实试编译与用户确认降低风险，但不等于语义/事实正确；用户仍需审核。
4. 文献工具需要项目存在（真实项目目录）；仅有文献上传、无项目文件时 searchLiterature 返回 project-not-found，但上下文中的文献摘录仍可用于问答（正常 EasyTex 项目均存在项目目录）。
5. OCR 未实现（扫描版仅 needs-ocr）；复杂 PDF 版式（三栏/侧栏/旋转/中页跨栏浮动带）；术语缩写启发式之外命名；BM25 以外的语义检索；真实第三方会议/期刊 .cls 全面兼容（仅 eastexconf.cls）；跨平台（仅 Windows 11 + Edge + TeX Live 2025）；生产级规模/并发/超长文档（>30MB PDF 拒绝、30k 字符写作上限、60k 上下文预算上限）。
6. 本地服务仍为单机单用户非容器沙箱；不要把服务暴露公网。

## 8. 已知限制（V0.4 摘要）

- **界面去重后的边界**：左侧栏仅在 Editor（文件树/大纲/表格/图表）与 Literature（阅读队列）显示；Dashboard/Settings/Experiment/Figure/Venue/Review 为自包含全宽页面；Dashboard 不再有独立 AI 建议区，AI 快捷操作统一在右侧 AI 助手中；手动单条术语录入改为 CSV/JSON 导入或文献提取（不再有旧演示术语表表单）；旧 BilingualModal/演示术语库/ImportPdfModal 已移除；旧 V0.2/V0.3 截图与验证文档为历史记录，当前 UI/截图见 §5、§10。
- **真实模型行为**：非确定输出；可能瞬时返回空响应/格式偏差（服务端报错/可重试/拒绝，不伪造成功）；DeepSeek 实测仅 deepseek-flash（其他模型未测）；真实模型语义正确性需用户审核；Key 仅会话内存/白名单环境变量，若在对话中共享应轮换。
- **表格方向确认**：会话局部；apply 后重开源码表对未知列再次提示；词典外指标提示人工确认；只读表不提示。
- **编译修复**：目标为诊断行/最小范围；无法定位行时不生成补丁；不自动安装宏包/改模板/导言区；多行/跨文件复杂修复需手动；空建议（整行删除）仅允许目标行只含错误 token（含正文会被拒绝）。
- **写作**：保护校验为词法/结构启发式；脆弱结构（verb、不平衡环境/数学、lstinline 等）直接降级 suggestion-only 且不调用模型；新增数值默认一律拒绝；zh→en 以 text=中文草稿为主（英文锚点走 bilingual 侧车）；实时翻译仅候选不写源码；草稿过期/重定位策略不覆盖旧内容。
- **术语**：缩写/别名匹配保守；knowledge-paper 夹具中启发式产生假候选 “Study Removing the Semantic Anchor Bank (SAB)”，在冲突/一致性中如实显示（UI 不隐藏）；一致性 issue 文案/建议为服务端英文（UI 框架已中英）；AI 中文建议恒 pending；CSV source 列有损（JSON 无损）。
- **文献**：阅读顺序/页眉页脚/断词/章节/chunk 为启发式；扫描版不 OCR；BM25 非语义；不自动补全 DOI/元数据；阅读器无批注/链接层；<30MB 限制。
- **AI 助手/写作/引用**：模型自造引用只做标题+页数/参考文献元数据级核对，无法核实细粒度断言；上下文来源中 @ 选文献以整篇文献标记已验证但无页码；AIAssistant 历史消息徽标在本地 loopback OpenAI-compatible 端点下按 provider 显示“真实模型”，而头部模型条正确显示“本地模型”（轻微不一致）；当前文档范围以 project 模式 + selectedFileIds 发送，服务端仍会预算排序 POM 章节。
- **构建**：Editor 分包约 4.92 MB（gzip ≈1.27 MB），首屏不加载；Vite 有 1 条动态导入提示；后续可裁剪 Monaco 语言包/PDF.js/编辑器 AI 组件。
- **测试**：E2E 截图依赖本机 Edge 与 TeX Live；真实模型与真实外部服务未纳入自动化。

## 9. 证据与产物索引

| 产物 | 路径 |
| --- | --- |
| Vitest 全量日志（929/929，界面去重后 84.48s） | [docs/verification/v04-vitest.log](verification/v04-vitest.log) |
| 环境探测超时修复后 real-compile 单跑（23/23） | [docs/verification/v04-real-compile-rerun.log](verification/v04-real-compile-rerun.log) |
| V0.4 专项 E2E 日志（31/31） | [docs/verification/v04-e2e-v04only.log](verification/v04-e2e-v04only.log) |
| 全量 E2E 日志（界面去重后 119/119，12m56.8s） | [docs/verification/v04-e2e-final.log](verification/v04-e2e-final.log) |
| 全量 E2E 报告（V0.2 66 / V0.3 22 / V0.4 31，隔离 PASS） | [docs/verification/v04-e2e-report.json](verification/v04-e2e-report.json) |
| **真实模型实测记录（DeepSeek deepseek-flash，sanitized，无 Key）** | [docs/verification/v04-real-deepseek.log](verification/v04-real-deepseek.log) |
| 构建日志（界面去重后 3.69s） | [docs/verification/v04-build.log](verification/v04-build.log) |
| V0.2/V0.3 截图刷新日志（25 张，去重后 2m47.0s） | [docs/verification/v04-capture-v02v03.log](verification/v04-capture-v02v03.log) |
| V0.4 截图日志（10 张，去重后 1m41.4s） | [docs/verification/v04-capture-v04.log](verification/v04-capture-v04.log) |
| V0.4 截图（10 张） | docs/screenshots/v04-*.png |
| V0.2/V0.3 截图（25 张） | docs/screenshots/*.png |
| AI 架构与安全边界 | [docs/AI_RESEARCH_COPILOT.md](AI_RESEARCH_COPILOT.md) |
| 开发前检查与计划 | [docs/V04_PLAN.md](V04_PLAN.md) |
| V0.3 验证记录（回归基线） | [docs/V03_VERIFICATION.md](V03_VERIFICATION.md) |

## 10. 界面去重（V0.4.2，2026-12-15）

目标：检查并删除 V0.1–V0.4 迭代中遗留的**明显重复的功能与界面**，不改变后端 AI/编译/事务/文献/术语能力，也不删除仍服务不同数据或流程的功能。先做独立只读审计（逐模块/侧栏/设置/文献/编辑器/脚本），再按“合并到唯一入口 / 移除重复或失效 UI / 隐藏自包含模块侧栏”实施。

### 10.1 已删除/合并的重复项

| 区域 | 删除的重复/失效 UI | 统一后的唯一入口 / 保留项 |
| --- | --- | --- |
| 术语 | 旧“术语库”页签（`TermBankTab`/`TermModal`/`TermRow`）、头部“术语库”按钮、Literature 侧栏“打开术语库/待审核术语/术语计数”、快捷入口 | 文献工作台只保留“文献库 / 项目术语库”；Research 菜单、命令面板、AI 引用跳转、事件桥统一打开 `project-terms`；项目术语数量随项目加载 |
| 双语写作 | 旧 `BilingualModal`、工具栏“双语”按钮、Edit/Tools 菜单双语项、editor action/bus 与 `bilingualDrafts.ts` 预置草稿 | `AI 写作` 面板（中→英、双语互译、双语草稿、学习解释、实时翻译）+ 真实保护/试编译/确认应用 |
| Dashboard | “AI 研究建议”区（复用 AI 助手快捷动作 ID；`AiRecommendations`/`recs.ts`/`aiBridge.ts`）、顶部重复“继续写作/论文模板”、RecentProjects 重复“从模板新建”与虚线新建卡、Dashboard 侧栏（当前项目/快捷入口/最近项目/新建/统计） | 全宽 Dashboard：Hero（继续写作/查看投稿目标）、顶部新建项目/导入 LaTeX、TemplatesStrip（全部模板）、AI 快捷操作仅在右侧助手面板；新建入口留在顶部与无项目空状态 |
| 外层侧栏 | Settings/Experiment/Figure/Venue/Review 侧栏（分别重复设置控件、统计/列表、图列表/按钮、目标/日历/收藏、投稿/任务列表） | 仅 Editor（文件树/大纲/表格/图表）与 Literature（阅读队列）显示左栏；`SIDEBAR_MODULES`/`moduleHasSidebar` 控制；ActivityBar/StatusBar/MenuBar/CommandPalette/Ctrl+B 开关按模块禁用/隐藏 |
| Figure | 重复“打开排版”×2（PageHeader、属性卡）与“复制 LaTeX”×1（属性卡 LaxTeX 卡） | EditorHeader 的 `figure-copy-latex`、`figure-open-layout-editor`；PageHeader 保留新建图表/导入图片 |
| Venue | 头部重复“日历”按钮与“添加目标”按钮 | 目录页签 `venue-tab-calendar` 与目标页 `venue-target-add-cta` |
| AI 助手 | 欢迎页重复快捷样例（与 `ai-quick-actions` 相同动作）、失效的 `eastex:ai-prompt` 桥与监听 | 统一的 `ai-quick-actions`、`ai-quick-*`；保留 copilot/compile-assist 桥 |
| 文献局部 | 不可达的旧 `ImportPdfModal` 与 `eastex:literature-import` 事件；ReadingView 重复“提取术语”按钮；NotesView 与阅读器头部重复的状态/评分控件 | 持久化文档条 `lit-extract-terms`；阅读器头部统一状态/评分；`Import PDF` 直接触发文件选择 |
| Smart Table | CodePanel 内重复复制按钮（与工具栏同时可见） | 工具栏 `st-copy` 单一复制入口 |
| 死代码/死资源 | 上述组件删除；旧 `literature.terms.*`/`editor.bilingual.*`/`dashboard.ai.*`/`sidebar.*` 等 238 条失效 i18n；`modals.css` 中 `.bilingual-*` CSS；`filterTerms`/`matchesTerm`/`TERM_STATUSES`/`TermStatusFilter`；`createTerm` 客户端；旧 `projectTerms.unavailable` 文案 | 保留 API 兼容与仍被引用的键/样式 |

### 10.2 明确保留（不是重复）

- 参考文献元数据阅读视图（阅读/笔记/BibTeX）与 V0.4 持久化 PDF 阅读器模态：前者管理示例文献元数据/笔记/BibTeX，后者渲染项目持久化 PDF/检索/引用跳页；数据源不同。
- “添加文献”（手动文献记录）与“导入 PDF”（持久化 PDF 知识库）：不同数据与后续操作。
- 顶部菜单栏 / 命令面板 / 快捷入口：同一操作的常规快捷访问路径，不属于重复面板；保留 Research 菜单打开项目术语库等入口。
- AI 助手（全局对话/工具/计划）与 AI 写作（编辑器选区改写与写作保护/试编译）：职责与交互不同。
- Dashboard 任务/截止/文献/实验面板与各模块 Workspace：不同信息与操作；Dashboard 只去掉重复的 AI 建议区与侧栏。
- 旧浏览器 `terms` 演示数据仍用于演示模式 AI 与上下文快照（不再有可编辑 UI）；真实项目术语以服务端 `ProjectTerminologyPanel` 为唯一可编辑来源，AI 服务端从项目库读取已确认术语。
- 手动单条术语录入随旧演示表单移除；可通过项目术语库“导入术语（CSV/JSON）”或“从文献提取候选”完成（服务端 POST 术语 API 保留）。

### 10.3 验证结果（去重后）

- **独立审计**：只读审计覆盖 8 个模块、布局/侧栏、Settings、Literature、AI 助手、SmartTable、E2E/capture 脚本与文档；审计识别项均已处理，未发现其他已渲染但不可达的组件（唯一不可达的旧 `ImportPdfModal` 已删除）。
- **代码规模**：48 个文件变更（+162 / −3,695 行），删除 9 个组件/模块文件（`TermBankTab`/`TermModal`/`TermRow`/`BilingualModal`/`bilingualDrafts`/`AiRecommendations`/`recs`/`aiBridge`/`ImportPdfModal`），删除约 238 条失效 i18n 键与旧 CSS。首屏 JS 由 1,291.54 kB 降至 1,243.53 kB（gzip 377.93 → 367.90 kB）。
- **类型检查**：npx tsc --noEmit → 0 错误。
- **Vitest**：33 文件 / 929 项全部通过（84.48s）；去重不改后端，单元/集成断言未修改。
- **全量隔离 E2E**：**119 / 119 通过**（V0.2 66 + V0.3 22 + V0.4 31；12m56.8s；隔离 PASS；临时数据清理；端口释放；仓库 `.eastex` 不变）。V0.2 的旧双语/术语/模板/侧栏/AI 桥检查按新统一入口改写（数量仍 66），V0.3/V0.4 断言未改。
- **截图**：35 张全部重新生成（V0.2/V0.3 25 张 2m47.0s；V0.4 10 张 1m41.4s；隔离 PASS）；刷新后的 `dashboard-dark.png`、`literature.png`、`figure.png`、`venue.png`、`experiment.png`、`review.png`、`settings.png` 等体现清理后的界面。
- **走查结论**：8 个模块无横向溢出、无 console error、无 raw i18n key；Dashboard/Experiment/Figure/Venue/Review/Settings 无侧栏；Editor/Literature 侧栏与面板折叠/调宽正常；模板/导入/新建/添加目标/复制/提取术语/写作/项目术语库等关键入口仍可用。
