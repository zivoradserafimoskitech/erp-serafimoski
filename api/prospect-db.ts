// Заеднички помошници за „Најди клиенти“: база, мали записи во app_kv, трансакција.
import type { PoolClient } from "pg";
import { getPool } from "./queries/connection";

export type Run = (text: string, params?: unknown[]) => Promise<any[]>;
export const q: Run = async (text, params = []) => (await getPool().query(text, params as any[])).rows as any[];

export async function kvJson<T>(key: string): Promise<T | null> {
  const raw = (await q(`SELECT value FROM app_kv WHERE key = $1`, [key]))[0]?.value;
  try { return raw ? (JSON.parse(raw) as T) : null; } catch { return null; }
}
export async function kvPut(key: string, value: unknown) {
  await q(`INSERT INTO app_kv (key, value, updated_at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, JSON.stringify(value)]);
}

/** Сè или ништо: при грешка базата останува каква што била. */
export async function tx<T>(work: (run: Run) => Promise<T>): Promise<T> {
  const client: PoolClient = await getPool().connect();
  try {
    await client.query("BEGIN");
    const out = await work(async (text, params = []) => (await client.query(text, params as any[])).rows as any[]);
    await client.query("COMMIT");
    return out;
  } catch (e) { await client.query("ROLLBACK").catch(() => null); throw e; } finally { client.release(); }
}
