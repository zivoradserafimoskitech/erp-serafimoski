import { z } from "zod";
import { eq, desc, sql } from "drizzle-orm";
// PostgreSQL compat
import { createRouter, publicQuery } from "./middleware";
import { listLimit } from "./list-limit";
import { getDb, getPool } from "./queries/connection";
import { DEFAULT_CUT_TABLE } from "@contracts/dxf";
import {
  quotations, quotationItems,
  services, products, productComponents, materials,
  customers, orders, orderItems,
} from "@db/schema";
import { logAudit } from "./audit-helper";
import { closeSettledTasks, syncDealFromQuoteSafe } from "./deal-sync";

// Поставки за калкулација на сечење од DXF (табела брзини по дебелина, маржа, додатоци)
const dxfSettingsSchema = z.object({
  table: z.array(z.object({ t: z.number().positive(), speed: z.number().positive(), pierce: z.number().min(0) })).min(1).max(40),
  machineId: z.number().nullable().default(null),
  margin: z.number().min(0).max(500).default(30),
  edge: z.number().min(0).max(100).default(5),
  setupMin: z.number().min(0).max(600).default(10),
  materialBasis: z.enum(["net", "bbox"]).default("bbox"),
});
const kvq = async (sql: string, params: any[] = []) => (await getPool().query(sql, params)).rows as any[];

export const quotationRouter = createRouter({
  // ===== SERVICES =====
  serviceList: publicQuery
    .input(z.object({ search: z.string().optional(), type: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      let result = await db.select().from(services).orderBy(services.name);
      if (input?.type) result = result.filter((r: any) => r.type === input.type);
      if (input?.search) {
        const s = input.search.toLowerCase();
        result = result.filter((r: any) => r.name.toLowerCase().includes(s) || r.code.toLowerCase().includes(s));
      }
      return result;
    }),

  serviceCreate: publicQuery
    .input(z.object({
      name: z.string().min(1), code: z.string().min(1),
      type: z.enum(["laser_cutting", "plasma_cutting", "bending", "mig_welding", "tig_welding", "grinding", "drilling", "electrostatic_paint", "wet_paint", "galvanizing", "cnc_machining", "labor", "design", "transport", "installation", "other"]),
      unit: z.enum(["m2", "m", "kg", "hour", "pcs", "job", "m_cut", "bend"]),
      description: z.string().optional(),
      costRate: z.string().default("0"),
      saleRate: z.string().default("0"),
      machineId: z.number().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(services).values(input as any);
      return { success: true };
    }),

  serviceUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      name: z.string().optional(),
      costRate: z.string().optional(),
      saleRate: z.string().optional(),
      isActive: z.enum(["active", "inactive"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      await db.update(services).set(data).where(eq(services.id, id));
      return { success: true };
    }),

  serviceDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { deleteOrDeactivate, LINKS } = await import("./delete-guard");
      return deleteOrDeactivate("services", input.id, LINKS.service, "Услугата");
    }),

  // ===== PRODUCTS =====
  productList: publicQuery
    .input(z.object({ search: z.string().optional(), category: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      let result = await db.select().from(products).orderBy(products.name);
      if (input?.category) result = result.filter((r: any) => r.category === input.category);
      if (input?.search) {
        const s = input.search.toLowerCase();
        result = result.filter((r: any) => r.name.toLowerCase().includes(s) || r.code.toLowerCase().includes(s));
      }
      return result;
    }),

  productCreate: publicQuery
    .input(z.object({
      name: z.string().min(1), code: z.string().min(1),
      category: z.enum(["laser_fence", "decorative_fence", "metal_fence", "balcony_railing", "stair_railing", "gate", "pergola", "canopy", "metal_door", "industrial_product", "custom_metalwork", "shelf", "worktable", "other"]),
      description: z.string().optional(),
      unit: z.enum(["m2", "m", "kg", "pcs", "set"]),
      basis: z.enum(["m2", "m", "pcs"]).default("m2"),
      defaultPrice: z.string().default("0"),
      materialCost: z.string().default("0"),
      laborCost: z.string().default("0"),
      machineCost: z.string().default("0"),
      overheadCost: z.string().default("0"),
      totalCost: z.string().default("0"),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(products).values(input as any);
      return { success: true };
    }),

  productUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      name: z.string().optional(),
      defaultPrice: z.string().optional(),
      materialCost: z.string().optional(),
      laborCost: z.string().optional(),
      machineCost: z.string().optional(),
      overheadCost: z.string().optional(),
      totalCost: z.string().optional(),
      isActive: z.enum(["active", "inactive"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      await db.update(products).set(data).where(eq(products.id, id));
      return { success: true };
    }),

  productDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const { deleteOrDeactivate, LINKS } = await import("./delete-guard");
      return deleteOrDeactivate("products", input.id, LINKS.product, "Производот");
    }),

  // ===== MATERIALS FOR QUOTE =====
  materialList: publicQuery
    .input(z.object({ search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      let result = await db.select({
        id: materials.id, name: materials.name, code: materials.code,
        type: materials.type, unit: materials.unit, currentStock: materials.currentStock, avgCost: materials.avgCost,
        lastPurchasePrice: materials.lastPurchasePrice,
        weightPerUnit: materials.weightPerUnit, densityKey: materials.densityKey,
      }).from(materials).where(eq(materials.isActive, "active")).orderBy(materials.name);
      if (input?.search) {
        const s = input.search.toLowerCase();
        result = result.filter((r: any) => r.name.toLowerCase().includes(s) || r.code.toLowerCase().includes(s));
      }
      return result;
    }),

  // ===== ESTIMATE FROM PRODUCT =====
  estimateFromProduct: publicQuery
    .input(z.object({
      productId: z.number(),
      area: z.string(),
      perimeter: z.string().optional(),
      length: z.string().optional(),
      quantity: z.string().default("1"),
    }))
    .query(async ({ input }) => {
      const db = getDb();
      const { productId, area, perimeter, length, quantity } = input;
      const a = parseFloat(area) || 0;
      const p = parseFloat(perimeter || "0");
      const l = parseFloat(length || "0");
      const qty = parseFloat(quantity) || 1;

      const comps = await db.select().from(productComponents)
        .where(eq(productComponents.productId, productId));

      let materialCost = 0;
      let serviceCost = 0;
      const lineItems = [];

      for (const c of comps) {
        let baseQty = 0;
        switch (c.scale) {
          case "area": baseQty = a * parseFloat(c.perUnit); break;
          case "perimeter": baseQty = p * parseFloat(c.perUnit); break;
          case "length": baseQty = l * parseFloat(c.perUnit); break;
          case "fixed": baseQty = parseFloat(c.perUnit); break;
        }
        const waste = baseQty * (parseFloat(c.wastePct) / 100);
        const totalQty = (baseQty + waste) * qty;

        if (c.kind === "material") {
          const m = await db.select().from(materials).where(eq(materials.id, c.refId));
          const unitCost = parseFloat(m[0]?.avgCost ?? "0") || parseFloat(m[0]?.lastPurchasePrice ?? "0");
          const totalCost = totalQty * unitCost;
          materialCost += totalCost;
          lineItems.push({
            itemType: "material" as const,
            referenceId: c.refId,
            description: m[0]?.name ?? "Материјал",
            quantity: totalQty.toFixed(3),
            unit: m[0]?.unit ?? "kg",
            unitCost: unitCost.toFixed(2),
            totalCost: totalCost.toFixed(2),
            sortOrder: c.sortOrder,
          });
        } else if (c.kind === "product") {
          // подсклоп: по неговата цена на чинење
          const sp = await db.select().from(products).where(eq(products.id, c.refId));
          const unitCost = parseFloat(sp[0]?.totalCost ?? "0") || 0;
          const totalCost = totalQty * unitCost;
          materialCost += totalCost;
          lineItems.push({
            itemType: "product" as const,
            referenceId: c.refId,
            description: `${sp[0]?.name ?? "Подсклоп"} (подсклоп)`,
            quantity: totalQty.toFixed(3),
            unit: sp[0]?.unit ?? "pcs",
            unitCost: unitCost.toFixed(2),
            totalCost: totalCost.toFixed(2),
            sortOrder: c.sortOrder,
          } as any);
        } else {
          const s = await db.select().from(services).where(eq(services.id, c.refId));
          const unitCost = parseFloat(s[0]?.costRate ?? "0");
          const totalCost = totalQty * unitCost;
          serviceCost += totalCost;
          lineItems.push({
            itemType: "service" as const,
            referenceId: c.refId,
            description: s[0]?.name ?? "Услуга",
            quantity: totalQty.toFixed(3),
            unit: s[0]?.unit ?? "hour",
            unitCost: unitCost.toFixed(2),
            totalCost: totalCost.toFixed(2),
            sortOrder: c.sortOrder,
          });
        }
      }

      const totalCost = materialCost + serviceCost;
      return {
        materialCost: materialCost.toFixed(2),
        serviceCost: serviceCost.toFixed(2),
        totalCost: totalCost.toFixed(2),
        lineItems,
      };
    }),

  // ===== QUOTATIONS =====

  // Конверзија: прифатена понуда → работен налог (материјалите од ставки + естимации → wo_materials)
  quotationToWorkOrder: publicQuery
    .input(z.object({ quotationId: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { workOrders, workOrderMaterials } = await import("@db/schema");
      const quo = await db.select().from(quotations).where(eq(quotations.id, input.quotationId));
      if (!quo[0]) throw new Error("Понудата не постои");
      const existing = await db.select().from(workOrders).where(eq(workOrders.quotationId, input.quotationId)).catch(() => [] as any[]);
      if (existing.length > 0) throw new Error(`За оваа понуда веќе постои налог ${existing[0].woNumber}`);
      const items = await db.select().from(quotationItems).where(eq(quotationItems.quotationId, input.quotationId));
      const { getNextDocNumber } = await import("./counters-helper");
      const woNumber = await getNextDocNumber("workOrder");
      const res = await db.insert(workOrders).values({
        woNumber, quotationId: input.quotationId,
        description: `Налог за понуда ${quo[0].quoteNumber}`,
        status: "pending", priority: "normal",
      } as any);
      const woId = Number((res as any)[0]?.insertId ?? 0);
      let mats = 0;
      for (const it of items) {
        // директни материјални ставки
        if (it.itemType === "material" && it.referenceId) {
          await db.insert(workOrderMaterials).values({ workOrderId: woId, materialId: it.referenceId, quantity: it.quantity, isActual: "planned" } as any);
          mats++;
        }
        // custom производ со интерна естимација (JSON во notes)
        if (it.itemType === "product" && it.notes) {
          try {
            const est = JSON.parse(it.notes);
            for (const em of est?.materials ?? []) {
              await db.insert(workOrderMaterials).values({ workOrderId: woId, materialId: em.materialId, quantity: String(em.quantity), isActual: "planned" } as any);
              mats++;
            }
          } catch { /* не е JSON — прескокни */ }
        }
      }
      let opsAdded = 0;
      if (woId) {
        const { recalcWorkOrderCost } = await import("./wo-cost-helper");
        await recalcWorkOrderCost(woId).catch(() => {});
        // операциите од технолошката постапка на производите во понудата
        const { applyRoutingToWorkOrder } = await import("./mfg-router");
        opsAdded = (await applyRoutingToWorkOrder(woId).catch(() => ({ added: 0 }))).added;
      }
      return { success: true, woNumber, materialsCopied: mats, opsAdded };
    }),

  // Про-фактура од понуда (МК или EN, во валута на понудата или конвертирана со курс)
  quotationToProforma: publicQuery
    .input(z.object({
      quotationId: z.number(),
      language: z.enum(["mk", "en"]).default("mk"),
      currency: z.string().default("MKD"),
      // множител за цените: нова цена = цена од понуда × priceFactor (1 кога валутата е иста)
      priceFactor: z.number().positive().default(1),
      vatRate: z.string().default("18"),
      issueDate: z.string(),
      dueDate: z.string().optional(),
      notes: z.string().optional(),
      paymentSchedule: z.string().optional(),
      // преведени/изменети описи на ставките, по редослед на ставките во понудата
      descriptions: z.array(z.string()).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { invoices, documentItems } = await import("@db/schema");
      const quo = await db.select().from(quotations).where(eq(quotations.id, input.quotationId));
      if (!quo[0]) throw new Error("Понудата не постои");
      const items = await db.select().from(quotationItems)
        .where(eq(quotationItems.quotationId, input.quotationId)).orderBy(quotationItems.sortOrder);
      if (items.length === 0) throw new Error("Понудата нема ставки");

      const f = input.priceFactor;
      const vatR = parseFloat(input.vatRate) || 0;
      const lines = items.map((it: any, idx: any) => {
        const qty = parseFloat(String(it.quantity)) || 0;
        const unitPrice = Math.round(parseFloat(String(it.unitPrice)) * f * 100) / 100;
        const totalPrice = f === 1 ? parseFloat(String(it.totalPrice)) : Math.round(qty * unitPrice * 100) / 100;
        const desc = input.descriptions?.[idx]?.trim() || it.description;
        return { desc, qty, unit: it.unit, unitPrice, totalPrice };
      });
      const subtotal = lines.reduce((s: any, l: any) => s + l.totalPrice, 0);
      const vatAmount = Math.round(subtotal * vatR) / 100;

      const { getNextDocNumber } = await import("./counters-helper");
      const payload: any = {
        customerId: quo[0].customerId,
        quotationId: input.quotationId,
        status: "draft",
        invoiceType: "proforma",
        language: input.language,
        issueDate: new Date(input.issueDate),
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        subtotal: subtotal.toFixed(2),
        vatRate: vatR.toFixed(2),
        vatAmount: vatAmount.toFixed(2),
        totalAmount: (subtotal + vatAmount).toFixed(2),
        currency: input.currency,
        notes: input.notes || null,
        paymentSchedule: input.paymentSchedule || quo[0].paymentSchedule || null,
      };
      let insertId = 0;
      for (let attempt = 0; attempt < 5 && !insertId; attempt++) {
        payload.invoiceNumber = await getNextDocNumber("proforma");
        try {
          const res = await db.insert(invoices).values(payload);
          insertId = Number(res[0].insertId);
        } catch (err: any) {
          const isDup = err?.code === "23505" || /duplicate key|unique constraint/i.test(String(err?.message ?? ""));
          if (!isDup) throw err;
        }
      }
      if (!insertId) throw new Error("Не може да се додели број на про-фактура");

      await db.insert(documentItems).values(lines.map((l: any) => ({
        documentId: insertId,
        documentType: "invoice" as const,
        description: l.desc,
        quantity: String(l.qty),
        unit: l.unit,
        unitPrice: l.unitPrice.toFixed(2),
        discount: "0",
        totalPrice: l.totalPrice.toFixed(2),
        vatRate: vatR.toFixed(2),
        itemType: "manual",
      })) as any);

      await logAudit({ action: "CREATE", entityType: "invoice", entityId: insertId, description: `Про-фактура ${payload.invoiceNumber} од понуда ${quo[0].quoteNumber}` });
      return { success: true, id: insertId, invoiceNumber: payload.invoiceNumber as string };
    }),

  // ===== DXF → КАЛКУЛАЦИЈА =====
  dxfSettingsGet: publicQuery.query(async () => {
    const raw = (await kvq(`SELECT value FROM app_kv WHERE key = 'dxf:settings'`))[0]?.value;
    let st: z.infer<typeof dxfSettingsSchema>;
    try { st = dxfSettingsSchema.parse(raw ? JSON.parse(raw) : { table: DEFAULT_CUT_TABLE }); } catch { st = dxfSettingsSchema.parse({ table: DEFAULT_CUT_TABLE }); }
    const machines = await kvq(`SELECT id, name, type, cost_per_hour, cost_per_meter FROM machines WHERE COALESCE(is_active, 'active') = 'active' ORDER BY name`);
    return { ...st, machines: machines.map((m) => ({ id: m.id, name: m.name, type: m.type, perHour: Number(m.cost_per_hour), perMeter: Number(m.cost_per_meter) })) };
  }),
  dxfSettingsSave: publicQuery.input(dxfSettingsSchema).mutation(async ({ input }) => {
    await kvq(`INSERT INTO app_kv (key, value, updated_at) VALUES ('dxf:settings', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify({ ...input, table: [...input.table].sort((a, b) => a.t - b.t) })]);
    return { success: true };
  }),
  /** Оригиналниот цртеж се чува (за налогот и машината); ставката во понудата има врска до него. */
  drawingSave: publicQuery
    .input(z.object({ fileName: z.string().min(1).max(255), dxf: z.string().min(10).max(12_000_000), stats: z.any().optional(), calc: z.any().optional(), quotationId: z.number().optional() }))
    .mutation(async ({ input, ctx }) => {
      const r = await kvq(`INSERT INTO cad_drawings (file_name, dxf, stats, calc, quotation_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [input.fileName, input.dxf, input.stats ? JSON.stringify(input.stats) : null, input.calc ? JSON.stringify(input.calc) : null, input.quotationId ?? null, (ctx as any)?.actor?.name ?? null]);
      return { id: Number(r[0].id) };
    }),
  drawingGet: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const r = (await kvq(`SELECT id, file_name, dxf, stats, calc, created_at FROM cad_drawings WHERE id = $1`, [input.id]))[0];
      return r ? { id: r.id, fileName: r.file_name, dxf: r.dxf, stats: r.stats, calc: r.calc, createdAt: r.created_at } : null;
    }),

  quotationNextNumber: publicQuery.query(async () => {
    const { peekNextDocNumber } = await import("./counters-helper");
    return peekNextDocNumber("quote");
  }),

  quotationList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: quotations.id, quoteNumber: quotations.quoteNumber, customerId: quotations.customerId,
          status: quotations.status, subtotal: quotations.subtotal,
          costAmount: quotations.costAmount, marginAmount: quotations.marginAmount, marginPercent: quotations.marginPercent,
          vatRate: quotations.vatRate, vatAmount: quotations.vatAmount, totalAmount: quotations.totalAmount,
          currency: quotations.currency, validUntil: quotations.validUntil,
          deliveryDays: quotations.deliveryDays, paymentTerms: quotations.paymentTerms,
          notes: quotations.notes, convertedOrderId: quotations.convertedOrderId,
          createdAt: quotations.createdAt, updatedAt: quotations.updatedAt, sentAt: quotations.sentAt,
          customerName: customers.name, customerCompany: customers.company,
        })
        .from(quotations)
        .leftJoin(customers, eq(quotations.customerId, customers.id))
        .orderBy(desc(quotations.createdAt)).limit(listLimit(input as any));

      let filtered = result;
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.quoteNumber.toLowerCase().includes(s) || r.customerName?.toLowerCase().includes(s));
      }
      return filtered;
    }),

  quotationById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const q = await db.select().from(quotations).where(eq(quotations.id, input.id));
      if (!q[0]) return null;
      const items = await db.select().from(quotationItems).where(eq(quotationItems.quotationId, input.id)).orderBy(quotationItems.sortOrder);
      const cust = await db.select().from(customers).where(eq(customers.id, q[0].customerId));
      return { ...q[0], items, customer: cust[0] ?? null };
    }),

  quotationCreate: publicQuery
    .input(z.object({
      quoteNumber: z.string().min(1),
      customerId: z.number(),
      // „претворена“ се добива само со претворање во нарачка, не при внес
      status: z.enum(["draft", "sent", "accepted", "rejected", "expired"]).default("draft"),
      subtotal: z.string().default("0"),
      costAmount: z.string().default("0"),
      marginAmount: z.string().default("0"),
      marginPercent: z.string().default("0"),
      vatRate: z.string().default("18"),
      vatAmount: z.string().default("0"),
      totalAmount: z.string().default("0"),
      currency: z.string().default("MKD"),
      validUntil: z.string().optional(),
      deliveryDays: z.number().default(14),
      paymentTerms: z.string().default("14 дена"),
      paymentSchedule: z.string().optional(),
      notes: z.string().optional(),
      salesperson: z.string().max(160).optional(),
      items: z.array(z.object({
        itemType: z.enum(["material", "service", "product"]),
        referenceId: z.number().nullable().optional(),
        description: z.string().min(1),
        quantity: z.string(),
        unit: z.string(),
        unitPrice: z.string(),
        unitCost: z.string().default("0"),
        totalPrice: z.string(),
        totalCost: z.string().default("0"),
        vatRate: z.string().default("18"),
        weightPerUnit: z.string().optional(),
        weightKg: z.string().optional(),
        priceMode: z.enum(["unit", "kg"]).optional(),
        pricePerKg: z.string().optional(),
        notes: z.string().optional(),
        sortOrder: z.number().default(0),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { items, ...qData } = input;
      const insertPayload: any = {
        ...qData,
        validUntil: qData.validUntil ? new Date(qData.validUntil) : null,
      };

      let insertId: number;
      try {
        const result = await db.insert(quotations).values(insertPayload);
        insertId = Number(result[0].insertId);
      } catch (err: any) {
        const isDup = err?.code === "23505" || /duplicate key|unique constraint/i.test(String(err?.message ?? ""));
        if (!isDup) throw err;
        // Предложениот број е веќе зафатен (застарен предлог / паралелно креирање) -- земи вистински следен и обиди се уште еднаш
        const { getNextDocNumberTxn } = await import("./counters-helper");
        const freshNumber = await getNextDocNumberTxn(db, "quote");
        insertPayload.quoteNumber = freshNumber;
        qData.quoteNumber = freshNumber;
        const result = await db.insert(quotations).values(insertPayload);
        insertId = Number(result[0].insertId);
      }

      {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("quote", qData.quoteNumber).catch(() => {});
      }
      if (items && items.length > 0) {
        await db.insert(quotationItems).values(items.map(i => ({ ...i, quotationId: insertId })));
      }
      await logAudit({ action: "CREATE", entityType: "quotation", entityId: insertId, description: `Креирана понуда ${qData.quoteNumber}` });
      return { success: true, id: insertId, quoteNumber: qData.quoteNumber };
    }),

  quotationUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      customerId: z.number().optional(),
      status: z.enum(["draft", "sent", "accepted", "rejected", "expired", "converted"]).optional(),
      currency: z.string().optional(),
      vatRate: z.string().optional(),
      validUntil: z.string().optional(),
      deliveryDays: z.number().optional(),
      paymentTerms: z.string().optional(),
      paymentSchedule: z.string().optional(),
      notes: z.string().optional(),
      salesperson: z.string().max(160).optional().nullable(),
      items: z.array(z.object({
        itemType: z.enum(["material", "service", "product"]),
        referenceId: z.number().nullable().optional(),
        description: z.string().min(1),
        quantity: z.string(),
        unit: z.string(),
        unitPrice: z.string(),
        unitCost: z.string().default("0"),
        totalPrice: z.string(),
        totalCost: z.string().default("0"),
        vatRate: z.string().default("18"),
        weightPerUnit: z.string().optional(),
        weightKg: z.string().optional(),
        priceMode: z.enum(["unit", "kg"]).optional(),
        pricePerKg: z.string().optional(),
        notes: z.string().optional(),
        sortOrder: z.number().default(0),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, items, ...data } = input;
      const before = (await db.select().from(quotations).where(eq(quotations.id, id)))[0];
      if (!before) throw new Error("Понудата не постои");
      // претворена понуда е основа на нарачката — измените одат во нарачката; „Претворена“ се добива само со претворање
      const onlyNotes = !items && Object.keys(data).every((k) => k === "notes" || k === "salesperson" || (k === "status" && data.status === before.status));
      if (before.status === "converted" && !onlyNotes) throw new Error(`Понудата ${before.quoteNumber} е претворена во нарачка и не се менува — измените направете ги во нарачката`);
      if (data.status === "converted" && before.status !== "converted") throw new Error("Понудата станува „Претворена“ само со копчето „Претвори во нарачка“");
      const updateData: any = { ...data };
      if (data.validUntil) updateData.validUntil = new Date(data.validUntil);
      // „Испратена“ означена рачно (пратена на друг начин) → датум на праќање; нова верзија по нацрт брои одново
      if (data.status === "sent" && before.status !== "sent" && (before.status === "draft" || !before.sentAt)) updateData.sentAt = sql`now()`;

      if (items) {
        await db.delete(quotationItems).where(eq(quotationItems.quotationId, id));
        if (items.length > 0) {
          await db.insert(quotationItems).values(items.map(i => ({ ...i, quotationId: id })));
        }
        const subtotal = items.reduce((s, i) => s + parseFloat(i.totalPrice), 0);
        const costTotal = items.reduce((s, i) => s + parseFloat(i.totalCost || "0"), 0);
        const vatR = parseFloat(data.vatRate ?? "18");
        const vatAmount = subtotal * vatR / 100;
        updateData.subtotal = subtotal.toFixed(2);
        updateData.costAmount = costTotal.toFixed(2);
        updateData.marginAmount = (subtotal - costTotal).toFixed(2);
        updateData.marginPercent = costTotal > 0 ? ((subtotal - costTotal) / costTotal * 100).toFixed(2) : "0";
        updateData.vatAmount = vatAmount.toFixed(2);
        updateData.totalAmount = (subtotal + vatAmount).toFixed(2);
      }

      if (!items && data.vatRate !== undefined) {
        // само ДДВ се менува (на пр. „Без ДДВ“ за извоз) -- преметни ги ДДВ и вкупното од основицата
        const cur = (await db.select().from(quotations).where(eq(quotations.id, id)))[0];
        if (cur) {
          const sub = parseFloat(String(cur.subtotal)) || 0;
          const vatAmount = sub * (parseFloat(data.vatRate) || 0) / 100;
          updateData.vatAmount = vatAmount.toFixed(2);
          updateData.totalAmount = (sub + vatAmount).toFixed(2);
        }
      }
      await db.update(quotations).set(updateData).where(eq(quotations.id, id));
      if (data.status && data.status !== before.status) await syncDealFromQuoteSafe(id);
      await logAudit({ action: "UPDATE", entityType: "quotation", entityId: id, description: `Изменета понуда ${before.quoteNumber}` });
      return { success: true };
    }),

  quotationDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { assertNoLinks } = await import("./delete-guard");
      await assertNoLinks("Понудата", input.id, [
        { label: "нарачки", sql: `SELECT 1 FROM orders WHERE quote_id = $1` },
        { label: "фактури и про-фактури", sql: `SELECT 1 FROM invoices WHERE quotation_id = $1` },
        { label: "работни налози", sql: `SELECT 1 FROM work_orders WHERE quotation_id = $1` },
      ], "Означете ја како одбиена или истечена наместо да ја бришете.");
      const { getPool } = await import("./queries/connection");
      // потенцијалната продажба и активностите остануваат, само без врска со избришаната понуда
      await getPool().query(`UPDATE crm_opportunities SET quotation_id = NULL WHERE quotation_id = $1`, [input.id]).catch(() => {});
      await getPool().query(`UPDATE crm_activities SET quotation_id = NULL WHERE quotation_id = $1`, [input.id]).catch(() => {});
      await getPool().query(`UPDATE crm_email_log SET quotation_id = NULL WHERE quotation_id = $1`, [input.id]).catch(() => {});
      await closeSettledTasks().catch(() => {});
      await db.delete(quotationItems).where(eq(quotationItems.quotationId, input.id));
      await db.delete(quotations).where(eq(quotations.id, input.id));
      await logAudit({ action: "DELETE", entityType: "quotation", entityId: input.id, description: `Избришана понуда #${input.id}` }).catch(() => {});
      return { success: true };
    }),

  // ===== RECALCULATE MARGIN =====
  quotationRecalc: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const items = await db.select().from(quotationItems).where(eq(quotationItems.quotationId, input.id));
      const subtotal = items.reduce((s: any, i: any) => s + parseFloat(i.totalPrice), 0);
      const costTotal = items.reduce((s: any, i: any) => s + parseFloat(i.totalCost), 0);
      const margin = subtotal - costTotal;
      const marginPct = costTotal > 0 ? (margin / costTotal) * 100 : 0;
      const head = (await db.select().from(quotations).where(eq(quotations.id, input.id)))[0];
      const vat = subtotal * (parseFloat(String(head?.vatRate ?? "18")) || 0) / 100; // стапката на понудата (0 за извоз)
      await db.update(quotations).set({
        subtotal: subtotal.toFixed(2),
        costAmount: costTotal.toFixed(2),
        marginAmount: margin.toFixed(2),
        marginPercent: marginPct.toFixed(2),
        vatAmount: vat.toFixed(2),
        totalAmount: (subtotal + vat).toFixed(2),
      }).where(eq(quotations.id, input.id));
      return { success: true, subtotal, costTotal, margin, marginPct };
    }),

  // ===== CONVERT QUOTATION TO ORDER =====
  quotationConvert: publicQuery
    .input(z.object({
      quotationId: z.number(),
      /** празно → следниот број по ред (НАР-…) */
      orderNumber: z.string().trim().max(50).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { quotationId } = input;
      const { getPool } = await import("./queries/connection");

      const q = await db.select().from(quotations).where(eq(quotations.id, quotationId));
      if (!q[0]) throw new Error("Понудата не постои");
      if (q[0].status === "converted") throw new Error("Понудата е веќе претворена во нарачка");

      const { getNextDocNumber, bumpDocCounter } = await import("./counters-helper");
      const typed = input.orderNumber?.trim();
      if (typed && (await getPool().query(`SELECT 1 FROM orders WHERE order_number = $1`, [typed])).rows.length)
        throw new Error(`Бројот на нарачка ${typed} веќе постои — оставете го празно за следниот број по ред`);
      // понудата се „зема“ пред нарачката: двоен клик или двајца корисници не прават две нарачки
      const claim = await getPool().query(`UPDATE quotations SET status = 'converted', updated_at = now() WHERE id = $1 AND status <> 'converted'`, [quotationId]);
      if (!claim.rowCount) throw new Error("Понудата е веќе претворена во нарачка");
      const orderNumber = typed || await getNextDocNumber("order");
      if (typed) await bumpDocCounter("order", typed).catch(() => {});
      let createdOrderId: number | null = null;
      try {
      const items = await db.select().from(quotationItems).where(eq(quotationItems.quotationId, quotationId)).orderBy(quotationItems.sortOrder);

      // deliveryDate се остава празно — рокот на важност на понудата не е датум на испорака
      const orderResult = await db.insert(orders).values({
        orderNumber,
        customerId: q[0].customerId,
        quoteId: quotationId,
        status: "confirmed",
        priority: "normal",
        // износот на нарачката е без ДДВ, како збирот на ставките (и кај рачно внесена нарачка)
        totalAmount: q[0].subtotal,
        costAmount: q[0].costAmount,
        marginAmount: q[0].marginAmount,
        marginPercent: q[0].marginPercent,
        deliveryDate: null,
        salesperson: (q[0] as any).salesperson ?? null,
        notes: q[0].notes ? `Конвертирано од понуда ${q[0].quoteNumber}. ${q[0].notes}` : `Конвертирано од понуда ${q[0].quoteNumber}`,
      } as any);
      const orderId = Number(orderResult[0].insertId);
      createdOrderId = orderId;

      if (items.length > 0) {
        await db.insert(orderItems).values(items.map((i: any) => ({
          orderId,
          description: i.description,
          quantity: String(i.quantity),
          unitPrice: i.unitPrice,
          totalPrice: i.totalPrice,
          costPrice: i.totalCost,
          marginAmount: (parseFloat(i.totalPrice) - parseFloat(i.totalCost)).toFixed(2),
          material: i.itemType === "material" ? i.description : null,
          productId: i.itemType === "product" ? i.referenceId : null,
          weightPerUnit: i.weightPerUnit ?? "0",
          weightKg: i.weightKg ?? "0",
          reservedQty: "0",
          deliveredQty: "0",
          notes: i.notes,
        })));
      }

      const { reserveOrderItems } = await import("./fg-stock-helper");
      // резервација без блокирање: што нема на залиха чека производство
      const res = await reserveOrderItems(orderId, { strict: false });

      await db.update(quotations).set({ status: "converted", convertedOrderId: orderId }).where(eq(quotations.id, quotationId));
      await syncDealFromQuoteSafe(quotationId);
      await logAudit({ action: "CONVERT", entityType: "quotation", entityId: quotationId, description: `Конвертирана понуда ${q[0].quoteNumber} во нарачка ${orderNumber}` });
      return { success: true, orderId, orderNumber, warnings: res.warnings };
      } catch (e) {
        // нарачката не е направена до крај → се брише, а понудата се враќа како што била
        if (createdOrderId) {
          await getPool().query(`DELETE FROM order_items WHERE order_id = $1`, [createdOrderId]).catch(() => {});
          await getPool().query(`DELETE FROM orders WHERE id = $1`, [createdOrderId]).catch(() => {});
        }
        await getPool().query(`UPDATE quotations SET status = $2, converted_order_id = NULL WHERE id = $1`, [quotationId, q[0].status]);
        throw e;
      }
    }),
});
