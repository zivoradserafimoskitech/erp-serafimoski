// Именик на фирми од отворените податоци „Overture Maps“ (слободни и за деловна употреба). Целиот е 13 GB, но се читаат само описите на датотеките
// и деловите за избраната држава: за Македонија околу 65 MB, за десетина секунди. Се чува во сопствена табела, па пребарувањето е веднаш.
import v8 from "node:v8";
import vm from "node:vm";
import { parquetMetadataAsync, parquetReadObjects, type FileMetaData, type RowGroup } from "hyparquet";
import { decompress } from "fzstd";
import { kvJson, kvPut, q, tx } from "./prospect-db";
import { sourceBytes } from "./prospect-http";
import { ACTIVITY_KEYS, DIRECTORY_COUNTRIES, mergeFirms, phoneKey, searchKey, stem, toFirm, type ActivityKey, type DirectoryFirm, type PlaceRow } from "@contracts/prospects";

export const DIRECTORY = "Именикот на фирми";
const BASE = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/";
const STATE_KEY = "prospects:directory";
/** Новото издание излегува месечно; почесто од ова не се презема само. */
const REFRESH_DAYS = 35;

export type DirectoryState = {
  countries: Record<string, { rows: number; release: string; loadedAt: string }>;
  running?: { country: string; startedAt: string; step: string; tries: number } | null;
  error?: { country: string; message: string; at: string } | null;
};
let live: { country: string; step: string } | null = null;

/** Запишаната состојба, усогласена со табелата: по враќање на бекап именикот е празен, иако состојбата вели „вчитан“. */
async function readState(): Promise<DirectoryState> {
  const s = (await kvJson<DirectoryState>(STATE_KEY)) ?? { countries: {} };
  const have = new Set((await q(`SELECT DISTINCT country FROM firm_directory`)).map((r) => r.country as string));
  return { ...s, countries: Object.fromEntries(Object.entries(s.countries ?? {}).filter(([c]) => have.has(c))) };
}
export async function directoryState(): Promise<DirectoryState> {
  const reading = !!live; let s = await readState();
  if (reading && !live) s = await readState(); // завршило токму додека се читаше состојбата
  // „се вчитува“ важи само додека овој процес навистина чита; ако серверот се рестартирал, вчитувањето е прекинато
  return { ...s, running: live ? { startedAt: new Date().toISOString(), tries: 1, ...s.running, country: live.country, step: live.step } : null, error: s.error ?? (!live && s.running ? { country: s.running.country, message: "Вчитувањето беше прекинато", at: s.running.startedAt } : null) };
}

const listXml = async (params: Record<string, string>) => new TextDecoder().decode(await sourceBytes(DIRECTORY, `${BASE}?${new URLSearchParams(params)}`));
/** Најновото издание, пр. „2026-12-16.0“. */
export async function latestRelease(): Promise<string> {
  const all = [...(await listXml({ "list-type": "2", prefix: "release/", delimiter: "/" })).matchAll(/<Prefix>release\/(\d{4}-\d{2}-\d{2}[^/<]*)\/<\/Prefix>/g)].map((m) => m[1]).sort();
  if (!all.length) throw new Error(`${DIRECTORY}: нема достапно издание`);
  return all[all.length - 1];
}

const partFile = (key: string, byteLength: number) => ({
  byteLength, slice: (from: number, to = byteLength) => sourceBytes(DIRECTORY, BASE + key, { range: `bytes=${from}-${to - 1}` }),
});
/** Најмал/најголем агол на делот, од описот на датотеката. */
function edge(g: RowGroup, column: string, side: "min_value" | "max_value"): number {
  const v = g.columns.find((c) => c.meta_data?.path_in_schema.join(".") === column)?.meta_data?.statistics?.[side];
  return typeof v === "number" ? v : NaN;
}
const COLUMNS = ["id", "confidence", "websites", "emails", "socials", "phones", "names", "addresses", "operating_status", "taxonomy", "bbox"];
let gc: (() => void) | null | undefined;
/**
 * Пауза меѓу деловите: другите барања добиваат ред, а потрошената меморија се ослободува веднаш.
 * Без ова читањето остава стотици MB привремени податоци, а серверот има вкупно 512 MB.
 */
async function breathe() {
  await new Promise<void>((r) => setImmediate(r));
  const m = process.memoryUsage(); if (m.heapTotal + m.external < 130e6) return;
  if (gc === undefined) try { v8.setFlagsFromString("--expose-gc"); gc = vm.runInNewContext("gc") as () => void; } catch { gc = null; }
  gc?.();
}

/** Ги чита сите записи за државата; `each` добива дел по дел, за во меморија да не стои сè одеднаш. */
export async function readPlaces(release: string, country: string, each: (rows: PlaceRow[]) => void, step: (s: string) => void = () => {}) {
  const box = DIRECTORY_COUNTRIES[country].box;
  const files = [...(await listXml({ "list-type": "2", prefix: `release/${release}/theme=places/type=place/` })).matchAll(/<Key>([^<]+)<\/Key>[\s\S]*?<Size>(\d+)<\/Size>/g)].map((m) => ({ key: m[1], size: Number(m[2]) }));
  if (!files.length) throw new Error(`${DIRECTORY}: изданието ${release} е празно`);
  const parts: { file: ReturnType<typeof partFile>; group: RowGroup; schema: FileMetaData["schema"] }[] = [];
  for (const [i, f] of files.entries()) {
    step(`Читам содржина ${i + 1} од ${files.length}`);
    const file = partFile(f.key, f.size), meta = await parquetMetadataAsync(file, { initialFetchSize: 3_400_000, geoparquet: false });
    for (const g of meta.row_groups) {
      const x0 = edge(g, "bbox.xmin", "min_value"), y0 = edge(g, "bbox.ymin", "min_value"), x1 = edge(g, "bbox.xmax", "max_value"), y1 = edge(g, "bbox.ymax", "max_value");
      if (x0 <= box[2] && x1 >= box[0] && y0 <= box[3] && y1 >= box[1]) parts.push({ file, group: g, schema: meta.schema });
    }
    await breathe();
  }
  for (const [i, p] of parts.entries()) {
    step(`Читам фирми ${i + 1} од ${parts.length}`);
    const rows = (await parquetReadObjects({
      file: p.file, geoparquet: false, columns: COLUMNS, metadata: { version: 2, schema: p.schema, num_rows: p.group.num_rows, row_groups: [p.group], metadata_length: 0 },
      compressors: { ZSTD: (input: Uint8Array, length: number) => decompress(input, new Uint8Array(length)) },
    })) as unknown as PlaceRow[];
    each(rows.filter((r) => r.addresses?.[0]?.country === country));
    await breathe();
  }
}

/** Ги заменува фирмите од таа држава со новите, одеднаш; додека трае, се пребаруваат старите. */
export async function saveDirectory(country: string, release: string, firms: DirectoryFirm[]) {
  await tx(async (run) => {
    await run(`DELETE FROM firm_directory WHERE country = $1`, [country]);
    for (let i = 0; i < firms.length; i += 1000) {
      const rows = firms.slice(i, i + 1000).map((f) => ({
        id: f.id, country, name: f.name, name_key: f.nameKey, search: f.search, activity: f.activity, city: f.city, area: f.area, address: f.address, phone: f.phone, phone_key: phoneKey(f.phone),
        email: f.email, website: f.website, social: f.social, score: f.score, release,
      }));
      await run(`INSERT INTO firm_directory (id, country, name, name_key, search, activity, city, area, address, phone, phone_key, email, website, social, score, release)
        SELECT id, country, name, name_key, search, activity, city, area, address, phone, phone_key, email, website, social, score, release
        FROM jsonb_to_recordset($1::jsonb) AS x(id text, country text, name text, name_key text, search text, activity text, city text, area text, address text, phone text, phone_key text, email text, website text, social text, score real, release text)
        ON CONFLICT (id) DO NOTHING`, [JSON.stringify(rows)]);
    }
  });
  await q(`ANALYZE firm_directory`).catch(() => null);
}

/** Вчитува една држава. Состојбата се запишува пред почеток, па прекинато вчитување не се повторува само во круг. */
export async function loadDirectory(country: string): Promise<{ rows: number; release: string }> {
  if (!DIRECTORY_COUNTRIES[country]) throw new Error("Непозната држава");
  if (live) throw new Error(`Веќе се вчитува: ${DIRECTORY_COUNTRIES[live.country].label}`);
  live = { country, step: "Почнувам" };
  const before = await readState().catch((e) => { live = null; throw e; });
  const tries = before.running?.country === country ? before.running.tries + 1 : 1;
  try {
    await kvPut(STATE_KEY, { ...before, running: { country, startedAt: new Date().toISOString(), step: "", tries }, error: null } satisfies DirectoryState);
    const release = await latestRelease(), found: DirectoryFirm[] = [];
    await readPlaces(release, country, (rows) => { for (const r of rows) { const f = toFirm(r, country); if (f) found.push(f); } }, (s) => { if (live) live.step = s; });
    live.step = "Запишувам";
    const firms = mergeFirms(found);
    if (!firms.length) throw new Error("Во именикот нема фирми за оваа држава");
    await saveDirectory(country, release, firms);
    await kvPut(STATE_KEY, { ...before, countries: { ...before.countries, [country]: { rows: firms.length, release, loadedAt: new Date().toISOString() } }, running: null, error: null } satisfies DirectoryState);
    return { rows: firms.length, release };
  } catch (e: any) {
    await kvPut(STATE_KEY, { ...before, running: null, error: { country, message: String(e?.message ?? e).slice(0, 300), at: new Date().toISOString() } } satisfies DirectoryState).catch(() => null);
    throw e;
  } finally { live = null; }
}

/** Која држава треба (повторно) да се вчита сама: избрана, а ја нема, или постара од месец и половина со ново издание. */
export async function directoryDue(countries: string[], now = new Date()): Promise<string | null> {
  if (live) return null;
  const s = await readState();
  // по два прекини (серверот паднал додека читал) се чека рачно вчитување
  if (s.running && s.running.tries >= 2) return null;
  if (s.error && now.getTime() - Date.parse(s.error.at) < 20 * 3600_000) return null;
  const old = countries.filter((c) => DIRECTORY_COUNTRIES[c]).find((c) => { const x = s.countries[c]; return !x || now.getTime() - Date.parse(x.loadedAt) > REFRESH_DAYS * 86_400_000; });
  if (!old) return null;
  if (s.countries[old] && (await latestRelease()) === s.countries[old].release) {
    await kvPut(STATE_KEY, { ...s, countries: { ...s.countries, [old]: { ...s.countries[old], loadedAt: now.toISOString() } } } satisfies DirectoryState); // нема поново издание
    return null;
  }
  return old;
}

export type DirectoryRow = Pick<DirectoryFirm, "id" | "country" | "name" | "activity" | "city" | "address" | "phone" | "email" | "website" | "social"> & { nameKey: string; area: string | null };
export const mapDirectory = (r: any): DirectoryRow => ({
  id: r.id, country: r.country, name: r.name, nameKey: r.name_key, activity: r.activity as ActivityKey, city: r.city, area: r.area, address: r.address, phone: r.phone, email: r.email, website: r.website, social: r.social,
});

export type DirectoryFilter = { text?: string; activities?: string[]; town?: string; country: string; contact?: boolean; limit?: number; offset?: number };
/** Услов за пребарување: секој збор мора да е почеток на збор во името или местото. */
export function directoryWhere(f: DirectoryFilter, p: unknown[]): string {
  const w = [`d.country = $${p.push(f.country)}`];
  const acts = (f.activities ?? []).filter((a) => (ACTIVITY_KEYS as string[]).includes(a)); if (acts.length) w.push(`d.activity = ANY($${p.push(acts)}::text[])`);
  if (f.town) w.push(f.country === "MK" ? `d.area = $${p.push(f.town)}` : `(' ' || d.search) LIKE $${p.push(`% ${searchKey(f.town)}%`)}`);
  if (f.contact) w.push(`(d.phone IS NOT NULL OR d.email IS NOT NULL)`);
  const words = (f.text ?? "").split(/[\s,;/]+/).filter(Boolean).slice(0, 6).map(stem).filter(Boolean), joined = searchKey(f.text).replace(/ /g, "");
  if (words.length) {
    const each = words.map((x) => `(' ' || d.search) LIKE $${p.push(`% ${x}%`)}`).join(" AND ");
    w.push(joined.length >= 5 ? `((${each}) OR replace(d.search, ' ', '') LIKE $${p.push(`%${joined}%`)})` : `(${each})`); // „alu plast“ го наоѓа и „Aluplast“
  }
  return w.join(" AND ");
}
export async function searchDirectory(f: DirectoryFilter): Promise<{ total: number; rows: DirectoryRow[] }> {
  const p: unknown[] = [], w = directoryWhere(f, p);
  const total = Number((await q(`SELECT COUNT(*)::int AS n FROM firm_directory d WHERE ${w}`, p))[0]?.n ?? 0);
  const rows = total ? await q(`SELECT d.* FROM firm_directory d WHERE ${w} ORDER BY d.score DESC, d.name, d.id LIMIT $${p.push(Math.min(200, f.limit ?? 50))} OFFSET $${p.push(f.offset ?? 0)}`, p) : [];
  return { total, rows: rows.map(mapDirectory) };
}

/** Запис од именикот за фирма позната по име и место: само ако е единствен таму, за да не ѝ се припише туѓ телефон. */
export async function lookupFirm(key: string, place: string | null, country = "MK"): Promise<DirectoryRow | null> {
  const letters = key.replace(/ /g, "").length; if (letters < 4) return null;
  const rows = (await q(`SELECT * FROM firm_directory WHERE country = $1 AND (name_key = $2 OR name_key LIKE $2 || ' %') ORDER BY score DESC LIMIT 40`, [country, key])).map(mapDirectory);
  const at = searchKey(place), near = at ? rows.filter((r) => searchKey(r.area) === at || searchKey(r.city) === at) : rows;
  const same = near.filter((r) => r.nameKey === key), longer = near.filter((r) => r.nameKey !== key);
  // подолго име („Металпромет - Цветан“) се прифаќа само за препознатливо име, и само ако нема исто
  const pick = same.length === 1 ? same[0] : !same.length && longer.length === 1 && (key.includes(" ") || letters >= 8) ? longer[0] : null;
  return pick && (at || key.includes(" ")) && (pick.phone || pick.email) ? pick : null;
}
