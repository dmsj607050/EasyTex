# EasyTex 多作者协同编辑（V0.6 MVP）— 架构、验证与边界

> **V0.6.1（2026-12-20）**：修复排版模式拖动时的覆盖层干扰（只画当前命中目标、锚点改细线、单栏附录页不再归类右栏），协作服务端无改动。

> 状态（2026-12-20 14:19）：**已部署生产并安装 0.6.0**。协作服务 https://nucrobot.online/eastex-collab/ 已上线（eastex-collab 0.1.0，127.0.0.1:4190，nginx HTTP+WSS）；账号服务新增 lookup；已安装 integrated-20261220/EasyTex Setup 0.6.0.exe（整合 Venue 项目日历等改动）。线上 smoke 与安装版协作页面验证通过。部署/备份/回滚记录见 [COLLAB_DEPLOYMENT.md](COLLAB_DEPLOYMENT.md)。

## 1. 开发前检查（实际状态）

| 项目 | 检查结果 |
| --- | --- |
| 前端 | React 19 + TypeScript（strict）+ Vite 8 + Tailwind v4 + zustand + Monaco；桌面壳 Electron 45 |
| 本地服务 | Node 22（开发机）server/app.ts 单机单用户 loopback 服务（项目文件、编译、AI、学术数据都在本地 dataDir） |
| 服务器 | Ubuntu 20.04，Node 20.20，pm2（nucrobot / nucrobot-api / eastex-account），nginx + Let's Encrypt；无 Docker、无 git、无 sqlite3 CLI、**无 TeX** |
| 账号 | V0.5.1 自建账号（eastex-account 1.1.0，JSON + scrypt + 30 天会话），已部署 https://nucrobot.online/eastex-api；本次新增认证 lookup 端点 |
| 存储 | 本地项目在桌面 userData local-service/；服务器已有 /var/www/eastex-account/data/accounts.json；本次新增 /var/www/eastex-collab/（拟） |
| 编译 | 仅桌面本机 TeX Live 2025（pdflatex/xelatex/lualatex/bibtex）；**服务器无 TeX**，不适合直接当公网 LaTeX 编译执行环境 |
| 端口 | nginx 80/443 → 4174（nucrobot）、8766、4188（eastex-account）；新协作服务拟 127.0.0.1:4190，经 nginx /eastex-collab/ |
| 账号权限 | 账号系统只有登录/会话，无项目/角色/邀请/评论/版本概念 → 在独立协作服务中实现并复用账号身份 |
| 既有数据 | 本地项目仍单用户（localStorage + 本地 dataDir）；协作项目另存服务器；本地项目可导入文本；不迁移/覆盖现有本地数据 |
| 版本指纹/撤销/试编译 | 本地编译、AI plan、source patch 仍以本地项目为权威；协作文本以 Yjs 为权威，通过“版本守卫补丁 API”接入候选应用（见 §8） |
| 测试 | Vitest 5；Playwright（msedge）；隔离栈 scripts/e2e-stack.mjs 端口 4183/4327；本机有真实 TeX |

## 2. 增量方案总览

新增独立 **协作服务 eastex-collab**（Node 20 + ws + Yjs，拟监听 127.0.0.1:4190，经 nginx HTTPS /eastex-collab/ 暴露）与前端 **协作工作台**（顶栏“协作”入口，全屏，不替换现有本地 IDE 模块）。

- 账号复用 eastex-account（Bearer token 校验），新增 GET /api/account/lookup?username= 供按用户名添加成员。
- Yjs CRDT 做文本共识：每个文本文件一个 Y.Doc；WebSocket 用标准 y-websocket 协议（sync + awareness）；客户端用 y-websocket WebsocketProvider + y-monaco + @monaco-editor/react。
- 服务端持久化：db.json（项目、成员、邀请、评论、版本、编译任务、审计）+ 内容寻址 blobs/（二进制/PDF）+ ydocs/<project>/<file>.yjs（Yjs 状态）。**不使用外置数据库**：当前服务器无 DB 基础设施、团队规模小；单 Node 进程同步写 + 原子 tmp/rename + 0600。取舍与限制见 §12。
- 共享编译：服务器**不执行 LaTeX**。发起编译时服务端生成不可变版本快照，由发起者可信桌面本地 TeX 对快照真实编译，再上传 PDF/日志；所有成员共享结果并看到快照版本、发起人、时间、引擎、stale（基于较早版本）。
- 前端入口：MenuBar 新增“协作”按钮 → useCollabStore.setOpen(true) → AppShell 渲染 <CollabWorkspace/>，含项目列表、文件树、Monaco Yjs 编辑、在线头像/光标、评论、成员/邀请、版本比较恢复、共享编译与 PDF。

## 3. 权威关系（避免“编辑器内容 ≠ 编译文件”）

| 数据 | 唯一权威 | 派生/副本 | 说明 |
| --- | --- | --- | --- |
| 文本文件当前内容 | 协作服务内存中的 Y.Doc（room = projectId.fileId） | 客户端 Y.Doc、磁盘 ydocs/*.yjs | 用户输入、批量导入、版本恢复、版本守卫补丁都写入同一 Y.Doc；落盘 Y.encodeStateAsUpdate |
| 文件树/路径/二进制元数据 | db.json 的 project.files | 客户端 detail/文件树 | 重命名/移动/删除/恢复是服务端事务（校验+更新+原子写+WS 广播）；文本内容不因重命名改变 |
| 二进制内容 | blobs/<sha256> | 客户端下载 | 上传即内容寻址；快照引用 sha256；旧 blob 保留供历史快照使用 |
| 版本 | db.json 的 project.versions[]（完整文本快照+二进制引用） | 客户端比较/恢复 UI | 手动/自动/编译/恢复前快照；不可变；恢复先创建 pre-restore 快照，再向 Y.Doc 写回并广播 |
| 编译任务与共享 PDF | db.json 的 project.compileJobs[] + blobs/<pdfSha> | 客户端 PDF 预览 | job 绑定 snapshotVersionId/snapshotSeq/baseDocVersion；stale = baseDocVersion !== project.docVersion（任何文本编辑都会递增 docVersion） |
| 本地项目 | 现有 local dataDir / localStorage | 协作项目可导入导出 | 不改变原单机数据路径；协作项目另存服务器 |

客户端不会用 setValue 覆盖 Yjs 文本；Monaco 通过 MonacoBinding 与 Y.Text 双向绑定。

## 4. 账号与项目权限

- 身份：Authorization: Bearer <account session token>（本地服务 /api/collab/session 向渲染进程下发当前账号 token 与 collab API base；仅在启用账号门禁且已登录时）。协作服务对每次 HTTP 请求用 /api/account/me 校验（缓存 15 s）；WS 建立时校验并周期重查（默认 30 s）。
- 角色：owner（4）> editor（3）> commenter（2）> viewer（1）。
  - owner：项目/成员/邀请/设置全权；不可被移除或改角色。
  - editor：读写文本、文件管理、版本创建/比较/恢复、发起/取消/提交编译、评论。
  - commenter：只读 + 评论/回复/解决/重开；不能写源码/文件/版本/编译。
  - viewer：只读（可读文件/下载/PDF/评论列表/版本）。
- 服务端每次 REST 调用按当前 project.members 判定；**Yjs 消息逐条检查**：viewer/commenter 的 Sync Update 被丢弃（不应用不广播），SyncStep1/Step2 与 awareness 允许。角色降级后连接不能再提交更新；成员被移除后：项目 WS 发 removed、关闭项目 WS 与 Yjs 连接（4003），REST 立即 404；项目删除类似。
- 邀请：owner 生成 token（randomBytes(18).base64url）、角色、过期（1–720 h）、最大使用次数（1–100）、可撤销；接受需登录；过期/撤销/用尽 → 410。链接由用户自行复制分享（不假装发邮件）；支持完整链接或 token。
- 按用户名添加：owner 调 /api/account/lookup（精确用户名；仅 id/username/displayName；需登录）；未找到 404，已是成员 409。
- 所有项目资源走同一 requireProject：文件列表/内容/下载/导出、评论、版本、编译日志/PDF、activity 都要求成员；非成员 404，权限不足 403。WS 升级同样校验 token + 成员/文件，非法 origin 403。

## 5. 实时协同编辑、撤销、离线

- 客户端对当前打开的文本文件各建一个 Y.Doc → WebsocketProvider(wsBase + '/ws/yjs', projectId + '.' + fileId, doc, {params:{token},disableBc:true}) → MonacoBinding(ytext, model, editors, provider.awareness)。可开多个文件标签。
- 服务端 YjsRooms：每文件一个 Y.Doc（从 ydocs/*.yjs 懒加载）；连接先发 SyncStep1 与当前 awareness；处理 sync/awareness；doc update 广播给其它连接并 400 ms 防抖落盘；服务器重启后懒加载文件状态。
- 在线状态：项目级 WS /ws/project/:projectId（JSON）：hello/presence 广播在线用户（role、color、connectionId、activeFileId/Path；UI 去重）；客户端可发 presence 更新 active file；断线/重连/移除会广播。项目事件（文件、成员、角色、评论、版本、编译）经同一 WS 广播。
- 远程光标/选区：y-monaco 从 awareness.selection（Y.RelativePosition anchor/head）渲染 .yRemoteSelection*/.yRemoteSelectionHead* 装饰；本地 awareness 设置 user:{id,name,color}；前端动态注入颜色与姓名标签。相对位置随编辑保持。
- 撤销/重做：new Y.UndoManager(ytext, { trackedOrigins: new Set([null, binding]) }) 仅追踪本地 origin（y-monaco 0.1.6 本地 transaction origin 是 MonacoBinding 实例；远端 provider origin 不追踪）；工具栏按钮 + Ctrl/Cmd+Z、Ctrl/Cmd+Shift+Z、Ctrl+Y 调用 undo/redo。若目标区间被他人改动，Y.UndoManager 基于 Yjs item 身份做最小可恢复操作；无法可靠恢复时不整段覆盖远端内容。更细冲突提示属后续增强。
- 离线：provider 断线时本地 Y.Doc 继续编辑并保留；界面显示离线/重连；重连后 Yjs sync 自动合并。项目 WS 指数退避重连并 refetch detail。
- 权限撤销：项目 WS removed 或 close 4003/4403 → 界面显示被移出/权限变更，进入只读并保留当前文本，提供复制/下载本地 .tex。文件删除/重命名事件：活动 tab 更新；删除后保留内存文本并提示可导出。
- **已知边界**：离线持久化只在当前页面/会话内存（Y.Doc），刷新页面会丢失未同步离线修改（未接 y-indexeddb）；UI 以本地导出缓解。这是与“不得静默丢弃”的差距，列为后续。

## 6. 项目文件协作

- 文本：创建（path+content）、重命名/移动（PATCH path，唯一性+规范校验）、删除（软删 deletedAt；Y.Doc 保留；关闭该文件 WS 并广播）、恢复（原路径无冲突时）。路径校验拒绝绝对路径、盘符、反斜杠、./..、控制字符、非法字符、>10 层、>240 字符。
- 二进制：白名单扩展名 png/jpg/jpeg/gif/webp/pdf/svg/eps/zip/csv/dat/bin；≤8 MB；base64 JSON；内容寻址 blob；下载/版本快照按 sha256；不把二进制放入 CRDT；无覆盖上传（删除再建/新路径）；旧 blob 由历史快照引用保留。
- 事件：file-created/updated/deleted/restored 经项目 WS 广播；重命名不改 fileId，打开中的 Yjs 连接与 tab 内容保持。
- 导出：GET /api/projects/:pid/export 生成含所有活动文本（Y.Doc 当前文本）与二进制 blob 的 ZIP（fflate），保留多级目录；需成员身份。
- 导入：POST /api/projects/:pid/import 批量创建（≤200 个/批，冲突路径跳过）；前端可导入本地项目 documents 的文本文件（二进制本地资源未导入）。
- 限制：活动文件 ≤300；文本 ≤2 MB/文件；二进制 ≤8 MB/文件；项目 ≤60 MB。

## 7. 共享编译与 PDF 版本

1. POST /api/projects/:pid/compiles {engine?, mainFile?}（editor+）：已有 running 且未超时 → 409 compile-in-progress（带 job）；旧 running 超时标 timeout。把当前活动文本从 Y.Doc 物化 + 二进制 sha/size → 创建 kind:'compile' 版本快照；创建 CollabCompileJob（snapshotVersionId/seq、baseDocVersion、initiator、engine、mainFile、status running）；广播 compile-updated；返回 snapshot（含 text 和二进制 base64）。
2. 发起者（可信桌面）通过本地服务 POST /api/collab/local-compile：写临时目录（校验、≤40 MB）→ 本机 TeX（resolveExecutable）→ engine -interaction=nonstopmode -file-line-error -no-shell-escape -halt-on-error main.tex（aux 含 citation 时运行 bibtex，再补两遍）→ 120 s 超时；返回 success/log/pdfBase64/durationMs/exitCode。
3. 发起者（或 owner）PUT /compiles/:jobId/result：校验 running、发起者、PDF 魔数、≤30 MB、日志≤512 KB；存 blob，置 success/error，finishedAt，广播。
4. 成员：GET compiles、GET compiles/:jid（含 log）、GET compiles/:jid/pdf（鉴权）。stale = baseDocVersion !== project.docVersion；编译期间/之后有人编辑则 UI 显示“基于较早版本”。
5. 失败：job error 并保留 log；界面仍展示最近成功 PDF；新失败不覆盖旧成功。
6. 取消：editor+ POST .../cancel；迟到 result 409。超时默认 300 s（可配），由读取/定时 recheck 检测。
7. 并发：每项目同时仅 1 个 running job；并发请求 409。
8. SyncTeX/图表编辑：协作 MVP 的 PDF 仅共享查看/下载，不提供 SyncTeX 反向定位或基于 PDF 的拖拽；原有本地单用户功能未破坏。版本守卫补丁 API 为未来接入做基础（§8）。

## 8. 可视化 / 智能表格 / AI 的并发冲突保护

- 本次实现统一入口的 **版本守卫补丁 API**：POST /api/projects/:pid/files/:fid/patch {baseTextHash, start, end, expectedText, newText}（editor+）。
  - 当前 Y.Doc 文本 SHA-256 !== baseTextHash，或 current.slice(start,end) !== expectedText → 409 conflict，details.currentText/currentHash/currentDocVersion，**不改文本**；
  - 通过则在一个 Yjs transaction 应用并广播给在线编辑器，更新 file meta、docVersion、审计。
- 已用测试模拟“A 基于旧 hash 生成候选 → B 先改同段 → A 应用”得到 409，B 的修改保留。
- **未完成**：现有 AI plan / 可视化拖拽 / 智能表格 UI 的候选按钮尚未接入协作 Y.Doc；完整接入需要把本地 source patch/试编译链路改为读取协作快照与上述 API。列为 P1 剩余，不得宣称已完成。协作编辑器不提供 AI/可视化工具栏。
- Commenter/Viewer 不能通过任何协作 API 改文本（已测）。

## 9. 评论与版本历史

- 评论：源码范围（fileId + {start,end,quote}，创建时服务端校验 quote 与当前文本一致，否则 409）与普通项目评论；回复、解决/重开；读取时计算 anchorStatus：valid / shifted（quote 还在，返回 resolvedStart/End）/ orphaned（引文不存在，保留讨论）。筛选（open/resolved、fileId、作者）客户端完成。PDF 精确坐标批注未做（P2）。
- 版本：
  - 自动快照：文档修改后按间隔（默认 120 s，可配）若当前 hash 与最新版本不同则建 kind:'auto'；上限 60 版本/项目（超限优先丢最旧 auto/compile，保留 manual/restore/pre-restore）。
  - 手动版本：POST versions {name, note?}（editor+）。
  - 比较：GET versions/compare/:a/:b → 按 path 的 added/removed/changed/binary-changed 与 old/new 文本；前端用 diff 渲染。
  - 恢复：POST versions/:vid/restore {confirm:true}（editor+）：先建 pre-restore 快照；按快照 fileId/path 恢复文本（rooms.setText → Yjs 广播）与二进制元数据、补齐/软删文件；docVersion++；广播 version-restored 与版本事件。恢复前内容保留在 pre-restore；并发本地未同步更新由 Yjs 合并，UI 强制确认并显示差异；恢复全局生效，不是单人私有回退。
- 审计：project.audit 记录成员变更、邀请、版本创建/恢复、编译、文件、评论；GET /activity 可读。

## 10. 安全边界（必须如实告知）

- 已实现：HTTPS/WSS（nginx 终止 TLS）、token 鉴权、项目级每次校验、WS 权限/消息大小（4 MB）、成员移除即时断连、Yjs 写权限校验、上传白名单/大小/路径穿越防护、导出鉴权、无 CORS 通配（loopback 白名单）、HTTP 体 48 MB 上限、编译 job 限制、审计。
- **编译安全**：服务器无 TeX，不执行 LaTeX；由发起者桌面本地 TeX 在临时目录、-no-shell-escape、限时 120 s 运行。**不是公网不可信用户沙箱**：LaTeX 仍可能通过宏包/文件读取造成风险；协作成员应是可信任的实验室成员。不应开放公开注册+匿名协作；建议邀请码/审核。
- **存储**：db.json 单文件 JSON；无静态加密（依赖服务器权限）；无多实例并发（pm2 必须单实例）；data/ 0700、备份 0600；无 DB 事务（单进程同步写 + 原子 rename）；崩溃可能丢最近 ~350 ms Yjs 落盘与未 flush 的 db 变更。生产前需接受或改进。
- **token 暴露**：协作需要账号 bearer token 在渲染进程内直接调 API（本地服务下发）；与 V0.5“远程 token 不进渲染进程”不同，属为协作的取舍；不进入 localStorage/日志。更强隔离可后续改本地服务 WS 代理。
- **离线**：未接 IndexedDB；页面刷新可能丢未同步本地编辑（会话内保留+可导出）。
- 上传不做杀毒；zip 不解压；无覆盖上传。
- 资源配额：每项目 60 MB、300 文件、8 MB 二进制、2 MB 文本、60 版本、30 MB PDF；每用户 30 自建项目；未做细粒度邀请/创建限流。
- 无 Web 管理后台；owner 权限在项目内；无项目转移/多 owner。

## 11. 测试与验收记录

> 所有测试在隔离临时目录 + 临时端口 + 独立账号/协作服务完成；未接触生产账号、数据或论文。
> **最终结果：后端集成 8/8、真实 LaTeX 快照编译 1/1、双浏览器 E2E 13/13（三套独立本地服务栈，alice/bob/carol）全部通过；隔离校验 PASS。** 详见 [COLLAB_TEST_REPORT.md](COLLAB_TEST_REPORT.md)。

- tests/collab.test.ts — 8 项后端集成（真实 HTTP + ws + y-websocket 客户端）：
  1) 成员/角色/邀请/用户名添加/降级/移除/权限；
  2) 双人 Yjs 并发编辑、多文件、presence、离线合并、服务重启持久化；
  3) viewer WS 写入被拒/读同步与非成员 WS 拒绝；
  4) 评论锚点 valid/shifted/orphaned、回复、解决/重开、409 锚点不匹配；
  5) 版本创建/比较/恢复（pre-restore、在线双方收到 version-restored 并一致）；
  6) 版本守卫补丁 409 冲突（B 修改保留）+ 文件路径安全/重命名/删除恢复/二进制/导出 ZIP；
  7) 共享编译 job：快照、并发 409、发起者限制、成功 PDF、stale、取消、超时；
  8) 自动版本快照。
- tests/collab-compile.test.ts — 真实 LaTeX 编译：两作者修改 main.tex 与 sections/intro.tex、上传 PNG、引用 refs.bib；服务端快照 → 本地 /api/collab/local-compile 真实 pdflatex → PDF 文本含双方标记 → 上传共享 PDF → 其他成员可读 → 新编辑后 stale；约 4 s。
- 命令：npx vitest run tests/collab.test.ts tests/collab-compile.test.ts。
- **双浏览器 Playwright E2E 已通过（13/13，约 56 s）**：三套独立本地服务栈（不同端口/dataDir，模拟三位作者各自的桌面）、真实账号/协作服务；覆盖登录→建项目→加成员→实时编辑→远程选区→断网合并→评论/回复/解决→版本创建/比较/恢复→真实 TeX 共享编译/PDF/stale→viewer 只读→移除成员。
- **线上验证（2026-12-20）**：真实账号注册（邮箱验证码）→ lookup → 创建项目 → 项目 WSS hello → Yjs WSS 写入落库 → invalid token 401 → 清理；安装版 0.6.0 登录 → 协作列表（线上项目）→ 打开 main.tex → 无 console 错误。
- **未验证/未完成**：AI/可视化候选 UI 接入；IndexedDB 离线刷新；PDF 批注；建议模式；移动端；>2 人压力测试；公共互联网攻击测试。

![协作工作台](screenshots/v06-collab-workspace.png)

![实时协同编辑](screenshots/v06-collab-realtime.png)

## 12. 已知限制与后续

- 单实例 JSON 存储，无外置 DB/Redis；适合小型实验室（<几十人、同时在线 <20）。升级路径：Postgres + Redis presence/pub-sub + 对象存储；store shape 可迁移。
- 不执行服务器编译；共享编译需至少一个成员在线且安装 TeX。
- 本地项目导入只支持文本；二进制需手动上传；本地单用户 IDE 与协作项目不自动双向同步（导入是复制）。
- 协作工作台为新增全屏界面，未把 Yjs 嵌入现有 EditorWorkspace 全部功能（POM、可视化、Smart Table、AI 面板、SyncTeX 等仍只在本地编辑器）；与“兼容可视化排版和智能表格”的完整目标有差距；冲突守卫 API 已就绪。
- 无通知中心/邮件提醒/审稿工作流/PDF 批注/建议模式/机构管理（P2）。
- 大 PDF base64 上传内存占用高；生产前可改 multipart/流式。
- 部署未执行：需负责人审阅 COLLAB_DEPLOYMENT.md 并批准后按步骤备份→部署→验证；现有生产 0.5.1 未改动。
