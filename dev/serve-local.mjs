// 本地端到端预览：静态页面（仓库根目录）+ 真 routes.mjs + 真 xinli-pgdb + 假 Postgres 引擎。
// 用法：deno run --allow-read --allow-net --allow-env dev/serve-local.mjs [端口]
// 管理员账号默认 admin / xinli-local-test-2026，可用环境变量 ADMIN_USER / ADMIN_PASS 覆盖。
// 数据只在内存里，重启即清空；它验证前后端链路，不代表真实 Supabase 的权限与网络。
import { application } from "../functions/routes.mjs";
import { BackendError, serveApplication } from "../supabase/xinli-http.mjs";
import { createPgDbFromRunner } from "../supabase/xinli-pgdb.mjs";
import { createEngine } from "./pg-engine.mjs";

const root = new URL("../", import.meta.url);
const port = Number(Deno.args[0] || Deno.env.get("PORT") || 8791);
const origin = `http://127.0.0.1:${port}`;

const settings = {
  ADMIN_USER: (Deno.env.get("ADMIN_USER") || "admin").trim(),
  ADMIN_PASS: Deno.env.get("ADMIN_PASS") || "xinli-local-test-2026",
};
// 云端对话（可选）：本地联调时把 Key / 模型 / 基址（可以指向本地假上游）放进 settings 表。
for (const key of ["DOUBAO_API_KEY", "DOUBAO_MODEL", "DOUBAO_BASE_URL", "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_BASE_URL"]) {
  const value = Deno.env.get(key);
  if (value) settings[key] = value;
}
const engine = createEngine({
  settings: Object.entries(settings).map(([key, value]) => ({ key, value })),
});
const db = createPgDbFromRunner(engine.run);
const handle = application({ db, BackendError, env: (name) => settings[name] ?? Deno.env.get(name) });

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

Deno.serve({ hostname: "127.0.0.1", port, onListen: () => console.log(`本地预览：${origin}/  ·  管理后台：${origin}/admin.html  ·  管理员账号：${settings.ADMIN_USER}`) }, async (incoming) => {
  const url = new URL(incoming.url);
  if (url.pathname.startsWith("/functions/v1/")) {
    const init = { method: incoming.method, headers: incoming.headers };
    if (!["GET", "HEAD"].includes(incoming.method) && incoming.body) {
      const bytes = new Uint8Array(await incoming.arrayBuffer());
      if (bytes.length > 65536) return Response.json({ error: "payload_too_large" }, { status: 413 });
      init.body = bytes;
    }
    const request = new Request(url, init);
    const response = await serveApplication(request, handle);
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    console.log(`${incoming.method} ${url.pathname} -> ${response.status}`);
    return new Response(response.body, { status: response.status, headers });
  }
  try {
    const path = decodeURIComponent(url.pathname);
    if (path.includes("..") || path.includes("\\")) throw new Error("bad path");
    const rel = path.replace(/^\/+/, "") || "index.html";
    const file = new URL(rel, root);
    if (!file.href.startsWith(root.href)) throw new Error("outside root");
    const bytes = await Deno.readFile(file);
    const ext = rel.includes(".") ? rel.slice(rel.lastIndexOf(".")) : "";
    return new Response(bytes, { headers: { "content-type": TYPES[ext] || "application/octet-stream", "cache-control": "no-store" } });
  } catch {
    return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
});
