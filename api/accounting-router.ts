import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { eq, desc, and, sql } from "drizzle-orm";
// PostgreSQL compat
import { createRouter, publicQuery } from "./middleware";
import { listLimit } from "./list-limit";
import { openDocs, refreshPaymentStatus, assertNoPayments, manualPartnerBalances, advanceAllocations, paidByDoc, type OpenDoc, type PayWarning } from "./payment-status";
import { guessExpenseAccount, toMkd, vatMismatch, round2 } from "@contracts/finance";
import { fmtMoney, fmtQty } from "@contracts/format";
import { loadRates, iso } from "./rates-helper";
import { assertOpen } from "./period-lock";
import { assertSequential, nextSequential, isLastInSequence, isDraftNumber, seqKindOf } from "./invoice-numbering";
import { getDb, getPool } from "./queries/connection";
import {
  invoices, incomingInvoices, documentItems,
  receipts, receiptItems, deliveryNotes,
  eInvoices, parsedInvoices,
  customers, suppliers, materials,
  finishedGoodsStock, products, services,
  warehouses, workOrders as workOrdersTable,
} from "@db/schema";
import { sendInvoice, checkInvoiceStatus, lookupCompany, generateUJPXml, getActiveCertificates, storeCertificate, type UJPInvoicePayload } from "./ujp-service";
import { logAudit } from "./audit-helper";
import { mkToday, assertChronology, assertTotals, orderHasDeliveryNote, proformaForInvoice, invoicesForProformas, reserveDraftId } from "./invoice-flow";

/** ДДВ на влезна фактура мора да одговара на стапката; при обратно оданочување добавувачот не пресметува ДДВ. */
function checkIncomingVat(inv: { subtotal?: string; vatRate?: string; vatAmount?: string; reverseCharge?: boolean }, items?: { totalPrice: string; vatRate?: string }[]) {
  const base = Number(inv.subtotal) || 0, rate = Number(inv.vatRate) || 0, vat = Number(inv.vatAmount) || 0;
  if (inv.reverseCharge) {
    if (Math.abs(vat) > 0.005) throw new TRPCError({ code: "BAD_REQUEST", message: "Обратно оданочување: на фактурата од странскиот добавувач нема ДДВ (внеси 0) — ДДВ го пресметува програмата по стапката" });
    if (!(rate > 0)) throw new TRPCError({ code: "BAD_REQUEST", message: "Обратно оданочување: избери стапка по која се пресметува ДДВ (најчесто 18%)" });
    return;
  }
  const bad = vatMismatch({ base, rate, vat, items: (items ?? []).map(i => ({ total: Number(i.totalPrice) || 0, rate: Number(i.vatRate ?? rate) || 0 })) });
  if (bad) throw new TRPCError({ code: "BAD_REQUEST", message: `ДДВ не одговара на стапката: ${base.toLocaleString("mk-MK")} × ${rate}% = ${bad.expected.toLocaleString("mk-MK", { minimumFractionDigits: 2 })}, а внесено е ${vat.toLocaleString("mk-MK", { minimumFractionDigits: 2 })}. Провери ја стапката или износот.` });
}

/**
 * Аванси што се одбиваат од фактурата (во нејзината валута): нејзиниот дел од уплатените аванси по про-фактурите на зделката.
 * Издадена — распределбата по ред на издавање (истото правило како статусот на плаќање и книжењето);
 * нацрт — остатокот од авансите што уште не е одбиен од издадените фактури (до износот на нацртот).
 */
async function invoiceAdvances(inv: any): Promise<{ proformaId: number; number: string; amount: number }[]> {
  if (inv.status === "cancelled" || inv.invoiceType !== "standard") return [];
  const { allocs } = await advanceAllocations({ invoiceId: inv.id, previewDraftId: inv.status === "draft" ? inv.id : undefined });
  return allocs.filter((a) => a.invId === Number(inv.id)).map((a) => ({ proformaId: a.pfId, number: a.pfNumber, amount: round2(a.amountInv) }));
}

/** Ставка на излезна фактура (нова фактура и уредување нацрт). */
const invoiceItemInput = z.object({
  description: z.string().min(1),
  quantity: z.string(),
  unit: z.string().default("ком"),
  unitPrice: z.string(),
  discount: z.string().default("0"),
  totalPrice: z.string(),
  vatRate: z.string().default("18"),
  notes: z.string().optional(),
  productId: z.number().optional(),
  serviceId: z.number().optional(),
  itemType: z.enum(["product", "service", "manual"]).default("manual"),
});
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const EXEMPT = z.enum(["export", "exempt", "reverse_charge"]);

/** Нарачката (ако е избрана) мора да е на истиот клиент. */
async function assertOrderOfCustomer(orderId: number | null | undefined, customerId: number) {
  if (!orderId) return;
  const o = (await getPool().query(`SELECT order_number, customer_id FROM orders WHERE id = $1`, [orderId])).rows[0];
  if (!o) throw new TRPCError({ code: "BAD_REQUEST", message: "Нарачката не постои" });
  if (Number(o.customer_id) !== Number(customerId)) throw new TRPCError({ code: "BAD_REQUEST", message: `Нарачката ${o.order_number} е на друг клиент` });
}

/** Откажана фактура без испратница: производите што излегле со неа се враќаат на залиха, испорачаното по нарачка се враќа. */
async function undoInvoiceStock(invoiceId: number) {
  const inv = (await getPool().query(`SELECT id, invoice_number, order_id, stock_moved FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
  if (!inv?.stock_moved) return;
  const { reverseSaleStock } = await import("./sales-stock");
  const items = (await getPool().query(`SELECT description, quantity, product_id, order_item_id FROM document_items
    WHERE document_id = $1 AND document_type = 'invoice' AND item_type = 'product' AND product_id IS NOT NULL ORDER BY id`, [invoiceId])).rows;
  await reverseSaleStock(items.map((i: any) => ({
    description: i.description, quantity: Number(i.quantity) || 0, itemType: "product", productId: Number(i.product_id),
    orderItemId: i.order_item_id ? Number(i.order_item_id) : null,
  })), { docType: "invoice", docId: invoiceId, number: String(inv.invoice_number) }, inv.order_id ? Number(inv.order_id) : null);
  await getPool().query(`UPDATE invoices SET stock_moved = false WHERE id = $1`, [invoiceId]);
}

/** Фактурирана испратница не се откажува ниту брише додека фактурата не е откажана (фактурата би останала без основа). */
async function assertDnNotInvoiced(dn: any) {
  const inv = (await getPool().query(`SELECT invoice_number, status FROM invoices WHERE delivery_note_id = $1 AND status <> 'cancelled' ORDER BY id LIMIT 1`, [dn.id])).rows[0];
  if (inv) throw new TRPCError({ code: "BAD_REQUEST", message: `Испратницата ${dn.dn_number} е фактурирана (${inv.status === "draft" ? "нацрт" : "фактура"} ${inv.invoice_number}). Прво откажете ја фактурата.` });
}

/** Враќање на испратница: готовите производи и материјалот на залиха, испорачаното по нарачка и статусот на нарачката. */
async function undoDeliveryNote(dn: any) {
  await assertDnNotInvoiced(dn);
  const { reverseSaleStock, materialMovesOf } = await import("./sales-stock");
  const doc = { docType: "delivery_note" as const, docId: Number(dn.id), number: String(dn.dn_number) };
  // излезот на материјал е книжен во главната книга — во заклучен период не се менува
  for (const m of await materialMovesOf(doc)) await assertOpen(m.created_at, `Испратница ${dn.dn_number}`);
  const items = (await getPool().query(`SELECT description, quantity, item_type, product_id, material_id, order_item_id FROM document_items
    WHERE document_id = $1 AND document_type = 'delivery_note' ORDER BY id`, [dn.id])).rows;
  // испратница од налог за цела нарачка: производот од налогот излегол без да е ставка — се враќа во истиот ред
  for (const m of (Array.isArray(dn.fg_moves) ? dn.fg_moves : []) as { fgId: number; productId: number; qty: number }[]) {
    const upd = await getPool().query(`UPDATE finished_goods_stock SET quantity = quantity + $2, updated_at = now() WHERE id = $1`, [m.fgId, Number(m.qty).toFixed(3)]);
    if (!upd.rowCount) {
      const { restockFg } = await import("./fg-stock-helper");
      await restockFg(Number(m.productId), Number(m.qty), { notes: `Вратено: ${dn.dn_number}` });
    }
  }
  if (dn.fg_moves) await getPool().query(`UPDATE delivery_notes SET fg_moves = NULL WHERE id = $1`, [dn.id]);
  await reverseSaleStock(items.map((i: any) => ({
    description: i.description, quantity: Number(i.quantity) || 0, itemType: i.item_type,
    productId: i.product_id ? Number(i.product_id) : null, materialId: i.material_id ? Number(i.material_id) : null,
    orderItemId: i.order_item_id ? Number(i.order_item_id) : null,
  })), doc, dn.order_id ? Number(dn.order_id) : null, { matchByProduct: true });
}

export const accountingRouter = createRouter({
  // ===== OUTGOING INVOICES =====
  invoiceList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), customerId: z.number().optional(), search: z.string().optional(), type: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: invoices.id, invoiceNumber: invoices.invoiceNumber, customerId: invoices.customerId,
          orderId: invoices.orderId, workOrderId: invoices.workOrderId,
          status: invoices.status, invoiceType: invoices.invoiceType,
          issueDate: invoices.issueDate, dueDate: invoices.dueDate,
          subtotal: invoices.subtotal, vatRate: invoices.vatRate,
          vatAmount: invoices.vatAmount, totalAmount: invoices.totalAmount,
          currency: invoices.currency, notes: invoices.notes,
          eInvoiceId: invoices.eInvoiceId, originalInvoiceId: invoices.originalInvoiceId,
          proformaId: invoices.proformaId, quotationId: invoices.quotationId,
          createdAt: invoices.createdAt,
          customerName: customers.name, customerCompany: customers.company,
        })
        .from(invoices)
        .leftJoin(customers, eq(invoices.customerId, customers.id))
        .orderBy(desc(invoices.createdAt)).limit(listLimit(input as any));
      // про-фактура → фактурата што ја покрива (за копчето „Фактура“ / врската во листата)
      const madeBy = await invoicesForProformas();

      let filtered: any[] = result.map((r: any) => (r.invoiceType === "proforma" ? { ...r, madeInvoice: madeBy.get(Number(r.id)) ?? null } : r));
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.type) filtered = filtered.filter((r: any) => r.invoiceType === input.type);
      if (input?.customerId) filtered = filtered.filter((r: any) => r.customerId === input.customerId);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.invoiceNumber.toLowerCase().includes(s) || r.customerName?.toLowerCase().includes(s));
      }
      return filtered;
    }),

  invoiceById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const inv = await db.select().from(invoices).where(eq(invoices.id, input.id));
      if (!inv[0]) return null;
      const items = await db.select({
        id: documentItems.id,
        documentId: documentItems.documentId,
        documentType: documentItems.documentType,
        description: documentItems.description,
        quantity: documentItems.quantity,
        unit: documentItems.unit,
        unitPrice: documentItems.unitPrice,
        discount: documentItems.discount,
        totalPrice: documentItems.totalPrice,
        vatRate: documentItems.vatRate,
        productId: documentItems.productId,
        serviceId: documentItems.serviceId,
        itemType: documentItems.itemType,
        notes: documentItems.notes,
        createdAt: documentItems.createdAt,
      }).from(documentItems).where(and(eq(documentItems.documentId, input.id), eq(documentItems.documentType, "invoice")));
      const cust = await db.select().from(customers).where(eq(customers.id, inv[0].customerId));
      const i0: any = inv[0];
      const pool = getPool();
      // про-фактура: фактурата направена од неа; фактура: про-фактурата и авансите што се одбиваат
      const madeInvoice = i0.invoiceType === "proforma" ? ((await invoicesForProformas([i0.id])).get(i0.id) ?? null) : null;
      const proforma = i0.proformaId ? ((await pool.query(`SELECT id, invoice_number AS number FROM invoices WHERE id = $1`, [i0.proformaId])).rows[0] ?? null) : null;
      const deliveryNote = i0.deliveryNoteId ? ((await pool.query(`SELECT id, dn_number AS number FROM delivery_notes WHERE id = $1`, [i0.deliveryNoteId])).rows[0] ?? null) : null;
      const original = i0.originalInvoiceId ? ((await pool.query(`SELECT id, invoice_number AS number FROM invoices WHERE id = $1`, [i0.originalInvoiceId])).rows[0] ?? null) : null;
      const advances = i0.invoiceType === "standard" ? await invoiceAdvances(i0) : [];
      // уплати во друга валута без курс за тој ден — не се засметани (фактурата не смее да изгледа платена)
      const warns: PayWarning[] = [];
      if (i0.status !== "cancelled") await paidByDoc(undefined, { docType: "invoice", id: i0.id }, undefined, (w) => warns.push(w));
      const fmt = (n: number) => n.toLocaleString("mk-MK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const paymentWarnings = warns.map((w) => `Уплата од ${fmt(w.amount)} ${w.currency === "MKD" ? "ден." : w.currency} (${w.date.slice(8, 10)}.${w.date.slice(5, 7)}.${w.date.slice(0, 4)}) не е засметана — нема курс за ${[w.currency, w.docCurrency].filter((c) => c !== "MKD").join(" и ")} на тој ден. Внеси го во Финансии → Курсна листа.`);
      return { ...inv[0], items, customer: cust[0] ?? null, madeInvoice, proforma, deliveryNote, original, advances, paymentWarnings };
    }),

  invoiceCreate: publicQuery
    .input(z.object({
      /** нацрт: се игнорира (бројот се доделува при издавање); про-фактура: ако нема — следниот ПФ број; издадена: задолжителен, по ред */
      invoiceNumber: z.string().min(1).optional(),
      customerId: z.number(),
      orderId: z.number().optional(),
      workOrderId: z.number().optional(),
      status: z.enum(["draft", "issued", "sent", "paid", "overdue", "cancelled"]).default("draft"),
      invoiceType: z.enum(["standard", "proforma", "credit_note"]).default("standard"),
      issueDate: z.string(),
      dueDate: z.string().optional(),
      subtotal: z.string().default("0"),
      vatRate: z.string().default("18"),
      vatAmount: z.string().default("0"),
      totalAmount: z.string().default("0"),
      currency: z.string().default("MKD"),
      notes: z.string().optional(),
      salesperson: z.string().max(160).optional(),
      originalInvoiceId: z.number().optional(),
      /** фактура од про-фактура: авансот платен по неа се одбива; една фактура по про-фактура */
      proformaId: z.number().optional(),
      quotationId: z.number().optional(),
      language: z.enum(["mk", "en"]).optional(),
      /** датум на промет (испорака), ако е различен од датумот на издавање */
      supplyDate: ymd.optional(),
      /** основ за ставките со 0% ДДВ */
      vatExemptReason: EXEMPT.optional(),
      items: z.array(invoiceItemInput).optional(),
    }))
    .mutation(async ({ input }) => {
      const kind = seqKindOf(input.invoiceType);
      // Нацрт на фактура / книжно одобрување нема број од низата — го добива при „Издади“ (следниот по ред, со датумот на издавање).
      // Директно издадена (увоз/API): отворен период, број точно следен по ред и збирови што одговараат на ставките.
      // (Хронологијата со датумите се проверува при „Издади“; тука не, за да може увоз на стари фактури по ред.)
      const asDraft = !!kind && input.status === "draft";
      if (kind) {
        await assertOpen(input.issueDate, input.invoiceType === "credit_note" ? "Книжно одобрување" : "Фактура");
        if (!asDraft) {
          if (!input.invoiceNumber) throw new TRPCError({ code: "BAD_REQUEST", message: "Издадена фактура мора да има број" });
          input.invoiceNumber = await assertSequential(kind, input.invoiceNumber, input.issueDate);
          if (input.items?.length) assertTotals({ ...input, invoiceNumber: input.invoiceNumber } as any, input.items);
        }
      }
      if (input.proformaId) {
        if (input.invoiceType !== "standard") throw new TRPCError({ code: "BAD_REQUEST", message: "Од про-фактура се прави само фактура" });
        const pf = await proformaForInvoice(input.proformaId);
        if (pf.customerId !== input.customerId) throw new TRPCError({ code: "BAD_REQUEST", message: `Фактурата мора да е за истиот клиент како про-фактурата ${pf.number}` });
        input.orderId = input.orderId ?? pf.orderId ?? undefined;
        input.quotationId = input.quotationId ?? pf.quotationId ?? undefined;
        input.language = input.language ?? (pf.language === "en" ? "en" : undefined);
      }
      const db = getDb();
      const { items, ...invData } = input;
      const cust = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, invData.customerId));
      if (!cust[0]) throw new Error("Клиентот не постои");
      await assertOrderOfCustomer(invData.orderId, invData.customerId);

      // Готовиот производ излегува од залиха со испратницата; ако нарачката веќе има испратница, фактурата не одзема повторно
      const hasDn = invData.orderId
        ? (await getPool().query(`SELECT 1 FROM delivery_notes WHERE order_id = $1 AND status <> 'cancelled' LIMIT 1`, [invData.orderId])).rows.length > 0
        : false;
      const movesStock = !hasDn && (invData.invoiceType ?? "standard") === "standard";

      // Validate stock for products
      if (items && movesStock) {
        for (const item of items) {
          if (item.itemType === "product" && item.productId) {
            const stock = await db.select().from(finishedGoodsStock).where(eq(finishedGoodsStock.productId, item.productId));
            const totalStock = stock.reduce((sum: any, s: any) => sum + parseFloat(String(s.quantity)), 0);
            const qty = parseFloat(item.quantity);
            if (totalStock < qty) {
              throw new Error(`Нема доволно залиха за ${item.description}. На залиха: ${fmtQty(totalStock)}, потребно: ${fmtQty(qty)}`);
            }
          }
        }
      }

      let result: any;
      const reserved = asDraft ? await reserveDraftId() : null;
      for (let attempt = 0; ; attempt++) {
        // про-фактура без број: следниот ПФ број (бројачот прескокнува зафатени)
        const pfAuto = invData.invoiceType === "proforma" && !input.invoiceNumber;
        if (reserved) invData.invoiceNumber = reserved.number;
        else if (pfAuto) invData.invoiceNumber = await (await import("./counters-helper")).getNextDocNumber("proforma", Number(invData.issueDate.slice(0, 4)) || undefined);
        try {
          result = await db.insert(invoices).values({
            ...invData,
            ...(reserved ? { id: reserved.id } : {}),
            issueDate: new Date(invData.issueDate),
            dueDate: invData.dueDate ? new Date(invData.dueDate) : null,
          } as any);
          break;
        } catch (e: any) {
          const msg = String(e?.message ?? "") + String(e?.constraint ?? "");
          if (/invoices_from_proforma_once/.test(msg)) throw new TRPCError({ code: "BAD_REQUEST", message: "Про-фактурата веќе е фактурирана" });
          if (e?.code === "23505" && pfAuto && attempt < 4) continue;
          if (e?.code === "23505") throw new TRPCError({ code: "BAD_REQUEST", message: `Бројот ${invData.invoiceNumber} веќе постои — отвори ја формата повторно за следниот број` });
          throw e;
        }
      }
      const insertId = Number(result[0].insertId);

      if (items && items.length > 0) {
        await db.insert(documentItems).values(items.map(i => ({
          description: i.description,
          quantity: i.quantity,
          unit: i.unit,
          unitPrice: i.unitPrice,
          discount: i.discount,
          totalPrice: i.totalPrice,
          vatRate: i.vatRate,
          notes: i.notes,
          productId: i.productId,
          serviceId: i.serviceId,
          itemType: i.itemType,
          documentId: insertId,
          documentType: "invoice" as const,
        })));
      }

      // Deduct stock for products when invoice is issued
      if (items && movesStock && invData.status === "issued") {
        for (const item of items) {
          if (item.itemType === "product" && item.productId) {
            const stockEntries = await db.select().from(finishedGoodsStock)
              .where(eq(finishedGoodsStock.productId, item.productId))
              .orderBy(finishedGoodsStock.id);

            let remainingQty = parseFloat(item.quantity);
            for (const entry of stockEntries) {
              if (remainingQty <= 0) break;
              const entryQty = parseFloat(String(entry.quantity));
              const deduct = Math.min(entryQty, remainingQty);
              await db.update(finishedGoodsStock)
                .set({ quantity: String(entryQty - deduct) })
                .where(eq(finishedGoodsStock.id, entry.id));
              remainingQty -= deduct;
            }
          }
        }
      }

      await logAudit({ action: "CREATE", entityType: "invoice", entityId: insertId, description: `Креирана ${invData.invoiceType === "proforma" ? "про-фактура" : asDraft ? "фактура (нацрт)" : "фактура"} ${invData.invoiceNumber}${input.proformaId ? " од про-фактура" : ""}` });
      return { success: true, id: insertId, invoiceNumber: invData.invoiceNumber as string };
    }),

  invoiceUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      status: z.enum(["draft", "issued", "sent", "partial", "paid", "overdue", "cancelled"]).optional(),
      dueDate: z.string().optional(),
      notes: z.string().optional(),
      /** ЕЦД за извоз — доказ, не менува книжење (смее и по заклучувањето) */
      customsDeclaration: z.string().max(60).nullable().optional(),
      customsDate: z.string().nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      if (data.status) {
        const cur0: any = (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
        // Издавањето оди само преку „Издади“ (број, датум по ред, ставки, ДДВ, залиха); издадена не се враќа во нацрт
        if (cur0 && cur0.invoiceType !== "proforma" && data.status !== cur0.status) {
          if (cur0.status === "draft" && data.status !== "cancelled")
            throw new TRPCError({ code: "BAD_REQUEST", message: `Нацртот ${cur0.invoiceNumber} се издава само со копчето „Издади“ — тогаш добива број и се проверуваат датумот, ставките и залихата` });
          if (data.status === "draft")
            throw new TRPCError({ code: "BAD_REQUEST", message: `${cur0.invoiceType === "credit_note" ? "Книжното одобрување" : "Фактурата"} ${cur0.invoiceNumber} е издадена и не се враќа во нацрт — исправка со книжно одобрување (сторно)` });
        }
        const affectsBooks = cur0 && cur0.invoiceType !== "proforma" && (data.status === "cancelled" || data.status === "draft" || cur0.status === "draft" || cur0.status === "cancelled") && data.status !== cur0.status;
        if (affectsBooks) await assertOpen(cur0.issueDate, `Фактура ${cur0.invoiceNumber}`);
      }
      const updateData: any = { ...data };
      if (data.dueDate) updateData.dueDate = new Date(data.dueDate);
      await db.update(invoices).set(updateData).where(eq(invoices.id, id));
      // откажана фактура што ги изнела производите од залиха (без испратница) → назад на залиха и на нарачката
      if (data.status === "cancelled") await undoInvoiceStock(id);
      // Платено/делумно се изведува од уплатите; рачно „Платена“ останува (на пр. компензација)
      if (data.status && data.status !== "paid") await refreshPaymentStatus("invoice", id);
      const cur: any = (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
      if (cur?.invoiceType === "credit_note" && cur.originalInvoiceId) await refreshPaymentStatus("invoice", Number(cur.originalInvoiceId));
      return { success: true };
    }),

  /**
   * Уредување нацрт (фактура, книжно одобрување или про-фактура пред издавање): клиент, датуми, валута, јазик, нарачка, ставки.
   * Збировите се пресметуваат од ставките. Клиентот не се менува кај нацрт од про-фактура или испратница.
   */
  invoiceDraftUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      customerId: z.number().optional(),
      issueDate: ymd.optional(),
      dueDate: ymd.nullable().optional(),
      supplyDate: ymd.nullable().optional(),
      currency: z.string().min(3).max(3).optional(),
      notes: z.string().nullable().optional(),
      language: z.enum(["mk", "en"]).optional(),
      orderId: z.number().nullable().optional(),
      vatExemptReason: EXEMPT.nullable().optional(),
      items: z.array(invoiceItemInput).min(1).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const inv: any = (await db.select().from(invoices).where(eq(invoices.id, input.id)))[0];
      if (!inv) throw new TRPCError({ code: "NOT_FOUND", message: "Фактурата не постои" });
      if (inv.status !== "draft") throw new TRPCError({ code: "BAD_REQUEST", message: `${inv.invoiceNumber} е издадена и не се менува — исправка со книжно одобрување (сторно)` });
      const customerId = input.customerId ?? Number(inv.customerId);
      if (customerId !== Number(inv.customerId)) {
        if (inv.proformaId) throw new TRPCError({ code: "BAD_REQUEST", message: "Нацртот е од про-фактура — клиентот мора да остане ист" });
        if (inv.deliveryNoteId) throw new TRPCError({ code: "BAD_REQUEST", message: "Нацртот е од испратница — клиентот мора да остане ист" });
        if (inv.originalInvoiceId) throw new TRPCError({ code: "BAD_REQUEST", message: "Книжното одобрување е за фактура на истиот клиент" });
        if (!(await db.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId)))[0]) throw new TRPCError({ code: "BAD_REQUEST", message: "Клиентот не постои" });
      }
      if (input.currency && input.currency !== inv.currency && inv.proformaId) throw new TRPCError({ code: "BAD_REQUEST", message: "Валутата е од про-фактурата и не се менува" });
      const orderId = input.orderId === undefined ? (inv.orderId ?? null) : input.orderId;
      await assertOrderOfCustomer(orderId, customerId);
      const issueDate = input.issueDate ?? iso(inv.issueDate);
      const dueDate = input.dueDate === undefined ? (inv.dueDate ? iso(inv.dueDate) : null) : input.dueDate;
      if (dueDate && dueDate < issueDate) throw new TRPCError({ code: "BAD_REQUEST", message: "Рокот за плаќање не смее да е пред датумот на издавање" });
      const upd: any = {
        customerId, orderId, issueDate, dueDate,
        supplyDate: input.supplyDate === undefined ? (inv.supplyDate ? iso(inv.supplyDate) : null) : input.supplyDate,
        currency: input.currency ?? inv.currency,
        notes: input.notes === undefined ? inv.notes : input.notes,
        language: input.language ?? inv.language,
        vatExemptReason: input.vatExemptReason === undefined ? inv.vatExemptReason : input.vatExemptReason,
        updatedAt: new Date(),
      };
      if (input.items) {
        const { totalsOf } = await import("./invoice-flow");
        const t = totalsOf(input.items.map((i) => ({ totalPrice: Number(i.totalPrice) || 0, vatRate: Number(i.vatRate) || 0 })));
        Object.assign(upd, { subtotal: t.subtotal.toFixed(2), vatAmount: t.vat.toFixed(2), totalAmount: t.total.toFixed(2), vatRate: t.vatRate.toFixed(2) });
      }
      // само ако е уште нацрт (паралелно издавање)
      const r = await db.update(invoices).set(upd).where(and(eq(invoices.id, inv.id), eq(invoices.status, "draft"))).returning({ id: invoices.id });
      if (!r.length) throw new TRPCError({ code: "CONFLICT", message: `${inv.invoiceNumber} веќе е издадена` });
      if (input.items) {
        await db.delete(documentItems).where(and(eq(documentItems.documentId, inv.id), eq(documentItems.documentType, "invoice")));
        await db.insert(documentItems).values(input.items.map((i) => ({ ...i, documentId: inv.id, documentType: "invoice" as const })));
      }
      await logAudit({ action: "UPDATE", entityType: "invoice", entityId: inv.id, description: `Изменет нацрт ${inv.invoiceNumber}` });
      return { success: true, id: inv.id };
    }),

  /**
   * Нацрт → издадена. Дури тогаш фактурата е во главната книга, ДДВ, побарувањата и наплатата.
   * Проверки: отворен период, датум по ред со бројот, ставки и ДДВ, залиха на готови производи (без испратница).
   */
  invoiceIssue: publicQuery
    .input(z.object({
      id: z.number(),
      issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const inv: any = (await db.select().from(invoices).where(eq(invoices.id, input.id)))[0];
      if (!inv) throw new TRPCError({ code: "NOT_FOUND", message: "Фактурата не постои" });
      const label = inv.invoiceType === "proforma" ? "Про-фактурата" : inv.invoiceType === "credit_note" ? "Книжното одобрување" : "Фактурата";
      if (inv.status !== "draft") throw new TRPCError({ code: "BAD_REQUEST", message: `${label} ${inv.invoiceNumber} веќе е издадена` });
      const date = input.issueDate ?? iso(inv.issueDate);
      const due = input.dueDate === undefined ? (inv.dueDate ? iso(inv.dueDate) : null) : input.dueDate;
      const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
      if (date > mkToday()) throw new TRPCError({ code: "BAD_REQUEST", message: `Датумот на издавање ${dmy(date)} е во иднина` });
      if (due && due < date) throw new TRPCError({ code: "BAD_REQUEST", message: "Рокот за плаќање не смее да е пред датумот на издавање" });
      const items = await db.select().from(documentItems).where(and(eq(documentItems.documentId, inv.id), eq(documentItems.documentType, "invoice")));
      const kind = seqKindOf(inv.invoiceType);
      if (kind) {
        await assertOpen(date, `${label} ${inv.invoiceNumber}`);
        if (inv.invoiceType === "standard" && !items.length) throw new TRPCError({ code: "BAD_REQUEST", message: `${label} ${inv.invoiceNumber} нема ставки` });
        if (!(Math.abs(Number(inv.totalAmount)) > 0)) throw new TRPCError({ code: "BAD_REQUEST", message: `${label} ${inv.invoiceNumber} е на нула` });
        assertTotals(inv, items);
      }
      // готовите производи излегуваат од залиха со издавањето, освен ако нарачката веќе има испратница;
      // испорачаното се запишува и на нарачката, за подоцнежна испратница да не ги одземе уште еднаш
      const movesStock = inv.invoiceType === "standard" && !inv.deliveryNoteId && !(await orderHasDeliveryNote(inv.orderId));
      const { linkOrderItems, checkSaleStock, applySaleStock, refreshOrderDeliveryStatus } = await import("./sales-stock");
      const saleLines = movesStock ? items.filter((i: any) => i.itemType === "product" && i.productId).map((i: any) => ({
        itemId: Number(i.id), description: String(i.description), quantity: Number(i.quantity) || 0, itemType: "product",
        productId: Number(i.productId), orderItemId: null as number | null,
      })) : [];
      if (saleLines.length) {
        await linkOrderItems(saleLines, inv.orderId);
        await checkSaleStock(saleLines, inv.orderId);
      }
      // Нацрт без број: го добива следниот број по ред за годината на датумот на издавање.
      // Ако двајца издаваат истовремено, вториот добива дупликат (UNIQUE) → нов обид со следниот број.
      const assign = !!kind && isDraftNumber(inv.invoiceNumber);
      let number: string = inv.invoiceNumber;
      for (let attempt = 0; ; attempt++) {
        if (assign) number = await nextSequential(kind!, Number(date.slice(0, 4)));
        if (kind) await assertChronology(inv.invoiceType, number, date, inv.id);
        try {
          const upd = await getPool().query(`UPDATE invoices SET status = 'issued', invoice_number = $4, issue_date = $2, due_date = $3, updated_at = now() WHERE id = $1 AND status = 'draft'`, [inv.id, date, due, number]);
          if (!upd.rowCount) throw new TRPCError({ code: "CONFLICT", message: `${label} ${inv.invoiceNumber} веќе е издадена` });
          break;
        } catch (e: any) {
          if (assign && e?.code === "23505" && attempt < 4) continue;
          throw e;
        }
      }
      if (saleLines.length) {
        await applySaleStock(saleLines, { docType: "invoice", docId: inv.id, number });
        for (const l of saleLines) if (l.orderItemId) await getPool().query(`UPDATE document_items SET order_item_id = $1 WHERE id = $2`, [l.orderItemId, l.itemId]);
        await getPool().query(`UPDATE invoices SET stock_moved = true WHERE id = $1`, [inv.id]);
        await refreshOrderDeliveryStatus(inv.orderId);
      }
      await refreshPaymentStatus("invoice", inv.id);
      await logAudit({ action: "CONFIRM", entityType: "invoice", entityId: inv.id, description: `Издадена ${inv.invoiceType === "proforma" ? "про-фактура" : inv.invoiceType === "credit_note" ? "книжно одобрување" : "фактура"} ${number} (${dmy(date)})${assign ? ` — нацрт ${inv.invoiceNumber}` : ""}` });
      return { success: true, invoiceNumber: number };
    }),

  invoiceDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await assertNoPayments("invoice", input.id);
      const cur: any = (await db.select().from(invoices).where(eq(invoices.id, input.id)))[0];
      if (cur && cur.invoiceType !== "proforma") {
        // Издадена фактура не се брише: се откажува или сторнира со книжно одобрување (бројот останува)
        if (cur.status !== "draft") throw new TRPCError({ code: "BAD_REQUEST", message: `${cur.invoiceType === "credit_note" ? "Книжното одобрување" : "Фактурата"} ${cur.invoiceNumber} е издадена и не се брише — откажи ја или издади книжно одобрување (сторно)` });
        if (!(await isLastInSequence(cur.invoiceType === "credit_note" ? "creditNote" : "invoice", cur.invoiceNumber)))
          throw new TRPCError({ code: "BAD_REQUEST", message: `Нацртот ${cur.invoiceNumber} не е последен број — бришењето би оставило празнина. Откажи го наместо да го бришеш (копче „Откажи нацрт“ во деталите).` });
        await assertOpen(cur.issueDate, `Фактура ${cur.invoiceNumber}`);
      }
      await db.delete(documentItems).where(and(eq(documentItems.documentId, input.id), eq(documentItems.documentType, "invoice")));
      await db.delete(invoices).where(eq(invoices.id, input.id));
      if (cur?.invoiceType === "credit_note" && cur.originalInvoiceId) await refreshPaymentStatus("invoice", Number(cur.originalInvoiceId));
      return { success: true };
    }),

  // ===== INCOMING INVOICES =====
  incomingInvoiceList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), supplierId: z.number().optional(), search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: incomingInvoices.id, supplierInvoiceNumber: incomingInvoices.supplierInvoiceNumber,
          supplierId: incomingInvoices.supplierId, poId: incomingInvoices.poId, receiptId: incomingInvoices.receiptId,
          status: incomingInvoices.status, issueDate: incomingInvoices.issueDate,
          receivedDate: incomingInvoices.receivedDate, dueDate: incomingInvoices.dueDate,
          subtotal: incomingInvoices.subtotal, vatRate: incomingInvoices.vatRate,
          vatAmount: incomingInvoices.vatAmount, totalAmount: incomingInvoices.totalAmount,
          currency: incomingInvoices.currency, notes: incomingInvoices.notes, expenseAccount: incomingInvoices.expenseAccount,
          // само дали има прилог — самата датотека се зема со documentFile кога се отвора
          hasFile: sql<boolean>`COALESCE(${incomingInvoices.fileUrl}, '') <> ''`, createdAt: incomingInvoices.createdAt,
          supplierName: suppliers.name,
        })
        .from(incomingInvoices)
        .leftJoin(suppliers, eq(incomingInvoices.supplierId, suppliers.id))
        .orderBy(desc(incomingInvoices.createdAt)).limit(listLimit(input as any));

      let filtered = result;
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.supplierId) filtered = filtered.filter((r: any) => r.supplierId === input.supplierId);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.supplierInvoiceNumber.toLowerCase().includes(s) || r.supplierName?.toLowerCase().includes(s));
      }
      return filtered;
    }),

  /** Прикачена датотека (PDF/слика) на документ — се зема само кога корисникот ја отвора. */
  documentFile: publicQuery
    .input(z.object({ kind: z.enum(["incoming_invoice", "receipt", "email_invoice", "parsed_invoice"]), id: z.number() }))
    .query(async ({ input }) => {
      const t = { incoming_invoice: ["incoming_invoices", "file_url"], receipt: ["receipts", "file_url"], email_invoice: ["email_invoices", "pdf_base64"], parsed_invoice: ["parsed_invoices", "file_url"] }[input.kind];
      const r = (await getPool().query(`SELECT ${t[1]} AS f FROM ${t[0]} WHERE id = $1`, [input.id])).rows[0];
      const raw = String(r?.f ?? "");
      if (!raw) return null;
      const m = raw.match(/^data:([^;]+);base64,(.*)$/s);
      return m ? { mime: m[1], base64: m[2] } : { mime: "application/pdf", base64: raw };
    }),

  incomingInvoiceById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const inv = await db.select().from(incomingInvoices).where(eq(incomingInvoices.id, input.id));
      if (!inv[0]) return null;
      const items = await db.select().from(documentItems).where(and(eq(documentItems.documentId, input.id), eq(documentItems.documentType, "incoming_invoice")));
      const sup = await db.select().from(suppliers).where(eq(suppliers.id, inv[0].supplierId));
      return { ...inv[0], items, supplier: sup[0] ?? null };
    }),

  // Предлог конто за нова влезна фактура (за формата)
  incomingAccountSuggest: publicQuery
    .input(z.object({ supplierId: z.number().optional(), text: z.string().max(2000).optional() }))
    .query(async ({ input }) => {
      const db = getDb();
      const sup: any = input.supplierId ? (await db.select().from(suppliers).where(eq(suppliers.id, input.supplierId)))[0] : null;
      return guessExpenseAccount(sup?.defaultExpenseAccount, [sup?.name, input.text].filter(Boolean).join(" "));
    }),

  // Влезни фактури каде програмата не знае што е купено -- операторот одговара со обични зборови
  incomingAccountReview: publicQuery.query(async () => {
    const rows = (await getPool().query(`SELECT ii.id, ii.supplier_invoice_number, ii.total_amount, ii.currency, ii.received_date, ii.expense_account, ii.notes,
        s.id AS supplier_id, s.name AS supplier, s.default_expense_account,
        (SELECT string_agg(d.description, ' · ') FROM document_items d WHERE d.document_type = 'incoming_invoice' AND d.document_id = ii.id) AS items
      FROM incoming_invoices ii LEFT JOIN suppliers s ON s.id = ii.supplier_id
      WHERE COALESCE(ii.account_confirmed, false) = false AND ii.status <> 'cancelled'
      ORDER BY ii.received_date DESC, ii.id DESC LIMIT 200`)).rows as any[];
    return rows
      .filter(r => !guessExpenseAccount(r.default_expense_account, [r.supplier, r.notes, r.items].filter(Boolean).join(" ")).sure)
      .map(r => ({ id: Number(r.id), number: r.supplier_invoice_number, supplierId: r.supplier_id ? Number(r.supplier_id) : null, supplier: r.supplier,
        total: Number(r.total_amount), currency: r.currency, date: r.received_date, items: r.items ?? "", notes: r.notes ?? "" }));
  }),

  incomingInvoiceCreate: publicQuery
    .input(z.object({
      supplierInvoiceNumber: z.string().min(1),
      supplierId: z.number(),
      poId: z.number().optional(),
      receiptId: z.number().optional(),
      status: z.enum(["received", "verified", "paid", "disputed", "cancelled"]).default("received"),
      issueDate: z.string().optional(),
      receivedDate: z.string(),
      dueDate: z.string().optional(),
      subtotal: z.string().default("0"),
      vatRate: z.string().default("18"),
      vatAmount: z.string().default("0"),
      totalAmount: z.string().default("0"),
      currency: z.string().default("MKD"),
      notes: z.string().optional(),
      fileUrl: z.string().optional(),
      expenseAccount: z.string().max(10).optional(),
      /** ДДВ период: кога фактурата е примена (по правило) — во тој месец се пријавува */
      vatDate: z.string().optional(),
      /** услуга од странски добавувач: ДДВ го пресметуваме ние (vatAmount на фактурата е 0) */
      reverseCharge: z.boolean().default(false),
      items: z.array(z.object({
        description: z.string().min(1),
        quantity: z.string(),
        unit: z.string().default("ком"),
        unitPrice: z.string(),
        discount: z.string().default("0"),
        totalPrice: z.string(),
        vatRate: z.string().default("18"),
        notes: z.string().optional(),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { items, ...invData } = input;
      invData.vatDate = invData.vatDate || invData.receivedDate;
      await assertOpen(invData.vatDate, "Влезна фактура");
      checkIncomingVat(invData, items);
      // Конто: избрано -> последно кај добавувачот -> предлог од текстот -> „набавки“ (310)
      const sup: any = (await db.select().from(suppliers).where(eq(suppliers.id, invData.supplierId)))[0];
      if (!sup) throw new Error("Добавувачот не постои");
      const chosen = !!invData.expenseAccount;
      if (!chosen) {
        const g = guessExpenseAccount(sup.defaultExpenseAccount, [sup.name, invData.notes, ...(items ?? []).map(i => i.description)].join(" "));
        invData.expenseAccount = g.account ?? undefined; // несигурно -> празно, чека одговор (во меѓувреме 310)
      }
      (invData as any).accountConfirmed = chosen;
      if (chosen) await db.update(suppliers).set({ defaultExpenseAccount: input.expenseAccount } as any).where(eq(suppliers.id, sup.id));
      const result = await db.insert(incomingInvoices).values({
        ...invData,
        issueDate: invData.issueDate ? new Date(invData.issueDate) : null,
        receivedDate: new Date(invData.receivedDate),
        vatDate: invData.vatDate,
        dueDate: invData.dueDate ? new Date(invData.dueDate) : null,
      } as any);
      const insertId = Number(result[0].insertId);
      if (items && items.length > 0) {
        await db.insert(documentItems).values(items.map(i => ({ ...i, documentId: insertId, documentType: "incoming_invoice" as const })));
      }
      return { success: true, id: insertId };
    }),

  incomingInvoiceUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      status: z.enum(["received", "verified", "partial", "paid", "disputed", "cancelled"]).optional(),
      notes: z.string().optional(),
      expenseAccount: z.string().max(10).optional(),
      vatDate: z.string().optional(),
      /** да се запамети изборот кај добавувачот (следниот пат не прашува) */
      rememberForSupplier: z.boolean().default(true),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, rememberForSupplier, ...data } = input;
      const cur0: any = (await db.select().from(incomingInvoices).where(eq(incomingInvoices.id, id)))[0];
      if (!cur0) throw new TRPCError({ code: "NOT_FOUND", message: "Фактурата не постои" });
      // промена што влијае на книжењето (конто, откажување, ДДВ период) — само во отворен период, и стариот и новиот датум
      const booked = (data.expenseAccount && data.expenseAccount !== cur0.expenseAccount) || (data.vatDate && iso(data.vatDate) !== iso(cur0.vatDate))
        || (data.status && (data.status === "cancelled" || cur0.status === "cancelled") && data.status !== cur0.status);
      if (booked) {
        await assertOpen(cur0.vatDate ?? cur0.issueDate ?? cur0.receivedDate, `Влезна фактура ${cur0.supplierInvoiceNumber}`);
        if (data.vatDate) await assertOpen(data.vatDate, "Нов ДДВ период");
      }
      await db.update(incomingInvoices).set({ ...data, ...(data.expenseAccount ? { accountConfirmed: true } : {}) } as any).where(eq(incomingInvoices.id, id));
      if (data.expenseAccount && rememberForSupplier) {
        const inv: any = (await db.select().from(incomingInvoices).where(eq(incomingInvoices.id, id)))[0];
        if (inv) await db.update(suppliers).set({ defaultExpenseAccount: data.expenseAccount } as any).where(eq(suppliers.id, inv.supplierId));
      }
      if (data.status && data.status !== "paid") await refreshPaymentStatus("incoming_invoice", id);
      return { success: true };
    }),

  incomingInvoiceDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await assertNoPayments("incoming_invoice", input.id);
      const cur0: any = (await db.select().from(incomingInvoices).where(eq(incomingInvoices.id, input.id)))[0];
      if (cur0) await assertOpen(cur0.vatDate ?? cur0.issueDate ?? cur0.receivedDate, `Влезна фактура ${cur0.supplierInvoiceNumber}`);
      await db.delete(documentItems).where(and(eq(documentItems.documentId, input.id), eq(documentItems.documentType, "incoming_invoice")));
      await db.delete(incomingInvoices).where(eq(incomingInvoices.id, input.id));
      return { success: true };
    }),

  // ===== RECEIPTS =====
  receiptList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: receipts.id, receiptNumber: receipts.receiptNumber,
          supplierId: receipts.supplierId, poId: receipts.poId,
          warehouseId: receipts.warehouseId, status: receipts.status,
          receiptDate: receipts.receiptDate, supplierDocNumber: receipts.supplierDocNumber,
          transportCost: receipts.transportCost, customsCost: receipts.customsCost,
          otherCost: receipts.otherCost, totalAmount: receipts.totalAmount,
          notes: receipts.notes, hasFile: sql<boolean>`COALESCE(${receipts.fileUrl}, '') <> ''`, createdAt: receipts.createdAt,
          supplierName: suppliers.name,
        })
        .from(receipts)
        .leftJoin(suppliers, eq(receipts.supplierId, suppliers.id))
        .orderBy(desc(receipts.createdAt)).limit(listLimit(input as any));

      let filtered = result;
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.receiptNumber.toLowerCase().includes(s) || r.supplierName?.toLowerCase().includes(s));
      }
      return filtered;
    }),

  receiptById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const r = await db.select().from(receipts).where(eq(receipts.id, input.id));
      if (!r[0]) return null;
      const items = await db
        .select({
          id: receiptItems.id, receiptId: receiptItems.receiptId,
          materialId: receiptItems.materialId, quantity: receiptItems.quantity,
          unit: receiptItems.unit, unitPrice: receiptItems.unitPrice,
          totalPrice: receiptItems.totalPrice, landedCostAlloc: receiptItems.landedCostAlloc,
          vatRate: receiptItems.vatRate, notes: receiptItems.notes,
          heatNumber: receiptItems.heatNumber, certNumber: receiptItems.certNumber, certStandard: receiptItems.certStandard, certUrl: receiptItems.certUrl,
          materialName: materials.name, materialCode: materials.code, unitLabel: materials.unit,
        })
        .from(receiptItems)
        .leftJoin(materials, eq(receiptItems.materialId, materials.id))
        .where(eq(receiptItems.receiptId, input.id));
      const sup = r[0].supplierId
        ? await db.select().from(suppliers).where(eq(suppliers.id, r[0].supplierId))
        : [];
      return { ...r[0], items, supplier: sup[0] ?? null };
    }),

  receiptCreate: publicQuery
    .input(z.object({
      receiptNumber: z.string().min(1),
      supplierId: z.number().optional(),
      poId: z.number().optional(),
      warehouseId: z.number(),
      status: z.enum(["draft", "confirmed", "cancelled"]).default("draft"),
      receiptDate: z.string(),
      supplierDocNumber: z.string().optional(),
      transportCost: z.string().default("0"),
      customsCost: z.string().default("0"),
      otherCost: z.string().default("0"),
      totalAmount: z.string().default("0"),
      notes: z.string().optional(),
      fileUrl: z.string().optional(),
      items: z.array(z.object({
        materialId: z.number(),
        quantity: z.string(),
        unit: z.string(),
        unitPrice: z.string(),
        totalPrice: z.string(),
        landedCostAlloc: z.string().default("0"),
        vatRate: z.string().default("18"),
        heatNumber: z.string().optional(),
        certNumber: z.string().optional(),
        certStandard: z.string().optional(),
        certUrl: z.string().optional(),
        notes: z.string().optional(),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("receipt", input.receiptNumber).catch(() => {});
      }
      const db = getDb();
      const { items, ...data } = input;
      if (data.poId) {
        const po: any = (await getPool().query(`SELECT supplier_id, status, po_number FROM purchase_orders WHERE id = $1`, [data.poId])).rows[0];
        if (!po) throw new Error("Набавната нарачка не постои");
        if (po.status === "cancelled") throw new Error(`Нарачката ${po.po_number} е откажана`);
        if (!data.supplierId) data.supplierId = Number(po.supplier_id);
      }
      // Износ = збир на ставките (порано остануваше 0)
      const itemsTotal = (items ?? []).reduce((a, i) => a + (parseFloat(i.totalPrice) || 0), 0);
      if (!(parseFloat(data.totalAmount) > 0) && itemsTotal > 0) data.totalAmount = itemsTotal.toFixed(2);
      const result = await db.insert(receipts).values({
        ...data,
        receiptDate: new Date(data.receiptDate),
        supplierId: data.supplierId ?? null,
        poId: data.poId ?? null,
      } as any);
      const insertId = Number(result[0].insertId);
      if (items && items.length > 0) {
        await db.insert(receiptItems).values(items.map(i => ({ ...i, receiptId: insertId })));
      }
      return { success: true, id: insertId };
    }),

  // Измена на приемница во нацрт (заглавје + ставки); потврдената не се менува -- залихата е веќе зголемена
  receiptEdit: publicQuery
    .input(z.object({
      id: z.number(),
      receiptNumber: z.string().min(1),
      supplierId: z.number().nullable().optional(),
      poId: z.number().nullable().optional(),
      warehouseId: z.number(),
      receiptDate: z.string(),
      supplierDocNumber: z.string().optional(),
      transportCost: z.string().default("0"),
      customsCost: z.string().default("0"),
      otherCost: z.string().default("0"),
      notes: z.string().optional(),
      items: z.array(z.object({
        materialId: z.number(), quantity: z.string(), unit: z.string(), unitPrice: z.string(), totalPrice: z.string(),
        landedCostAlloc: z.string().default("0"), vatRate: z.string().default("18"),
        heatNumber: z.string().optional(), certNumber: z.string().optional(), certStandard: z.string().optional(), certUrl: z.string().optional(), notes: z.string().optional(),
      })),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const cur: any = (await db.select().from(receipts).where(eq(receipts.id, input.id)))[0];
      if (!cur) throw new Error("Приемницата не постои");
      if (cur.status !== "draft") throw new Error("Само приемница во нацрт може да се менува — потврдената веќе ја зголемила залихата");
      const dup: any = (await db.select().from(receipts).where(eq(receipts.receiptNumber, input.receiptNumber)))[0];
      if (dup && dup.id !== input.id) throw new Error(`Бројот ${input.receiptNumber} веќе постои`);
      const { id, items, ...data } = input;
      const total = items.reduce((a, i) => a + (parseFloat(i.totalPrice) || 0), 0);
      await db.update(receipts).set({ ...data, receiptDate: new Date(data.receiptDate), supplierId: data.supplierId ?? null, poId: data.poId ?? null,
        totalAmount: total.toFixed(2) } as any).where(eq(receipts.id, id));
      await db.delete(receiptItems).where(eq(receiptItems.receiptId, id));
      if (items.length) await db.insert(receiptItems).values(items.map(i => ({ ...i, receiptId: id })) as any);
      await logAudit({ action: "UPDATE", entityType: "receipt", entityId: id, description: `Изменета приемница ${input.receiptNumber}` }).catch(() => {});
      return { success: true };
    }),

  receiptUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      status: z.enum(["draft", "confirmed", "cancelled"]).optional(),
      supplierDocNumber: z.string().optional(),
      transportCost: z.string().optional(),
      customsCost: z.string().optional(),
      otherCost: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      const rc: any = (await db.select().from(receipts).where(eq(receipts.id, id)))[0];
      if (!rc) throw new TRPCError({ code: "NOT_FOUND", message: "Приемницата не постои" });
      // статусот го менува потврдувањето (тогаш влегува залихата); потврдена не се враќа и не се откажува
      if (data.status && data.status !== rc.status) {
        if (data.status === "confirmed") throw new TRPCError({ code: "BAD_REQUEST", message: `Приемницата ${rc.receiptNumber} се потврдува со „Потврди“ — тогаш влегува залихата` });
        if (rc.status === "confirmed") throw new TRPCError({ code: "BAD_REQUEST", message: `Приемницата ${rc.receiptNumber} е потврдена — залихата е веќе зголемена. За грешка направете корекција на залихата.` });
      }
      if (rc.status === "confirmed" && (data.transportCost !== undefined || data.customsCost !== undefined || data.otherCost !== undefined))
        throw new TRPCError({ code: "BAD_REQUEST", message: `Приемницата ${rc.receiptNumber} е потврдена — трошоците (превоз, царина) не се менуваат` });
      await db.update(receipts).set(data).where(eq(receipts.id, id));
      return { success: true };
    }),

  receiptDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const rc: any = (await db.select().from(receipts).where(eq(receipts.id, input.id)))[0];
      if (rc?.status === "confirmed") throw new Error("Потврдена приемница не може да се брише — залихата е веќе зголемена. Направи корекција на залихата.");
      await db.delete(receiptItems).where(eq(receiptItems.receiptId, input.id));
      await db.delete(receipts).where(eq(receipts.id, input.id));
      return { success: true };
    }),

  // ===== DELIVERY NOTES =====
  deliveryNoteList: publicQuery
    .input(z.object({ limit: z.number().int().min(1).optional(), status: z.string().optional(), search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: deliveryNotes.id, dnNumber: deliveryNotes.dnNumber,
          customerId: deliveryNotes.customerId, orderId: deliveryNotes.orderId,
          status: deliveryNotes.status, issueDate: deliveryNotes.issueDate,
          deliveryDate: deliveryNotes.deliveryDate, totalItems: deliveryNotes.totalItems,
          notes: deliveryNotes.notes, createdAt: deliveryNotes.createdAt,
          customerName: customers.name, customerCompany: customers.company,
        })
        .from(deliveryNotes)
        .leftJoin(customers, eq(deliveryNotes.customerId, customers.id))
        .orderBy(desc(deliveryNotes.createdAt)).limit(listLimit(input as any));

      // фактура по испратницата, или фактура за целата нарачка (тогаш испратницата не се фактурира посебно)
      const ids = result.map((r: any) => Number(r.id));
      const inv = ids.length ? (await getPool().query(`SELECT d.id AS dn_id, i.id, i.invoice_number, i.status, (i.delivery_note_id IS NULL) AS whole_order
        FROM delivery_notes d JOIN LATERAL (SELECT i.* FROM invoices i WHERE i.invoice_type = 'standard' AND i.status <> 'cancelled'
          AND (i.delivery_note_id = d.id OR (d.order_id IS NOT NULL AND i.order_id = d.order_id AND i.delivery_note_id IS NULL))
          ORDER BY (i.delivery_note_id = d.id) DESC NULLS LAST, i.id LIMIT 1) i ON true WHERE d.id = ANY($1::int[])`, [ids])).rows : [];
      const invBy = new Map(inv.map((r: any) => [Number(r.dn_id), { id: Number(r.id), number: String(r.invoice_number), status: String(r.status), wholeOrder: !!r.whole_order }]));
      let filtered: any[] = result.map((r: any) => ({ ...r, invoice: invBy.get(Number(r.id)) ?? null }));
      if (input?.status) filtered = filtered.filter((r: any) => r.status === input.status);
      if (input?.search) {
        const s = input.search.toLowerCase();
        filtered = filtered.filter((r: any) => r.dnNumber.toLowerCase().includes(s) || r.customerName?.toLowerCase().includes(s));
      }
      return filtered;
    }),

  /**
   * Фактура по испратница (делумна испорака → делумна фактура): нацрт со испорачаните количини.
   * Цена: од ставката на испратницата, инаку од нарачката (ставката, производот или описот); ДДВ и валута од понудата.
   * Не смее ако испратницата е веќе фактурирана или ако нарачката е фактурирана во целост. Залихата не се менува (ја одзема испратницата).
   */
  deliveryNoteToInvoice: publicQuery
    .input(z.object({ deliveryNoteId: z.number() }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const pool = getPool();
      const dn: any = (await db.select().from(deliveryNotes).where(eq(deliveryNotes.id, input.deliveryNoteId)))[0];
      if (!dn) throw new TRPCError({ code: "NOT_FOUND", message: "Испратницата не постои" });
      if (dn.status === "cancelled") throw new TRPCError({ code: "BAD_REQUEST", message: `Испратницата ${dn.dnNumber} е откажана` });
      const done = (await pool.query(`SELECT invoice_number, delivery_note_id FROM invoices WHERE invoice_type = 'standard' AND status <> 'cancelled'
        AND (delivery_note_id = $1 OR ($2::bigint IS NOT NULL AND order_id = $2 AND delivery_note_id IS NULL)) ORDER BY (delivery_note_id = $1) DESC NULLS LAST LIMIT 1`, [dn.id, dn.orderId ?? null])).rows[0];
      if (done) throw new TRPCError({ code: "BAD_REQUEST", message: done.delivery_note_id
        ? `Испратницата ${dn.dnNumber} веќе е фактурирана со ${done.invoice_number}`
        : `Нарачката е фактурирана во целост со ${done.invoice_number} — испратницата не се фактурира посебно (втора фактура би ја наплатила двапати)` });
      const dnItems = (await db.select().from(documentItems).where(and(eq(documentItems.documentId, dn.id), eq(documentItems.documentType, "delivery_note"))))
        .filter((i: any) => Number(i.quantity) > 0);
      if (!dnItems.length) throw new TRPCError({ code: "BAD_REQUEST", message: `Испратницата ${dn.dnNumber} нема ставки` });
      const { orderPricing, totalsOf, reserveDraftId, dueDateFor } = await import("./invoice-flow");
      const pricing = dn.orderId ? await orderPricing(Number(dn.orderId)) : { quotationId: null, currency: "MKD", vatRate: 18, lines: [] as any[] };
      const used = new Set<number>();
      const missing: string[] = [];
      const lines: { description: string; quantity: string; unit: string; unitPrice: string; totalPrice: string; vatRate: number; productId?: number; itemType: string }[] = dnItems.map((it: any) => {
        const own = Number(it.unitPrice) || 0;
        const oi = pricing.lines.find((l: any) => it.orderItemId && l.orderItemId === Number(it.orderItemId))
          ?? pricing.lines.find((l: any) => !used.has(l.orderItemId) && it.productId && l.productId === Number(it.productId))
          ?? pricing.lines.find((l: any) => !used.has(l.orderItemId) && l.description.trim().toLowerCase() === String(it.description).trim().toLowerCase());
        if (oi) used.add(oi.orderItemId);
        const unitPrice = own > 0 ? own : (oi?.unitPrice ?? 0);
        if (!(unitPrice > 0)) missing.push(String(it.description));
        const qty = Number(it.quantity) || 0;
        return { description: String(it.description), quantity: String(qty), unit: String(it.unit || oi?.unit || "ком"), unitPrice: unitPrice.toFixed(2),
          totalPrice: round2(qty * unitPrice).toFixed(2), vatRate: oi?.vatRate ?? pricing.vatRate, productId: it.productId ?? undefined,
          itemType: it.productId ? "product" : "manual" };
      });
      if (missing.length) throw new TRPCError({ code: "BAD_REQUEST", message: `Нема цена за: ${missing.join(", ")} — ${dn.orderId ? "ставките не се најдени во нарачката" : "испратницата нема нарачка"}. Направи ја фактурата рачно (Нова фактура).` });
      const t = totalsOf(lines.map((l) => ({ totalPrice: Number(l.totalPrice), vatRate: l.vatRate })));
      const today = mkToday();
      await assertOpen(today, "Фактура");
      const draft = await reserveDraftId();
      try {
        await db.insert(invoices).values({
          id: draft.id, invoiceNumber: draft.number, customerId: dn.customerId, orderId: dn.orderId ?? null, quotationId: pricing.quotationId,
          deliveryNoteId: dn.id, invoiceType: "standard", status: "draft",
          issueDate: today, dueDate: await dueDateFor(dn.customerId, today), supplyDate: dn.deliveryDate ? iso(dn.deliveryDate) : iso(dn.issueDate),
          subtotal: t.subtotal.toFixed(2), vatRate: t.vatRate.toFixed(2), vatAmount: t.vat.toFixed(2), totalAmount: t.total.toFixed(2),
          currency: pricing.currency, notes: `По испратница ${dn.dnNumber}`,
        } as any);
      } catch (e: any) {
        if (/invoices_from_dn_once/.test(String(e?.message ?? "") + String(e?.constraint ?? ""))) throw new TRPCError({ code: "BAD_REQUEST", message: `Испратницата ${dn.dnNumber} веќе е фактурирана` });
        throw e;
      }
      await db.insert(documentItems).values(lines.map((l) => ({ ...l, vatRate: Number(l.vatRate).toFixed(2), discount: "0", documentId: draft.id, documentType: "invoice" as const })) as any);
      await logAudit({ action: "CREATE", entityType: "invoice", entityId: draft.id, description: `Фактура (нацрт) по испратница ${dn.dnNumber}` });
      return { success: true, id: draft.id, invoiceNumber: draft.number };
    }),

  deliveryNoteById: publicQuery
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const dn = await db.select().from(deliveryNotes).where(eq(deliveryNotes.id, input.id));
      if (!dn[0]) return null;
      const items = await db.select().from(documentItems).where(and(eq(documentItems.documentId, input.id), eq(documentItems.documentType, "delivery_note")));
      const cust = await db.select().from(customers).where(eq(customers.id, dn[0].customerId));
      return { ...dn[0], items, customer: cust[0] ?? null };
    }),

  deliveryNoteCreate: publicQuery
    .input(z.object({
      dnNumber: z.string().min(1),
      customerId: z.number(),
      orderId: z.number().optional(),
      // робата излегува од магацин при креирање, па испратницата е веднаш „Издадена“ (нема нацрт)
      status: z.enum(["issued", "delivered"]).default("issued"),
      issueDate: z.string(),
      deliveryDate: z.string().optional(),
      totalItems: z.number().default(0),
      notes: z.string().optional(),
      items: z.array(z.object({
        description: z.string().min(1),
        quantity: z.string(),
        unit: z.string().default("ком"),
        unitPrice: z.string().default("0"),
        totalPrice: z.string().default("0"),
        notes: z.string().optional(),
        productId: z.number().optional(),
        materialId: z.number().optional(),
        orderItemId: z.number().optional(),
        weightKg: z.string().optional(),
        itemType: z.enum(["product", "material", "manual"]).default("manual"),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { items, ...data } = input;
      const { linkOrderItems, checkSaleStock, applySaleStock, refreshOrderDeliveryStatus } = await import("./sales-stock");
      const { remainingToDeliver } = await import("./fg-stock-helper");
      const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });
      if (data.orderId) {
        const o = (await getPool().query(`SELECT customer_id, status, order_number FROM orders WHERE id = $1`, [data.orderId])).rows[0];
        if (!o) throw bad("Нарачката не постои");
        if (o.status === "cancelled") throw bad(`Нарачката ${o.order_number} е откажана`);
        if (Number(o.customer_id) !== Number(data.customerId)) throw bad(`Нарачката ${o.order_number} е на друг клиент`);
      }
      if ((await getPool().query(`SELECT 1 FROM delivery_notes WHERE dn_number = $1`, [data.dnNumber])).rows.length)
        throw bad(`Бројот ${data.dnNumber} веќе постои — земете го следниот предложен број`);
      if (!(items ?? []).some((i) => (parseFloat(i.quantity) || 0) > 0)) throw bad("Испратницата нема ставки — додадете барем една со количина");

      // Проверка пред да се запише било што: остаток по нарачка, готови производи и материјал на залиха
      const lines = (items ?? []).map((i) => ({ ...i, quantity: parseFloat(i.quantity) || 0, orderItemId: i.orderItemId ?? null }));
      await linkOrderItems(lines, data.orderId);
      await checkSaleStock(lines, data.orderId);
      {
        const { bumpDocCounter } = await import("./counters-helper");
        await bumpDocCounter("deliveryNote", input.dnNumber).catch(() => {});
      }

      const result = await db.insert(deliveryNotes).values({
        ...data,
        totalItems: (items ?? []).length, // бројот на ставки се брои, не се внесува
        issueDate: new Date(data.issueDate),
        deliveryDate: data.deliveryDate ? new Date(data.deliveryDate) : null,
        orderId: data.orderId ?? null,
      } as any);
      const insertId = Number(result[0].insertId);
      const backorders: { orderItemId?: number; description: string; remaining: number }[] = [];
      if (items && items.length > 0) {
        await db.insert(documentItems).values(items.map((i, k) => ({
          description: i.description, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice,
          totalPrice: i.totalPrice, notes: i.notes, productId: i.productId, materialId: i.materialId, orderItemId: lines[k].orderItemId ?? undefined,
          weightKg: i.weightKg, itemType: i.itemType, documentId: insertId, documentType: "delivery_note" as const,
        })));
        // готови производи и материјал излегуваат од залиха, испорачаното се запишува на нарачката
        await applySaleStock(lines, { docType: "delivery_note", docId: insertId, number: data.dnNumber });
        for (const l of lines) {
          if (!l.orderItemId) continue;
          const r = (await getPool().query(`SELECT quantity, COALESCE(delivered_qty,0) AS d FROM order_items WHERE id = $1`, [l.orderItemId])).rows[0];
          const rem = r ? remainingToDeliver(Number(r.quantity), Number(r.d)) : 0;
          if (rem > 0.0005 && !backorders.some((b) => b.orderItemId === l.orderItemId)) backorders.push({ orderItemId: l.orderItemId, description: l.description, remaining: rem });
        }
      }
      // целосно испорачана нарачка → „Испорачана“
      await refreshOrderDeliveryStatus(data.orderId);

      await logAudit({ action: "CREATE", entityType: "delivery_note", entityId: insertId, description: `Креирана испратница ${data.dnNumber}` }).catch(() => {});
      return { success: true, id: insertId, backorders };
    }),

  /**
   * Откажување испратница: готовите производи и материјалот се враќаат на залиха, испорачаното по нарачка се враќа.
   * Бројот останува (без празнина). Фактурирана испратница прво бара откажана фактура.
   */
  deliveryNoteCancel: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const dn = (await getPool().query(`SELECT * FROM delivery_notes WHERE id = $1`, [input.id])).rows[0];
      if (!dn) throw new TRPCError({ code: "NOT_FOUND", message: "Испратницата не постои" });
      if (dn.status === "cancelled") throw new TRPCError({ code: "BAD_REQUEST", message: `Испратницата ${dn.dn_number} е веќе откажана` });
      await undoDeliveryNote(dn);
      await getPool().query(`UPDATE delivery_notes SET status = 'cancelled' WHERE id = $1`, [input.id]);
      await logAudit({ action: "UPDATE", entityType: "delivery_note", entityId: input.id, description: `Откажана испратница ${dn.dn_number} — робата е вратена на залиха` }).catch(() => {});
      return { success: true };
    }),

  deliveryNoteDelete: publicQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const dn = (await getPool().query(`SELECT * FROM delivery_notes WHERE id = $1`, [input.id])).rows[0];
      if (!dn) return { success: true };
      // откажана испратница веќе ја вратила робата; инаку се враќа сега
      if (dn.status !== "cancelled") await undoDeliveryNote(dn);
      else await assertDnNotInvoiced(dn);
      await getPool().query(`DELETE FROM dn_certificates WHERE delivery_note_id = $1`, [input.id]);
      await getPool().query(`DELETE FROM document_items WHERE document_id = $1 AND document_type = 'delivery_note'`, [input.id]);
      await getPool().query(`DELETE FROM delivery_notes WHERE id = $1`, [input.id]);
      await logAudit({ action: "DELETE", entityType: "delivery_note", entityId: input.id, description: `Избришана испратница ${dn.dn_number}` }).catch(() => {});
      return { success: true };
    }),

  // ===== ACCOUNTANT REPORT WITH VAT RECAPITULATION =====
  accountantReport: publicQuery
    .input(z.object({ startDate: z.string(), endDate: z.string() }))
    .query(async ({ input }) => {
      const db = getDb();
      // Периодот вклучува и цел краен ден (записите со време на последниот ден не смеат да испаднат)
      const start = new Date(input.startDate);
      const end = new Date(new Date(input.endDate).getTime() + 86400000 - 1);
      const inRange = (d: any) => { const x = d ? new Date(d) : null; return !!x && x >= start && x <= end; };
      // Исто како во ДДВ книгите и главната книга: само книжени документи, сè во денари
      const rate = await loadRates();
      const mkdOf = (v: any, cur: any, d: any) => { const n = parseFloat(String(v ?? 0)) || 0; const c = String(cur || "MKD").toUpperCase();
        return c === "MKD" ? n : (toMkd(n, c, iso(d), rate) ?? n); };
      const allCust = await db.select().from(customers), allSup = await db.select().from(suppliers);
      const custNames = new Map(allCust.map((c: any) => [Number(c.id), c.company || c.name]));
      const supNames = new Map(allSup.map((x: any) => [Number(x.id), x.name]));
      const custTax = new Map(allCust.map((c: any) => [Number(c.id), c.edb || c.taxNumber || ""]));
      const supTax = new Map(allSup.map((x: any) => [Number(x.id), x.edb || ""]));
      // скеновите (base64) не се праќаат во извештајот — само знак дека постојат; се земаат одделно за ZIP
      const lite = ({ fileUrl, ...r }: any) => ({ ...r, hasFile: !!fileUrl });

      const filteredOutgoing = (await db.select().from(invoices))
        .filter((i: any) => ["standard", "credit_note"].includes(i.invoiceType) && !["draft", "cancelled"].includes(i.status) && inRange(i.issueDate))
        .map((i: any) => { const sg = i.invoiceType === "credit_note" ? -1 : 1; return { ...i, customerName: custNames.get(Number(i.customerId)) ?? "", partnerTaxId: custTax.get(Number(i.customerId)) ?? "",
          baseMkd: sg * Math.abs(mkdOf(i.subtotal, i.currency, i.issueDate)), vatMkd: sg * Math.abs(mkdOf(i.vatAmount, i.currency, i.issueDate)),
          totalMkd: sg * Math.abs(mkdOf(i.totalAmount, i.currency, i.issueDate)) }; })
        .sort((x: any, y: any) => String(x.issueDate).localeCompare(String(y.issueDate)));
      const filteredIncoming = (await db.select().from(incomingInvoices))
        .filter((i: any) => i.status !== "cancelled" && inRange(i.vatDate ?? i.receivedDate ?? i.issueDate))
        .map((i: any) => { const d = i.issueDate ?? i.receivedDate; return { ...lite(i), supplierName: supNames.get(Number(i.supplierId)) ?? "", partnerTaxId: supTax.get(Number(i.supplierId)) ?? "",
          baseMkd: mkdOf(i.subtotal, i.currency, d), vatMkd: mkdOf(i.vatAmount, i.currency, d), totalMkd: mkdOf(i.totalAmount, i.currency, d) }; })
        .sort((x: any, y: any) => String(x.vatDate ?? x.receivedDate).localeCompare(String(y.vatDate ?? y.receivedDate)));

      const sum = (rows: any[], f: string) => rows.reduce((a, r) => a + (Number(r[f]) || 0), 0);
      const totalOutgoing = sum(filteredOutgoing, "totalMkd"), totalOutgoingBase = sum(filteredOutgoing, "baseMkd");
      const totalIncoming = sum(filteredIncoming, "totalMkd"), totalIncomingBase = sum(filteredIncoming, "baseMkd");
      // ДДВ: од ДДВ книгите (вклучува ДДВ на аванси и обратно оданочување) — исто како ДДВ табот
      const { vatBooksData } = await import("./finance-router");
      const vb = await vatBooksData({ from: input.startDate, to: input.endDate });
      const vatBalance = vb.summary.payable;

      // По стапка на ДДВ (излезни и влезни)
      const byRate = (rows: any[]) => {
        const g: Record<string, { base: number; vat: number; count: number }> = {};
        for (const inv of rows) {
          const r = String(Number(inv.vatRate) || 0);
          if (!g[r]) g[r] = { base: 0, vat: 0, count: 0 };
          g[r].base += inv.baseMkd; g[r].vat += inv.vatMkd; g[r].count++;
        }
        return g;
      };
      const fromBook = (g: { key: string; base: number; vat: number; count: number }[]) =>
        Object.fromEntries(g.map(x => [x.key.startsWith("0-") ? "0" : x.key, x])) as Record<string, { base: number; vat: number; count: number }>;
      void byRate;
      const vatGroups = fromBook(vb.summary.output), vatGroupsIn = fromBook(vb.summary.input);

      const { workOrders, receipts: rcT, deliveryNotes: dnT, workOrderMaterials: womT } = await import("@db/schema");
      const allWO = (await db.select().from(workOrders)).filter((w: any) => inRange(w.createdAt));
      const allRc = (await db.select().from(rcT)).filter((r: any) => r.status !== "cancelled" && inRange(r.receiptDate ?? r.createdAt))
        .map((r: any) => ({ ...lite(r), supplierName: supNames.get(Number(r.supplierId)) ?? "" }));
      const allDn = (await db.select().from(dnT)).filter((d: any) => d.status !== "cancelled" && inRange(d.issueDate ?? d.createdAt))
        .map((d: any) => ({ ...d, customerName: custNames.get(Number(d.customerId)) ?? "" }));

      // Требовања: реално потрошен материјал (isActual='actual') по работните налози во периодот
      const woIds = new Set(allWO.map((w: any) => w.id));
      const allWOM = woIds.size
        ? (await db.select().from(womT)).filter((m: any) => m.isActual === "actual" && woIds.has(m.workOrderId))
        : [];
      const allMaterialsForReport = await db.select().from(materials);
      const matById = new Map<number, any>(allMaterialsForReport.map((m: any) => [m.id, m]));
      const woById = new Map<number, any>(allWO.map((w: any) => [w.id, w]));
      const requisitions = allWOM.map((m: any) => {
        const mat = matById.get(m.materialId);
        const wo = woById.get(m.workOrderId);
        return {
          workOrderId: m.workOrderId,
          workOrderNumber: wo?.woNumber ?? "",
          date: wo?.createdAt ?? null,
          materialId: m.materialId,
          materialName: mat?.name ?? `#${m.materialId}`,
          unit: mat?.unit ?? "",
          quantity: m.quantity,
          unitCost: m.unitCost,
          totalCost: m.totalCost,
        };
      });
      const totalRequisitionCost = allWOM.reduce((a: number, m: any) => a + (parseFloat(String(m.totalCost ?? "0")) || 0), 0);
      return {
        workOrders: allWO, receiptsList: allRc, deliveryNotesList: allDn,
        requisitions, totalRequisitionCost: totalRequisitionCost.toFixed(2),
        totalReceipts: allRc.reduce((a: number, r: any) => a + Number(r.totalAmount ?? 0), 0),
        period: { start: input.startDate, end: input.endDate },
        outgoing: {
          count: filteredOutgoing.length,
          totalBase: totalOutgoingBase.toFixed(2),
          totalVat: vb.summary.outVat.toFixed(2),
          total: totalOutgoing.toFixed(2),
          items: filteredOutgoing,
          vatGroups,
        },
        incoming: {
          count: filteredIncoming.length,
          totalBase: totalIncomingBase.toFixed(2),
          totalVat: vb.summary.inVat.toFixed(2),
          total: totalIncoming.toFixed(2),
          items: filteredIncoming,
          vatGroups: vatGroupsIn,
        },
        vatRecapitulation: {
          outgoingVat: vb.summary.outVat.toFixed(2),
          incomingVat: vb.summary.inVat.toFixed(2),
          vatBalance: vatBalance.toFixed(2),
          vatToPay: vatBalance > 0 ? vatBalance.toFixed(2) : "0",
          vatCredit: vatBalance < 0 ? Math.abs(vatBalance).toFixed(2) : "0",
        },
      };
    }),

  // ===== CREDIT NOTE CREATE (сторно) =====
  creditNoteCreate: publicQuery
    .input(z.object({
      originalInvoiceId: z.number(),
      creditNoteNumber: z.string().min(1),
      issueDate: z.string(),
      subtotal: z.string(),
      vatRate: z.string().default("18"),
      vatAmount: z.string(),
      totalAmount: z.string(),
      notes: z.string().optional(),
      /** ставките што се одобруваат (позитивни износи, како на фактурата) — за печат и ДДВ по стапки */
      items: z.array(z.object({
        description: z.string().min(1),
        quantity: z.string(),
        unit: z.string().default("ком"),
        unitPrice: z.string(),
        discount: z.string().default("0"),
        totalPrice: z.string(),
        vatRate: z.string().default("18"),
        productId: z.number().optional(),
        itemType: z.enum(["product", "service", "manual"]).default("manual"),
      })).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      if (input.items?.length) assertTotals({ subtotal: input.subtotal, vatAmount: input.vatAmount, totalAmount: input.totalAmount, invoiceNumber: input.creditNoteNumber }, input.items);
      const orig = await db.select().from(invoices).where(eq(invoices.id, input.originalInvoiceId));
      if (!orig[0]) throw new Error("Оригиналната фактура не постои");
      // Исправката оди во тековниот (отворен) период, со следен број по ред
      await assertOpen(input.issueDate, "Книжно одобрување");
      input.creditNoteNumber = await assertSequential("creditNote", input.creditNoteNumber, input.issueDate);
      // Не смее да се одобри повеќе отколку што е фактурирано (збирно со претходните одобренија)
      const o: any = orig[0];
      if (o.invoiceType !== "standard" || ["draft", "cancelled"].includes(o.status))
        throw new TRPCError({ code: "BAD_REQUEST", message: "Книжно одобрување се издава само на издадена фактура" });
      const prev = (await getPool().query(`SELECT COALESCE(SUM(ABS(subtotal)),0) s, COALESCE(SUM(ABS(total_amount)),0) t FROM invoices
        WHERE invoice_type = 'credit_note' AND original_invoice_id = $1 AND status <> 'cancelled'`, [input.originalInvoiceId])).rows[0];
      const leftBase = Math.round((Math.abs(Number(o.subtotal)) - Number(prev.s)) * 100) / 100;
      const leftTotal = Math.round((Math.abs(Number(o.totalAmount)) - Number(prev.t)) * 100) / 100;
      if (Math.abs(Number(input.subtotal)) - leftBase > 0.005 || Math.abs(Number(input.totalAmount)) - leftTotal > 0.005)
        throw new TRPCError({ code: "BAD_REQUEST", message: `Може да се одобри најмногу ${leftBase.toLocaleString("mk-MK", { minimumFractionDigits: 2 })} без ДДВ (${leftTotal.toLocaleString("mk-MK", { minimumFractionDigits: 2 })} со ДДВ) — остатокот од фактурата ${o.invoiceNumber} по претходните одобренија` });

      const result = await db.insert(invoices).values({
        invoiceNumber: input.creditNoteNumber,
        customerId: orig[0].customerId,
        orderId: orig[0].orderId,
        status: "issued",
        invoiceType: "credit_note",
        issueDate: new Date(input.issueDate),
        subtotal: input.subtotal,
        vatRate: input.vatRate,
        vatAmount: input.vatAmount,
        totalAmount: input.totalAmount,
        currency: orig[0].currency,
        notes: input.notes,
        originalInvoiceId: input.originalInvoiceId,
        // ист јазик и основ за 0% како фактурата
        language: (orig[0] as any).language ?? "mk",
        vatExemptReason: (orig[0] as any).vatExemptReason ?? null,
        salesperson: (orig[0] as any).salesperson ?? null,
      } as any);
      const insertId = Number(result[0].insertId);

      if (input.items && input.items.length > 0) {
        await db.insert(documentItems).values(input.items.map(i => ({ ...i, documentId: insertId, documentType: "invoice" as const })));
      }
      await refreshPaymentStatus("invoice", input.originalInvoiceId);
      return { success: true, id: insertId };
    }),

  // ===== UJP E-FAKTURA =====
  ujpCompanyLookup: publicQuery
    .input(z.object({ edb: z.string().min(1) }))
    .query(async ({ input }) => {
      return await lookupCompany(input.edb);
    }),

  ujpSendInvoice: publicQuery
    .input(z.object({
      invoiceId: z.number(),
      // празно → од Подесувања (фирмата) и од клиентот
      sellerEdb: z.string().optional(),
      sellerName: z.string().optional(),
      sellerAddress: z.string().optional(),
      sellerCity: z.string().optional(),
      sellerVatNumber: z.string().optional(),
      buyerEdb: z.string().optional(),
      buyerName: z.string().optional(),
      buyerAddress: z.string().optional(),
      buyerCity: z.string().optional(),
      buyerVatNumber: z.string().optional(),
      certId: z.number().optional(),
      certificateData: z.object({ cert: z.string(), pin: z.string() }).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { invoiceId, certId, certificateData, ...sb } = input;
      const inv = await db.select().from(invoices).where(eq(invoices.id, invoiceId));
      if (!inv[0]) throw new Error("Фактурата не постои");
      const i0: any = inv[0];
      // во е-фактура оди само издадена фактура / книжно одобрување (не нацрт, не про-фактура, не откажана)
      if (!["standard", "credit_note"].includes(i0.invoiceType)) throw new TRPCError({ code: "BAD_REQUEST", message: "Про-фактура не се праќа во УЈП — само издадена фактура или книжно одобрување" });
      if (i0.status === "draft") throw new TRPCError({ code: "BAD_REQUEST", message: `${i0.invoiceNumber} е нацрт — прво издади ја („Издади“), па прати ја во УЈП` });
      if (i0.status === "cancelled") throw new TRPCError({ code: "BAD_REQUEST", message: `${i0.invoiceNumber} е откажана` });
      if (i0.eInvoiceId) throw new TRPCError({ code: "BAD_REQUEST", message: `${i0.invoiceNumber} веќе е пратена во УЈП (EUID ${i0.eInvoiceId})` });
      const items = await db.select().from(documentItems).where(and(eq(documentItems.documentId, invoiceId), eq(documentItems.documentType, "invoice")));
      const customer: any = (await db.select().from(customers).where(eq(customers.id, i0.customerId)))[0] ?? {};
      const co: any = (await getPool().query(`SELECT name, edb, address FROM company_settings LIMIT 1`)).rows[0] ?? {};
      const sellerEdb = sb.sellerEdb || co.edb || "", sellerName = sb.sellerName || co.name || "";
      const buyerEdb = sb.buyerEdb || customer.edb || customer.taxNumber || "", buyerName = sb.buyerName || customer.company || customer.name || "";
      if (!sellerEdb || !sellerName) throw new TRPCError({ code: "BAD_REQUEST", message: "Во Подесувања фали ЕДБ или назив на фирмата" });
      if (!buyerEdb) throw new TRPCError({ code: "BAD_REQUEST", message: `Клиентот ${buyerName} нема ЕДБ — внеси го кај клиентот` });

      const payload: UJPInvoicePayload = {
        invoiceNumber: i0.invoiceNumber,
        issueDate: iso(i0.issueDate),
        dueDate: i0.dueDate ? iso(i0.dueDate) : undefined,
        sellerEdb, sellerName,
        sellerAddress: sb.sellerAddress || co.address || "",
        sellerCity: sb.sellerCity || "",
        sellerVatNumber: sb.sellerVatNumber || null,
        buyerEdb, buyerName,
        buyerAddress: sb.buyerAddress || customer.address || "",
        buyerCity: sb.buyerCity || customer.city || "",
        buyerVatNumber: sb.buyerVatNumber || null,
        currency: i0.currency,
        paymentType: "42",
        subtotal: parseFloat(i0.subtotal),
        vatAmount: parseFloat(i0.vatAmount),
        totalAmount: parseFloat(i0.totalAmount),
        items: items.map((item: any, idx: any) => ({
          lineNumber: idx + 1,
          description: item.description,
          quantity: parseFloat(item.quantity),
          unit: item.unit || "ком",
          unitPrice: parseFloat(item.unitPrice),
          totalPrice: parseFloat(item.totalPrice),
          vatRate: parseFloat(item.vatRate),
          vatAmount: parseFloat(item.totalPrice) * parseFloat(item.vatRate) / 100,
        })),
        notes: i0.notes || undefined,
      };

      // без сертификат: само симулација (тест) — ништо не се запишува, фактурата останува „неиспратена“
      const simulated = !certId && !certificateData;
      const response = await sendInvoice(payload, certId, certificateData);
      if (simulated) return { ...response, simulated: true, euid: undefined, qr_link: undefined, testEuid: response.euid };
      if (response.euid) {
        await db.insert(eInvoices).values({
          invoiceId,
          ujpInvoiceId: response.euid,
          status: response.status === 200 ? "sent_to_ujp" : "rejected",
          responseMessage: response.message,
          sentAt: new Date(),
        } as any);
        if (response.status === 200) await db.update(invoices).set({ eInvoiceId: response.euid }).where(eq(invoices.id, invoiceId));
      }
      return { ...response, simulated: false };
    }),

  // ===== CERTIFICATE MANAGEMENT =====
  certificateList: publicQuery.query(async () => {
    return await getActiveCertificates();
  }),

  certificateStore: publicQuery
    .input(z.object({
      name: z.string().min(1),
      certType: z.enum(["qualified", "advanced", "test"]),
      certificatePem: z.string().min(1),
      privateKeyPem: z.string().optional(),
      issuer: z.string().optional(),
      serialNumber: z.string().optional(),
      validFrom: z.string().optional(),
      validTo: z.string().optional(),
      edb: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const id = await storeCertificate(input);
      return { success: true, id };
    }),

  ujpCheckStatus: publicQuery
    .input(z.object({ euid: z.string() }))
    .query(async ({ input }) => {
      return await checkInvoiceStatus(input.euid);
    }),

  ujpGenerateXml: publicQuery
    .input(z.object({ invoiceId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      const inv = await db.select().from(invoices).where(eq(invoices.id, input.invoiceId));
      if (!inv[0]) return null;
      const items = await db.select().from(documentItems).where(and(eq(documentItems.documentId, input.invoiceId), eq(documentItems.documentType, "invoice")));
      const c: any = (await db.select().from(customers).where(eq(customers.id, inv[0].customerId)))[0] ?? {};
      const co: any = (await getPool().query(`SELECT name, edb, address FROM company_settings LIMIT 1`)).rows[0] ?? {};
      return generateUJPXml({ ...inv[0], items,
        sellerName: co.name ?? "", sellerEdb: co.edb ?? "", sellerAddress: co.address ?? "",
        buyerName: c.company || c.name || "", buyerEdb: c.edb || c.taxNumber || "", buyerAddress: c.address ?? "", buyerCity: c.city ?? "", buyerCountry: c.country ?? "" });
    }),

  ujpInvoiceList: publicQuery
    .input(z.object({ search: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const result = await db
        .select({
          id: invoices.id, invoiceNumber: invoices.invoiceNumber,
          customerId: invoices.customerId, status: invoices.status,
          invoiceType: invoices.invoiceType, issueDate: invoices.issueDate,
          totalAmount: invoices.totalAmount, currency: invoices.currency,
          eInvoiceId: invoices.eInvoiceId,
          customerName: customers.name, customerCompany: customers.company,
        })
        .from(invoices)
        .leftJoin(customers, eq(invoices.customerId, customers.id))
        // во е-фактура: само издадени фактури и книжни одобренија
        .where(sql`${invoices.invoiceType} IN ('standard','credit_note') AND ${invoices.status} NOT IN ('draft','cancelled')`)
        .orderBy(desc(invoices.createdAt));
      if (input?.search) {
        const s = input.search.toLowerCase();
        return result.filter((r: any) => r.invoiceNumber.toLowerCase().includes(s) || r.customerName?.toLowerCase().includes(s));
      }
      return result;
    }),

  // ===== PARSED INVOICES =====
  parsedInvoiceList: publicQuery
    .input(z.object({ status: z.string().optional() }).optional())
    .query(async ({ input }) => {
      const db = getDb();
      const rows = await db.select().from(parsedInvoices).orderBy(desc(parsedInvoices.createdAt));
      // без самата датотека во листата
      const result = rows.map(({ fileUrl, ...r }: any) => ({ ...r, hasFile: !!fileUrl }));
      if (input?.status) return result.filter((r: any) => r.status === input.status);
      return result;
    }),

  parsedInvoiceCreate: publicQuery
    .input(z.object({
      originalFileName: z.string(),
      supplierName: z.string().optional(),
      invoiceNumber: z.string().optional(),
      issueDate: z.string().optional(),
      dueDate: z.string().optional(),
      totalAmount: z.string().optional(),
      vatAmount: z.string().optional(),
      currency: z.string().optional(),
      rawText: z.string().optional(),
      documentType: z.enum(["invoice", "receipt", "delivery_note", "other"]).optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(parsedInvoices).values({
        ...input,
        issueDate: input.issueDate ? new Date(input.issueDate) : null,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        documentType: input.documentType ?? "invoice",
      } as any);
      return { success: true };
    }),

  parsedInvoiceUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      status: z.enum(["parsed", "verified", "imported"]).optional(),
      matchedInvoiceId: z.number().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      await db.update(parsedInvoices).set(data).where(eq(parsedInvoices.id, id));
      return { success: true };
    }),

  // ===== PAYABLES / RECEIVABLES =====
  payablesReceivables: publicQuery.query(async () => {
    // Вистинско отворено салдо (минус банка и благајна), во денари
    const docs = await openDocs();
    const group = (list: OpenDoc[], key: "supplierId" | "customerId") => {
      const m = new Map<number | null, { total: number; count: number }>();
      for (const d of list) { const g = m.get(d.partnerId) ?? { total: 0, count: 0 }; g.total += d.openMkd; g.count++; m.set(d.partnerId, g); }
      return Array.from(m, ([id, g]) => ({ [key]: id, total: Math.round(g.total * 100) / 100, count: g.count }));
    };
    const manual = await manualPartnerBalances();
    // рачните налози со партнер се додаваат како уште еден „документ“ кај тој партнер
    const asDocs = (m: Map<number, number>, docType: "invoice" | "incoming_invoice") => [...m].map(([pid, v]) => ({ docType, partnerId: pid, openMkd: v } as OpenDoc));
    const payables = group([...docs.filter(d => d.docType === "incoming_invoice"), ...asDocs(manual.suppliers, "incoming_invoice")], "supplierId");
    const receivables = group([...docs.filter(d => d.docType === "invoice"), ...asDocs(manual.customers, "invoice")], "customerId");
    return {
      totalPayables: payables.reduce((s, p) => s + p.total, 0).toFixed(2),
      totalReceivables: receivables.reduce((s, r) => s + r.total, 0).toFixed(2),
      payables,
      receivables,
    };
  }),

  // ===== FINISHED GOODS STOCK =====
  finishedGoodsList: publicQuery.query(async () => {
    const db = getDb();
    return db.select({
      id: finishedGoodsStock.id,
      productId: finishedGoodsStock.productId,
      warehouseId: finishedGoodsStock.warehouseId,
      workOrderId: finishedGoodsStock.workOrderId,
      quantity: finishedGoodsStock.quantity,
      unitCost: finishedGoodsStock.unitCost,
      notes: finishedGoodsStock.notes,
      updatedAt: finishedGoodsStock.updatedAt,
      productName: products.name,
      productCode: products.code,
      unit: products.unit,
      warehouseName: warehouses.name,
      warehouseCode: warehouses.code,
      woNumber: workOrdersTable.woNumber,
    }).from(finishedGoodsStock)
      .leftJoin(products, eq(finishedGoodsStock.productId, products.id))
      .leftJoin(warehouses, eq(finishedGoodsStock.warehouseId, warehouses.id))
      .leftJoin(workOrdersTable, eq(finishedGoodsStock.workOrderId, workOrdersTable.id))
      .orderBy(desc(finishedGoodsStock.updatedAt));
  }),

  finishedGoodsByProduct: publicQuery
    .input(z.object({ productId: z.number() }))
    .query(async ({ input }) => {
      const db = getDb();
      return db.select().from(finishedGoodsStock).where(eq(finishedGoodsStock.productId, input.productId));
    }),

  finishedGoodsCreate: publicQuery
    .input(z.object({
      productId: z.number(),
      warehouseId: z.number(),
      quantity: z.string().default("0"),
      unitCost: z.string().default("0"),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      await db.insert(finishedGoodsStock).values(input as any);
      return { success: true };
    }),

  finishedGoodsUpdate: publicQuery
    .input(z.object({
      id: z.number(),
      quantity: z.string().optional(),
      unitCost: z.string().optional(),
      notes: z.string().optional(),
    }))
    .mutation(async ({ input }) => {
      const db = getDb();
      const { id, ...data } = input;
      await db.update(finishedGoodsStock).set(data as any).where(eq(finishedGoodsStock.id, id));
      return { success: true };
    }),

  // ===== PRODUCTS & SERVICES FOR INVOICING =====
  // Само предлог (не троши број): најголемиот постоечки + 1
  nextInvoiceNumber: publicQuery.query(async () => nextSequential("invoice", Number(mkToday().slice(0, 4)))),
  nextCreditNoteNumber: publicQuery.query(async () => nextSequential("creditNote", Number(mkToday().slice(0, 4)))),

  productListForInvoice: publicQuery.query(async () => {
    const db = getDb();
    return db.select({
      id: products.id,
      name: products.name,
      code: products.code,
      unit: products.unit,
      price: products.defaultPrice,
      category: products.category,
    }).from(products).where(eq(products.isActive, "active"));
  }),

  serviceListForInvoice: publicQuery.query(async () => {
    const db = getDb();
    return db.select({
      id: services.id,
      name: services.name,
      code: services.code,
      unit: services.unit,
      price: services.saleRate,
      type: services.type,
    }).from(services).where(eq(services.isActive, "active"));
  }),

  /** Ставки што може да се вратат (испорачано − веќе вратено) од нарачка и/или фактура. */
  salesReturnableLines: publicQuery
    .input(z.object({
      orderId: z.number().optional(),
      invoiceId: z.number().optional(),
    }))
    .query(async ({ input }) => {
      if (!input.orderId && !input.invoiceId) return { lines: [] as any[] };
      const { returnableQty, alreadyReturnedQty } = await import("./fg-stock-helper");
      const lines: any[] = [];

      if (input.orderId) {
        const items = (await getPool().query(
          `SELECT oi.id, oi.description, oi.product_id, oi.quantity, oi.unit_price,
                  COALESCE(oi.delivered_qty,0) AS delivered_qty
           FROM order_items oi WHERE oi.order_id = $1 ORDER BY oi.id`, [input.orderId])).rows;
        for (const it of items) {
          const delivered = Number(it.delivered_qty);
          const returned = await alreadyReturnedQty({ orderItemId: it.id });
          const ret = returnableQty(delivered, returned);
          if (ret <= 0.0005) continue;
          lines.push({
            source: "order", orderItemId: it.id, productId: it.product_id ? Number(it.product_id) : null,
            description: it.description, unitPrice: String(it.unit_price ?? "0"),
            delivered, alreadyReturned: returned, returnable: ret, unit: "ком",
          });
        }
      }

      if (input.invoiceId) {
        const items = (await getPool().query(
          `SELECT di.id, di.description, di.product_id, di.quantity, di.unit_price, di.unit, di.vat_rate
           FROM document_items di
           WHERE di.document_id = $1 AND di.document_type = 'invoice' AND di.item_type IN ('product','manual','service')
           ORDER BY di.id`, [input.invoiceId])).rows;
        for (const it of items) {
          const qty = Number(it.quantity);
          const returned = it.product_id
            ? await alreadyReturnedQty({ productId: Number(it.product_id), invoiceId: input.invoiceId })
            : 0;
          // за фактура без order_item: returnable = qty − returned (pretpostavka faktura = isporacano)
          const ret = returnableQty(qty, returned);
          if (ret <= 0.0005) continue;
          // skip if already covered by order line with same product
          if (input.orderId && it.product_id && lines.some((l) => l.productId === Number(it.product_id))) continue;
          lines.push({
            source: "invoice", documentItemId: it.id, productId: it.product_id ? Number(it.product_id) : null,
            description: it.description, unitPrice: String(it.unit_price ?? "0"),
            delivered: qty, alreadyReturned: returned, returnable: ret,
            unit: it.unit || "ком", vatRate: String(it.vat_rate ?? "18"),
          });
        }
      }
      return { lines };
    }),

  /** Поврат: книжно одобрување (опционално) + враќање на FG залиха. */
  salesReturnCreate: publicQuery
    .input(z.object({
      customerId: z.number(),
      orderId: z.number().optional(),
      invoiceId: z.number().optional(),
      reason: z.string().max(40).optional(),
      notes: z.string().optional(),
      issueDate: z.string(),
      createCreditNote: z.boolean().default(true),
      items: z.array(z.object({
        description: z.string().min(1),
        quantity: z.string(),
        unit: z.string().default("ком"),
        unitPrice: z.string().default("0"),
        totalPrice: z.string(),
        productId: z.number().optional(),
        orderItemId: z.number().optional(),
        restock: z.boolean().default(true),
        vatRate: z.string().default("18"),
      })).min(1),
    }))
    .mutation(async ({ input }) => {
      const { getNextDocNumber } = await import("./counters-helper");
      const { restockFg } = await import("./fg-stock-helper");
      const { totalsOf } = await import("./invoice-flow");
      // ДДВ по стапката на секоја ставка (не по првата)
      const t = totalsOf(input.items.map((i) => ({ totalPrice: parseFloat(i.totalPrice) || 0, vatRate: parseFloat(i.vatRate ?? "18") || 0 })));
      const subtotal = t.subtotal, vatRate = t.vatRate, vatAmount = t.vat, totalAmount = t.total;
      // Книжно одобрување: само на издадена фактура на истиот клиент, во отворен период, до остатокот — проверено ПРЕД поврат и залиха
      let orig: any = null;
      if (input.createCreditNote && input.invoiceId) {
        orig = (await getPool().query(`SELECT * FROM invoices WHERE id = $1`, [input.invoiceId])).rows[0];
        if (!orig) throw new TRPCError({ code: "BAD_REQUEST", message: "Фактурата за книжното одобрување не постои" });
        if (orig.invoice_type !== "standard" || ["draft", "cancelled"].includes(orig.status))
          throw new TRPCError({ code: "BAD_REQUEST", message: `Книжно одобрување се издава само на издадена фактура — ${orig.invoice_number} е ${orig.invoice_type !== "standard" ? "про-фактура / книжно" : orig.status === "draft" ? "нацрт" : "откажана"}` });
        if (Number(orig.customer_id) !== Number(input.customerId)) throw new TRPCError({ code: "BAD_REQUEST", message: `Фактурата ${orig.invoice_number} е на друг клиент` });
        const { assertOpen } = await import("./period-lock");
        await assertOpen(input.issueDate, "Книжно одобрување");
        const prev = (await getPool().query(
          `SELECT COALESCE(SUM(ABS(subtotal)),0) s FROM invoices WHERE invoice_type = 'credit_note' AND original_invoice_id = $1 AND status <> 'cancelled'`, [input.invoiceId])).rows[0];
        const leftBase = Math.round((Math.abs(Number(orig.subtotal)) - Number(prev.s)) * 100) / 100;
        if (subtotal - leftBase > 0.005) throw new TRPCError({ code: "BAD_REQUEST", message: `Книжното (${fmtMoney(subtotal)}) го надминува остатокот од фактурата ${orig.invoice_number} (${fmtMoney(leftBase)})` });
      }
      const number = await getNextDocNumber("salesReturn").catch(async () => {
        const y = Number(mkToday().slice(0, 4));
        return `ВР-001/${y}`;
      });

      const r = await getPool().query(
        `INSERT INTO sales_returns (number, customer_id, order_id, invoice_id, status, reason, notes, issue_date)
         VALUES ($1,$2,$3,$4,'completed',$5,$6,$7) RETURNING id`,
        [number, input.customerId, input.orderId ?? null, input.invoiceId ?? null, input.reason ?? null, input.notes ?? null, input.issueDate],
      );
      const returnId = Number(r.rows[0].id);

      const { returnableQty, alreadyReturnedQty } = await import("./fg-stock-helper");
      for (const it of input.items) {
        const qty = parseFloat(it.quantity) || 0;
        if (qty <= 0) throw new Error(`Невалидна количина за „${it.description}“`);
        if (it.orderItemId) {
          const oi = (await getPool().query(
            `SELECT description, COALESCE(delivered_qty,0) AS delivered_qty FROM order_items WHERE id = $1`, [it.orderItemId])).rows[0];
          if (!oi) throw new Error(`Ставка од нарачка #${it.orderItemId} не постои`);
          const returned = await alreadyReturnedQty({ orderItemId: it.orderItemId });
          const max = returnableQty(Number(oi.delivered_qty), returned);
          if (qty - max > 0.0005) {
            throw new Error(`„${it.description}“: бараш ${fmtQty(qty)}, може да се врати најмногу ${fmtQty(max)} (испорачано ${fmtQty(oi.delivered_qty)}, веќе вратено ${fmtQty(returned)})`);
          }
        } else if (it.productId && input.invoiceId) {
          const returned = await alreadyReturnedQty({ productId: it.productId, invoiceId: input.invoiceId });
          // soft check against invoice line qty
          const invLine = (await getPool().query(
            `SELECT COALESCE(SUM(quantity),0) AS q FROM document_items
             WHERE document_id = $1 AND document_type = 'invoice' AND product_id = $2`,
            [input.invoiceId, it.productId])).rows[0];
          const max = returnableQty(Number(invLine?.q ?? 0), returned);
          if (max > 0 && qty - max > 0.0005) {
            throw new Error(`„${it.description}“: бараш ${fmtQty(qty)}, може да се врати најмногу ${fmtQty(max)} од фактурата`);
          }
        }
        await getPool().query(
          `INSERT INTO sales_return_items (return_id, description, quantity, unit, unit_price, total_price, product_id, order_item_id, restock)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [returnId, it.description, it.quantity, it.unit, it.unitPrice, it.totalPrice, it.productId ?? null, it.orderItemId ?? null, it.restock !== false],
        );
        if (it.restock !== false && it.productId) {
          await restockFg(it.productId, qty, { notes: `поврат ${number}` });
        }
      }

      let creditNoteId: number | null = null;
      if (orig) {
        const { nextSequential, assertSequential } = await import("./invoice-numbering");
        const kn = await nextSequential("creditNote", Number(input.issueDate.slice(0, 4)));
        const knNum = await assertSequential("creditNote", kn, input.issueDate);
        const ins = await getPool().query(
          `INSERT INTO invoices (invoice_number, customer_id, order_id, status, invoice_type, issue_date, subtotal, vat_rate, vat_amount, total_amount, currency, notes, original_invoice_id, salesperson, language, vat_exempt_reason)
           VALUES ($1,$2,$3,'issued','credit_note',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [knNum, input.customerId, orig.order_id, input.issueDate, subtotal.toFixed(2), String(vatRate), vatAmount.toFixed(2), totalAmount.toFixed(2),
           orig.currency, input.notes ?? `Поврат ${number}`, input.invoiceId, orig.salesperson ?? null, orig.language ?? "mk", orig.vat_exempt_reason ?? null],
        );
        creditNoteId = Number(ins.rows[0].id);
        for (const it of input.items) {
          await getPool().query(
            `INSERT INTO document_items (document_id, document_type, description, quantity, unit, unit_price, total_price, vat_rate, product_id, item_type)
             VALUES ($1,'invoice',$2,$3,$4,$5,$6,$7,$8,$9)`,
            [creditNoteId, it.description, it.quantity, it.unit, it.unitPrice, it.totalPrice, it.vatRate ?? "18", it.productId ?? null, it.productId ? "product" : "manual"],
          );
        }
        await getPool().query(`UPDATE sales_returns SET credit_note_id = $1 WHERE id = $2`, [creditNoteId, returnId]);
        await refreshPaymentStatus("invoice", Number(input.invoiceId));
      }

      await logAudit({ action: "CREATE", entityType: "sales_return", entityId: returnId, description: `Поврат ${number}` }).catch(() => {});
      return { id: returnId, number, creditNoteId, subtotal, vatAmount, totalAmount };
    }),

  salesReturnList: publicQuery.query(async () => {
    const rows = await getPool().query(
      `SELECT r.*, COALESCE(NULLIF(c.company, ''), c.name) AS customer FROM sales_returns r
       LEFT JOIN customers c ON c.id = r.customer_id ORDER BY r.created_at DESC LIMIT 200`,
    ).then((x) => x.rows).catch(() => []);
    return rows.map((r: any) => ({
      id: r.id, number: r.number, customerId: r.customer_id, customer: r.customer,
      orderId: r.order_id, invoiceId: r.invoice_id, creditNoteId: r.credit_note_id,
      status: r.status, reason: r.reason, notes: r.notes, issueDate: r.issue_date, createdAt: r.created_at,
    }));
  }),
});
