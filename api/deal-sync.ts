// Понудата и картичката на таблата („Потенцијални продажби“) секогаш кажуваат исто:
//  нацрт → „Се прави понуда“ · испратена → „Понуда пратена“ · прифатена или претворена → „Добиена“ · одбиена → „Изгубена“.
// Важи и обратно: картичка повлечена во „Понуда пратена“, „Добиена“ или „Изгубена“ го менува статусот на понудата.
// Автоматските задачи („Јави се за понуда…“, „Поминат рок…“) се затвораат сами кога причината ќе престане да важи.
import { TRPCError } from "@trpc/server";
import { DEAL_STAGE_LABEL, OLD_DEFAULT_PROBABILITY, STAGE_PROBABILITY, stageChange, stageFromQuotes, type DealStage } from "@contracts/crm";
import { getPool } from "./queries/connection";

type Db = { query: (text: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

/** Клучеви на автоматските задачи; датумот е дел од клучот, па повторно праќање или нов рок значи нов потсетник. */
export const QUOTE_SENT_DAY = `to_char(COALESCE(qt.sent_at, qt.created_at), 'YYYY-MM-DD')`;

async function setStage(db: Db, deal: { id: number; stage: string; probability: number }, to: DealStage, lost?: { reason: string | null; note: string | null }) {
  const ch = stageChange(deal.stage, to, Number(deal.probability));
  await db.query(`UPDATE crm_opportunities SET stage = $2, probability = $3, lost_reason = $4, lost_note = $5,
      closed_at = CASE WHEN $6::boolean THEN COALESCE(closed_at, now()) ELSE NULL END, updated_at = now() WHERE id = $1`,
    [deal.id, to, ch.probability, to === "lost" ? lost?.reason ?? null : null, to === "lost" ? lost?.note ?? null : null, ch.closed]);
  return ch.probability;
}

/** Статусот на понудата ја поместува картичката. Со повеќе понуди за иста продажба важи онаа што е најдалеку. */
export async function syncDealFromQuote(quotationId: number, db: Db = getPool() as any): Promise<void> {
  const deals = (await db.query(`SELECT id, stage, probability FROM crm_opportunities WHERE quotation_id = $1 OR id = (SELECT opportunity_id FROM quotations WHERE id = $1)`, [quotationId])).rows;
  for (const d of deals) {
    const quotes = (await db.query(`SELECT id, status, lost_reason, lost_note FROM quotations
      WHERE opportunity_id = $1 OR id = (SELECT quotation_id FROM crm_opportunities WHERE id = $1) ORDER BY id DESC`, [d.id])).rows;
    const to = stageFromQuotes(quotes.map((x) => String(x.status)));
    if (!to || to === d.stage) continue;
    const lost = quotes.find((x) => Number(x.id) === quotationId && x.status === "rejected") ?? quotes.find((x) => x.status === "rejected");
    await setStage(db, d, to, { reason: lost?.lost_reason ?? null, note: lost?.lost_note ?? null });
  }
  await closeSettledTasks(db);
}

/** Исто, но никогаш не ја руши главната работа (зачувување понуда, претворање во нарачка…). */
export async function syncDealFromQuoteSafe(quotationId: number): Promise<void> {
  await syncDealFromQuote(quotationId).catch((e: any) => console.error("[ПРОДАЖБА] картичката не е усогласена со понудата", quotationId, e?.message ?? e));
}

/**
 * Рачно поместување на картичка (влечење, мени или формулар). Изгубена бара причина.
 * Поврзаната понуда добива ист статус; понуда претворена во нарачка ја држи картичката во „Добиена“.
 */
export async function moveDeal(i: { id: number; stage: DealStage; lostReason?: string | null; lostNote?: string | null; by: string | null }) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    const d = (await client.query(`SELECT id, stage, probability, customer_id, quotation_id FROM crm_opportunities WHERE id = $1 FOR UPDATE`, [i.id])).rows[0];
    if (!d) throw bad("Картичката веќе не постои — освежи ја страницата");
    if (i.stage === "lost" && !i.lostReason) throw bad("Избери зошто е изгубена");
    const qt = (await client.query(`SELECT qt.id, qt.quote_number, qt.status, (SELECT o.order_number FROM orders o WHERE (o.id = qt.converted_order_id OR o.quote_id = qt.id) AND o.status <> 'cancelled' ORDER BY o.id DESC LIMIT 1) AS order_number
      FROM quotations qt WHERE qt.id = COALESCE($2::int, (SELECT MAX(id) FROM quotations WHERE opportunity_id = $1))`, [i.id, d.quotation_id])).rows[0];
    if (qt?.order_number && i.stage !== "won")
      throw bad(`Од понудата ${qt.quote_number} е направена нарачка ${qt.order_number}, па картичката останува „Добиена“. Ако купувачот се откажал, прво откажи ја нарачката.`);
    const probability = await setStage(client as any, d, i.stage, { reason: i.lostReason ?? null, note: i.lostNote ?? null });

    // понудата го добива истиот статус
    let quote: { number: string; status: string } | null = null;
    const setQuote = async (status: string, from: string[], extra = "", params: any[] = []) => {
      if (!qt || !from.includes(qt.status)) return;
      await client.query(`UPDATE quotations SET status = $2${extra}, updated_at = now() WHERE id = $1`, [qt.id, status, ...params]);
      quote = { number: qt.quote_number, status };
    };
    const clear = ", lost_reason = NULL, lost_note = NULL";
    if (i.stage === "quoting") await setQuote("draft", ["rejected", "accepted"], clear); // повторно отворена → понудата пак се уредува
    if (i.stage === "quoted") await setQuote("sent", ["draft", "pending", "rejected", "accepted"], `, sent_at = CASE WHEN sent_at IS NULL OR status IN ('draft','pending') THEN now() ELSE sent_at END${clear}`);
    if (i.stage === "won") await setQuote("accepted", ["draft", "pending", "sent", "expired", "rejected"], clear);
    if (i.stage === "lost") await setQuote("rejected", ["draft", "pending", "sent", "expired", "accepted", "converted"], ", lost_reason = $3, lost_note = $4", [i.lostReason ?? null, i.lostNote ?? null]);

    if (d.stage !== i.stage) {
      await client.query(`INSERT INTO crm_activities (customer_id, opportunity_id, kind, subject, done_at, created_by, auto_key) VALUES ($1,$2,'note',$3, now(), $4, $5)`,
        [d.customer_id, i.id, `Поместена: ${DEAL_STAGE_LABEL[d.stage as DealStage] ?? d.stage} → ${DEAL_STAGE_LABEL[i.stage]}`, i.by, `move:${i.id}:${Date.now()}`]);
    }
    await closeSettledTasks(client as any);
    await client.query("COMMIT");
    return { probability, quote: quote as { number: string; status: string } | null };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Запишан разговор, средба, посета или порака: нова картичка минува во „Во контакт“. Белешка и задача не се контакт. */
export async function touchDeal(id: number, kind: string) {
  const contact = ["call", "meeting", "email", "visit"].includes(kind);
  await getPool().query(`UPDATE crm_opportunities SET updated_at = now(), probability = CASE WHEN $2::boolean AND stage = 'new' AND probability IN (${STAGE_PROBABILITY.new}, ${OLD_DEFAULT_PROBABILITY}) THEN ${STAGE_PROBABILITY.contacted} ELSE probability END,
    stage = CASE WHEN $2::boolean AND stage = 'new' THEN 'contacted' ELSE stage END WHERE id = $1`, [id, contact]);
  if (contact) await closeSettledTasks(); // одговорено на барањето од порталот
}

/** Ги затвора автоматските задачи што веќе не важат и ги означува известувањата без отворена задача како прочитани. */
export async function closeSettledTasks(db: Db = getPool() as any): Promise<number> {
  const r = await db.query(`UPDATE crm_activities a SET done_at = now(), notes = CONCAT_WS(E'\\n', NULLIF(a.notes, ''), 'Затворена автоматски — веќе не е потребна.')
    WHERE a.kind = 'task' AND a.done_at IS NULL AND (
      (a.auto_key LIKE 'quote_followup:%' AND NOT EXISTS (SELECT 1 FROM quotations qt WHERE qt.id = a.quotation_id AND qt.status = 'sent'
        AND a.auto_key = 'quote_followup:' || qt.id || ':' || ${QUOTE_SENT_DAY}))
      OR (a.auto_key LIKE 'deal_overdue:%' AND NOT EXISTS (SELECT 1 FROM crm_opportunities o WHERE o.id = a.opportunity_id AND o.stage NOT IN ('won','lost')
        AND a.auto_key = 'deal_overdue:' || o.id || ':' || to_char(o.expected_close, 'YYYY-MM-DD')))
      OR (a.auto_key LIKE 'portal_request:%' AND NOT EXISTS (SELECT 1 FROM crm_opportunities o WHERE o.id = a.opportunity_id AND o.stage = 'new')))`);
  await db.query(`UPDATE crm_notifications n SET read_at = now() WHERE n.read_at IS NULL AND n.kind IN ('quote_followup', 'deal_overdue', 'portal_request')
    AND NOT EXISTS (SELECT 1 FROM crm_activities a WHERE a.auto_key = n.dedupe_key AND a.done_at IS NULL)`);
  return r.rowCount ?? 0;
}
