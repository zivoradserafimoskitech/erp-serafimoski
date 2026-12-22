// Продажба:
//  • потенцијални продажби (crm_opportunities, „картички“ на таблата): барање → контакт → понуда → добиена/изгубена (со причина), веројатност, вредност
//  • активности по клиент: повик, средба, е-пошта, посета, белешка, задача со рок
//  • причина за изгубена понуда
//  • портал за клиенти: таен линк (токен) — нарачки, фактури, сертификати, барање за понуда со цртеж
//  • продажни услови: попуст, посебни цени, кредитен лимит
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createHash, randomBytes } from "crypto";
import { createRouter, publicQuery } from "./middleware";
import { getPool } from "./queries/connection";
import { iso, loadRates } from "./rates-helper";
import { openDocs } from "./payment-status";
import { nextStepFromTimeline } from "./crm-next-step";
import { mkToday } from "./today";
import { crmProProcedures, customerOpenBalance } from "./crm-pro";
import { crmReminderProcedures } from "./crm-reminders";
import { closeSettledTasks, moveDeal, syncDealFromQuote } from "./deal-sync";
import { toMkd } from "@contracts/finance";
import { DEAL_STAGES, LOST_REASONS, STAGE_PROBABILITY } from "@contracts/crm";

const q = async (text: string, params: any[] = []) => (await getPool().query(text, params)).rows as any[];
const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const actor = (ctx: any) => ctx?.actor?.name ?? null;
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const mapOpp = (r: any) => ({
  id: r.id, customerId: r.customer_id, customer: r.customer ?? r.company ?? null, company: r.company, contactName: r.contact_name, email: r.email, phone: r.phone,
  title: r.title, value: Number(r.value), currency: r.currency, probability: r.probability, stage: r.stage, expectedClose: r.expected_close ? iso(r.expected_close) : null,
  source: r.source, lostReason: r.lost_reason, quotationId: r.quotation_id, quoteNumber: r.quote_number ?? null, owner: r.owner, notes: r.notes, products: r.products ?? null,
  files: Number(r.files ?? 0), createdAt: r.created_at, updatedAt: r.updated_at,
  contactId: r.contact_id ? Number(r.contact_id) : null, contact: r.contact ?? r.contact_name ?? null, contactEmail: r.contact_email ?? null,
  lostNote: r.lost_note ?? null, closedAt: r.closed_at ?? null, quoteStatus: r.quote_status ?? null, quoteSentAt: r.quote_sent_at ?? null,
  /** рокот на првата отворена задача; null = нема договорен следен чекор */
  nextTask: r.next_task_id ? { subject: r.next_task as string, dueDate: r.next_task_due ? iso(r.next_task_due) : null } : null,
});

export const crmRouter = createRouter({
  ...crmProProcedures,
  ...crmReminderProcedures,
  // ===== Потенцијални продажби (crm_opportunities) =====
  oppList: publicQuery.input(z.object({ includeClosed: z.boolean().default(false), customerId: z.number().optional(), contactId: z.number().optional(), id: z.number().optional() }).optional()).query(async ({ input }) => {
    const w: string[] = [input?.includeClosed || input?.id ? "true" : "o.stage NOT IN ('won','lost')"]; const p: any[] = [];
    if (input?.customerId) { p.push(input.customerId); w.push(`o.customer_id = $${p.length}`); }
    if (input?.contactId) { p.push(input.contactId); w.push(`o.contact_id = $${p.length}`); }
    if (input?.id) { p.push(input.id); w.push(`o.id = $${p.length}`); }
    const rows = await q(`SELECT o.*, COALESCE(NULLIF(c.company, ''), c.name) AS customer, qt.quote_number, qt.status AS quote_status, qt.sent_at AS quote_sent_at, ct.name AS contact, ct.email AS contact_email,
        (SELECT COUNT(*) FROM crm_files f WHERE f.opportunity_id = o.id) AS files, nt.id AS next_task_id, nt.subject AS next_task, nt.due_date AS next_task_due
      FROM crm_opportunities o LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN quotations qt ON qt.id = o.quotation_id LEFT JOIN crm_contacts ct ON ct.id = o.contact_id
      LEFT JOIN LATERAL (SELECT a.id, a.subject, a.due_date FROM crm_activities a WHERE a.opportunity_id = o.id AND a.kind = 'task' AND a.done_at IS NULL ORDER BY a.due_date NULLS LAST, a.id LIMIT 1) nt ON true
      WHERE ${w.join(" AND ")} ORDER BY o.updated_at DESC LIMIT 1000`, p);
    // збировите по колона се во денари: евра/долари по последниот курс (null = нема внесен курс)
    const rate = await loadRates();
    const today = mkToday();
    return rows.map((r) => { const o = mapOpp(r); return { ...o, valueMkd: toMkd(o.value || 0, o.currency, today, rate) }; });
  }),
  oppSave: publicQuery
    .input(z.object({
      id: z.number().optional(),
      customerId: z.number(),
      company: z.string().max(255).optional(),
      contactName: z.string().max(255).optional(),
      email: z.string().max(320).optional(),
      phone: z.string().max(60).optional(),
      title: z.string().min(2).max(300),
      value: z.number().min(0).default(0),
      currency: z.string().max(10).optional(),
      /** непратена → според фазата */
      probability: z.number().int().min(0).max(100).optional(),
      stage: z.enum(DEAL_STAGES).default("new"),
      expectedClose: dateStr.nullable().optional(),
      source: z.string().max(30).optional(),
      lostReason: z.string().max(40).nullable().optional(),
      quotationId: z.number().nullable().optional(),
      owner: z.string().max(160).optional(),
      notes: z.string().optional(),
      products: z.string().max(2000).optional(),
      contactId: z.number().nullable().optional(),
      lostNote: z.string().max(1000).nullable().optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      if (!input.customerId) throw bad("Избери клиент (или додај нов од формуларот)");
      if (input.contactId) {
        const ct = (await q(`SELECT customer_id FROM crm_contacts WHERE id = $1`, [input.contactId]))[0];
        if (!ct || Number(ct.customer_id) !== input.customerId) throw bad("Контактот не е од избраниот клиент");
      }
      const closed = input.stage === "won" || input.stage === "lost";
      if (input.stage === "lost" && !input.lostReason) throw bad("Избери зошто е изгубена");
      const cust = (await q(`SELECT id, name, company FROM customers WHERE id = $1`, [input.customerId]))[0];
      if (!cust) throw bad("Клиентот не постои");
      const company = input.company || cust.company || cust.name;
      if (input.id) {
        const before = (await q(`SELECT stage FROM crm_opportunities WHERE id = $1`, [input.id]))[0];
        if (!before) throw bad("Картичката веќе не постои — освежи ја страницата");
        // прво колоната (со проверка и со понудата), па другите полиња — одбиено поместување не запишува ништо
        const moved = before.stage !== input.stage ? await moveDeal({ id: input.id, stage: input.stage, lostReason: input.lostReason, lostNote: input.lostNote, by: actor(ctx) }) : null;
        await q(`UPDATE crm_opportunities SET customer_id=$1, company=$2, contact_name=COALESCE($3, contact_name), email=COALESCE($4, email), phone=COALESCE($5, phone), title=$6, value=$7, currency=COALESCE($8, currency), probability=COALESCE($9, probability),
          expected_close=$10, source=$11, lost_reason=$12, quotation_id=COALESCE($13, quotation_id), owner=$14, notes=$15, products=$16, contact_id=$17, lost_note=$18, updated_at=now() WHERE id=$19`,
          [input.customerId, company, input.contactName ?? null, input.email ?? null, input.phone ?? null, input.title, input.value, input.currency ?? null, closed ? STAGE_PROBABILITY[input.stage] : input.probability ?? null,
           input.expectedClose ?? null, input.source ?? null, input.stage === "lost" ? input.lostReason ?? null : null, input.quotationId ?? null, input.owner ?? null, input.notes ?? null, input.products ?? null,
           input.contactId ?? null, input.stage === "lost" ? input.lostNote ?? null : null, input.id]);
        await closeSettledTasks(); // нов рок → старата задача „поминат рок“ веќе не важи
        return { id: input.id, quote: moved?.quote ?? null };
      }
      const r = await q(`INSERT INTO crm_opportunities (customer_id, company, contact_name, email, phone, title, value, currency, probability, stage, expected_close, source, lost_reason, quotation_id, owner, notes, products, contact_id, lost_note, closed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, CASE WHEN $20 THEN now() ELSE NULL END) RETURNING id`,
        [input.customerId, company, input.contactName ?? null, input.email ?? null, input.phone ?? null, input.title, input.value, input.currency ?? "MKD", closed ? STAGE_PROBABILITY[input.stage] : input.probability ?? STAGE_PROBABILITY[input.stage], input.stage,
         input.expectedClose ?? null, input.source ?? null, input.lostReason ?? null, input.quotationId ?? null, input.owner ?? actor(ctx), input.notes ?? null, input.products ?? null,
         input.contactId ?? null, input.stage === "lost" ? input.lostNote ?? null : null, closed]);
      return { id: Number(r[0].id), quote: null as { number: string; status: string } | null };
    }),
  /** Картичката се брише; понудата и белешките остануваат кај клиентот. */
  oppDelete: publicQuery.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
    await q(`UPDATE quotations SET opportunity_id = NULL WHERE opportunity_id = $1`, [input.id]);
    await q(`UPDATE crm_email_log SET opportunity_id = NULL WHERE opportunity_id = $1`, [input.id]);
    await q(`DELETE FROM crm_activities WHERE opportunity_id = $1 AND (customer_id IS NULL OR auto_key IS NOT NULL)`, [input.id]);
    await q(`UPDATE crm_activities SET opportunity_id = NULL WHERE opportunity_id = $1`, [input.id]);
    await q(`DELETE FROM crm_opportunities WHERE id = $1`, [input.id]);
    await closeSettledTasks();
    return { success: true };
  }),
  oppFiles: publicQuery.input(z.object({ id: z.number() })).query(async ({ input }) =>
    (await q(`SELECT id, file_name, mime, data, created_at FROM crm_files WHERE opportunity_id = $1 ORDER BY id`, [input.id]))
      .map((f) => ({ id: f.id, fileName: f.file_name, mime: f.mime, data: f.data, createdAt: f.created_at }))),
  /** Веќе направена понуда се врзува со картичката; колоната се одредува од статусот на понудата. */
  oppLinkQuotation: publicQuery.input(z.object({ id: z.number(), quotationId: z.number() })).mutation(async ({ input }) => {
    await q(`UPDATE crm_opportunities SET quotation_id = $2, updated_at = now() WHERE id = $1`, [input.id, input.quotationId]);
    await q(`UPDATE quotations SET opportunity_id = COALESCE(opportunity_id, $1) WHERE id = $2`, [input.id, input.quotationId]);
    await syncDealFromQuote(input.quotationId);
    return { success: true };
  }),

  /** Изгубена понуда: причина (и можноста, ако е поврзана, станува изгубена). */
  quotationLost: publicQuery
    .input(z.object({ quotationId: z.number(), reason: z.enum(Object.keys(LOST_REASONS) as [string, ...string[]]), note: z.string().max(1000).optional() }))
    .mutation(async ({ input }) => {
      const cur = (await q(`SELECT status, quote_number FROM quotations WHERE id = $1`, [input.quotationId]))[0];
      if (!cur) throw bad("Понудата не постои");
      if (cur.status === "converted") throw bad(`Понудата ${cur.quote_number} е претворена во нарачка — ако клиентот се откажал, откажете ја нарачката`);
      await q(`UPDATE quotations SET status = 'rejected', lost_reason = $2, lost_note = $3, updated_at = now() WHERE id = $1`, [input.quotationId, input.reason, input.note ?? null]);
      await syncDealFromQuote(input.quotationId);
      return { success: true };
    }),

  /** Статистика: вредност во тек (пондерирана), добиени/изгубени, причини за губење (понуди + можности). */
  crmStats: publicQuery.input(z.object({ from: dateStr, to: dateStr })).query(async ({ input }) => {
    // вредноста во тек е во денари: можностите во евра/долари се претвораат по последниот курс
    const rate = await loadRates();
    const today = mkToday();
    const byStage = new Map<string, { stage: string; n: number; v: number; w: number }>();
    let noRate = 0;
    for (const o of await q(`SELECT stage, value, currency, probability FROM crm_opportunities WHERE stage NOT IN ('won','lost')`)) {
      const s = byStage.get(o.stage) ?? { stage: o.stage, n: 0, v: 0, w: 0 };
      s.n++;
      const mkd = toMkd(Number(o.value) || 0, o.currency, today, rate);
      if (mkd === null) noRate++;
      else { s.v += mkd; s.w += mkd * (Number(o.probability) || 0) / 100; }
      byStage.set(o.stage, s);
    }
    const pipe = [...byStage.values()];
    const quotes = (await q(`SELECT status, COUNT(*)::int AS n FROM quotations WHERE created_at::date BETWEEN $1 AND $2 GROUP BY status`, [input.from, input.to]));
    const lost = (await q(`SELECT reason, SUM(n)::int AS n FROM (
        SELECT lost_reason AS reason, COUNT(*) AS n FROM quotations WHERE lost_reason IS NOT NULL AND updated_at::date BETWEEN $1 AND $2 GROUP BY 1
        UNION ALL
        SELECT lost_reason, COUNT(*) FROM crm_opportunities WHERE stage = 'lost' AND quotation_id IS NULL AND lost_reason IS NOT NULL AND updated_at::date BETWEEN $1 AND $2 GROUP BY 1
      ) x GROUP BY reason ORDER BY 2 DESC`, [input.from, input.to]));
    const won = quotes.filter((r) => ["accepted", "converted"].includes(r.status)).reduce((s, r) => s + r.n, 0);
    const lostN = quotes.filter((r) => r.status === "rejected").reduce((s, r) => s + r.n, 0);
    return {
      pipeline: pipe.map((r) => ({ stage: r.stage, count: r.n, value: Math.round(r.v), weighted: Math.round(r.w) })),
      /** можности во странска валута без внесен курс (не се во збирот) */
      noRate,
      quotes: { total: quotes.reduce((s, r) => s + r.n, 0), won, lost: lostN, winRate: won + lostN ? won / (won + lostN) : null },
      lostReasons: lost.map((r) => ({ reason: r.reason, label: LOST_REASONS[r.reason] ?? r.reason, count: r.n })),
    };
  }),

  // ===== Задачи (внес, листа и „Мои задачи“ се во crm-pro) =====
  activityDone: publicQuery.input(z.object({ id: z.number(), done: z.boolean() })).mutation(async ({ input }) => {
    await q(`UPDATE crm_activities SET done_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1`, [input.id, input.done]);
    await closeSettledTasks(); // и известувањето за таа задача е прочитано
    return { success: true };
  }),
  activityDelete: publicQuery.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
    await q(`DELETE FROM crm_activities WHERE id = $1`, [input.id]);
    return { success: true };
  }),

  // ===== Портал за клиенти =====
  portalLinks: publicQuery.input(z.object({ customerId: z.number() })).query(async ({ input }) =>
    (await q(`SELECT id, created_by, created_at, expires_at, revoked_at, last_used_at FROM customer_portal_tokens WHERE customer_id = $1 ORDER BY created_at DESC`, [input.customerId]))
      .map((t) => ({ id: t.id, createdBy: t.created_by, createdAt: t.created_at, expiresAt: t.expires_at, revokedAt: t.revoked_at, lastUsedAt: t.last_used_at }))),
  /** Нов таен линк. Токенот се покажува само сега (во базата е само хеш). */
  portalLinkCreate: publicQuery.input(z.object({ customerId: z.number(), days: z.number().int().min(1).max(3650).default(365) })).mutation(async ({ input, ctx }) => {
    const token = randomBytes(24).toString("base64url");
    await q(`INSERT INTO customer_portal_tokens (customer_id, token_hash, created_by, expires_at) VALUES ($1,$2,$3, now() + ($4 || ' days')::interval)`, [input.customerId, sha(token), actor(ctx), String(input.days)]);
    return { token, path: `/portal/${token}` };
  }),
  portalLinkRevoke: publicQuery.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
    await q(`UPDATE customer_portal_tokens SET revoked_at = now() WHERE id = $1`, [input.id]);
    return { success: true };
  }),


  /** Еден клик: можност → нацрт понуда (предпополнет клиент/наслов/вредност). */
  oppToQuotation: publicQuery
    .input(z.object({ opportunityId: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const opp = (await q(`SELECT * FROM crm_opportunities WHERE id = $1`, [input.opportunityId]))[0];
      if (!opp) throw bad("Картичката веќе не постои — освежи ја страницата");
      if (opp.quotation_id) {
        await q(`UPDATE quotations SET opportunity_id = COALESCE(opportunity_id, $2) WHERE id = $1`, [opp.quotation_id, input.opportunityId]).catch(() => {});
        const qn = (await q(`SELECT quote_number FROM quotations WHERE id = $1`, [opp.quotation_id]))[0];
        return { id: Number(opp.quotation_id), quoteNumber: qn?.quote_number ?? null, existing: true };
      }
      let customerId = opp.customer_id ? Number(opp.customer_id) : null;
      if (!customerId) {
        if (!opp.company && !opp.contact_name) throw bad("Избери клиент или внеси име на фирма пред понуда");
        const name = (opp.company || opp.contact_name || "Нов клиент").slice(0, 255);
        const ins = await q(
          `INSERT INTO customers (name, company, contact_person, email, phone, is_active) VALUES ($1,$2,$3,$4,$5,'active') RETURNING id`,
          [name, opp.company ?? name, opp.contact_name ?? null, opp.email ?? null, opp.phone ?? null],
        );
        customerId = Number(ins[0].id);
        const { addFirstContact } = await import("./customer-contacts");
        await addFirstContact(customerId, { name: opp.contact_name, email: opp.email, phone: opp.phone });
        await q(`UPDATE crm_opportunities SET customer_id = $2 WHERE id = $1`, [input.opportunityId, customerId]);
      }
      const { getNextDocNumber } = await import("./counters-helper");
      const quoteNumber = await getNextDocNumber("quote");
      const vatRate = 18;
      const sub = Number(opp.value) || 0;
      const vat = Math.round(sub * vatRate) / 100;
      // забелешката на понудата се печати за купувачот → само описот на производите; интерната белешка останува на картичката
      const notes = opp.products?.trim() || null;
      // рок на плаќање од условите на клиентот (Ценовници → услови), инаку 14 дена
      const days = (await q(`SELECT payment_days FROM customers WHERE id = $1`, [customerId]))[0]?.payment_days;
      const paymentTerms = days !== null && days !== undefined ? (Number(days) === 0 ? "авансно" : `${Number(days)} дена`) : "14 дена";
      const r = await q(
        `INSERT INTO quotations (quote_number, customer_id, status, subtotal, vat_rate, vat_amount, total_amount, currency, notes, payment_terms, created_by, salesperson, opportunity_id)
         VALUES ($1,$2,'draft',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [quoteNumber, customerId, sub.toFixed(2), vatRate, vat.toFixed(2), (sub + vat).toFixed(2), opp.currency || "MKD", notes, paymentTerms, ctx?.actor?.id ?? null, opp.owner ?? actor(ctx), input.opportunityId],
      );
      const id = Number(r[0].id);
      if (sub > 0) {
        await q(
          `INSERT INTO quotation_items (quotation_id, item_type, description, quantity, unit, unit_price, total_price, vat_rate, sort_order)
           VALUES ($1,'service',$2,1,'ком',$3,$3,$4,0)`,
          [id, (opp.title || "Услуга").slice(0, 500), sub.toFixed(2), vatRate],
        );
      }
      // нацртот уште не е пратен → „Се прави понуда“; „Понуда пратена“ доаѓа со праќањето
      await q(`UPDATE crm_opportunities SET quotation_id = $2, updated_at = now() WHERE id = $1`, [input.opportunityId, id]);
      await syncDealFromQuote(id);
      await q(`INSERT INTO crm_activities (customer_id, opportunity_id, quotation_id, kind, subject, done_at, created_by, auto_key)
        VALUES ($1,$2,$3,'note',$4, now(), $5, $6)`, [customerId, input.opportunityId, id, `Направена понуда ${quoteNumber}`, actor(ctx), `quote_created:${id}`]);
      return { id, quoteNumber, existing: false };
    }),


  /** Поврзани документи: понуда → нарачка → испратници → фактури. */
  oppTimeline: publicQuery.input(z.object({ id: z.number() })).query(async ({ input }) => {
    const opp = (await q(`SELECT * FROM crm_opportunities WHERE id = $1`, [input.id]))[0];
    if (!opp) throw bad("Картичката веќе не постои — освежи ја страницата");
    let quoteId = opp.quotation_id ? Number(opp.quotation_id) : null;
    if (!quoteId) {
      const via = (await q(`SELECT id FROM quotations WHERE opportunity_id = $1 ORDER BY id DESC LIMIT 1`, [input.id]).catch(() => []))[0];
      if (via) quoteId = Number(via.id);
    }
    const quote = quoteId
      ? (await q(`SELECT id, quote_number, status, sent_at, converted_order_id FROM quotations WHERE id = $1`, [quoteId]))[0]
      : null;
    let orderId = quote?.converted_order_id ? Number(quote.converted_order_id) : null;
    if (!orderId && quoteId) {
      const o = (await q(`SELECT id FROM orders WHERE quote_id = $1 ORDER BY id DESC LIMIT 1`, [quoteId]).catch(() => []))[0];
      if (o) orderId = Number(o.id);
    }
    const order = orderId
      ? (await q(`SELECT id, order_number, status, total_amount FROM orders WHERE id = $1`, [orderId]))[0]
      : null;
    const dns = orderId
      ? await q(`SELECT id, dn_number, status, issue_date FROM delivery_notes WHERE order_id = $1 AND status <> 'cancelled' ORDER BY id`, [orderId]).catch(() => [])
      : [];
    const invoices = orderId
      ? await q(`SELECT id, invoice_number, status, invoice_type, total_amount FROM invoices WHERE order_id = $1 AND status <> 'cancelled' ORDER BY id`, [orderId]).catch(() => [])
      : (quoteId
        ? await q(`SELECT id, invoice_number, status, invoice_type, total_amount FROM invoices WHERE quotation_id = $1 AND status <> 'cancelled' ORDER BY id`, [quoteId]).catch(() => [])
        : []);
    const steps = [
      quote ? { kind: "quote" as const, id: Number(quote.id), number: quote.quote_number, status: quote.status, href: `/ponudi?open=${quote.id}` } : null,
      order ? { kind: "order" as const, id: Number(order.id), number: order.order_number, status: order.status, href: `/klienti?order=${order.id}` } : null,
      ...dns.map((d: any) => ({ kind: "delivery" as const, id: Number(d.id), number: d.dn_number, status: d.status, href: `/ispratnici?q=${encodeURIComponent(d.dn_number)}` })),
      ...invoices.map((i: any) => ({ kind: "invoice" as const, id: Number(i.id), number: i.invoice_number, status: i.status, href: `/smetkovodstvo?open=${i.id}`, invoiceType: i.invoice_type })),
    ].filter(Boolean);
    return {
      opportunityId: input.id,
      customerId: opp.customer_id ? Number(opp.customer_id) : null,
      quotationId: quoteId,
      orderId,
      steps,
      next: nextStepFromTimeline({ stage: opp.stage, quote: quote ? { id: Number(quote.id), number: quote.quote_number, status: quote.status, sentAt: quote.sent_at ? iso(quote.sent_at) : null } : null, order: order ? { id: Number(order.id), number: order.order_number, status: order.status } : null, hasDn: dns.length > 0, hasInvoice: invoices.length > 0 }),
    };
  }),

  // ===== Продажни услови =====
  customerTerms: publicQuery.input(z.object({ customerId: z.number() })).query(async ({ input }) => {
    const c = (await q(`SELECT id, COALESCE(NULLIF(company, ''), name) AS name, discount_pct, credit_limit, payment_days FROM customers WHERE id = $1`, [input.customerId]))[0];
    if (!c) throw bad("Клиентот не постои");
    const prices = await q(`SELECT cp.*, CASE cp.item_type WHEN 'material' THEN m.name WHEN 'service' THEN s.name ELSE p.name END AS item
      FROM customer_prices cp LEFT JOIN materials m ON cp.item_type = 'material' AND m.id = cp.ref_id LEFT JOIN services s ON cp.item_type = 'service' AND s.id = cp.ref_id
      LEFT JOIN products p ON cp.item_type = 'product' AND p.id = cp.ref_id WHERE cp.customer_id = $1 ORDER BY item`, [input.customerId]);
    const balance = await customerOpenBalance(input.customerId);
    // однесување при плаќање: просечно доцнење на платените фактури (последни 12 месеци)
    const late = (await q(`SELECT AVG(GREATEST(0, (pd - i.due_date)))::numeric(10,1) AS avg_late, COUNT(*)::int AS n FROM invoices i
      JOIN LATERAL (SELECT MAX(t.tx_date) AS pd FROM payment_allocations a JOIN bank_transactions t ON t.id = a.tx_id WHERE a.doc_type = 'invoice' AND a.doc_id = i.id) x ON x.pd IS NOT NULL
      WHERE i.customer_id = $1 AND i.status = 'paid' AND i.due_date IS NOT NULL AND i.issue_date >= CURRENT_DATE - 365`, [input.customerId]))[0];
    return {
      customerId: c.id, name: c.name, discountPct: Number(c.discount_pct ?? 0), creditLimit: c.credit_limit === null ? null : Number(c.credit_limit), paymentDays: c.payment_days,
      openBalance: balance, avgDaysLate: late?.n ? Number(late.avg_late) : null, paidInvoices: late?.n ?? 0,
      prices: prices.map((r) => ({ id: r.id, itemType: r.item_type, refId: r.ref_id, item: r.item, price: r.price === null ? null : Number(r.price), discountPct: r.discount_pct === null ? null : Number(r.discount_pct), note: r.note })),
    };
  }),
  customerTermsSave: publicQuery
    .input(z.object({ customerId: z.number(), discountPct: z.number().min(0).max(100).default(0), creditLimit: z.number().min(0).nullable(), paymentDays: z.number().int().min(0).max(365).nullable() }))
    .mutation(async ({ input }) => {
      await q(`UPDATE customers SET discount_pct = $2, credit_limit = $3, payment_days = $4, updated_at = now() WHERE id = $1`, [input.customerId, input.discountPct, input.creditLimit, input.paymentDays]);
      return { success: true };
    }),
  customerPriceSave: publicQuery
    .input(z.object({ customerId: z.number(), itemType: z.enum(["material", "service", "product"]), refId: z.number(), price: z.number().min(0).nullable(), discountPct: z.number().min(0).max(100).nullable(), note: z.string().max(300).optional() }))
    .mutation(async ({ input }) => {
      if (input.price === null && input.discountPct === null) throw bad("Внеси цена или попуст");
      await q(`INSERT INTO customer_prices (customer_id, item_type, ref_id, price, discount_pct, note) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (customer_id, item_type, ref_id) DO UPDATE SET price = EXCLUDED.price, discount_pct = EXCLUDED.discount_pct, note = EXCLUDED.note`,
        [input.customerId, input.itemType, input.refId, input.price, input.discountPct, input.note ?? null]);
      return { success: true };
    }),
  customerPriceDelete: publicQuery.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
    await q(`DELETE FROM customer_prices WHERE id = $1`, [input.id]);
    return { success: true };
  }),
  /** Цена за купувачот: посебна цена → посебен попуст на ставката → општ попуст на купувачот. */
  priceFor: publicQuery.input(z.object({ customerId: z.number(), itemType: z.enum(["material", "service", "product"]), refId: z.number(), basePrice: z.number() })).query(async ({ input }) => {
    const c = (await q(`SELECT discount_pct FROM customers WHERE id = $1`, [input.customerId]))[0];
    const sp = (await q(`SELECT price, discount_pct FROM customer_prices WHERE customer_id = $1 AND item_type = $2 AND ref_id = $3`, [input.customerId, input.itemType, input.refId]))[0];
    if (sp?.price !== null && sp?.price !== undefined) return { price: Number(sp.price), rule: "посебна цена за купувачот" };
    const d = sp?.discount_pct !== null && sp?.discount_pct !== undefined ? Number(sp.discount_pct) : Number(c?.discount_pct ?? 0);
    return { price: Math.round(input.basePrice * (1 - d / 100) * 100) / 100, rule: d ? `попуст ${d}%` : null };
  }),
  /** Кредитен лимит: отворено + нов износ наспроти лимитот. Само предупредува — не блокира. */
  creditCheck: publicQuery.input(z.object({ customerId: z.number(), amount: z.number().default(0) })).query(async ({ input }) => {
    const c = (await q(`SELECT credit_limit FROM customers WHERE id = $1`, [input.customerId]))[0];
    const limit = c?.credit_limit === null || c?.credit_limit === undefined ? null : Number(c.credit_limit);
    const open = await customerOpenBalance(input.customerId);
    const overdue = (await openDocs()).filter((d) => d.docType === "invoice" && d.partnerId === input.customerId && d.dueDate && d.dueDate < mkToday());
    const overdueMkd = Math.round(overdue.reduce((s, d) => s + d.openMkd, 0) * 100) / 100;
    const after = Math.round((open + input.amount) * 100) / 100;
    const over = limit !== null && after > limit;
    const strict = process.env.CREDIT_LIMIT_STRICT === "true";
    return { limit, open, after, over, blocked: strict && over, overdueMkd, overdueCount: overdue.length, strict };
  }),
});

// ───────────── Портал (јавни адреси без најава — само со таен токен) ─────────────

export async function portalCustomer(token: string): Promise<number | null> {
  if (!/^[\w-]{20,64}$/.test(token)) return null;
  const r = (await q(`SELECT id, customer_id FROM customer_portal_tokens WHERE token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`, [sha(token)]))[0];
  if (!r) return null;
  q(`UPDATE customer_portal_tokens SET last_used_at = now() WHERE id = $1`, [r.id]).catch(() => {});
  return Number(r.customer_id);
}

export async function portalData(customerId: number) {
  const c = (await q(`SELECT id, COALESCE(NULLIF(company, ''), name) AS name, email FROM customers WHERE id = $1`, [customerId]))[0];
  const company = (await q(`SELECT name, address, phone, email, bank_account, bank_name, iban, swift, edb, logo_url IS NOT NULL AS has_logo FROM company_settings LIMIT 1`))[0] ?? {};
  const orders = await q(`SELECT o.id, o.order_number, o.status, o.delivery_date, o.total_amount, o.created_at, qt.currency,
      (SELECT string_agg(DISTINCT w.status, ',') FROM work_orders w WHERE w.order_id = o.id AND w.status <> 'cancelled') AS wo_status,
      (SELECT MAX(d.delivery_date) FROM delivery_notes d WHERE d.order_id = o.id AND d.status <> 'cancelled') AS delivered
    FROM orders o LEFT JOIN quotations qt ON qt.id = o.quote_id WHERE o.customer_id = $1 AND o.status <> 'cancelled' ORDER BY o.created_at DESC LIMIT 100`, [customerId]).catch(() => []);
  const open = new Map((await openDocs({ includeProforma: true })).filter((d) => d.docType === "invoice" && d.partnerId === customerId).map((d) => [d.id, d]));
  const invoices = await q(`SELECT id, invoice_number, invoice_type, issue_date, due_date, total_amount, currency, status FROM invoices
    WHERE customer_id = $1 AND status NOT IN ('draft','cancelled') AND invoice_type IN ('standard','proforma','credit_note') ORDER BY issue_date DESC, id DESC LIMIT 200`, [customerId]);
  const certs = await q(`SELECT c.id, c.material_name, c.heat_number, c.cert_number, c.cert_standard, c.cert_url, c.created_at, dn.dn_number FROM dn_certificates c
    JOIN delivery_notes dn ON dn.id = c.delivery_note_id WHERE dn.customer_id = $1 ORDER BY c.created_at DESC LIMIT 200`, [customerId]).catch(() => []);
  return {
    customer: { id: c?.id, name: c?.name },
    company: { name: company.name, address: company.address, phone: company.phone, email: company.email, bankAccount: company.bank_account, bankName: company.bank_name, iban: company.iban, swift: company.swift },
    orders: orders.map((o) => ({ id: o.id, number: o.order_number, status: o.status, deliveryDate: o.delivery_date ? iso(o.delivery_date) : null, total: Number(o.total_amount), currency: o.currency ?? "MKD",
      created: iso(o.created_at), production: o.wo_status, delivered: o.delivered ? iso(o.delivered) : null })),
    invoices: invoices.map((i) => ({ id: i.id, number: i.invoice_number, type: i.invoice_type, date: iso(i.issue_date), dueDate: i.due_date ? iso(i.due_date) : null,
      total: Number(i.total_amount), currency: i.currency, status: i.status, open: open.get(i.id)?.open ?? 0 })),
    certificates: certs.map((x) => ({ id: x.id, material: x.material_name, heat: x.heat_number, number: x.cert_number, standard: x.cert_standard,
      url: x.cert_url && /^https?:\/\//.test(x.cert_url) ? x.cert_url : null, hasFile: !!x.cert_url, dn: x.dn_number, date: iso(x.created_at) })),
  };
}

/** Барање за понуда од порталот: нова картичка со прикачени цртежи, задача „Одговори“ и известување до продавачот на клиентот. */
export async function portalRfq(customerId: number, input: { title: string; message: string; contact?: string; files: { name: string; mime: string; data: string }[] }) {
  const c = (await q(`SELECT COALESCE(NULLIF(company, ''), name) AS name, email, phone, NULLIF(TRIM(owner), '') AS owner FROM customers WHERE id = $1`, [customerId]))[0];
  const r = await q(`INSERT INTO crm_opportunities (customer_id, company, contact_name, email, phone, title, stage, source, notes, probability, owner) VALUES ($1,$2,$3,$4,$5,$6,'new','portal',$7,$8,$9) RETURNING id`,
    [customerId, c?.name ?? null, input.contact?.slice(0, 255) || null, c?.email ?? null, c?.phone ?? null, input.title.slice(0, 300), input.message.slice(0, 5000), STAGE_PROBABILITY.new, c?.owner ?? null]);
  const id = Number(r[0].id);
  for (const f of input.files.slice(0, 10)) await q(`INSERT INTO crm_files (opportunity_id, file_name, mime, data) VALUES ($1,$2,$3,$4)`, [id, f.name.slice(0, 255), f.mime.slice(0, 120), f.data]);
  const key = `portal_request:${id}`; // се затвора сама штом картичката ќе излезе од „Ново барање“
  await q(`INSERT INTO crm_activities (customer_id, opportunity_id, kind, subject, notes, due_date, assignee, auto_key, created_by) VALUES ($1,$2,'task',$3,$4,$5::date + 1,$6,$7,'портал')`,
    [customerId, id, `Одговори на барање за понуда: ${input.title}`.slice(0, 300), input.message.slice(0, 2000), mkToday(), c?.owner ?? null, key]);
  await q(`INSERT INTO crm_notifications (recipient, kind, title, link, dedupe_key) VALUES ($1,'portal_request',$2,$3,$4) ON CONFLICT (dedupe_key) DO NOTHING`,
    [c?.owner ?? null, `Ново барање за понуда од ${c?.name ?? "клиент"}: ${input.title}`.slice(0, 300), `/crm?deal=${id}`, key]);
  return { id };
}
