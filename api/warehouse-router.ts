import { z } from "zod";
import { eq, desc } from "drizzle-orm";
import { createRouter, publicQuery } from "./middleware";
import { getDb, getPool } from "./queries/connection";
import { fmtQty } from "@contracts/format";
import {
  warehouses, materialStock,
  inventoryCounts, inventoryCountItems, materials,
  inventoryTransactions,
} from "@db/schema";
import { adjustStock, transferStock, warehouseQty, seedCardStock, mainMaterialWarehouseId, type Run } from "./stock-helper";
import { logAudit } from "./audit-helper";

const sq: Run = async (sql, params = []) => (await getPool().query(sql, params)).rows as any[];

/** Повеќе промени заедно (заглавие, ставки, залиха) — или сите, или ниедна. */
async function inTx<T>(fn: (run: Run) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const r = await fn(async (sql, params = []) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return r;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Магацините што системот ги користи сам: од ГЛ-МАТ издаваат производството и подот, во ГЛ-ПРОД влегуваат готовите производи. */
const SYSTEM_CODES = ["GL-MAT", "GL-PROD"];

// ===== Пренос меѓу магацини: заеднички делови =====
const STATUS_MK: Record<string, string> = { draft: "нацрт", confirmed: "потврден", cancelled: "откажан" };
const numberTaken = (num: string) => new Error(`Пренос со број ${num} веќе постои — земете го следниот предложен број`);

const TRANSFER_COLS = `t.id, t.transfer_number, t.from_warehouse_id, t.to_warehouse_id, t.status, to_char(t.transfer_date, 'YYYY-MM-DD') AS transfer_date,
  t.notes, t.created_at, fw.name AS from_name, tw.name AS to_name, fw.address AS from_address, tw.address AS to_address,
  (SELECT COUNT(*)::int FROM stock_transfer_items i WHERE i.transfer_id = t.id) AS item_count,
  (t.status = 'cancelled' AND EXISTS (SELECT 1 FROM inventory_transactions x WHERE x.source_doc_type = 'transfer_reversal' AND x.source_doc_id = t.id)) AS reversed`;
const TRANSFER_FROM = `FROM stock_transfers t LEFT JOIN warehouses fw ON fw.id = t.from_warehouse_id LEFT JOIN warehouses tw ON tw.id = t.to_warehouse_id`;
const mapTransfer = (r: any) => ({
  id: Number(r.id), transferNumber: r.transfer_number as string, fromWarehouseId: Number(r.from_warehouse_id), toWarehouseId: Number(r.to_warehouse_id),
  status: r.status as string, transferDate: r.transfer_date as string, notes: (r.notes ?? null) as string | null, createdAt: r.created_at,
  fromName: (r.from_name ?? "-") as string, toName: (r.to_name ?? "-") as string, itemCount: Number(r.item_count ?? 0),
  fromAddress: (r.from_address ?? "") as string, toAddress: (r.to_address ?? "") as string,
  // бил потврден, па робата е вратена (за разлика од откажан нацрт)
  reversed: !!r.reversed,
});

const transferInput = z.object({
  // празно → следниот број по ред (ТР-…)
  transferNumber: z.string().optional(),
  fromWarehouseId: z.number(),
  toWarehouseId: z.number(),
  // преносот се внесува како нацрт; „Потврден“ станува само со потврдувањето (тогаш се мести залихата)
  status: z.enum(["draft"]).default("draft"),
  transferDate: z.string(),
  notes: z.string().optional(),
  items: z.array(z.object({ materialId: z.number(), quantity: z.string(), notes: z.string().optional() })).optional(),
});

async function checkTransfer(input: z.infer<typeof transferInput>) {
  if (input.fromWarehouseId === input.toWarehouseId) throw new Error("Изворниот и целниот магацин мора да се различни");
  const whs = await sq(`SELECT id, name, is_active FROM warehouses WHERE id IN ($1, $2)`, [input.fromWarehouseId, input.toWarehouseId]);
  for (const id of [input.fromWarehouseId, input.toWarehouseId]) {
    const w = whs.find((x) => Number(x.id) === id);
    if (!w) throw new Error("Избраниот магацин не постои");
    if (w.is_active === "inactive") throw new Error(`Магацинот „${w.name}“ е неактивен`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.transferDate)) throw new Error("Внесете датум на преносот");
  const lines = (input.items ?? []).map((i) => ({
    materialId: i.materialId, quantity: Math.round((parseFloat(String(i.quantity).replace(",", ".")) || 0) * 1000) / 1000, notes: i.notes?.trim() || null,
  }));
  if (!lines.length) throw new Error("Преносот нема ставки — додадете барем еден материјал со количина");
  if (lines.some((l) => l.quantity <= 0)) throw new Error("Количината на секоја ставка мора да е поголема од 0");
  const ids = [...new Set(lines.map((l) => l.materialId))];
  if ((await sq(`SELECT id FROM materials WHERE id = ANY($1::bigint[])`, [ids])).length !== ids.length) throw new Error("Некој од избраните материјали не постои");
  return lines;
}

type Line = Awaited<ReturnType<typeof checkTransfer>>[number];
async function insertLines(run: Run, transferId: number, lines: Line[]) {
  for (const l of lines)
    await run(`INSERT INTO stock_transfer_items (transfer_id, material_id, quantity, notes) VALUES ($1,$2,$3,$4)`, [transferId, l.materialId, l.quantity.toFixed(3), l.notes]);
}

/**
 * Ја мести робата на преносот од еден во друг магацин (потврдување: по просечната цена; сторно: назад, по цената на преносот).
 * Прво ја проверува залихата за сите ставки и ги наведува сите што недостигаат; сè е во една трансакција.
 */
async function moveItems(run: Run, t: any, reversal: boolean) {
  const out = { id: Number(reversal ? t.to_warehouse_id : t.from_warehouse_id), name: reversal ? t.to_name : t.from_name };
  const into = { id: Number(reversal ? t.from_warehouse_id : t.to_warehouse_id), name: reversal ? t.from_name : t.to_name };
  const inactive = await run(`SELECT name FROM warehouses WHERE id IN ($1, $2) AND is_active = 'inactive'`, [out.id, into.id]);
  if (inactive.length) throw new Error(`Магацинот „${inactive[0].name}“ е неактивен — прво активирајте го (Склад → Пренос → Магацини)`);
  const items = await run(`SELECT i.id, i.material_id, i.quantity, i.unit_cost, COALESCE(m.name, 'Материјал #' || i.material_id) AS name
    FROM stock_transfer_items i LEFT JOIN materials m ON m.id = i.material_id WHERE i.transfer_id = $1 ORDER BY i.material_id, i.id`, [t.id]);
  if (!items.length) throw new Error("Преносот нема ставки — додадете барем еден материјал");

  const need = new Map<number, { name: string; qty: number }>();
  for (const it of items) {
    const mid = Number(it.material_id);
    need.set(mid, { name: it.name, qty: (need.get(mid)?.qty ?? 0) + Number(it.quantity) });
  }
  if (!reversal) for (const mid of need.keys()) await seedCardStock(mid, run);
  // залихата на овие материјали се заклучува додека трае преносот — друг пренос на истата роба чека
  await run(`SELECT id FROM material_stock WHERE material_id = ANY($1::bigint[]) ORDER BY id FOR UPDATE`, [[...need.keys()]]);
  const short: string[] = [];
  for (const [mid, n] of need) {
    const have = await warehouseQty(mid, out.id, run);
    if (have < n.qty - 0.0005) short.push(`„${n.name}“ (има ${fmtQty(have)}, потребно ${fmtQty(n.qty)})`);
  }
  if (short.length) throw new Error(reversal
    ? `Преносот не може да се сторнира: во „${out.name}“ нема доволно од ${short.join("; ")} — дел е веќе потрошен или префрлен`
    : `Нема доволно залиха во „${out.name}“: ${short.join("; ")}`);

  for (const it of items) {
    const mid = Number(it.material_id), qty = Number(it.quantity);
    const cost = await transferStock(mid, out.id, into.id, qty, run, reversal && it.unit_cost != null ? Number(it.unit_cost) : undefined);
    if (!reversal) await run(`UPDATE stock_transfer_items SET unit_cost = $2 WHERE id = $1`, [it.id, cost.toFixed(2)]);
    const log = (warehouseId: number, type: "transfer_out" | "transfer_in", notes: string) => run(`INSERT INTO inventory_transactions
      (material_id, warehouse_id, type, quantity, unit_cost, total_cost, source_doc_type, source_doc_id, reference, notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [mid, warehouseId, type, qty.toFixed(3), cost.toFixed(2), (qty * cost).toFixed(2),
      reversal ? "transfer_reversal" : "transfer", t.id, t.transfer_number, notes]);
    await log(out.id, "transfer_out", `${reversal ? "Сторно на пренос — враќање" : "Пренос"} во ${into.name}`);
    await log(into.id, "transfer_in", `${reversal ? "Сторно на пренос — вратено" : "Пренос"} од ${out.name}`);
  }
}

/** Преносот, заклучен до крајот на трансакцијата: од двоен клик или двајца корисници поминува само едниот. */
async function lockTransfer(run: Run, id: number) {
  const t = (await run(`SELECT ${TRANSFER_COLS} ${TRANSFER_FROM} WHERE t.id = $1 FOR UPDATE OF t`, [id]))[0];
  if (!t) throw new Error("Преносот не постои");
  return t;
}
const statusMk = (s: string) => STATUS_MK[s] ?? s;

export const warehouseRouter = createRouter({
  // ===== WAREHOUSES =====
  warehouseList: publicQuery.query(async () => {
    const db = getDb();
    return await db.select().from(warehouses).orderBy(warehouses.name);
  }),

  /** Магацините со бројот на артикли на залиха (за екранот „Магацини“ и изборот кај преносот). */
  warehouseOverview: publicQuery.query(async () => {
    const main = await mainMaterialWarehouseId();
    const rows = await sq(`SELECT w.id, w.code, w.name, w.type, w.address, w.is_active,
        (SELECT COUNT(*)::int FROM material_stock s WHERE s.warehouse_id = w.id AND s.quantity > 0.0005) AS materials,
        (SELECT COUNT(DISTINCT f.product_id)::int FROM finished_goods_stock f WHERE f.warehouse_id = w.id AND f.quantity > 0.0005) AS products
      FROM warehouses w ORDER BY (w.is_active = 'inactive'), w.name`);
    return rows.map((r) => ({
      id: Number(r.id), code: r.code as string, name: r.name as string, type: r.type as string, address: (r.address ?? "") as string,
      active: r.is_active !== "inactive", materials: Number(r.materials), products: Number(r.products),
      // главните магацини ги користи системот сам — не се деактивираат
      system: SYSTEM_CODES.includes(r.code) || Number(r.id) === main, main: Number(r.id) === main,
    }));
  }),

  warehouseCreate: publicQuery
    .input(z.object({
      code: z.string().trim().min(1, "Внесете шифра на магацинот"),
      name: z.string().trim().min(1, "Внесете име на магацинот"),
      type: z.enum(["raw_materials", "finished_goods", "construction_site", "other"]),
      address: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const taken = () => new Error(`Магацин со шифра ${input.code} веќе постои`);
      if ((await sq(`SELECT 1 FROM warehouses WHERE lower(code) = lower($1)`, [input.code])).length) throw taken();
      let id: number;
      try {
        id = Number((await sq(`INSERT INTO warehouses (code, name, type, address, is_active) VALUES ($1,$2,$3,$4,'active') RETURNING id`,
          [input.code, input.name, input.type, input.address?.trim() || null]))[0].id);
      } catch (e: any) { if (e?.code === "23505") throw taken(); throw e; }
      await logAudit({ action: "CREATE", entityType: "warehouse", entityId: id, description: `Нов магацин ${input.name}` });
      return { success: true, id };
    }),

  warehouseUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      code: z.string().trim().min(1).optional(),
      name: z.string().trim().min(1).optional(),
      type: z.enum(["raw_materials", "finished_goods", "construction_site", "other"]).optional(),
      address: z.string().optional(),
      isActive: z.enum(["active", "inactive"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      const w = (await sq(`SELECT id, code, name FROM warehouses WHERE id = $1`, [id]))[0];
      if (!w) throw new Error("Магацинот не постои");
      if (data.code && data.code !== w.code && SYSTEM_CODES.includes(w.code)) throw new Error(`Шифрата ${w.code} ја користи системот и не се менува — сменете само име или адреса`);
      if (data.code && (await sq(`SELECT 1 FROM warehouses WHERE lower(code) = lower($1) AND id <> $2`, [data.code, id])).length)
        throw new Error(`Магацин со шифра ${data.code} веќе постои`);
      if (data.isActive === "inactive") {
        if (SYSTEM_CODES.includes(w.code) || id === (await mainMaterialWarehouseId()))
          throw new Error(`„${w.name}“ е главен магацин (производството и продажбата го користат автоматски) и не се деактивира`);
        // неактивен магацин не смее да остане со роба или со пренос на чекање
        const mat = (await sq(`SELECT COUNT(*)::int AS n FROM material_stock WHERE warehouse_id = $1 AND quantity > 0.0005`, [id]))[0].n;
        const fg = (await sq(`SELECT COUNT(*)::int AS n FROM finished_goods_stock WHERE warehouse_id = $1 AND quantity > 0.0005`, [id]))[0].n;
        if (mat + fg > 0) throw new Error(`„${w.name}“ има залиха (${mat + fg} артикли) — прво пренесете ја во друг магацин, па деактивирајте го`);
        const drafts = (await sq(`SELECT COUNT(*)::int AS n FROM stock_transfers WHERE status = 'draft' AND (from_warehouse_id = $1 OR to_warehouse_id = $1)`, [id]))[0].n;
        if (drafts > 0) throw new Error(`„${w.name}“ е во пренос во нацрт (${drafts}) — прво потврдете го или откажете го`);
      }
      await db.update(warehouses).set(data).where(eq(warehouses.id, id));
      return { success: true };
    }),

  // ===== MATERIAL STOCK BY WAREHOUSE =====
  materialStockList: publicQuery
    .input(z.object({ warehouseId: z.number().optional(), materialId: z.number().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      let query = db
        .select({
          id: materialStock.id,
          materialId: materialStock.materialId,
          warehouseId: materialStock.warehouseId,
          quantity: materialStock.quantity,
          avgCost: materialStock.avgCost,
          materialName: materials.name,
          materialCode: materials.code,
          materialUnit: materials.unit,
        })
        .from(materialStock)
        .leftJoin(materials, eq(materialStock.materialId, materials.id));

      const result = await query;
      let filtered = result;
      if (input?.warehouseId) filtered = filtered.filter((r: any) => r.warehouseId === input.warehouseId);
      if (input?.materialId) filtered = filtered.filter((r: any) => r.materialId === input.materialId);
      return filtered;
    }),

  // ===== STOCK TRANSFERS (пренос меѓу магацини) =====
  transferList: publicQuery
    .input(z.object({ status: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const rows = await sq(`SELECT ${TRANSFER_COLS} ${TRANSFER_FROM} ${input?.status ? "WHERE t.status = $1" : ""}
        ORDER BY t.transfer_date DESC, t.id DESC`, input?.status ? [input.status] : []);
      return rows.map(mapTransfer);
    }),

  transferById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const t = (await sq(`SELECT ${TRANSFER_COLS} ${TRANSFER_FROM} WHERE t.id = $1`, [input.id]))[0];
      if (!t) return null;
      const items = await sq(`SELECT i.id, i.material_id, i.quantity, i.unit_cost, i.notes, m.name, m.code, m.unit
        FROM stock_transfer_items i LEFT JOIN materials m ON m.id = i.material_id WHERE i.transfer_id = $1 ORDER BY i.id`, [input.id]);
      return {
        ...mapTransfer(t),
        items: items.map((i) => ({
          id: Number(i.id), materialId: Number(i.material_id), quantity: Number(i.quantity), unitCost: i.unit_cost == null ? null : Number(i.unit_cost),
          notes: i.notes, materialName: i.name ?? `Материјал #${i.material_id}`, materialCode: i.code ?? "", unit: i.unit ?? "",
        })),
      };
    }),

  /**
   * Што може да се пренесе од магацинот: материјали со залиха (и залихата водена само на картичката — таа е во главниот магацин).
   * reserved: планирано а неиздадено за отворени работни налози — тие издаваат од главниот магацин, па само таму се покажува.
   */
  transferSourceStock: publicQuery
    .input(z.object({ warehouseId: z.number() }))
    .query(async ({ input }) => {
      const isMain = (await mainMaterialWarehouseId()) === input.warehouseId;
      const rows = await sq(`SELECT m.id, m.name, m.code, m.unit, x.quantity, COALESCE(r.qty, 0) AS reserved FROM (
          SELECT material_id, SUM(quantity) AS quantity FROM material_stock WHERE warehouse_id = $1 GROUP BY material_id
          UNION ALL
          SELECT c.id, c.current_stock FROM materials c WHERE $2::boolean AND NOT EXISTS (SELECT 1 FROM material_stock s WHERE s.material_id = c.id)
        ) x JOIN materials m ON m.id = x.material_id
        LEFT JOIN (SELECT wm.material_id, SUM(wm.quantity) AS qty FROM work_order_materials wm JOIN work_orders w ON w.id = wm.work_order_id
          WHERE wm.is_actual <> 'actual' AND w.status NOT IN ('completed', 'cancelled') GROUP BY wm.material_id) r ON $2::boolean AND r.material_id = m.id
        WHERE x.quantity > 0.0005 ORDER BY m.name, m.code`, [input.warehouseId, isMain]);
      return rows.map((r) => ({ materialId: Number(r.id), name: r.name as string, code: (r.code ?? "") as string, unit: (r.unit ?? "") as string,
        quantity: Number(r.quantity), reserved: Number(r.reserved) }));
    }),

  transferCreate: publicQuery
    .input(transferInput)
    .mutation(async ({ input }) => {
      const lines = await checkTransfer(input);
      const { getNextDocNumber, bumpDocCounter } = await import("./counters-helper");
      const typed = (input.transferNumber ?? "").trim();
      const save = (num: string) => inTx(async (run) => {
        const id = Number((await run(`INSERT INTO stock_transfers (transfer_number, from_warehouse_id, to_warehouse_id, status, transfer_date, notes)
          VALUES ($1,$2,$3,'draft',$4,$5) RETURNING id`, [num, input.fromWarehouseId, input.toWarehouseId, input.transferDate, input.notes?.trim() || null]))[0].id);
        await insertLines(run, id, lines);
        return id;
      });
      for (let attempt = 0; ; attempt++) {
        // празен број → следниот по ред (ако некој го зафатил во меѓувреме, се зема следниот)
        const num = typed || (await getNextDocNumber("transfer"));
        try {
          const id = await save(num);
          if (typed) await bumpDocCounter("transfer", num).catch(() => {});
          await logAudit({ action: "CREATE", entityType: "stock_transfer", entityId: id, description: `Пренос ${num}` });
          return { success: true, id, transferNumber: num };
        } catch (e: any) {
          if (e?.code !== "23505") throw e;
          if (typed || attempt >= 3) throw numberTaken(num);
        }
      }
    }),

  /** Нацрт се менува (заглавие и ставки); потврден или откажан пренос не. */
  transferUpdate: publicQuery
    .input(transferInput.extend({ id: z.number() }))
    .mutation(async ({ input }) => {
      const lines = await checkTransfer(input);
      const typed = (input.transferNumber ?? "").trim();
      try {
        await inTx(async (run) => {
          const t = await lockTransfer(run, input.id);
          if (t.status !== "draft") throw new Error(`Преносот ${t.transfer_number} е ${statusMk(t.status)} — се менува само нацрт`);
          await run(`UPDATE stock_transfers SET transfer_number = $2, from_warehouse_id = $3, to_warehouse_id = $4, transfer_date = $5, notes = $6 WHERE id = $1`,
            [input.id, typed || t.transfer_number, input.fromWarehouseId, input.toWarehouseId, input.transferDate, input.notes?.trim() || null]);
          await run(`DELETE FROM stock_transfer_items WHERE transfer_id = $1`, [input.id]);
          await insertLines(run, input.id, lines);
        });
      } catch (e: any) { if (e?.code === "23505") throw numberTaken(typed); throw e; }
      if (typed) {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("transfer", typed).catch(() => {});
      }
      return { success: true };
    }),

  transferConfirm: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const num = await inTx(async (run) => {
        const t = await lockTransfer(run, input.id);
        if (t.status !== "draft") throw new Error(`Преносот ${t.transfer_number} е ${statusMk(t.status)} — се потврдува само нацрт`);
        await moveItems(run, t, false);
        await run(`UPDATE stock_transfers SET status = 'confirmed' WHERE id = $1`, [input.id]);
        return t.transfer_number;
      });
      await logAudit({ action: "CONFIRM", entityType: "stock_transfer", entityId: input.id, description: `Потврден пренос ${num}` });
      return { success: true };
    }),

  /** Откажување: нацрт само се откажува; потврден се сторнира — робата се враќа од целниот во изворниот магацин. */
  transferCancel: publicQuery
    .input(z.object({ id: z.number(), reason: z.string().optional() }))
    .mutation(async ({ input }) => {
      const r = await inTx(async (run) => {
        const t = await lockTransfer(run, input.id);
        if (t.status === "cancelled") throw new Error(`Преносот ${t.transfer_number} е веќе откажан`);
        const reversed = t.status === "confirmed";
        if (reversed) await moveItems(run, t, true);
        const reason = input.reason?.trim();
        await run(`UPDATE stock_transfers SET status = 'cancelled', notes = $2 WHERE id = $1`,
          [input.id, [t.notes, reason && `${reversed ? "Сторниран" : "Откажан"}: ${reason}`].filter(Boolean).join("\n") || null]);
        return { num: t.transfer_number, reversed };
      });
      await logAudit({ action: "CANCEL", entityType: "stock_transfer", entityId: input.id,
        description: r.reversed ? `Сторниран пренос ${r.num} — робата е вратена` : `Откажан пренос ${r.num}` });
      return { success: true, reversed: r.reversed };
    }),

  // ===== INVENTORY COUNTS (POPIS) =====
  countList: publicQuery.query(async () => {
    const db = getDb();
    return await db.select().from(inventoryCounts).orderBy(desc(inventoryCounts.createdAt));
  }),

  countById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const c = await db.select().from(inventoryCounts).where(eq(inventoryCounts.id, input.id));
      if (!c[0]) return null;
      const items = await db
        .select({
          id: inventoryCountItems.id,
          countId: inventoryCountItems.countId,
          materialId: inventoryCountItems.materialId,
          systemQty: inventoryCountItems.systemQty,
          countedQty: inventoryCountItems.countedQty,
          difference: inventoryCountItems.difference,
          unitCost: inventoryCountItems.unitCost,
          totalDifference: inventoryCountItems.totalDifference,
          notes: inventoryCountItems.notes,
          materialName: materials.name,
          materialCode: materials.code,
        })
        .from(inventoryCountItems)
        .leftJoin(materials, eq(inventoryCountItems.materialId, materials.id))
        .where(eq(inventoryCountItems.countId, input.id));
      return { ...c[0], items };
    }),

  countCreate: publicQuery
    .input(z.object({
      countNumber: z.string().min(1),
      warehouseId: z.number(),
      countDate: z.string(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      // Auto-populate with current stock
      const currentStock = await db.select().from(materialStock)
        .where(eq(materialStock.warehouseId, input.warehouseId));

      const result = await db.insert(inventoryCounts).values({
        ...input,
        countDate: new Date(input.countDate),
      } as any);
      const insertId = Number(result[0].insertId);

      for (const s of currentStock) {
        await db.insert(inventoryCountItems).values({
          countId: insertId,
          materialId: s.materialId,
          systemQty: s.quantity,
          countedQty: s.quantity, // default to system qty
          difference: "0",
          unitCost: s.avgCost,
          totalDifference: "0",
        } as any);
      }

      return { success: true, id: insertId };
    }),

  countUpdateItem: publicQuery
    .input(z.object({
      id: z.number(),
      countedQty: z.string(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, countedQty, notes } = input;
      const item = await db.select().from(inventoryCountItems).where(eq(inventoryCountItems.id, id));
      if (!item[0]) throw new Error("Ставката не постои");
      const cnt = (await db.select().from(inventoryCounts).where(eq(inventoryCounts.id, item[0].countId)))[0];
      if (cnt?.status === "completed") throw new Error(`Пописот ${cnt.countNumber} е завршен — пребројаното не се менува`);

      const diff = parseFloat(countedQty) - parseFloat(item[0].systemQty ?? "0");
      const totalDiff = diff * parseFloat(item[0].unitCost ?? "0");

      await db.update(inventoryCountItems).set({
        countedQty,
        difference: diff.toFixed(3),
        totalDifference: totalDiff.toFixed(2),
        notes: notes ?? item[0].notes,
      }).where(eq(inventoryCountItems.id, id));

      return { success: true };
    }),

  countComplete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const count = await db.select().from(inventoryCounts).where(eq(inventoryCounts.id, input.id));
      if (!count[0]) throw new Error("Пописот не постои");

      if (count[0].status === "completed") throw new Error("Пописот е веќе завршен");
      const { getPool } = await import("./queries/connection");
      const claim = await getPool().query(`UPDATE inventory_counts SET status = 'completed' WHERE id = $1 AND status <> 'completed'`, [input.id]);
      if (!claim.rowCount) throw new Error("Пописот е веќе завршен");
      const items = await db.select().from(inventoryCountItems).where(eq(inventoryCountItems.countId, input.id));
      // при грешка пописот се враќа отворен; повторното завршување е безбедно (разликата е од залихата тогаш)
      try {
      for (const item of items) {
        // залихата се израмнува на пребројаното: разликата е од залихата СЕГА (ако нешто влегло/излегло по отворањето на пописот)
        const counted = parseFloat(item.countedQty ?? "0") || 0;
        const now = await warehouseQty(item.materialId, count[0].warehouseId);
        const diff = Math.round((counted - now) * 1000) / 1000;
        if (Math.abs(diff - parseFloat(item.difference ?? "0")) > 0.0005 || Math.abs(now - parseFloat(item.systemQty ?? "0")) > 0.0005)
          await db.update(inventoryCountItems).set({ systemQty: now.toFixed(3), difference: diff.toFixed(3),
            totalDifference: (diff * (parseFloat(item.unitCost ?? "0") || 0)).toFixed(2) } as any).where(eq(inventoryCountItems.id, item.id));
        if (Math.abs(diff) < 0.0005) continue;

        // Магацин + партии + вкупна залиха на материјалот
        await adjustStock(item.materialId, count[0].warehouseId, diff, { unitCost: parseFloat(item.unitCost ?? "0") || 0 });

        // Log adjustment transaction
        await db.insert(inventoryTransactions).values({
          materialId: item.materialId,
          warehouseId: count[0].warehouseId,
          type: "adjustment",
          quantity: Math.abs(diff).toFixed(3),
          unitCost: item.unitCost,
          totalCost: (diff * (parseFloat(item.unitCost ?? "0") || 0)).toFixed(2),
          sourceDocType: "inventory_count",
          sourceDocId: input.id,
          reference: count[0].countNumber,
          notes: diff > 0 ? "Вишок при попис" : "Кусок при попис",
        } as any);
      }
      } catch (e) {
        await getPool().query(`UPDATE inventory_counts SET status = $2 WHERE id = $1`, [input.id, count[0].status]);
        throw e;
      }

      await logAudit({ action: "CONFIRM", entityType: "inventory_count", entityId: input.id, description: `Завршен попис ${count[0].countNumber}` });
      return { success: true };
    }),
});
