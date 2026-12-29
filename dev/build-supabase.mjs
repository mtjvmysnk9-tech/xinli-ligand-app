// 生成 supabase/xinli-function.ts —— 粘到 Supabase Edge Functions 的单文件函数（函数名 xinli，代码文件名 index.ts）。
// 用法：deno run --allow-read --allow-write dev/build-supabase.mjs
// 路由逻辑只维护 functions/routes.mjs 一份；改完重新跑本脚本，不要手改生成物。
const root = new URL('..', import.meta.url);

const MODULES = ['supabase/xinli-http.mjs', 'supabase/xinli-pgdb.mjs', 'functions/routes.mjs'];
const POSTGRES_IMPORT = "import postgres from 'npm:postgres@3.4.5';";

const HEADER = `// @ts-nocheck
// 心理韧带 · Supabase Edge Function（单文件；函数名 xinli，代码文件名 index.ts）
// 由 deno run --allow-read --allow-write dev/build-supabase.mjs 生成，请勿手改；
// 改动请回到 functions/routes.mjs 或 supabase/*.mjs 后重新生成。
`;

async function read(path) {
  return await Deno.readTextFile(new URL(path, root));
}

function strip(source, label, seen) {
  const lines = [];
  for (const line of source.split('\n')) {
    if (/^import\s/.test(line)) {
      if (!/;\s*$/.test(line)) throw new Error(`${label}: 不支持多行 import`);
      continue;
    }
    if (/^export\s+default\b/.test(line)) throw new Error(`${label}: 不支持 export default`);
    lines.push(line.replace(/^export\s+/, ''));
  }
  const code = lines.join('\n').trimEnd();
  for (const match of code.matchAll(/^(?:async\s+function|function|class|const|let)\s+([A-Za-z_$][\w$]*)/gm)) {
    const name = match[1];
    if (seen.has(name)) throw new Error(`顶层命名重复：${name}（${seen.get(name)} 与 ${label}）`);
    seen.set(name, label);
  }
  return code;
}

function boot() {
  return `// ---------- 启动 ----------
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
`;
}

async function build() {
  const seen = new Map();
  const chunks = [];
  for (const path of MODULES) chunks.push(strip(await read(path), path, seen));
  const out = [HEADER, POSTGRES_IMPORT, '', chunks.join('\n\n'), '', boot()].join('\n');
  await Deno.writeTextFile(new URL('supabase/xinli-function.ts', root), out);
  console.log(`supabase/xinli-function.ts  ${out.length} chars`);
}

await build();
