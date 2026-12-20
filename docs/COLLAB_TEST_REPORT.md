# EasyTex V0.6 协同编辑 — 测试报告

> 日期：2026-12-20；环境：Windows 开发机（Node 22.17）+ 本机 TeX Live 2025 + Playwright Edge。§1–§2.1 全部在隔离临时目录/端口与临时账号完成，不接触生产数据；§2.2 为 14:15 生产部署后的限定 smoke（临时 QA 账号与项目已清理）。
> 服务器环境（Node 20）做了隔离 /tmp 自测 smoke；**2026-12-20 14:15 已部署生产并完成线上 smoke**（见 §2.2）。

## 1. 自动化测试

| 套件 | 命令 | 结果 |
| --- | --- | --- |
| 账号测试（含 lookup） | npx vitest run tests/account.test.ts | 18 / 18 通过 |
| 协作后端集成 | npx vitest run tests/collab.test.ts | 8 / 8 通过（约 7.4 s） |
| 真实 LaTeX 快照编译 | npx vitest run tests/collab-compile.test.ts | 1 / 1 通过（约 4–5 s，真实 pdflatex + bibtex + PNG + 多文件） |
| 双浏览器协作 E2E | npm run test:e2e:collab | 13 / 13 通过（56.1 s，隔离 PASS） |
| 既有账号 E2E | npm run test:e2e:account | 14 / 14（V0.5.1 基线） |

### 1.1 tests/collab.test.ts 覆盖（真实 HTTP + ws + y-websocket 客户端，非 mock）

A. **成员/角色/邀请**：创建项目 3 初始文件；非成员 REST/文件下载 404；按用户名添加 editor；邀请预览/接受/用尽 410；viewer 写文件/评论 403；commenter 可评论不可写；降级后写 403；移除后 404；owner 不可移除；仅 owner 可删项目。
B. **实时 Yjs 同步**：双用户同文件插入/交错并发插入收敛；第二文件 file-created 事件/Yjs 同步；重命名后同 fileId 继续编辑；项目 WS presence=2；断网（provider.disconnect）双方各自编辑→重连合并；协作服务重启后从 ydocs 恢复文本。
C. **只读 WS 防护**：viewer 的 Yjs update 被丢弃（服务端文本不变）；viewer 仍能 read sync；非成员/无效 token WS 升级被拒。
D. **评论**：选区评论 anchor valid；错误 quote 409；回复；解决/重新打开；filter=open/resolved；开头插入文本 → anchorStatus shifted + 偏移修正；删除引文 → orphaned 且回复保留。
E. **版本**：手动初稿/返修版；compare old/new text；restore 创建 pre-restore 快照；在线双方收到 version-restored；双方 Yjs 文本一致；pre-restore 内容保留。
F. **冲突守卫与文件**：B 先改目标区域，A 用旧 hash patch → 409 conflict + details.currentText 含 B 修改；B 修改保留；A 新文本未写入；路径穿越/绝对路径/非法类型被拒；重名 409；PNG 上传/下载字节一致；ZIP 导出含 main.tex/PNG 且 main.tex 含 B 修改；file-deleted/file-restored 事件。
G. **共享编译 job**：快照含文本和二进制；并发 409；非发起者 editor 上传 403；发起者上传假 PDF 成功；成员下载 PDF；编辑后 stale；取消；取消后迟到结果 409；超时（1.5 s 配置）→ timeout；timeout 后新任务允许。
H. **自动版本**：修改后自动快照出现且含最新文本。

### 1.2 tests/collab-compile.test.ts — 真实 LaTeX

隔离启动 account + collab + local service（账号门禁）；经本地账号注册后从 /api/collab/session 取 token；创建 paper 模板项目；两作者分别：
- A 在 main.tex 的 \input 位置插入 SHAREDCOMPILEMARKER 与 figure/PNG 引用；
- B 在 sections/intro.tex 末尾追加 BOBINTROMARKER + \cite{eastex-collab}；
- 上传 figures/pixel.png（1x1 PNG）。
发起 compile → 服务端快照（text + binary base64）→ 本地 /api/collab/local-compile 真实 pdflatex（自动检测 bibtex 并多遍）→ success:true、PDF > 2 KB、pdftotext 文本包含 SHAREDCOMPILEMARKER 和 BOBINTROMARKER（多文件 + 参考文献 + 图片都参与）→ 上传为共享 PDF → 另一成员可下载且字节一致 → 再编辑 → stale=true → 快照版本 kind=compile。
> pdftotext 在本机存在，断言已执行并通过。

### 1.3 全量 Vitest 回归

npm test（含所有历史套件 + 新增 collab）：**960 / 961 通过，36/37 文件**；唯一失败为并行 V0.5 的 server/academic/ccfddlProvider.test.ts（CCFDDL MCP mock/外部响应解析，与协作无关，之前基线也是同一失败）。

### 1.4 服务器 Node 20 隔离自测（未动生产）
服务器 /tmp/eastex-collab-selftest 临时端口 14188/14190 + 临时数据目录运行打包产物（未改 nginx/pm2/生产目录）：Node v20.20.2 上 account bundle health/config/register/lookup 通过；collab bundle health 200；同 token 创建项目（3 文件）、list 返回 1；结束后 kill 临时进程并清理。生产仍为 V0.5.1 + 原 nucrobot。

## 2. 双浏览器 E2E（真实 3 用户 / 3 套独立本地服务栈）

命令：npm run build && npm run test:e2e:collab（脚本 scripts/e2e-collab.mjs；报告 shots/collab/collab-e2e-report.json）
环境：隔离账号服务 + 隔离协作服务 + 三套隔离 preview/local-service 栈（4183/4184/4185；各自 dataDir 与账号会话，模拟三位作者各自的桌面），Playwright Edge 三个独立 context（alice owner / bob editor / carol viewer）。临时数据目录 + 端口，仓库 .eastex 快照前后一致；结束时清理。
结果：**13 / 13 通过；56.1 s；隔离 PASS**（全部 3 栈 temp data used+cleaned；repo .eastex unchanged；端口释放）。截图在 shots/collab/ 与 docs/screenshots/v06-collab-*.png。

| # | E2E 检查 | 结果 |
| --- | --- | --- |
| 1 | alice 通过账号门禁登录 → 顶栏“协作”入口 → 工作台项目列表 | PASS |
| 2 | 从 UI 创建协作项目 Collab E2E Paper（paper 模板 3 文件）；打开 main.tex Monaco 编辑器 | PASS |
| 3 | owner 在成员面板按用户名添加 bob 为 editor（账号 lookup 真实调用） | PASS |
| 4 | bob 独立栈登录 → 看到被邀请项目 → 打开 main.tex | PASS |
| 5 | 实时编辑：alice 输入 → bob 看到；bob 输入 → alice 看到；剪贴板读取全文一致且与服务端一致 | PASS |
| 6 | 远程选区：alice 选中文本，bob 的 Monaco 中出现 y-monaco 远程选区/光标装饰（2 个） | PASS |
| 7 | 断网：ctxA offline → 出现离线 banner；alice 离线编辑 + bob 在线编辑 → alice 重连后双方均含两段内容、全文一致 | PASS |
| 8 | 评论：alice 选区评论 → bob 收到并回复 → 解决评论 | PASS |
| 9 | 版本：alice 创建“E2E 初稿”→ bob 继续编辑 → 创建“E2E 返修版”→ 选 A/B 比较（diff 含新标记）→ 二次确认恢复 → 双方编辑器回到恢复后文本 | PASS |
| 10 | 共享编译：alice 点按钮 → 本地 TeX 对快照真实编译 → success、PDF 71,888 字节、bob 可下载 → 再编辑 → job stale | PASS |
| 11 | viewer：carol 加入 viewer → 打开项目见只读 banner；API patch 403；文本未改变 | PASS |
| 12 | 移除：owner 移除 bob → bob 立即出现 removed banner、保留本地文本+导出按钮；REST 立即 404 | PASS |
| 13 | 三用户全过程无非预期 console 错误 | PASS |

> 关键修复（E2E 发现）：Windows 上 Monaco 模型默认 CRLF，而 Yjs 文本为 LF，y-monaco 按 offset 产生的变更会错位（两人文本长度相同但内容不同）。已在 CollabEditor 创建模型后强制 model.pushEOL(LF) 并在 E2E 中校验剪贴板文本与服务端文本完全一致；另修复了 y-monaco 深层 monaco-editor 导入与 Vite/rolldown 的 exports-map 冲突（vite alias 指向 monaco-editor 主入口）。双浏览器测试还验证了离线合并和真实共享编译。


## 3. 未验证 / 已知缺口

- 0.6.0 安装包（desktop-release/integrated-20261220/EasyTex Setup 0.6.0.exe，171,054,936 字节，SHA-256 CB739535…18DA3）经 `npm run desktop:build` + electron-builder（npmmirror 镜像）构建成功，并已完成保留数据覆盖安装（0.5.1 → 0.6.0）。
- 打包版 0.6.0 已实际登录线上 QA 账号 → 协作列表 → 打开线上项目 main.tex → 无 console 错误（见 §2.2）。
- E2E 的 13 项是在 preview 栈 + 独立 local service 上运行的；安装版交互只做了上述线上协作 smoke，**Venue 项目日历等其它 Agent 改动的 UI 深度验收未在本轮补做**（typecheck+生产构建+全量测试通过，dist 已含“当前项目日历”）。
- 未做 >2 人压力/并发基准；双用户/三用户（viewer）场景为主。
- AI plan / 可视化拖拽 / 智能表格与协作 Y.Doc 的 UI 级整合未完成（只有版本守卫 patch API + 后端冲突测试）。
- 未实现 IndexedDB 离线持久化；页面刷新会丢未同步离线编辑（会话内保留 + 导出）。
- 无 PDF 批注、建议模式、通知中心、邮件提醒、导师审阅工作流、机构管理（P2）。
- 无服务器端 LaTeX 沙箱；共享编译依赖可信桌面 TeX（-no-shell-escape 临时目录），非公网匿名安全。
- 单实例 JSON 存档、无事务型 DB；崩溃窗口见 COLLABORATION.md §10。
- 开发者一次较长手动自测中，restore 后首次 PUT /compiles/:id/result 曾偶发 500 internal-error（未复现；随后独立 probe 与双浏览器 E2E 均成功）。已在 store.save() 与 yjs 落盘 rename 上增加 Windows 重试；若生产复现，请查看 pm2 logs eastex-collab 的 `[collab] internal error` 堆栈。
- 以下 UI 流程只做了代码路径/局部手测，未全部进入 13 项 E2E：文件删除后保留文本与本地导出、二进制上传/下载 UI、ZIP 导出按钮、导入本地项目文本、邀请码加入+撤销、编译失败保留上次 PDF。后端对应 API 已由 tests/collab.test.ts 覆盖（除 ZIP UI 按钮外）。

## 2.2 生产部署后 smoke（2026-12-20 14:15–14:19）

- 备份 /root/nucrobot-fix-backups/collab-20261220-141546/ → 更新 eastex-account（lookup）→ 新建 eastex-collab (id 13) → nginx /eastex-collab/ + WSS map → cron 04:37 → pm2 save。
- 线上：collab health 200（0.1.0）；account health emailConfigured true；站点首页 /api/notes 200；4190 仅 127.0.0.1。
- 真实 QA（qa_collab_vgg8sj，QQ 验证码注册）：lookup 200；collab 未授权 401；建项目 201；项目 WSS hello online=1；Yjs WSS 写入 main.tex 后 REST 文本含 marker；无效 token WSS 401 → ok。
- 安装版 0.6.0 实际连接生产：登录 QA → 协作列表显示线上项目 → 打开 main.tex → 无 console 错误 → 退出。
- 清理：QA 账号删除（accounts 0）、collab data 清空（projects 0）；未留测试数据。
- 注意：首次线上注册时 IMAP 按 SINCE 日期粒度返回当天旧验证码导致一次 invalid-email-code（attempts=1）；改用按邮件日期取最新后成功——验证码/账号逻辑无问题（email 延迟约数秒）。

## 3. V0.6.1 排版拖动覆盖层修复

- 拖动时仅绘制当前命中的目标：锚点为一条插入细线（2px），栏/页顶为淡轮廓带标签；其余候选 drop-zone 仍在 DOM 中（保留 testid/几何供命中与 E2E）但 opacity:0；其它对象变淡并隐藏标签；隐藏悬停 tooltip。
- 页面列数推断：若整页 anchors 都在左栏而全篇 map 为 two-column（如 \onecolumn 附录页），drop zone 与列标签按单栏处理，不再显示“右栏”目标。
- 回归：V0.3 套件 3（twocol-floats/drag）3/3 通过；套件 4（restricted-template blocked drag）3/3 通过（子集运行因未重置种子项目，其 isolation seed 检查按既有逻辑报 seed missing）。typecheck/build 通过。
- 另修旧 E2E 设置弹窗残留（V0.5 起 settings 为 modal，reset/ensurePdflatex 后按 Escape 关闭）以便运行 V0.3 套件。

## 4. V0.6.2 中文实时翻译（排版拖动修复后）

- `tests/live-translation.test.ts` 6/6：光标所在段落、选区优先并调整 trim 偏移、空选区回退、中文跳过、超长提示、空文档。
- `npm run test:e2e:live-translation` 通过：工具栏开关出现→卡片出现（深色源码 data-contrast=light）→无模型时错误提示/设置按钮/重试按钮→通过 API 配置 eastex-test→重试得候选→切换浅色后 data-contrast=dark→打开 AI 写作面板时卡片隐藏且面板实时开关为 on→面板关闭开关后卡片不返回；0 非预期 console 错误；A/B 截图 shots/live-translation-done-{dark,light}.png。
- typecheck / build 通过。

## 5. V0.6.3 实时翻译 ok=false 修复

- 真机复现：用当前 DeepSeek 配置直接调用 /api/ai/writing（realtime translate）正常返回中文候选；但 server 的 ok 是受保护内容校验（check.ok），不是请求是否成功。ok=false 无 error 时旧 UI 落入通用“翻译失败”。
- 修复：interpretLiveTranslationResult 对 error / blocked / candidate 三态判定；候选保留并显示 notes（protection violations、warnings）；不受支持或结构不完整的 LaTeX 选区显示服务端 explanation+violation，而不是通用失败；错误行显示 errorCode。
- 单测 tests/live-translation.test.ts 11/11；e2e:live-translation 仍全过；typecheck/build 通过。

## 6. V0.6.4 实时翻译框宽度自适应

- CSS：`.live-translation-card` 使用 left/right 16px、width:auto，不再固定 380px；max-height 40%（280px）。
- E2E 更新：切到源码模式后测 editorWidth=830, cardWidth=798（差 32px 边距），通过；此前分栏 390→358 也符合预期。
