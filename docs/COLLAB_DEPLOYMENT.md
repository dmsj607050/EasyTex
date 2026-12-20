# EasyTex V0.6 协作服务 — 部署、备份与回滚方案（已执行 2026-12-20 14:15）

> **V0.6.1（2026-12-20）**：客户端排版拖动覆盖层修复，已重新打包并覆盖安装；服务端/nginx/数据无改动。

> **执行状态：2026-12-20 14:15–14:19 已按本方案完成部署并做线上 smoke。** 备份：/root/nucrobot-fix-backups/collab-20261220-141546/。当前生产：eastex-account（含 lookup，1.1.0）+ eastex-collab（0.1.0，127.0.0.1:4190，nginx /eastex-collab/ + WSS）+ 原 nucrobot 不变；已安装桌面端 0.6.0（integrated-20261220）。本文以下步骤保留作为操作记录与回滚依据。

## 0. 变更范围

| 变更 | 内容 | 是否影响现有数据 |
| --- | --- | --- |
| 新 pm2 应用 eastex-collab | /var/www/eastex-collab/server.mjs；127.0.0.1:4190；数据 /var/www/eastex-collab/data | 新目录，不触碰账号/原站数据 |
| nginx 新 location /eastex-collab/ | HTTP + WebSocket upgrade → 4190 | 只新增 location；备份原配置 |
| 账号服务小更新 | 增加 GET /api/account/lookup（按用户名添加成员用）；既有接口/数据/邮件配置不变 | 无 schema 迁移；accounts.json 原样 |
| 备份 cron | 每日打包 /var/www/eastex-collab/data | 只新增 cron 行 |
| 桌面端 0.6.0（integrated-20261220/EasyTex Setup 0.6.0.exe，171,054,936 字节；**已安装**） | 顶栏“协作”入口 + CollabWorkspace + 已整合的 Venue 项目日历 | 用户数据目录不变；安装前备份 B:/tmp/eastex-userdata-backup-20261220061444 |

不改动：nucrobot / nucrobot-api / nucrobot 数据、账号数据、email.config.json、原 nginx 其它 location、PM2 现有应用。

## 1. 部署前准备（本地）

1. 运行并保留测试结果：npx vitest run tests/collab.test.ts tests/collab-compile.test.ts 与双浏览器 E2E（见 COLLAB_TEST_REPORT.md）。
2. 构建并校验部署物（本地仓库根目录）：
    npx esbuild server/collab/entry.ts --bundle --platform=node --format=esm --target=node20 --outfile=shots/collab-deploy/server.mjs --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"
    npx esbuild server/account/remoteEntry.ts --bundle --platform=node --format=esm --target=node20 --outfile=shots/account-deploy/server.mjs --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"
    npx esbuild server/account/adminCli.ts --bundle --platform=node --format=esm --target=node20 --outfile=shots/account-deploy/admin.mjs --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);"
   注意：collab 包内 ws 自带 createRequire，banner 必须用别名 __createRequire，否则 ESM 重名报错（已实测）。
3. 记录本地 SHA-256 与大小：eastex-collab/server.mjs ≈468 KB；account/server.mjs ≈461 KB；admin.mjs ≈421 KB。
4. 选择维护窗口（预计 5–10 分钟）；通知在线用户；确认没有正在进行的编译（本地桌面编译不受服务器影响）。

## 2. 线上备份（先做，全部只读拷贝）

登录服务器后（以下用 root SSH；不要把密码写进脚本/文档）：
    TS=$(date +%Y%m%d-%H%M%S)
    BK=/root/nucrobot-fix-backups/collab-$TS
    mkdir -p "$BK"
    cp -a /etc/nginx/sites-available/nucrobot "$BK/nginx-nucrobot.conf"
    cp -a /etc/nginx/nginx.conf "$BK/nginx.conf"
    cp -a /root/.pm2/dump.pm2 "$BK/pm2-dump.json"
    cp -a /var/www/eastex-account/server.mjs "$BK/account-server.mjs"
    cp -a /var/www/eastex-account/admin.mjs "$BK/account-admin.mjs"
    cp -a /var/www/eastex-account/data "$BK/account-data"
    cp -a /var/www/eastex-account/email.config.json "$BK/email.config.json"    # chmod 600，勿外传
    crontab -l > "$BK/crontab.txt" 2>/dev/null || true
    sha256sum /etc/nginx/sites-available/nucrobot "$BK/nginx-nucrobot.conf"
另可整包留档（仅 root 可读）：tar -czf /root/nucrobot-fix-backups/collab-pre-$TS.tar.gz -C /root/nucrobot-fix-backups "collab-$TS" && chmod 600 ...
检查磁盘：df -h /（当前 28G 可用）；确认 pm2 只有 nucrobot / nucrobot-api / eastex-account。

## 3. 部署步骤（按顺序；任何一步失败即回滚，不要继续）

### 3.1 上传部署物
在本地把 shots/collab-deploy/server.mjs、shots/account-deploy/server.mjs、admin.mjs 上传到服务器临时目录：
    /tmp/eastex-collab-deploy/server.mjs
    /tmp/eastex-collab-deploy/account-server.mjs
    /tmp/eastex-collab-deploy/account-admin.mjs
（可用 scp/sftp；保留原文件名避免混淆。）

### 3.2 更新账号服务（向后兼容的小更新：lookup 端点）
    cd /var/www/eastex-account
    cp /tmp/eastex-collab-deploy/account-server.mjs server.mjs.new
    cp /tmp/eastex-collab-deploy/account-admin.mjs admin.mjs.new
    chmod 644 server.mjs.new admin.mjs.new
    mv server.mjs.new server.mjs && mv admin.mjs.new admin.mjs
    pm2 restart eastex-account
    sleep 2
    curl -sS http://127.0.0.1:4188/api/health
    curl -sS https://nucrobot.online/eastex-api/api/health
    curl -sS https://nucrobot.online/eastex-api/api/account/config
验证：health ok/emailConfigured=true、config emailRequired=true；用真实账号登录后 GET /api/account/lookup?username=<自己> 返回 200（若不想创建测试账号可跳过查询，仅验证 health/config）。账号数据文件与邮件配置未动。

### 3.3 新建协作服务
    mkdir -p /var/www/eastex-collab/data
    chmod 700 /var/www/eastex-collab/data
    cp /tmp/eastex-collab-deploy/server.mjs /var/www/eastex-collab/server.mjs
    chmod 644 /var/www/eastex-collab/server.mjs
    cd /var/www/eastex-collab
    PORT=4190 HOST=127.0.0.1 DATA_DIR=/var/www/eastex-collab/data \
    EASYTEX_ACCOUNT_INTERNAL_URL=http://127.0.0.1:4188 \
    EASYTEX_COLLAB_PUBLIC_URL=https://nucrobot.online/eastex-collab \
    NODE_ENV=production \
    pm2 start /var/www/eastex-collab/server.mjs --name eastex-collab --cwd /var/www/eastex-collab --max-memory-restart 300M --time
    sleep 2
    pm2 list | grep -E 'eastex-collab|eastex-account|nucrobot'
    ss -ltnp | grep 4190        # 必须仅 127.0.0.1:4190
    curl -sS http://127.0.0.1:4190/api/health
预期 {"ok":true,"service":"eastex-collab","version":"0.1.0",...,"projects":0}

### 3.4 nginx 反代（含 WebSocket）
1) 若 /etc/nginx/conf.d 尚未有 upgrade map，新增 /etc/nginx/conf.d/eastex-collab-map.conf：
    map $http_upgrade $connection_upgrade {
        default upgrade;
        '' close;
    }
2) 在 /etc/nginx/sites-available/nucrobot 的 443 server 块内、location /eastex-api/ 之前插入：
    location /eastex-collab/ {
        proxy_pass http://127.0.0.1:4190/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 48m;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
3) nginx -t && systemctl reload nginx
4) 验证：
    curl -sS https://nucrobot.online/eastex-collab/api/health
    curl -sS -o /dev/null -w '%{http_code}\n' https://nucrobot.online/
    curl -sS -o /dev/null -w '%{http_code}\n' https://nucrobot.online/api/notes
    curl -sS https://nucrobot.online/eastex-api/api/health
    # WSS 升级验证（需要有效账号 token；可用测试账号或登录后 token 临时 env 变量）
    node 测试：wss://nucrobot.online/eastex-collab/ws/project/<pid>?token=<token> 应 101；无 token 应被拒绝。
5) 确认 4190 未在公网防火墙开放（仅 nginx 访问）。

### 3.5 PM2 持久化与备份 cron
    pm2 save
    # 每日 04:37 备份协作数据（错开现有 04:17/04:27）
    (crontab -l 2>/dev/null; echo '37 4 * * * mkdir -p /root/eastex-collab-backups && tar -czf /root/eastex-collab-backups/collab-$(date +\%Y\%m\%d).tar.gz -C /var/www/eastex-collab data && ls -1t /root/eastex-collab-backups/collab-*.tar.gz | tail -n +15 | xargs -r rm -f') | crontab -
    mkdir -p /root/eastex-collab-backups && tar -czf /root/eastex-collab-backups/collab-initial-$TS.tar.gz -C /var/www/eastex-collab data
注意：协作 data 含 Yjs 文档、blob、版本快照；会随使用增长，需监控磁盘（当前 28G 空闲）。备份包含全部项目内容，权限保持 root 600。

### 3.6 客户端（已执行，0.6.0 已安装）
- 已执行（2026-12-20 14:14–14:19）：备份 %APPDATA%\eastex（B:/tmp/eastex-userdata-backup-20261220061444，231 文件）→ 卸载 0.5.1 /S（exit 0）→ 安装 integrated-20261220/EasyTex Setup 0.6.0.exe /S（exit 0）→ 注册表 EasyTex 0.6.0 → 启动登录 → 打开“协作”入口 → 登录 QA → 看到线上 Live Collab Smoke 项目 → 打开 main.tex → 退出 → 关闭。**打包版 0.6.0 已实际连生产协作服务验证通过**。
- 安装包 SHA-256：CB7395354D2A351782DB463766140596901823107A3E22C1101C1CD616918DA3（171,054,936 字节，FileVersion 0.6.0；含 Venue 项目日历整合）。
- 0.5.1 客户端可继续使用账号/本地功能，不受新服务影响（但看不到协作入口）。
- 回滚客户端：卸载 0.6.0，重装已保存的 0.5.1 安装包（desktop-release/account-email-20261220/EasyTex Setup 0.5.1.exe）。

## 4. 已执行的线上验证（2026-12-20 14:15–14:19）

- 备份 /root/nucrobot-fix-backups/collab-20261220-141546/（nginx、pm2 dump、account server/admin/data/email config、crontab；0700）。
- pm2：eastex-collab (id 13) + eastex-account (id 12) + nucrobot (id 10) + nucrobot-api (id 4) 全部 online；pm2 save；4190 仅 127.0.0.1。
- nginx：/eastex-collab/ + map /etc/nginx/conf.d/eastex-collab-map.conf；nginx -t 成功并 reload；HTTP→HTTPS 沿用。
- 公网 health：eastex-collab version 0.1.0 → 200；eastex-account health emailConfigured true；/api/account/config emailRequired true；站点首页 200、/api/notes 200。
- 真实账号 smoke（一次性 QA qa_collab_vgg8sj，用用户 QQ 邮箱收验证码注册）：注册 201 → account lookup 200 → collab /api/projects 未授权 401 → 创建项目 201（3 文件）→ 项目 WSS hello online=1 → Yjs WSS 写入 marker → REST 文件文本包含 marker → 无效 token WSS 401 → ok=true。
- 安装版 0.6.0（CDP）真实登录该 QA → 协作工作台加载线上项目列表 → 打开 Live Collab Smoke → 打开 main.tex（Monaco）→ 无 console 错误；随后退出登录。
- 清理：QA 账号 admin delete（accounts 0）、eastex-collab data 清空（projects 0）、health 正常；测试账号/项目未残留。备份保留在 /root/nucrobot-fix-backups/ 与 /root/eastex-collab-backups/。
- 备份 cron 04:37 已添加；初始 tar collab-initial-20261220-141546.tar.gz。

## 5. 部署后验证清单

- [ ] pm2: eastex-collab online（单实例），eastex-account online，nucrobot/nucrobot-api online
- [ ] ss: 4190 仅 127.0.0.1；4188 仅 loopback；没有新增公网端口
- [ ] HTTPS: /eastex-collab/api/health 200；/eastex-api/api/health emailConfigured true；站点首页与 /api/notes 200
- [ ] WSS: 合法 token 项目 WS 101；无 token 401；非成员 403；viewer 写入被拒
- [ ] 两个测试账号：建项目/加成员/编辑保存/重启 collab 后文本仍在/评论/版本恢复/共享编译（真实 PDF）
- [ ] 错误排查：pm2 logs eastex-collab --lines 50；nginx -T | grep eastex-collab；curl 诊断
- [ ] 审计：/var/www/eastex-collab/data/db.json 权限 600；data 目录 700；email.config.json 未打印
- [ ] 测试数据清理（可选，首次部署数据为空时可整目录恢复）：pm2 stop eastex-collab；备份 data 后删除测试 project / 其 blobs、ydocs；pm2 start。不要动 eastex-account 数据。

## 6. 回滚步骤（任一失败立即执行）

### 6.1 快速回滚（保留新目录，停用协作）
    pm2 delete eastex-collab || true
    cp -a /root/nucrobot-fix-backups/collab-$TS/nginx-nucrobot.conf /etc/nginx/sites-available/nucrobot
    rm -f /etc/nginx/conf.d/eastex-collab-map.conf        # 若由本次新增
    nginx -t && systemctl reload nginx
    # 如需回滚账号服务代码：
    cp -a /root/nucrobot-fix-backups/collab-$TS/account-server.mjs /var/www/eastex-account/server.mjs
    cp -a /root/nucrobot-fix-backups/collab-$TS/account-admin.mjs /var/www/eastex-account/admin.mjs
    pm2 restart eastex-account
    pm2 save
    curl -sS https://nucrobot.online/eastex-api/api/health
    curl -sS -o /dev/null -w '%{http_code}\n' https://nucrobot.online/
    # 回滚 cron 行：crontab -l | grep -v eastex-collab-backups | crontab -
- 账号数据未迁移，无需恢复 accounts.json（除非另有误操作；则停服后用备份还原）。
- 协作数据在 /var/www/eastex-collab/data，回滚可整体移走保留：mv /var/www/eastex-collab /var/www/eastex-collab.rollback-$TS。
- 客户端：0.5.1 安装包可回装；%APPDATA%\eastex 未改。
- 若 nginx -t 失败：立即 cp 回备份的 nginx-nucrobot.conf 与 nginx.conf 再 systemctl reload nginx。

### 6.2 完全回滚
在 5.1 基础上删除 /var/www/eastex-collab 与 /root/eastex-collab-backups 新增备份（先确认无保留需求）；移除 cron 行；恢复 pm2 dump 到备份（如需：pm2 resurrect 覆盖当前进程表有风险，建议仅手动恢复被改动的两个应用）。
不要回滚/重启 nucrobot 与 nucrobot-api；本次不修改它们。

## 7. 数据迁移与归属

- 账号数据：不变（accounts.json schema 未变）；新增 lookup 只读查询，不写账号库。
- 协作数据：首次部署从空 data 开始，无需迁移。
- 本地单用户项目：不自动上传；用户在协作工作台用“导入本地项目文本”（POST /api/projects/:pid/import）把当前本地项目 documents 复制进协作项目；原项目保留。二进制资源需手动上传。此操作需 editor/owner 权限。
- 如果不部署：现有 0.5.1 完全不受影响；新增源码/文档在仓库工作区。

## 8. 风险与后续

- 目前只有隔离环境验证，没有在生产 nginx/HTTPS/WSS 上验证；上线需按 §3.6 做 smoke。
- 多人编译依赖发起者本机 TeX；若所有成员都没装 TeX，无法编译。
- 无外置 DB/Redis、单实例 JSON 存储；仅建议小规模可信实验室。
- 完整双浏览器 E2E 与 UI 验收结果见 COLLAB_TEST_REPORT.md；若某项未通过，先修复再部署。
- 部署需要维护窗口和负责人批准；本次未执行任何生产改动。
