// Едно место за движење на залиха на материјал: магацин (material_stock), партии/атести (material_lots)
// и вкупната залиха на материјалот (materials.current_stock) секогаш се менуваат заедно.
import { getPool } from "./queries/connection";

/** Извршувач на SQL: базата, или отворена трансакција (кога повеќе промени мора да поминат заедно). */
export type Run = (sql: string, params?: any[]) => Promise<any[]>;
const q: Run = async (sql, params = []) => (await getPool().query(sql, params)).rows as any[];
const f3 = (n: number) => n.toFixed(3);
/** Количина за порака: без вишок нули (12, 7.5). */
export const fmtQty = (n: number) => String(Math.round(n * 1000) / 1000);

/** Вкупната залиха на материјалот = збир по магацини (ако има магацински записи). */
export async function syncMaterialTotal(materialId: number, run: Run = q) {
  await run(`UPDATE materials SET current_stock = s.total, updated_at = now()
    FROM (SELECT SUM(quantity) total FROM material_stock WHERE material_id = $1) s
    WHERE materials.id = $1 AND s.total IS NOT NULL`, [materialId]);
}

export async function warehouseQty(materialId: number, warehouseId: number, run: Run = q): Promise<number> {
  const r = await run(`SELECT quantity FROM material_stock WHERE material_id = $1 AND warehouse_id = $2`, [materialId, warehouseId]);
  return r[0] ? Number(r[0].quantity) : 0;
}

/** Намали ги партиите FIFO во магацинот; враќа ги земените делови (за пренос). */
async function takeLots(materialId: number, warehouseId: number, qty: number, run: Run = q) {
  const lots = await run(`SELECT * FROM material_lots WHERE material_id = $1 AND warehouse_id = $2 AND remaining_qty > 0 ORDER BY id`, [materialId, warehouseId]);
  const taken: { lot: any; qty: number }[] = [];
  let left = qty;
  for (const l of lots) {
    if (left <= 0.0005) break;
    const take = Math.min(Number(l.remaining_qty), left);
    await run(`UPDATE material_lots SET remaining_qty = $1 WHERE id = $2`, [f3(Number(l.remaining_qty) - take), l.id]);
    taken.push({ lot: l, qty: take });
    left -= take;
  }
  return taken;
}

/**
 * Промена на залиха во магацин за delta (+ влез, - излез).
 * Излез: не дозволува негативна залиха и ги троши партиите FIFO. Влез без партија (вишок, рачна корекција) не создава партија.
 */
export async function adjustStock(materialId: number, warehouseId: number, delta: number, opts: { unitCost?: number } = {}) {
  if (Math.abs(delta) < 0.0005) return;
  const row = (await q(`SELECT id, quantity FROM material_stock WHERE material_id = $1 AND warehouse_id = $2`, [materialId, warehouseId]))[0];
  const cur = row ? Number(row.quantity) : 0;
  const next = cur + delta;
  if (next < -0.0005) throw new Error(`Нема доволно залиха во магацинот (има ${cur}, потребно ${Math.abs(delta)})`);
  if (row) await q(`UPDATE material_stock SET quantity = $1, updated_at = now() WHERE id = $2`, [f3(next), row.id]);
  else await q(`INSERT INTO material_stock (material_id, warehouse_id, quantity, avg_cost) VALUES ($1,$2,$3,$4)`,
    [materialId, warehouseId, f3(next), (opts.unitCost ?? 0).toFixed(2)]);
  if (delta < 0) await takeLots(materialId, warehouseId, -delta);
  await syncMaterialTotal(materialId);
}

/** Главниот магацин за материјали: од него издаваат производството и подот, и таму оди залихата без друг магацин. */
export async function mainMaterialWarehouseId(run: Run = q): Promise<number | null> {
  const wh = (await run(`SELECT id FROM warehouses ORDER BY (code = 'GL-MAT') DESC, (type = 'raw_materials') DESC, id LIMIT 1`))[0];
  return wh ? Number(wh.id) : null;
}

/** Залиха водена само на картичката (без магацински запис) → се заведува во главниот магацин за материјали, за да може да се издава и пренесува. */
export async function seedCardStock(materialId: number, run: Run = q): Promise<void> {
  if ((await run(`SELECT 1 FROM material_stock WHERE material_id = $1 LIMIT 1`, [materialId])).length) return;
  const m = (await run(`SELECT current_stock, avg_cost FROM materials WHERE id = $1`, [materialId]))[0];
  const wh = await mainMaterialWarehouseId(run);
  if (m && wh && Number(m.current_stock) > 0)
    await run(`INSERT INTO material_stock (material_id, warehouse_id, quantity, avg_cost)
      SELECT $1, $2, $3, $4 WHERE NOT EXISTS (SELECT 1 FROM material_stock WHERE material_id = $1)`, [materialId, wh, m.current_stock, m.avg_cost ?? 0]);
}

/** „Нема доволно“ — и каде на друго место ја има робата, за да се направи пренос. */
export async function shortageMessage(materialId: number, warehouseId: number, need: number): Promise<string> {
  const rows = await q(`SELECT w.id, w.name, COALESCE(SUM(ms.quantity), 0) AS qty FROM warehouses w
    LEFT JOIN material_stock ms ON ms.warehouse_id = w.id AND ms.material_id = $1 GROUP BY w.id, w.name ORDER BY 3 DESC`, [materialId]);
  const here = rows.find((r) => Number(r.id) === warehouseId);
  const other = rows.filter((r) => Number(r.id) !== warehouseId && Number(r.qty) > 0.0005);
  return `Нема доволно залиха во „${here?.name ?? "магацинот"}“ (има ${fmtQty(Number(here?.qty ?? 0))}, потребно ${fmtQty(need)})`
    + (other.length ? `. Има во ${other.map((r) => `„${r.name}“: ${fmtQty(Number(r.qty))}`).join(", ")} — направете пренос (Склад → Пренос)` : "");
}

/**
 * Пренос меѓу магацини: залиха + партиите (атестите) ја следат робата. Враќа по која цена е пренесено.
 * unitCost: цената при сторно (по колку отишла, по толку се враќа); без неа важи просечната цена во изворниот магацин.
 * Се повикува во трансакција (run) — робата не смее да излезе од едниот, а да не влезе во другиот магацин.
 */
export async function transferStock(materialId: number, fromWh: number, toWh: number, qty: number, run: Run, unitCost?: number): Promise<number> {
  const rowOf = async (wh: number) => (await run(`SELECT id, quantity, avg_cost FROM material_stock WHERE material_id = $1 AND warehouse_id = $2 ORDER BY id LIMIT 1`, [materialId, wh]))[0];
  const src = await rowOf(fromWh);
  const have = Number(src?.quantity ?? 0);
  if (!src || have < qty - 0.0005) throw new Error(`Нема доволно залиха во изворниот магацин (има ${fmtQty(have)}, потребно ${fmtQty(qty)})`);
  const srcAvg = Number(src.avg_cost) || 0;
  const cost = unitCost ?? srcAvg;
  // излез по цена различна од просечната (сторно): просекот на остатокот се коригира, за вкупната вредност на залихата да остане иста
  const left = have - qty, leftValue = have * srcAvg - qty * cost;
  const srcNext = Math.abs(cost - srcAvg) > 0.005 && left > 0.0005 && leftValue >= 0 ? leftValue / left : srcAvg;
  await run(`UPDATE material_stock SET quantity = $1, avg_cost = $2, updated_at = now() WHERE id = $3`, [f3(Math.max(0, left)), srcNext.toFixed(2), src.id]);

  const dst = await rowOf(toWh);
  if (dst) {
    // просечната цена во целниот магацин се пондерира со она што пристигнува
    const dq = Math.max(0, Number(dst.quantity) || 0);
    const avg = (dq * (Number(dst.avg_cost) || 0) + qty * cost) / (dq + qty);
    await run(`UPDATE material_stock SET quantity = $1, avg_cost = $2, updated_at = now() WHERE id = $3`, [f3(Number(dst.quantity) + qty), avg.toFixed(2), dst.id]);
  } else await run(`INSERT INTO material_stock (material_id, warehouse_id, quantity, avg_cost) VALUES ($1,$2,$3,$4)`, [materialId, toWh, f3(qty), cost.toFixed(2)]);

  for (const { lot, qty: part } of await takeLots(materialId, fromWh, qty, run)) {
    await run(`INSERT INTO material_lots (material_id, warehouse_id, receipt_id, supplier_id, date, heat_number, cert_number, cert_standard, cert_url,
        quantity, remaining_qty, unit_cost, landed_cost)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12)`,
      [materialId, toWh, lot.receipt_id, lot.supplier_id, lot.date, lot.heat_number, lot.cert_number, lot.cert_standard, lot.cert_url, f3(part), lot.unit_cost, lot.landed_cost]);
  }
  await syncMaterialTotal(materialId, run);
  return cost;
}

/**
 * Примена роба по набавна нарачка: количините се додаваат на ставките на нарачката (по материјал, по ред),
 * а статусот на нарачката станува „делумно примена“ или „примена“.
 */
export async function applyReceiptToPo(poId: number, received: { materialId: number; quantity: number }[]) {
  const items = await q(`SELECT id, material_id, quantity, received_quantity FROM purchase_order_items WHERE purchase_order_id = $1 ORDER BY id`, [poId]);
  for (const r of received) {
    let left = r.quantity;
    const mine = items.filter(i => Number(i.material_id) === r.materialId);
    for (let k = 0; k < mine.length && left > 0.0005; k++) {
      const it = mine[k];
      const open = Math.max(0, Number(it.quantity) - Number(it.received_quantity ?? 0));
      // вишокот оди на последниот ред од тој материјал
      const take = k === mine.length - 1 ? left : Math.min(open, left);
      if (take <= 0) continue;
      it.received_quantity = Number(it.received_quantity ?? 0) + take;
      await q(`UPDATE purchase_order_items SET received_quantity = $1 WHERE id = $2`, [f3(it.received_quantity), it.id]);
      left -= take;
    }
  }
  const all = items.length > 0 && items.every(i => Number(i.received_quantity ?? 0) >= Number(i.quantity) - 0.0005);
  const any = items.some(i => Number(i.received_quantity ?? 0) > 0.0005);
  const status = all ? "received" : any ? "partial" : null;
  if (status) await q(`UPDATE purchase_orders SET status = $1, updated_at = now() WHERE id = $2 AND status <> 'cancelled'`, [status, poId]);
}
