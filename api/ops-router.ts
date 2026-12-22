// Оперативни извештаи и модули: добивка по нарачка, распоред на производство,
// контрола на квалитет (неусогласености/рекламации) и одржување на машини.
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { createRouter, publicQuery } from "./middleware";
import { getPool } from "./queries/connection";
import { loadRates, iso } from "./rates-helper";
import { toMkd, round2 } from "@contracts/finance";
import { autoSchedule, addDays, spreadHours, pickMachine } from "@contracts/schedule";
import { logAudit } from "./audit-helper";
import { isDraftNumber } from "./invoice-numbering";
import { mkToday } from "./today";
import { paidByDoc } from "./payment-status";

const q = async (text: string, params: any[] = []) => (await getPool().query(text, params)).rows as any[];
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const todayIso = () => mkToday();

async function nextNumber(table: string, column: string, prefix: string, date: string) {
  const y = date.slice(0, 4);
  const r = await q(`SELECT COUNT(*)::int n FROM ${table} WHERE ${column} LIKE $1`, [`${prefix}-%/${y}`]);
  let n = r[0].n + 1;
  for (;;) {
    const num = `${prefix}-${String(n).padStart(3, "0")}/${y}`;
    if (!(await q(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [num])).length) return num;
    n++;
  }
}


// ===================== ТЕК НА НАРАЧКА =====================
type StageStatus = "done" | "current" | "todo" | "skipped";
interface Stage { key: string; label: string; status: StageStatus; detail: string; href?: string; action?: string; actionLabel?: string; refId?: number }

/**
 * Групно ги пресметува чекорите за повеќе зделки (без N+1 прашања): понуди, и нарачки внесени без понуда
 * (кај нив понудата, про-фактурата и авансот се прескокнати).
 */
async function computeFlows(quoteIds: number[], orderOnlyIds: number[] = []) {
  if (!quoteIds.length && !orderOnlyIds.length) return [];
  const quotes = quoteIds.length ? await q(`SELECT qt.*, c.name AS customer, c.company FROM quotations qt LEFT JOIN customers c ON c.id = qt.customer_id WHERE qt.id = ANY($1)`, [quoteIds]) : [];
  // нарачка без понуда → „зделка“ со иста форма (износот е без ДДВ, во денари)
  if (orderOnlyIds.length) {
    for (const o of await q(`SELECT o.id, o.order_number, o.total_amount, o.created_at, c.name AS customer, c.company FROM orders o
        LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ANY($1)`, [orderOnlyIds])) {
      quotes.push({ id: null, orderOnly: true, quote_number: o.order_number, customer: o.customer, company: o.company, total_amount: o.total_amount,
        currency: "MKD", status: "converted", converted_order_id: o.id, payment_schedule: null, created_at: o.created_at });
    }
  }
  const orderIds = quotes.map(x => x.converted_order_id).filter(Boolean);
  const [proformas, wos, dns, invs, paid, orders] = await Promise.all([
    q(`SELECT id, invoice_number, quotation_id, total_amount, currency FROM invoices WHERE invoice_type = 'proforma' AND status <> 'cancelled' AND quotation_id = ANY($1)`, [quoteIds]),
    q(`SELECT id, wo_number, status, order_id, quotation_id FROM work_orders WHERE status <> 'cancelled' AND (quotation_id = ANY($1) OR order_id = ANY($2))`, [quoteIds, orderIds]),
    orderIds.length ? q(`SELECT id, dn_number, order_id FROM delivery_notes WHERE status <> 'cancelled' AND order_id = ANY($1)`, [orderIds]) : Promise.resolve([]),
    q(`SELECT id, invoice_number, order_id, quotation_id, proforma_id, delivery_note_id, total_amount, currency, status FROM invoices WHERE invoice_type = 'standard' AND status NOT IN ('cancelled')
      AND (order_id = ANY($1) OR quotation_id = ANY($2) OR proforma_id IN (SELECT id FROM invoices WHERE invoice_type = 'proforma' AND quotation_id = ANY($2)))`, [orderIds, quoteIds]),
    // платено по документ: банка, благајна, книжно одобрување, компензација и распределен аванс — во валутата на документот
    paidByDoc(),
    orderIds.length ? q(`SELECT o.id, o.order_number, o.status,
        (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.quantity::numeric - COALESCE(oi.delivered_qty, 0) > 0.0005) AS open_items,
        EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND COALESCE(oi.delivered_qty, 0) > 0.0005) AS some_delivered
      FROM orders o WHERE o.id = ANY($1)`, [orderIds]) : Promise.resolve([]),
  ]);
  const paidOf = (invId: number) => paid.get(`invoice:${invId}`) ?? 0;
  const { parseSchedule, advancePercent } = await import("@contracts/payment-terms");
  const fmt = (n: number, cur: string) => `${n.toLocaleString("mk-MK", { maximumFractionDigits: 2 })} ${cur === "MKD" ? "ден" : cur}`;

  return quotes.map(qt => {
    // нарачка без понуда нема ид на понуда: -1 за да не се „поврзе“ со документи што немаат понуда
    const qid = qt.id ? Number(qt.id) : -1;
    const cur = qt.currency || "MKD";
    const total = Number(qt.total_amount);
    const order = orders.find(o => Number(o.id) === Number(qt.converted_order_id));
    const pf = proformas.filter(p => Number(p.quotation_id) === qid);
    const myWos = wos.filter(w => Number(w.quotation_id) === qid || (order && Number(w.order_id) === Number(order.id)));
    const myDns = order ? dns.filter(d => Number(d.order_id) === Number(order.id)) : [];
    // фактури за зделката: од нарачката, од понудата или направени од нејзината про-фактура; нацртот уште не е фактура
    const allInv = invs.filter(i => (order && Number(i.order_id) === Number(order.id)) || Number(i.quotation_id) === qid || pf.some(p => Number(p.id) === Number(i.proforma_id)));
    const myInv = allInv.filter(i => i.status !== "draft");
    const draftInv = allInv.filter(i => i.status === "draft");
    const sched = parseSchedule(qt.payment_schedule);
    const advPct = sched ? advancePercent(sched) : 0;
    const advNeeded = Math.round(total * advPct) / 100;
    const advPaid = pf.reduce((a, p) => a + paidOf(p.id), 0);
    // наплата во валутата на фактурите (авансот по про-фактура е веќе засметан во фактурите)
    const invCur = String(myInv[0]?.currency || cur).toUpperCase();
    const invTotal = myInv.reduce((a, i) => a + Number(i.total_amount), 0);
    const invPaid = myInv.reduce((a, i) => a + paidOf(i.id), 0);
    const orderOnly = !!qt.orderOnly;
    const accepted = ["accepted", "converted"].includes(qt.status);
    const woDone = myWos.length > 0 && myWos.every(w => w.status === "completed");
    const firstWo = myWos[0];
    const cancelled = order?.status === "cancelled";
    // испорачаното се знае по ставка од нарачката: сè е испорачано, или само дел
    const openItems = Number(order?.open_items ?? 0);
    const delivered = order?.status === "delivered" || (!!order?.some_delivered && openItems === 0);
    const partly = !delivered && !!order?.some_delivered;
    const dnNames = myDns.map(d => d.dn_number).join(", ");
    // робата излегла, а налог нема: испорачано од залиха, производство не се чека
    const fromStock = !myWos.length && (delivered || partly || myDns.length > 0);
    // испратници без фактура: кога се фактурира по испратница (или нема налог од кој се прави фактурата)
    const dnLeft = myInv.length ? (myInv.every(i => i.delivery_note_id) ? myDns.filter(d => !myInv.some(i => Number(i.delivery_note_id) === Number(d.id))) : [])
      : firstWo ? [] : myDns;
    const invDone = myInv.length > 0 && !dnLeft.length;

    const st: Stage[] = [];
    st.push(orderOnly ? { key: "quote", label: "Понуда", status: "skipped", detail: "нарачка внесена без понуда" }
      : { key: "quote", label: "Понуда", status: accepted ? "done" : qt.status === "rejected" || qt.status === "expired" ? "skipped" : "current",
      detail: `${qt.quote_number} · ${fmt(total, cur)}`, href: `/ponudi?open=${qt.id}`, action: accepted ? undefined : "accept", actionLabel: "Прифатена од клиентот" });
    st.push({ key: "proforma", label: "Про-фактура", status: pf.length ? "done" : advPct > 0 ? "todo" : "skipped",
      detail: pf.length ? pf.map(p => p.invoice_number).join(", ") : advPct > 0 ? "потребна за авансот" : "не е потребна (без аванс)",
      href: pf[0] ? `/smetkovodstvo?open=${pf[0].id}` : undefined, action: pf.length ? undefined : "proforma", actionLabel: "Направи про-фактура" });
    st.push({ key: "advance", label: `Аванс${advPct ? ` ${advPct}%` : ""}`, status: advPct === 0 ? "skipped" : advPaid >= advNeeded - 0.01 ? "done" : "todo",
      detail: advPct === 0 ? "нема аванс" : `${fmt(advPaid, cur)} од ${fmt(advNeeded, cur)}`, action: advPct > 0 && advPaid < advNeeded - 0.01 && pf.length ? "payment" : undefined, actionLabel: "Евидентирај уплата", refId: pf[0]?.id });
    st.push({ key: "order", label: "Нарачка", status: order ? "done" : "todo", detail: order ? order.order_number : "уште не е потврдена",
      href: order ? `/klienti?order=${order.id}` : undefined, action: order ? undefined : "convert", actionLabel: "Потврди нарачка" });
    st.push({ key: "wo", label: "Производство", status: woDone ? "done" : fromStock ? "skipped" : myWos.length ? "current" : "todo",
      detail: fromStock ? "испорачано од залиха, без налог" : !myWos.length ? "нема работен налог"
        : `${myWos.map(w => `${w.wo_number}${w.status === "completed" ? " ✓" : ""}`).join(", ")}${delivered && !woDone ? " — робата е испорачана, налогот уште е отворен" : ""}`,
      href: firstWo ? `/proizvodstvo?open=${firstWo.id}` : undefined, action: myWos.length || fromStock ? undefined : "workorder", actionLabel: "Отвори работен налог", refId: firstWo?.id });
    st.push({ key: "delivery", label: "Испратница", status: partly ? "todo" : myDns.length ? "done" : delivered ? "skipped" : "todo",
      detail: partly ? `испорачан е дел${dnNames ? ` (${dnNames})` : ""}, ${openItems === 1 ? "чека уште 1 ставка" : `чекаат уште ${openItems} ставки`}`
        : dnNames || (delivered ? "испорачано без испратница" : woDone ? "производството е готово" : "по завршено производство"),
      href: myDns.length ? `/ispratnici?q=${encodeURIComponent(myDns[0].dn_number)}` : partly ? "/ispratnici" : undefined,
      action: !myDns.length && !delivered && woDone ? "delivery" : undefined, actionLabel: "Направи испратница", refId: firstWo?.id });
    const pfOpen = pf.find(p => !allInv.some(i => Number(i.proforma_id) === Number(p.id)));
    const draftNamed = draftInv.filter(i => !isDraftNumber(i.invoice_number)).map(i => i.invoice_number);
    st.push({ key: "invoice", label: "Фактура", status: invDone ? "done" : draftInv.length ? "current" : "todo",
      detail: invDone ? myInv.map(i => i.invoice_number).join(", ")
        : draftInv.length ? (draftNamed.length ? `нацрт ${draftNamed.join(", ")} — уште не е издадена` : "нацрт — уште не е издадена, бројот се доделува при издавање")
        : myInv.length ? `${myInv.map(i => i.invoice_number).join(", ")}; без фактура: ${dnLeft.map(d => d.dn_number).join(", ")}` : "уште не е фактурирано",
      href: !invDone && draftInv[0] ? `/smetkovodstvo?open=${draftInv[0].id}` : dnLeft[0] ? `/ispratnici?q=${encodeURIComponent(dnLeft[0].dn_number)}`
        : myInv[0] ? `/smetkovodstvo?open=${myInv[0].id}` : undefined,
      // нацрт → отвори го за издавање; испратница без фактура → на испратницата; има налог → фактура од налогот; инаку → фактура од про-фактурата
      action: invDone ? undefined : draftInv.length || dnLeft.length ? "open" : firstWo && order ? "invoice" : pfOpen ? "invoice_pf" : undefined,
      actionLabel: draftInv.length ? "Издади ја фактурата" : dnLeft.length ? "Фактурирај ја испратницата" : "Направи фактура",
      refId: draftInv.length ? draftInv[0].id : firstWo && order ? firstWo.id : pfOpen?.id });
    const paidDone = myInv.length > 0 && invPaid >= invTotal - 0.01;
    st.push({ key: "payment", label: "Наплата", status: paidDone ? "done" : "todo",
      detail: myInv.length ? `${fmt(invPaid, invCur)} од ${fmt(invTotal, invCur)}` : "по фактура", action: myInv.length && !paidDone ? "payment" : undefined, actionLabel: "Евидентирај наплата", refId: myInv[0]?.id });

    // откажана нарачка: нема следен чекор
    if (cancelled) for (const x of st) {
      if (x.key === "order") { x.status = "skipped"; x.detail = `${order!.order_number} — откажана`; }
      else if (x.status !== "done") x.status = "skipped";
      x.action = undefined;
    }

    // тековен чекор = првиот што не е завршен/прескокнат
    const cur_i = st.findIndex(x => x.status === "todo" || x.status === "current");
    if (cur_i >= 0) st[cur_i].status = "current";
    for (let i = cur_i + 1; cur_i >= 0 && i < st.length; i++) if (st[i].status === "current") st[i].status = "todo";
    return {
      dealKey: orderOnly ? `o:${qt.converted_order_id}` : `q:${qt.id}`,
      quotationId: orderOnly ? null : Number(qt.id) as number | null, quoteNumber: qt.quote_number as string, customer: (qt.company || qt.customer) as string | null,
      total, currency: cur, createdAt: iso(qt.created_at),
      orderId: order ? Number(order.id) : null, cancelled, closed: !cancelled && cur_i < 0, currentStage: cur_i >= 0 ? st[cur_i].key : null, stages: st,
    };
  });
}

export const opsRouter = createRouter({

  // ===================== ТЕЛЕФОН ЗА ПОДОТ =====================
  /** Издавање материјал од подот: постоечки ред од налогот, или нов материјал што веднаш се издава. */
  floorIssue: publicQuery
    .input(z.object({
      workOrderId: z.number(), woMaterialId: z.number().optional(), materialId: z.number().optional(),
      quantity: z.number().positive(), operator: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }): Promise<{ success: boolean; unitCost: string }> => {
      const wo = (await q(`SELECT id, wo_number, status FROM work_orders WHERE id = $1`, [input.workOrderId]))[0];
      if (!wo) throw new Error("Налогот не постои");
      if (wo.status === "completed" || wo.status === "cancelled") throw new Error("Налогот е затворен");
      const wh = (await q(`SELECT id FROM warehouses ORDER BY (code = 'GL-MAT') DESC, (type = 'raw_materials') DESC, id LIMIT 1`))[0];
      if (!wh) throw new Error("Нема магацин за материјали");
      let rowId = input.woMaterialId;
      let materialId = input.materialId;
      if (rowId) {
        const r = (await q(`SELECT material_id, is_actual FROM work_order_materials WHERE id = $1 AND work_order_id = $2`, [rowId, input.workOrderId]))[0];
        if (!r) throw new Error("Материјалот не е на овој налог");
        if (r.is_actual === "actual") throw new Error("Овој материјал е веќе издаден");
        materialId = Number(r.material_id);
        await q(`UPDATE work_order_materials SET quantity = $2 WHERE id = $1`, [rowId, input.quantity]);
      } else {
        if (!materialId) throw new Error("Избери материјал");
        const ins = await q(`INSERT INTO work_order_materials (work_order_id, material_id, quantity, unit_cost, total_cost, is_actual, notes)
          VALUES ($1,$2,$3,0,0,'planned',$4) RETURNING id`, [input.workOrderId, materialId, input.quantity, input.operator ? `Од подот: ${input.operator}` : "Од подот"]);
        rowId = Number(ins[0].id);
      }
      // целиот рутер (не под-рутер), за проверката на дозволи да ја види патеката storage.issueMaterial
      const mod: any = await import("./router");
      const caller: any = mod.appRouter.createCaller(ctx);
      try {
        const r: { unitCost: string } = await caller.storage.issueMaterial({
          materialId: materialId!, warehouseId: Number(wh.id), quantity: String(input.quantity),
          sourceDocType: "work_order", sourceDocId: input.workOrderId, reference: wo.wo_number, woMaterialId: rowId,
        });
        return { success: true, unitCost: r.unitCost };
      } catch (e) {
        // нов ред што не можел да се издаде (нема залиха) -- тргни го, да не остане празен ред
        if (!input.woMaterialId && rowId) await q(`DELETE FROM work_order_materials WHERE id = $1 AND is_actual <> 'actual'`, [rowId]);
        throw e;
      }
    }),

  // ===================== ТЕК НА НАРАЧКА =====================
  /** Тек на една зделка: по понуда, или по нарачка (нарачка од понуда → текот на понудата). */
  dealFlow: publicQuery
    .input(z.object({ quotationId: z.number().optional(), orderId: z.number().optional() }))
    .query(async ({ input }) => {
      if (input.quotationId) return (await computeFlows([input.quotationId]))[0] ?? null;
      if (!input.orderId) return null;
      const qt = (await q(`SELECT id FROM quotations WHERE converted_order_id = $1 LIMIT 1`, [input.orderId]))[0];
      return (await (qt ? computeFlows([Number(qt.id)]) : computeFlows([], [input.orderId])))[0] ?? null;
    }),

  dealList: publicQuery
    .input(z.object({ includeClosed: z.boolean().default(false) }).optional())
    .query(async ({ input }) => {
      const ids = (await q(`SELECT id FROM quotations WHERE status NOT IN ('rejected', 'expired') ORDER BY created_at DESC LIMIT 300`)).map(r => Number(r.id));
      // и нарачките внесени без понуда
      const orderOnly = (await q(`SELECT o.id FROM orders o WHERE o.status <> 'cancelled' AND o.quote_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM quotations qt WHERE qt.converted_order_id = o.id) ORDER BY o.created_at DESC LIMIT 300`)).map(r => Number(r.id));
      const flows = await computeFlows(ids, orderOnly);
      const order = ["quote", "proforma", "advance", "order", "wo", "delivery", "invoice", "payment"];
      return flows.filter(f => !f.cancelled && (input?.includeClosed || !f.closed))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(f => ({ ...f, stageIndex: f.currentStage ? order.indexOf(f.currentStage) : order.length }));
    }),

  /** Налог за нарачка: ако веќе има налог од понудата (без нарачка) -- поврзи го; инаку создади нов. */
  dealCreateWorkOrder: publicQuery
    .input(z.object({ quotationId: z.number() }))
    .mutation(async ({ input }) => {
      const qt = (await q(`SELECT id, converted_order_id FROM quotations WHERE id = $1`, [input.quotationId]))[0];
      if (!qt?.converted_order_id) throw new Error("Прво потврди ја нарачката");
      const free = (await q(`SELECT id, wo_number FROM work_orders WHERE quotation_id = $1 AND order_id IS NULL AND status <> 'cancelled' ORDER BY id LIMIT 1`, [input.quotationId]))[0];
      if (free) {
        await q(`UPDATE work_orders SET order_id = $2 WHERE id = $1`, [free.id, qt.converted_order_id]);
        await q(`UPDATE orders SET status = 'in_production' WHERE id = $1 AND status = 'confirmed'`, [qt.converted_order_id]);
        return { linked: true, woNumber: free.wo_number as string, orderId: Number(qt.converted_order_id) };
      }
      return { linked: false, woNumber: null, orderId: Number(qt.converted_order_id) };
    }),

  // ===================== ДОБИВКА ПО НАРАЧКА =====================
  profitabilityReport: publicQuery
    .input(z.object({ from: dateStr, to: dateStr }))
    .query(async ({ input }) => {
      const rate = await loadRates();
      const orders = await q(`SELECT o.id, o.order_number, o.status, o.created_at, o.cost_amount, c.name AS customer,
          COALESCE((SELECT SUM(total_price) FROM order_items oi WHERE oi.order_id = o.id), 0) AS items_net, o.total_amount,
          qt.currency AS quote_currency, qt.quote_number, qt.cost_amount AS quote_cost
        FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
        LEFT JOIN quotations qt ON qt.converted_order_id = o.id
        WHERE o.created_at::date BETWEEN $1 AND $2 AND o.status <> 'cancelled'
        ORDER BY o.created_at DESC LIMIT 500`, [input.from, input.to]);
      if (!orders.length) return { rows: [], totals: { revenue: 0, plannedCost: 0, actualCost: 0, profit: 0, counted: 0 } };
      const ids = orders.map(o => o.id);
      const wos = await q(`SELECT w.id, w.order_id, w.wo_number, w.status, w.cost_amount FROM work_orders w WHERE w.order_id = ANY($1)`, [ids]);
      const woIds = wos.map(w => w.id);
      const mats = woIds.length ? await q(`SELECT work_order_id, is_actual, SUM(total_cost) s FROM work_order_materials WHERE work_order_id = ANY($1) GROUP BY 1, 2`, [woIds]) : [];
      const ops = woIds.length ? await q(`SELECT work_order_id, SUM(cost_amount) s,
          SUM(COALESCE(NULLIF(actual_time, 0), 0)) actual_h, SUM(COALESCE(estimated_time, 0)) est_h
        FROM work_order_operations WHERE work_order_id = ANY($1) GROUP BY 1`, [woIds]) : [];
      const invs = await q(`SELECT order_id, subtotal, currency, issue_date, invoice_type FROM invoices
        WHERE order_id = ANY($1) AND invoice_type IN ('standard','credit_note') AND status NOT IN ('draft','cancelled')`, [ids]);

      const rows = orders.map(o => {
        const myWos = wos.filter(w => Number(w.order_id) === Number(o.id));
        const wIds = new Set(myWos.map(w => Number(w.id)));
        const matActual = mats.filter(m => wIds.has(Number(m.work_order_id)) && m.is_actual === "actual").reduce((a, m) => a + Number(m.s), 0);
        const matPlanned = mats.filter(m => wIds.has(Number(m.work_order_id)) && m.is_actual !== "actual").reduce((a, m) => a + Number(m.s), 0);
        const opCost = ops.filter(x => wIds.has(Number(x.work_order_id))).reduce((a, x) => a + Number(x.s), 0);
        const hours = ops.filter(x => wIds.has(Number(x.work_order_id))).reduce((a, x) => a + Number(x.actual_h || 0), 0);
        const date = iso(o.created_at);
        const cur = String(o.quote_currency || "MKD");
        // Приход: фактурирано (во денари) ако има; инаку договорено по нарачка
        const myInv = invs.filter(i => Number(i.order_id) === Number(o.id));
        let revenue: number | null;
        let revenueSource: "invoiced" | "order";
        if (myInv.length) {
          revenueSource = "invoiced";
          revenue = myInv.reduce<number | null>((a, i) => {
            const v = toMkd((i.invoice_type === "credit_note" ? -1 : 1) * Math.abs(Number(i.subtotal)), i.currency, iso(i.issue_date), rate);
            return a === null || v === null ? null : a + v;
          }, 0);
        } else {
          revenueSource = "order";
          // нарачка без ставки (рачно внесена) -- вредноста на нарачката
          const net = Number(o.items_net) || Number(o.total_amount) || 0;
          revenue = toMkd(net, cur, date, rate) ?? toMkd(net, cur, todayIso(), rate);
        }
        // трошоците во понудата се секогаш во денари (од набавните цени), без разлика на валутата на понудата;
        // ако нема понуда, планот е збир од пресметките на налозите
        const woPlanned = myWos.reduce((a, w) => a + Number(w.cost_amount || 0), 0);
        const plannedCost = Number(o.quote_cost || 0) || Number(o.cost_amount || 0) || woPlanned;
        // Трошок: од налозите; без налог -- проценка од понудата; без ниедно -- непознат (добивката не се смета)
        const costSource: "workorders" | "estimate" | "unknown" = myWos.length && (matActual + matPlanned + opCost) > 0 ? "workorders"
          : plannedCost > 0 ? "estimate" : "unknown";
        const actualCost = costSource === "workorders" ? round2(matActual + matPlanned + opCost) : costSource === "estimate" ? round2(plannedCost) : 0;
        const done = myWos.length > 0 && myWos.every(w => w.status === "completed");
        const profit = revenue === null || costSource === "unknown" || !revenue ? null : round2(revenue - actualCost);
        return {
          orderId: o.id, orderNumber: o.order_number, customer: o.customer, status: o.status, date, quoteNumber: o.quote_number,
          currency: cur, revenue: revenue === null ? null : round2(revenue), revenueSource,
          plannedCost: round2(plannedCost), actualCost, materialCost: round2(matActual + matPlanned), materialPlannedOnly: round2(matPlanned),
          operationCost: round2(opCost), hours: round2(hours), workOrders: myWos.map(w => w.wo_number),
          profit, marginPct: revenue && profit !== null && revenue !== 0 ? round2(profit / revenue * 100) : null,
          variance: costSource === "workorders" && plannedCost > 0 ? round2(actualCost - plannedCost) : null, finished: done, costSource,
        };
      });
      // Збирот е само од нарачките каде се знаат и приходот и трошокот, за маржата да не лаже
      const known = rows.filter(r => r.profit !== null);
      const totals = known.reduce((t, r) => ({
        revenue: round2(t.revenue + (r.revenue ?? 0)), plannedCost: round2(t.plannedCost + r.plannedCost),
        actualCost: round2(t.actualCost + r.actualCost), profit: round2(t.profit + (r.profit ?? 0)),
      }), { revenue: 0, plannedCost: 0, actualCost: 0, profit: 0 });
      // нарачките без познат трошок или без вредност не се прикажуваат -- добивката би била лажна
      return { rows: known, totals: { ...totals, counted: known.length } };
    }),

  // ===================== РАСПОРЕД =====================
  machinesForSchedule: publicQuery.query(async () => {
    const rows = await q(`SELECT id, name, code, type, COALESCE(hours_per_day, 8) hours_per_day, operations FROM machines WHERE is_active = 'active' ORDER BY name`);
    return rows.map(m => ({ id: m.id, name: m.name, code: m.code, type: m.type, hoursPerDay: Number(m.hours_per_day), operations: (m.operations ?? "").split(",").filter(Boolean) }));
  }),

  machineScheduleSettings: publicQuery
    .input(z.object({ id: z.number(), hoursPerDay: z.number().min(0).max(24), operations: z.array(z.string()) }))
    .mutation(async ({ input }) => {
      await q(`UPDATE machines SET hours_per_day = $2, operations = $3 WHERE id = $1`, [input.id, input.hoursPerDay, input.operations.join(",")]);
      return { success: true };
    }),

  scheduleBoard: publicQuery
    .input(z.object({ from: dateStr, days: z.number().min(1).max(42).default(14) }))
    .query(async ({ input }) => {
      const machines = await q(`SELECT id, name, code, COALESCE(hours_per_day, 8) hpd, operations FROM machines WHERE is_active = 'active' ORDER BY name`);
      const ops = await q(`SELECT o.id, o.work_order_id, o.sequence, o.operation, o.status, o.machine_id, o.planned_date,
          COALESCE(NULLIF(o.estimated_time, 0), 1) AS hours, w.wo_number, w.description, w.priority, w.planned_end, w.status AS wo_status
        FROM work_order_operations o JOIN work_orders w ON w.id = o.work_order_id
        WHERE w.status NOT IN ('completed', 'cancelled') AND o.status NOT IN ('completed', 'skipped')
        ORDER BY w.id, o.sequence`);
      const days: string[] = [];
      for (let i = 0; i < input.days; i++) days.push(addDays(input.from, i));
      // операција на избришана/неактивна машина се прикажува во „Без машина“
      const activeIds = new Set(machines.map(m => Number(m.id)));
      for (const o of ops) if (o.machine_id && !activeIds.has(Number(o.machine_id))) o.machine_id = null;
      const lanes = [...machines.map(m => ({ id: Number(m.id), name: m.name, code: m.code, hoursPerDay: Number(m.hpd) })), { id: 0, name: "Без машина", code: "—", hoursPerDay: 8 }];
      const capOf = (mid: number) => lanes.find(l => l.id === mid)?.hoursPerDay ?? 8;
      // Операција подолга од денот се протега на следните работни денови
      const segs = ops.filter(o => o.planned_date).flatMap(o => {
        const mid = Number(o.machine_id ?? 0);
        const parts = spreadHours(iso(o.planned_date), Number(o.hours), capOf(mid));
        return parts.map((p, i) => ({ o, mid, date: p.date, hours: p.hours, part: i + 1, parts: parts.length, end: parts[parts.length - 1].date }));
      });
      const endOf = new Map<number, string>();
      for (const sg of segs) endOf.set(Number(sg.o.id), sg.end);
      const cells = lanes.map(l => ({
        machineId: l.id,
        days: days.map(d => {
          const items = segs.filter(sg => sg.mid === l.id && sg.date === d);
          const hours = round2(items.reduce((a, sg) => a + sg.hours, 0));
          return { date: d, hours, items: items.map(sg => ({ opId: sg.o.id, woNumber: sg.o.wo_number, operation: sg.o.operation, hours: sg.hours, totalHours: Number(sg.o.hours),
            part: sg.part, parts: sg.parts, start: iso(sg.o.planned_date), status: sg.o.status, priority: sg.o.priority })) };
        }),
      }));
      const unscheduled = ops.filter(o => !o.planned_date).map(o => ({ opId: o.id, workOrderId: o.work_order_id, woNumber: o.wo_number, description: o.description, operation: o.operation, sequence: o.sequence, hours: Number(o.hours), machineId: o.machine_id, priority: o.priority }));
      // Можна испорака по налог = последниот ден на последната операција
      const promise = new Map<number, { woNumber: string; date: string | null; plannedEnd: string | null; unscheduled: number }>();
      for (const o of ops) {
        const k = Number(o.work_order_id);
        const p = promise.get(k) ?? { woNumber: o.wo_number, date: null, plannedEnd: o.planned_end ? iso(o.planned_end) : null, unscheduled: 0 };
        if (o.planned_date) { const d = endOf.get(Number(o.id)) ?? iso(o.planned_date); if (!p.date || d > p.date) p.date = d; } else p.unscheduled++;
        promise.set(k, p);
      }
      return { days, lanes, cells, unscheduled, promises: [...promise.entries()].map(([id, p]) => ({ workOrderId: id, ...p, late: !!(p.date && p.plannedEnd && p.date > p.plannedEnd) })) };
    }),

  scheduleSet: publicQuery
    .input(z.object({ opId: z.number(), machineId: z.number().nullable(), plannedDate: dateStr.nullable() }))
    .mutation(async ({ input }) => {
      await q(`UPDATE work_order_operations SET machine_id = $2, planned_date = $3 WHERE id = $1`, [input.opId, input.machineId || null, input.plannedDate]);
      return { success: true };
    }),

  scheduleAuto: publicQuery
    .input(z.object({ from: dateStr.optional(), reschedule: z.boolean().default(false) }))
    .mutation(async ({ input }) => {
      const from = input.from ?? todayIso();
      const machines = (await q(`SELECT id, name, type, COALESCE(hours_per_day, 8) hpd, operations FROM machines WHERE is_active = 'active' ORDER BY id`))
        .map(m => ({ id: Number(m.id), name: m.name, type: m.type, hoursPerDay: Number(m.hpd), operations: String(m.operations ?? "").split(",").filter(Boolean) }));
      const rows = await q(`SELECT o.id, o.work_order_id, o.sequence, o.operation, o.status, o.machine_id, o.planned_date,
          COALESCE(NULLIF(o.estimated_time, 0), 1) AS hours, w.priority, w.planned_end, w.created_at
        FROM work_order_operations o JOIN work_orders w ON w.id = o.work_order_id
        WHERE w.status NOT IN ('completed', 'cancelled') AND o.status NOT IN ('completed', 'skipped')`);
      const ops = rows.map(o => ({
        id: Number(o.id), workOrderId: Number(o.work_order_id), sequence: Number(o.sequence), operation: o.operation, hours: Number(o.hours),
        machineId: o.machine_id ? Number(o.machine_id) : null, plannedDate: o.planned_date ? iso(o.planned_date) : null,
        // започнатите и (без „reschedule“) веќе закажаните не се поместуваат; старите датуми во минатото се преплануваат
        locked: o.status === "in_progress" || (!input.reschedule && !!o.planned_date && iso(o.planned_date) >= from),
        started: o.status === "in_progress",
      }));
      const woMap = new Map<number, any>();
      for (const o of rows) woMap.set(Number(o.work_order_id), { id: Number(o.work_order_id), priority: o.priority, plannedEnd: o.planned_end ? iso(o.planned_end) : null, createdAt: new Date(o.created_at).toISOString() });
      const activeIds = new Set(machines.map(m => m.id));
      for (const o of ops) if (o.machineId && !activeIds.has(o.machineId)) { o.machineId = null; o.locked = false; }
      // закажана „без машина“, а сега има машина што ја работи -> распореди ја повторно (освен започнатите)
      for (const o of ops) if (!o.machineId && o.locked && !o.started && pickMachine(o, machines)) o.locked = false;
      const plan = autoSchedule({ from, machines, wos: [...woMap.values()], ops });
      for (const p of plan) await q(`UPDATE work_order_operations SET machine_id = $2, planned_date = $3 WHERE id = $1`, [p.opId, p.machineId, p.plannedDate]);
      return { scheduled: plan.length, multiDay: plan.filter(p => p.endDate > p.plannedDate).length, noMachine: plan.filter(p => !p.machineId).length };
    }),

  // ===================== КВАЛИТЕТ =====================
  qualityList: publicQuery
    .input(z.object({ status: z.string().optional(), kind: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const params: any[] = [];
      let where = "1=1";
      if (input?.status) { params.push(input.status); where += ` AND qi.status = $${params.length}`; }
      if (input?.kind) { params.push(input.kind); where += ` AND qi.kind = $${params.length}`; }
      const rows = await q(`SELECT qi.*, w.wo_number, c.name AS customer, s.name AS supplier, m.name AS material,
          rw.wo_number AS rework_wo_number, rw.status AS rework_status, rw.cost_amount AS rework_cost, s.email AS supplier_email, c.email AS customer_email
        FROM quality_issues qi
        LEFT JOIN work_orders w ON w.id = qi.work_order_id LEFT JOIN work_orders rw ON rw.id = qi.rework_wo_id LEFT JOIN customers c ON c.id = qi.customer_id
        LEFT JOIN suppliers s ON s.id = qi.supplier_id LEFT JOIN materials m ON m.id = qi.material_id
        WHERE ${where} ORDER BY qi.issue_date DESC, qi.id DESC LIMIT 500`, params);
      return rows.map(r => ({
        id: Number(r.id), number: r.issue_number, date: iso(r.issue_date), kind: r.kind, status: r.status, title: r.title, description: r.description,
        rootCause: r.root_cause, action: r.action, cost: Number(r.cost), responsible: r.responsible, closedAt: r.closed_at ? iso(r.closed_at) : null,
        // bigint од базата доаѓа како текст -- во броеви, за да се совпаѓаат со изборите на екранот
        workOrderId: r.work_order_id ? Number(r.work_order_id) : null, woNumber: r.wo_number, customerId: r.customer_id ? Number(r.customer_id) : null, customer: r.customer,
        supplierId: r.supplier_id ? Number(r.supplier_id) : null, supplier: r.supplier,
        materialId: r.material_id ? Number(r.material_id) : null, material: r.material,
        reworkWoId: r.rework_wo_id ? Number(r.rework_wo_id) : null, reworkWoNumber: r.rework_wo_number, reworkStatus: r.rework_status, reworkCost: Number(r.rework_cost ?? 0),
        supplierEmail: r.supplier_email, customerEmail: r.customer_email,
      }));
    }),

  // Се што може да се поврзе со неусогласеност, со врските меѓу нив (налог -> клиент, материјал -> добавувач)
  qualityLinkOptions: publicQuery.query(async () => {
    const wos = await q(`SELECT w.id, w.wo_number, w.description, w.status, o.customer_id, c.name AS customer
      FROM work_orders w LEFT JOIN orders o ON o.id = w.order_id LEFT JOIN customers c ON c.id = o.customer_id
      ORDER BY w.id DESC LIMIT 500`);
    const customers = await q(`SELECT id, name, company FROM customers ORDER BY name LIMIT 1000`);
    const suppliers = await q(`SELECT id, name FROM suppliers ORDER BY name LIMIT 1000`);
    const materials = await q(`SELECT m.id, m.code, m.name, m.unit, COALESCE(m.default_supplier_id,
        (SELECT l.supplier_id FROM material_lots l WHERE l.material_id = m.id AND l.supplier_id IS NOT NULL ORDER BY l.id DESC LIMIT 1)) AS supplier_id
      FROM materials m WHERE m.is_active = 'active' ORDER BY m.name LIMIT 2000`);
    return {
      wos: wos.map(w => ({ id: Number(w.id), number: w.wo_number, description: w.description, status: w.status, customerId: w.customer_id ? Number(w.customer_id) : null, customer: w.customer })),
      customers: customers.map(c => ({ id: Number(c.id), name: c.company || c.name })),
      suppliers: suppliers.map(x => ({ id: Number(x.id), name: x.name })),
      materials: materials.map(m => ({ id: Number(m.id), code: m.code, name: m.name, unit: m.unit, supplierId: m.supplier_id ? Number(m.supplier_id) : null })),
    };
  }),

  // Корекција: налог за доработка поврзан со неусогласеноста (иста нарачка, висок приоритет)
  qualityRework: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const qi = (await q(`SELECT qi.*, w.order_id, w.quotation_id FROM quality_issues qi LEFT JOIN work_orders w ON w.id = qi.work_order_id WHERE qi.id = $1`, [input.id]))[0];
      if (!qi) throw new TRPCError({ code: "NOT_FOUND", message: "Неусогласеноста не постои" });
      if (qi.rework_wo_id) {
        const ex = (await q(`SELECT wo_number FROM work_orders WHERE id = $1`, [qi.rework_wo_id]))[0];
        if (ex) throw new TRPCError({ code: "BAD_REQUEST", message: `Веќе постои налог за доработка ${ex.wo_number}` });
      }
      const { getNextDocNumber } = await import("./counters-helper");
      const woNumber = await getNextDocNumber("workOrder");
      const r = await q(`INSERT INTO work_orders (wo_number, order_id, quotation_id, description, status, priority, notes)
        VALUES ($1,$2,$3,$4,'pending','high',$5) RETURNING id`,
        [woNumber, qi.order_id ?? null, qi.quotation_id ?? null, `Доработка за ${qi.issue_number}: ${qi.title}`.slice(0, 500),
         [`Корективна мерка за неусогласеност ${qi.issue_number}.`, qi.description].filter(Boolean).join("\n")]);
      await q(`UPDATE quality_issues SET rework_wo_id = $1, status = CASE WHEN status = 'open' THEN 'in_progress' ELSE status END WHERE id = $2`, [r[0].id, input.id]);
      await logAudit({ action: "CREATE", entityType: "work_order", entityId: r[0].id, description: `Налог за доработка ${woNumber} за ${qi.issue_number}` }).catch(() => {});
      return { success: true, woId: Number(r[0].id), woNumber };
    }),

  qualityStats: publicQuery.query(async () => {
    const r = await q(`SELECT
        COUNT(*) FILTER (WHERE status <> 'closed')::int AS open,
        COUNT(*) FILTER (WHERE kind = 'complaint' AND issue_date >= date_trunc('year', now()))::int AS complaints_year,
        COALESCE(SUM(cost) FILTER (WHERE issue_date >= date_trunc('year', now())), 0) AS cost_year
      FROM quality_issues`);
    return { open: r[0].open, complaintsYear: r[0].complaints_year, costYear: Number(r[0].cost_year) };
  }),

  qualityCreate: publicQuery
    .input(z.object({
      date: dateStr, kind: z.enum(["internal", "complaint", "supplier"]), title: z.string().min(3), description: z.string().optional(),
      workOrderId: z.number().optional(), customerId: z.number().optional(), supplierId: z.number().optional(), materialId: z.number().optional(),
      cost: z.number().min(0).default(0), responsible: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      // Врски сами: налог -> клиент (од нарачката), материјал -> добавувач (последна партија / стандарден)
      if (input.workOrderId && !input.customerId) {
        const w = (await q(`SELECT o.customer_id FROM work_orders w LEFT JOIN orders o ON o.id = w.order_id WHERE w.id = $1`, [input.workOrderId]))[0];
        if (w?.customer_id) input.customerId = Number(w.customer_id);
      }
      if (input.materialId && !input.supplierId) {
        const m = (await q(`SELECT COALESCE(m.default_supplier_id, (SELECT l.supplier_id FROM material_lots l WHERE l.material_id = m.id AND l.supplier_id IS NOT NULL ORDER BY l.id DESC LIMIT 1)) s
          FROM materials m WHERE m.id = $1`, [input.materialId]))[0];
        if (m?.s) input.supplierId = Number(m.s);
      }
      const num = await nextNumber("quality_issues", "issue_number", "НУ", input.date);
      const r = await q(`INSERT INTO quality_issues (issue_number, issue_date, kind, title, description, work_order_id, customer_id, supplier_id, material_id, cost, responsible)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [num, input.date, input.kind, input.title, input.description ?? null, input.workOrderId ?? null, input.customerId ?? null, input.supplierId ?? null, input.materialId ?? null, input.cost, input.responsible ?? null]);
      await logAudit({ action: "CREATE", entityType: "quality_issue", entityId: r[0].id, description: `Неусогласеност ${num}: ${input.title}` }).catch(() => {});
      return { success: true, id: r[0].id, number: num };
    }),

  qualityUpdate: publicQuery
    .input(z.object({
      id: z.number(), status: z.enum(["open", "in_progress", "closed"]).optional(), rootCause: z.string().optional(),
      action: z.string().optional(), cost: z.number().min(0).optional(), responsible: z.string().optional(),
      workOrderId: z.number().nullable().optional(), customerId: z.number().nullable().optional(),
      supplierId: z.number().nullable().optional(), materialId: z.number().nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const sets: string[] = []; const params: any[] = [input.id];
      const add = (col: string, v: any) => { params.push(v); sets.push(`${col} = $${params.length}`); };
      if (input.status) { add("status", input.status); add("closed_at", input.status === "closed" ? todayIso() : null); }
      if (input.rootCause !== undefined) add("root_cause", input.rootCause);
      if (input.action !== undefined) add("action", input.action);
      if (input.cost !== undefined) add("cost", input.cost);
      if (input.responsible !== undefined) add("responsible", input.responsible);
      if (input.workOrderId !== undefined) add("work_order_id", input.workOrderId);
      if (input.customerId !== undefined) add("customer_id", input.customerId);
      if (input.supplierId !== undefined) add("supplier_id", input.supplierId);
      if (input.materialId !== undefined) add("material_id", input.materialId);
      if (sets.length) await q(`UPDATE quality_issues SET ${sets.join(", ")} WHERE id = $1`, params);
      return { success: true };
    }),

  qualityDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => { await q(`DELETE FROM quality_issues WHERE id = $1`, [input.id]); return { success: true }; }),

  // ===================== ОДРЖУВАЊЕ =====================
  maintenancePlans: publicQuery.query(async () => {
    const rows = await q(`SELECT p.*, m.name AS machine, m.code FROM maintenance_plans p JOIN machines m ON m.id = p.machine_id
      WHERE p.is_active = 'active' ORDER BY p.id`);
    const today = todayIso();
    return rows.map(p => {
      const last = p.last_done ? iso(p.last_done) : null;
      const next = last ? addDays(last, Number(p.interval_days)) : today;
      const daysLeft = Math.round((new Date(next).getTime() - new Date(today).getTime()) / 86400000);
      return { id: p.id, machineId: p.machine_id, machine: p.machine, code: p.code, title: p.title, intervalDays: Number(p.interval_days),
        lastDone: last, nextDue: next, daysLeft, state: daysLeft < 0 ? "overdue" : daysLeft <= 7 ? "soon" : "ok", notes: p.notes };
    }).sort((a, b) => a.daysLeft - b.daysLeft);
  }),

  maintenancePlanCreate: publicQuery
    .input(z.object({ machineId: z.number(), title: z.string().min(3), intervalDays: z.number().int().min(1), lastDone: dateStr.optional(), notes: z.string().optional() }))
    .mutation(async ({ input }) => {
      await q(`INSERT INTO maintenance_plans (machine_id, title, interval_days, last_done, notes) VALUES ($1,$2,$3,$4,$5)`,
        [input.machineId, input.title, input.intervalDays, input.lastDone ?? null, input.notes ?? null]);
      return { success: true };
    }),

  maintenancePlanDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => { await q(`UPDATE maintenance_plans SET is_active = 'inactive' WHERE id = $1`, [input.id]); return { success: true }; }),

  maintenanceLogCreate: publicQuery
    .input(z.object({
      machineId: z.number(), planId: z.number().optional(), date: dateStr, kind: z.enum(["planned", "breakdown", "repair"]),
      description: z.string().optional(), cost: z.number().min(0).default(0), downtimeHours: z.number().min(0).default(0), performedBy: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      await q(`INSERT INTO maintenance_logs (machine_id, plan_id, done_date, kind, description, cost, downtime_hours, performed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [input.machineId, input.planId ?? null, input.date, input.kind, input.description ?? null, input.cost, input.downtimeHours, input.performedBy ?? null]);
      if (input.planId) await q(`UPDATE maintenance_plans SET last_done = GREATEST(COALESCE(last_done, $2::date), $2::date) WHERE id = $1`, [input.planId, input.date]);
      return { success: true };
    }),

  maintenanceLogs: publicQuery
    .input(z.object({ machineId: z.number().optional() }).optional())
    .query(async ({ input }) => {
      const rows = await q(`SELECT l.*, m.name AS machine, p.title AS plan FROM maintenance_logs l JOIN machines m ON m.id = l.machine_id
        LEFT JOIN maintenance_plans p ON p.id = l.plan_id ${input?.machineId ? "WHERE l.machine_id = $1" : ""} ORDER BY l.done_date DESC, l.id DESC LIMIT 300`,
        input?.machineId ? [input.machineId] : []);
      return rows.map(l => ({ id: l.id, machineId: l.machine_id, machine: l.machine, plan: l.plan, date: iso(l.done_date), kind: l.kind, description: l.description,
        cost: Number(l.cost), downtimeHours: Number(l.downtime_hours), performedBy: l.performed_by }));
    }),

  maintenanceDue: publicQuery.query(async () => {
    const r = await q(`SELECT COUNT(*)::int n FROM maintenance_plans WHERE is_active = 'active'
      AND (last_done IS NULL OR last_done + interval_days <= CURRENT_DATE + 7)`);
    return { dueSoon: r[0].n };
  }),
});

