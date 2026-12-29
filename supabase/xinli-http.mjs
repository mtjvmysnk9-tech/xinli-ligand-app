// Supabase 版的 HTTP 外壳：网关路径还原、CORS、错误类型。生成单文件函数时内联进 xinli-function.ts。
// 网页在 GitHub Pages（跨域），所以每个响应都带 CORS 头；不带 Cookie，鉴权只靠 Authorization 令牌。

const PREFIX = '/functions/v1/app';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-max-age': '86400',
};

export class BackendError extends Error {
  constructor(code, status) {
    super(code);
    this.name = 'BackendError';
    this.code = code;
    this.status = status;
  }
}

// Supabase 网关可能把路径改写成 /functions/v1/xinli/x、/xinli/x 或只剩 /x；
// routes.mjs 只认 /functions/v1/app/... 这一种，先还原子路径再拼回去。
export function subPathOf(pathname) {
  const prefixes = ['/functions/v1/app', '/functions/v1/xinli', '/app', '/xinli', '/v1/app', '/v1/xinli'];
  for (const prefix of prefixes) {
    if (pathname === prefix) return '/';
    if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  }
  return pathname;
}

export function prepareRequest(request) {
  const url = new URL(request.url);
  const target = `${PREFIX}${subPathOf(url.pathname)}${url.search}`;
  return new Request(new URL(target, url), request);
}

export function withCors(response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function preflight() {
  return new Response(null, { status: 204, headers: CORS });
}

export function jsonError(code, status) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}

// 一次请求的完整外壳：OPTIONS 预检 → 路径还原 → routes 处理 → 统一加 CORS；BackendError 折成 { error } JSON。
export async function serveApplication(request, handle) {
  if (request.method === 'OPTIONS') return preflight();
  try {
    return withCors(await handle({ request: prepareRequest(request) }));
  } catch (error) {
    if (error instanceof BackendError) return jsonError(error.code, error.status);
    console.error('[xinli] unexpected error:', error);
    return jsonError('server_error', 500);
  }
}
