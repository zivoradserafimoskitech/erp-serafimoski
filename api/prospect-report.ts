// „Најди клиенти“: кои дејности ги имаат најдобрите купувачи и што донесе пребарувањето, до фактура.
import { q } from "./prospect-db";
import { mkdConverter } from "./crm-pro";
import { lookupFirm } from "./prospect-directory";
import { activityOf, isInstitution, nameKey, townFromLegalName, townOf, type ActivityKey } from "@contracts/prospects";

const INVOICED = `i.invoice_type IN ('standard','credit_note') AND i.status NOT IN ('draft','cancelled')`;
const AMOUNT = `SUM(CASE WHEN i.invoice_type = 'credit_note' THEN -ABS(i.subtotal) ELSE i.subtotal END)`;

export type BestActivity = { activity: ActivityKey; count: number; value: number; names: string[] };
/** Дејностите на најдобрите 60 купувачи во последните две години (без ДДВ, во денари). Дејноста се чита од именикот или од името. */
export async function bestActivities(today: string): Promise<BestActivity[]> {
  const mkd = await mkdConverter(), by = new Map<number, { name: string; legal: string; city: string | null; value: number }>();
  for (const r of await q(`SELECT c.id, c.name, c.company, c.city, i.currency, ${AMOUNT} AS v FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE ${INVOICED} AND i.issue_date >= $1::date - 730 GROUP BY c.id, i.currency`, [today])) {
    const x = by.get(Number(r.id)) ?? { name: (r.company || r.name) as string, legal: r.name as string, city: r.city as string | null, value: 0 };
    x.value += mkd(r.v, r.currency) ?? 0; by.set(Number(r.id), x);
  }
  const out = new Map<ActivityKey, BestActivity>();
  for (const c of [...by.values()].filter((x) => x.value > 0).sort((a, b) => b.value - a.value).slice(0, 60)) {
    const found = isInstitution(c.name) || isInstitution(c.legal) ? null : await lookupFirm(nameKey(c.legal), townOf(c.city) ?? c.city ?? townFromLegalName(c.legal)).catch(() => null);
    const a = isInstitution(c.name) || isInstitution(c.legal) ? "javni" : found?.activity ?? activityOf(null, c.legal);
    if (!a || a === "ostanato") continue;
    const x = out.get(a) ?? { activity: a, count: 0, value: 0, names: [] };
    x.count++; x.value += c.value; if (x.names.length < 3) x.names.push(c.name); out.set(a, x);
  }
  return [...out.values()].map((x) => ({ ...x, value: Math.round(x.value) })).sort((a, b) => b.value - a.value);
}

export type SourceResult = { kind: string; found: number; worked: number; clients: number; invoiced: number };
/** По извор: колку фирми се најдени, на колку сме се јавиле, колку станаа клиенти и колку им е фактурирано оттогаш (без ДДВ, во денари). */
export async function sourceResults(): Promise<SourceResult[]> {
  const rows = await q(`SELECT p.kind, COUNT(*)::int AS found, COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM prospect_events e WHERE e.prospect_id = p.id AND e.kind = 'call'))::int AS worked, COUNT(*) FILTER (WHERE p.converted_at IS NOT NULL)::int AS clients FROM prospects p GROUP BY p.kind`);
  const mkd = await mkdConverter(), money = new Map<string, number>(), seen = new Set<number>();
  for (const r of await q(`SELECT p.kind, i.id, i.invoice_type, i.subtotal, i.currency FROM prospects p JOIN invoices i ON i.customer_id = p.customer_id WHERE p.converted_at IS NOT NULL AND ${INVOICED} AND i.issue_date >= p.converted_at::date ORDER BY p.converted_at`)) {
    if (seen.has(Number(r.id))) continue; seen.add(Number(r.id)); // две фирми поврзани со ист клиент: фактурата се брои еднаш
    const v = r.invoice_type === "credit_note" ? -Math.abs(Number(r.subtotal)) : Number(r.subtotal);
    money.set(r.kind, (money.get(r.kind) ?? 0) + (mkd(v, r.currency) ?? 0));
  }
  return rows.map((r) => ({ kind: r.kind as string, found: r.found as number, worked: r.worked as number, clients: r.clients as number, invoiced: Math.round(money.get(r.kind) ?? 0) })).sort((a, b) => b.invoiced - a.invoiced || b.clients - a.clients || b.worked - a.worked || b.found - a.found);
}
