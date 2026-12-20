# EasyTex Account System (V0.5.1 — 邮箱验证码)

EasyTex 桌面端带有 **邮箱验证码注册、登录、退出、修改密码、邮箱验证码找回密码**。账号由部署在实验室服务器上的独立账号服务验证；项目、PDF、AI 配置与设置仍保存在本机，账号系统**只做访问门禁，不做云同步**。

> 2026-12-20 更新：新增 **QQ 邮箱 SMTP 验证码**（注册 + 找回密码）。发信邮箱：`207947249@qq.com`；授权码通过服务器 `/var/www/eastex-account/email.config.json`（0600）配置，不进入仓库或日志。

![EasyTex 登录页（含邮箱找回密码入口）](screenshots/v05-account-login.png)

![EasyTex 注册页（邮箱 + 验证码）](screenshots/v05-account-register.png)

![EasyTex 找回密码页（邮箱验证码）](screenshots/v05-account-reset.png)

## 1. 用户怎么用

1. 启动安装版 EasyTex（V0.5.1+），未登录时先看到登录页；登录页底部有“忘记密码？通过邮箱验证码重置”。
2. **注册**：点“注册”，填写用户名（3–32 位字母/数字/下划线/连字符/中文）、可选昵称、**邮箱**、**邮箱验证码**、密码与确认密码。
   - 点“发送验证码”，系统向该邮箱发送 6 位验证码邮件（10 分钟内有效）。收到后填入 6 位数字再提交。
   - 发送按钮有 60 秒冷却（显示“X 秒后重发”）；同一邮箱每小时最多 5 次、同一 IP 每小时最多 15 次。
   - 密码需 8–72 位、同时含字母和数字、不能含空格或用户名。
3. **找回密码**：登录页点“忘记密码？通过邮箱验证码重置” → 输入注册邮箱 → 发送验证码 → 输入验证码 + 新密码 → 重置成功后回到登录页，用新密码登录。
   - 为防邮箱枚举，“找回密码”对未注册邮箱也返回“如果该邮箱已注册，验证码已发送…”，但不会真的发信。
   - 重置成功后该账号所有已登录设备会被注销；验证码最多输错 5 次，需重新获取。
4. 登录后右上角用户菜单显示昵称、`@用户名`、“修改密码”“退出登录”。修改密码（已知当前密码）不需要邮箱验证码；其他设备的登录会话会被注销，当前设备保持登录。
5. 登录状态保存在本机 30 天，退出即清除；桌面端每次启动/刷新会向账号服务器校验会话。

## 2. 架构

~~~text
Electron renderer (http://127.0.0.1:43880, sandboxed)
  AccountGate / AuthScreen (登录 / 注册 / 找回密码) / ChangePasswordModal / MenuBar
  useAccountStore + services/accountClient.ts
        │ same-origin /api/account/*  (X-EasyTex-Token + Origin check)
        ▼
EasyTex local service (127.0.0.1, per-user dataDir)
  server/account/localRoutes.ts  AccountProxy
  - remote session token ONLY in <dataDir>/account/session.json (0600)
  - never returns the remote token to the renderer
        │ HTTPS /eastex-api/api/account/*
        ▼
nginx (nucrobot.online, existing Let's Encrypt cert)
  location /eastex-api/ → http://127.0.0.1:4188/
        ▼
eastex-account (pm2, Node 20, 127.0.0.1:4188, bundled nodemailer)
  /var/www/eastex-account/server.mjs
  data:  /var/www/eastex-account/data/accounts.json  (0600)
  email: /var/www/eastex-account/email.config.json   (0600; QQ SMTP 授权码)
        │ SMTP over TLS (smtp.qq.com:465)
        ▼
207947249@qq.com → 收件人邮箱
~~~

### 2.1 登录门禁开关

| 场景 | 行为 |
| --- | --- |
| 打包后的桌面端（`app.isPackaged`） | **始终要求登录**；默认连接 `https://nucrobot.online/eastex-api` |
| 浏览器预览 / dev / 现有自动化 E2E | 默认**不启用**门禁（`/api/account/status` 返回 `required:false`，不访问远程） |
| 调试/E2E 启用门禁 | 设置 `EASYTEX_REQUIRE_LOGIN=1`、`EASYTEX_ACCOUNT_API_BASE=http://127.0.0.1:<port>` 后启动 preview/dev/desktop |
| 打包版 QA 隔离 | 支持 `EASYTEX_USER_DATA_DIR`（隔离 userData）、`EASYTEX_DESKTOP_WEB_PORT`（避免与已安装版 43880 冲突）、`EASYTEX_ACCOUNT_API_BASE`（指向测试账号服务） |

## 3. 远程账号服务（服务器）

部署位置：`/var/www/eastex-account/`

| 文件 | 说明 |
| --- | --- |
| `server.mjs` | 账号服务（`server/account/remoteEntry.ts` 用 esbuild 打包；含 nodemailer；~460 KB） |
| `admin.mjs` | 离线账号管理 CLI（`server/account/adminCli.ts`） |
| `data/accounts.json` | 账号、会话哈希、邮箱验证码哈希（0600，目录 0700） |
| `email.config.json` | QQ SMTP 配置与授权码（0600；不存在则 `emailConfigured:false`） |

服务启动（pm2；当前服务器已 `pm2 save`）：

~~~bash
cd /var/www/eastex-account
PORT=4188 HOST=127.0.0.1 DATA_FILE=/var/www/eastex-account/data/accounts.json \
EASYTEX_ACCOUNT_TRUST_PROXY=1 NODE_ENV=production \
pm2 start /var/www/eastex-account/server.mjs --name eastex-account --cwd /var/www/eastex-account --max-memory-restart 200M --time
pm2 save
~~~

Bundle 构建命令（仓库根目录，需要 `createRequire` banner 以支持 nodemailer 的 CJS 依赖）：

~~~bash
npx esbuild server/account/remoteEntry.ts --bundle --platform=node --format=esm --target=node20 \
  --outfile=shots/account-deploy/server.mjs \
  --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
npx esbuild server/account/adminCli.ts --bundle --platform=node --format=esm --target=node20 \
  --outfile=shots/account-deploy/admin.mjs \
  --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
~~~

nginx（`/etc/nginx/sites-available/nucrobot`，443 server 块内、`location /api/` 之前；2026-12-20 已添加并生效）：

~~~nginx
location /eastex-api/ {
    proxy_pass http://127.0.0.1:4188/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    client_max_body_size 32k;
    proxy_connect_timeout 5s;
    proxy_read_timeout 20s;
}
~~~

- 4188 只监听 127.0.0.1；公网只通过现有 443 HTTPS 暴露 `/eastex-api/`；HTTP 301 → HTTPS。
- 不影响原 `nucrobot.online` 站点、`/api/`（4174）与 `/yjl-cloud/api/`（8766）。
- 备份：`/root/nucrobot-fix-backups/nginx-nucrobot-*.conf`、`pm2-dump-*.json`；账号数据每日 04:27 cron 备份到 `/root/eastex-account-backups/accounts-YYYYMMDD.tar.gz`（保留最近 15 份），部署/清理时有单独备份。
- 回滚：`pm2 delete eastex-account`；恢复 nginx 配置后 `nginx -t && systemctl reload nginx`；数据从备份恢复。

### 3.1 邮箱发信配置（QQ 邮箱 SMTP）

1. 用 `207947249@qq.com` 登录 QQ 邮箱 → 设置 → 账号 → POP3/IMAP/SMTP 服务 → 开启“POP3/IMAP/SMTP 服务” → 按提示验证后生成 **16 位授权码**（不是 QQ 登录密码）。
2. 在服务器创建 `/var/www/eastex-account/email.config.json`（`chmod 600`，属主 root）：

~~~json
{
  "host": "smtp.qq.com",
  "port": 465,
  "secure": true,
  "user": "207947249@qq.com",
  "pass": "<QQ 邮箱 SMTP 授权码>",
  "from": "EasyTex <207947249@qq.com>"
}
~~~

3. `pm2 restart eastex-account`；`curl https://nucrobot.online/eastex-api/api/health` 应返回 `"emailConfigured":true`。
4. 也可用环境变量（优先级：outbox > env > 配置文件）：`EASYTEX_ACCOUNT_SMTP_HOST`（默认 smtp.qq.com）、`EASYTEX_ACCOUNT_SMTP_PORT`（默认 465）、`EASYTEX_ACCOUNT_SMTP_SECURE`、`EASYTEX_ACCOUNT_SMTP_USER`、`EASYTEX_ACCOUNT_SMTP_PASS`、`EASYTEX_ACCOUNT_SMTP_FROM`。
5. E2E/本地测试可用 `EASYTEX_ACCOUNT_EMAIL_OUTBOX=<file>`：不连 SMTP，把邮件 JSON 追加到文件，供测试读取 6 位验证码；**生产环境不要设置**。
6. 发信失败（SMTP 拒绝、超时）会返回 502 `email-send-failed`，该验证码作废并可立即重试；不会假装发送成功（除非“找回密码”的未知邮箱，按防枚举策略统一返回 generic 成功且不发信）。

### 3.2 其他可选环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `4188` / `127.0.0.1` | 监听地址 |
| `DATA_FILE` | `/var/www/eastex-account/data/accounts.json` | 账号数据文件 |
| `EASYTEX_ACCOUNT_INVITE_CODE` | 未设置（开放注册） | 设置后注册必须填写邀请码，建议私有发放时启用 |
| `EASYTEX_ACCOUNT_EMAIL_VERIFICATION_REQUIRED` | `1` | 设为 `0` 可临时退回旧的无邮箱注册（应急开关，不建议长期） |
| `EASYTEX_ACCOUNT_EMAIL_CODE_TTL_SECONDS` | `600` | 验证码有效期 |
| `EASYTEX_ACCOUNT_EMAIL_CODE_COOLDOWN_SECONDS` | `60` | 同一邮箱重发冷却 |
| `EASYTEX_ACCOUNT_EMAIL_CONFIG` | `/var/www/eastex-account/email.config.json` | SMTP 配置文件路径 |

### 3.3 账号管理 CLI（服务器 SSH，离线操作）

修改数据前先 `pm2 stop eastex-account`，完成后 `pm2 start eastex-account`；`list` 只读。

~~~bash
cd /var/www/eastex-account
export DATA_FILE=/var/www/eastex-account/data/accounts.json
node admin.mjs list
NEW_PASSWORD='NewPass2026' node admin.mjs reset-password <username>
node admin.mjs disable <username>
node admin.mjs enable <username>
node admin.mjs delete <username>
~~~

- 重置密码会撤销该账号全部会话并清理其验证码；禁用会撤销会话；删除会同时清理验证码。
- 用户已可自助“邮箱验证码找回密码”；CLI 供管理员兜底（如邮箱停用/收不到信）。

## 4. 接口

公网基址：`https://nucrobot.online/eastex-api`；本地代理基址：同源 `/api/account/*`（都要本地会话 token + Origin 检查）。

| 远程接口 | 本地代理 | 说明 |
| --- | --- | --- |
| `GET /api/health` | — | 健康检查（含 `emailConfigured`、版本 `1.1.0`） |
| `GET /api/account/config` | `GET /api/account/status`（内嵌） | `inviteRequired`、`emailRequired`、`emailConfigured`、长度/冷却/TTL |
| `POST /api/account/email-code` | 同路径 | `{email, purpose:'register'\|'reset'}` → 200 `{ok, expiresInSeconds, cooldownSeconds, message}`；限流 429 / 未配置 503 / 发信失败 502 |
| `POST /api/account/register` | 同路径 | 新增 `email` + `emailCode`；校验验证码后创建账号并自动登录 → 201 `{token, expiresAt, profile}`（本地代理只返回 profile/expiresAt，并保存 token） |
| `POST /api/account/login` | 同路径 | `{username,password}` → 200（用户名大小写不敏感） |
| `GET /api/account/me` | `GET /api/account/status` | Bearer token → `{profile, expiresAt}`；profile 含 `email` |
| `POST /api/account/logout` | 同路径 | 注销当前 token；本地总是清 session 文件 |
| `POST /api/account/password` | 同路径 | 已登录用户改密码：`{currentPassword,newPassword}`；保留当前会话，注销其他会话 |
| `POST /api/account/password/reset` | 同路径 | 未登录找回密码：`{email, code, newPassword}` → 200 `{ok:true}`；撤销该账号全部会话；不自动登录 |
| — | `GET /api/account/status` | 本地门禁状态 `{required, authenticated, apiBase, profile?, unreachable?, inviteRequired?, emailCodeRequired?, emailConfigured?}`；永不返回远程 token |

错误：`{error:{code,message, retryAfterSeconds?}}`。新增 code：`invalid-email`、`invalid-email-code`、`email-code-required`、`email-taken`、`email-not-configured`、`email-send-failed`。

## 5. 安全模型

- **密码**：scrypt（N=16384, r=8, p=1, 64 字节，16 字节随机盐）；不存明文、不进日志/响应。
- **会话**：256-bit 随机 bearer token，服务器只存 SHA-256；30 天过期；每账号最多 12 会话；退出/改密/重置密码/禁用会撤销。
- **邮箱验证码**：
  - 6 位数字（`crypto.randomInt`），10 分钟有效，一次性；只存 scrypt 哈希（与密码同样的哈希格式），数据文件里没有明文验证码；
  - 同一邮箱+用途重发会作废旧验证码；验证成功即标记 `consumedAt`；
  - 最多连续输错 5 次，超限作废需重新获取；未通过验证的注册/重置不会创建账号或改密码；
  - 同邮箱 60 秒冷却、每小时最多 5 次；同 IP 每小时最多 15 次（内存限流）；对未知邮箱的找回请求统一返回 generic 成功且不发送；
  - 邮箱在账号记录里唯一（大小写不敏感）；注册时该邮箱已存在会返回 `email-taken`（注册场景允许）；
  - 改密码/重置密码要求新密码不得与旧密码相同；重置前先校验密码策略，不合法不消耗验证码。
- **邮件**：通过 QQ 邮箱 SMTP over TLS（465）发送；授权码只在服务器 0600 配置文件/环境变量中；日志只记录掩码邮箱（如 `20***@qq.com`）与用途，不记录验证码、密码或授权码；邮件正文包含验证码、有效期与“非本人操作请忽略”提示。
- **本地 token**：只存 `<dataDir>/account/session.json`（0600），不进 localStorage/sessionStorage/cookie/DOM；退出时删除。
- **请求硬化**：JSON 上限 16 KB（本地代理 24 KB，nginx 32 KB）；`Cache-Control: no-store`、nosniff、no-referrer、X-Frame-Options；无 CORS 允许头；HTTPS + HSTS；4188 仅回环监听。
- **限流**：登录失败 IP+用户名 8 次/10 分钟、IP 30 次/10 分钟；注册 IP 8 次/小时、全站 200 次/24 小时；验证码见上；内存计数（pm2 单实例、重启清零）。
- **管理员操作**：SSH + 离线 CLI；重置/禁用/删除会撤销会话并清理验证码。

## 6. 开发与验证

### 6.1 代码位置

| 位置 | 说明 |
| --- | --- |
| `shared/accountContracts.ts` | 共享类型、用户名/密码/**邮箱**/验证码校验、错误码、初始头像 |
| `server/account/remoteServer.ts` | 远程账号服务：账号、会话、验证码（哈希、过期、尝试次数、限流）、发信流程、全部 HTTP 路由 |
| `server/account/emailSender.ts` | 邮件发送：nodemailer SMTP（QQ/163）、outbox 测试发送器、配置解析、邮件模板 |
| `server/account/remoteEntry.ts` | 独立入口：env/file 配置 → startAccountServer |
| `server/account/adminCli.ts` | 账号管理 CLI |
| `server/account/localRoutes.ts` | 本地代理：session 文件、status/config、email-code/password-reset 转发 |
| `server/app.ts` | `LocalServiceOptions.account`、`/api/account/*` 路由与 env 回退 |
| `desktop/main.ts` | 打包桌面端账号门禁 + QA 隔离钩子（`EASYTEX_USER_DATA_DIR`、`EASYTEX_DESKTOP_WEB_PORT`） |
| `src/services/accountClient.ts`、`src/store/useAccountStore.ts` | 渲染进程账号请求与状态（含 email-code、reset） |
| `src/components/account/{AccountGate,AuthScreen,ChangePasswordModal}.tsx` | 登录/注册/邮箱找回密码门禁、修改密码弹窗 |
| `src/components/layout/MenuBar.tsx` | 用户菜单：真实账号、修改密码、退出登录 |
| `src/i18n/modules/account.ts` | 中英文账号文案（含邮箱验证码/找回密码） |
| `tests/account.test.ts` | **17 项**：原账号/代理/CLI 11 项 + 邮箱验证码 6 项（注册校验、重发冷却/作废旧码、重置尝试次数/会话撤销/未知邮箱、未配置/发信失败重试、重启持久化、本地代理 email+reset 链路） |
| `scripts/e2e-account.mjs` | **14 项** Playwright E2E：真实隔离栈 + 独立账号服务 + outbox 邮件，覆盖门禁、语言、注册验证码/冷却、注册、token 卫生、刷新保持、修改密码、退出、旧密码拒绝、**邮箱找回密码**、重复注册、DB 哈希、隔离校验 |

### 6.2 运行

~~~bash
npx vitest run tests/account.test.ts      # 17 tests
npm run build && npm run test:e2e:account  # 14 checks (outbox email, isolated stack)
# 本地手动（无 SMTP，用 outbox）:
$env:EASYTEX_ACCOUNT_EMAIL_OUTBOX='B:\tmp\outbox.jsonl'
$env:PORT='4188'; $env:DATA_FILE='B:\tmp\accounts.json'
node --import tsx server/account/remoteEntry.ts
~~~

### 6.3 实测记录（2026-12-20）

- `tests/account.test.ts`：**17 / 17 通过**。
- `npm run test:e2e:account`：**14 / 14 通过**（27.9s；隔离 PASS：临时数据清理、端口释放、仓库 `.eastex` 不变）；截图见 `shots/account/`。
- 线上部署（2026-12-20 09:28）：健康检查 200；注册/登录/me/logout、重复注册 409、错误密码 401、无 CORS 头、HSTS、HTTP→HTTPS 301、仅 127.0.0.1:4188 监听；原 nucrobot 首页与 `/api/notes` 200；QA 账号已清理。**（当时为无邮箱版本 1.0.0）**
- **真实 QQ SMTP 线上验证通过（2026-12-20 10:02–10:05）**：`email.config.json`（0600）配置 `207947249@qq.com` 授权码后，`emailConfigured:true`、`emailRequired:true`。`POST /api/account/email-code` 200 → QQ 邮箱约 3 秒收到“EasyTex 注册验证码”（IMAP 读取确认）。
- **安装版 0.5.1 实机全链路（真实 QQ SMTP + 真实邮箱验证码）**：先发注册验证码 → 在安装版 0.5.1 注册页填入邮箱与验证码 → 注册成功（`emailqa_v7db0z` / Email QA）→ 刷新保持登录 → 退出 → 登录页“忘记密码”→ 输入邮箱并点“发送验证码”→ QQ 邮箱收到“EasyTex 找回密码验证码”→ 输入验证码+新密码 → 重置成功 → 用新密码登录 → 退出；全程 0 个非预期 console 错误。
- 安装/升级状态：0.5.0 窗口关闭 → 卸载退出码 0 → 安装 0.5.1 退出码 0 → 注册表 `EasyTex 0.5.1`；`%APPDATA%\eastex` 在安装前后 **228 个文件、完全一致**（新备份 `B:/tmp/eastex-userdata-backup-20261220020306`）；`local-service` 数据保留。
- 真实 QA 账号 `emailqa_v7db0z` 已用 `admin.mjs delete` 清除并重启服务；账号库回到 0 个账号（可自行用 `207947249@qq.com` 注册）；线上 health 返回 `emailConfigured:true`，version 1.1.0；安装版窗口现在停在登录页（已无调试端口）。
- 安装包 SHA-256：`6C352F7F0EBA0C490C3C99E9D3BB1614C6AA6FF52785B28398E3F9854E018A62`（166,881,014 字节，FileVersion 0.5.1）。
- 打包版隔离 QA（outbox 发信器，独立 `EASYTEX_USER_DATA_DIR`/端口 43891）：邮箱验证码注册 → 刷新 → 退出 → 找回密码 → 新密码登录 → 退出，通过；与线上真实 SMTP 验收互为补充。
- 安装版 V0.5.1：见 §7 与发布记录。
- 全量 Vitest（上一版基线）：944/945；唯一失败为并行 V0.5 的 CCFDDL provider 测试（与账号无关）。旧 V0.2 E2E 仍受 V0.5 设置弹窗回归影响，与账号系统无关。

## 7. 桌面端发布与重装

- 新版本：**EasyTex 0.5.1**（加入邮箱验证码注册 + 找回密码；0.5.0 的登录/改密/账号菜单与 V0.5 功能保留）。
- 安装包：`desktop-release/account-email-20261220/EasyTex Setup 0.5.1.exe`（SHA-256 见 §6.3）。
- **已执行**：关闭 0.5.0 窗口 → `Uninstall EasyTex.exe /S`（exit 0）→ 安装 `EasyTex Setup 0.5.1.exe /S`（exit 0）→ 注册表 `EasyTex 0.5.1`；用户数据 228 个文件/字节数原样保留。
- 用户数据目录：`%APPDATA%\eastex`（本地服务数据在 `local-service/`，账号会话在 `local-service/account/session.json`）；每次重装前备份到 `B:/tmp/eastex-userdata-backup-*`（本次最新为 `...-20261220020306`）。
- 打包后用 `EASYTEX_USER_DATA_DIR` + `EASYTEX_DESKTOP_WEB_PORT` + `EASYTEX_ACCOUNT_API_BASE` 可在隔离数据/端口上做安装包 QA，不影响已安装版本与用户数据。
- 发信激活：已配置并在线上生效；V0.5.1 登录页/注册页/找回页的邮箱字段与验证码按钮由 `/api/account/status` 驱动。

## 8. 诚实边界与后续可做

- **邮箱送达依赖 QQ 邮箱 SMTP**：个人邮箱有频率限制与进垃圾箱可能；验证码邮件提示“含垃圾箱”。若之后需要更高送达率可换阿里云邮件推送/腾讯云 SES/Resend，接口不变。
- **不保存明文验证码**、不发送短信；无 MFA。
- **账号仅用于门禁**，不做云同步；同一台电脑不同账号共享本地项目数据（本地数据未按账号分区）。
- **没有管理员 Web 后台**：账号管理走 CLI；邀请码走环境变量。
- **无邮件地址修改流程**：注册邮箱绑定后不能自助更改（管理员可删号重建或用 CLI 处理）；如需要“换绑邮箱”需另加验证流程。
- **开放注册**：默认任何知道地址的人都能注册（有 IP/邮箱限流 + 邮箱验证）；私有发放请设置 `EASYTEX_ACCOUNT_INVITE_CODE`。
- **限流单进程内存**：pm2 多实例/重启会清零；当前单实例。
- **账号服务可用性**：启动/刷新需要连接账号服务；不可达时登录页明确提示并可重试；登录后的本地编辑不依赖网络（下次校验会话时需要）。
- 未做专业安全审计；上线前建议启用邀请码、定期备份、给服务器换强密码与 SSH 密钥。
