// Продажба: преглед на клиент, контакт лица, поместување картички на таблата, белешки и задачи, извештај за продажбата.
// Клиентот е записот во `customers` (се менува само преку customers-router); картичка = `crm_opportunities`.
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { publicQuery } from "./middleware";
import { getPool } from "./queries/connection";
import { iso, loadRates } from "./rates-helper";
import { openDocs, manualPartnerBalances } from "./payment-status";
import { mkToday } from "./today";
import { moveDeal, touchDeal } from "./deal-sync";
import { syncPrimaryContact } from "./customer-contacts";
import { toMkd } from "@contracts/finance";
import { DEAL_STAGES, ACTIVITY_KINDS, OPEN_STAGES, bucketTasks, dealMetrics, parseTags, DEAL_STAGE_LABEL, type DealStage } from "@contracts/crm";

const q = async (text: string, params: any[] = []) => (await getPool().query(text, params)).rows as any[];
const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const actorName = (ctx: any): string | null => ctx?.actor?.name ?? null;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const num = (v: any) => (v === null || v === undefined ? null : Number(v));

/** Збир во денари: износите во евра/долари се претвораат по последниот курс; без курс не влегуваат во збирот. */
export async function mkdConverter() {
  const rate = await loadRates();
  const today = mkToday();
  return (value: unknown, currency: string | null | undefined) => toMkd(Number(value) || 0, currency, today, rate);
}

/** Отворено салдо на клиентот во денари (фактури + рачни налози). */
export async function customerOpenBalance(customerId: number): Promise<number> {
  const docs = (await openDocs()).filter((d) => d.docType === "invoice" && d.partnerId === customerId);
  const man = (await manualPartnerBalances()).customers.get(customerId) ?? 0;
  return Math.round((docs.reduce((s, d) => s + d.openMkd, 0) + man) * 100) / 100;
}

const mapContact = (r: any) => ({
  id: Number(r.id), customerId: Number(r.customer_id), customer: r.customer ?? null, name: r.name, position: r.position, email: r.email, phone: r.phone,
  isPrimary: !!r.is_primary, notes: r.notes, lastActivity: r.last_activity ?? null, createdAt: r.created_at,
});

const mapActivity = (a: any) => ({
  id: Number(a.id), customerId: num(a.customer_id), customer: a.customer ?? null, contactId: num(a.contact_id), contact: a.contact ?? null,
  opportunityId: num(a.opportunity_id), opportunity: a.opportunity ?? null, quotationId: num(a.quotation_id),
  kind: a.kind as string, subject: a.subject as string, notes: a.notes as string | null, dueDate: a.due_date ? iso(a.due_date) : null,
  doneAt: a.done_at, assignee: a.assignee as string | null, createdBy: a.created_by as string | null, createdAt: a.created_at, auto: !!a.auto_key,
});

const ACT_SELECT = `SELECT a.*, COALESCE(NULLIF(c.company, ''), c.name) AS customer, ct.name AS contact, o.title AS opportunity FROM crm_activities a
  LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN crm_contacts ct ON ct.id = a.contact_id LEFT JOIN crm_opportunities o ON o.id = a.opportunity_id`;

export const crmProProcedures = {
  // ═════════════ Клиенти ═════════════
  firmList: publicQuery
    .input(z.object({ search: z.string().max(100).optional(), tag: z.string().max(60).optional(), owner: z.string().max(160).optional(), inactive: z.boolean().optional() }).optional())
    .query(async ({ input }) => {
      const w: string[] = ["true"]; const p: any[] = [];
      if (input?.inactive !== undefined) w.push(input.inactive ? `c.is_active = 'inactive'` : `COALESCE(c.is_active, 'active') <> 'inactive'`);
      if (input?.search?.trim()) {
        p.push(`%${input.search.trim()}%`); const n = `$${p.length}`;
        w.push(`(c.name ILIKE ${n} OR c.company ILIKE ${n} OR c.edb ILIKE ${n} OR c.tax_number ILIKE ${n} OR c.city ILIKE ${n} OR c.phone ILIKE ${n} OR c.email ILIKE ${n}
          OR EXISTS (SELECT 1 FROM crm_contacts x WHERE x.customer_id = c.id AND x.name ILIKE ${n}))`);
      }
      if (input?.owner) { p.push(input.owner); w.push(`c.owner = $${p.length}`); }
      const rows = await q(`SELECT c.id, c.name, c.company, c.contact_person, c.city, c.email, c.phone, c.edb, c.tax_number, c.tags, c.owner, c.is_active,
          (SELECT COUNT(*)::int FROM crm_contacts x WHERE x.customer_id = c.id) AS contacts,
          (SELECT json_agg(json_build_object('v', o.value, 'c', o.currency)) FROM crm_opportunities o WHERE o.customer_id = c.id AND o.stage NOT IN ('won','lost')) AS deals,
          (SELECT MAX(COALESCE(a.done_at, a.created_at)) FROM crm_activities a WHERE a.customer_id = c.id AND (a.kind <> 'task' OR a.done_at IS NOT NULL) AND a.auto_key IS NULL) AS last_activity
        FROM customers c WHERE ${w.join(" AND ")} ORDER BY LOWER(COALESCE(NULLIF(c.company, ''), c.name)) LIMIT 1000`, p);
      const mkd = await mkdConverter();
      return rows.map((r) => {
        const deals = (r.deals ?? []) as { v: number; c: string | null }[];
        return {
          id: Number(r.id), name: r.company || r.name, legalName: r.name, contactPerson: r.contact_person ?? null, city: r.city, email: r.email, phone: r.phone, taxNumber: r.edb || r.tax_number || null,
          tags: parseTags(r.tags), owner: r.owner ?? null, active: r.is_active !== "inactive", contacts: r.contacts as number,
          openDeals: deals.length, openValue: Math.round(deals.reduce((a, d) => a + (mkd(d.v, d.c) ?? 0), 0)),
          lastActivity: r.last_activity,
        };
      }).filter((f) => !input?.tag || f.tags.some((t) => t.toLowerCase() === input.tag!.toLowerCase()));
    }),

  /** Сè за еден клиент на едно место. */
  firmById: publicQuery.input(z.object({ id: z.number() })).query(async ({ input }) => {
    const c = (await q(`SELECT * FROM customers WHERE id = $1`, [input.id]))[0];
    if (!c) throw new TRPCError({ code: "NOT_FOUND", message: "Клиентот не постои" });
    const mkd = await mkdConverter();
    const total = (rows: any[]) => Math.round(rows.reduce((a, r) => a + (mkd(r.v, r.currency) ?? 0), 0));
    const deals = await q(`SELECT value AS v, currency FROM crm_opportunities WHERE customer_id = $1 AND stage NOT IN ('won','lost')`, [input.id]);
    const quotes = await q(`SELECT total_amount AS v, currency FROM quotations WHERE customer_id = $1 AND status IN ('draft','sent','accepted')`, [input.id]);
    const last = (await q(`${ACT_SELECT} WHERE a.customer_id = $1 AND (a.kind <> 'task' OR a.done_at IS NOT NULL) AND a.auto_key IS NULL ORDER BY COALESCE(a.done_at, a.created_at) DESC LIMIT 1`, [input.id]))[0];
    const openTasks = (await q(`SELECT COUNT(*)::int AS n FROM crm_activities WHERE customer_id = $1 AND kind = 'task' AND done_at IS NULL`, [input.id]))[0];
    const prices = (await q(`SELECT COUNT(*)::int AS n FROM customer_prices WHERE customer_id = $1`, [input.id]).catch(() => [{ n: 0 }]))[0];
    const balance = await customerOpenBalance(input.id).catch(() => 0);
    return {
      id: Number(c.id), name: c.company || c.name, legalName: c.name, company: c.company, email: c.email, phone: c.phone, address: c.address, city: c.city, country: c.country,
      taxNumber: c.edb || c.tax_number || null, website: c.website ?? null, notes: c.notes, tags: parseTags(c.tags), owner: c.owner ?? null, active: c.is_active !== "inactive",
      paymentDays: c.payment_days ?? null, creditLimit: num(c.credit_limit), discountPct: Number(c.discount_pct ?? 0), specialPrices: prices?.n ?? 0,
      overview: {
        openDeals: deals.length, openDealsValue: total(deals), openQuotes: quotes.length, openQuotesValue: total(quotes), unpaid: balance,
        openTasks: openTasks.n, lastActivity: last ? mapActivity(last) : null,
        overCredit: c.credit_limit !== null && c.credit_limit !== undefined && balance > Number(c.credit_limit),
      },
    };
  }),

  /** Сите ознаки (за филтер). */
  firmTagsList: publicQuery.query(async () => {
    const rows = await q(`SELECT tags FROM customers WHERE tags IS NOT NULL AND tags <> ''`);
    const counts = new Map<string, number>();
    for (const r of rows) for (const t of parseTags(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
  }),

  /** Понуди, нарачки и фактури на клиентот. */
  firmDocsList: publicQuery.input(z.object({ id: z.number() })).query(async ({ input }) => {
    const quotes = await q(`SELECT id, quote_number, status, total_amount, currency, created_at, sent_at, valid_until FROM quotations WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 200`, [input.id]);
    const orders = await q(`SELECT o.id, o.order_number, o.status, o.total_amount, o.delivery_date, o.created_at, qt.currency FROM orders o LEFT JOIN quotations qt ON qt.id = o.quote_id WHERE o.customer_id = $1 ORDER BY o.created_at DESC LIMIT 200`, [input.id]);
    const invoices = await q(`SELECT id, invoice_number, invoice_type, status, total_amount, currency, issue_date, due_date FROM invoices WHERE customer_id = $1 AND status <> 'cancelled' ORDER BY issue_date DESC NULLS LAST, id DESC LIMIT 200`, [input.id]);
    return {
      quotes: quotes.map((r) => ({ id: Number(r.id), number: r.quote_number, status: r.status, total: Number(r.total_amount), currency: r.currency ?? "MKD", date: iso(r.created_at), sentAt: r.sent_at ? iso(r.sent_at) : null, validUntil: r.valid_until ? iso(r.valid_until) : null })),
      orders: orders.map((r) => ({ id: Number(r.id), number: r.order_number, status: r.status, total: Number(r.total_amount), currency: r.currency ?? "MKD", date: iso(r.created_at), deliveryDate: r.delivery_date ? iso(r.delivery_date) : null })),
      invoices: invoices.map((r) => ({ id: Number(r.id), number: r.invoice_number, type: r.invoice_type, status: r.status, total: Number(r.total_amount), currency: r.currency ?? "MKD", date: r.issue_date ? iso(r.issue_date) : null, dueDate: r.due_date ? iso(r.due_date) : null })),
    };
  }),

  /** Пратена е-пошта до клиентот (пораките со понуди од програмата). */
  firmEmailsList: publicQuery.input(z.object({ id: z.number().optional(), contactId: z.number().optional(), opportunityId: z.number().optional() })).query(async ({ input }) => {
    const w: string[] = []; const p: any[] = [];
    if (input.id) { p.push(input.id); w.push(`e.customer_id = $${p.length}`); }
    if (input.contactId) { p.push(input.contactId); w.push(`e.contact_id = $${p.length}`); }
    if (input.opportunityId) { p.push(input.opportunityId); w.push(`e.opportunity_id = $${p.length}`); }
    if (!w.length) return [];
    const rows = await q(`SELECT e.*, qt.quote_number, ct.name AS contact FROM crm_email_log e LEFT JOIN quotations qt ON qt.id = e.quotation_id LEFT JOIN crm_contacts ct ON ct.id = e.contact_id
      WHERE ${w.join(" AND ")} ORDER BY e.sent_at DESC LIMIT 200`, p);
    return rows.map((r) => ({ id: Number(r.id), direction: r.direction, to: r.to_addr, cc: r.cc_addr, subject: r.subject, body: r.body, attachment: r.attachment,
      quotationId: num(r.quotation_id), quoteNumber: r.quote_number ?? null, contact: r.contact ?? null, sentBy: r.sent_by, sentAt: r.sent_at }));
  }),

  // ═════════════ Контакт лица ═════════════
  contactList: publicQuery.input(z.object({ customerId: z.number().optional(), search: z.string().max(100).optional() }).optional()).query(async ({ input }) => {
    const w: string[] = []; const p: any[] = [];
    if (input?.customerId) { p.push(input.customerId); w.push(`x.customer_id = $${p.length}`); }
    if (input?.search) { p.push(`%${input.search}%`); w.push(`(x.name ILIKE $${p.length} OR x.email ILIKE $${p.length} OR x.phone ILIKE $${p.length} OR c.company ILIKE $${p.length} OR c.name ILIKE $${p.length})`); }
    const rows = await q(`SELECT x.*, COALESCE(NULLIF(c.company, ''), c.name) AS customer, (SELECT MAX(a.created_at) FROM crm_activities a WHERE a.contact_id = x.id) AS last_activity
      FROM crm_contacts x LEFT JOIN customers c ON c.id = x.customer_id ${w.length ? "WHERE " + w.join(" AND ") : ""}
      ORDER BY ${input?.customerId ? "x.is_primary DESC, x.name" : "x.name"} LIMIT 1000`, p);
    return rows.map(mapContact);
  }),
  contactById: publicQuery.input(z.object({ id: z.number() })).query(async ({ input }) => {
    const r = (await q(`SELECT x.*, COALESCE(NULLIF(c.company, ''), c.name) AS customer FROM crm_contacts x LEFT JOIN customers c ON c.id = x.customer_id WHERE x.id = $1`, [input.id]))[0];
    if (!r) throw new TRPCError({ code: "NOT_FOUND", message: "Контактот не постои" });
    const acts = await q(`${ACT_SELECT} WHERE a.contact_id = $1 ORDER BY COALESCE(a.due_date, a.created_at::date) DESC, a.id DESC LIMIT 200`, [input.id]);
    const deals = await q(`SELECT id, title, stage, value, currency FROM crm_opportunities WHERE contact_id = $1 ORDER BY updated_at DESC LIMIT 50`, [input.id]);
    return { ...mapContact(r), activities: acts.map(mapActivity), deals: deals.map((d) => ({ id: Number(d.id), title: d.title, stage: d.stage as string, value: Number(d.value), currency: (d.currency ?? "MKD") as string })) };
  }),
  contactSave: publicQuery
    .input(z.object({
      id: z.number().optional(), customerId: z.number(), name: z.string().min(2).max(255), position: z.string().max(160).nullable().optional(),
      email: z.union([z.literal(""), z.string().email()]).nullable().optional(), phone: z.string().max(60).nullable().optional(), isPrimary: z.boolean().default(false), notes: z.string().max(5000).nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const cust = (await q(`SELECT id FROM customers WHERE id = $1`, [input.customerId]))[0];
      if (!cust) throw bad("Избери клиент");
      const before = input.id ? (await q(`SELECT customer_id FROM crm_contacts WHERE id = $1`, [input.id]))[0] : null;
      if (input.id && !before) throw bad("Контактот веќе не постои — освежи ја страницата");
      // нов главен го тргнува стариот; прв контакт е секогаш главен (syncPrimaryContact)
      if (input.isPrimary) await q(`UPDATE crm_contacts SET is_primary = false WHERE customer_id = $1 AND ($2::int IS NULL OR id <> $2)`, [input.customerId, input.id ?? null]);
      const vals = [input.customerId, input.name.trim(), input.position?.trim() || null, input.email || null, input.phone?.trim() || null, input.isPrimary, input.notes?.trim() || null];
      let id = input.id ?? 0;
      if (input.id) await q(`UPDATE crm_contacts SET customer_id=$1, name=$2, position=$3, email=$4, phone=$5, is_primary=$6, notes=$7, updated_at=now() WHERE id=$8`, [...vals, input.id]);
      else id = Number((await q(`INSERT INTO crm_contacts (customer_id, name, position, email, phone, is_primary, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, vals))[0].id);
      await syncPrimaryContact(input.customerId);
      if (before && Number(before.customer_id) !== input.customerId) await syncPrimaryContact(Number(before.customer_id));
      return { id };
    }),
  contactDelete: publicQuery.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
    const c = (await q(`SELECT customer_id FROM crm_contacts WHERE id = $1`, [input.id]))[0];
    await q(`UPDATE crm_opportunities SET contact_id = NULL WHERE contact_id = $1`, [input.id]);
    await q(`UPDATE crm_activities SET contact_id = NULL WHERE contact_id = $1`, [input.id]);
    await q(`UPDATE crm_email_log SET contact_id = NULL WHERE contact_id = $1`, [input.id]);
    await q(`DELETE FROM crm_contacts WHERE id = $1`, [input.id]);
    if (c) await syncPrimaryContact(Number(c.customer_id));
    return { success: true };
  }),

  // ═════════════ Табла „Потенцијални продажби“ ═════════════
  /** Картичка повлечена во друга колона (или сменета од мени). Поврзаната понуда добива ист статус. */
  dealMove: publicQuery
    .input(z.object({ id: z.number(), stage: z.enum(DEAL_STAGES), lostReason: z.string().max(40).nullable().optional(), lostNote: z.string().max(1000).nullable().optional() }))
    .mutation(async ({ input, ctx }) => ({ success: true, ...(await moveDeal({ ...input, by: actorName(ctx) })) })),

  /** Луѓе за избор на продавач или извршител: корисниците што работат во Продажба и имињата што веќе се користени. */
  crmPeopleList: publicQuery.query(async () => {
    const rows = await q(`SELECT DISTINCT n FROM (
        SELECT name AS n FROM app_users WHERE COALESCE(is_active, 'active') = 'active' AND role IN ('admin', 'manager')
        UNION SELECT owner FROM crm_opportunities UNION SELECT owner FROM customers UNION SELECT salesperson FROM quotations UNION SELECT assignee FROM crm_activities
      ) x WHERE n IS NOT NULL AND TRIM(n) <> '' ORDER BY n LIMIT 200`).catch(() => [] as any[]);
    return rows.map((r) => String(r.n));
  }),

  // ═════════════ Активности и задачи ═════════════
  activityFeedList: publicQuery
    .input(z.object({
      customerId: z.number().optional(), contactId: z.number().optional(), opportunityId: z.number().optional(),
      kind: z.enum(ACTIVITY_KINDS).optional(), assignee: z.string().max(160).optional(), openOnly: z.boolean().optional(), limit: z.number().int().min(1).max(500).default(200),
    }).optional())
    .query(async ({ input }) => {
      const w: string[] = []; const p: any[] = [];
      if (input?.customerId) { p.push(input.customerId); w.push(`a.customer_id = $${p.length}`); }
      if (input?.contactId) { p.push(input.contactId); w.push(`a.contact_id = $${p.length}`); }
      if (input?.opportunityId) { p.push(input.opportunityId); w.push(`a.opportunity_id = $${p.length}`); }
      if (input?.kind) { p.push(input.kind); w.push(`a.kind = $${p.length}`); }
      if (input?.assignee) { p.push(input.assignee); w.push(`COALESCE(a.assignee, a.created_by) = $${p.length}`); }
      if (input?.openOnly) w.push(`a.kind = 'task' AND a.done_at IS NULL`);
      p.push(input?.limit ?? 200);
      const rows = await q(`${ACT_SELECT} ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY COALESCE(a.due_date, a.created_at::date) DESC, a.id DESC LIMIT $${p.length}`, p);
      return rows.map(mapActivity);
    }),

  /** „Мои задачи“: доцнат, денес, наскоро, подоцна. Задача без извршител (автоматска, од порталот) ја гледа секој за да не остане ничија. */
  myTasksList: publicQuery.input(z.object({ all: z.boolean().default(false), assignee: z.string().max(160).optional() }).optional()).query(async ({ input, ctx }) => {
    // без вистински корисник (отворен режим без најава) нема „јас“ → сите задачи
    const me = ctx?.actor?.id ? actorName(ctx) : null;
    const who = input?.assignee ?? (input?.all ? null : me);
    const p: any[] = []; let w = `a.kind = 'task' AND a.done_at IS NULL`;
    if (who) { p.push(who); w += ` AND (a.assignee = $1 OR NULLIF(a.assignee, '') IS NULL)`; }
    const rows = (await q(`${ACT_SELECT} WHERE ${w} ORDER BY a.due_date NULLS LAST, a.id LIMIT 500`, p)).map(mapActivity);
    const today = mkToday();
    const b = bucketTasks(rows, today);
    return { date: today, who, overdue: b.overdue, today: b.today, upcoming: b.upcoming, later: b.later, counts: { overdue: b.overdue.length, today: b.today.length, upcoming: b.upcoming.length, later: b.later.length } };
  }),

  activityUpsert: publicQuery
    .input(z.object({
      id: z.number().optional(), customerId: z.number().nullable().optional(), contactId: z.number().nullable().optional(), opportunityId: z.number().nullable().optional(),
      quotationId: z.number().nullable().optional(), kind: z.enum(ACTIVITY_KINDS), subject: z.string().min(2).max(300), notes: z.string().max(5000).nullable().optional(),
      dueDate: dateStr.nullable().optional(), assignee: z.string().max(160).nullable().optional(), done: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      let customerId = input.customerId ?? null;
      // клиентот се зема од картичката или од контактот ако не е даден
      if (!customerId && input.opportunityId) customerId = num((await q(`SELECT customer_id FROM crm_opportunities WHERE id = $1`, [input.opportunityId]))[0]?.customer_id);
      if (!customerId && input.contactId) customerId = num((await q(`SELECT customer_id FROM crm_contacts WHERE id = $1`, [input.contactId]))[0]?.customer_id);
      if (!customerId && !input.opportunityId && !input.contactId) throw bad("Избери клиент");
      const doneAt = input.kind === "task" ? (input.done ? new Date() : null) : new Date();
      const assignee = input.assignee?.trim() || (input.kind === "task" && ctx?.actor?.id ? actorName(ctx) : null);
      if (input.id) {
        await q(`UPDATE crm_activities SET customer_id=$1, contact_id=$2, opportunity_id=$3, quotation_id=$4, kind=$5, subject=$6, notes=$7, due_date=$8, assignee=$9,
          done_at = CASE WHEN $10::boolean THEN COALESCE(done_at, now()) ELSE NULL END WHERE id=$11`,
          [customerId, input.contactId ?? null, input.opportunityId ?? null, input.quotationId ?? null, input.kind, input.subject, input.notes ?? null, input.dueDate ?? null, assignee, input.kind !== "task" || !!input.done, input.id]);
        return { id: input.id };
      }
      const r = await q(`INSERT INTO crm_activities (customer_id, contact_id, opportunity_id, quotation_id, kind, subject, notes, due_date, done_at, assignee, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [customerId, input.contactId ?? null, input.opportunityId ?? null, input.quotationId ?? null, input.kind, input.subject, input.notes ?? null, input.dueDate ?? null, doneAt, assignee, actorName(ctx)]);
      if (input.opportunityId) await touchDeal(input.opportunityId, input.kind);
      return { id: Number(r[0].id) };
    }),

  // ═════════════ Извештај за продажбата (износите се во денари) ═════════════
  crmReport: publicQuery.input(z.object({ from: dateStr, to: dateStr })).query(async ({ input }) => {
    const mkd = await mkdConverter();
    let noRate = 0;
    const inMkd = (v: unknown, c: string | null) => { const x = mkd(v, c); if (x === null) noRate++; return x ?? 0; };
    const byStage = new Map<string, { n: number; v: number; w: number }>();
    for (const o of await q(`SELECT stage, value, currency, probability FROM crm_opportunities WHERE stage = ANY($1::text[])`, [OPEN_STAGES])) {
      const x = byStage.get(o.stage) ?? { n: 0, v: 0, w: 0 };
      const v = inMkd(o.value, o.currency);
      x.n++; x.v += v; x.w += v * (Number(o.probability) || 0) / 100;
      byStage.set(o.stage, x);
    }
    const closed = (await q(`SELECT stage, created_at, COALESCE(closed_at, updated_at) AS closed_at, value, currency, COALESCE(NULLIF(TRIM(owner), ''), '—') AS who FROM crm_opportunities
      WHERE stage IN ('won','lost') AND COALESCE(closed_at, updated_at)::date BETWEEN $1 AND $2`, [input.from, input.to]))
      .map((r) => ({ stage: r.stage as string, createdAt: r.created_at, closedAt: r.closed_at, value: inMkd(r.value, r.currency), who: r.who as string }));
    const m = dealMetrics(closed);
    const conv = (await q(`SELECT COUNT(*)::int AS quotes,
        COUNT(*) FILTER (WHERE qt.converted_order_id IS NOT NULL OR qt.status = 'converted' OR EXISTS (SELECT 1 FROM orders o WHERE o.quote_id = qt.id))::int AS converted
      FROM quotations qt WHERE qt.created_at::date BETWEEN $1 AND $2`, [input.from, input.to]))[0];
    const acts = await q(`SELECT COALESCE(NULLIF(TRIM(COALESCE(a.assignee, a.created_by)), ''), '—') AS who, a.kind, COUNT(*)::int AS n,
        COUNT(*) FILTER (WHERE a.kind = 'task' AND a.done_at IS NOT NULL)::int AS done
      FROM crm_activities a WHERE a.created_at::date BETWEEN $1 AND $2 AND a.auto_key IS NULL GROUP BY 1, 2`, [input.from, input.to]);
    const per = new Map<string, { who: string; total: number; tasksDone: number; byKind: Record<string, number> }>();
    for (const r of acts) {
      const x = per.get(r.who) ?? { who: r.who as string, total: 0, tasksDone: 0, byKind: {} as Record<string, number> };
      x.total += r.n; x.tasksDone += r.done; const k = String(r.kind); x.byKind[k] = (x.byKind[k] ?? 0) + r.n;
      per.set(r.who, x);
    }
    const byOwner = [...new Set(closed.map((c) => c.who))].map((who) => {
      const own = closed.filter((c) => c.who === who);
      const won = own.filter((c) => c.stage === "won"), lost = own.length - won.length;
      return { who, won: won.length, lost, wonValue: won.reduce((a, c) => a + c.value, 0), winRate: own.length ? won.length / own.length : null };
    }).sort((a, b) => b.wonValue - a.wonValue);
    return {
      pipeline: OPEN_STAGES.map((s) => {
        const r = byStage.get(s);
        return { stage: s as DealStage, label: DEAL_STAGE_LABEL[s], count: r?.n ?? 0, value: Math.round(r?.v ?? 0), weighted: Math.round(r?.w ?? 0) };
      }),
      /** износи во странска валута без внесен курс (не се во збировите) */
      noRate,
      deals: m,
      quoteToOrder: { quotes: conv?.quotes ?? 0, converted: conv?.converted ?? 0, rate: conv?.quotes ? conv.converted / conv.quotes : null },
      activitiesBySalesperson: [...per.values()].sort((a, b) => b.total - a.total),
      winBySalesperson: byOwner,
    };
  }),
};
