# 心理韧带 · Back in Play

给受伤运动员的康复心理支持 H5：进入时先选路径——有运动损伤经历 → **心理自评**（AFAQ 运动员害怕回避量表简体中文版 10 题，1–5 分，得 XX / 50），没有损伤经历 → 直接看 **心理科普**；两条路径共用 5 篇可点开的科普小文章、**真实故事**（两段学生视频 `assets/story-1.mp4`、`assets/story-2.mp4`）、**情绪记录**（受伤 / 未受伤两个分支，只存本机），首页有关于心理韧带、用户反馈问卷与参考文献。底部「支持」一页：上面是说说心里话（AI 对话，可切 **豆包 / DeepSeek** 两个真实云端模型，第一人称陪你聊，都带联网搜索，回复下方列参考来源；没配 Key / 未登录 / 连不上时自动退回内置应答演示并说明原因），下面是求助资源。记录只存在本机浏览器；后端只做「登录门（游客 / 注册 / 账号）、匿名用户反馈、管理员后台（人数 + 反馈）、云端对话转发」。

- 线上地址（GitHub Pages）：<https://mtjvmysnk9-tech.github.io/xinli-ligand-app/> ；管理后台 <https://mtjvmysnk9-tech.github.io/xinli-ligand-app/admin.html>
- 线上镜像（Netlify，GitHub Pages 打不开时用）：<https://tiny-rugelach-36c2ab.netlify.app/> ；管理后台 <https://tiny-rugelach-36c2ab.netlify.app/admin.html>

## 结构

| 路径 | 作用 |
| --- | --- |
| `index.html` | 手机端单页：登录门 → 首页两条路径 → 心理自评（AFAQ 10 题 + 结果）/ 心理科普（5 篇）/ 真实故事（访谈视频）/ 情绪记录（双分支）/ 支持（AI 对话 + 求助资源）→ 用户反馈 + 页内管理后台；底栏 首页 / 自评 / 科普 / 故事 / 记录 / 支持 |
| `admin.html` | 电脑端完整管理后台：管理员登录、人数统计、匿名反馈列表、导出 CSV |
| `assets/story-1.mp4`、`assets/story-2.mp4` 等 | 真实故事两段视频与封面：故事一 访谈（叶雨涵 · 艺术体操 · 9 年 · 国家二级运动员，3 分 15 秒）；故事二 第一人称自述（手部骨折，1 分 30 秒） |
| `functions/routes.mjs` | 全部接口逻辑（与存储、HTTP 外壳解耦，只维护这一份） |
| `supabase/xinli-schema.sql` | 建表 SQL：schema `xinli` + 5 张表 + RLS |
| `supabase/xinli-pgdb.mjs` | Postgres 适配器（参数化 SQL） |
| `supabase/xinli-http.mjs` | Supabase 网关路径还原、CORS、统一错误 |
| `supabase/xinli-function.ts` | 生成的单文件函数（粘进 Supabase 函数 `xinli` 的 `index.ts`，勿手改） |
| `supabase/DEPLOY-SUPABASE.md` | 后端部署说明与接口一览 |
| `dev/serve-local.mjs` | 本地端到端预览（静态页 + 真路由 + 内存假引擎） |
| `dev/build-supabase.mjs` | 生成 `supabase/xinli-function.ts` |
| `dev/test-supabase.mjs` | 后端回归测试（真路由 + 真 Postgres 适配器 + 假 SQL 引擎） |
| `dev/pg-engine.mjs` | 假 Postgres 引擎（只给上面两个脚本用） |
| `miniprogram/` | 微信小程序版本（原生框架） |

## 后端部署（Supabase 免费版）

项目 `fqbkcxyojogknhbashng`，独立 schema `xinli`、独立 Edge Function `xinli`；步骤见 `supabase/DEPLOY-SUPABASE.md`（桌面 `心理韧带后端部署/` 有带现成管理员账密 SQL 的操作手册）：

1. 建表：SQL Editor 里跑 `supabase/xinli-schema.sql`
2. 写管理员账号密码：`xinli.settings` 的 `ADMIN_USER` / `ADMIN_PASS` 两行
3. 新建 Edge Function `xinli`（代码文件名 `index.ts`，**Verify JWT 关掉**），粘贴 `supabase/xinli-function.ts`
4. 开通云端对话：`xinli.settings` 写 `DOUBAO_API_KEY`（火山方舟，控制台还要开通豆包 Seed 2.2 turbo 模型 + 应用组件库「豆包搜索 Custom 版」）和 `DEEPSEEK_API_KEY`（platform.deepseek.com），可选 `DOUBAO_MODEL` / `DEEPSEEK_MODEL`；改完下一次请求就生效，不用重新部署函数

接口基址 `https://fqbkcxyojogknhbashng.supabase.co/functions/v1/xinli`。`index.html` / `admin.html` 选基址：任何公网 `http(s)` 域名（GitHub Pages、Netlify 镜像等）用这个接口地址；`localhost` / `127.0.0.1` / 局域网 IP（`192.168.*`、`10.*`、`172.16–31.*`）走本地 `/functions/v1/app`；`file://` 直接双击按离线模式，不弹登录门、反馈不能提交。

## 本地运行

```
deno run --allow-read --allow-net --allow-env dev/serve-local.mjs
```

打开 <http://127.0.0.1:8791/>（管理后台 `/admin.html`）；默认管理员 `admin` / `xinli-local-test-2026`，可用环境变量 `ADMIN_USER` / `ADMIN_PASS` 覆盖。数据只在内存里，重启即清空。想看本地云端对话链路，可再传 `DOUBAO_API_KEY` / `DOUBAO_BASE_URL` / `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL`（指向任意 OpenAI 兼容的模拟上游）。

或直接双击 `index.html`（离线模式，记录存 `localStorage`）。

## 测试与构建

```
deno run --allow-read --allow-env dev/test-supabase.mjs
deno run --allow-read --allow-write dev/build-supabase.mjs
```

改了 `functions/routes.mjs` 或 `supabase/*.mjs` 之后要重新跑 `build-supabase.mjs`，再到 Supabase 控制台 `xinli` 函数里替换代码并 Deploy updates。

## 数据与隐私

- 情绪记录、自评答案、对话内容只存在浏览器 `localStorage`（支持页对话只在当前页面内存里，刷新即清空），不上传；云端对话的消息 + 最近几条上下文只转发给所选模型厂商（豆包 / DeepSeek）生成回复，后端不落库、不打日志。
- 后端只存：访问计数、匿名用户反馈（5 个 1–5 分 + 最有用板块 + 选填建议，不挂账号）、登录门账号（用户名 + PBKDF2 摘要）、会话令牌摘要。
- 管理后台只显示人数数字和匿名反馈：没有用户名列表，看不出哪条反馈是谁提交的。
- 管理员账号密码、两个模型的 API Key 只存在服务端（`xinli.settings`），不在网页源码里、接口永不回传；管理员登录状态 12 小时有效。`/api/chat` 只认已登录令牌（游客 / 账号 / 管理员），每令牌 5 分钟 20 次、整站 300 次。
