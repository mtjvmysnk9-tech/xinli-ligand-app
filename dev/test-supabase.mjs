// Supabase 侧回归：deno run --allow-read --allow-env dev/test-supabase.mjs
// 跑的是真 routes.mjs + 真 xinli-pgdb 适配器 + 真 Supabase HTTP 外壳，
// 底下垫一个小引擎（dev/pg-engine.mjs）：按适配器生成的那三种 SQL 形态解释执行。
// 它证明 SQL 生成与语义对得上；真实权限、网络与冷启动仍要线上复验。
import { application } from "../functions/routes.mjs";
import { BackendError, prepareRequest, preflight, serveApplication, withCors } from "../supabase/xinli-http.mjs";
import { createPgDbFromRunner } from "../supabase/xinli-pgdb.mjs";
import { createEngine } from "./pg-engine.mjs";

let pass = 0, failed = 0;
function ok(name, cond, extra = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${extra ? " — " + extra : ""}`); }
}

const uuid = () => "xxxxxxxx-xxxx-4xxx-4xxx-axxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const sha256Hex = async text => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), b => b.toString(16).padStart(2, "0")).join("");
const bjDay = ts => new Date(ts + 8 * 3600000).toISOString().slice(0, 10);

const BASE = "https://fqbkcxyojogknhbashng.supabase.co/functions/v1/xinli";

function makeApp(seed = {}, envMap = { ADMIN_USER: "admin", ADMIN_PASS: "xinli-admin-test-2026" }) {
  const engine = createEngine(seed);
  const db = createPgDbFromRunner(engine.run);
  const handle = application({ db, BackendError, env: name => envMap[name] });
  const call = async (path, init) => await serveApplication(new Request(BASE + path, init), handle);
  const post = (path, body, headers = {}) => call(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body)
  });
  return { engine, call, post };
}

console.log("SQL 适配器 → 语句形态");
{
  const { engine, post, call } = makeApp();
  await post("/api/visit");
  const inserts = engine.log.filter(x => x.text.startsWith("insert into"));
  const counts = engine.log.filter(x => x.text.startsWith("select"));
  ok("写入 visits 用参数化 SQL，不把值拼进语句", inserts.some(x => /^insert into "xinli"\."visits" \("id", "day", "created_at"\) values \(\$1, \$2, \$3\)$/.test(x.text) && x.values.length === 3));
  ok("插入的参数里没有 SQL 片段被拼进文本", !inserts.some(x => x.text.includes("2026") || x.text.includes(String(x.values[1]))));
  ok("计数用 count(*) over ()，表名带 xinli schema", counts.some(x => x.text.includes('count(*) over () as __total') && x.text.includes('"xinli"."visits"')));
  ok("按 day 过滤是 eq + 占位符", counts.some(x => /where "day" = \$1 limit 1$/.test(x.text)));
}

console.log("访问计数");
{
  const app = makeApp();
  const first = await app.call("/api/visits");
  const firstJson = await first.json();
  ok("空库今日 / 累计都是 0", first.status === 200 && firstJson.today === 0 && firstJson.total === 0, JSON.stringify(firstJson));

  const ping = await app.post("/api/visit");
  const pingJson = await ping.json();
  ok("记一次访问返回 today/total", ping.status === 200 && pingJson.ok === true && pingJson.today === 1 && pingJson.total === 1, JSON.stringify(pingJson));
  await app.post("/api/visit");
  const after = await app.call("/api/visits");
  const afterJson = await after.json();
  ok("limit 1 也数得出命中总数（窗口计数在 limit 前）", afterJson.today === 2 && afterJson.total === 2, JSON.stringify(afterJson));
  ok("访问表只有三列，没有请求体内容", app.engine.tables.visits.every(r => Object.keys(r).sort().join(",") === "created_at,day,id"));
  ok("请求体完全没读（发了设备号也不落库）", await (async () => {
    const res = await app.call("/api/visit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceId: "abc" }) });
    const j = await res.json();
    return j.ok === true && app.engine.tables.visits.every(r => !("deviceId" in r));
  })());
}

console.log("用户反馈");
{
  const app = makeApp();
  const bad = await app.post("/api/feedback", { helpful: 9, easy: 4, reuse: 4 });
  ok("分数越界 → 400 invalid_input", bad.status === 400 && (await bad.json()).error === "invalid_input");
  const missing = await app.post("/api/feedback", { helpful: 5, easy: 4 });
  ok("缺必答题 → 400", missing.status === 400);
  const notJson = await app.call("/api/feedback", { method: "POST", headers: { "content-type": "text/plain" }, body: "hello" });
  ok("非 JSON 请求体 → 400", notJson.status === 400);

  const good = await app.post("/api/feedback", {
    helpful: 5, easy: 4, reuse: 5, clear: null, recommend: 4, part: "talk",
    suggestion: "沟通教练那段很实用，希望多几个情境。", phone: "13800000000", deviceId: "abc"
  });
  ok("合法反馈 → 200 且只回 ok", good.status === 200 && (await good.json()).ok === true);
  const row = app.engine.tables.feedback[0];
  ok("白名单外的字段不进库", row && !("phone" in row) && !("deviceId" in row) && Object.keys(row).sort().join(",") === "clear,created_at,easy,helpful,id,part,recommend,reuse,suggestion");
  ok("建议原文按 UTF-8 存住", row && row.suggestion.includes("很实用"));
  ok("选填分留 NULL 不当 0", row && row.clear === null && row.recommend === 4);
  ok("板块 check / stories / science / help 都在白名单里", await (async () => {
    for (const part of ["check", "journal", "stories", "science", "talk", "help", "all"]) {
      const r = await app.post("/api/feedback", { helpful: 3, easy: 3, reuse: 3, part, suggestion: "" });
      if (r.status !== 200) return false;
    }
    return app.engine.tables.feedback.slice(1).every(r => ["check", "journal", "stories", "science", "talk", "help", "all"].includes(r.part));
  })());

  const stray = await app.post("/api/feedback", { helpful: 3, easy: 3, reuse: 3, part: "nonsense", suggestion: "" });
  ok("板块不在白名单里 → 存空字符串", stray.status === 200 && app.engine.tables.feedback.at(-1).part === "");
}

console.log("登录门：游客 / 注册 / 登录 / 退出 / 会话");
{
  const app = makeApp();
  const guest = await app.post("/api/auth/guest");
  const gj = await guest.json();
  const guestPostGet = await app.call("/api/auth/guest", { method: "GET" });
  ok("游客进入拿到 64 位十六进制令牌", guest.status === 200 && gj.ok === true && /^[0-9a-f]{64}$/.test(gj.token) && gj.kind === "guest");
  ok("游客 GET 不允许 → 405", guestPostGet.status === 405);
  ok("会话行只存令牌哈希，不存令牌本身", app.engine.tables.sessions[0].token_hash === await sha256Hex(gj.token) && !JSON.stringify(app.engine.tables.sessions).includes(gj.token));
  ok("会话带北京日期与 30 天过期", app.engine.tables.sessions[0].day === bjDay(Date.now()) && Date.parse(app.engine.tables.sessions[0].expires_at) > Date.now() + 29 * 86400000);

  const sessGuest = await app.call("/api/session", { headers: { authorization: "Bearer " + gj.token } });
  const sgj = await sessGuest.json();
  ok("/api/session 认游客令牌", sessGuest.status === 200 && sgj.ok === true && sgj.kind === "guest");
  const noToken = await app.call("/api/session");
  ok("/api/session 没带令牌 → 401 unauthorized", noToken.status === 401 && (await noToken.json()).error === "unauthorized");
  const badToken = await app.call("/api/session", { headers: { authorization: "Bearer " + "0".repeat(64) } });
  ok("/api/session 假令牌 → 401", badToken.status === 401);

  const out = await app.post("/api/auth/logout", undefined, { authorization: "Bearer " + gj.token });
  ok("退出登录把会话行删掉", out.status === 200 && app.engine.tables.sessions.length === 0);
  const outAgain = await app.post("/api/auth/logout", undefined, { authorization: "Bearer " + gj.token });
  ok("重复退出仍然幂等", outAgain.status === 200 && (await outAgain.json()).ok === true);
  const outNoToken = await app.post("/api/auth/logout");
  ok("没带令牌退出也回 ok", outNoToken.status === 200);
  const afterOut = await app.call("/api/session", { headers: { authorization: "Bearer " + gj.token } });
  ok("退出后的令牌不再有效", afterOut.status === 401);

  const reg = await app.post("/api/auth/register", { username: "测试同学", password: "xinli-12345", role_label: "家长", phone: "13800000000" });
  const rj = await reg.json();
  ok("注册成功回账号身份与身份称呼", reg.status === 200 && rj.ok === true && rj.kind === "account" && rj.username === "测试同学" && rj.label === "家长");
  const user = app.engine.tables.users[0];
  ok("账号只存用户名 + PBKDF2 摘要 + 称呼", user && Object.keys(user).sort().join(",") === "created_at,day,label,pass,username" && /^pbkdf2\$120000\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(user.pass));
  const reReg = await app.post("/api/auth/register", { username: "测试同学", password: "xinli-12345" });
  ok("重名注册 → 409 username_taken（靠 23505 映射）", reReg.status === 409 && (await reReg.json()).error === "username_taken");
  const shortPw = await app.post("/api/auth/register", { username: "另一个人", password: "123" });
  const badName = await app.post("/api/auth/register", { username: "a".repeat(30), password: "xinli-12345" });
  ok("密码太短 / 用户名超长 → 400", shortPw.status === 400 && badName.status === 400);
  const weirdLabel = await app.post("/api/auth/register", { username: "同学乙", password: "xinli-12345", role_label: "随便写的" });
  const wj = await weirdLabel.json();
  ok("白名单外的身份称呼不存（存空字符串）", weirdLabel.status === 200 && wj.label === "" && app.engine.tables.users.find(u => u.username === "同学乙").label === "");
  const adminName = await app.post("/api/auth/register", { username: "admin", password: "xinli-12345" });
  ok("不能注册跟管理员同名的账号 → 409", adminName.status === 409 && (await adminName.json()).error === "username_taken");

  const wrong = await app.post("/api/auth/login", { username: "测试同学", password: "wrong-pass" });
  const ghost = await app.post("/api/auth/login", { username: "没这个人", password: "xinli-12345" });
  ok("密码不对与用户不存在回同一个错", wrong.status === 401 && ghost.status === 401 && (await wrong.json()).error === (await ghost.json()).error);
  const right = await app.post("/api/auth/login", { username: "测试同学", password: "xinli-12345" });
  const lj = await right.json();
  ok("登录成功换一个新令牌并带称呼", right.status === 200 && /^[0-9a-f]{64}$/.test(lj.token) && lj.kind === "account" && lj.username === "测试同学" && lj.label === "家长");
  const sessAcc = await app.call("/api/session", { headers: { authorization: "Bearer " + lj.token } });
  const saj = await sessAcc.json();
  ok("/api/session 认账号令牌", sessAcc.status === 200 && saj.kind === "account");

  const expired = makeApp({ sessions: [{ token_hash: await sha256Hex("e".repeat(64)), kind: "account", day: bjDay(Date.now() - 40 * 86400000), created_at: new Date(Date.now() - 40 * 86400000).toISOString(), expires_at: new Date(Date.now() - 86400000).toISOString() }] });
  const expRes = await expired.call("/api/session", { headers: { authorization: "Bearer " + "e".repeat(64) } });
  ok("过期令牌 → 401，且过期行被顺手删掉", expRes.status === 401 && expired.engine.tables.sessions.length === 0);
}

console.log("管理员登录（登录页同一入口）与后台");
{
  const app = makeApp();
  await app.post("/api/visit");
  const guest = await (await app.post("/api/auth/guest")).json();
  const reg = await (await app.post("/api/auth/register", { username: "小明", password: "xinli-12345" })).json();
  await app.post("/api/feedback", { helpful: 5, easy: 5, reuse: 4, clear: 4, recommend: 5, part: "check", suggestion: "" });
  await app.post("/api/feedback", { helpful: 4, easy: 3, reuse: 3, part: "journal", suggestion: "记录页很好用" });

  const badAdmin = await app.post("/api/auth/login", { username: "admin", password: "nope" });
  ok("管理员账号 + 错密码 → 401 invalid_credentials", badAdmin.status === 401 && (await badAdmin.json()).error === "invalid_credentials");
  const adminLogin = await app.post("/api/auth/login", { username: "admin", password: "xinli-admin-test-2026" });
  const aj = await adminLogin.json();
  ok("登录页输入管理员账密 → kind=admin 的短期签名令牌", adminLogin.status === 200 && aj.ok === true && aj.kind === "admin" && /^v1\.\d+\.[0-9a-f]{64}$/.test(aj.token) && Date.parse(aj.expires_at) > Date.now() && aj.username === "admin", JSON.stringify(aj));
  const adminSess = await app.call("/api/session", { headers: { authorization: "Bearer " + aj.token } });
  const asj = await adminSess.json();
  ok("/api/session 认管理员令牌 → kind=admin", adminSess.status === 200 && asj.kind === "admin" && asj.username === "admin");

  const noAuth = await app.call("/api/admin/feedback");
  ok("没带令牌看反馈 → 401 unauthorized", noAuth.status === 401 && (await noAuth.json()).error === "unauthorized");
  const userTry = await app.call("/api/admin/feedback", { headers: { authorization: "Bearer " + reg.token } });
  ok("普通账号令牌看反馈 → 401（只有管理员能看）", userTry.status === 401);
  const guestTry = await app.call("/api/admin/stats", { headers: { authorization: "Bearer " + guest.token } });
  ok("游客令牌看统计 → 401", guestTry.status === 401);

  const list = await app.call("/api/admin/feedback", { headers: { authorization: "Bearer " + aj.token } });
  const lj = await list.json();
  ok("反馈列表带总数与两条内容", lj.ok === true && lj.total === 2 && lj.items.length === 2 && lj.items.map(i => i.suggestion).sort().join("‖") === "‖记录页很好用", JSON.stringify(lj));
  ok("列表列里没有账号 / 设备字段", Object.keys(lj.items[0]).sort().join(",") === "clear,created_at,easy,helpful,id,part,recommend,reuse,suggestion");

  const stats = await app.call("/api/admin/stats", { headers: { authorization: "Bearer " + aj.token } });
  const sj = await stats.json();
  ok("统计只回数字，没有用户名 / 令牌", sj.ok === true && !JSON.stringify(sj).includes("小明") && !JSON.stringify(sj).includes("token"));
  ok("访问 / 进入 / 注册 / 反馈四个数对得上", sj.visits.total === 1 && sj.logins.total === 2 && sj.logins.guest_total === 1 && sj.logins.account_total === 1 && sj.users.total === 1 && sj.feedback.total === 2, JSON.stringify(sj));

  const ordered = makeApp({ feedback: [
    { id: uuid(), created_at: "2026-12-20T01:00:00.000Z", helpful: 4, easy: 4, reuse: 4, clear: 4, recommend: 4, part: "check", suggestion: "旧的" },
    { id: uuid(), created_at: "2026-12-27T01:00:00.000Z", helpful: 5, easy: 5, reuse: 5, clear: 5, recommend: 5, part: "stories", suggestion: "新的" }
  ] });
  const ologin = await ordered.post("/api/admin/login", { username: "admin", password: "xinli-admin-test-2026" });
  const oj = await ologin.json();
  ok("/api/admin/login（admin.html 入口）同样发管理员令牌", ologin.status === 200 && /^v1\.\d+\.[0-9a-f]{64}$/.test(oj.token));
  const olist = await ordered.call("/api/admin/feedback", { headers: { authorization: "Bearer " + oj.token } });
  const oj2 = await olist.json();
  ok("列表按时间倒序", oj2.items[0].suggestion === "新的" && oj2.total === 2, JSON.stringify(oj2.items.map(i => i.suggestion)));
  const forged = await app.call("/api/admin/feedback", { headers: { authorization: "Bearer v1." + (Date.now() + 3600000) + "." + "f".repeat(64) } });
  ok("伪造令牌进不去后台", forged.status === 401);
  const forgedSess = await app.call("/api/session", { headers: { authorization: "Bearer v1." + (Date.now() + 3600000) + "." + "f".repeat(64) } });
  ok("伪造的管理员令牌 /api/session 也不认", forgedSess.status === 401);
  const badLogin = await app.post("/api/admin/login", { username: "admin", password: "nope" });
  ok("/api/admin/login 密码不对 → 401", badLogin.status === 401 && (await badLogin.json()).error === "invalid_credentials");

  const noCreds = makeApp({}, {});
  const notConfigured = await noCreds.post("/api/admin/login", { username: "admin", password: "x" });
  ok("没配管理员 → 503 service_not_configured", notConfigured.status === 503 && (await notConfigured.json()).error === "service_not_configured");
  const noCredsLogin = await noCreds.post("/api/auth/login", { username: "admin", password: "x" });
  ok("没配管理员时登录页的 admin 当普通用户查 → 401", noCredsLogin.status === 401);
}

console.log("路由与错误兜底");
{
  const app = makeApp();
  const chat = await app.call("/api/chat");
  const root = await app.call("/");
  const put = await app.call("/api/visit", { method: "PUT" });
  ok("不存在的接口 → 404", chat.status === 404 && (await chat.json()).error === "not_found");
  ok("函数根路径 → 404 而不是 500", root.status === 404);
  ok("PUT 之类的方法不让走", put.status === 405 && (await put.json()).error === "method_not_allowed");
}

console.log("数据库故障怎么折给前端");
{
  const broken = createPgDbFromRunner(async () => { throw new Error("connection refused"); });
  const handle = application({ db: broken, BackendError, env: () => undefined });
  const res = await serveApplication(new Request(BASE + "/api/visits"), handle);
  ok("连不上库 → 503 database_unavailable", res.status === 503 && (await res.json()).error === "database_unavailable");

  const noSchema = createPgDbFromRunner(async () => { throw Object.assign(new Error("relation xinli.visits does not exist"), { code: "42P01" }); });
  const h2 = application({ db: noSchema, BackendError, env: () => undefined });
  const r2 = await serveApplication(new Request(BASE + "/api/visits"), h2);
  ok("表没建 → 503，不回 Postgres 原始错误码", r2.status === 503 && (await r2.json()).error === "database_unavailable");

  const boom = createPgDbFromRunner(async () => { throw new Error("boom"); });
  const h3 = application({ db: boom, BackendError, env: () => undefined });
  const r3 = await h3({ request: new Request(BASE + "/api/health") }).then(() => { throw new Error("不该走到"); }).catch(() => "threw");
  ok("routes 抛错由外壳兜住（health 不碰库所以照常 200）", r3 === "threw");
}

console.log("Supabase 网关路径还原 + CORS");
{
  const forms = [
    ["/functions/v1/xinli/api/health", "/functions/v1/app/api/health"],
    ["/xinli/api/health", "/functions/v1/app/api/health"],
    ["/api/health", "/functions/v1/app/api/health"],
    ["/functions/v1/app/api/health", "/functions/v1/app/api/health"],
    ["/xinli", "/functions/v1/app/"],
    ["/xinli/api/admin/stats?x=1", "/functions/v1/app/api/admin/stats?x=1"]
  ];
  for (const [from, want] of forms) {
    const u = new URL(prepareRequest(new Request("https://x.supabase.co" + from)).url);
    const got = u.pathname + u.search;
    ok(`路径还原 ${from}`, got === want, got);
  }
  const bodyKept = await prepareRequest(new Request(BASE + "/api/feedback", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer t" }, body: '{"a":1}' })).json();
  ok("改写路径后请求体与令牌头都还在", bodyKept.a === 1 && prepareRequest(new Request(BASE + "/api/x", { method: "POST", headers: { authorization: "Bearer t" }, body: "{}" })).headers.get("authorization") === "Bearer t");

  const pre = preflight();
  ok("OPTIONS 预检 204 且允许 authorization", pre.status === 204 && pre.headers.get("access-control-allow-methods").includes("POST") && pre.headers.get("access-control-allow-headers").includes("authorization"));
  const wrapped = withCors(Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } }));
  ok("响应补上跨域头且原头没丢", wrapped.headers.get("access-control-allow-origin") === "*" && wrapped.headers.get("cache-control") === "no-store" && wrapped.status === 201);

  const app = makeApp();
  const health = await app.call("/api/health");
  const hj = await health.json();
  ok("从 GitHub Pages 域名能读 health（带 CORS）", health.status === 200 && hj.ok === true && hj.service === "xinli-ligand" && health.headers.get("access-control-allow-origin") === "*");
}

console.log("生成的单文件函数");
{
  let text = "";
  try { text = await Deno.readTextFile(new URL("../supabase/xinli-function.ts", import.meta.url)); } catch { /* 没生成 */ }
  ok("supabase/xinli-function.ts 存在（先跑 dev/build-supabase.mjs）", text.length > 0);
  ok("里面带 npm:postgres 驱动与 Deno.serve 入口", text.includes("import postgres from 'npm:postgres@3.4.5';") && text.includes("Deno.serve("));
  ok("表名走 xinli schema", text.includes("const SCHEMA = 'xinli';"));
  ok("管理员先看 xinli.settings 再看 Secrets", text.includes("settings[name] ?? Deno.env.get(name)"));
  ok("预检与外壳都在", text.includes("serveApplication(request, handle)") && text.includes("if (request.method === 'OPTIONS') return preflight();"));
  ok("单文件体量适合粘贴", text.length > 20000 && text.length < 60000, `实际 ${text.length} 字符`);
}

console.log(`\n${pass} 通过 · ${failed} 失败`);
if (failed) Deno.exit(1);
