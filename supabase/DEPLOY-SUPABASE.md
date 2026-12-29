# 心里韧带 · Supabase 后端部署（仓库内说明）

线上页面在 GitHub Pages（无平台角标）：<https://mtjvmysnk9-tech.github.io/xinli-ligand-app/>（管理后台 `admin.html` 同目录）。
接口 + 数据库在 Supabase 项目 `fqbkcxyojogknhbashng` 的独立 schema `xinli`、独立函数 `xinli` 里，和同项目的 `app`（行为天平）、`rumi`（反刍打断）互不影响。

一步步的操作手册（含现成的管理员账号密码 SQL）见桌面 `心理韧带后端部署/DEPLOY-SUPABASE.md`，本文件只给仓库内的对应关系：

| 步骤 | 做什么 | 仓库里的文件 |
| --- | --- | --- |
| 1 | 建 schema `xinli` + 5 张表 + RLS | `supabase/xinli-schema.sql` → SQL Editor 整段 Run |
| 2 | 写管理员账号密码（`xinli.settings` 的 `ADMIN_USER` / `ADMIN_PASS` 两行） | 模板见下；生成好的那份只在桌面 `心理韧带后端部署/第2步-管理员账号密码.sql`，不进仓库、不进聊天 |
| 3 | 新建 Edge Function `xinli`，代码文件名 `index.ts`，**Verify JWT 关掉** | `supabase/xinli-function.ts`（由 `dev/build-supabase.mjs` 生成，勿手改） |
| 4 | 验证 `…/functions/v1/xinli/api/health` 与 `…/api/visits` | — |
| 5 | 开通沟通支持云端对话：`xinli.settings` 写 `DOUBAO_API_KEY` / `DEEPSEEK_API_KEY`（及可选 `DOUBAO_MODEL` / `DEEPSEEK_MODEL`） | 模板见下；Key 只在桌面 `心理韧带后端部署/第5步-聊天模型密钥.sql` 里填，不进仓库、不进聊天 |

```sql
-- 第 2 步模板（把两个占位换成自己的值；引号保留）
insert into xinli.settings (key, value) values
  ('ADMIN_USER', '你的管理员用户名'),
  ('ADMIN_PASS', '你的管理员密码')
on conflict (key) do update set value = excluded.value;

-- 第 5 步模板（两个 Key 分别来自 platform.deepseek.com 与 console.volcengine.com/ark；引号保留；留空 = 那个模型走内置演示）
insert into xinli.settings (key, value) values
  ('DOUBAO_API_KEY', ''),
  ('DEEPSEEK_API_KEY', ''),
  ('DOUBAO_MODEL', 'doubao-seed-2-2-turbo-261215'),
  ('DEEPSEEK_MODEL', 'deepseek-flash')
on conflict (key) do update set value = excluded.value;
```

沟通支持直接用模型厂商的官方接口：豆包 = 火山方舟 Chat Completions（`https://ark.cn-beijing.volces.com/api/v3/chat/completions`，`web_search_options: {}` 走豆包搜索 Custom 版）；DeepSeek = `https://api.deepseek.com/chat/completions`（`tools: deepseek_web_search + deepseek_read_url`，`thinking: disabled`，`safety_check: high`，并带 `latest_reminder` 让搜索知道当天日期）。可选 `DOUBAO_BASE_URL` / `DEEPSEEK_BASE_URL` 覆盖接口地址（本地测试用）。Key 与模型名每次请求现读 `xinli.settings`（缺省才看环境变量），改完下一次请求就生效，不用重新部署函数。

改了 `functions/routes.mjs` 或 `supabase/xinli-http.mjs` / `supabase/xinli-pgdb.mjs` 之后：
`deno run --allow-read --allow-write dev/build-supabase.mjs` 重新生成 `supabase/xinli-function.ts`，再在 Supabase 控制台 `xinli` 函数里全选替换并 Deploy updates。

## 接口一览（函数基址 `https://fqbkcxyojogknhbashng.supabase.co/functions/v1/xinli`）

| 方法 路径 | 说明 |
| --- | --- |
| GET `/api/health` | 健康检查：`{ok, service:"xinli-ligand", retention_days:90}` |
| POST `/api/visit`、GET `/api/visits` | 页面打开计数（不读请求体） |
| POST `/api/feedback` | 匿名用户反馈：`helpful/easy/reuse` 必填 1–5，`clear/recommend` 选填 1–5 或 null，`part` 白名单，`suggestion` ≤ 500 字 |
| POST `/api/auth/guest` | 游客令牌（存入 `sessions`，只存 SHA-256） |
| POST `/api/auth/register` | 注册：用户名 2–20 位中文/字母/数字/下划线，密码 6–64 位，`role_label` 家长/老师/教练/其它 |
| POST `/api/auth/login` | 普通账号登录；账号等于 `ADMIN_USER` 且密码等于 `ADMIN_PASS` 时发管理员令牌（状态在 `v1.<exp>.<hmac>` 里，12 小时，不落库） |
| POST `/api/auth/logout`、GET `/api/session` | 退出（删会话行）/ 校验令牌换身份 |
| GET `/api/chat/status` | 只回两个模型「配没配、用哪个模型」：`{ok, providers:{doubao:{configured,model}, deepseek:{configured,model}}}`，永不回 Key；无需登录 |
| POST `/api/chat` | 沟通支持云端对话（必须带会话令牌：游客 / 账号 / 管理员都行；每令牌 5 分钟 20 次、整站 300 次）：`{provider:"doubao"|"deepseek", role:"parent"|"teacher"|"coach", messages:[{role:"user"|"assistant", content}]}`（1–20 条、单条 ≤1000 字、合计 ≤8000 字、最后一条必须是 user），只转发最近对话、**不落库不打日志**；回 `{ok, provider, model, reply, sources:[{title,url}], searched}`；未配 Key → 503 `chat_not_configured`，上游失败 → 502 `chat_upstream_error` + `reason`（auth/balance/rate_limit/bad_request/network/empty/upstream），超时 45 秒 → 504 `chat_timeout` |
| POST `/api/admin/login` | `admin.html` 的管理员登录 |
| GET `/api/admin/stats`、GET `/api/admin/feedback` | 仅管理员令牌：人数统计（只有数字）/ 匿名反馈列表（最新 200 条） |

前端（`index.html`、`admin.html`）按域名选基址：任何公网 `http(s)` 域名（GitHub Pages、Netlify 镜像等）走上面的 Supabase 地址；`localhost/127.0.0.1/局域网 IP` 走本地 `/functions/v1/app`（`dev/serve-local.mjs`）；`file://` 直接双击按离线模式（不弹登录门，反馈不能提交，沟通支持用内置演示）。
