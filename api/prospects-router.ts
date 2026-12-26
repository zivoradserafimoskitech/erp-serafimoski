// „Најди клиенти“: пребарување во именикот на фирми, во јавните набавки и во европските огласи, предлози што ги наоѓа програмата и список за јавување.
// Читањето е за сите најавени; менува раководител (contracts/roles.ts). Во барањата кон изворите оди само бараниот збор.
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "./middleware";
import { mkToday } from "./today";
import { q } from "./prospect-db";
import { directoryState, loadDirectory, mapDirectory, searchDirectory } from "./prospect-directory";
import { contractContact, buyerContact, noticeContact, searchContracts, searchNotices, searchPlans } from "./prospect-tenders";
import { searchTedOpen, searchTedWinners } from "./prospect-ted";
import { fromBuyer, fromDirectory, fromNotice, fromPlan, fromTedOpen, fromTedWinner, fromWinner, withContact, type FindWithLookup } from "./prospect-finds";
import { getSettings, lastRun, prospectSettingsSchema, runProgress, runSearch, saveSettings } from "./prospect-daily";
import { addFinds, addNote, DuplicateError, fillFromDirectory, importRows, linkCustomer, listProspects, loadKnown, logCall, moveProspects, prospectById, prospectCounts, saveManual, VIEWS, type Customer, type Listed } from "./prospects";
import { bestActivities, sourceResults } from "./prospect-report";
import { createCustomer } from "./customers-router";
import { STAGE_PROBABILITY } from "@contracts/crm";
import { ACTIVITY_KEYS, CALL_OUTCOMES, countryLabel, DIRECTORY_CODES, FIND_KINDS, FIND_LABEL, groupContracts, PRODUCT_KEYS, spreadDays, TED_CODES, type ActivityKey, type CallOutcome, type Contract, type Find, type FindKind, type ProductGroup, type ProspectStatus } from "@contracts/prospects";
import { IMPORT_LIMIT } from "@contracts/prospect-import";

const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const actor = (ctx: any): string | null => ctx?.actor?.name ?? null;
/** Пораката од изворот („е-набавки не одговори…“) стигнува до екранот како што е. */
const plain = async <T>(work: Promise<T>): Promise<T> => { try { return await work; } catch (e: any) { throw e instanceof TRPCError ? e : bad(String(e?.message ?? e)); } };

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const text = (max: number) => z.string().trim().max(max).nullable().optional();
const word = z.string().trim().min(3, "Напиши барем 3 букви").max(80);
const activityKey = z.enum(ACTIVITY_KEYS as [ActivityKey, ...ActivityKey[]]);
const countryCode = z.enum(DIRECTORY_CODES as [string, ...string[]]);
const email = z.union([z.literal(""), z.string().trim().email("Е-поштата не е исправна")]).nullable().optional();

/** Кога да се јави: од кој ден и по колку фирми дневно. Без ова фирмата е на списокот без датум. */
const callPlan = z.object({ from: dateStr, perDay: z.number().int().min(1).max(500) }).nullable().optional();
const planned = (p: z.infer<typeof callPlan>, count: number) => (p ? spreadDays(p.from, p.perDay, count) : undefined);

const findSchema = z.object({
  ref: z.string().min(3).max(160), kind: z.enum(FIND_KINDS), name: z.string().trim().min(1).max(255), legalName: text(400), type: z.enum(["firm", "institution"]), activity: text(24), country: z.string().length(2), city: text(120), address: text(300),
  contactPerson: text(255), phone: text(60), email: text(320), website: text(400), taxNo: text(50), regNo: text(50), reason: z.string().trim().min(1).max(500), url: z.string().url().max(500).nullable().optional(), amount: z.number().nullable().optional(),
  currency: text(3), date: dateStr.nullable().optional(), deadline: dateStr.nullable().optional(), lookup: z.object({ from: z.enum(["notice", "buyer", "contract"]), id: z.string().max(80) }).optional(),
});
const manualFields = {
  name: z.string().trim().min(2, "Внеси име").max(255), legalName: text(400), type: z.enum(["firm", "institution"]).optional(), activity: activityKey.nullable().optional(), country: z.string().length(2).nullable().optional(), city: text(120), address: text(300),
  contactPerson: text(255), phone: text(60), email, website: text(400), taxNo: text(50), regNo: text(50), reason: text(500), notes: text(5000), owner: text(160), nextDate: dateStr.nullable().optional(),
};

/** Она што веќе го знаеме за најдената фирма: наш клиент, на списокот, или „не е за нас“. */
type Seen = { customer: Customer | null; listed: Listed | null };
async function withKnown<T extends Find>(finds: T[]): Promise<(T & Seen)[]> {
  if (!finds.length) return [];
  const known = await loadKnown();
  const refs = new Map((await q(`SELECT e.ref, p.id, p.status FROM prospect_events e JOIN prospects p ON p.id = e.prospect_id WHERE e.ref = ANY($1::text[])`, [finds.map((f) => f.ref)])).map((r) => [r.ref as string, { id: Number(r.id), status: r.status as ProspectStatus }]));
  return finds.map((f) => { const k = known.find(f); return { ...f, customer: k.customer, listed: refs.get(f.ref) ?? k.prospect }; });
}
const brief = (c: Contract) => ({ subject: c.subject, buyer: c.buyer, winner: c.winner, date: c.date, amount: c.amount, currency: c.currency, url: c.url });
const shift = (iso: string, months: number) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - months); return d.toISOString().slice(0, 10); };

export const prospectsRouter = createRouter({
  // ═════════════ Пребарување ═════════════
  /** Фирми од именикот: по име, дејност и место. */
  directoryFind: publicQuery
    .input(z.object({ text: z.string().trim().max(100).default(""), activities: z.array(activityKey).max(20).default([]), town: z.string().max(60).default(""), country: countryCode.default("MK"), contact: z.boolean().default(false), limit: z.number().int().min(1).max(100).default(50), offset: z.number().int().min(0).default(0) }))
    .query(async ({ input }) => {
      const r = await searchDirectory(input), state = await directoryState(), at = state.countries[input.country] ?? null;
      const rows = await withKnown(r.rows.map((d) => ({ ...fromDirectory(d), id: d.id, social: d.social, hasSite: !!d.website })));
      return { total: r.total, rows, loaded: at, loading: state.running?.country === input.country ? state.running.step : null };
    }),
  /** Отворени огласи во Македонија. */
  noticeFind: publicQuery.input(z.object({ word })).query(({ input }) => plain((async () => withKnown((await searchNotices(input.word, mkToday())).map((n) => ({ ...fromNotice(n), subject: n.subject }))))())),
  /** Набавки од годишните планови што допрва почнуваат. */
  planFind: publicQuery.input(z.object({ word })).query(({ input }) => plain((async () => withKnown((await searchPlans(input.word, mkToday())).map((n) => ({ ...fromPlan(n), subject: n.subject, expected: n.expected }))))())),
  /** Склучени договори, групирани по добитник и по купувач. */
  contractFind: publicQuery.input(z.object({ word, months: z.number().int().min(1).max(36).default(12) })).query(({ input }) => plain((async () => {
    const list = await searchContracts(input.word, shift(mkToday(), input.months));
    const winners = groupContracts(list, "winner"), buyers = groupContracts(list, "buyer");
    const group = <T extends FindWithLookup>(p: (typeof winners)[number], f: T) => ({ ...f, count: p.count, total: p.total, lastDate: p.lastDate, contracts: p.contracts.slice(0, 8).map(brief) });
    // за добитникот изворот нема контакт: се зема од именикот, кога е сигурно дека е истата фирма
    const known = await Promise.all(winners.slice(0, 120).map(async (p) => fillFromDirectory(group(p, fromWinner(p)))));
    return { contracts: list.length, winners: await withKnown(known), buyers: await withKnown(buyers.slice(0, 120).map((p) => group(p, fromBuyer(p)))) };
  })())),
  /** Европски огласи: кој бара понуди и кој добил работа. */
  tedFind: publicQuery.input(z.object({ products: z.array(z.enum(PRODUCT_KEYS as [ProductGroup, ...ProductGroup[]])).min(1, "Избери барем еден производ"), countries: z.array(z.enum(TED_CODES as [string, ...string[]])).min(1, "Избери барем една држава").max(16), months: z.number().int().min(1).max(12).default(2) }))
    .query(({ input }) => plain((async () => {
      const [open, won] = await Promise.all([searchTedOpen(input.products, input.countries, mkToday()), searchTedWinners(input.products, input.countries, shift(mkToday(), input.months))]);
      return { open: await withKnown(open.map((t) => ({ ...fromTedOpen(t), subject: t.title }))), won: await withKnown(won.map((t) => ({ ...fromTedWinner(t), subject: t.title }))) };
    })())),
  /** Лице за контакт од огласот или договорот, пред фирмата да се стави на списокот. */
  contactFind: publicQuery.input(z.object({ from: z.enum(["notice", "buyer", "contract"]), id: z.string().max(80) })).query(({ input }) =>
    plain(input.from === "notice" ? noticeContact(input.id) : input.from === "buyer" ? buyerContact(input.id) : contractContact(input.id))),

  // ═════════════ Предлози и список ═════════════
  prospectList: publicQuery
    .input(z.object({ view: z.enum(VIEWS), kind: z.string().max(12).optional(), text: z.string().max(100).optional(), owner: z.string().max(160).optional(), limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0) }))
    .query(({ input }) => listProspects({ ...input, today: mkToday() })),
  prospectCounts: publicQuery.query(async () => ({ ...(await prospectCounts(mkToday())), today: mkToday() })),
  prospectById: publicQuery.input(z.object({ id: z.number().int() })).query(async ({ input }) => {
    const p = await prospectById(input.id); if (!p) throw new TRPCError({ code: "NOT_FOUND", message: "Фирмата веќе ја нема на списокот" });
    return p;
  }),
  /** Дали фирмата веќе ја имаме (клиент или на списокот). `customerId` и `id` се фирмата што токму се менува. */
  firmCheck: publicQuery
    .input(z.object({ id: z.number().int().optional(), customerId: z.number().int().optional(), name: text(255), legalName: text(400), city: text(120), country: z.string().max(60).nullable().optional(), phone: text(60), email: text(320), website: text(400), taxNo: text(50), regNo: text(50) }))
    .query(async ({ input }) => {
      const k = (await loadKnown(q, input.id, input.customerId)).find({ ...input, country: input.country && input.country.length === 2 ? input.country : "MK" });
      return { customer: k.customer, listed: k.prospect };
    }),
  /** Колку фирми од списокот се за јавување денес (за „Мои задачи“). */
  dueStats: publicQuery.query(async ({ ctx }) => {
    const me = (ctx as any)?.actor?.id ? actor(ctx) : null;
    const r = (await q(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE $2::text IS NULL OR owner = $2 OR NULLIF(owner, '') IS NULL)::int AS mine FROM prospects WHERE status IN ('todo','contacted') AND next_date <= $1::date`, [mkToday(), me]))[0];
    return { all: r.n as number, mine: r.mine as number };
  }),
  /** Што донесе пребарувањето, по извор и до фактура. */
  sourceReport: publicQuery.query(() => sourceResults()),

  /** Избраните резултати од пребарувањето → на списокот, со контактот од изворот. */
  prospectKeep: publicQuery
    .input(z.object({ finds: z.array(findSchema).max(50).default([]), directoryIds: z.array(z.string().max(40)).max(200).default([]), calls: callPlan }))
    .mutation(async ({ input, ctx }) => {
      if (!input.finds.length && !input.directoryIds.length) throw bad("Избери барем една фирма");
      const ready: (Find & { fromDirectory?: boolean })[] = [];
      for (let i = 0; i < input.finds.length; i += 4) ready.push(...(await Promise.all(input.finds.slice(i, i + 4).map(async (f) => fillFromDirectory(await withContact(f as FindWithLookup))))));
      if (input.directoryIds.length) ready.push(...(await q(`SELECT * FROM firm_directory WHERE id = ANY($1::text[])`, [input.directoryIds])).map((r) => ({ ...fromDirectory(mapDirectory(r)), fromDirectory: true })));
      const by = actor(ctx), r = await addFinds(ready, { mode: "save", by, owner: by, dates: planned(input.calls, ready.length) });
      return { added: r.added.length, updated: r.updated.length, already: r.skipped, customers: r.customers, ids: [...r.added, ...r.updated] };
    }),
  prospectSave: publicQuery.input(z.object({ id: z.number().int().optional(), force: z.boolean().default(false), ...manualFields })).mutation(async ({ input, ctx }) => {
    const { id, force, ...v } = input;
    try { return { id: await saveManual(id ?? null, id ? v : { ...v, owner: v.owner || actor(ctx) }, { by: actor(ctx), force }), duplicate: null }; } catch (e: any) {
      if (e instanceof DuplicateError) return { id: null, duplicate: { customer: e.known.customer, listed: e.known.prospect } };
      throw bad(String(e?.message ?? e));
    }
  }),
  prospectMove: publicQuery.input(z.object({ ids: z.array(z.number().int()).min(1).max(200), status: z.enum(["new", "todo", "no"]) })).mutation(async ({ input, ctx }) => ({ moved: await moveProspects(input.ids, input.status, { by: actor(ctx), today: mkToday() }) })),
  prospectCall: publicQuery.input(z.object({ id: z.number().int(), outcome: z.enum(Object.keys(CALL_OUTCOMES) as [CallOutcome, ...CallOutcome[]]), note: text(900), nextDate: dateStr.nullable().optional() })).mutation(async ({ input, ctx }) => {
    await plain(logCall(input.id, input, actor(ctx))); return { success: true };
  }),
  prospectNote: publicQuery.input(z.object({ id: z.number().int(), text: z.string().trim().min(1, "Напиши белешка").max(1000) })).mutation(async ({ input, ctx }) => { await plain(addNote(input.id, input.text, actor(ctx))); return { success: true }; }),
  prospectDelete: publicQuery.input(z.object({ id: z.number().int() })).mutation(async ({ input }) => { await q(`DELETE FROM prospects WHERE id = $1`, [input.id]); return { success: true }; }),

  /** Фирмата стана клиент: нов клиент (или постоен), по желба картичка на таблата и задача за следниот чекор. */
  prospectConvert: publicQuery
    .input(z.object({
      id: z.number().int(), customerId: z.number().int().optional(),
      customer: z.object({ name: z.string().trim().min(2, "Внеси име").max(255), company: text(255), taxNumber: text(50), address: text(300), city: text(100), country: text(100), phone: text(50), email, website: text(255), contactPerson: text(255), owner: text(160) }).optional(),
      deal: z.object({ title: z.string().trim().min(2, "Напиши што се продава").max(300), value: z.number().min(0).default(0), currency: z.string().max(3).default("MKD") }).optional(),
      nextStep: z.object({ subject: z.string().trim().min(2).max(300), dueDate: dateStr }).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const p = await prospectById(input.id); if (!p) throw bad("Фирмата веќе ја нема на списокот. Освежи ја страницата.");
      const by = actor(ctx); let customerId = input.customerId ?? null, created = false;
      if (customerId) { if (!(await q(`SELECT 1 FROM customers WHERE id = $1`, [customerId])).length) throw bad("Клиентот не постои"); }
      else {
        if (!input.customer) throw bad("Избери клиент или внеси нов");
        const c = input.customer, same = (await loadKnown(q, input.id)).find({ name: c.name, legalName: c.company, type: p.type, city: c.city, country: p.country, taxNo: c.taxNumber, phone: c.phone, email: c.email, website: c.website }).customer;
        if (same) throw bad(`Веќе го имате клиентот „${same.name}“. Избери „Поврзи со постојниот“.`);
        customerId = await createCustomer({ ...c, country: c.country || countryLabel(p.country), owner: c.owner || p.owner || by, notes: p.reason ? `Најден преку „Најди клиенти“. ${p.kind in FIND_LABEL ? `${FIND_LABEL[p.kind as FindKind].label}: ` : ""}${p.reason}` : null }); created = true;
      }
      const contact = (await q(`SELECT id FROM crm_contacts WHERE customer_id = $1 ORDER BY is_primary DESC, id LIMIT 1`, [customerId]))[0];
      const contactId = contact ? Number(contact.id) : null, owner = input.customer?.owner || p.owner || by; let opportunityId: number | null = null;
      if (input.deal) {
        const c = (await q(`SELECT name, company FROM customers WHERE id = $1`, [customerId]))[0];
        opportunityId = Number((await q(`INSERT INTO crm_opportunities (customer_id, company, contact_name, email, phone, title, value, currency, probability, stage, source, owner, notes, contact_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'contacted','search',$10,$11,$12) RETURNING id`,
          [customerId, c.company || c.name, p.contactPerson, p.email, p.phone, input.deal.title, input.deal.value, input.deal.currency, STAGE_PROBABILITY.contacted, owner, p.reasonUrl ? `${p.reason ?? ""}\n${p.reasonUrl}`.trim() : p.reason, contactId]))[0].id);
      }
      if (input.nextStep) await q(`INSERT INTO crm_activities (customer_id, contact_id, opportunity_id, kind, subject, due_date, assignee, created_by) VALUES ($1,$2,$3,'task',$4,$5,$6,$7)`, [customerId, contactId, opportunityId, input.nextStep.subject, input.nextStep.dueDate, owner, by]);
      await linkCustomer(input.id, customerId, { by, opportunityId, contactId });
      return { customerId, opportunityId, created };
    }),

  /** Увоз од табела. Со `dryRun` само кажува што е ново, а што веќе го имаме. */
  prospectImport: publicQuery
    .input(z.object({
      file: z.string().max(120), dryRun: z.boolean(), calls: callPlan,
      rows: z.array(z.object({ name: z.string().trim().min(1).max(255), legalName: text(400), city: text(120), address: text(300), country: text(60), contactPerson: text(255), phone: text(60), email: text(320), website: text(400), taxNo: text(50), regNo: text(50), activity: activityKey.nullable().optional(), reason: text(500), notes: text(5000), nextDate: dateStr.nullable().optional() }))
        .min(1, "Во табелата нема ниту една фирма").max(IMPORT_LIMIT, `Најмногу ${IMPORT_LIMIT} фирми одеднаш`),
    }))
    .mutation(async ({ input, ctx }) => {
      const by = actor(ctx), results = await importRows(input.rows, { by, owner: by, file: input.file, dates: planned(input.calls, input.rows.length), dryRun: input.dryRun });
      const n = (k: string) => results.filter((r) => r.result === k).length;
      return { counts: { new: n("new"), customer: n("customer"), listed: n("listed"), repeat: n("repeat"), moved: results.filter((r) => r.moved).length }, results };
    }),

  // ═════════════ Подесување и извори ═════════════
  searchState: publicQuery.query(async () => ({ settings: await getSettings(), run: await lastRun(), progress: runProgress(), directory: await directoryState() })),
  /** Дејностите на вашите најдобри купувачи, за да се бараат слични. */
  bestReport: publicQuery.query(() => bestActivities(mkToday())),
  searchSettingsSave: publicQuery.input(prospectSettingsSchema).mutation(async ({ input }) => { await saveSettings(input); return { success: true }; }),
  /** „Барај сега“: почнува веднаш, а напредокот се гледа во searchState. */
  searchRun: publicQuery.mutation(async ({ ctx }) => {
    if (runProgress()) throw bad("Веќе се бара. Почекај да заврши.");
    runSearch(actor(ctx) ?? "рачно").catch((e) => console.error("[НАЈДИ КЛИЕНТИ]", e?.message ?? e));
    return { started: true };
  }),
  directoryLoad: publicQuery.input(z.object({ country: countryCode })).mutation(async ({ input }) => {
    const s = await directoryState(); if (s.running) throw bad(`Веќе се вчитува: ${countryLabel(s.running.country)}`);
    loadDirectory(input.country).catch((e) => console.error("[НАЈДИ КЛИЕНТИ] именик:", e?.message ?? e));
    return { started: true };
  }),
});
