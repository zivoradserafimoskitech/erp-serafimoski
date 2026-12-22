// Заштита при бришење. Базата нема надворешни клучеви, па избришан запис би оставил документи без клиент,
// нарачка или производ. Затоа: запис со поврзани документи не се брише — се деактивира или се откажува.
import { TRPCError } from "@trpc/server";
import { getPool } from "./queries/connection";

export type Link = { label: string; sql: string };

/** Колку поврзани записи има по секоја врска ($1 = id); непостоечка табела/колона (стара база) се прескокнува. */
export async function countLinks(id: number, links: Link[]): Promise<string[]> {
  const found: string[] = [];
  for (const l of links) {
    try {
      const n = Number((await getPool().query(`SELECT COUNT(*)::int AS n FROM (${l.sql}) x`, [id])).rows[0]?.n ?? 0);
      if (n > 0) found.push(`${l.label}: ${n}`);
    } catch (e: any) {
      if (e?.code !== "42P01" && e?.code !== "42703") throw e;
    }
  }
  return found;
}

/** Има поврзани документи → грешка што ги набројува и кажува што да се направи наместо бришење. */
export async function assertNoLinks(what: string, id: number, links: Link[], instead: string) {
  const found = await countLinks(id, links);
  if (found.length)
    throw new TRPCError({ code: "BAD_REQUEST", message: `${what} не може да се избрише — има поврзани документи (${found.join(", ")}). ${instead}` });
}

/**
 * Шифрарник (клиент, добавувач, производ, услуга, машина): со историја се деактивира наместо да се брише.
 * `own` се табелите што му припаѓаат само на клиентот (контакти, белешки, цени) и се бришат заедно со него.
 */
export async function deleteOrDeactivate(table: string, id: number, links: Link[], what: string, own: string[] = []) {
  const found = await countLinks(id, links);
  if (found.length) {
    await getPool().query(`UPDATE ${table} SET is_active = 'inactive' WHERE id = $1`, [id]);
    return { success: true, deactivated: true, message: `${what} има поврзани документи (${found.join(", ")}), па наместо бришење се деактивира — историјата останува.` };
  }
  for (const t of own) await getPool().query(`DELETE FROM ${t} WHERE customer_id = $1`, [id]);
  await getPool().query(`DELETE FROM ${table} WHERE id = $1`, [id]);
  return { success: true, deactivated: false, message: "" };
}

export const LINKS = {
  customer: [
    { label: "понуди", sql: `SELECT 1 FROM quotations WHERE customer_id = $1` },
    { label: "нарачки", sql: `SELECT 1 FROM orders WHERE customer_id = $1` },
    { label: "фактури", sql: `SELECT 1 FROM invoices WHERE customer_id = $1` },
    { label: "испратници", sql: `SELECT 1 FROM delivery_notes WHERE customer_id = $1` },
    { label: "поврати", sql: `SELECT 1 FROM sales_returns WHERE customer_id = $1` },
    { label: "плаќања во благајна", sql: `SELECT 1 FROM cash_transactions WHERE customer_id = $1` },
    { label: "компензации", sql: `SELECT 1 FROM compensations WHERE customer_id = $1` },
    { label: "потенцијални продажби", sql: `SELECT 1 FROM crm_opportunities WHERE customer_id = $1` },
  ],
  supplier: [
    { label: "нарачки за набавка", sql: `SELECT 1 FROM purchase_orders WHERE supplier_id = $1` },
    { label: "приемници", sql: `SELECT 1 FROM receipts WHERE supplier_id = $1` },
    { label: "влезни фактури", sql: `SELECT 1 FROM incoming_invoices WHERE supplier_id = $1` },
    { label: "плаќања во благајна", sql: `SELECT 1 FROM cash_transactions WHERE supplier_id = $1` },
    { label: "компензации", sql: `SELECT 1 FROM compensations WHERE supplier_id = $1` },
    { label: "налози за плаќање", sql: `SELECT 1 FROM payment_order_items WHERE supplier_id = $1` },
    { label: "основни средства", sql: `SELECT 1 FROM fixed_assets WHERE supplier_id = $1` },
  ],
  product: [
    { label: "ставки во нарачки", sql: `SELECT 1 FROM order_items WHERE product_id = $1` },
    { label: "ставки во фактури и испратници", sql: `SELECT 1 FROM document_items WHERE product_id = $1` },
    { label: "ставки во понуди", sql: `SELECT 1 FROM quotation_items WHERE item_type = 'product' AND reference_id = $1` },
    { label: "залиха на готови производи", sql: `SELECT 1 FROM finished_goods_stock WHERE product_id = $1 AND quantity <> 0` },
    { label: "поврати", sql: `SELECT 1 FROM sales_return_items WHERE product_id = $1` },
  ],
  service: [
    { label: "ставки во понуди", sql: `SELECT 1 FROM quotation_items WHERE item_type = 'service' AND reference_id = $1` },
    { label: "ставки во фактури", sql: `SELECT 1 FROM document_items WHERE service_id = $1` },
  ],
  machine: [
    { label: "операции во налози", sql: `SELECT 1 FROM work_order_operations WHERE machine_id = $1` },
    { label: "технолошки постапки", sql: `SELECT 1 FROM product_routings WHERE machine_id = $1` },
    { label: "застои", sql: `SELECT 1 FROM machine_downtime WHERE machine_id = $1` },
    { label: "планови за одржување", sql: `SELECT 1 FROM maintenance_plans WHERE machine_id = $1` },
    { label: "записи за одржување", sql: `SELECT 1 FROM maintenance_logs WHERE machine_id = $1` },
    { label: "услуги", sql: `SELECT 1 FROM services WHERE machine_id = $1` },
  ],
} satisfies Record<string, Link[]>;
