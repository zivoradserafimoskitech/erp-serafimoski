// Издавање на излезна фактура (нацрт → издадена) и премин про-фактура → фактура.
// Нацртот не е во книгите; со издавањето влегува во главната книга, ДДВ и побарувањата.
import { TRPCError } from "@trpc/server";
import { getPool } from "./queries/connection";
import { iso } from "./rates-helper";
import { round2 } from "@contracts/finance";

import { DRAFT_PREFIX } from "./invoice-numbering";

const q = async (sql: string, params: any[] = []) => (await getPool().query(sql, params)).rows as any[];
const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

/** Денешен датум во Скопје (серверот работи во UTC). */
export function mkToday(): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Skopje", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}`;
}

const SERIES: Record<string, { rx: RegExp; label: string }> = {
  standard: { rx: /^0*(\d+)\/(\d{4})$/, label: "фактура" },
  credit_note: { rx: /^КН-0*(\d+)\/(\d{4})$/, label: "книжно одобрување" },
};

/**
 * Бројот и датумот мора да одат заедно: годината во бројот = годината на датумот,
 * а датумот не смее да е пред претходниот издаден број ниту по следниот издаден број.
 */
export async function assertChronology(invoiceType: string, number: string, date: string, selfId: number) {
  const s = SERIES[invoiceType];
  if (!s) return;
  const m = number.match(s.rx);
  if (!m) return; // стар формат надвор од низата
  const n = Number(m[1]), year = Number(m[2]);
  if (year !== Number(date.slice(0, 4))) throw bad(`Бројот ${number} е од ${year} година — датумот на издавање мора да е во ${year}`);
  const rows = await q(`SELECT id, invoice_number, issue_date FROM invoices WHERE invoice_type = $1 AND status <> 'draft' AND id <> $2`, [invoiceType, selfId]);
  let prev: { n: number; num: string; date: string } | null = null, next: { n: number; num: string; date: string } | null = null;
  for (const r of rows) {
    const mm = String(r.invoice_number).match(s.rx);
    if (!mm || Number(mm[2]) !== year) continue;
    const k = Number(mm[1]), d = iso(r.issue_date);
    if (k < n && (!prev || k > prev.n)) prev = { n: k, num: r.invoice_number, date: d };
    if (k > n && (!next || k < next.n)) next = { n: k, num: r.invoice_number, date: d };
  }
  if (prev && date < prev.date) throw bad(`Датумот ${dmy(date)} е пред претходната ${s.label} ${prev.num} (${dmy(prev.date)}) — броевите и датумите мора да одат по ред. Избери датум од ${dmy(prev.date)} натаму.`);
  if (next && date > next.date) throw bad(`Датумот ${dmy(date)} е по следната ${s.label} ${next.num} (${dmy(next.date)}) — избери датум најдоцна ${dmy(next.date)}.`);
}

/** Нов нацрт без број: id се зема однапред од секвенцата, бројот е „НАЦРТ-<id>“ (вистинскиот се доделува при издавање). */
export async function reserveDraftId(): Promise<{ id: number; number: string }> {
  const id = Number((await q(`SELECT nextval(pg_get_serial_sequence('invoices', 'id')) AS id`))[0].id);
  return { id, number: `${DRAFT_PREFIX}${id}` };
}

/** Рок за плаќање според условите на клиентот (денови), инаку 14 дена. */
export async function dueDateFor(customerId: number | null | undefined, issueDate: string): Promise<string> {
  const c = customerId ? (await q(`SELECT payment_days FROM customers WHERE id = $1`, [customerId]))[0] : null;
  const days = Number(c?.payment_days);
  const d = new Date(`${issueDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (Number.isFinite(days) && days > 0 ? days : 14));
  return d.toISOString().slice(0, 10);
}

/** Збирот на ставките мора да е основицата на фактурата, а ДДВ по стапките на ставките. */
export function assertTotals(inv: { subtotal: any; vatAmount: any; totalAmount: any; invoiceNumber: string }, items: { totalPrice: any; vatRate: any }[]) {
  if (!items.length) return;
  const base = round2(items.reduce((a, i) => a + (Number(i.totalPrice) || 0), 0));
  const vat = round2(items.reduce((a, i) => a + (Number(i.totalPrice) || 0) * (Number(i.vatRate) || 0) / 100, 0));
  const tol = 0.5 + 0.01 * items.length;
  if (Math.abs(base - Math.abs(Number(inv.subtotal))) > tol)
    throw bad(`${inv.invoiceNumber}: збирот на ставките (${base.toFixed(2)}) не е еднаков на основицата (${Number(inv.subtotal).toFixed(2)})`);
  if (Math.abs(vat - Math.abs(Number(inv.vatAmount))) > tol)
    throw bad(`${inv.invoiceNumber}: ДДВ по стапките на ставките е ${vat.toFixed(2)}, а на фактурата ${Number(inv.vatAmount).toFixed(2)}`);
  if (Math.abs(round2(Number(inv.subtotal) + Number(inv.vatAmount)) - Number(inv.totalAmount)) > 0.02)
    throw bad(`${inv.invoiceNumber}: основица + ДДВ не е еднакво на вкупниот износ`);
}

/** Готови производи на фактура без испратница: проверка дали има залиха и одземање (FIFO по ред). */
export async function deductFinishedGoods(items: { itemType?: string | null; productId?: number | null; quantity: any; description?: string }[], apply: boolean) {
  const lines = items.filter((i) => i.itemType === "product" && i.productId);
  for (const it of lines) {
    const need = Number(it.quantity) || 0;
    const rows = await q(`SELECT id, quantity FROM finished_goods_stock WHERE product_id = $1 ORDER BY id`, [it.productId]);
    const have = rows.reduce((a, r) => a + (Number(r.quantity) || 0), 0);
    if (have + 1e-9 < need) throw bad(`Нема доволно залиха за ${it.description ?? "производ"}. На залиха: ${have.toFixed(3)}, потребно: ${need.toFixed(3)}`);
    if (!apply) continue;
    let left = need;
    for (const r of rows) {
      if (left <= 0) break;
      const take = Math.min(Number(r.quantity) || 0, left);
      if (take <= 0) continue;
      await q(`UPDATE finished_goods_stock SET quantity = quantity - $2 WHERE id = $1`, [r.id, take]);
      left -= take;
    }
  }
}

/** Дали нарачката веќе има испратница (тогаш производите веќе излегле од залиха со неа). */
export async function orderHasDeliveryNote(orderId: number | null | undefined) {
  if (!orderId) return false;
  return (await q(`SELECT 1 FROM delivery_notes WHERE order_id = $1 AND status <> 'cancelled' LIMIT 1`, [orderId])).length > 0;
}

/**
 * Фактурата (и нацрт) што ја покрива про-фактурата: направена директно од неа, инаку од истата понуда
 * или од нарачката на понудата (на пр. фактура од работен налог). Истото правило како затворањето на авансот.
 */
export async function invoicesForProformas(pfIds?: number[]): Promise<Map<number, { id: number; number: string; status: string }>> {
  const rows = await q(`SELECT DISTINCT ON (pf.id) pf.id AS pf_id, i.id, i.invoice_number, i.status
    FROM invoices pf LEFT JOIN quotations qt ON qt.id = pf.quotation_id
    JOIN invoices i ON i.invoice_type = 'standard' AND i.status <> 'cancelled'
      AND (i.proforma_id = pf.id OR (pf.quotation_id IS NOT NULL AND (i.quotation_id = pf.quotation_id
        OR (qt.converted_order_id IS NOT NULL AND i.order_id = qt.converted_order_id))))
    WHERE pf.invoice_type = 'proforma' AND pf.status <> 'cancelled'${pfIds ? " AND pf.id = ANY($1::bigint[])" : ""}
    ORDER BY pf.id, (i.proforma_id IS NOT DISTINCT FROM pf.id) DESC, (i.status = 'draft'), i.issue_date, i.id`, pfIds ? [pfIds] : []);
  return new Map(rows.map((r) => [Number(r.pf_id), { id: Number(r.id), number: String(r.invoice_number), status: String(r.status) }]));
}

/** Про-фактура за премин во фактура: постои, не е откажана и уште не е фактурирана (ниту преку понудата/нарачката). */
export async function proformaForInvoice(proformaId: number) {
  const pf = (await q(`SELECT i.id, i.invoice_number, i.customer_id, i.order_id, i.quotation_id, i.currency, i.language, i.status, i.invoice_type,
      qt.converted_order_id
    FROM invoices i LEFT JOIN quotations qt ON qt.id = i.quotation_id WHERE i.id = $1`, [proformaId]))[0];
  if (!pf || pf.invoice_type !== "proforma") throw bad("Про-фактурата не постои");
  if (pf.status === "cancelled") throw bad(`Про-фактурата ${pf.invoice_number} е откажана`);
  const done = (await invoicesForProformas([proformaId])).get(proformaId);
  if (done) throw bad(`Про-фактурата ${pf.invoice_number} веќе е фактурирана со фактура ${done.number}${done.status === "draft" ? " (нацрт — издади ја неа)" : ""}. Втора фактура би ја наплатила двапати.`);
  return {
    id: Number(pf.id), number: String(pf.invoice_number), customerId: Number(pf.customer_id),
    orderId: pf.order_id ? Number(pf.order_id) : pf.converted_order_id ? Number(pf.converted_order_id) : null,
    quotationId: pf.quotation_id ? Number(pf.quotation_id) : null, currency: String(pf.currency || "MKD"), language: pf.language ?? null,
  };
}

export type PricedLine = { orderItemId: number; description: string; quantity: number; unit: string; unitPrice: number; totalPrice: number; vatRate: number; productId: number | null };

/**
 * Ставките на нарачката со цена, единица мера и ДДВ од понудата од која е направена.
 * ДДВ: стапката на ставката од понудата само ако понудата навистина пресметала така (ДДВ = збир по ставките),
 * инаку стапката од понудата (на пр. „Без ДДВ“ за извоз ја менува само понудата). Без понуда: денари, 18%.
 */
export async function orderPricing(orderId: number): Promise<{ quotationId: number | null; currency: string; vatRate: number; lines: PricedLine[] }> {
  const quo = (await q(`SELECT id, currency, vat_rate, vat_amount FROM quotations WHERE converted_order_id = $1 ORDER BY id DESC LIMIT 1`, [orderId]))[0];
  const oItems = await q(`SELECT id, description, quantity, unit_price, total_price, product_id FROM order_items WHERE order_id = $1 ORDER BY id`, [orderId]);
  const qItems = quo ? await q(`SELECT description, unit, vat_rate, total_price FROM quotation_items WHERE quotation_id = $1 ORDER BY sort_order, id`, [quo.id]) : [];
  const header = quo ? (Number(quo.vat_rate ?? 18) || 0) : 18;
  const perItem = qItems.length > 0 && Math.abs(qItems.reduce((a, i) => a + (Number(i.total_price) || 0) * (Number(i.vat_rate) || 0) / 100, 0) - (Number(quo?.vat_amount) || 0)) <= 0.5 + 0.01 * qItems.length;
  // ставките на нарачката се направени од ставките на понудата по ист редослед
  const qFor = (k: number, desc: string) => (qItems.length === oItems.length ? qItems[k] : qItems.find((x) => x.description === desc));
  return {
    quotationId: quo ? Number(quo.id) : null,
    currency: String(quo?.currency || "MKD").toUpperCase(),
    vatRate: header,
    lines: oItems.map((oi, k) => {
      const qi = qFor(k, oi.description);
      return { orderItemId: Number(oi.id), description: String(oi.description), quantity: Number(oi.quantity) || 0, unit: String(qi?.unit || "ком"),
        unitPrice: Number(oi.unit_price) || 0, totalPrice: Number(oi.total_price) || 0, vatRate: perItem && qi ? Number(qi.vat_rate) || 0 : header,
        productId: oi.product_id ? Number(oi.product_id) : null };
    }),
  };
}

/** Збирови од ставките: основица, ДДВ по стапките, вкупно и стапка во заглавјето (единствената, или највисоката кога се мешани). */
export function totalsOf(lines: { totalPrice: number; vatRate: number }[]) {
  const subtotal = round2(lines.reduce((a, l) => a + l.totalPrice, 0));
  const vat = round2(lines.reduce((a, l) => a + l.totalPrice * l.vatRate / 100, 0));
  const rates = [...new Set(lines.map((l) => l.vatRate))];
  return { subtotal, vat, total: round2(subtotal + vat), vatRate: rates.length === 1 ? rates[0] : Math.max(0, ...rates) };
}
