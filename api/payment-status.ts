// Колку е платено по фактура (банка + благајна, во валутата на документот) и статусот што оттаму следи.
// Заедничко за банка, благајна, побарувања/обврски -- секој модул го гледа истото салдо.
import { TRPCError } from "@trpc/server";
import { getPool } from "./queries/connection";
import { loadRates, iso } from "./rates-helper";
import { convert, round2, type RateLookup } from "@contracts/finance";

type DocType = "invoice" | "incoming_invoice";
const q = async (sql: string, params: any[] = []) => (await getPool().query(sql, params)).rows as any[];

/** Уплата што не е засметана: валутата е различна, а нема курс за тој ден. */
export type PayWarning = { docKey: string; amount: number; currency: string; docCurrency: string; date: string };

/**
 * Сите уплати по документи: {docType:docId -> износ во валута на документот}.
 * Банка, благајна, книжно одобрување, аванс од про-фактура и компензација. `asOf` — само плаќањата до тој датум (за ИОС).
 * Уплата во друга валута без курс за тој ден НЕ се засметува (61.500 ден. не се 61.500 EUR) — оди во `warn`.
 */
export async function paidByDoc(rate?: RateLookup, only?: { docType: DocType; id: number }, asOf?: string, warn?: (w: PayWarning) => void): Promise<Map<string, number>> {
  const rt = rate ?? await loadRates();
  const docs = new Map<string, string>();
  let onlyType = "";
  const inv = !only || only.docType === "invoice", inc = !only || only.docType === "incoming_invoice";
  const idF = (col: string) => only ? ` WHERE ${col} = ${Number(only.id)}` : "";
  if (inv) for (const r of await q(`SELECT id, currency, invoice_type FROM invoices${idF("id")}`)) { docs.set(`invoice:${r.id}`, String(r.currency || "MKD").toUpperCase()); onlyType = String(r.invoice_type ?? ""); }
  if (inc) for (const r of await q(`SELECT id, currency FROM incoming_invoices${idF("id")}`)) docs.set(`incoming_invoice:${r.id}`, String(r.currency || "MKD").toUpperCase());
  const out = new Map<string, number>();
  const add = (key: string, amount: number, cur: string, date: string) => {
    const docCur = docs.get(key);
    if (!docCur) return;
    const v = cur === docCur ? amount : convert(amount, cur, docCur, date, rt);
    if (v === null) { warn?.({ docKey: key, amount, currency: cur, docCurrency: docCur, date }); return; }
    out.set(key, round2((out.get(key) ?? 0) + v));
  };
  const until = (col: string) => (asOf ? ` AND ${col} <= '${asOf.replace(/[^0-9-]/g, "")}'` : "");
  const allocs = await q(`SELECT a.doc_type, a.doc_id, a.amount, t.tx_date, COALESCE(s.currency, 'MKD') AS cur
    FROM payment_allocations a JOIN bank_transactions t ON t.id = a.tx_id LEFT JOIN bank_statements s ON s.id = t.statement_id
    WHERE true ${only ? `AND a.doc_type = '${only.docType}' AND a.doc_id = ${Number(only.id)}` : ""}${until("t.tx_date")}`);
  for (const a of allocs) add(`${a.doc_type}:${a.doc_id}`, Number(a.amount), String(a.cur).toUpperCase(), iso(a.tx_date));
  const cashWhere = !only ? "invoice_id IS NOT NULL OR incoming_invoice_id IS NOT NULL"
    : `${only.docType === "invoice" ? "invoice_id" : "incoming_invoice_id"} = ${Number(only.id)}`;
  const cash = await q(`SELECT invoice_id, incoming_invoice_id, amount, tx_date FROM cash_transactions WHERE (${cashWhere})${until("tx_date")}`);
  for (const c of cash) add(c.invoice_id ? `invoice:${c.invoice_id}` : `incoming_invoice:${c.incoming_invoice_id}`, Number(c.amount), "MKD", iso(c.tx_date));
  // Книжно одобрување поврзано со фактура ја намалува нејзината обврска (иста валута)
  const cn = await q(`SELECT original_invoice_id, total_amount, issue_date, currency FROM invoices
    WHERE invoice_type = 'credit_note' AND original_invoice_id IS NOT NULL AND status NOT IN ('draft','cancelled')
    ${only ? (only.docType === "invoice" ? `AND original_invoice_id = ${Number(only.id)}` : "AND false") : ""}${until("issue_date")}`);
  for (const c of cn) add(`invoice:${c.original_invoice_id}`, Math.abs(Number(c.total_amount)), String(c.currency || "MKD").toUpperCase(), iso(c.issue_date));
  // Компензација (пребивање побарување со обврска кон истиот партнер)
  const comp = await q(`SELECT ci.doc_type, ci.doc_id, ci.amount, c.comp_date FROM compensation_items ci JOIN compensations c ON c.id = ci.compensation_id
    WHERE c.status = 'active' ${only ? `AND ci.doc_type = '${only.docType}' AND ci.doc_id = ${Number(only.id)}` : ""}${until("c.comp_date")}`).catch(() => [] as any[]);
  for (const c of comp) add(`${c.doc_type}:${c.doc_id}`, Number(c.amount), docs.get(`${c.doc_type}:${c.doc_id}`) ?? "MKD", iso(c.comp_date));
  // Аванс платен по про-фактура се засметува во конечните фактури (распределен по ред, до износот на секоја) — како затворањето на 235
  if ((!only || only.docType === "invoice") && onlyType !== "proforma") {
    const pfPaid = only ? undefined : new Map([...out].filter(([k]) => k.startsWith("invoice:")).map(([k, v]) => [Number(k.slice(8)), v] as [number, number]));
    const { allocs: adv } = await advanceAllocations({ invoiceId: only?.id, rate: rt, asOf, pfPaid, warn });
    for (const a of adv) if (!only || a.invId === only.id) {
      const key = `invoice:${a.invId}`;
      if (docs.has(key)) out.set(key, round2((out.get(key) ?? 0) + a.amountInv));
    }
  }
  return out;
}

export type AdvanceAlloc = {
  pfId: number; pfCur: string; pfNumber: string;
  invId: number; invNumber: string; invCur: string; date: string; country: string | null; invStatus: string;
  /** дел од уплатениот аванс во валутата на про-фактурата / истото во валутата на фактурата (курс на датумот на фактурата) */
  amountPf: number; amountInv: number;
  /** дел од вкупно уплатеното по про-фактурата (0..1) — за сразмерно затворање на 235 и ДДВ од авансот */
  share: number;
  /** прво затворање на про-фактурата (книжењето го носи ид на про-фактурата — исто како порано) */
  first: boolean;
};

/** Про-фактура ↔ конечни фактури: направена од неа, од истата понуда или од нарачката на понудата (исто правило насекаде). */
const LINK_SQL = (where: string) => `SELECT pf.id pf_id, pf.currency pf_cur, pf.invoice_number pf_number, pf.issue_date pf_date,
    i.id inv_id, i.invoice_number inv_number, i.currency inv_cur, i.issue_date inv_date, i.total_amount inv_total, i.status inv_status, c.country,
    NULLIF(substring(i.invoice_number from '^0*([0-9]+)/'), '')::int AS seq
  FROM invoices pf LEFT JOIN quotations qt ON qt.id = pf.quotation_id
  JOIN invoices i ON i.invoice_type = 'standard'
    AND (i.proforma_id = pf.id OR (pf.quotation_id IS NOT NULL AND (i.quotation_id = pf.quotation_id
      OR (qt.converted_order_id IS NOT NULL AND i.order_id = qt.converted_order_id))))
  LEFT JOIN customers c ON c.id = i.customer_id
  WHERE pf.invoice_type = 'proforma' AND pf.status <> 'cancelled' ${where}`;

/**
 * Распределба на уплатените аванси на конечните (издадени) фактури: по ред на издавање, секоја фактура најмногу до својот износ,
 * а остатокот останува аванс (за следната делумна фактура). `previewDraftId` — нацртот се додава последен (колку би се одбило ако се издаде).
 * Опсег: со `invoiceId`/`proformaId` — само клиентите на тие документи (врските се секогаш кон истиот клиент).
 */
export async function advanceAllocations(opts: { invoiceId?: number; proformaId?: number; previewDraftId?: number; rate?: RateLookup; asOf?: string;
  pfPaid?: Map<number, number>; warn?: (w: PayWarning) => void } = {}): Promise<{ allocs: AdvanceAlloc[]; remaining: Map<number, number> }> {
  const rt = opts.rate ?? await loadRates();
  const ids = [opts.invoiceId, opts.proformaId, opts.previewDraftId].filter((x): x is number => !!x);
  const scope = ids.length ? `AND (pf.customer_id IN (SELECT customer_id FROM invoices WHERE id = ANY($1::int[])) OR i.customer_id IN (SELECT customer_id FROM invoices WHERE id = ANY($1::int[])))` : "";
  const draft = opts.previewDraftId ? ` OR i.id = ${Number(opts.previewDraftId)}` : "";
  const rows = (await q(LINK_SQL(`AND (i.status NOT IN ('draft','cancelled')${draft}) ${scope}`), ids.length ? [ids] : []))
    .filter((r) => !opts.asOf || iso(r.inv_date) <= opts.asOf || Number(r.inv_id) === opts.previewDraftId);
  const byPf = new Map<number, any[]>();
  for (const r of rows) byPf.set(Number(r.pf_id), [...(byPf.get(Number(r.pf_id)) ?? []), r]);
  const pfs = [...byPf.values()].map((l) => l[0]).sort((a, b) => iso(a.pf_date).localeCompare(iso(b.pf_date)) || Number(a.pf_id) - Number(b.pf_id));
  const capLeft = new Map<number, number>();
  const allocs: AdvanceAlloc[] = [];
  const remaining = new Map<number, number>();
  for (const pf of pfs) {
    const pfId = Number(pf.pf_id), pfCur = String(pf.pf_cur || "MKD").toUpperCase();
    const paid = opts.pfPaid ? (opts.pfPaid.get(pfId) ?? 0) : ((await paidByDoc(rt, { docType: "invoice", id: pfId }, opts.asOf)).get(`invoice:${pfId}`) ?? 0);
    let left = round2(paid);
    if (!(left > 0.005)) continue;
    // издадените по ред (датум, број), нацртот за преглед последен
    const invs = byPf.get(pfId)!.slice().sort((a, b) => (a.inv_status === "draft" ? 1 : 0) - (b.inv_status === "draft" ? 1 : 0)
      || iso(a.inv_date).localeCompare(iso(b.inv_date)) || (a.seq ?? 1e9) - (b.seq ?? 1e9) || Number(a.inv_id) - Number(b.inv_id));
    let first = true;
    for (const r of invs) {
      const invId = Number(r.inv_id), invCur = String(r.inv_cur || "MKD").toUpperCase(), date = iso(r.inv_date);
      const cap = capLeft.get(invId) ?? round2(Math.abs(Number(r.inv_total) || 0));
      if (!(cap > 0.005)) continue;
      const leftInv = pfCur === invCur ? left : convert(left, pfCur, invCur, date, rt);
      if (leftInv === null) { opts.warn?.({ docKey: `invoice:${invId}`, amount: left, currency: pfCur, docCurrency: invCur, date }); continue; }
      const takeInv = round2(Math.min(leftInv, cap));
      const takePf = takeInv >= leftInv - 0.005 ? left : round2(left * takeInv / leftInv);
      if (!(takeInv > 0.005)) continue;
      allocs.push({ pfId, pfCur, pfNumber: String(pf.pf_number ?? ""), invId, invNumber: String(r.inv_number ?? ""), invCur, date, country: (r.country ?? null) as string | null,
        invStatus: String(r.inv_status), amountPf: takePf, amountInv: takeInv, share: paid > 0 ? takePf / paid : 0, first: first && r.inv_status !== "draft" });
      if (r.inv_status !== "draft") first = false;
      capLeft.set(invId, round2(cap - takeInv));
      left = round2(left - takePf);
      if (!(left > 0.005)) break;
    }
    remaining.set(pfId, Math.max(0, left));
  }
  return { allocs, remaining };
}

/** Фактури што делат аванс со документот (за про-фактура: сите поврзани фактури; за фактура: другите фактури на истите про-фактури). */
async function advanceSiblings(id: number): Promise<number[]> {
  const rows = await q(LINK_SQL(`AND i.status NOT IN ('draft','cancelled') AND (pf.id = $1 OR pf.id IN (
      SELECT pf2.id FROM invoices pf2 LEFT JOIN quotations qt2 ON qt2.id = pf2.quotation_id JOIN invoices i2 ON i2.id = $1 AND i2.invoice_type = 'standard'
        AND (i2.proforma_id = pf2.id OR (pf2.quotation_id IS NOT NULL AND (i2.quotation_id = pf2.quotation_id OR (qt2.converted_order_id IS NOT NULL AND i2.order_id = qt2.converted_order_id))))
      WHERE pf2.invoice_type = 'proforma'))`), [id]);
  return [...new Set(rows.map((r) => Number(r.inv_id)))].filter((x) => x !== id);
}

/** Про-фактура → фактурата/ите што го затвораат нејзиниот аванс (за компатибилност: првата по ред). */
export async function advanceLinks(f: { invoiceId?: number; proformaId?: number } = {}) {
  const { allocs } = await advanceAllocations(f);
  return allocs.filter((a) => (!f.invoiceId || a.invId === f.invoiceId) && (!f.proformaId || a.pfId === f.proformaId))
    .map((a) => ({ pfId: a.pfId, pfCur: a.pfCur, invId: a.invId, date: a.date, invNumber: a.invNumber, invCur: a.invCur, country: a.country }));
}

/** Статус по плаќање: платена / делумно / назад на отворена. Нацрт и откажана не се менуваат. */
export function paymentStatus(current: string, paid: number, total: number, docType: DocType): string {
  if (current === "draft" || current === "cancelled") return current;
  if (paid > 0.005 && paid >= total - 0.005) return "paid";
  if (paid > 0.005) return "partial";
  // ништо платено: врати на отворена само ако статусот бил од плаќање
  if (["paid", "partial", "pending"].includes(current)) return docType === "invoice" ? "issued" : "received";
  return current;
}

export async function refreshPaymentStatus(docType: DocType, docId: number, siblings = true) {
  const table = docType === "invoice" ? "invoices" : "incoming_invoices";
  const doc = (await q(`SELECT status, total_amount FROM ${table} WHERE id = $1`, [docId]))[0];
  if (!doc) return;
  const paid = (await paidByDoc(undefined, { docType, id: docId })).get(`${docType}:${docId}`) ?? 0;
  const status = paymentStatus(String(doc.status), paid, Number(doc.total_amount), docType);
  if (status !== doc.status) await q(`UPDATE ${table} SET status = $1${docType === "invoice" ? ", updated_at = now()" : ""} WHERE id = $2`, [status, docId]);
  // уплата по про-фактура (или издавање/откажување на фактура со заеднички аванс) ја менува распределбата и кај другите фактури
  if (docType === "invoice" && siblings) for (const id of await advanceSiblings(docId)) await refreshPaymentStatus("invoice", id, false);
}

export type OpenDoc = { docType: DocType; id: number; number: string; partnerId: number | null; partner: string | null; invoiceType?: string;
  status: string; date: string; dueDate: string | null; currency: string; total: number; paid: number; open: number; openMkd: number };

/**
 * Отворени (ненаплатени/неплатени) документи со вистинско салдо.
 * Излезни: конечни фактури што не се нацрт/откажани; про-фактури само ако includeProforma.
 */
export async function openDocs(opts: { includeProforma?: boolean } = {}): Promise<OpenDoc[]> {
  const rate = await loadRates();
  const paid = await paidByDoc(rate);
  const out: OpenDoc[] = [];
  const inv = await q(`SELECT i.id, i.invoice_number, i.invoice_type, i.status, i.issue_date, i.due_date, i.currency, i.total_amount, i.customer_id, c.name
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
    WHERE i.status NOT IN ('cancelled','paid') AND (i.invoice_type = 'standard' ${opts.includeProforma ? "OR i.invoice_type = 'proforma'" : ""})
      AND (i.invoice_type = 'proforma' OR i.status <> 'draft')`);
  for (const r of inv) out.push(row("invoice", r.id, r.invoice_number, r.customer_id, r.name, r.status, r.issue_date, r.due_date, r.currency, r.total_amount, r.invoice_type));
  // Книжно одобрување без поврзана фактура: негативно побарување кон клиентот
  const cnFree = await q(`SELECT i.id, i.invoice_number, i.status, i.issue_date, i.currency, i.total_amount, i.customer_id, c.name
    FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
    WHERE i.invoice_type = 'credit_note' AND i.original_invoice_id IS NULL AND i.status NOT IN ('draft','cancelled')`);
  const credits = cnFree.map(r => row("invoice", r.id, r.invoice_number, r.customer_id, r.name, r.status, r.issue_date, null, r.currency, -Math.abs(Number(r.total_amount)), "credit_note"));
  const inc = await q(`SELECT ii.id, ii.supplier_invoice_number, ii.status, ii.received_date, ii.due_date, ii.currency, ii.total_amount, ii.supplier_id, s.name
    FROM incoming_invoices ii LEFT JOIN suppliers s ON s.id = ii.supplier_id WHERE ii.status NOT IN ('cancelled','paid')`);
  for (const r of inc) out.push(row("incoming_invoice", r.id, r.supplier_invoice_number, r.supplier_id, r.name, r.status, r.received_date, r.due_date, r.currency, r.total_amount));
  return [...out.filter(d => d.open > 0.005), ...credits.filter(d => d.open < -0.005)];

  function row(docType: DocType, id: any, number: any, partnerId: any, partner: any, status: any, date: any, due: any, currency: any, total: any, invoiceType?: string): OpenDoc {
    const cur = String(currency || "MKD").toUpperCase();
    const t = Number(total), p = paid.get(`${docType}:${id}`) ?? 0, open = round2(t - p), d = iso(date);
    const openMkd = cur === "MKD" ? open : round2(convert(open, cur, "MKD", d, rate) ?? open);
    return { docType, id: Number(id), number: String(number ?? ""), partnerId: partnerId ? Number(partnerId) : null, partner: partner ?? null, invoiceType,
      status: String(status), date: d, dueDate: due ? iso(due) : null, currency: cur, total: t, paid: p, open, openMkd };
  }
}

/** Документ со уплати (банка/благајна) или книжно одобрување не смее да се брише -- прво се бришат тие. */
export async function assertNoPayments(docType: DocType, docId: number) {
  const bank = await q(`SELECT COUNT(*)::int n FROM payment_allocations WHERE doc_type = $1 AND doc_id = $2`, [docType, docId]);
  const cash = await q(`SELECT COUNT(*)::int n FROM cash_transactions WHERE ${docType === "invoice" ? "invoice_id" : "incoming_invoice_id"} = $1`, [docId]);
  const cn = docType === "invoice" ? await q(`SELECT COUNT(*)::int n FROM invoices WHERE original_invoice_id = $1`, [docId]) : [{ n: 0 }];
  const comp = await q(`SELECT COUNT(*)::int n FROM compensation_items ci JOIN compensations c ON c.id = ci.compensation_id WHERE c.status = 'active' AND ci.doc_type = $1 AND ci.doc_id = $2`, [docType, docId]).catch(() => [{ n: 0 }]);
  const parts = [bank[0].n && `${bank[0].n} банкарски уплати`, cash[0].n && `${cash[0].n} благајнички налози`, cn[0].n && `${cn[0].n} книжни одобренија`, comp[0].n && `${comp[0].n} компензации`].filter(Boolean);
  if (parts.length) throw new TRPCError({ code: "BAD_REQUEST", message: `Документот има ${parts.join(", ")} — прво избриши ги нив, или откажи го документот наместо да го бришеш.` });
}

/** Сите статуси одеднаш (при стартување) -- едно читање на уплатите. */
export async function refreshAllPaymentStatuses() {
  const paid = await paidByDoc();
  let changed = 0;
  for (const [table, docType] of [["invoices", "invoice"], ["incoming_invoices", "incoming_invoice"]] as const) {
    for (const d of await q(`SELECT id, status, total_amount FROM ${table} WHERE status NOT IN ('draft','cancelled')`)) {
      const st = paymentStatus(String(d.status), paid.get(`${docType}:${d.id}`) ?? 0, Number(d.total_amount), docType);
      if (st !== d.status) { await q(`UPDATE ${table} SET status = $1 WHERE id = $2`, [st, d.id]); changed++; }
    }
  }
  return changed;
}

/**
 * Салда по партнер од рачните налози (налог/терк на 12x купувачи или 22x добавувачи со избран партнер).
 * Купувач: должи − побарува (тој ни должи); добавувач: побарува − должи (ние му должиме).
 */
export async function manualPartnerBalances(): Promise<{ customers: Map<number, number>; suppliers: Map<number, number> }> {
  const rows = (await getPool().query(`SELECT l.partner_type, l.partner_id, SUM(l.debit - l.credit) AS net
    FROM gl_lines l JOIN gl_entries e ON e.id = l.entry_id
    WHERE e.source_type = 'manual' AND l.partner_id IS NOT NULL AND (l.account_code LIKE '12%' OR l.account_code LIKE '22%')
    GROUP BY 1, 2`).catch(() => ({ rows: [] as any[] }))).rows as any[];
  const customers = new Map<number, number>(), suppliers = new Map<number, number>();
  for (const r of rows) {
    const net = round2(Number(r.net));
    if (!net) continue;
    if (r.partner_type === "customer") customers.set(Number(r.partner_id), net);
    else if (r.partner_type === "supplier") suppliers.set(Number(r.partner_id), -net);
  }
  return { customers, suppliers };
}
