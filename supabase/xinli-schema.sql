-- 心里韧带 · Supabase 数据库结构（schema xinli）
-- 用法：Supabase 控制台 → SQL Editor → New query → 整段粘贴 → Run
-- 放在自己项目（fqbkcxyojogknhbashng）的独立 schema xinli 里，不跟同项目的 app.* / rumi.* 表混。
-- 只存「访问计数 + 匿名用户反馈 + 登录门账号 / 会话 + 管理员设置」；情绪记录、自查答案、对话内容不落库。

create schema if not exists xinli;

-- 访问计数：一行 = 一次页面打开（随机行号 + 北京日期 + 服务器时间），不读请求体。
create table if not exists xinli.visits (
  id uuid primary key,
  day text not null,
  created_at timestamptz not null
);
create index if not exists xinli_visits_day_idx on xinli.visits (day);

-- 用户反馈：匿名，不挂账号；只有管理员令牌能读。
create table if not exists xinli.feedback (
  id uuid primary key,
  created_at timestamptz not null,
  helpful integer not null,
  easy integer not null,
  reuse integer not null,
  clear integer,
  recommend integer,
  part text,
  suggestion text not null
);
create index if not exists xinli_feedback_created_idx on xinli.feedback (created_at desc);

-- 注册账号：用户名 + PBKDF2 摘要 + 身份称呼 + 北京日期 + 创建时间（不存手机号 / 邮箱 / 学校）。
create table if not exists xinli.users (
  username text primary key,
  pass text not null,
  label text not null default '',
  day text not null,
  created_at timestamptz not null
);

-- 会话（游客 / 账号）：只存令牌 SHA-256 + 类型 + 日期 + 过期时间，不存用户名。
create table if not exists xinli.sessions (
  token_hash text primary key,
  kind text not null,
  day text not null,
  created_at timestamptz not null,
  expires_at timestamptz not null
);
create index if not exists xinli_sessions_day_idx on xinli.sessions (day);
create index if not exists xinli_sessions_expires_idx on xinli.sessions (expires_at);

-- 管理员账号密码：两行，key 分别是 ADMIN_USER 和 ADMIN_PASS（配法见 DEPLOY-SUPABASE.md 第 2 步）。
-- 没配 = 管理员后台未启用（登录回 503 service_not_configured）。
create table if not exists xinli.settings (
  key text primary key,
  value text not null
);

-- 兜底：这几张表不对 Supabase 自带 REST 接口的匿名 / 登录角色开放；函数走的是直连，不受影响。
alter table xinli.visits enable row level security;
alter table xinli.feedback enable row level security;
alter table xinli.users enable row level security;
alter table xinli.sessions enable row level security;
alter table xinli.settings enable row level security;
