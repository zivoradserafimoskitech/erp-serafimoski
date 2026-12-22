import { z } from "zod";
import { eq, desc, like } from "drizzle-orm";
import { createRouter, publicQuery } from "./middleware";
import { listLimit } from "./list-limit";
import { getDb, getPool } from "./queries/connection";
import { suppliers, purchaseOrders, purchaseOrderItems, materials, workOrders, workOrderMaterials } from "@db/schema";
import { mkToday } from "./today";
// audit helper available for future use

/** Ставките се менуваат само кај нарачка без примена роба, што не е откажана. */
async function assertPoEditable(poId: number) {
  const { getPool } = await import("./queries/connection");
  const po = (await getPool().query(`SELECT po_number, status FROM purchase_orders WHERE id = $1`, [poId])).rows[0];
  if (!po) throw new Error("Нарачката за набавка не постои");
  if (["partial", "received", "cancelled"].includes(po.status))
    throw new Error(`Нарачката ${po.po_number} е ${po.status === "cancelled" ? "откажана" : "веќе (делумно) примена"} — ставките не се менуваат`);
}

/** Износот на нарачката = збир од ставките. */
async function recalcPoTotal(poId: number) {
  const { getPool } = await import("./queries/connection");
  await getPool().query(`UPDATE purchase_orders SET total_amount = (SELECT COALESCE(SUM(total_price),0) FROM purchase_order_items WHERE purchase_order_id = $1), updated_at = now() WHERE id = $1`, [poId]);
}

export const procurementRouter = createRouter({
  // === SUPPLIERS ===
  supplierList: publicQuery
    .input(z.object({ search: z.string().optional(), status: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      let query = db.select().from(suppliers);
      if (input?.search) query = query.where(like(suppliers.name, `%${input.search}%`)) as typeof query;
      if (input?.status) query = query.where(eq(suppliers.isActive, input.status as any)) as typeof query;
      return await query.orderBy(desc(suppliers.createdAt));
    }),

  supplierById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db.select().from(suppliers).where(eq(suppliers.id, input.id));
      return result[0] ?? null;
    }),

  supplierCreate: publicQuery
    .input(z.object({
      name: z.string().min(1),
      edb: z.string().optional(),
      contactPerson: z.string().optional(),
      email: z.preprocess((v) => (v === "" ? undefined : v), z.preprocess((v) => (v === "" ? undefined : v), z.string().email().optional())),
      phone: z.string().optional(),
      address: z.string().optional(),
      city: z.string().optional(),
      country: z.string().optional(),
      paymentTerms: z.string().default("30 дена"),
      defaultCurrency: z.string().default("MKD"),
      materials: z.string().optional(),
      bankAccount: z.string().max(40).optional(),
      leadTimeDays: z.number().int().min(0).max(365).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const r = await db.insert(suppliers).values({ ...input, edb: input.edb || undefined, bankAccount: input.bankAccount?.replace(/\s+/g, "") || undefined });
      return { success: true, id: Number((r as any)[0]?.insertId) };
    }),

  supplierUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      name: z.string().min(1).optional(),
      edb: z.string().optional(),
      contactPerson: z.string().optional(),
      email: z.preprocess((v) => (v === "" ? undefined : v), z.preprocess((v) => (v === "" ? undefined : v), z.string().email().optional())),
      phone: z.string().optional(),
      address: z.string().optional(),
      city: z.string().optional(),
      country: z.string().optional(),
      paymentTerms: z.string().optional(),
      defaultCurrency: z.string().optional(),
      materials: z.string().optional(),
      bankAccount: z.string().max(40).optional(),
      leadTimeDays: z.number().int().min(0).max(365).optional(),
      isActive: z.enum(["active", "inactive"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      await db.update(suppliers).set(data).where(eq(suppliers.id, id));
      return { success: true };
    }),

  supplierDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { deleteOrDeactivate, LINKS } = await import("./delete-guard");
      return deleteOrDeactivate("suppliers", input.id, LINKS.supplier, "Добавувачот");
    }),

  // === PURCHASE ORDERS ===
  poList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), supplierId: z.number().optional(), search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: purchaseOrders.id, poNumber: purchaseOrders.poNumber,
          supplierId: purchaseOrders.supplierId, status: purchaseOrders.status,
          totalAmount: purchaseOrders.totalAmount, expectedDate: purchaseOrders.expectedDate,
          notes: purchaseOrders.notes, createdBy: purchaseOrders.createdBy,
          createdAt: purchaseOrders.createdAt, updatedAt: purchaseOrders.updatedAt,
          supplierName: suppliers.name,
        })
        .from(purchaseOrders)
        .leftJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .orderBy(desc(purchaseOrders.createdAt)).limit(listLimit(input as any));

      let filtered = result;
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.supplierId) filtered = filtered.filter((r: any) => r.supplierId === input.supplierId);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.poNumber.toLowerCase().includes(s) || r.supplierName?.toLowerCase().includes(s));
      }
      return filtered;
    }),

  poById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const po = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, input.id));
      if (!po[0]) return null;
      const items = await db
        .select({
          id: purchaseOrderItems.id, purchaseOrderId: purchaseOrderItems.purchaseOrderId,
          materialId: purchaseOrderItems.materialId, description: purchaseOrderItems.description,
          quantity: purchaseOrderItems.quantity, unitPrice: purchaseOrderItems.unitPrice,
          totalPrice: purchaseOrderItems.totalPrice, receivedQuantity: purchaseOrderItems.receivedQuantity,
          notes: purchaseOrderItems.notes,
          materialName: materials.name, materialCode: materials.code, materialUnit: materials.unit,
        })
        .from(purchaseOrderItems)
        .leftJoin(materials, eq(purchaseOrderItems.materialId, materials.id))
        .where(eq(purchaseOrderItems.purchaseOrderId, input.id));
      const sup = await db.select().from(suppliers).where(eq(suppliers.id, po[0].supplierId));
      return { ...po[0], items, supplier: sup[0] ?? null };
    }),

  // ═══════════ ПОТРЕБИ ЗА НАБАВКА ═══════════
  // Што недостига = резервирано од отворени налози + минимална залиха − тековна залиха
  procurementNeeds: publicQuery
    .input(z.object({ includeMinStock: z.boolean().default(true) }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const useMin = input?.includeMinStock ?? true;

      const mats = await db.select().from(materials).where(eq(materials.isActive, "active"));

      // Планиран материјал на налози што сè уште не се затворени
      const openMats = await db
        .select({
          materialId: workOrderMaterials.materialId,
          quantity: workOrderMaterials.quantity,
          isActual: workOrderMaterials.isActual,
          woStatus: workOrders.status,
          woNumber: workOrders.woNumber,
        })
        .from(workOrderMaterials)
        .leftJoin(workOrders, eq(workOrderMaterials.workOrderId, workOrders.id));

      const reserved = new Map<number, { qty: number; wos: Set<string> }>();
      for (const r of openMats as any[]) {
        const st = r.woStatus;
        if (st === "completed" || st === "cancelled") continue;
        if (r.isActual === "actual") continue; // веќе издадено, залихата е намалена
        const cur = reserved.get(r.materialId) ?? { qty: 0, wos: new Set<string>() };
        cur.qty += Number(r.quantity ?? 0) || 0;
        if (r.woNumber) cur.wos.add(r.woNumber);
        reserved.set(r.materialId, cur);
      }

      // Веќе нарачано, но сеуште не примено (отворени набавни нарачки)
      const openPO = await db
        .select({
          materialId: purchaseOrderItems.materialId,
          quantity: purchaseOrderItems.quantity,
          receivedQuantity: purchaseOrderItems.receivedQuantity,
          poStatus: purchaseOrders.status,
        })
        .from(purchaseOrderItems)
        .leftJoin(purchaseOrders, eq(purchaseOrderItems.purchaseOrderId, purchaseOrders.id));

      const incoming = new Map<number, number>();
      for (const r of openPO as any[]) {
        if (r.poStatus !== "sent" && r.poStatus !== "confirmed") continue;
        const remain = (Number(r.quantity) || 0) - (Number(r.receivedQuantity) || 0);
        if (remain <= 0) continue;
        incoming.set(r.materialId, (incoming.get(r.materialId) ?? 0) + remain);
      }

      // Нарачки без налог: потреба по нормативот (со подсклоповите), и најран датум на потреба
      const { orderBomDemand } = await import("./mfg-router");
      const fromOrders = await orderBomDemand();
      const needDates = new Map<number, string>();
      for (const r of (await getPool().query(`SELECT wm.material_id, MIN(COALESCE(w.planned_start, w.created_at))::date AS d FROM work_order_materials wm
          JOIN work_orders w ON w.id = wm.work_order_id WHERE wm.is_actual <> 'actual' AND w.status NOT IN ('completed','cancelled') GROUP BY 1`)).rows as any[])
        needDates.set(Number(r.material_id), new Date(r.d).toISOString().slice(0, 10));

      const rows = (mats as any[]).map((m) => {
        const stock = Number(m.currentStock ?? 0) || 0;
        const min = Number(m.minStock ?? 0) || 0;
        const res = reserved.get(m.id);
        const ord = fromOrders.get(m.id);
        const orderQty = ord?.qty ?? 0;
        const reservedQty = res?.qty ?? 0;
        const inc = Math.round((incoming.get(m.id) ?? 0) * 1000) / 1000;
        const need = reservedQty + orderQty + (useMin ? min : 0) - stock - inc;
        const dates = [needDates.get(m.id), ord?.date].filter(Boolean) as string[];
        const needDate = dates.length ? dates.sort()[0] : null;
        const price = Number(m.lastPurchasePrice ?? 0) || Number(m.avgCost ?? 0) || 0;
        return {
          id: m.id, code: m.code, name: m.name, unit: m.unit,
          currentStock: stock, minStock: min,
          reservedQty: Math.round(reservedQty * 1000) / 1000,
          orderQty: Math.round(orderQty * 1000) / 1000,
          orders: ord ? Array.from(ord.orders) : [],
          needDate,
          incoming: inc,
          workOrders: res ? Array.from(res.wos) : [],
          shortage: Math.round(Math.max(0, need) * 1000) / 1000,
          lastPrice: price,
          estCost: Math.round(Math.max(0, need) * price * 100) / 100,
          weightPerUnit: Number(m.weightPerUnit ?? 0) || 0,
          defaultSupplierId: m.defaultSupplierId ?? null,
        };
      }).filter((r) => r.shortage > 0);

      // Име на добавувачот
      const sups = await db.select().from(suppliers);
      const supMap = new Map((sups as any[]).map((x) => [x.id, x.name]));
      const leadMap = new Map((sups as any[]).map((x) => [x.id, Number(x.leadTimeDays ?? 0) || 7]));
      const today = mkToday();
      const withSup = rows.map((r) => {
        const lead = r.defaultSupplierId ? (leadMap.get(r.defaultSupplierId) ?? 7) : 7;
        // нарачај до = потребно на − рок на испорака (ако веќе поминало → денес, итно)
        const orderBy = r.needDate ? new Date(new Date(r.needDate + "T00:00:00Z").getTime() - lead * 86400000).toISOString().slice(0, 10) : null;
        return {
          ...r,
          supplierName: r.defaultSupplierId ? (supMap.get(r.defaultSupplierId) ?? null) : null,
          leadTimeDays: lead, orderBy, urgent: !!orderBy && orderBy <= today,
        };
      });

      withSup.sort((a, b) => b.estCost - a.estCost);

      return {
        rows: withSup,
        totals: {
          count: withSup.length,
          estCost: Math.round(withSup.reduce((a, r) => a + r.estCost, 0)),
          fromWorkOrders: withSup.filter((r) => r.reservedQty > 0).length,
          fromOrders: withSup.filter((r) => r.orderQty > 0).length,
          urgent: withSup.filter((r) => r.urgent).length,
          noSupplier: withSup.filter((r) => !r.defaultSupplierId).length,
        },
      };
    }),

  // Креира по една набавна нарачка за секој добавувач од избраните редови
  poCreateFromNeeds: publicQuery
    .input(z.object({
      items: z.array(z.object({
        materialId: z.number(),
        supplierId: z.number(),
        description: z.string(),
        quantity: z.string(),
        unitPrice: z.string(),
      })).min(1),
      expectedDate: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { getNextDocNumber } = await import("./counters-helper");

      const bySupplier = new Map<number, typeof input.items>();
      for (const it of input.items) {
        const list = bySupplier.get(it.supplierId) ?? [];
        list.push(it);
        bySupplier.set(it.supplierId, list);
      }

      const created: { id: number; poNumber: string; supplierId: number; lines: number }[] = [];
      for (const [supplierId, list] of bySupplier) {
        const poNumber = await getNextDocNumber("po");
        const res = await db.insert(purchaseOrders).values({
          poNumber, supplierId, status: "draft",
          expectedDate: input.expectedDate ? new Date(input.expectedDate) : null,
          notes: "Генерирано од предлог за набавка",
        } as any);
        const poId = Number(res[0].insertId);

        await db.insert(purchaseOrderItems).values(
          list.map((it) => ({
            purchaseOrderId: poId,
            materialId: it.materialId,
            description: it.description,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            totalPrice: ((Number(it.quantity) || 0) * (Number(it.unitPrice) || 0)).toFixed(2),
          })) as any
        );
        const total = list.reduce(
          (a, it) => a + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0), 0
        );
        await db.update(purchaseOrders)
          .set({ totalAmount: total.toFixed(2) })
          .where(eq(purchaseOrders.id, poId));

        created.push({ id: poId, poNumber, supplierId, lines: list.length });
      }
      return { success: true, created };
    }),

  poCreate: publicQuery
    .input(z.object({
      poNumber: z.string().min(1),
      supplierId: z.number(),
      status: z.enum(["draft", "sent", "confirmed", "partial", "received", "cancelled"]).default("draft"),
      expectedDate: z.string().optional(),
      notes: z.string().optional(),
      items: z.array(z.object({
        materialId: z.number(),
        description: z.string().min(1),
        quantity: z.string(),
        unitPrice: z.string(),
        totalPrice: z.string(),
        notes: z.string().optional(),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { items, ...poData } = input;
      if (poData.status === "partial" || poData.status === "received")
        throw new Error("Статусот „Примена“ се поставува сам со потврдена приемница по нарачката");
      const dup = await db.select({ id: purchaseOrders.id }).from(purchaseOrders).where(eq(purchaseOrders.poNumber, input.poNumber));
      if (dup[0]) throw new Error(`Бројот ${input.poNumber} веќе постои — земете го следниот предложен број`);
      const sup = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId));
      if (!sup[0]) throw new Error("Добавувачот не постои");
      const insertData: any = { ...poData };
      if (poData.expectedDate) insertData.expectedDate = new Date(poData.expectedDate);
      const result = await db.insert(purchaseOrders).values(insertData);
      const insertId = Number(result[0].insertId);
      // бројачот се поместува дури кога нарачката е навистина запишана (неуспешен обид не „троши“ број)
      {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("po", input.poNumber).catch(() => {});
      }
      if (items && items.length > 0) {
        await db.insert(purchaseOrderItems).values(items.map(item => ({ ...item, purchaseOrderId: insertId })));
        const total = items.reduce((sum, i) => sum + parseFloat(i.totalPrice), 0);
        await db.update(purchaseOrders).set({ totalAmount: total.toFixed(2) }).where(eq(purchaseOrders.id, insertId));
      }
      return { success: true, id: insertId };
    }),

  poUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      status: z.enum(["draft", "sent", "confirmed", "partial", "received", "cancelled"]).optional(),
      expectedDate: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      if (data.status) {
        const { getPool } = await import("./queries/connection");
        const cur = (await getPool().query(`SELECT status, po_number FROM purchase_orders WHERE id = $1`, [id])).rows[0];
        if (!cur) throw new Error("Нарачката за набавка не постои");
        const got = Number((await getPool().query(`SELECT COALESCE(SUM(received_quantity),0) AS r FROM purchase_order_items WHERE purchase_order_id = $1`, [id])).rows[0]?.r ?? 0) > 0.0005;
        if (data.status !== cur.status) {
          // „Делумно/Примена“ ги поставува потврдената приемница; рачно само затворање кога остатокот нема да дојде
          if (data.status === "partial") throw new Error("Статусот „Делумно примена“ се поставува сам со потврдена приемница");
          if (data.status === "received" && !got) throw new Error(`Нарачката ${cur.po_number} нема примена роба — потврдете приемница по неа (Приемници), па статусот се менува сам`);
          if (got && data.status !== "received")
            throw new Error(`По нарачката ${cur.po_number} веќе има примена роба — не може да се врати во „${({ draft: "Нацрт", sent: "Испратена", confirmed: "Потврдена", cancelled: "Откажана" } as Record<string, string>)[data.status] ?? data.status}“. Ако остатокот нема да дојде, затворете ја како „Примена“.`);
        }
      }
      // над прагот: прво одобрување од администратор
      const { assertPoApproved } = await import("./purch-router");
      await assertPoApproved(id, data.status);
      const updateData: any = { ...data };
      if (data.expectedDate) updateData.expectedDate = new Date(data.expectedDate);
      await db.update(purchaseOrders).set(updateData).where(eq(purchaseOrders.id, id));
      return { success: true };
    }),

  poDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { assertNoLinks } = await import("./delete-guard");
      await assertNoLinks("Нарачката за набавка", input.id, [
        { label: "приемници", sql: `SELECT 1 FROM receipts WHERE po_id = $1` },
        { label: "влезни фактури", sql: `SELECT 1 FROM incoming_invoices WHERE po_id = $1` },
        { label: "барања за понуда", sql: `SELECT 1 FROM rfqs WHERE po_id = $1` },
      ], "Откажете ја (статус „Откажана“) наместо да ја бришете.");
      await db.delete(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, input.id));
      await db.delete(purchaseOrders).where(eq(purchaseOrders.id, input.id));
      return { success: true };
    }),

  // === PO ITEMS ===
  // Ставки се додаваат/бришат само додека ништо не е примено; износот на нарачката се пресметува одново.
  poItemCreate: publicQuery
    .input(z.object({
      purchaseOrderId: z.number(),
      materialId: z.number(),
      description: z.string().min(1),
      quantity: z.string(),
      unitPrice: z.string(),
      totalPrice: z.string(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await assertPoEditable(input.purchaseOrderId);
      await db.insert(purchaseOrderItems).values(input);
      await recalcPoTotal(input.purchaseOrderId);
      return { success: true };
    }),

  poItemDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const it = (await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.id, input.id)))[0];
      if (!it) return { success: true };
      await assertPoEditable(Number(it.purchaseOrderId));
      await db.delete(purchaseOrderItems).where(eq(purchaseOrderItems.id, input.id));
      await recalcPoTotal(Number(it.purchaseOrderId));
      return { success: true };
    }),
  // Примањето оди само преку приемница (Приемници → по нарачка): таа ја зголемува залихата и ги пишува примените количини.
});
