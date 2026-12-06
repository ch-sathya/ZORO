import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const production = Boolean(process.env.DATABASE_URL);
if (process.env.ZORO_PRODUCTION === '1' && !production) throw new Error('DATABASE_URL is required in production.');
const pg = production ? (await import('pg')).default : null;
pg?.types.setTypeParser(20, Number);
export const pool = pg ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8, statement_timeout: 15000 }) : null;
export async function schemaQuery(sql) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(82779312)');
    await client.query(sql);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
const scope = new AsyncLocalStorage();
const directory = process.env.ZORO_DATA_DIR || fileURLToPath(new URL('./data/', import.meta.url));

export function database(file) {
  if (!production) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const sqlite = production ? null : new DatabaseSync(join(directory, file));
  let tail = Promise.resolve();
  function serial(fn) {
    if (scope.getStore() === sqlite) return fn();
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }
  function query(sql, args, method) {
    if (sqlite) return serial(() => sqlite.prepare(sql)[method](...args));
    let index = 0;
    let statement = sql.replace(/\?/g, () => '$' + ++index);
    if (statement.includes('INSERT OR IGNORE')) statement = statement.replace('INSERT OR IGNORE', 'INSERT') + ' ON CONFLICT DO NOTHING';
    return (scope.getStore() || pool).query(statement, args).then(result =>
      method === 'run' ? { changes: result.rowCount } : method === 'get' ? result.rows[0] : result.rows);
  }
  async function transaction(fn) {
    if (sqlite) return serial(async () => {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await scope.run(sqlite, fn);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    });
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      const result = await scope.run(connection, fn);
      await connection.query('COMMIT');
      return result;
    } catch (error) {
      await connection.query('ROLLBACK');
      throw error;
    } finally {
      connection.release();
    }
  }
  return {
    transaction,
    exec: (sql, postgres = sql) => sqlite ? serial(() => sqlite.exec(sql)) : schemaQuery(postgres),
    prepare: sql => ({
      get: (...args) => query(sql, args, 'get'),
      all: (...args) => query(sql, args, 'all'),
      run: (...args) => query(sql, args, 'run'),
    }),
  };
}
