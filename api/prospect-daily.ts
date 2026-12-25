// Секојдневно барање нови клиенти: огласи, планови и договори по нашите зборови, европски огласи и неколку фирми од именикот.
// Се пушта еднаш дневно (по 6 ч.) и со копчето „Барај сега“. Извор што не одговорил не ги запира другите.
import { z } from "zod";
import { kvJson, kvPut, q } from "./prospect-db";
import { mkToday } from "./today";
import { directoryDue, loadDirectory, mapDirectory } from "./prospect-directory";
import { searchContracts, searchNotices, searchPlans } from "./prospect-tenders";
import { searchTedOpen, searchTedWinners } from "./prospect-ted";
import { fromDirectory, fromNotice, fromPlan, fromTedOpen, fromTedWinner, fromWinner, withContact, type FindWithLookup } from "./prospect-finds";
import { addFinds, expireOld, fillFromDirectory, isRefused, loadKnown } from "./prospects";
import { ACTIVITY_KEYS, DEFAULT_SETTINGS, DIRECTORY_CODES, groupContracts, pickFinds, PRODUCT_KEYS, TED_CODES, type ActivityKey, type Contract, type Find, type ProductGroup, type ProspectSettings } from "@contracts/prospects";

const SETTINGS_KEY = "prospects:settings", RUN_KEY = "prospects:run";
/** Непрегледани фирми од именикот на кои се запира додавањето нови. */
export const PENDING_LIMIT = 30;
const RUN_HOUR = 6;
/** Кој барал, кога не е човек: само тогаш се праќа известување. */
export const AUTO = "програмата";

const words = z.array(z.string().trim().min(3, "Зборот мора да има барем 3 букви").max(60)).max(15, "Најмногу 15 зборови");
export const prospectSettingsSchema = z.object({
  enabled: z.boolean(), words, activities: z.array(z.enum(ACTIVITY_KEYS as [ActivityKey, ...ActivityKey[]])), towns: z.array(z.string().max(60)).max(40), perDay: z.number().int().min(0).max(20),
  countries: z.array(z.enum(DIRECTORY_CODES as [string, ...string[]])).max(6), products: z.array(z.enum(PRODUCT_KEYS as [ProductGroup, ...ProductGroup[]])), tedCountries: z.array(z.enum(TED_CODES as [string, ...string[]])).max(12), owner: z.string().trim().max(160),
});
export async function getSettings(): Promise<ProspectSettings> {
  const r = prospectSettingsSchema.partial().safeParse((await kvJson(SETTINGS_KEY)) ?? {});
  return { ...DEFAULT_SETTINGS, ...(r.success ? (r.data as Partial<ProspectSettings>) : {}) };
}
export const saveSettings = (s: ProspectSettings) => kvPut(SETTINGS_KEY, { ...s, words: [...new Set(s.words.map((w) => w.trim()).filter(Boolean))] });

export type RunState = { day: string; startedAt: string; finishedAt: string | null; by: string; added: number; updated: number; problems: string[]; note: string | null };
let progress: { step: string; done: number; total: number } | null = null;
export const runProgress = () => progress;
export async function lastRun(): Promise<RunState | null> {
  const running = !!progress; let r = await kvJson<RunState>(RUN_KEY);
  if (running && !progress) r = await kvJson<RunState>(RUN_KEY); // завршило токму додека се читаше
  // серверот се рестартирал среде барање → „прекинато“, не „се бара“
  return r && !r.finishedAt && !progress ? { ...r, finishedAt: r.startedAt, note: "Барањето беше прекинато пред крај" } : r;
}

const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Неколку фирми од именикот по избраните дејности и места, наизменично по дејност, со телефон, што уште ги нема кај нас ни меѓу штотуку најдените (`found`). */
export async function directoryPicks(s: ProspectSettings, today: string, count: number, found: Find[] = []): Promise<Find[]> {
  if (count <= 0 || !s.activities.length || !s.countries.length) return [];
  const rows = (await q(`SELECT * FROM (
      SELECT d.*, ROW_NUMBER() OVER (PARTITION BY d.activity ORDER BY d.score DESC, md5(d.id || $4)) AS rn FROM firm_directory d
      WHERE d.country = ANY($1::text[]) AND d.activity = ANY($2::text[]) AND d.phone IS NOT NULL AND (cardinality($3::text[]) = 0 OR d.country <> 'MK' OR d.area = ANY($3::text[]))
        AND NOT EXISTS (SELECT 1 FROM prospect_events e WHERE e.ref = 'd:' || d.id)
    ) x WHERE rn <= $5 ORDER BY rn, md5(activity || $4)`, [s.countries, s.activities, s.towns, today, Math.max(40, count * 6)])).map(mapDirectory);
  const known = await loadKnown(), out: Find[] = [];
  for (const f of found) known.add(f, { id: 0, status: "new" });
  for (const r of rows) {
    if (out.length >= count) break;
    const f = fromDirectory(r), k = known.find(f);
    if (k.customer || k.prospect) continue;
    known.add(f, { id: 0, status: "new" }); out.push(f);
  }
  return out;
}

/** Едно барање низ сите извори. Враќа колку се додадени; напредокот се гледа во runProgress(). */
export async function runSearch(by: string, opts: { today?: string } = {}): Promise<RunState> {
  if (progress) throw new Error("Веќе се бара. Почекај да заврши.");
  progress = { step: "Почнувам", done: 0, total: 1 };
  const today = opts.today ?? mkToday(), startedAt = new Date().toISOString();
  const state: RunState = { day: today, startedAt, finishedAt: null, by, added: 0, updated: 0, problems: [], note: null };
  try {
    const s = await getSettings(), before = await kvJson<RunState>(RUN_KEY);
    await kvPut(RUN_KEY, state); // прво се означува: ако серверот падне на половина, не почнува одново во круг
    // договорите се објавуваат со задоцнување, па се гледа и малку наназад; прв пат два месеца
    const since = before?.finishedAt && before.day > shift(today, -45) ? shift(before.day, -21) : shift(today, -60);
    const finds: FindWithLookup[] = [], contracts = new Map<string, Contract>(), broken = new Map<string, number>();
    const jobs: { source: string; step: string; run: () => Promise<void> }[] = [];
    for (const w of s.words) {
      jobs.push({ source: "огласи", step: `Отворени огласи: ${w}`, run: async () => { finds.push(...(await searchNotices(w, today)).map(fromNotice)); } });
      jobs.push({ source: "планови", step: `Планирани набавки: ${w}`, run: async () => { finds.push(...(await searchPlans(w, today)).map(fromPlan)); } });
      jobs.push({ source: "договори", step: `Склучени договори: ${w}`, run: async () => { for (const c of await searchContracts(w, since)) contracts.set(`${c.id}:${c.winner}`, c); } });
    }
    if (s.products.length && s.tedCountries.length) {
      jobs.push({ source: "TED", step: "Европски огласи", run: async () => { finds.push(...spread((await searchTedOpen(s.products, s.tedCountries, shift(today, 7))).map(fromTedOpen), 6)); } });
      jobs.push({ source: "TED", step: "Фирми што добиле работа во Европа", run: async () => { finds.push(...spread((await searchTedWinners(s.products, s.tedCountries, shift(today, before?.finishedAt ? -14 : -30))).filter((x) => x.email || x.phone).map(fromTedWinner), 6)); } });
    }
    progress.total = jobs.length + 2;
    // по две барања истовремено; ако ист извор двапати не одговори, другите прашања до него се прескокнуваат
    const queue = [...jobs];
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let j = queue.shift(); j; j = queue.shift()) {
        if ((broken.get(j.source) ?? 0) < 2) {
          if (progress) progress.step = j.step;
          try { await j.run(); } catch (e: any) { broken.set(j.source, (broken.get(j.source) ?? 0) + 1); const m = String(e?.message ?? e).slice(0, 200); if (!state.problems.includes(m)) state.problems.push(m); }
        }
        if (progress) progress.done++;
      }
    }));
    progress.step = "Проверувам што е ново";
    finds.push(...groupContracts([...contracts.values()], "winner").filter((w) => w.legalName).map(fromWinner));
    const refs = new Set((await q(`SELECT ref FROM prospect_events WHERE ref = ANY($1::text[])`, [finds.map((f) => f.ref)])).map((r) => r.ref as string));
    const known = await loadKnown();
    // клиент што добил договор не е нов клиент; фирма означена „Не е за нас“ не се нуди повторно (установа да, со нов оглас)
    const fresh = finds.filter((f) => { if (refs.has(f.ref)) return false; const k = known.find(f); return !isRefused(k.prospect?.status, f) && !(k.customer && f.kind === "won"); });
    const limits: Partial<Record<Find["kind"], number>> = { notice: 24, plan: 12, won: 14 };
    const chosen = (Object.keys(limits) as Find["kind"][]).flatMap((k) => pickFinds(fresh.filter((f) => f.kind === k), limits[k]!)) as FindWithLookup[];
    progress.done++;
    const ready: Find[] = [];
    for (let i = 0; i < chosen.length; i += 2) {
      progress.step = `Барам контакти: ${i + 1} од ${chosen.length}`;
      ready.push(...(await Promise.all(chosen.slice(i, i + 2).map(async (f) => fillFromDirectory(await withContact(f))))));
    }
    const pending = Number((await q(`SELECT COUNT(*)::int AS n FROM prospects WHERE status = 'new' AND kind = 'directory'`))[0].n);
    const room = Math.max(0, PENDING_LIMIT - pending);
    if (!room && s.perDay) state.note = `Има ${pending} непрегледани фирми од именикот, па не се додаваат нови додека не се прегледаат.`;
    ready.push(...(await directoryPicks(s, today, Math.min(room, s.perDay), ready)));
    await expireOld(today);
    const r = await addFinds(ready, { mode: "suggest", by: AUTO });
    state.added = r.added.length; state.updated = r.updated.length;
    if (by === AUTO && r.added.length + r.updated.length) await notify(today, r.added.length + r.updated.length, s.owner || null);
    state.finishedAt = new Date().toISOString();
    await kvPut(RUN_KEY, state);
    return state;
  } catch (e: any) {
    state.finishedAt = new Date().toISOString(); state.problems.push(String(e?.message ?? e).slice(0, 200));
    await kvPut(RUN_KEY, state).catch(() => null);
    throw e;
  } finally { progress = null; }
}
/** По неколку од секоја држава, за да не се сите од една. */
function spread(list: Find[], max: number): Find[] {
  const by = new Map<string, Find[]>(); for (const f of list) by.set(f.country, [...(by.get(f.country) ?? []), f]);
  const out: Find[] = []; for (let i = 0; out.length < max && [...by.values()].some((l) => l.length > i); i++) for (const l of by.values()) if (l[i] && out.length < max) out.push(l[i]);
  return out;
}

const plural = (n: number, one: string, many: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : many}`;
async function notify(today: string, n: number, owner: string | null) {
  await q(`INSERT INTO crm_notifications (recipient, kind, title, link, dedupe_key) VALUES ($1,'prospects_found',$2,'/najdi-klienti',$3)
    ON CONFLICT (dedupe_key) DO UPDATE SET title = EXCLUDED.title, read_at = NULL, created_at = now()`, [owner, `Најдени се ${plural(n, "можен клиент", "можни клиенти")}. Прегледај ги предлозите.`, `prospects:${today}`]);
}
/** „Денес за јавување“ по продавач; вчерашното известување се гаси. */
export async function notifyDue(today: string) {
  const rows = await q(`SELECT NULLIF(TRIM(owner), '') AS owner, COUNT(*)::int AS n FROM prospects WHERE status IN ('todo','contacted') AND next_date <= $1::date GROUP BY 1`, [today]);
  for (const r of rows) await q(`INSERT INTO crm_notifications (recipient, kind, title, link, dedupe_key) VALUES ($1,'prospects_due',$2,'/najdi-klienti?tab=spisok',$3) ON CONFLICT (dedupe_key) DO NOTHING`,
    [r.owner, `Можни клиенти за јавување денес: ${r.n}`, `prospects_due:${r.owner ?? "сите"}:${today}`.slice(0, 160)]);
  await q(`UPDATE crm_notifications SET read_at = now() WHERE kind = 'prospects_due' AND read_at IS NULL AND created_at < $1::date`, [today]);
}

const skopjeHour = () => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Skopje", hour: "2-digit", hour12: false }).format(new Date())) % 24;
export function startProspectScheduler() {
  if (process.env.PROSPECT_SEARCH_DISABLED === "true") { console.log("[НАЈДИ КЛИЕНТИ] исклучено (PROSPECT_SEARCH_DISABLED=true)"); return; }
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const s = await getSettings();
      if (!s.enabled) return;
      const due = await directoryDue(s.countries).catch(() => null);
      if (due) { const r = await loadDirectory(due); console.log(`[НАЈДИ КЛИЕНТИ] именик ${due}: ${r.rows} фирми (${r.release})`); }
      const today = mkToday();
      if (skopjeHour() < RUN_HOUR) return;
      await notifyDue(today);
      if ((await kvJson<RunState>(RUN_KEY))?.day === today || progress) return;
      const r = await runSearch(AUTO);
      console.log(`[НАЈДИ КЛИЕНТИ] нови ${r.added}, дополнети ${r.updated}${r.problems.length ? `, проблеми: ${r.problems.join("; ")}` : ""}`);
    } catch (e: any) { console.error("[НАЈДИ КЛИЕНТИ]", e?.message ?? e); } finally { busy = false; }
  };
  setTimeout(tick, 4 * 60_000);
  setInterval(tick, 30 * 60_000);
}
