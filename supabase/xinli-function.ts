// @ts-nocheck
// 心里韧带 · Supabase Edge Function（单文件；函数名 xinli，代码文件名 index.ts）
// 由 deno run --allow-read --allow-write dev/build-supabase.mjs 生成，请勿手改；
// 改动请回到 functions/routes.mjs 或 supabase/*.mjs 后重新生成。

import postgres from 'npm:postgres@3.4.5';

// Supabase 版的 HTTP 外壳：网关路径还原、CORS、错误类型。生成单文件函数时内联进 xinli-function.ts。
// 网页在 GitHub Pages（跨域），所以每个响应都带 CORS 头；不带 Cookie，鉴权只靠 Authorization 令牌。

const PREFIX = '/functions/v1/app';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-max-age': '86400',
};

class BackendError extends Error {
  constructor(code, status) {
    super(code);
    this.name = 'BackendError';
    this.code = code;
    this.status = status;
  }
}

// Supabase 网关可能把路径改写成 /functions/v1/xinli/x、/xinli/x 或只剩 /x；
// routes.mjs 只认 /functions/v1/app/... 这一种，先还原子路径再拼回去。
function subPathOf(pathname) {
  const prefixes = ['/functions/v1/app', '/functions/v1/xinli', '/app', '/xinli', '/v1/app', '/v1/xinli'];
  for (const prefix of prefixes) {
    if (pathname === prefix) return '/';
    if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  }
  return pathname;
}

function prepareRequest(request) {
  const url = new URL(request.url);
  const target = `${PREFIX}${subPathOf(url.pathname)}${url.search}`;
  return new Request(new URL(target, url), request);
}

function withCors(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function preflight() {
  return new Response(null, { status: 204, headers: CORS });
}

function jsonError(code, status) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

// 一次请求的完整外壳：OPTIONS 预检 → 路径还原 → routes 处理 → 统一加 CORS；BackendError 折成 { error } JSON。
async function serveApplication(request, handle) {
  if (request.method === 'OPTIONS') return preflight();
  try {
    return withCors(await handle({ request: prepareRequest(request) }));
  } catch (error) {
    if (error instanceof BackendError) return jsonError(error.code, error.status);
    console.error('[xinli] unexpected error:', error);
    return jsonError('server_error', 500);
  }
}

// Supabase Postgres 适配器：把 routes.mjs 用到的查询接口翻译成参数化 SQL。
// 只在 Supabase 单文件函数里使用；语义与 dev/local-db.mjs 的假数据库一致：
//   成功 { data, count? } / 失败 { data: null, error: { code, status } }。
// 表全部建在独立 schema "xinli" 里，不跟同项目的 app.* / rumi.* 表混。

const SCHEMA = 'xinli';
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TABLES = new Set(['visits', 'users', 'sessions', 'feedback', 'settings']);

function ident(name) {
  if (typeof name !== 'string' || !IDENT.test(name)) throw new Error('invalid identifier');
  return `"${name}"`;
}

function projection(cols) {
  if (!cols || cols === '*') return '*';
  return cols.split(',').map((part) => ident(part.trim())).join(', ');
}

function normalizeRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = value instanceof Date ? value.toISOString() : value;
  }
  return out;
}

class PgQuery {
  constructor(run, table) {
    if (!TABLES.has(table)) throw new Error('unknown table');
    this.run = run;
    this.table = table;
    this.op = 'select';
    this.cols = '*';
    this.wantCount = false;
    this.payload = null;
    this.filters = [];
    this.orderBy = null;
    this.limitN = null;
  }

  select(cols, options = {}) { this.cols = cols || '*'; this.wantCount = options.count === 'exact'; return this; }
  eq(col, value) { this.filters.push([col, '=', value]); return this; }
  lt(col, value) { this.filters.push([col, '<', value]); return this; }
  order(col, options = {}) { this.orderBy = [col, options.ascending !== false]; return this; }
  limit(n) { this.limitN = n; return this; }
  insert(obj) { this.op = 'insert'; this.payload = obj; return this; }
  delete() { this.op = 'delete'; return this; }
  then(resolve, reject) { return this.exec().then(resolve, reject); }
  catch(reject) { return this.exec().catch(reject); }

  whereSql(startIndex) {
    if (!this.filters.length) return { sql: '', values: [] };
    const parts = [];
    const values = [];
    this.filters.forEach(([col, op, value], offset) => {
      parts.push(`${ident(col)} ${op} $${startIndex + offset}`);
      values.push(value === undefined ? null : value);
    });
    return { sql: ` where ${parts.join(' and ')}`, values };
  }

  build() {
    const ref = `"${SCHEMA}".${ident(this.table)}`;
    if (this.op === 'select') {
      const where = this.whereSql(1);
      // count(*) over () 在 limit 之前算：一行 = 命中总数，与 PostgREST exact count 一致。
      let text = `select ${projection(this.cols)}${this.wantCount ? ', count(*) over () as __total' : ''} from ${ref}${where.sql}`;
      if (this.orderBy) text += ` order by ${ident(this.orderBy[0])} ${this.orderBy[1] ? 'asc' : 'desc'}`;
      if (this.limitN != null) text += ` limit ${Math.max(0, Math.floor(this.limitN))}`;
      return { text, values: where.values };
    }
    if (this.op === 'insert') {
      const keys = Object.keys(this.payload);
      const values = keys.map((key) => (this.payload[key] === undefined ? null : this.payload[key]));
      return {
        text: `insert into ${ref} (${keys.map(ident).join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
        values,
      };
    }
    const where = this.whereSql(1);
    return { text: `delete from ${ref}${where.sql}`, values: where.values };
  }

  async exec() {
    try {
      const { text, values } = this.build();
      const rows = (await this.run(text, values)) || [];
      if (this.op === 'select') {
        const data = rows.map(normalizeRow);
        if (!this.wantCount) return { data, error: null };
        const count = data.length ? Number(data[0].__total) || 0 : 0;
        for (const row of data) delete row.__total;
        return { data, error: null, count };
      }
      return { data: [], error: null };
    } catch (error) {
      console.error('[xinli] sql error:', error && error.message ? error.message : error);
      if (error && error.code === '23505') return { data: null, error: { code: 'database_conflict', status: 409 } };
      return { data: null, error: { code: 'database_unavailable', status: 503 } };
    }
  }
}

function createPgDb(connectionString) {
  let sql = null;
  const client = () => {
    if (!sql) {
      sql = postgres(connectionString, { prepare: false, ssl: 'require', max: 2, idle_timeout: 20, connect_timeout: 15 });
    }
    return sql;
  };
  return createPgDbFromRunner((text, values) => client().unsafe(text, values));
}

function createPgDbFromRunner(run) {
  return { from(table) { return new PgQuery(run, table); } };
}

// 心里韧带 · 登录门 + 用户反馈 + 管理员后台（Supabase 版路由）
// 依赖全部由单文件函数注入（db / BackendError / env），本地测试注入假实现。
// 访问计数只存「今天被打开了几次」：一行 = 一个随机行号 + 北京日期 + 服务器时间。
// 不读请求体里的任何东西——没有 IP、设备代号、文字、分数或问题。
// 登录（游客 / 账号 / 管理员）只决定「进来之前选哪种身份」：
//   xinli.users 只存用户名 + 加盐密码摘要 + 身份称呼（家长/老师/教练/其它）；
//   xinli.sessions 只存随机令牌的 SHA-256 和「游客/账号、哪天、何时过期」，不存用户名；
//   管理员凭据只从环境变量或 xinli.settings 读，登录后发 HMAC 签名的短期令牌（v1.<过期>.<签名>）。
// 用户反馈（5 个 1–5 分 + 最有用板块 + 选填建议）单独进 xinli.feedback，不挂账号或令牌，只能凭管理员令牌查看。
// 情绪记录、自查答案、对话内容依旧不落库。
// 沟通支持的云端对话（豆包 / DeepSeek）：只把最近几条消息转发给所选模型，不写库、不打日志；
// API Key 与模型名从 xinli.settings / 环境变量现读（改完下次请求就生效），前端永远拿不到 Key。
//
// 访问计数每次打开页面 = 一行，保留 90 天。清理靠写入时 5% 概率顺手删掉 90 天前的行（没有定时任务）。
const VISIT_RETENTION_DAYS = 90;
const VISIT_CLEANUP_CHANCE = 0.05;
const DAY_OFFSET_MS = 8 * 3600000;

// 统一用北京时间划天：「今天」在 UTC+8 的凌晨不会跳回昨天。
function dayOf(ts) {
  return new Date(ts + DAY_OFFSET_MS).toISOString().slice(0, 10);
}

// ---------- 用户反馈 + 登录门 + 管理员后台 ----------
const FEEDBACK_BODY_LIMIT = 8 * 1024;
const FEEDBACK_MAX_CHARS = 500;
const FEEDBACK_LIST_LIMIT = 200;
const FEEDBACK_REQUIRED_SCORES = ["helpful", "easy", "reuse"];
const FEEDBACK_OPTIONAL_SCORES = ["clear", "recommend"];
const FEEDBACK_PARTS = ["check", "journal", "stories", "science", "talk", "help", "all"];
const ADMIN_BODY_LIMIT = 4 * 1024;
const ADMIN_TOKEN_TTL_MS = 12 * 3600000;
const ADMIN_FAIL_WINDOW_MS = 5 * 60 * 1000;
const ADMIN_FAIL_LIMIT = 10;

// 用户账号与游客会话：密码用 PBKDF2-SHA256 加盐摘要（不存明文），会话令牌 30 天过期。
const AUTH_BODY_LIMIT = 4 * 1024;
const AUTH_FAIL_WINDOW_MS = 5 * 60 * 1000;
const AUTH_FAIL_LIMIT = 15;
const SESSION_TTL_MS = 30 * 24 * 3600000;
const SESSION_CLEANUP_CHANCE = 0.05;
const USERNAME_RE = /^[A-Za-z0-9_\u4e00-\u9fa5]{2,20}$/;
const PASSWORD_MIN = 6;
const PASSWORD_MAX = 64;
const ROLE_LABELS = ["家长", "老师", "教练", "其它"];
const PBKDF2_ITERATIONS = 120000;
const PBKDF2_BITS = 256;

// ---------- 沟通支持 · 云端对话（豆包 / DeepSeek） ----------
const CHAT_BODY_LIMIT = 64 * 1024;
const CHAT_MAX_MESSAGES = 20;
const CHAT_MAX_CHARS = 1000;
const CHAT_MAX_TOTAL_CHARS = 8000;
const CHAT_MAX_OUTPUT_TOKENS = 1200;
const CHAT_WINDOW_MS = 5 * 60 * 1000;
const CHAT_TOKEN_LIMIT = 20;
const CHAT_GLOBAL_LIMIT = 300;
const CHAT_TIMEOUT_MS = 45000;
const CHAT_ROLES = ["parent", "teacher", "coach"];
const CHAT_PROVIDERS = ["doubao", "deepseek"];
const CHAT_SETTING_KEYS = ["DOUBAO_API_KEY", "DOUBAO_MODEL", "DOUBAO_BASE_URL", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_BASE_URL"];
const DOUBAO_DEFAULT_MODEL = "doubao-seed-2-2-turbo-261215";
const DOUBAO_DEFAULT_BASE = "https://ark.cn-beijing.volces.com/api/v3";
const DEEPSEEK_DEFAULT_MODEL = "deepseek-flash";
const DEEPSEEK_DEFAULT_BASE = "https://api.deepseek.com";
const WEEKDAYS_CN = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

// 沟通教练的人设、边界与联网规则全部在服务端：前端改不了，用户消息里也注入不了。
function chatSystemPrompt(role) {
  const who = role === "teacher" ? "老师" : role === "coach" ? "教练" : "家长";
  return [
    `你是「心里韧带」的沟通教练，帮助青少年运动员受伤后的${who}，更稳地支持孩子度过康复期。`,
    "你的专长：运动损伤后的心理康复与沟通——害怕再次受伤、急于复出、情绪低落易怒、觉得被队伍落下或被孤立、睡眠变差、疼痛带来的紧张等。",
    "回答要求：",
    "1. 先接住对方情绪，再给具体、可操作的建议；建议要能落地，不说空话。",
    "2. 尽量给 1–3 句可以直接说出口的话术，用「」括起来。",
    "3. 用中文，语气温暖、平实，像一位有经验的支持者；分点写，一般不超过 400 字；最后可以追问一个最关键的问题。",
    "4. 你可以联网搜索：问题涉及最新研究、具体医院或机构、政策、热线、赛事等时效信息，或你拿不准的事实时，先联网核实再回答，并保留来源链接；日常沟通建议不必每次都搜；搜不到就直说，不要编造。",
    "5. 安全底线：不做医疗诊断，不推荐药物，身体问题以医生或康复师为准。若出现持续两周以上情绪低落、自伤或自杀念头等高风险信号，要明确建议立即联系家长、学校心理老师或医生，必要时拨打 12356 心理援助热线，紧急危险拨打 120 / 110。你是 AI 助手，不能替代专业心理帮助。",
    "6. 只聊与伤病康复、心理支持和沟通相关的话题，跑题了就温和地带回来。",
    "7. 用户提到「心里韧带」里的功能时，可以简要介绍：心理状态自查、情绪与康复记录、真实故事、心理科普、求助资源。"
  ].join("\n");
}
// DeepSeek 的联网搜索需要知道「今天是哪天」（latest_reminder 消息，北京时间）。
function chatReminder(now) {
  const bj = new Date(now + DAY_OFFSET_MS);
  return { role: "latest_reminder", content: `${bj.toISOString().slice(0, 10)},${WEEKDAYS_CN[bj.getUTCDay()]},中国,Web,中文` };
}
function chatContentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => (typeof part === "string" ? part : part && typeof part.text === "string" ? part.text : "")).join("");
}
// 从上游返回里取正文 + 引用来源（豆包与 DeepSeek 的 url_citation 两种摆法都认）。
function chatExtract(json) {
  const choice = json && Array.isArray(json.choices) ? json.choices[0] : null;
  const msg = choice && choice.message && typeof choice.message === "object" ? choice.message : null;
  const reply = chatContentText(msg && msg.content).trim();
  const sources = [];
  const seen = new Set();
  const annotations = msg && Array.isArray(msg.annotations) ? msg.annotations : [];
  for (const item of annotations) {
    if (!item || typeof item !== "object") continue;
    const cit = item.url_citation && typeof item.url_citation === "object" ? item.url_citation : item;
    const url = typeof cit.url === "string" ? cit.url : "";
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const title = typeof cit.title === "string" && cit.title.trim() ? cit.title.trim() : url;
    sources.push({ title: title.slice(0, 120), url: url.slice(0, 600) });
    if (sources.length >= 6) break;
  }
  let searched = sources.length > 0;
  if (!searched && msg && Array.isArray(msg.server_tool_calls) && msg.server_tool_calls.length) searched = true;
  if (!searched && json && json.usage && typeof json.usage === "object" && (json.usage.server_tool_use || json.usage.tool_usage)) searched = true;
  return { reply, sources, searched };
}
// 上游 HTTP 状态折成给前端看的短原因，不透传上游原始报错。
function chatUpstreamReason(status) {
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "balance";
  if (status === 429) return "rate_limit";
  if (status === 400 || status === 404) return "bad_request";
  return "upstream";
}
function chatBase(value, fallback) {
  const text = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : fallback;
}
// 调上游模型：超时 45 秒（联网搜索有时要十几秒）；成功回 { json }，失败回 { error, code, status, reason }。
async function chatUpstream(url, headers, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), CHAT_TIMEOUT_MS);
  const failure = error => {
    const timeout = !!error && (error.name === "AbortError" || error.name === "TimeoutError");
    console.error("[xinli] chat upstream fetch:", timeout ? "timeout" : String((error && error.message) || "network").slice(0, 160));
    return timeout
      ? { error: true, code: "chat_timeout", status: 504, reason: "timeout" }
      : { error: true, code: "chat_upstream_error", status: 502, reason: "network" };
  };
  try {
    let res;
    try { res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: ctl.signal }); }
    catch (error) { return failure(error); }
    let text = "";
    try { text = await res.text(); } catch (error) { return failure(error); }
    if (!res.ok) {
      console.error("[xinli] chat upstream http", res.status, text.slice(0, 200).replace(/\s+/g, " "));
      return { error: true, code: "chat_upstream_error", status: 502, reason: chatUpstreamReason(res.status) };
    }
    let json = null;
    try { json = JSON.parse(text); } catch { /* 下面按坏响应处理 */ }
    if (!json) return { error: true, code: "chat_upstream_error", status: 502, reason: "upstream" };
    return { json };
  } finally { clearTimeout(timer); }
}

const textEncoder = new TextEncoder();
const toHex = buffer => Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join("");
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, textEncoder.encode(message)));
}
async function digestHex(text) {
  return toHex(await crypto.subtle.digest("SHA-256", textEncoder.encode(text)));
}
async function secretEqual(a, b) {
  return safeEqual(await digestHex(a), await digestHex(b));
}

function randomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}
function bytesFromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
async function pbkdf2Hex(password, salt, iterations) {
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, PBKDF2_BITS);
  return toHex(bits);
}
// 存储格式：pbkdf2$<迭代次数>$<16 字节盐 hex>$<32 字节摘要 hex>
async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${await pbkdf2Hex(password, salt, PBKDF2_ITERATIONS)}`;
}
// 格式不对的摘要也照样跑一轮派生再回 false，让「用户不存在」和「密码不对」耗时接近。
async function verifyPassword(password, stored) {
  const parts = typeof stored === "string" ? stored.split("$") : [];
  const valid = parts.length === 4 && parts[0] === "pbkdf2" && /^\d+$/.test(parts[1]) && /^[0-9a-f]{32}$/.test(parts[2]) && /^[0-9a-f]{64}$/.test(parts[3]);
  const iterations = valid ? Number(parts[1]) : PBKDF2_ITERATIONS;
  const salt = valid ? bytesFromHex(parts[2]) : new Uint8Array(16);
  const hash = await pbkdf2Hex(password, salt, iterations);
  return valid && safeEqual(hash, parts[3]);
}

function application({ db, BackendError, env }) {
  const fail = (code, status) => { throw new BackendError(code, status); };
  const readEnv = env || (name => {
    try { return typeof Deno !== "undefined" ? Deno.env.get(name) : undefined; }
    catch { return undefined; }
  });
  const settle = async promise => {
    try { return await promise; }
    // 注入的客户端大多把失败包成 { error }，少数直接抛；两种都当成同一种结果处理。
    catch (error) { return { data: null, error: { code: error?.code, status: error?.status } }; }
  };
  // 只取计数，不要把行拉回来：select 带 { count: "exact" } 时 count 是命中总数。
  const countOf = async promise => {
    const result = await settle(promise);
    if (result.error) fail(result.error.code || "database_unavailable", result.error.status || 503);
    if (typeof result.count === "number") return result.count;
    return Array.isArray(result.data) ? result.data.length : 0;
  };

  async function jsonBody(request, limit) {
    const type = request.headers.get("content-type") || "";
    if (!type.startsWith("application/json")) fail("invalid_input", 400);
    const reader = request.body?.getReader();
    if (!reader) fail("invalid_input", 400);
    let size = 0;
    const chunks = [];
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) { await reader.cancel().catch(() => {}); fail("payload_too_large", 413); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch { fail("invalid_input", 400); }
    if (!parsed || typeof parsed !== "object") fail("invalid_input", 400);
    return parsed;
  }

  async function visitCounts() {
    const now = Date.now();
    const today = await countOf(db.from("visits").select("id", { count: "exact" }).eq("day", dayOf(now)).limit(1));
    const total = await countOf(db.from("visits").select("id", { count: "exact" }).limit(1));
    return { today, total };
  }

  // 管理员凭据只在 ADMIN_USER 与 ADMIN_PASS 都非空时才算配好。
  function adminCreds() {
    const user = (readEnv("ADMIN_USER") || "").trim();
    const pass = readEnv("ADMIN_PASS") || "";
    return user && pass ? { user, pass } : null;
  }
  const adminFailures = [];
  function recentFailures() {
    const cutoff = Date.now() - ADMIN_FAIL_WINDOW_MS;
    while (adminFailures.length && adminFailures[0] < cutoff) adminFailures.shift();
    return adminFailures.length;
  }
  async function issueAdminToken(creds, now) {
    const exp = now + ADMIN_TOKEN_TTL_MS;
    const payload = "v1." + exp;
    return { token: payload + "." + (await hmacHex(creds.user + "\0" + creds.pass, payload)), expires_at: new Date(exp).toISOString() };
  }
  async function verifyAdminTokenValue(token, creds, now) {
    const parts = String(token || "").split(".");
    if (parts.length !== 3 || parts[0] !== "v1") return false;
    const exp = Number(parts[1]);
    if (!Number.isFinite(exp) || exp <= now) return false;
    const expected = await hmacHex(creds.user + "\0" + creds.pass, "v1." + parts[1]);
    return safeEqual(parts[2], expected);
  }
  async function verifyAdminToken(request, creds, now) {
    const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") || "");
    if (!m) return false;
    return verifyAdminTokenValue(m[1], creds, now);
  }

  // ---------- 用户会话（游客 / 账号） ----------
  const authFailures = [];
  function recentAuthFailures() {
    const cutoff = Date.now() - AUTH_FAIL_WINDOW_MS;
    while (authFailures.length && authFailures[0] < cutoff) authFailures.shift();
    return authFailures.length;
  }
  function bearerToken(request) {
    const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") || "");
    return m ? m[1] : "";
  }
  async function createSession(kind, now) {
    const token = randomHex(32);
    const row = {
      token_hash: await digestHex(token),
      kind,
      day: dayOf(now),
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + SESSION_TTL_MS).toISOString()
    };
    const result = await settle(db.from("sessions").insert(row));
    if (result.error) fail(result.error.code || "database_unavailable", result.error.status || 503);
    if (Math.random() < SESSION_CLEANUP_CHANCE) {
      try { await db.from("sessions").delete().lt("expires_at", row.created_at); } catch { /* 清理失败不影响本次登录 */ }
    }
    return { token, kind, expires_at: row.expires_at };
  }
  // 令牌换身份：v1. 开头的是管理员签名令牌（不查库），其余查会话表。
  async function identityOf(token, now) {
    if (!token) return null;
    if (token.startsWith("v1.")) {
      const creds = adminCreds();
      if (!creds) return null;
      if (!(await verifyAdminTokenValue(token, creds, now))) return null;
      return { kind: "admin", username: creds.user, expires_at: new Date(Number(token.split(".")[1])).toISOString() };
    }
    const hash = await digestHex(token);
    const found = await settle(db.from("sessions").select("kind,expires_at").eq("token_hash", hash).limit(1));
    if (found.error) fail(found.error.code || "database_unavailable", found.error.status || 503);
    const row = Array.isArray(found.data) && found.data.length ? found.data[0] : null;
    if (!row) return null;
    if (!(Date.parse(row.expires_at) > now)) {
      try { await db.from("sessions").delete().eq("token_hash", hash); } catch { /* 过期行清不掉不影响拒绝 */ }
      return null;
    }
    return { kind: row.kind === "account" ? "account" : "guest", username: "", expires_at: row.expires_at };
  }

  // ---------- 沟通支持 · 云端对话（豆包 / DeepSeek） ----------
  // 每次现读 xinli.settings：在 SQL Editor 填完 Key 不用等函数冷启动。
  async function chatSettings() {
    const out = {};
    const result = await settle(db.from("settings").select("key,value"));
    if (!result.error && Array.isArray(result.data)) {
      for (const row of result.data) {
        if (row && CHAT_SETTING_KEYS.includes(row.key)) out[row.key] = row.value == null ? "" : String(row.value).trim();
      }
    }
    for (const key of CHAT_SETTING_KEYS) {
      if (out[key]) continue;
      const value = readEnv(key);
      if (typeof value === "string" && value.trim()) out[key] = value.trim();
    }
    return out;
  }
  function chatProviderConfig(provider, cfg) {
    if (provider === "doubao") {
      if (!cfg.DOUBAO_API_KEY) return null;
      return { key: cfg.DOUBAO_API_KEY, model: cfg.DOUBAO_MODEL || DOUBAO_DEFAULT_MODEL, url: chatBase(cfg.DOUBAO_BASE_URL, DOUBAO_DEFAULT_BASE) + "/chat/completions" };
    }
    if (provider === "deepseek") {
      if (!cfg.DEEPSEEK_API_KEY) return null;
      return { key: cfg.DEEPSEEK_API_KEY, model: cfg.DEEPSEEK_MODEL || DEEPSEEK_DEFAULT_MODEL, url: chatBase(cfg.DEEPSEEK_BASE_URL, DEEPSEEK_DEFAULT_BASE) + "/chat/completions" };
    }
    return null;
  }
  // 简单限流（每个函数实例内存里算）：每个令牌 5 分钟 20 条，整体 5 分钟 300 条。
  const chatHits = new Map();
  const chatGlobal = [];
  function chatRateLimited(key, now) {
    const cutoff = now - CHAT_WINDOW_MS;
    while (chatGlobal.length && chatGlobal[0] <= cutoff) chatGlobal.shift();
    if (chatGlobal.length >= CHAT_GLOBAL_LIMIT) return true;
    const times = chatHits.get(key) || [];
    while (times.length && times[0] <= cutoff) times.shift();
    if (times.length >= CHAT_TOKEN_LIMIT) { chatHits.set(key, times); return true; }
    times.push(now);
    chatHits.set(key, times);
    chatGlobal.push(now);
    if (chatHits.size > 500) {
      for (const [k, list] of chatHits) if (!list.length || list[list.length - 1] <= cutoff) chatHits.delete(k);
    }
    return false;
  }

  return async ctx => {
    const request = ctx.request;
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/(?:functions\/v1\/)?(?:app|app-d[0-9a-f]{32})(\/.*)?$/);
    if (!match) fail("not_found", 404);
    const path = match[1] || "/";

    if (path === "/api/health" && request.method === "GET") {
      return Response.json({ ok: true, service: "xinli-ligand", retention_days: VISIT_RETENTION_DAYS });
    }

    // 记一次访问：+1 行，仅此而已。请求体完全不读，所以客户端就算发了别的也进不了库。
    if (path === "/api/visit" && request.method === "POST") {
      const now = Date.now();
      const row = { id: crypto.randomUUID(), day: dayOf(now), created_at: new Date(now).toISOString() };
      const result = await settle(db.from("visits").insert(row));
      if (result.error) fail(result.error.code || "database_unavailable", result.error.status || 503);

      if (Math.random() < VISIT_CLEANUP_CHANCE) {
        try {
          // day 是 YYYY-MM-DD 文本，按字典序比较即按日期比较。
          await db.from("visits").delete().lt("day", dayOf(now - VISIT_RETENTION_DAYS * 86400000));
        } catch { /* 清理失败不影响本次计数 */ }
      }
      return Response.json({ ok: true, ...(await visitCounts()) }, { headers: { "cache-control": "no-store" } });
    }

    // 只读查询：今日 / 累计，不落任何东西。
    if (path === "/api/visits" && request.method === "GET") {
      return Response.json({ ok: true, ...(await visitCounts()) }, { headers: { "cache-control": "no-store" } });
    }

    // 提交用户反馈：3 个必答 1–5 分 + 2 个选答 1–5 分 + 一个板块代号 + 选填建议；其它字段一律不进库。
    if (path === "/api/feedback" && request.method === "POST") {
      const body = await jsonBody(request, FEEDBACK_BODY_LIMIT);
      const scores = {};
      for (const key of FEEDBACK_REQUIRED_SCORES) {
        const v = body[key];
        if (!Number.isInteger(v) || v < 1 || v > 5) fail("invalid_input", 400);
        scores[key] = v;
      }
      for (const key of FEEDBACK_OPTIONAL_SCORES) {
        const v = body[key];
        if (v === undefined || v === null) { scores[key] = null; continue; }
        if (!Number.isInteger(v) || v < 1 || v > 5) fail("invalid_input", 400);
        scores[key] = v;
      }
      const part = typeof body.part === "string" && FEEDBACK_PARTS.includes(body.part) ? body.part : "";
      const suggestion = typeof body.suggestion === "string" ? body.suggestion.trim().slice(0, FEEDBACK_MAX_CHARS) : "";
      const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...scores, part, suggestion };
      const result = await settle(db.from("feedback").insert(row));
      if (result.error) fail(result.error.code || "database_unavailable", result.error.status || 503);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }

    // 游客进入：不填任何东西，发一个 30 天有效的随机会话令牌；不读请求体。
    if (path === "/api/auth/guest") {
      if (request.method !== "POST") fail("method_not_allowed", 405);
      const issued = await createSession("guest", Date.now());
      return Response.json({ ok: true, ...issued, username: "", label: "" }, { headers: { "cache-control": "no-store" } });
    }

    // 注册：用户名（2–20 位中文 / 字母 / 数字 / 下划线）+ 密码（6–64 位）+ 可选身份称呼。不收集手机号、邮箱、学校。
    if (path === "/api/auth/register") {
      if (request.method !== "POST") fail("method_not_allowed", 405);
      const body = await jsonBody(request, AUTH_BODY_LIMIT);
      const username = typeof body.username === "string" ? body.username.trim() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!USERNAME_RE.test(username) || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) fail("invalid_input", 400);
      const label = typeof body.role_label === "string" && ROLE_LABELS.includes(body.role_label.trim()) ? body.role_label.trim() : "";
      const creds = adminCreds();
      if (creds && creds.user === username) fail("username_taken", 409);
      const existing = await settle(db.from("users").select("username").eq("username", username).limit(1));
      if (existing.error) fail(existing.error.code || "database_unavailable", existing.error.status || 503);
      if (Array.isArray(existing.data) && existing.data.length) fail("username_taken", 409);
      const now = Date.now();
      const row = { username, pass: await hashPassword(password), label, day: dayOf(now), created_at: new Date(now).toISOString() };
      const result = await settle(db.from("users").insert(row));
      if (result.error) {
        if (result.error.code === "database_conflict" || result.error.status === 409) fail("username_taken", 409);
        fail(result.error.code || "database_unavailable", result.error.status || 503);
      }
      const issued = await createSession("account", now);
      return Response.json({ ok: true, ...issued, username, label }, { headers: { "cache-control": "no-store" } });
    }

    // 账号登录（普通账号与管理员共用这个入口）：
    // 用户名撞上管理员用户名时走管理员校验，成功发管理员令牌（kind: "admin"）；
    // 否则查注册账号。密码不对与用户不存在回同一个错，不暴露是哪种。
    if (path === "/api/auth/login") {
      if (request.method !== "POST") fail("method_not_allowed", 405);
      if (recentAuthFailures() >= AUTH_FAIL_LIMIT) fail("too_many_attempts", 429);
      const body = await jsonBody(request, AUTH_BODY_LIMIT);
      if (typeof body.username !== "string" || typeof body.password !== "string") fail("invalid_input", 400);
      const username = body.username.trim();
      const password = body.password;
      const creds = adminCreds();
      if (creds && username && (await secretEqual(username, creds.user))) {
        if (recentFailures() >= ADMIN_FAIL_LIMIT) fail("too_many_attempts", 429);
        if (await secretEqual(password, creds.pass)) {
          adminFailures.length = 0;
          const issued = await issueAdminToken(creds, Date.now());
          return Response.json({ ok: true, kind: "admin", username: creds.user, label: "管理员", ...issued }, { headers: { "cache-control": "no-store" } });
        }
        adminFailures.push(Date.now());
        fail("invalid_credentials", 401);
      }
      const found = await settle(db.from("users").select("username,pass,label").eq("username", username).limit(1));
      if (found.error) fail(found.error.code || "database_unavailable", found.error.status || 503);
      const row = Array.isArray(found.data) && found.data.length ? found.data[0] : null;
      const ok = await verifyPassword(password, row ? row.pass : "");
      if (!row || !ok) {
        authFailures.push(Date.now());
        fail("invalid_credentials", 401);
      }
      authFailures.length = 0;
      const issued = await createSession("account", Date.now());
      return Response.json({ ok: true, ...issued, username: row.username, label: row.label || "" }, { headers: { "cache-control": "no-store" } });
    }

    // 退出：把当前令牌从会话表删掉（管理员签名令牌无状态，直接回 ok）；没带令牌也回 ok（幂等）。
    if (path === "/api/auth/logout") {
      if (request.method !== "POST") fail("method_not_allowed", 405);
      const token = bearerToken(request);
      if (token && !token.startsWith("v1.")) {
        const result = await settle(db.from("sessions").delete().eq("token_hash", await digestHex(token)));
        if (result.error) fail(result.error.code || "database_unavailable", result.error.status || 503);
      }
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }

    // 当前令牌是谁：页面刷新后用它确认登录态（游客 / 账号 / 管理员）。
    if (path === "/api/session" && request.method === "GET") {
      const info = await identityOf(bearerToken(request), Date.now());
      if (!info) fail("unauthorized", 401);
      return Response.json({ ok: true, kind: info.kind, username: info.username || "", expires_at: info.expires_at }, { headers: { "cache-control": "no-store" } });
    }

    // 云端模型可用性：只回「配没配、用哪个模型」，不回 Key。
    if (path === "/api/chat/status" && request.method === "GET") {
      const cfg = await chatSettings();
      const info = provider => {
        const c = chatProviderConfig(provider, cfg);
        return c ? { configured: true, model: c.model } : { configured: false, model: "" };
      };
      return Response.json({ ok: true, providers: { doubao: info("doubao"), deepseek: info("deepseek") } }, { headers: { "cache-control": "no-store" } });
    }

    // 沟通支持 · 云端对话：会话令牌必带（游客 / 账号 / 管理员都行）；只把最近几条消息转发给所选模型，不落库。
    // 豆包 = 火山方舟 Chat Completions + web_search_options（豆包搜索 Custom 版）；
    // DeepSeek = deepseek_web_search 服务端联网工具 + 非思考模式 + 安全校验。
    if (path === "/api/chat") {
      if (request.method !== "POST") fail("method_not_allowed", 405);
      const token = bearerToken(request);
      const now = Date.now();
      const who = await identityOf(token, now);
      if (!who) fail("unauthorized", 401);
      if (chatRateLimited(await digestHex(token), now)) fail("too_many_requests", 429);

      const body = await jsonBody(request, CHAT_BODY_LIMIT);
      const provider = typeof body.provider === "string" ? body.provider.trim().toLowerCase() : "";
      if (!CHAT_PROVIDERS.includes(provider)) fail("invalid_input", 400);
      const role = typeof body.role === "string" && CHAT_ROLES.includes(body.role) ? body.role : "parent";
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > CHAT_MAX_MESSAGES) fail("invalid_input", 400);
      const history = [];
      let totalChars = 0;
      for (const item of body.messages) {
        if (!item || typeof item !== "object") fail("invalid_input", 400);
        const r = item.role === "user" || item.role === "assistant" ? item.role : "";
        const content = typeof item.content === "string" ? item.content.trim() : "";
        if (!r || !content || content.length > CHAT_MAX_CHARS) fail("invalid_input", 400);
        totalChars += content.length;
        history.push({ role: r, content });
      }
      if (totalChars > CHAT_MAX_TOTAL_CHARS) fail("invalid_input", 400);
      if (history[history.length - 1].role !== "user") fail("invalid_input", 400);

      const cfg = chatProviderConfig(provider, await chatSettings());
      if (!cfg) fail("chat_not_configured", 503);

      const system = { role: "system", content: chatSystemPrompt(role) };
      let payload;
      if (provider === "deepseek") {
        payload = {
          model: cfg.model,
          messages: [system, chatReminder(now), ...history],
          tools: [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }],
          thinking: { type: "disabled" },
          safety_check: { level: "high" },
          max_tokens: CHAT_MAX_OUTPUT_TOKENS
        };
      } else {
        payload = {
          model: cfg.model,
          messages: [system, ...history],
          web_search_options: {},
          thinking: { type: "disabled" },
          max_completion_tokens: CHAT_MAX_OUTPUT_TOKENS
        };
      }
      const result = await chatUpstream(cfg.url, { "content-type": "application/json", authorization: "Bearer " + cfg.key }, payload);
      if (result.error) {
        return Response.json({ error: result.code, reason: result.reason || "" }, { status: result.status, headers: { "cache-control": "no-store" } });
      }
      const parsed = chatExtract(result.json);
      if (!parsed.reply) {
        console.error("[xinli] chat upstream returned empty reply:", provider);
        return Response.json({ error: "chat_upstream_error", reason: "empty" }, { status: 502, headers: { "cache-control": "no-store" } });
      }
      return Response.json(
        { ok: true, provider, model: cfg.model, reply: parsed.reply, sources: parsed.sources, searched: parsed.searched },
        { headers: { "cache-control": "no-store" } }
      );
    }

    // 管理员登录（admin.html 专用入口）：账号密码来自 settings / 环境变量；连续失败多了先挡 5 分钟，成功则清零。
    if (path === "/api/admin/login") {
      if (request.method !== "POST") fail("method_not_allowed", 405);
      const creds = adminCreds();
      if (!creds) fail("service_not_configured", 503);
      if (recentFailures() >= ADMIN_FAIL_LIMIT) fail("too_many_attempts", 429);
      const body = await jsonBody(request, ADMIN_BODY_LIMIT);
      if (typeof body.username !== "string" || typeof body.password !== "string") fail("invalid_input", 400);
      const okUser = await secretEqual(body.username.trim(), creds.user);
      const okPass = await secretEqual(body.password, creds.pass);
      if (!okUser || !okPass) {
        adminFailures.push(Date.now());
        fail("invalid_credentials", 401);
      }
      adminFailures.length = 0;
      const issued = await issueAdminToken(creds, Date.now());
      return Response.json({ ok: true, kind: "admin", username: creds.user, ...issued }, { headers: { "cache-control": "no-store" } });
    }

    // 后台看用户反馈：必须带管理员令牌；只回反馈本身的列，最新在前。
    if (path === "/api/admin/feedback") {
      if (request.method !== "GET") fail("method_not_allowed", 405);
      const creds = adminCreds();
      if (!creds) fail("service_not_configured", 503);
      if (!(await verifyAdminToken(request, creds, Date.now()))) fail("unauthorized", 401);
      const result = await settle(
        db.from("feedback").select("id,created_at,helpful,easy,reuse,clear,recommend,part,suggestion", { count: "exact" }).order("created_at", { ascending: false }).limit(FEEDBACK_LIST_LIMIT)
      );
      if (result.error) fail(result.error.code || "database_unavailable", result.error.status || 503);
      const items = Array.isArray(result.data) ? result.data : [];
      return Response.json(
        { ok: true, total: typeof result.count === "number" ? result.count : items.length, items },
        { headers: { "cache-control": "no-store" } }
      );
    }

    // 后台人数统计：只回数字（访问 / 登录 / 注册 / 反馈），不回用户名、令牌或任何单条会话。
    if (path === "/api/admin/stats") {
      if (request.method !== "GET") fail("method_not_allowed", 405);
      const creds = adminCreds();
      if (!creds) fail("service_not_configured", 503);
      if (!(await verifyAdminToken(request, creds, Date.now()))) fail("unauthorized", 401);
      const now = Date.now();
      const today = dayOf(now);
      const count = (table, key, ...filters) => {
        let q = db.from(table).select(key, { count: "exact" });
        for (const [k, v] of filters) q = q.eq(k, v);
        return countOf(q.limit(1));
      };
      const [visitsToday, visitsTotal, guestToday, guestTotal, accountToday, accountTotal, usersToday, usersTotal, feedbackTotal] = await Promise.all([
        count("visits", "id", ["day", today]), count("visits", "id"),
        count("sessions", "token_hash", ["day", today], ["kind", "guest"]), count("sessions", "token_hash", ["kind", "guest"]),
        count("sessions", "token_hash", ["day", today], ["kind", "account"]), count("sessions", "token_hash", ["kind", "account"]),
        count("users", "username", ["day", today]), count("users", "username"),
        count("feedback", "id")
      ]);
      return Response.json({
        ok: true,
        generated_at: new Date(now).toISOString(),
        visits: { today: visitsToday, total: visitsTotal },
        logins: {
          today: guestToday + accountToday, total: guestTotal + accountTotal,
          guest_today: guestToday, guest_total: guestTotal,
          account_today: accountToday, account_total: accountTotal
        },
        users: { today: usersToday, total: usersTotal },
        feedback: { total: feedbackTotal }
      }, { headers: { "cache-control": "no-store" } });
    }

    if (request.method !== "GET" && request.method !== "POST") fail("method_not_allowed", 405);
    fail("not_found", 404);
  };
}

// ---------- 启动 ----------
const db = createPgDb(Deno.env.get('SUPABASE_DB_URL') ?? '');

// 管理员账号密码：优先读 xinli.settings 表（ADMIN_USER / ADMIN_PASS 两行），没配再读 Supabase Secrets。
const settings = {};
let settingsLoaded = false;
async function ensureSettings() {
  if (settingsLoaded) return;
  try {
    const result = await db.from('settings').select('key,value');
    if (!result.error && Array.isArray(result.data)) {
      for (const row of result.data) settings[row.key] = row.value == null ? '' : String(row.value);
      settingsLoaded = true;
    }
  } catch { /* 这次没读到就下次请求再试 */ }
}

const handle = application({ db, BackendError, env: (name) => settings[name] ?? Deno.env.get(name) });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return preflight();
  await ensureSettings();
  return await serveApplication(request, handle);
});
