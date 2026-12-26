// Барања кон јавните извори за „Најди клиенти“: едно по едно по извор, со пауза и со кеш, без податоци за нас.
// Во барањата никогаш не оди име на фирма, корисник или е-пошта.

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
let fetcher: Fetcher = (url, init) => fetch(url, init);
let pauseMs = 350;
/** Само за тестови: снимени одговори наместо мрежа. */
export function setProspectFetch(f: Fetcher | null, pause = 0) {
  fetcher = f ?? ((url, init) => fetch(url, init)); pauseMs = f ? pause : 350; cache.clear();
}

export class SourceError extends Error {
  source: string;
  constructor(source: string, detail: string) { super(`${source} не одговори (${detail}). Пробај пак за некоја минута.`); this.source = source; }
}

const HEADERS = { "user-agent": "erp-leads/1.0", accept: "application/json" };
const sleep = (ms: number) => (ms > 0 ? new Promise<void>((r) => setTimeout(r, ms)) : Promise.resolve());

/** Најмногу две барања истовремено по извор, со пауза меѓу нив, за да не ги оптоваруваме јавните сервери. */
const LANES = 2;
const lanes = new Map<string, Promise<unknown>[]>(), waiting = new Map<string, number[]>();
function queued<T>(source: string, run: () => Promise<T>): Promise<T> {
  const l = lanes.get(source) ?? Array.from({ length: LANES }, () => Promise.resolve() as Promise<unknown>); lanes.set(source, l);
  const w = waiting.get(source) ?? l.map(() => 0); waiting.set(source, w);
  const i = w.indexOf(Math.min(...w)); w[i]++;
  const p = l[i].then(run);
  l[i] = p.catch(() => null).then(() => sleep(pauseMs)).then(() => { w[i]--; });
  return p;
}

/** JSON од извор; при прекин се пробува уште еднаш, потоа јасна порака. */
export function sourceJson<T>(source: string, url: string, init: RequestInit = {}, timeout = 30_000): Promise<T> {
  return queued(source, async () => {
    let last = "";
    for (let i = 0; i < 2; i++) {
      if (i) await sleep(pauseMs * 6);
      try {
        const r = await fetcher(url, { ...init, headers: { ...HEADERS, ...(init.headers as Record<string, string>) }, signal: AbortSignal.timeout(timeout) });
        if (r.ok) return (await r.json()) as T;
        last = String(r.status); if (r.status < 500 && r.status !== 429) break;
      } catch (e: any) { last = e?.name === "TimeoutError" ? "нема одговор навреме" : e instanceof SyntaxError ? "неочекуван одговор" : "нема врска"; }
    }
    throw new SourceError(source, last);
  });
}
/** Дел од датотека (или текст) без редица: за именикот, што се чита на парчиња. */
export async function sourceBytes(source: string, url: string, headers: Record<string, string> = {}, timeout = 60_000): Promise<ArrayBuffer> {
  let last = "";
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(1500 * i);
    try {
      const r = await fetcher(url, { headers: { "user-agent": HEADERS["user-agent"], ...headers }, signal: AbortSignal.timeout(timeout) });
      if (r.ok) return await r.arrayBuffer();
      last = String(r.status); if (r.status < 500 && r.status !== 429) break;
    } catch (e: any) { last = e?.name === "TimeoutError" ? "нема одговор навреме" : "нема врска"; }
  }
  throw new SourceError(source, last);
}

const cache = new Map<string, { until: number; value: Promise<unknown> }>();
/** Ист одговор за истото прашање во тој рок; неуспешно барање не се памети. */
export function cached<T>(key: string, minutes: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now(), hit = cache.get(key);
  if (hit && hit.until > now) return hit.value as Promise<T>;
  if (cache.size > 400) for (const [k, v] of cache) if (v.until <= now || cache.size > 300) cache.delete(k);
  const value = load(); cache.set(key, { until: now + minutes * 60_000, value });
  value.catch(() => cache.delete(key));
  return value;
}
