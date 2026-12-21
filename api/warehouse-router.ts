import { z } from "zod";
import { eq, desc } from "drizzle-orm";
import { createRouter, publicQuery } from "./middleware";
import { getDb } from "./queries/connection";
import {
  warehouses, materialStock, stockTransfers, stockTransferItems,
  inventoryCounts, inventoryCountItems, materials,
  inventoryTransactions,
} from "@db/schema";
import { adjustStock, transferStock, warehouseQty } from "./stock-helper";
import { logAudit } from "./audit-helper";

export const warehouseRouter = createRouter({
  // ===== WAREHOUSES =====
  warehouseList: publicQuery.query(async () => {
    const db = getDb();
    return await db.select().from(warehouses).orderBy(warehouses.name);
  }),

  warehouseCreate: publicQuery
    .input(z.object({
      code: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(["raw_materials", "finished_goods", "construction_site", "other"]),
      address: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(warehouses).values(input as any);
      return { success: true };
    }),

  warehouseUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      code: z.string().optional(),
      name: z.string().optional(),
      type: z.enum(["raw_materials", "finished_goods", "construction_site", "other"]).optional(),
      address: z.string().optional(),
      isActive: z.enum(["active", "inactive"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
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

  // ===== STOCK TRANSFERS =====
  transferList: publicQuery
    .input(z.object({ status: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db.select().from(stockTransfers).orderBy(desc(stockTransfers.createdAt));
      if (input?.status) return result.filter((r: any) => r.status === input.status);
      return result;
    }),

  transferById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const t = await db.select().from(stockTransfers).where(eq(stockTransfers.id, input.id));
      if (!t[0]) return null;
      const items = await db.select().from(stockTransferItems).where(eq(stockTransferItems.transferId, input.id));
      return { ...t[0], items };
    }),

  transferCreate: publicQuery
    .input(z.object({
      transferNumber: z.string().min(1),
      fromWarehouseId: z.number(),
      toWarehouseId: z.number(),
      // преносот се внесува како нацрт; „Потврден“ станува само со потврдувањето (тогаш се мести залихата)
      status: z.enum(["draft"]).default("draft"),
      transferDate: z.string(),
      notes: z.string().optional(),
      items: z.array(z.object({
        materialId: z.number(),
        quantity: z.string(),
        unitCost: z.string().optional(),
        notes: z.string().optional(),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { items, ...data } = input;
      if (data.fromWarehouseId === data.toWarehouseId) throw new Error("Изворниот и целниот магацин мора да се различни");
      const result = await db.insert(stockTransfers).values({
        ...data,
        transferDate: new Date(data.transferDate),
      } as any);
      const insertId = Number(result[0].insertId);

      if (items && items.length > 0) {
        await db.insert(stockTransferItems).values(items.map(i => ({ ...i, transferId: insertId })));
      }
      return { success: true, id: insertId };
    }),

  transferConfirm: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const transfer = await db.select().from(stockTransfers).where(eq(stockTransfers.id, input.id));
      if (!transfer[0]) throw new Error("Преносот не постои");
      if (transfer[0].status !== "draft") throw new Error("Само нацрт може да се потврди");
      // двоен клик / двајца корисници: само едниот го „зема“ преносот
      const { getPool } = await import("./queries/connection");
      const claim = await getPool().query(`UPDATE stock_transfers SET status = 'confirmed' WHERE id = $1 AND status = 'draft'`, [input.id]);
      if (!claim.rowCount) throw new Error("Преносот е веќе потврден");
      try {

      const items = await db.select().from(stockTransferItems).where(eq(stockTransferItems.transferId, input.id));

      // Прво провери ги сите ставки, па потоа движи (да не остане пренос до половина)
      const need = new Map<number, number>();
      for (const item of items) need.set(item.materialId, (need.get(item.materialId) ?? 0) + parseFloat(item.quantity));
      for (const [materialId, qty] of need) {
        const have = await warehouseQty(materialId, transfer[0].fromWarehouseId);
        if (have < qty - 0.0005) {
          const m = (await db.select().from(materials).where(eq(materials.id, materialId)))[0];
          throw new Error(`Нема доволно залиха за ${m?.name ?? materialId} во изворниот магацин (има ${have}, потребно ${qty})`);
        }
      }

      for (const item of items) {
        await transferStock(item.materialId, transfer[0].fromWarehouseId, transfer[0].toWarehouseId, parseFloat(item.quantity), item.unitCost ? parseFloat(item.unitCost) : undefined);

        // Log transactions
        await db.insert(inventoryTransactions).values({
          materialId: item.materialId,
          warehouseId: transfer[0].fromWarehouseId,
          type: "transfer_out",
          quantity: item.quantity,
          unitCost: item.unitCost,
          totalCost: item.unitCost ? (parseFloat(item.unitCost) * parseFloat(item.quantity)).toFixed(2) : null,
          sourceDocType: "transfer",
          sourceDocId: input.id,
          reference: transfer[0].transferNumber,
        } as any);

        await db.insert(inventoryTransactions).values({
          materialId: item.materialId,
          warehouseId: transfer[0].toWarehouseId,
          type: "transfer_in",
          quantity: item.quantity,
          unitCost: item.unitCost,
          totalCost: item.unitCost ? (parseFloat(item.unitCost) * parseFloat(item.quantity)).toFixed(2) : null,
          sourceDocType: "transfer",
          sourceDocId: input.id,
          reference: transfer[0].transferNumber,
        } as any);
      }

      } catch (e) {
        await getPool().query(`UPDATE stock_transfers SET status = 'draft' WHERE id = $1`, [input.id]);
        throw e;
      }
      await logAudit({ action: "CONFIRM", entityType: "stock_transfer", entityId: input.id, description: `Потврден пренос ${transfer[0].transferNumber}` });
      return { success: true };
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
