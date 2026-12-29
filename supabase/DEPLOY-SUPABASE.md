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

```sql
-- 第 2 步模板（把两个占位换成自己的值；引号保留）
insert into xinli.settings (key, value) values
  ('ADMIN_USER', '你的管理员用户名'),
  ('ADMIN_PASS', '你的管理员密码')
on conflict (key) do update set value = excluded.value;
```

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
| POST `/api/admin/login` | `admin.html` 的管理员登录 |
| GET `/api/admin/stats`、GET `/api/admin/feedback` | 仅管理员令牌：人数统计（只有数字）/ 匿名反馈列表（最新 200 条） |

前端（`index.html`、`admin.html`）按域名选基址：`localhost/127.0.0.1` 走本地 `/functions/v1/app`（`dev/serve-local.mjs`），`mtjvmysnk9-tech.github.io` 与 `*.qoder.zone` 走上面的 Supabase 地址，其它域名 / `file://` 视为离线（不显示登录门，反馈不能提交，状态如实说明）。
