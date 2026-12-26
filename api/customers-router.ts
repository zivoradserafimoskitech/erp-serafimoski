import { z } from "zod";
import { eq, desc, like, sql } from "drizzle-orm";
import { createRouter, publicQuery } from "./middleware";
import { listLimit } from "./list-limit";
import { getDb } from "./queries/connection";
import { customers, orders, orderItems } from "@db/schema";
import { parseTags } from "@contracts/crm";

// празно поле = избриши ја вредноста; непратено поле не се менува
const text = (max: number) => z.string().trim().max(max).nullable().optional();
const customerFields = {
  company: text(255),
  email: z.union([z.literal(""), z.string().trim().email("Е-поштата не е исправна")]).nullable().optional(),
  phone: text(50),
  address: text(500),
  city: text(100),
  country: text(100),
  /** ЕДБ (домашен) или VAT број (странски) — едно поле, исто на документите и во е-Фактура */
  taxNumber: text(50),
  website: text(255),
  notes: z.string().max(5000).nullable().optional(),
  tags: z.array(z.string().max(60)).max(20).optional(),
  owner: text(160),
  paymentDays: z.number().int().min(0).max(365).nullable().optional(),
  creditLimit: z.number().min(0).nullable().optional(),
};
type CustomerInput = { [K in keyof typeof customerFields]?: z.infer<(typeof customerFields)[K]> };

/** Полиња од формуларот → колони (само пратените). */
function customerColumns(i: CustomerInput & Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(i)) if (v !== undefined) out[k] = v === "" ? null : v;
  if (i.taxNumber !== undefined) {
    const no = i.taxNumber || null;
    out.taxNumber = no;
    out.edb = no && no.length <= 20 ? no : null; // документите прво го печатат „edb“, па бројот мора да е ист во двете колони
  }
  if (i.tags) out.tags = parseTags(i.tags.join(",")).join(", ") || null;
  if (i.creditLimit !== undefined) out.creditLimit = i.creditLimit === null ? null : String(i.creditLimit);
  return out;
}

export type NewCustomer = CustomerInput & { name: string; contactPerson?: string | null };
/** Нов клиент со прв контакт (истото од формуларот и од „Најди клиенти“). */
export async function createCustomer(input: NewCustomer): Promise<number> {
  const { contactPerson, ...rest } = input;
  const r = await getDb().insert(customers).values({ ...customerColumns(rest), name: input.name, contactPerson: contactPerson?.trim() || null } as any);
  const id = Number((r as any)[0].insertId);
  const { addFirstContact } = await import("./customer-contacts");
  await addFirstContact(id, { name: contactPerson, email: input.email, phone: input.phone });
  return id;
}

export const customersRouter = createRouter({
  // === CUSTOMERS ===
  customerList: publicQuery
    .input(
      z.object({
        search: z.string().optional(),
        status: z.string().optional(),
      }).optional()
    )
    .query(async ({ input }) => {
      const db = getDb();
      let query = db.select().from(customers);

      if (input?.search) {
        query = query.where(like(customers.name, `%${input.search}%`)) as typeof query;
      }
      if (input?.status) {
        query = query.where(eq(customers.isActive, input.status as any)) as typeof query;
      }

      return await query.orderBy(desc(customers.createdAt));
    }),

  customerById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db.select().from(customers).where(eq(customers.id, input.id));
      return result[0] ?? null;
    }),

  customerCreate: publicQuery
    .input(z.object({ ...customerFields, name: z.string().trim().min(1).max(255), contactPerson: z.string().max(255).nullable().optional() }))
    .mutation(async ({ input }) => ({ success: true, id: await createCustomer(input) })),

  /** Само пратените полиња се менуваат. Контакт лицата се уредуваат во „Контакт лица“ на клиентот. */
  customerUpdate: publicQuery
    .input(z.object({ id: z.number(), ...customerFields, name: z.string().trim().min(1).max(255).optional(), isActive: z.enum(["active", "inactive"]).optional() }))
    .mutation(async ({ input }) => {
      const { id, ...rest } = input;
      await getDb().update(customers).set({ ...customerColumns(rest), updatedAt: new Date() } as any).where(eq(customers.id, id));
      return { success: true, id };
    }),

  customerDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      // клиент со документи се деактивира (фактурите, нарачките и уплатите остануваат со клиентот)
      const { deleteOrDeactivate, LINKS } = await import("./delete-guard");
      return deleteOrDeactivate("customers", input.id, LINKS.customer, "Клиентот", ["crm_contacts", "crm_activities", "crm_email_log", "customer_prices", "customer_portal_tokens"]);
    }),

  // === ORDERS ===
  orderList: publicQuery
    .input(
      z.object({ limit: z.number().int().min(1).optional(),
        status: z.string().optional(),
        customerId: z.number().optional(),
        search: z.string().optional(),
      }).optional()
    )
    .query(async ({ input }) => {
      const db = getDb();

      const result = await db
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          customerId: orders.customerId,
          status: orders.status,
          priority: orders.priority,
          totalAmount: orders.totalAmount,
          deliveryDate: orders.deliveryDate,
          notes: orders.notes,
          createdBy: orders.createdBy,
          createdAt: orders.createdAt,
          updatedAt: orders.updatedAt,
          customerName: customers.name,
          customerCompany: customers.company,
          // нарачка од понуда во евра е во евра (износот на нарачката е во валутата на понудата)
          currency: sql<string>`COALESCE((SELECT qt.currency FROM quotations qt WHERE qt.id = ${orders.quoteId}), 'MKD')`,
        })
        .from(orders)
        .leftJoin(customers, eq(orders.customerId, customers.id))
        .orderBy(desc(orders.createdAt)).limit(listLimit(input as any));

      let filtered = result;

      if (input?.status) {
        filtered = filtered.filter((r: any) => r.status === input.status);
      }
      if (input?.customerId) {
        filtered = filtered.filter((r: any) => r.customerId === input.customerId);
      }
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter(
          (r: any) =>
            r.orderNumber.toLowerCase().includes(s) ||
            r.customerName?.toLowerCase().includes(s) ||
            r.customerCompany?.toLowerCase().includes(s)
        );
      }
      return filtered;
    }),

  orderById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const ord = await db.select().from(orders).where(eq(orders.id, input.id));
      if (!ord[0]) return null;

      const items = await db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, input.id));

      const cust = await db
        .select()
        .from(customers)
        .where(eq(customers.id, ord[0].customerId));
      const { getPool } = await import("./queries/connection");
      const currency = ord[0].quoteId
        ? String((await getPool().query(`SELECT currency FROM quotations WHERE id = $1`, [ord[0].quoteId])).rows[0]?.currency || "MKD")
        : "MKD";

      return { ...ord[0], items, customer: cust[0] ?? null, currency };
    }),

  orderCreate: publicQuery
    .input(
      z.object({
        orderNumber: z.string().min(1),
        customerId: z.number(),
        status: z.enum(["pending", "confirmed", "in_production", "ready", "delivered", "cancelled"]).default("pending"),
        priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
        deliveryDate: z.string().optional(),
        notes: z.string().optional(),
        salesperson: z.string().max(160).optional(),
        items: z.array(
          z.object({
            description: z.string().min(1),
            drawingNumber: z.string().optional(),
            quantity: z.number().positive(),
            unitPrice: z.string(),
            totalPrice: z.string(),
            material: z.string().optional(),
            dimensions: z.string().optional(),
            notes: z.string().optional(),
            productId: z.number().optional(),
          })
        ).optional(),
      })
    )
    .mutation(async ({ input }) => {
      {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("order", input.orderNumber).catch(() => {});
      }
      const db = getDb();
      const { items, ...orderData } = input;

      const insertData = {
        ...orderData,
        deliveryDate: orderData.deliveryDate ? new Date(orderData.deliveryDate) : null,
      };
      const result = await db.insert(orders).values(insertData as any);
      const insertId = Number(result[0].insertId);

      if (items && items.length > 0) {
        await db.insert(orderItems).values(
          items.map((item) => ({
            description: item.description,
            drawingNumber: item.drawingNumber,
            quantity: String(item.quantity),
            unitPrice: item.unitPrice,
            totalPrice: item.totalPrice,
            material: item.material,
            dimensions: item.dimensions,
            notes: item.notes,
            productId: item.productId ?? null,
            orderId: insertId,
            reservedQty: "0",
            deliveredQty: "0",
          }))
        );

        const total = items.reduce((sum, i) => sum + parseFloat(i.totalPrice), 0);
        await db.update(orders).set({ totalAmount: total.toFixed(2) }).where(eq(orders.id, insertId));
      }

      const { reserveOrderItems } = await import("./fg-stock-helper");
      const strict = input.status === "confirmed";
      const res = await reserveOrderItems(insertId, { strict }).catch(async (e) => {
        // rollback soft: cancel order if strict reserve fails
        await db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, insertId));
        throw e;
      });

      return { success: true, id: insertId, warnings: res.warnings };
    }),

  orderUpdate: publicQuery
    .input(
      z.object({
        id: z.number(),
        status: z.enum(["pending", "confirmed", "in_production", "ready", "delivered", "cancelled"]).optional(),
        priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
        deliveryDate: z.string().optional(),
        notes: z.string().optional(),
        salesperson: z.string().max(160).optional().nullable(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      const { getPool } = await import("./queries/connection");
      const updateData: any = { ...data };
      if (data.deliveryDate) {
        updateData.deliveryDate = new Date(data.deliveryDate);
      }
      // откажување: само ако ништо не е испорачано ни фактурирано (инаку прво се откажуваат испратниците/фактурите)
      if (input.status === "cancelled") {
        const { countLinks } = await import("./delete-guard");
        const found = await countLinks(id, [
          { label: "испратници", sql: `SELECT 1 FROM delivery_notes WHERE order_id = $1 AND status <> 'cancelled'` },
          { label: "фактури", sql: `SELECT 1 FROM invoices WHERE order_id = $1 AND invoice_type = 'standard' AND status <> 'cancelled'` },
        ]);
        if (found.length) throw new Error(`Нарачката не може да се откаже — има ${found.join(", ")}. Прво откажете ги испратниците и фактурите.`);
      }
      const { reserveOrderItems, releaseOrderReservations } = await import("./fg-stock-helper");
      // потврдена нарачка бара залиха: резервацијата се проверува пред да се смени статусот
      let warnings: string[] = [];
      if (input.status === "confirmed" || input.status === "pending" || input.status === "in_production") {
        warnings = (await reserveOrderItems(id, { strict: input.status === "confirmed" })).warnings;
      }
      await db.update(orders).set(updateData).where(eq(orders.id, id));
      if (input.status === "cancelled") {
        await releaseOrderReservations(id);
        // налозите што уште не се започнати се откажуваат со нарачката (започнатите остануваат за одлука)
        await getPool().query(`UPDATE work_orders SET status = 'cancelled' WHERE order_id = $1 AND status = 'pending'`, [id]).catch(() => {});
      }
      return { success: true, warnings };
    }),

  /** Ставки од нарачка со остаток за испорака (делумна DN / backorder). */
  orderOpenItems: publicQuery
    .input(z.object({ orderId: z.number() }))
    .query(async ({ input }) => {
      const { getPool } = await import("./queries/connection");
      const { remainingToDeliver, availableFgQty } = await import("./fg-stock-helper");
      const o = (await getPool().query(`SELECT id, order_number, customer_id, status, salesperson FROM orders WHERE id = $1`, [input.orderId])).rows[0];
      if (!o) throw new Error("Нарачката не постои");
      const items = (await getPool().query(
        `SELECT id, description, quantity, unit_price, total_price, product_id,
                COALESCE(delivered_qty,0) AS delivered_qty, COALESCE(reserved_qty,0) AS reserved_qty
         FROM order_items WHERE order_id = $1 ORDER BY id`, [input.orderId])).rows;
      const out = [];
      for (const it of items) {
        const ordered = Number(it.quantity);
        const delivered = Number(it.delivered_qty);
        const remaining = remainingToDeliver(ordered, delivered);
        let available: number | null = null;
        let stockWarning: string | undefined;
        if (it.product_id) {
          const a = await availableFgQty(Number(it.product_id), input.orderId);
          available = a.available;
          stockWarning = a.warning;
        }
        out.push({
          id: it.id, description: it.description, quantity: ordered, deliveredQty: delivered, remaining,
          reservedQty: Number(it.reserved_qty), unitPrice: it.unit_price, totalPrice: it.total_price,
          productId: it.product_id ? Number(it.product_id) : null, available, stockWarning,
        });
      }
      return {
        orderId: o.id, orderNumber: o.order_number, customerId: o.customer_id, status: o.status,
        salesperson: o.salesperson, items: out,
        backorderItems: out.filter((i) => i.remaining > 0.0005),
      };
    }),

  orderDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { assertNoLinks } = await import("./delete-guard");
      await assertNoLinks("Нарачката", input.id, [
        { label: "испратници", sql: `SELECT 1 FROM delivery_notes WHERE order_id = $1` },
        { label: "фактури и про-фактури", sql: `SELECT 1 FROM invoices WHERE order_id = $1` },
        { label: "работни налози", sql: `SELECT 1 FROM work_orders WHERE order_id = $1` },
        { label: "поврати", sql: `SELECT 1 FROM sales_returns WHERE order_id = $1` },
      ], "Откажете ја нарачката (статус „Откажана“) наместо да ја бришете.");
      const { getPool } = await import("./queries/connection");
      // понудата од која е направена нарачката повторно може да се претвори
      await getPool().query(`UPDATE quotations SET status = 'accepted', converted_order_id = NULL WHERE converted_order_id = $1 AND status = 'converted'`, [input.id]);
      await db.delete(orderItems).where(eq(orderItems.orderId, input.id));
      await db.delete(orders).where(eq(orders.id, input.id));
      return { success: true };
    }),

  orderItemCreate: publicQuery
    .input(
      z.object({
        orderId: z.number(),
        description: z.string().min(1),
        drawingNumber: z.string().optional(),
        quantity: z.number().positive(),
        unitPrice: z.string(),
        totalPrice: z.string(),
        material: z.string().optional(),
        dimensions: z.string().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(orderItems).values(input);
      return { success: true };
    }),

  orderItemDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.delete(orderItems).where(eq(orderItems.id, input.id));
      return { success: true };
    }),
});
