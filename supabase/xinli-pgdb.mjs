// Supabase Postgres 适配器：把 routes.mjs 用到的查询接口翻译成参数化 SQL。
// 只在 Supabase 单文件函数里使用；语义与 dev/local-db.mjs 的假数据库一致：
//   成功 { data, count? } / 失败 { data: null, error: { code, status } }。
// 表全部建在独立 schema "xinli" 里，不跟同项目的 app.* / rumi.* 表混。
import postgres from 'npm:postgres@3.4.5';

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

export function createPgDb(connectionString) {
  let sql = null;
  const client = () => {
    if (!sql) {
      sql = postgres(connectionString, { prepare: false, ssl: 'require', max: 2, idle_timeout: 20, connect_timeout: 15 });
    }
    return sql;
  };
  return createPgDbFromRunner((text, values) => client().unsafe(text, values));
}

export function createPgDbFromRunner(run) {
  return { from(table) { return new PgQuery(run, table); } };
}
