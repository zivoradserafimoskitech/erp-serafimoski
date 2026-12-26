// Можни клиенти: препознавање иста фирма (меѓу клиентите и на списокот), внесување на најденото, список и белешки од јавувањата.
import { q, tx, type Run } from "./prospect-db";
import { iso } from "./rates-helper";
import { lookupFirm } from "./prospect-directory";
import {
  CALL_OUTCOMES, cleanEmail, cleanUrl, countryCodeOf, DIRECTORY_COUNTRIES, FIND_KINDS, fmtPhone, FirmIndex, isInstitution, nameKey, phoneKey, searchKey, shortName, townFromLegalName, townOf,
  type CallOutcome, type Find, type Identity, type ProspectStatus,
} from "@contracts/prospects";
import type { ImportRow } from "@contracts/prospect-import";

export type Customer = { id: number; name: string };
export type Listed = { id: number; status: ProspectStatus };
export type KnownAs = { customer: Customer | null; prospect: Listed | null };
export type KnownIndex = { find: (f: Identity) => KnownAs; add: (f: Identity, p: Listed) => void };

/** Сите клиенти и сите веќе најдени фирми, за да се знае што е ново. `except` и `exceptCustomer` = фирмата или клиентот што токму се менува. */
export async function loadKnown(run: Run = q, except?: number, exceptCustomer?: number): Promise<KnownIndex> {
  const customers = new FirmIndex<Customer>(), prospects = new FirmIndex<Listed>();
  for (const c of await run(`SELECT id, name, company, email, phone, website, city, country, COALESCE(NULLIF(tax_number, ''), edb) AS tax FROM customers WHERE id <> $1 ORDER BY (is_active = 'active') DESC, id`, [exceptCustomer ?? 0]))
    customers.add({ name: c.name, legalName: c.company, country: countryCodeOf(c.country) ?? "MK", city: c.city, taxNo: c.tax, phone: c.phone, email: c.email, website: c.website }, { id: Number(c.id), name: (c.company || c.name) as string });
  for (const r of await run(`SELECT id, status, type, name, legal_name, country, city, tax_no, reg_no, phone, email, website FROM prospects WHERE id <> $1 ORDER BY (status IN ('new','expired')), id`, [except ?? 0]))
    prospects.add({ name: r.name, legalName: r.legal_name, type: r.type, country: r.country, city: r.city, taxNo: r.tax_no, regNo: r.reg_no, phone: r.phone, email: r.email, website: r.website }, { id: Number(r.id), status: r.status });
  return { find: (f) => ({ customer: customers.find(f), prospect: prospects.find(f) }), add: (f, p) => prospects.add(f, p) };
}

const cut = (v: string | null | undefined, n: number) => { const s = (v ?? "").trim(); return s ? s.slice(0, n) : null; };
/** Оглас или план: важи до некој ден, и за постоен клиент е нова можност. */
const timed = (k: string) => k === "notice" || k === "plan";
/** „Не е за нас“ за фирма е засекогаш; за установа важи само за тој оглас, следниот пак се предлага. */
export const isRefused = (status: ProspectStatus | undefined, f: Pick<Find, "type" | "kind">) => status === "no" && !(f.type === "institution" && timed(f.kind));
/** Два внеса истовремено не смеат да направат иста фирма двапати. */
const lock = (run: Run) => run(`SELECT pg_advisory_xact_lock(hashtext('prospects'))`);

/** Празен контакт се дополнува од именикот, само кога фирмата таму е единствена по име и место. */
export async function fillFromDirectory<T extends Find>(f: T): Promise<T & { fromDirectory?: boolean }> {
  if (f.type !== "firm" || (f.phone && f.email)) return f;
  const hit = await lookupFirm(nameKey(f.legalName ?? f.name), townOf(f.city) ?? f.city ?? townFromLegalName(f.legalName ?? ""), f.country).catch(() => null);
  if (!hit) return f;
  return { ...f, phone: f.phone ?? hit.phone, email: f.email ?? hit.email, website: f.website ?? hit.website, address: f.address ?? hit.address, city: f.city ?? hit.city, activity: f.activity ?? hit.activity, fromDirectory: !f.phone && !f.email };
}

type NewRow = Omit<Find, "ref" | "kind" | "reason"> & {
  status: ProspectStatus; kind: string; reason?: string | null; fromDirectory?: boolean; nextDate?: string | null; owner?: string | null; notes?: string | null; customerId?: number | null; by: string | null;
};
async function insertProspect(run: Run, r: NewRow): Promise<number> {
  const rows = await run(`INSERT INTO prospects (status, type, name, legal_name, name_key, activity, country, city, address, contact_person, phone, phone_key, email, website, contact_from_directory, tax_no, reg_no,
      kind, reason, reason_url, amount, currency, deadline, next_date, owner, notes, customer_id, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING id`,
    [r.status, r.type, r.name.trim().slice(0, 255), cut(r.legalName, 400), keyOf(r), r.activity ?? null, r.country, cut(r.city, 120), cut(r.address, 300), cut(r.contactPerson, 255),
     cut(fmtPhone(r.phone) ?? r.phone, 60), phoneKey(r.phone), cleanEmail(r.email), cleanUrl(r.website), !!r.fromDirectory, cut(r.taxNo, 50), cut(r.regNo, 50),
     r.kind, cut(r.reason, 500), cut(r.url, 500), r.amount ?? null, r.currency ?? null, r.deadline ?? null, r.nextDate ?? null, cut(r.owner, 160), cut(r.notes, 5000), r.customerId ?? null, r.by]);
  return Number(rows[0].id);
}
const keyOf = (f: { type: string; name: string; legalName?: string | null }) => (f.type === "institution" ? searchKey(f.name) : nameKey(f.legalName ?? f.name)).slice(0, 200);

type NewEvent = { kind: string; text: string; ref?: string | null; url?: string | null; outcome?: string | null; amount?: number | null; currency?: string | null; date?: string | null; deadline?: string | null; by: string | null };
const addEvent = (run: Run, id: number, e: NewEvent) =>
  run(`INSERT INTO prospect_events (prospect_id, kind, ref, text, url, outcome, amount, currency, event_date, deadline, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (ref) DO NOTHING`,
    [id, e.kind, e.ref?.slice(0, 160) ?? null, e.text.slice(0, 1000), cut(e.url, 500), e.outcome ?? null, e.amount ?? null, e.currency ?? null, e.date ?? null, e.deadline ?? null, e.by]);

export type AddResult = { added: number[]; updated: number[]; customers: Customer[]; skipped: number };
/**
 * Ги запишува најдените фирми. Истата фирма останува еден ред: новата причина се додава во нејзината историја.
 *  • `suggest` – програмата ги нашла сама: „Не е за нас“ и постојните клиенти се прескокнуваат (клиент се предлага само ако бара понуди или планира набавка)
 *  • `save` – ги избрал човек: одат веднаш на списокот „За јавување“
 */
export async function addFinds(finds: (Find & { fromDirectory?: boolean })[], o: { mode: "suggest" | "save"; by: string | null; owner?: string | null; dates?: string[] }): Promise<AddResult> {
  const out: AddResult = { added: [], updated: [], customers: [], skipped: 0 };
  if (!finds.length) return out;
  const nextDay = () => o.dates?.[out.added.length + out.updated.length] ?? null; // денот оди по ред на внесените, не на прескокнатите
  await tx(async (run) => {
    await lock(run);
    const known = await loadKnown(run), save = o.mode === "save", target: ProspectStatus = save ? "todo" : "new";
    for (const f of finds) {
      const event: NewEvent = { kind: f.kind, ref: f.ref, text: f.reason, url: f.url, amount: f.amount, currency: f.currency, date: f.date, deadline: f.deadline, by: o.by };
      const { customer, prospect } = known.find(f);
      const seen = (await run(`SELECT prospect_id FROM prospect_events WHERE ref = $1`, [f.ref.slice(0, 160)]))[0];
      const id = seen ? Number(seen.prospect_id) : prospect?.id ?? null;
      if (!id) {
        if (customer && !timed(f.kind)) { out.customers.push(customer); continue; }
        const nid = await insertProspect(run, { ...f, status: target, nextDate: save ? nextDay() : null, owner: save ? o.owner : null, customerId: customer?.id, by: o.by });
        await addEvent(run, nid, event);
        known.add(f, { id: nid, status: target }); out.added.push(nid);
        continue;
      }
      const cur = (await run(`SELECT * FROM prospects WHERE id = $1`, [id]))[0];
      if (cur.status === "client" && !timed(f.kind)) { if (save) out.customers.push(customer ?? { id: Number(cur.customer_id), name: cur.name }); else out.skipped++; continue; }
      if (!save && (seen || isRefused(cur.status, f))) { out.skipped++; continue; }
      // „заспана“: истечена, одбиена или веќе клиент. Со нова причина пак се предлага
      const sleeping = ["expired", "no", "client"].includes(cur.status), wake = sleeping || (save && cur.status === "new");
      if (seen && !wake) { out.skipped++; continue; }
      const untouched = sleeping || cur.status === "new", own = !!(f.contactPerson || f.phone || f.email);
      // додека никој не работел со неа важи најновиот контакт; потоа рачно внесеното не се менува
      const contact = untouched && own ? { person: f.contactPerson ?? null, phone: f.phone ?? cur.phone, email: f.email ?? cur.email, dir: !!f.fromDirectory }
        : { person: cur.contact_person ?? f.contactPerson, phone: cur.phone ?? f.phone, email: cur.email ?? f.email, dir: cur.phone || cur.email ? !!cur.contact_from_directory : !!f.fromDirectory };
      // оглас и план се секогаш поважни; дејноста од именикот не ја покрива причината „доби договор“
      const newer = timed(f.kind) || (untouched && (f.kind !== "directory" || sleeping || !(FIND_KINDS as readonly string[]).includes(cur.kind)));
      const head = !seen && newer ? { kind: f.kind, reason: f.reason, url: f.url, amount: f.amount, currency: f.currency, deadline: f.deadline }
        : { kind: cur.kind, reason: cur.reason, url: cur.reason_url, amount: cur.amount, currency: cur.currency, deadline: cur.deadline };
      await run(`UPDATE prospects SET status = $2, next_date = $3, owner = $4, contact_person = $5, phone = $6, phone_key = $7, email = $8, contact_from_directory = $9, website = COALESCE(website, $10), address = COALESCE(address, $11), city = COALESCE(city, $12),
          tax_no = COALESCE(tax_no, $13), reg_no = COALESCE(reg_no, $14), customer_id = COALESCE(customer_id, $15), found_at = CASE WHEN $16 THEN now() ELSE found_at END, kind = $17, reason = $18, reason_url = $19, amount = $20, currency = $21, deadline = $22, updated_at = now() WHERE id = $1`,
        [id, wake ? target : cur.status, wake ? (save ? nextDay() : null) : cur.next_date, cur.owner ?? (save ? o.owner ?? null : null), cut(contact.person, 255), cut(fmtPhone(contact.phone) ?? contact.phone, 60), phoneKey(contact.phone), cleanEmail(contact.email), contact.dir,
         cleanUrl(f.website), cut(f.address, 300), cut(f.city, 120), cut(f.taxNo, 50), cut(f.regNo, 50), customer?.id ?? null, wake, head.kind, cut(head.reason, 500), cut(head.url, 500), head.amount ?? null, head.currency ?? null, head.deadline ?? null]);
      if (!seen) await addEvent(run, id, event);
      out.updated.push(id);
    }
  });
  return out;
}

/** Предлози што веќе не важат: поминал рокот за понуди, или два месеца никој не ги погледнал. */
export const expireOld = async (today: string) =>
  (await q(`UPDATE prospects SET status = 'expired', updated_at = now() WHERE status = 'new' AND ((deadline IS NOT NULL AND deadline < $1::date) OR found_at < now() - interval '60 days') RETURNING id`, [today])).length;

// ═════════════ Список ═════════════

const day = (v: unknown) => (v ? iso(v as any) : null);
const mapProspect = (r: any) => ({
  id: Number(r.id), status: r.status as ProspectStatus, type: r.type as "firm" | "institution", name: r.name as string, legalName: r.legal_name as string | null, activity: r.activity as string | null, country: r.country as string, city: r.city as string | null,
  address: r.address as string | null, contactPerson: r.contact_person as string | null, phone: r.phone as string | null, email: r.email as string | null, website: r.website as string | null, fromDirectory: !!r.contact_from_directory,
  taxNo: r.tax_no as string | null, regNo: r.reg_no as string | null, kind: r.kind as string, reason: r.reason as string | null, reasonUrl: r.reason_url as string | null, amount: r.amount == null ? null : Number(r.amount), currency: r.currency as string | null,
  deadline: day(r.deadline), nextDate: day(r.next_date), owner: r.owner as string | null, notes: r.notes as string | null, customerId: r.customer_id ? Number(r.customer_id) : null, customer: (r.customer ?? null) as string | null,
  opportunityId: r.opportunity_id ? Number(r.opportunity_id) : null, foundAt: r.found_at as Date, updatedAt: r.updated_at as Date, convertedAt: (r.converted_at ?? null) as Date | null,
  last: r.last_text ? { text: r.last_text as string, at: r.last_at as Date, by: (r.last_by ?? null) as string | null } : null, calls: Number(r.calls ?? 0),
});
export type Prospect = ReturnType<typeof mapProspect>;
const SELECT = `SELECT p.*, COALESCE(NULLIF(c.company, ''), c.name) AS customer, e.text AS last_text, e.created_at AS last_at, e.created_by AS last_by, (SELECT COUNT(*) FROM prospect_events x WHERE x.prospect_id = p.id AND x.kind = 'call') AS calls
  FROM prospects p LEFT JOIN customers c ON c.id = p.customer_id
  LEFT JOIN LATERAL (SELECT x.text, x.created_at, x.created_by FROM prospect_events x WHERE x.prospect_id = p.id AND x.kind IN ('call','note') ORDER BY x.created_at DESC, x.id DESC LIMIT 1) e ON true`;

/** suggest = предлози; due = за јавување денес; list = цел список; client, no, expired. */
export const VIEWS = ["suggest", "due", "list", "client", "no", "expired"] as const;
export type View = (typeof VIEWS)[number];
export type ListFilter = { view: View; kind?: string; text?: string; owner?: string; today: string; limit: number; offset: number };
export async function listProspects(f: ListFilter): Promise<{ total: number; rows: Prospect[] }> {
  const p: unknown[] = [];
  const w = [{ suggest: "p.status = 'new'", due: `p.status IN ('todo','contacted') AND p.next_date <= $${f.view === "due" ? p.push(f.today) : 0}::date`, list: "p.status IN ('todo','contacted')", client: "(p.status = 'client' OR p.converted_at IS NOT NULL)", no: "p.status = 'no'", expired: "p.status = 'expired'" }[f.view]];
  if (f.kind) w.push(`p.kind = $${p.push(f.kind)}`);
  if (f.owner) w.push(`p.owner = $${p.push(f.owner)}`);
  if (f.text?.trim()) {
    const n = p.push(`%${f.text.trim()}%`), k = searchKey(f.text);
    const byKey = k ? ` OR (' ' || p.name_key) LIKE $${p.push(`% ${k}%`)}` : ""; // „celik“ ја наоѓа и „Челик“
    w.push(`(p.name ILIKE $${n} OR p.legal_name ILIKE $${n} OR p.city ILIKE $${n} OR p.contact_person ILIKE $${n} OR p.phone ILIKE $${n} OR p.email ILIKE $${n} OR p.reason ILIKE $${n}${byKey})`);
  }
  // предлозите: прво Македонија, па огласите по рок, плановите, добитниците и именикот; списокот: прво тие што доцнат, без датум на крај
  const order = f.view === "suggest" ? `(p.country = 'MK') DESC, array_position(ARRAY['notice','plan','won','bought','directory'], p.kind::text) NULLS LAST, p.deadline ASC NULLS LAST, p.found_at DESC, p.id` : f.view === "due" || f.view === "list" ? `p.next_date ASC NULLS LAST, p.id` : `p.updated_at DESC, p.id DESC`;
  const total = Number((await q(`SELECT COUNT(*)::int AS n FROM prospects p WHERE ${w.join(" AND ")}`, p))[0].n);
  const rows = total ? await q(`${SELECT} WHERE ${w.join(" AND ")} ORDER BY ${order} LIMIT $${p.push(f.limit)} OFFSET $${p.push(f.offset)}`, p) : [];
  return { total, rows: rows.map(mapProspect) };
}
export async function prospectCounts(today: string) {
  const r = (await q(`SELECT COUNT(*) FILTER (WHERE status = 'new')::int AS suggest, COUNT(*) FILTER (WHERE status IN ('todo','contacted') AND next_date <= $1::date)::int AS due, COUNT(*) FILTER (WHERE status IN ('todo','contacted'))::int AS list,
      COUNT(*) FILTER (WHERE status = 'client' OR converted_at IS NOT NULL)::int AS client, COUNT(*) FILTER (WHERE status = 'no')::int AS no, COUNT(*) FILTER (WHERE status = 'expired')::int AS expired FROM prospects`, [today]))[0];
  const kinds = await q(`SELECT kind, COUNT(*)::int AS n FROM prospects WHERE status = 'new' GROUP BY kind`);
  return { ...(r as Record<View, number>), kinds: Object.fromEntries(kinds.map((k) => [k.kind, k.n])) as Record<string, number> };
}
export async function prospectById(id: number) {
  const r = (await q(`${SELECT} WHERE p.id = $1`, [id]))[0]; if (!r) return null;
  const events = await q(`SELECT * FROM prospect_events WHERE prospect_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`, [id]);
  return { ...mapProspect(r), events: events.map((e) => ({ id: Number(e.id), kind: e.kind as string, text: e.text as string, url: e.url as string | null, outcome: e.outcome as string | null, amount: e.amount == null ? null : Number(e.amount), currency: e.currency as string | null,
    date: day(e.event_date), deadline: day(e.deadline), by: e.created_by as string | null, at: e.created_at as Date })) };
}

// ═════════════ Работа со списокот ═════════════

export type ManualRow = {
  name: string; legalName?: string | null; type?: "firm" | "institution"; activity?: string | null; country?: string | null; city?: string | null; address?: string | null; contactPerson?: string | null; phone?: string | null; email?: string | null;
  website?: string | null; taxNo?: string | null; regNo?: string | null; reason?: string | null; notes?: string | null; owner?: string | null; nextDate?: string | null;
};
export class DuplicateError extends Error {
  known: KnownAs;
  constructor(known: KnownAs) { super(known.customer ? `Веќе е ваш клиент: ${known.customer.name}` : "Веќе е на списокот"); this.known = known; }
}

/** Рачен внес или измена. Нов внес на фирма што веќе ја има се одбива, освен ако не е изречно побарано (`force`). */
export async function saveManual(id: number | null, v: ManualRow, o: { by: string | null; force?: boolean }): Promise<number> {
  const type = v.type ?? (isInstitution(v.name) ? "institution" : "firm"), country = v.country || "MK";
  return tx(async (run) => {
    await lock(run);
    if (id) {
      const cur = (await run(`SELECT phone, email FROM prospects WHERE id = $1`, [id]))[0]; if (!cur) throw new Error("Фирмата веќе ја нема на списокот. Освежи ја страницата.");
      const phone = cut(fmtPhone(v.phone) ?? v.phone, 60), email = cleanEmail(v.email);
      await run(`UPDATE prospects SET name=$2, legal_name=$3, name_key=$4, type=$5, activity=$6, country=$7, city=$8, address=$9, contact_person=$10, phone=$11, phone_key=$12, email=$13, website=$14, tax_no=$15, reg_no=$16, notes=$17, owner=$18, next_date=$19,
          reason = COALESCE($20, reason), contact_from_directory = contact_from_directory AND $21, updated_at = now() WHERE id = $1`,
        [id, v.name.trim().slice(0, 255), cut(v.legalName, 400), keyOf({ type, name: v.name, legalName: v.legalName }), type, v.activity ?? null, country, cut(v.city, 120), cut(v.address, 300), cut(v.contactPerson, 255), phone, phoneKey(phone), email, cleanUrl(v.website),
         cut(v.taxNo, 50), cut(v.regNo, 50), cut(v.notes, 5000), cut(v.owner, 160), v.nextDate ?? null, cut(v.reason, 500), phone === cur.phone && email === cur.email]);
      return id;
    }
    if (!o.force) { const k = (await loadKnown(run)).find({ ...v, type, country }); if (k.customer || k.prospect) throw new DuplicateError(k); }
    const nid = await insertProspect(run, { ...v, type, country, status: "todo", kind: "manual", by: o.by });
    await addEvent(run, nid, { kind: "manual", text: "Додадена рачно", by: o.by });
    return nid;
  });
}

/** Предлог → список („За јавување“), „Не е за нас“, или назад во предлози. */
export async function moveProspects(ids: number[], status: "new" | "todo" | "no", o: { by: string | null; today: string }): Promise<number> {
  const label = { new: "Вратена во предлози", todo: "Ставена на списокот за јавување", no: "Не е за нас" }[status];
  return tx(async (run) => {
    const rows = await run(`UPDATE prospects SET status = $2::text, next_date = CASE $2::text WHEN 'todo' THEN COALESCE(next_date, $3::date) ELSE NULL END, owner = CASE $2::text WHEN 'todo' THEN COALESCE(owner, $4) ELSE owner END,
        found_at = CASE $2::text WHEN 'new' THEN now() ELSE found_at END, updated_at = now() WHERE id = ANY($1::int[]) AND status <> $2::text RETURNING id`, [ids, status, o.today, o.by]);
    for (const r of rows) await addEvent(run, Number(r.id), { kind: "status", text: label, outcome: status, by: o.by });
    return rows.length;
  });
}

/** Јавување со исход: статусот и следниот датум се менуваат сами (датумот може и рачно). */
export async function logCall(id: number, v: { outcome: CallOutcome; note?: string | null; nextDate?: string | null }, by: string | null): Promise<void> {
  const o = CALL_OUTCOMES[v.outcome];
  await tx(async (run) => {
    const cur = (await run(`SELECT status, owner FROM prospects WHERE id = $1 FOR UPDATE`, [id]))[0]; if (!cur) throw new Error("Фирмата веќе ја нема на списокот. Освежи ја страницата.");
    await addEvent(run, id, { kind: "call", text: [o.label, v.note?.trim()].filter(Boolean).join(". "), outcome: v.outcome, by });
    // кој веќе разговарал, не се враќа на „За јавување“ само затоа што не одговорил
    const status = v.outcome === "no_answer" && cur.status === "contacted" ? "contacted" : cur.status === "client" ? "client" : o.status;
    await run(`UPDATE prospects SET status = $2, next_date = $3, owner = COALESCE(owner, $4), updated_at = now() WHERE id = $1`, [id, status, status === "no" || status === "client" ? null : v.nextDate ?? null, by]);
  });
}
export async function addNote(id: number, text: string, by: string | null): Promise<void> {
  if (!(await q(`SELECT 1 FROM prospects WHERE id = $1`, [id])).length) throw new Error("Фирмата веќе ја нема на списокот. Освежи ја страницата.");
  await addEvent(q, id, { kind: "note", text, by });
  await q(`UPDATE prospects SET updated_at = now() WHERE id = $1`, [id]);
}

/** Откако клиентот е создаден (или избран): разговорите се препишуваат кај него, фирмата останува поврзана. */
export async function linkCustomer(id: number, customerId: number, o: { by: string | null; opportunityId?: number | null; contactId?: number | null }): Promise<void> {
  await tx(async (run) => {
    const again = (await run(`SELECT converted_at FROM prospects WHERE id = $1`, [id]))[0]?.converted_at ?? null;
    await run(`INSERT INTO crm_activities (customer_id, contact_id, opportunity_id, kind, subject, notes, done_at, created_by, created_at)
      SELECT $2, $3, $4, e.kind, CASE WHEN e.kind = 'call' THEN 'Јавување' ELSE 'Белешка' END, e.text, e.created_at, e.created_by, e.created_at FROM prospect_events e
      WHERE e.prospect_id = $1 AND e.kind IN ('call','note') AND ($5::timestamp IS NULL OR e.created_at > $5::timestamp) ORDER BY e.created_at, e.id`, [id, customerId, o.contactId ?? null, o.opportunityId ?? null, again]);
    await run(`UPDATE prospects SET status = 'client', customer_id = $2, opportunity_id = COALESCE($3, opportunity_id), next_date = NULL, converted_at = COALESCE(converted_at, now()), updated_at = now() WHERE id = $1`, [id, customerId, o.opportunityId ?? null]);
    await addEvent(run, id, { kind: "status", text: "Стана клиент", outcome: "client", by: o.by });
  });
}

/** `moved`: веќе била предлог, а од табелата оди на списокот. */
export type ImportResult = { row: number; name: string; result: "new" | "customer" | "listed" | "repeat"; match: string | null; moved?: boolean };
const importCountry = (r: ImportRow) => {
  const code = countryCodeOf(r.country);
  if (code && DIRECTORY_COUNTRIES[code]) return code; // кај соседите има места со исти имиња, па важи напишаната држава
  return townOf(r.city) ? "MK" : code ?? "MK";
};
/** Увоз од табела. `dryRun` само кажува што ќе се случи. Веќе познатите фирми не се внесуваат двапати. */
export async function importRows(rows: ImportRow[], o: { by: string | null; owner: string | null; file: string; dates?: string[]; dryRun: boolean }): Promise<ImportResult[]> {
  return tx(async (run) => {
    await lock(run);
    const known = await loadKnown(run), names = new Map<number, string>((await run(`SELECT id, name FROM prospects`)).map((r) => [Number(r.id), r.name as string]));
    const mine = new Set<number>(), out: ImportResult[] = []; let fake = -1;
    const nextDay = () => o.dates?.[mine.size] ?? null;
    for (const [i, r] of rows.entries()) {
      const type = isInstitution(r.name) ? "institution" as const : "firm" as const, country = importCountry(r), name = type === "firm" ? shortName(r.name) : r.name;
      const f = { ...r, name, legalName: r.legalName ?? (name !== r.name ? r.name : null), type, country, activity: r.activity ?? (type === "institution" ? "javni" : null) };
      const k = known.find(f);
      if (k.customer) { out.push({ row: i, name: r.name, result: "customer", match: k.customer.name }); continue; }
      if (k.prospect) {
        const id = k.prospect.id, repeat = mine.has(id);
        // фирма од предлозите што човекот ја има и во својата табела оди на списокот
        const moved = !repeat && (k.prospect.status === "new" || k.prospect.status === "expired");
        if (moved && !o.dryRun) {
          await run(`UPDATE prospects SET status = 'todo', next_date = COALESCE($2::date, next_date), owner = COALESCE(owner, $3), contact_person = COALESCE(contact_person, $4), phone = COALESCE(phone, $5), phone_key = COALESCE(phone_key, $6), email = COALESCE(email, $7), notes = COALESCE(notes, $8), updated_at = now() WHERE id = $1`,
            [id, r.nextDate ?? nextDay(), o.owner, cut(r.contactPerson, 255), cut(fmtPhone(r.phone) ?? r.phone, 60), phoneKey(r.phone), cleanEmail(r.email), cut(r.notes, 5000)]);
          await addEvent(run, id, { kind: "import", text: `И во табелата „${o.file}“`, by: o.by });
        }
        if (moved) mine.add(id);
        out.push({ row: i, name: r.name, result: repeat ? "repeat" : "listed", match: names.get(id) ?? null, moved }); continue;
      }
      const id = o.dryRun ? fake-- : await insertProspect(run, { ...f, status: "todo", kind: "import", nextDate: r.nextDate ?? nextDay(), owner: o.owner, by: o.by });
      if (!o.dryRun) await addEvent(run, id, { kind: "import", text: `Увезена од табелата „${o.file}“`, by: o.by });
      known.add(f, { id, status: "todo" }); names.set(id, r.name); mine.add(id); out.push({ row: i, name: r.name, result: "new", match: null });
    }
    return out;
  });
}
