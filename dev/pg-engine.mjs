// 假 Postgres 引擎：按 supabase/xinli-pgdb.mjs 生成的那三种 SQL 形态解释执行。
// 只用于本地回归（dev/test-supabase.mjs）与本地预览（dev/serve-local.mjs），不代表真实 Postgres 的全部行为。
// 它证明 SQL 生成与语义对得上；真实权限、网络与冷启动仍要线上复验。

export const PK = { visits: "id", feedback: "id", users: "username", sessions: "token_hash", settings: "key" };

export function pgError(message, code) {
  const error = new Error(message);
  if (code) error.code = code;
  return error;
}

export function createEngine(seed = {}) {
  const tables = {};
  for (const name of Object.keys(PK)) tables[name] = (seed[name] || []).map(row => ({ ...row }));
  const log = [];

  const parseWhere = (text, values) => {
    const preds = [];
    for (const clause of text.split(" and ")) {
      const m = /^\s*"([A-Za-z_][A-Za-z0-9_]*)" (=|<) \$(\d+)\s*$/.exec(clause);
      if (!m) throw pgError(`假引擎看不懂 where：${clause}`);
      preds.push([m[1], m[2], Number(m[3])]);
    }
    return row => preds.every(([col, op, idx]) => {
      const left = row[col] === undefined ? null : row[col];
      const right = values[idx - 1];
      return op === "=" ? left === right : String(left) < String(right);
    });
  };

  const colsOf = part => part.split(", ").map(c => c.replace(/"/g, ""));

  async function run(text, values = []) {
    log.push({ text, values });
    let m;
    if ((m = /^select (.+?) from "xinli"\."(\w+)"(.*)$/.exec(text))) {
      const [colsPart, table, rest] = [m[1], m[2], m[3]];
      if (!tables[table]) throw pgError(`表不存在：xinli.${table}`, "42P01");
      const wi = rest.indexOf(" where "), oi = rest.indexOf(" order by "), li = rest.indexOf(" limit ");
      const wherePart = wi >= 0 ? rest.slice(wi + 7, oi >= 0 ? oi : li >= 0 ? li : rest.length) : null;
      const orderPart = oi >= 0 ? rest.slice(oi + 10, li >= 0 ? li : rest.length) : null;
      const limitPart = li >= 0 ? rest.slice(li + 7) : null;
      const match = wherePart ? parseWhere(wherePart, values) : () => true;
      let rows = tables[table].filter(match);
      const total = rows.length;
      if (orderPart) {
        const om = /^"([A-Za-z_][A-Za-z0-9_]*)" (asc|desc)$/.exec(orderPart);
        if (!om) throw pgError(`假引擎看不懂 order by：${orderPart}`);
        const dir = om[2] === "asc" ? 1 : -1;
        rows = rows.slice().sort((a, b) => (String(a[om[1]] ?? "") < String(b[om[1]] ?? "") ? -1 : String(a[om[1]] ?? "") > String(b[om[1]] ?? "") ? 1 : 0) * dir);
      }
      if (limitPart !== null) rows = rows.slice(0, Math.max(0, Number(limitPart)));
      const wantTotal = /, count\(\*\) over \(\) as __total$/.test(colsPart);
      const cols = wantTotal ? colsOf(colsPart.replace(/, count\(\*\) over \(\) as __total$/, "")) : colsPart === "*" ? null : colsOf(colsPart);
      return rows.map(row => {
        const out = {};
        if (cols) for (const c of cols) out[c] = row[c] === undefined ? null : row[c];
        else for (const [k, v] of Object.entries(row)) out[k] = v;
        if (wantTotal) out.__total = String(total);
        return out;
      });
    }
    if ((m = /^insert into "xinli"\."(\w+)" \(([^)]*)\) values \(([^)]*)\)$/.exec(text))) {
      const table = m[1];
      if (!tables[table]) throw pgError(`表不存在：xinli.${table}`, "42P01");
      const cols = colsOf(m[2]);
      const marks = m[3].split(", ").map(x => Number(x.slice(1)));
      if (cols.length !== marks.length) throw pgError("假引擎：列数与占位符数不一致");
      const row = {};
      cols.forEach((c, i) => { row[c] = values[marks[i] - 1] === undefined ? null : values[marks[i] - 1]; });
      const pk = PK[table];
      if (tables[table].some(r => r[pk] === row[pk])) throw pgError("duplicate key value violates unique constraint", "23505");
      tables[table].push(row);
      return [];
    }
    if ((m = /^delete from "xinli"\."(\w+)"(?: where (.+))?$/.exec(text))) {
      const table = m[1];
      if (!tables[table]) throw pgError(`表不存在：xinli.${table}`, "42P01");
      const match = m[2] ? parseWhere(m[2], values) : () => true;
      tables[table] = tables[table].filter(row => !match(row));
      return [];
    }
    throw pgError(`假引擎看不懂的语句：${text}`);
  }

  return { run, tables, log };
}
