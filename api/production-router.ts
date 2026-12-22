import { z } from "zod";
import { eq, desc } from "drizzle-orm";
import { fmtQty } from "@contracts/format";
// PostgreSQL compat
import { createRouter, publicQuery } from "./middleware";
import { listLimit } from "./list-limit";
import { getDb } from "./queries/connection";
import { workOrders, workOrderOperations, workOrderMaterials, orders, orderItems, deliveryNotes, documentItems, materials, warehouses, products, finishedGoodsStock , operationTimeLogs } from "@db/schema";
import { recalcWorkOrderCost } from "./wo-cost-helper";
import { logAudit } from "./audit-helper";
import { mkToday } from "./today";

export const productionRouter = createRouter({
  // === WORK ORDERS ===
  workOrderList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), priority: z.string().optional(), search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: workOrders.id, woNumber: workOrders.woNumber, orderId: workOrders.orderId,
          description: workOrders.description, status: workOrders.status, priority: workOrders.priority,
          plannedStart: workOrders.plannedStart, plannedEnd: workOrders.plannedEnd,
          actualStart: workOrders.actualStart, actualEnd: workOrders.actualEnd,
          assignedTo: workOrders.assignedTo, costAmount: workOrders.costAmount,
          notes: workOrders.notes, createdBy: workOrders.createdBy,
          createdAt: workOrders.createdAt, updatedAt: workOrders.updatedAt,
          orderNumber: orders.orderNumber,
        })
        .from(workOrders)
        .leftJoin(orders, eq(workOrders.orderId, orders.id))
        .orderBy(desc(workOrders.createdAt)).limit(listLimit(input as any));

      let filtered = result;
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.priority) filtered = filtered.filter((r: any) => r.priority === input.priority);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.woNumber.toLowerCase().includes(s) || r.description.toLowerCase().includes(s));
      }
      return filtered;
    }),

  workOrderById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const wo = await db.select().from(workOrders).where(eq(workOrders.id, input.id));
      let orderNumber: string | null = null;
      if (wo[0]?.orderId) {
        const { orders } = await import("@db/schema");
        const o = await db.select({ n: orders.orderNumber }).from(orders).where(eq(orders.id, wo[0].orderId));
        orderNumber = o[0]?.n ?? null;
      }
      if (!wo[0]) return null;
      const opsRaw = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, input.id)).orderBy(workOrderOperations.sequence);

      // Сесии од скенирање на подот.
      // Ако табелата уште не постои (не е пуштен /api/init-db), приказот
      // мора да продолжи да работи — само без сесии.
      let tLogs: any[] = [];
      try {
        tLogs = (await db
          .select()
          .from(operationTimeLogs)
          .where(eq(operationTimeLogs.workOrderId, input.id))) as any[];
      } catch (e) {
        console.warn("operation_time_logs недостапна — пушти /api/init-db", e);
      }
      const logsByOp = new Map<number, any[]>();
      for (const l of tLogs) {
        const arr = logsByOp.get(l.operationId) ?? [];
        arr.push(l);
        logsByOp.set(l.operationId, arr);
      }
      const ops = (opsRaw as any[]).map((o) => {
        const ls = logsByOp.get(o.id) ?? [];
        const open = ls.find((l) => !l.endedAt) ?? null;
        const loggedMinutes = ls
          .filter((l) => l.endedAt)
          .reduce((a, l) => a + (Number(l.minutes ?? 0) || 0), 0);
        return {
          ...o,
          openLog: open ? { id: open.id, operator: open.operator, startedAt: open.startedAt } : null,
          loggedMinutes: Math.round(loggedMinutes * 100) / 100,
          sessionCount: ls.filter((l) => l.endedAt).length,
          operators: Array.from(new Set(ls.map((l) => l.operator).filter(Boolean))),
          // Времето доаѓа од скенирање — рачното менување го газѝ
          timeFromScan: ls.length > 0,
        };
      });

      const mats = await db
        .select({
          id: workOrderMaterials.id, workOrderId: workOrderMaterials.workOrderId,
          materialId: workOrderMaterials.materialId, quantity: workOrderMaterials.quantity,
          unitCost: workOrderMaterials.unitCost, totalCost: workOrderMaterials.totalCost,
          isActual: workOrderMaterials.isActual, notes: workOrderMaterials.notes,
          materialName: materials.name, materialCode: materials.code, materialUnit: materials.unit,
          materialWeightPerUnit: materials.weightPerUnit,
        })
        .from(workOrderMaterials)
        .leftJoin(materials, eq(workOrderMaterials.materialId, materials.id))
        .where(eq(workOrderMaterials.workOrderId, input.id));
      const matsWithWeight = (mats as any[]).map((m) => ({
        ...m,
        // материјал во кг: тежината е самата количина; инаку количина × кг по единица
        weightKg:
          Math.round(
            (m.materialUnit === "kg" ? 1 : (Number(m.materialWeightPerUnit ?? 0) || 0)) * (Number(m.quantity ?? 0) || 0) * 1000
          ) / 1000,
      }));
      const plannedKg = matsWithWeight
        .filter((m) => m.isActual !== "actual")
        .reduce((a, m) => a + m.weightKg, 0);
      const actualKg = matsWithWeight
        .filter((m) => m.isActual === "actual")
        .reduce((a, m) => a + m.weightKg, 0);
      const allOps = ops as any[];
      const doneOps = allOps.filter((o) => o.status === "completed" || o.status === "skipped");
      const runningOps = allOps.filter((o) => o.openLog);
      const scanSummary = {
        totalOps: allOps.length,
        doneOps: doneOps.length,
        runningOps: runningOps.length,
        allDone: allOps.length > 0 && doneOps.length === allOps.length,
        totalLoggedMinutes: Math.round(allOps.reduce((a, o) => a + (o.loggedMinutes ?? 0), 0)),
        timeLogs: tLogs
          .slice()
          .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()),
      };

      return {
        ...wo[0], orderNumber, operations: ops, materials: matsWithWeight, scanSummary,
        weightSummary: {
          plannedKg: Math.round(plannedKg * 1000) / 1000,
          actualKg: Math.round(actualKg * 1000) / 1000,
          diffKg: Math.round((actualKg - plannedKg) * 1000) / 1000,
        },
      };
    }),

  workOrderCreate: publicQuery
    .input(z.object({
      woNumber: z.string().min(1),
      orderId: z.number().optional(),
      description: z.string().min(1),
      status: z.enum(["pending", "in_progress", "on_hold", "completed", "cancelled"]).default("pending"),
      priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
      plannedStart: z.string().optional(),
      plannedEnd: z.string().optional(),
      assignedTo: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("workOrder", input.woNumber).catch(() => {});
      }
      const db = getDb();
      const { orderId, ...rest } = input;
      const dup = await db.select({ id: workOrders.id }).from(workOrders).where(eq(workOrders.woNumber, input.woNumber));
      if (dup[0]) {
        const { peekNextDocNumber } = await import("./counters-helper");
        throw new Error(`Бројот ${input.woNumber} веќе постои — следниот слободен е ${await peekNextDocNumber("workOrder")}`);
      }
      const insertData: any = { ...rest, orderId: orderId ?? null };
      if (orderId) {
        const { orders } = await import("@db/schema");
        const ord: any = (await db.select().from(orders).where(eq(orders.id, orderId)))[0];
        if (!ord) throw new Error("Нарачката не постои");
        if (ord.quoteId) insertData.quotationId = ord.quoteId;
        // нарачката оди во производство
        if (["pending", "confirmed"].includes(ord.status)) await db.update(orders).set({ status: "in_production" }).where(eq(orders.id, orderId));
      }
      if (rest.plannedStart) insertData.plannedStart = new Date(rest.plannedStart);
      if (rest.plannedEnd) insertData.plannedEnd = new Date(rest.plannedEnd);
      const result = await db.insert(workOrders).values(insertData);
      const insertId = Number(result[0].insertId);
      await logAudit({ action: "CREATE", entityType: "work_order", entityId: insertId, description: `Креиран налог ${input.woNumber}` });
      // налог за нарачка: операциите од технолошката постапка на производите
      let opsAdded = 0;
      if (orderId) { const { applyRoutingToWorkOrder } = await import("./mfg-router"); opsAdded = (await applyRoutingToWorkOrder(insertId).catch(() => ({ added: 0 }))).added; }
      return { success: true, id: insertId, opsAdded };
    }),

  workOrderUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      woNumber: z.string().optional(),
      orderId: z.number().optional(),
      description: z.string().optional(),
      status: z.enum(["pending", "in_progress", "on_hold", "completed", "cancelled"]).optional(),
      priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
      plannedStart: z.string().optional(),
      plannedEnd: z.string().optional(),
      actualStart: z.string().optional(),
      actualEnd: z.string().optional(),
      assignedTo: z.string().optional(),
      notes: z.string().optional(),
      producedQty: z.string().optional(),
      producedUnit: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, producedQty, producedUnit, ...data } = input;
      const updateData: any = { ...data };
      if (data.plannedStart) updateData.plannedStart = new Date(data.plannedStart);
      if (data.plannedEnd) updateData.plannedEnd = new Date(data.plannedEnd);
      if (data.actualStart) updateData.actualStart = new Date(data.actualStart);
      if (data.actualEnd) updateData.actualEnd = new Date(data.actualEnd);

      if (data.status === "in_progress" && !data.actualStart) updateData.actualStart = new Date();
      if (data.status === "completed" && !data.actualEnd) updateData.actualEnd = new Date();

      // При премин во „Завршен" — автоматски влез во магацинот за готови производи (ГЛ-ПРОД)
      let finishedGoodsRegistered = false;
      if (data.status === "completed") {
        const existing = await db.select().from(workOrders).where(eq(workOrders.id, id));
        const wo = existing[0];
        if (wo && wo.status !== "completed") {
          // Дупликат-заштита: провери дали веќе има запис за овој налог
          const already = await db.select().from(finishedGoodsStock).where(eq(finishedGoodsStock.workOrderId, id));
          if (already.length === 0) {
            // Најди го магацинот за готови производи
            const allWh = await db.select().from(warehouses);
            let fgWh = allWh.find((w: any) => w.code === "GL-PROD") || allWh.find((w: any) => w.type === "finished_goods");
            if (!fgWh) {
              const created = await db.insert(warehouses).values({
                code: "GL-PROD", name: "Главен Магацин - Производи", type: "finished_goods", isActive: "active",
              } as any);
              const newId = Number(created[0].insertId);
              const re = await db.select().from(warehouses).where(eq(warehouses.id, newId));
              fgWh = re[0];
            }

            // Прво: ако нарачката има ставка врзана со каталошки производ — користи го него
            let productId: number | null = null;
            if (wo.orderId) {
              const oItems = await db.select().from(orderItems).where(eq(orderItems.orderId, wo.orderId));
              const withProduct = oItems.filter((oi: any) => oi.productId);
              if (withProduct.length === 1) productId = Number(withProduct[0].productId);
            }
            // Инаку: најди или создај производ поврзан со налогот
            if (!productId) {
              const prodCode = `ПРО-${wo.woNumber}`.slice(0, 100);
              const existingProd = await db.select().from(products).where(eq(products.code, prodCode));
              if (existingProd[0]) {
                productId = existingProd[0].id;
              } else {
                const insertedProd = await db.insert(products).values({
                  name: (wo.description || `Производ од налог ${wo.woNumber}`).slice(0, 255),
                  code: prodCode,
                  category: "производство",
                  unit: producedUnit || "ком",
                  basis: "piece",
                  isActive: "active",
                } as any);
                productId = Number(insertedProd[0].insertId);
              }
            }

            // Автоматска препресметка на цената пред да се пресмета трошок по единица
            const freshCost = await recalcWorkOrderCost(id).catch(() => String(wo.costAmount ?? "0"));
            const qty = parseFloat(producedQty || "1") || 1;
            const cost = parseFloat(String(freshCost || "0")) || 0;
            const unitCost = qty > 0 && cost > 0 ? (cost / qty).toFixed(2) : "0";

            await db.insert(finishedGoodsStock).values({
              productId,
              warehouseId: fgWh!.id,
              workOrderId: id,
              quantity: qty.toFixed(3),
              unitCost,
              notes: `Произведено по налог ${wo.woNumber}`,
            } as any);
            finishedGoodsRegistered = true;
            await logAudit({ action: "CREATE", entityType: "finished_goods", entityId: id, description: `Заведени ${qty} ${producedUnit || "ком"} готов производ во ГЛ-ПРОД од налог ${wo.woNumber}` });
          }
          // Нарачката е спремна за испорака
          if (wo.orderId) {
            const { getPool } = await import("./queries/connection");
            await getPool().query(`UPDATE orders SET status = 'ready', updated_at = now() WHERE id = $1 AND status IN ('pending', 'confirmed', 'in_production')`, [wo.orderId]);
          }
        }
      }

      await db.update(workOrders).set(updateData).where(eq(workOrders.id, id));
      return { success: true, finishedGoodsRegistered };
    }),

  workOrderDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { assertNoLinks } = await import("./delete-guard");
      await assertNoLinks("Работниот налог", input.id, [
        { label: "заведени готови производи", sql: `SELECT 1 FROM finished_goods_stock WHERE work_order_id = $1` },
        { label: "издаден материјал од магацин", sql: `SELECT 1 FROM inventory_transactions WHERE source_doc_type = 'work_order' AND source_doc_id = $1` },
        { label: "фактури", sql: `SELECT 1 FROM invoices WHERE work_order_id = $1 AND status <> 'cancelled'` },
        { label: "евидентирано работно време", sql: `SELECT 1 FROM operation_time_logs WHERE work_order_id = $1` },
        { label: "контроли на квалитет", sql: `SELECT 1 FROM inspection_records WHERE work_order_id = $1` },
        { label: "остатоци од лим", sql: `SELECT 1 FROM material_remnants WHERE work_order_id = $1` },
      ], "Откажете го налогот (статус „Откажан“) наместо да го бришете.");
      await db.delete(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, input.id));
      await db.delete(workOrderOperations).where(eq(workOrderOperations.workOrderId, input.id));
      await db.delete(workOrders).where(eq(workOrders.id, input.id));
      return { success: true };
    }),

  // === WORK ORDER MATERIALS ===
  woMaterialCreate: publicQuery
    .input(z.object({
      workOrderId: z.number(),
      materialId: z.number(),
      quantity: z.string(),
      unitCost: z.string().default("0"),
      totalCost: z.string().default("0"),
      isActual: z.enum(["planned", "actual"]).default("planned"),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(workOrderMaterials).values(input as any);
      await recalcWorkOrderCost(input.workOrderId).catch(() => {});
      return { success: true };
    }),

  woMaterialDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const wm = await db.select().from(workOrderMaterials).where(eq(workOrderMaterials.id, input.id));
      // издаден материјал е веќе одземен од магацинот и книжен — бришењето на редот би го изгубило тој трошок
      if (wm[0]?.isActual === "actual") throw new Error("Материјалот е веќе издаден од магацин и е дел од трошокот на налогот — не се брише од налогот.");
      await db.delete(workOrderMaterials).where(eq(workOrderMaterials.id, input.id));
      if (wm[0]) await recalcWorkOrderCost(wm[0].workOrderId).catch(() => {});
      return { success: true };
    }),

  // === WORK ORDER OPERATIONS ===
  operationCreate: publicQuery
    .input(z.object({
      workOrderId: z.number(),
      operation: z.enum([
        "cutting_laser", "cutting_plasma", "bending",
        "welding_mig", "welding_tig", "grinding",
        "drilling", "painting", "assembly",
        "quality_control", "packaging",
      ]),
      sequence: z.number(),
      description: z.string().optional(),
      estimatedTime: z.string().optional(),
      estimatedQty: z.string().optional(),
      qtyUnit: z.string().optional(),
      costRate: z.string().default("0"),
      operator: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(workOrderOperations).values({ status: "pending", ...(input as any) });
      await recalcWorkOrderCost(input.workOrderId).catch(() => {});
      return { success: true };
    }),

  operationUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      operation: z.enum([
        "cutting_laser", "cutting_plasma", "bending",
        "welding_mig", "welding_tig", "grinding",
        "drilling", "painting", "assembly",
        "quality_control", "packaging",
      ]).optional(),
      sequence: z.number().optional(),
      description: z.string().optional(),
      estimatedTime: z.string().optional(),
      actualTime: z.string().optional(),
      estimatedQty: z.string().optional(),
      actualQty: z.string().optional(),
      qtyUnit: z.string().optional(),
      status: z.enum(["pending", "in_progress", "completed", "skipped"]).optional(),
      operator: z.string().optional(),
      costRate: z.string().optional(),
      costAmount: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      await db.update(workOrderOperations).set(data).where(eq(workOrderOperations.id, id));
      const op = await db.select().from(workOrderOperations).where(eq(workOrderOperations.id, id));
      if (op[0]) await recalcWorkOrderCost(op[0].workOrderId).catch(() => {});
      return { success: true };
    }),

  // ═══════════ РАБОТА НА ПОДОТ (скенирање) ═══════════
  woScanById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const wo = await db.select().from(workOrders).where(eq(workOrders.id, input.id));
      if (wo.length === 0) return null;

      const ops = await db
        .select()
        .from(workOrderOperations)
        .where(eq(workOrderOperations.workOrderId, input.id))
        .orderBy(workOrderOperations.sequence);

      let logs: any[] = [];
      try {
        logs = (await db
          .select()
          .from(operationTimeLogs)
          .where(eq(operationTimeLogs.workOrderId, input.id))) as any[];
      } catch (e) {
        console.warn("operation_time_logs недостапна — пушти /api/init-db", e);
      }

      const byOp = new Map<number, any[]>();
      for (const l of logs) {
        const arr = byOp.get(l.operationId) ?? [];
        arr.push(l);
        byOp.set(l.operationId, arr);
      }

      const opsOut = (ops as any[]).map((o) => {
        const ls = byOp.get(o.id) ?? [];
        const open = ls.find((l) => !l.endedAt) ?? null;
        const doneMinutes = ls
          .filter((l) => l.endedAt)
          .reduce((a, l) => a + (Number(l.minutes ?? 0) || 0), 0);
        return {
          ...o,
          openLog: open
            ? { id: open.id, operator: open.operator, startedAt: open.startedAt }
            : null,
          loggedMinutes: Math.round(doneMinutes * 100) / 100,
          operators: Array.from(new Set(ls.map((l) => l.operator).filter(Boolean))),
        };
      });

      // Материјали на налогот (за издавање од телефон)
      const mats = await db
        .select({
          id: workOrderMaterials.id, materialId: workOrderMaterials.materialId, quantity: workOrderMaterials.quantity,
          isActual: workOrderMaterials.isActual, name: materials.name, code: materials.code, unit: materials.unit,
        })
        .from(workOrderMaterials)
        .leftJoin(materials, eq(workOrderMaterials.materialId, materials.id))
        .where(eq(workOrderMaterials.workOrderId, input.id));

      return { ...(wo[0] as any), operations: opsOut, materials: mats };
    }),

  opClockIn: publicQuery
    .input(z.object({ operationId: z.number(), operator: z.string().optional() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const ops = await db
        .select()
        .from(workOrderOperations)
        .where(eq(workOrderOperations.id, input.operationId));
      if (ops.length === 0) throw new Error("Операцијата не постои");
      const op: any = ops[0];

      // Ако веќе тече сесија за истиот работник — не отворај втора
      const existing = await db
        .select()
        .from(operationTimeLogs)
        .where(eq(operationTimeLogs.operationId, input.operationId));
      const open = (existing as any[]).find((l) => !l.endedAt);
      if (open) return { success: true, alreadyRunning: true, logId: open.id };

      const res = await db.insert(operationTimeLogs).values({
        operationId: input.operationId,
        workOrderId: op.workOrderId,
        operator: input.operator ?? null,
        startedAt: new Date(),
      } as any).returning();

      const patch: any = { status: "in_progress" };
      if (input.operator) patch.operator = input.operator;
      await db.update(workOrderOperations).set(patch).where(eq(workOrderOperations.id, input.operationId));

      // Работниот налог тргнува со првата скенирана операција
      const wos = await db.select().from(workOrders).where(eq(workOrders.id, op.workOrderId));
      const wo: any = wos[0];
      if (wo && (wo.status === "pending" || !wo.actualStart)) {
        await db.update(workOrders).set({
          status: wo.status === "pending" ? "in_progress" : wo.status,
          actualStart: wo.actualStart ?? mkToday(),
          updatedAt: new Date(),
        } as any).where(eq(workOrders.id, op.workOrderId));
      }

      return { success: true, alreadyRunning: false, logId: res[0]?.id };
    }),

  opClockOut: publicQuery
    .input(z.object({
      operationId: z.number(),
      finish: z.boolean().default(false),
      note: z.string().optional(),
      actualQty: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const logs = await db
        .select()
        .from(operationTimeLogs)
        .where(eq(operationTimeLogs.operationId, input.operationId));

      const open = (logs as any[]).find((l) => !l.endedAt);
      const now = new Date();
      let sessionMinutes = 0;

      if (open) {
        const started = new Date(open.startedAt);
        sessionMinutes = Math.max(0, (now.getTime() - started.getTime()) / 60000);
        await db.update(operationTimeLogs).set({
          endedAt: now,
          minutes: sessionMinutes.toFixed(2),
          note: input.note ?? null,
        } as any).where(eq(operationTimeLogs.id, open.id));
      }

      // Вкупно време = сите затворени сесии
      const fresh = await db
        .select()
        .from(operationTimeLogs)
        .where(eq(operationTimeLogs.operationId, input.operationId));
      const totalMinutes = (fresh as any[])
        .filter((l) => l.endedAt)
        .reduce((a, l) => a + (Number(l.minutes ?? 0) || 0), 0);
      const hours = totalMinutes / 60;

      const patch: any = { actualTime: hours.toFixed(2) };
      if (input.finish) patch.status = "completed";
      if (input.actualQty) patch.actualQty = input.actualQty;
      await db.update(workOrderOperations).set(patch).where(eq(workOrderOperations.id, input.operationId));

      const ops = await db
        .select()
        .from(workOrderOperations)
        .where(eq(workOrderOperations.id, input.operationId));
      const op: any = ops[0];
      if (op) await recalcWorkOrderCost(op.workOrderId).catch(() => {});

      // Дали налогот е спремен за затворање?
      let allDone = false;
      let woNumber: string | null = null;
      let woStatus: string | null = null;
      if (op) {
        const siblings = await db
          .select()
          .from(workOrderOperations)
          .where(eq(workOrderOperations.workOrderId, op.workOrderId));
        const list = siblings as any[];
        allDone = list.length > 0 && list.every((o) => o.status === "completed" || o.status === "skipped");
        const w = await db.select().from(workOrders).where(eq(workOrders.id, op.workOrderId));
        woNumber = (w[0] as any)?.woNumber ?? null;
        woStatus = (w[0] as any)?.status ?? null;
      }

      return {
        success: true,
        sessionMinutes: Math.round(sessionMinutes),
        totalMinutes: Math.round(totalMinutes),
        hours: Math.round(hours * 100) / 100,
        workOrderId: op?.workOrderId ?? null,
        allOperationsDone: allDone,
        workOrderNumber: woNumber,
        workOrderStatus: woStatus,
      };
    }),

  // ═══════════ ЗАТВОРАЊЕ НА ОТВОРЕНИ СЕСИИ ═══════════
  // Се вика пред затворање на налог, за да не висат почнати операции.
  // Самото затворање оди преку workOrderUpdate — иста патека како од канцеларија,
  // за да не се дуплира логиката за ГЛ-ПРОД.
  closeOpenSessions: publicQuery
    .input(z.object({ workOrderId: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const logs = await db
        .select()
        .from(operationTimeLogs)
        .where(eq(operationTimeLogs.workOrderId, input.workOrderId));

      const now = new Date();
      const open = (logs as any[]).filter((l) => !l.endedAt);
      const touched = new Set<number>();

      for (const l of open) {
        const mins = Math.max(0, (now.getTime() - new Date(l.startedAt).getTime()) / 60000);
        await db.update(operationTimeLogs)
          .set({ endedAt: now, minutes: mins.toFixed(2) } as any)
          .where(eq(operationTimeLogs.id, l.id));
        touched.add(l.operationId);
      }

      // Препиши го вкупното време на засегнатите операции
      for (const opId of touched) {
        const fresh = await db
          .select()
          .from(operationTimeLogs)
          .where(eq(operationTimeLogs.operationId, opId));
        const totalMin = (fresh as any[])
          .filter((l) => l.endedAt)
          .reduce((a, l) => a + (Number(l.minutes ?? 0) || 0), 0);
        await db.update(workOrderOperations)
          .set({ actualTime: (totalMin / 60).toFixed(2) } as any)
          .where(eq(workOrderOperations.id, opId));
      }

      if (touched.size > 0) await recalcWorkOrderCost(input.workOrderId).catch(() => {});
      return { success: true, closed: open.length };
    }),

  opTimeLogs: publicQuery
    .input(z.object({ workOrderId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return await db
        .select()
        .from(operationTimeLogs)
        .where(eq(operationTimeLogs.workOrderId, input.workOrderId))
        .orderBy(desc(operationTimeLogs.startedAt));
    }),

  operationDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const op = await db.select().from(workOrderOperations).where(eq(workOrderOperations.id, input.id));
      // операција со евидентирано време е дел од трошокот и платите — не се брише
      const { assertNoLinks } = await import("./delete-guard");
      await assertNoLinks("Операцијата", input.id, [
        { label: "евидентирано работно време", sql: `SELECT 1 FROM operation_time_logs WHERE operation_id = $1` },
      ], "Означете ја како прескокната или завршена наместо да ја бришете.");
      await db.delete(workOrderOperations).where(eq(workOrderOperations.id, input.id));
      if (op[0]) await recalcWorkOrderCost(op[0].workOrderId).catch(() => {});
      return { success: true };
    }),

  // === UPDATE WO COST ===

  // Точка 6: синџир нарачка → работен налог
  orderFromChain: publicQuery
    .input(z.object({ orderId: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { orders } = await import("@db/schema");
      const ord = await db.select().from(orders).where(eq(orders.id, input.orderId));
      if (!ord[0]) throw new Error("Нарачката не постои");
      if (ord[0].status !== "confirmed") throw new Error("Налог се креира само од ПОТВРДЕНА нарачка — прво потврди ја нарачката");
      const existing = await db.select().from(workOrders).where(eq(workOrders.orderId, input.orderId));
      if (existing.length > 0) throw new Error(`За оваа нарачка веќе постои налог ${existing[0].woNumber}`);
      const { getNextDocNumber } = await import("./counters-helper");
      const woNumber = await getNextDocNumber("workOrder");
      await db.insert(workOrders).values({
        woNumber,
        orderId: input.orderId,
        description: `Налог за нарачка ${ord[0].orderNumber}`,
        status: "pending",
        priority: ord[0].priority ?? "normal",
      });
      await db.update(orders).set({ status: "in_production" }).where(eq(orders.id, input.orderId));
      return { success: true, woNumber };
    }),

  // Точка 6: синџир работен налог → фактура (ставка од описот и трошокот)
  // Синџир: завршен налог → испратница со готовиот производ
  workOrderToDeliveryNote: publicQuery
    .input(z.object({ workOrderId: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const woRes = await db.select().from(workOrders).where(eq(workOrders.id, input.workOrderId));
      const wo = woRes[0];
      if (!wo) throw new Error("Налогот не постои");
      if (wo.status !== "completed") throw new Error("Испратница се креира само од ЗАВРШЕН налог — прво заврши го");
      if (!wo.orderId) throw new Error("Налогот нема поврзана нарачка — не знам кој е клиентот. Креирај ја испратницата рачно од Фактури и документи → Испратници");

      const ordRes = await db.select().from(orders).where(eq(orders.id, wo.orderId));
      if (!ordRes[0]) throw new Error("Нарачката на налогот не постои");
      const customerId = ordRes[0].customerId;

      // Готовите производи произведени по овој налог, со преостаната залиха
      const fgRows = (await db.select().from(finishedGoodsStock).where(eq(finishedGoodsStock.workOrderId, input.workOrderId)))
        .filter((f: any) => (parseFloat(String(f.quantity ?? "0")) || 0) > 0);
      if (fgRows.length === 0) throw new Error("Нема залиха на готов производ од овој налог — или не е заведена, или веќе е испорачана");

      // Тежината на готовиот производ = потрошениот материјал на овој налог.
      // Ако има реално потрошено — тоа е вистината; инаку планираното.
      const woMats = await db
        .select({
          quantity: workOrderMaterials.quantity,
          isActual: workOrderMaterials.isActual,
          weightPerUnit: materials.weightPerUnit,
        })
        .from(workOrderMaterials)
        .leftJoin(materials, eq(workOrderMaterials.materialId, materials.id))
        .where(eq(workOrderMaterials.workOrderId, input.workOrderId));

      const kgOf = (rows: any[]) =>
        rows.reduce(
          (a, m) => a + (Number(m.weightPerUnit ?? 0) || 0) * (Number(m.quantity ?? 0) || 0),
          0
        );
      const actualRows = woMats.filter((m: any) => m.isActual === "actual");
      const totalMaterialKg = actualRows.length > 0 ? kgOf(actualRows) : kgOf(woMats as any[]);
      const totalProducedQty = fgRows.reduce(
        (a: any, f: any) => a + (parseFloat(String(f.quantity ?? "0")) || 0),
        0
      );
      // Тежина по едно парче готов производ
      const kgPerPiece = totalProducedQty > 0 ? totalMaterialKg / totalProducedQty : 0;

      // Која ставка од нарачката ја испорачува налогот:
      //  • производ што е во нарачката → таа ставка, најмногу колку што останува (вишокот останува на залиха);
      //  • производот „од налогот“ (налог за цела нарачка, 1 ком) → ставките од нарачката без производ, со нивниот опис,
      //    количина, единица и цена — производот од налогот само излегува од залиха (и се враќа ако испратницата се откаже).
      const { getPool } = await import("./queries/connection");
      const { remainingToDeliver, applyDeliveryToOrderItem } = await import("./fg-stock-helper");
      const { refreshOrderDeliveryStatus } = await import("./sales-stock");
      const { orderPricing } = await import("./invoice-flow");
      const pricing = await orderPricing(Number(wo.orderId));
      const oItems = (await getPool().query(`SELECT id, description, product_id, quantity, COALESCE(delivered_qty,0) AS delivered_qty, unit_price
        FROM order_items WHERE order_id = $1 ORDER BY id`, [wo.orderId])).rows
        .map((r: any) => ({ id: Number(r.id), description: String(r.description), productId: r.product_id ? Number(r.product_id) : null,
          unitPrice: Number(r.unit_price) || 0, rem: remainingToDeliver(Number(r.quantity), Number(r.delivered_qty)),
          unit: pricing.lines.find((l) => l.orderItemId === Number(r.id))?.unit ?? "ком" }));
      type Line = { description: string; qty: number; unit: string; price: number; productId: number | null; oi: (typeof oItems)[number] | null; kg: number };
      const lines: Line[] = [];
      const fgTake: { id: number; productId: number; qty: number }[] = [];
      const jobFg: any[] = [];
      for (const fg of fgRows) {
        const have = parseFloat(String(fg.quantity)) || 0;
        const onOrder = oItems.filter((o) => o.productId === Number(fg.productId));
        if (!onOrder.length) { jobFg.push(fg); continue; }
        const oi = onOrder.find((o) => o.rem > 0.0005);
        if (!oi) continue; // производот од нарачката е веќе целосно испорачан
        const qty = Math.min(have, oi.rem);
        oi.rem -= qty;
        const prod = (await db.select().from(products).where(eq(products.id, fg.productId)))[0];
        lines.push({ description: prod?.name ?? oi.description, qty, unit: prod?.unit ?? "ком", price: oi.unitPrice, productId: Number(fg.productId), oi, kg: kgPerPiece * qty });
        fgTake.push({ id: Number(fg.id), productId: Number(fg.productId), qty });
      }
      let jobAsOrder = false;
      if (jobFg.length) {
        const plain = oItems.filter((o) => !o.productId && o.rem > 0.0005);
        const otherOpenWo = (await getPool().query(`SELECT 1 FROM work_orders WHERE order_id = $1 AND id <> $2 AND status NOT IN ('completed','cancelled') LIMIT 1`,
          [wo.orderId, wo.id])).rows.length > 0;
        const jobKg = jobFg.reduce((a: number, f: any) => a + kgPerPiece * (parseFloat(String(f.quantity)) || 0), 0);
        let shipJob = true;
        if (plain.length && !otherOpenWo) {
          jobAsOrder = true;
          for (const oi of plain) {
            // тежината е од целиот налог: точна е само кога има една ставка (инаку стои во забелешката)
            lines.push({ description: oi.description, qty: oi.rem, unit: oi.unit, price: oi.unitPrice, productId: null, oi, kg: plain.length === 1 ? jobKg : 0 });
            oi.rem = 0;
          }
        } else if (!oItems.length || oItems.some((o) => o.rem > 0.0005)) {
          // повеќе отворени налози за нарачката (не се знае кој дел го прави овој) или ставки со други производи:
          // производот од налогот како ставка, без цена — фактурата се прави од налогот
          for (const fg of jobFg) {
            const prod = (await db.select().from(products).where(eq(products.id, fg.productId)))[0];
            const have = parseFloat(String(fg.quantity)) || 0;
            lines.push({ description: prod?.name ?? `Производ #${fg.productId}`, qty: have, unit: prod?.unit ?? "ком", price: 0, productId: Number(fg.productId), oi: null, kg: kgPerPiece * have });
          }
        } else shipJob = false; // нарачката е веќе испорачана — производот останува на залиха
        if (shipJob) for (const fg of jobFg) fgTake.push({ id: Number(fg.id), productId: Number(fg.productId), qty: parseFloat(String(fg.quantity)) || 0 });
      }
      if (!lines.length) throw new Error("Нарачката е веќе целосно испорачана — нема што да се испрати од овој налог");

      const { getNextDocNumber, bumpDocCounter } = await import("./counters-helper");
      const dnNumber = await getNextDocNumber("deliveryNote");
      await bumpDocCounter("deliveryNote", dnNumber).catch(() => {});

      const dnRes = await db.insert(deliveryNotes).values({
        dnNumber, customerId, orderId: wo.orderId,
        status: "issued", issueDate: new Date(mkToday()),
        totalItems: lines.length,
        notes: totalMaterialKg > 0
          ? `Од работен налог ${wo.woNumber} · вкупна тежина ${fmtQty(totalMaterialKg, 1)} кг`
          : `Од работен налог ${wo.woNumber}`,
      } as any);
      const dnId = Number(dnRes[0].insertId);

      // Ставки (со цената и ставката од нарачката, за фактурата) + испорачано по нарачка
      for (const l of lines) {
        await db.insert(documentItems).values({
          documentId: dnId, documentType: "delivery_note",
          description: l.description, quantity: l.qty.toFixed(3), unit: l.unit,
          unitPrice: l.price.toFixed(2), totalPrice: (l.price * l.qty).toFixed(2), vatRate: "0",
          productId: l.productId, itemType: l.productId ? "product" : "manual", orderItemId: l.oi?.id ?? null,
          weightKg: l.kg.toFixed(3),
        } as any);
        if (l.oi) await applyDeliveryToOrderItem(l.oi.id, l.qty);
      }
      // излез од залихата на налогот; производот од налогот што не е ставка на испратницата се памети за враќање
      const hidden: { fgId: number; productId: number; qty: number }[] = [];
      for (const t of fgTake) {
        if (!(t.qty > 0.0005)) continue;
        await getPool().query(`UPDATE finished_goods_stock SET quantity = GREATEST(0, quantity - $2), updated_at = now() WHERE id = $1`, [t.id, t.qty.toFixed(3)]);
        if (jobAsOrder && !lines.some((l) => l.productId === t.productId)) hidden.push({ fgId: t.id, productId: t.productId, qty: t.qty });
      }
      if (hidden.length) await getPool().query(`UPDATE delivery_notes SET fg_moves = $2::jsonb WHERE id = $1`, [dnId, JSON.stringify(hidden)]);
      await refreshOrderDeliveryStatus(wo.orderId);
      // налог за цела нарачка без поврзани ставки (повеќе ставки, еден производ од налогот): кога нема отворени налози → испорачана
      if (lines.every((x) => !x.oi)) {
        const openWo = (await getPool().query(`SELECT 1 FROM work_orders WHERE order_id = $1 AND status NOT IN ('completed','cancelled') LIMIT 1`, [wo.orderId])).rows.length;
        if (!openWo) await getPool().query(`UPDATE orders SET status = 'delivered', updated_at = now() WHERE id = $1 AND status <> 'cancelled'`, [wo.orderId]);
      }
      await logAudit({ action: "CREATE", entityType: "delivery_note", entityId: dnId, description: `Креирана испратница ${dnNumber} од налог ${wo.woNumber}` }).catch(() => {});
      return { success: true, id: dnId, dnNumber };
    }),

  workOrderToInvoice: publicQuery
    .input(z.object({ workOrderId: z.number(), marginPercent: z.number().default(30) }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { orders, invoices, documentItems } = await import("@db/schema");
      const wo = await db.select().from(workOrders).where(eq(workOrders.id, input.workOrderId));
      if (!wo[0]) throw new Error("Налогот не постои");
      let customerId: number | null = null;
      if (wo[0].orderId) {
        const ord = await db.select().from(orders).where(eq(orders.id, wo[0].orderId));
        customerId = ord[0]?.customerId ?? null;
      }
      if (!customerId) throw new Error("Налогот нема поврзана нарачка со клиент — креирај фактура рачно");
      const existing = await db.select().from(invoices).where(eq(invoices.workOrderId, input.workOrderId));
      const prev = existing.find((i: any) => i.invoiceType === "standard" && i.status !== "cancelled");
      if (prev) throw new Error(`За овој налог веќе постои фактура ${prev.invoiceNumber}`);
      // и за нарачката (на пр. фактура од про-фактура или од друг налог) — втора фактура би ја наплатила нарачката двапати
      const { getPool } = await import("./queries/connection");
      const byOrder = (await getPool().query(`SELECT invoice_number FROM invoices WHERE invoice_type = 'standard' AND status <> 'cancelled' AND order_id = $1 LIMIT 1`, [wo[0].orderId])).rows[0];
      if (byOrder) throw new Error(`За нарачката веќе постои фактура ${byOrder.invoice_number} — втора фактура би ја наплатила двапати`);

      // Цените се од нарачката (договорената цена од понудата), со единица мера и ДДВ по ставка; ако нема цени -- трошок + маржа
      const { orderPricing, totalsOf, reserveDraftId, mkToday, dueDateFor } = await import("./invoice-flow");
      const pricing = await orderPricing(wo[0].orderId!);
      const priced = pricing.lines.filter((l) => l.totalPrice > 0);
      const lines = priced.length > 0
        ? priced.map((l) => ({ description: l.description, quantity: String(l.quantity || 1), unit: l.unit, unitPrice: String(l.unitPrice), totalPrice: String(l.totalPrice), vatRate: l.vatRate }))
        : (() => {
            const cost = Number(wo[0].costAmount ?? 0);
            const price = Math.round(cost * (1 + input.marginPercent / 100) * 100) / 100;
            return [{ description: wo[0].description ?? `Работен налог ${wo[0].woNumber}`, quantity: "1", unit: "ком", unitPrice: String(price), totalPrice: String(price), vatRate: pricing.vatRate }];
          })();
      const t = totalsOf(lines.map((l) => ({ totalPrice: Number(l.totalPrice), vatRate: l.vatRate })));
      if (!(t.subtotal > 0)) throw new Error("Налогот нема цена (ни во нарачката, ни пресметан трошок) — креирај фактура рачно");
      // Валута од понудата (извоз во EUR); нацрт без број — бројот се доделува при „Издади“; датум во Скопје, рок по условите на клиентот
      const today = mkToday();
      const { assertOpen } = await import("./period-lock");
      await assertOpen(today, "Фактура");
      const draft = await reserveDraftId();
      const res = await db.insert(invoices).values({
        id: draft.id, invoiceNumber: draft.number, customerId, orderId: wo[0].orderId, workOrderId: input.workOrderId, quotationId: pricing.quotationId,
        invoiceType: "standard",
        issueDate: today, dueDate: await dueDateFor(customerId, today), status: "draft",
        subtotal: t.subtotal.toFixed(2), vatRate: t.vatRate.toFixed(2), vatAmount: t.vat.toFixed(2),
        totalAmount: t.total.toFixed(2), currency: priced.length > 0 ? pricing.currency : "MKD",
      } as any);
      const invId = Number((res as any)[0]?.insertId ?? draft.id);
      await db.insert(documentItems).values(lines.map((l: any) => ({
        documentId: invId, documentType: "invoice", ...l, vatRate: Number(l.vatRate).toFixed(2), itemType: "manual",
      })) as any);
      return { success: true, invoiceNumber: draft.number, id: invId };
    }),

  workOrderUpdateCost: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const ops = await db.select().from(workOrderOperations).where(eq(workOrderOperations.workOrderId, input.id));
      const mats = await db.select().from(workOrderMaterials).where(eq(workOrderMaterials.workOrderId, input.id));

      const opCost = ops.reduce((s: any, o: any) => s + parseFloat(o.costAmount ?? "0"), 0);
      const matCost = mats.reduce((s: any, m: any) => s + parseFloat(m.totalCost ?? "0"), 0);
      const totalCost = opCost + matCost;

      await db.update(workOrders).set({ costAmount: totalCost.toFixed(2) }).where(eq(workOrders.id, input.id));
      return { success: true, totalCost: totalCost.toFixed(2) };
    }),

  // === STATS ===
  productionStats: publicQuery.query(async () => {
    const db = getDb();
    const allWO = await db.select().from(workOrders);
    const total = allWO.length;
    const pending = allWO.filter((w: any) => w.status === "pending").length;
    const inProgress = allWO.filter((w: any) => w.status === "in_progress").length;
    const completed = allWO.filter((w: any) => w.status === "completed").length;
    const onHold = allWO.filter((w: any) => w.status === "on_hold").length;
    const totalCost = allWO.reduce((s: any, w: any) => s + parseFloat(w.costAmount ?? "0"), 0);
    return { total, pending, inProgress, completed, onHold, totalCost: totalCost.toFixed(2) };
  }),
});
