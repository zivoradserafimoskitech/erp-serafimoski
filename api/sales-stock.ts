// Роба што излегува и се враќа при продажба: готови производи, материјал од магацин и испорачаното по нарачка.
// Ги користат испратницата (креирање, откажување, бришење), испратницата од работен налог и фактурата без испратница,
// за залихата и нарачката секогаш да се менуваат заедно и да може точно да се вратат.
import { TRPCError } from "@trpc/server";
import { getPool } from "./queries/connection";
import { adjustStock } from "./stock-helper";
import { deductFg, restockFg, physicalFgQty, ensureFgStockRow, applyDeliveryToOrderItem, remainingToDeliver, reserveOrderItems } from "./fg-stock-helper";

const q = async (sql: string, params: any[] = []) => (await getPool().query(sql, params)).rows as any[];
const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
const n3 = (n: number) => Math.round(n * 1000) / 1000;
export const fmtQty = (n: number) => n3(n).toLocaleString("mk-MK", { maximumFractionDigits: 3 });

export type SaleLine = {
  /** ставката на документот (за да се запамти врската со нарачката) */
  itemId?: number | null;
  description: string;
  quantity: number;
  itemType?: string | null;
  productId?: number | null;
  materialId?: number | null;
  orderItemId?: number | null;
};

export type SaleDoc = { docType: "delivery_note" | "invoice"; docId: number; number: string };

/**
 * Ставка со производ без врска со нарачката: првата ставка од нарачката за истиот производ во која собира целата количина.
 * Така испорачаното по нарачка се води и кога испратницата/фактурата е внесена рачно.
 * Производ што го има во нарачката, но не собира → се врзува со ставката со најмногу остаток, за проверката
 * да каже колку останува (наместо испораката тивко да не се запише на нарачката).
 */
export async function linkOrderItems(lines: SaleLine[], orderId?: number | null) {
  if (!orderId) return;
  const taken = new Map<number, number>();
  for (const l of lines) if (l.orderItemId) taken.set(l.orderItemId, (taken.get(l.orderItemId) ?? 0) + (Number(l.quantity) || 0));
  for (const l of lines) {
    const qty = Number(l.quantity) || 0;
    if (l.orderItemId || !l.productId || qty <= 0) continue;
    const rows = await q(`SELECT id, quantity, COALESCE(delivered_qty,0) AS delivered_qty FROM order_items WHERE order_id = $1 AND product_id = $2 ORDER BY id`, [orderId, l.productId]);
    if (!rows.length) continue; // производ надвор од нарачката — се испорачува без врска
    let best: { id: number; rem: number } | null = null;
    let sumRem = 0;
    for (const r of rows) {
      const rem = remainingToDeliver(Number(r.quantity), Number(r.delivered_qty)) - (taken.get(Number(r.id)) ?? 0);
      sumRem += Math.max(0, rem);
      if (rem + 0.0005 >= qty) { best = { id: Number(r.id), rem }; break; }
      if (!best || rem > best.rem) best = { id: Number(r.id), rem };
    }
    if (best && best.rem + 0.0005 < qty && rows.length > 1 && sumRem + 0.0005 >= qty)
      throw bad(`„${l.description}“: производот е во повеќе ставки на нарачката — внесете ја количината одделно по ставка (во една ставка останува најмногу ${fmtQty(Math.max(0, best.rem))})`);
    l.orderItemId = best!.id;
    taken.set(best!.id, (taken.get(best!.id) ?? 0) + qty);
  }
}

/** Магацинот од кој излегува материјалот: главниот магацин за материјали, па оној со најмногу залиха. */
async function materialSource(materialId: number, qty: number): Promise<{ warehouse_id: number; avg_cost: string } | null> {
  // залиха водена само на картичката на материјалот (без магацин) → се заведува во магацинот за материјали
  if (!(await q(`SELECT 1 FROM material_stock WHERE material_id = $1 LIMIT 1`, [materialId])).length) {
    const m = (await q(`SELECT current_stock, avg_cost FROM materials WHERE id = $1`, [materialId]))[0];
    const wh = (await q(`SELECT id FROM warehouses ORDER BY (code = 'GL-MAT') DESC, (type = 'raw_materials') DESC, id LIMIT 1`))[0];
    if (m && wh && Number(m.current_stock) > 0)
      await q(`INSERT INTO material_stock (material_id, warehouse_id, quantity, avg_cost) VALUES ($1,$2,$3,$4)`, [materialId, wh.id, m.current_stock, m.avg_cost ?? 0]);
  }
  return (await q(`SELECT ms.warehouse_id, ms.avg_cost FROM material_stock ms JOIN warehouses w ON w.id = ms.warehouse_id
    WHERE ms.material_id = $1 AND ms.quantity::numeric + 0.0005 >= $2
    ORDER BY (w.code = 'GL-MAT') DESC, (w.type = 'raw_materials') DESC, ms.quantity DESC LIMIT 1`, [materialId, qty]))[0] ?? null;
}

/** Проверка пред излезот (ништо не се менува): остаток по нарачка, готови производи и материјал — збирно по ставка/производ/материјал. */
export async function checkSaleStock(lines: SaleLine[], orderId?: number | null) {
  const sum = (m: Map<number, { qty: number; label: string }>, id: number, qty: number, label: string) => {
    const cur = m.get(id);
    m.set(id, { qty: (cur?.qty ?? 0) + qty, label: cur?.label ?? label });
  };
  const oi = new Map<number, { qty: number; label: string }>();
  const fg = new Map<number, { qty: number; label: string }>();
  const mat = new Map<number, { qty: number; label: string }>();
  for (const l of lines) {
    const qty = Number(l.quantity) || 0;
    if (qty <= 0) continue;
    if (l.orderItemId) sum(oi, l.orderItemId, qty, l.description);
    if (l.itemType === "product" && l.productId) sum(fg, l.productId, qty, l.description);
    if (l.itemType === "material" && l.materialId) sum(mat, l.materialId, qty, l.description);
  }
  for (const [id, need] of oi) {
    const row = (await q(`SELECT order_id, quantity, COALESCE(delivered_qty,0) AS delivered_qty FROM order_items WHERE id = $1`, [id]))[0];
    if (!row || (orderId && Number(row.order_id) !== Number(orderId))) throw bad(`„${need.label}“: ставката не е од избраната нарачка`);
    const rem = remainingToDeliver(Number(row.quantity), Number(row.delivered_qty));
    if (need.qty - rem > 0.0005) throw bad(`„${need.label}“: внесено ${fmtQty(need.qty)}, а од нарачката останува уште ${fmtQty(rem)} за испорака. Ако клиентот прима повеќе, прво зголемете ја количината во нарачката.`);
  }
  for (const [id, need] of fg) {
    await ensureFgStockRow(id);
    const have = await physicalFgQty(id);
    if (have + 0.0005 < need.qty)
      throw bad(`Нема доволно готови производи „${need.label}“ на залиха: има ${fmtQty(have)}, потребно ${fmtQty(need.qty)}. Прво заведете го производството или намалете ја количината.`);
  }
  for (const [id, need] of mat) {
    if (await materialSource(id, need.qty)) continue;
    const tot = Number((await q(`SELECT COALESCE(SUM(quantity),0) AS t FROM material_stock WHERE material_id = $1`, [id]))[0]?.t ?? 0);
    throw bad(`Нема доволно материјал „${need.label}“ во еден магацин: има ${fmtQty(tot)}, потребно ${fmtQty(need.qty)}.`);
  }
}

/** Излез: готови производи (FIFO), материјал од магацин (со запис во движењата) и испорачано по нарачка. */
export async function applySaleStock(lines: SaleLine[], doc: SaleDoc) {
  for (const l of lines) {
    const qty = Number(l.quantity) || 0;
    if (qty <= 0) continue;
    if (l.itemType === "product" && l.productId) await deductFg(l.productId, qty);
    if (l.itemType === "material" && l.materialId) {
      const src = await materialSource(l.materialId, qty);
      if (!src) throw bad(`Нема доволно материјал „${l.description}“ во магацин`);
      const unitCost = Number(src.avg_cost) || 0;
      await adjustStock(l.materialId, Number(src.warehouse_id), -qty);
      await q(`INSERT INTO inventory_transactions (material_id, warehouse_id, type, quantity, unit_cost, total_cost, reference, source_doc_type, source_doc_id, notes)
        VALUES ($1, $2, 'issue', $3, $4, $5, $6, $7, $8, $9)`,
        [l.materialId, src.warehouse_id, qty.toFixed(3), unitCost.toFixed(2), (qty * unitCost).toFixed(2), doc.number, doc.docType, doc.docId, `Продажба: ${doc.number}`]);
    }
    if (l.orderItemId) await applyDeliveryToOrderItem(l.orderItemId, qty);
  }
}

/** Вратена испорака по ставка од нарачка (не под 0). */
export async function revertDeliveryToOrderItem(orderItemId: number, qty: number) {
  if (!(qty > 0)) return;
  await q(`UPDATE order_items SET delivered_qty = GREATEST(0, COALESCE(delivered_qty,0) - $2) WHERE id = $1`, [orderItemId, n3(qty)]);
}

/** Движењата на материјал на документот (за проверка на заклучен период пред враќање). */
export async function materialMovesOf(doc: Pick<SaleDoc, "docType" | "docId">) {
  return q(`SELECT id, material_id, warehouse_id, quantity, unit_cost, created_at FROM inventory_transactions
    WHERE source_doc_type = $1 AND source_doc_id = $2 AND type = 'issue' ORDER BY id`, [doc.docType, doc.docId]);
}

/**
 * Враќање на сè што излегло со документот: готовите производи на залиха, материјалот во истиот магацин,
 * испорачаното по нарачка. Старите испратници (без врска со ставката) се враќаат по производ.
 */
export async function reverseSaleStock(lines: SaleLine[], doc: SaleDoc, orderId?: number | null, opts: { matchByProduct?: boolean } = {}) {
  for (const l of lines) {
    const qty = Number(l.quantity) || 0;
    if (qty <= 0) continue;
    if (l.itemType === "product" && l.productId) await restockFg(l.productId, qty, { notes: `Вратено: ${doc.number}` });
    let oiId = l.orderItemId ?? null;
    if (!oiId && opts.matchByProduct && orderId && l.productId) {
      oiId = (await q(`SELECT id FROM order_items WHERE order_id = $1 AND product_id = $2 AND COALESCE(delivered_qty,0) + 0.0005 >= $3 ORDER BY id DESC LIMIT 1`,
        [orderId, l.productId, qty]))[0]?.id ?? null;
    }
    if (oiId) await revertDeliveryToOrderItem(Number(oiId), qty);
  }
  for (const m of await materialMovesOf(doc)) {
    await adjustStock(Number(m.material_id), Number(m.warehouse_id), Number(m.quantity), { unitCost: Number(m.unit_cost) || 0 });
    await q(`DELETE FROM inventory_transactions WHERE id = $1`, [m.id]);
  }
  if (orderId) {
    await refreshOrderDeliveryStatus(orderId);
    const o = (await q(`SELECT status FROM orders WHERE id = $1`, [orderId]))[0];
    if (o && o.status !== "cancelled") await reserveOrderItems(orderId, { strict: false }).catch(() => {});
  }
}

/**
 * Статус на нарачката според испорачаното: сè испорачано → „Испорачана“.
 * Кога откажана испратница/фактура повторно отвора количини → назад на „Готова“, „Во производство“ или „Потврдена“.
 */
export async function refreshOrderDeliveryStatus(orderId: number | null | undefined) {
  if (!orderId) return;
  const o = (await q(`SELECT status FROM orders WHERE id = $1`, [orderId]))[0];
  if (!o || o.status === "cancelled") return;
  const c = (await q(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE quantity::numeric - COALESCE(delivered_qty,0) > 0.0005)::int AS open
    FROM order_items WHERE order_id = $1`, [orderId]))[0];
  const total = Number(c?.n ?? 0), open = Number(c?.open ?? 0);
  if (total > 0 && open === 0) {
    if (o.status !== "delivered") await q(`UPDATE orders SET status = 'delivered', updated_at = now() WHERE id = $1`, [orderId]);
    return;
  }
  if (o.status === "delivered" && open > 0) {
    const wo = (await q(`SELECT COUNT(*) FILTER (WHERE status = 'completed')::int AS done, COUNT(*)::int AS n
      FROM work_orders WHERE order_id = $1 AND status <> 'cancelled'`, [orderId]))[0];
    const next = Number(wo?.done) > 0 ? "ready" : Number(wo?.n) > 0 ? "in_production" : "confirmed";
    await q(`UPDATE orders SET status = $2, updated_at = now() WHERE id = $1`, [orderId, next]);
  }
}
