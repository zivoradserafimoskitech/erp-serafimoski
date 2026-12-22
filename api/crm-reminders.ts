// Автоматски потсетници за продажбата: испратена понуда без одговор, поминат рок за одлука, задачи што доцнат.
// Создава задачи (crm_activities.auto_key) и известувања (crm_notifications.dedupe_key) — секој клуч само еднаш,
// ги затвора тие што веќе не важат, а ако е вклучено, наутро им праќа на продавачите е-пошта со нивните задачи.
import { z } from "zod";
import { publicQuery } from "./middleware";
import { getPool } from "./queries/connection";
import { iso } from "./rates-helper";
import { mkToday } from "./today";
import { closeSettledTasks, QUOTE_SENT_DAY } from "./deal-sync";
import { canSeeMenu } from "@contracts/roles";
import { planReminders, followupDays, dailyTasksText, countMk, type ReminderInput } from "@contracts/crm-automation";

const q = async (text: string, params: any[] = []) => (await getPool().query(text, params)).rows as any[];
const num = (v: any) => (v === null || v === undefined ? null : Number(v));
const name = (v: any): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Утринската порака се праќа по овој час (македонско време). */
const DIGEST_HOUR = 7;

export const crmReminderSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  quoteFollowupDays: z.number().int().min(1).max(60).optional(),
  digest: z.boolean().default(false),
  /** продавач (име како во „Продавач“) → е-пошта за утринската порака */
  emails: z.record(z.string(), z.string().email()).default({}),
});
export type CrmReminderSettings = z.infer<typeof crmReminderSettingsSchema>;

async function kvGet(key: string): Promise<string | null> {
  return (await q(`SELECT value FROM app_kv WHERE key = $1`, [key]))[0]?.value ?? null;
}
async function kvSet(key: string, value: string) {
  await q(`INSERT INTO app_kv (key, value, updated_at) VALUES ($1,$2,now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [key, value]);
}
export async function getCrmReminderSettings() {
  const raw = await kvGet("crm_reminders");
  let s: CrmReminderSettings;
  try { s = crmReminderSettingsSchema.parse(raw ? JSON.parse(raw) : {}); } catch { s = crmReminderSettingsSchema.parse({}); }
  return { ...s, effectiveDays: followupDays(s.quoteFollowupDays, process.env.CRM_QUOTE_FOLLOWUP_DAYS) };
}

/** Податоци за planReminders. Старите записи (понуди пред 60, рокови пред 90 дена) се прескокнуваат за да нема поплава при прво пуштање. */
export async function loadReminderInput(today: string, days: number): Promise<ReminderInput> {
  const quotes = await q(`SELECT qt.id, qt.quote_number, qt.customer_id, COALESCE(NULLIF(c.company, ''), c.name) AS customer, ${QUOTE_SENT_DAY} AS sent_day,
      qt.status, COALESCE(qt.opportunity_id, o.id) AS opportunity_id, COALESCE(NULLIF(TRIM(qt.salesperson), ''), NULLIF(TRIM(o.owner), ''), NULLIF(TRIM(c.owner), '')) AS owner
    FROM quotations qt LEFT JOIN customers c ON c.id = qt.customer_id
    LEFT JOIN LATERAL (SELECT x.id, x.owner FROM crm_opportunities x WHERE x.id = qt.opportunity_id OR x.quotation_id = qt.id ORDER BY (x.id = qt.opportunity_id) DESC NULLS LAST LIMIT 1) o ON true
    WHERE qt.status = 'sent' AND COALESCE(qt.sent_at, qt.created_at) >= $1::date - 60`, [today]);
  const deals = await q(`SELECT o.id, o.title, o.customer_id, to_char(o.expected_close, 'YYYY-MM-DD') AS expected_close, o.stage, COALESCE(NULLIF(TRIM(o.owner), ''), NULLIF(TRIM(c.owner), '')) AS owner
    FROM crm_opportunities o LEFT JOIN customers c ON c.id = o.customer_id
    WHERE o.stage IN ('new','contacted','quoting','quoted') AND o.expected_close < $1::date AND o.expected_close >= $1::date - 90`, [today]);
  const tasks = await q(`SELECT id, subject, due_date, assignee FROM crm_activities WHERE kind = 'task' AND done_at IS NULL AND due_date < $1::date`, [today]);
  return {
    today, quoteFollowupDays: days,
    quotes: quotes.map((r) => ({ id: Number(r.id), number: r.quote_number, customerId: num(r.customer_id), customer: r.customer, sentAt: r.sent_day, status: r.status, opportunityId: num(r.opportunity_id), owner: name(r.owner) })),
    deals: deals.map((r) => ({ id: Number(r.id), title: r.title, customerId: num(r.customer_id), expectedClose: r.expected_close, stage: r.stage, owner: name(r.owner) })),
    tasks: tasks.map((r) => ({ id: Number(r.id), subject: r.subject, dueDate: iso(r.due_date), assignee: name(r.assignee) })),
  };
}

/** Едно извршување. Безбедно за повторување: постоечките клучеви се прескокнуваат. */
export async function runCrmReminders(opts: { today?: string } = {}) {
  const s = await getCrmReminderSettings();
  const today = opts.today ?? mkToday();
  const tasksClosed = await closeSettledTasks();
  // задачите се создаваат први, па известувањето „доцнат“ не ги брои тие што штотуку се направени
  const plan = planReminders(await loadReminderInput(today, s.effectiveDays));
  let tasksCreated = 0, notificationsCreated = 0;
  for (const t of plan.tasks) {
    const r = await getPool().query(`INSERT INTO crm_activities (customer_id, opportunity_id, quotation_id, kind, subject, due_date, assignee, auto_key, created_by)
      VALUES ($1,$2,$3,'task',$4,$5,$6,$7,'програмата') ON CONFLICT (auto_key) DO NOTHING`,
      [t.customerId, t.opportunityId, t.quotationId, t.subject, t.dueDate, t.assignee, t.autoKey]);
    tasksCreated += r.rowCount ?? 0;
  }
  for (const n of plan.notifications) {
    const r = await getPool().query(`INSERT INTO crm_notifications (recipient, kind, title, link, dedupe_key) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING`,
      [n.recipient, n.kind, n.title, n.link, n.dedupeKey]);
    notificationsCreated += r.rowCount ?? 0;
  }
  // „задачи што доцнат“ важи само денешното; вчерашното не треба да стои како ново
  await q(`UPDATE crm_notifications SET read_at = now() WHERE kind = 'tasks_overdue' AND read_at IS NULL AND NOT (dedupe_key = ANY($1::text[]))`,
    [plan.notifications.filter((n) => n.kind === "tasks_overdue").map((n) => n.dedupeKey)]);
  return { today, tasksCreated, tasksClosed, notificationsCreated };
}

/** Утринска порака: на секој продавач со внесена е-пошта — неговите задачи што доцнат и за денес, и тие без извршител. */
export async function sendDailyTasks(opts: { today?: string } = {}): Promise<number> {
  const s = await getCrmReminderSettings();
  const { mailTransport, mailReady } = await import("./mail-router");
  const people = Object.entries(s.emails);
  if (!s.digest || !people.length || !(await mailReady())) return 0;
  const today = opts.today ?? mkToday();
  const rows = (await q(`SELECT a.subject, a.due_date, a.assignee, COALESCE(NULLIF(c.company, ''), c.name) AS customer FROM crm_activities a LEFT JOIN customers c ON c.id = a.customer_id
    WHERE a.kind = 'task' AND a.done_at IS NULL AND a.due_date <= $1::date ORDER BY a.due_date, a.id`, [today]))
    .map((r) => ({ subject: r.subject as string, dueDate: iso(r.due_date), assignee: name(r.assignee), customer: r.customer as string | null }));
  const { t, from } = await mailTransport();
  let sent = 0;
  for (const [who, to] of people) {
    const mine = rows.filter((r) => r.assignee === who || !r.assignee);
    if (!mine.length) continue;
    await t.sendMail({ from, to, subject: `${countMk(mine.length, "задача", "задачи")} за денес`, text: dailyTasksText(who, today, mine, process.env.APP_URL) });
    sent++;
  }
  return sent;
}

const skopjeHour = () => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Skopje", hour: "2-digit", hour12: false }).format(new Date())) % 24;

export function startCrmReminderScheduler() {
  if (process.env.CRM_REMINDERS_DISABLED === "true") { console.log("[ПРОДАЖБА] потсетниците се исклучени (CRM_REMINDERS_DISABLED=true)"); return; }
  const tick = async () => {
    try {
      const s = await getCrmReminderSettings();
      if (!s.enabled) return;
      const r = await runCrmReminders();
      if (r.tasksCreated || r.tasksClosed || r.notificationsCreated) console.log(`[ПРОДАЖБА] задачи +${r.tasksCreated}, затворени ${r.tasksClosed}, известувања +${r.notificationsCreated}`);
      if (s.digest && skopjeHour() >= DIGEST_HOUR && (await kvGet("crm_reminders:digest")) !== r.today) {
        await kvSet("crm_reminders:digest", r.today); // прво означи (да не се прати двапати ако падне на половина)
        const n = await sendDailyTasks();
        if (n) console.log(`[ПРОДАЖБА] утринска порака до ${n} продавачи`);
      }
    } catch (e: any) { console.error("[ПРОДАЖБА] потсетници:", e?.message ?? e); }
  };
  setTimeout(tick, 90_000);
  setInterval(tick, 30 * 60_000);
}

// ───────────── процедури (се спојуваат во crmRouter) ─────────────

/** Со најава: мои и (за улогите што работат во Продажба) општите. Без најава (отворен режим): сите. */
const recipientWhere = (ctx: any, p: any[]) => {
  const me = ctx?.actor?.id ? ctx.actor.name : null;
  if (!me) return "TRUE";
  p.push(me);
  return canSeeMenu(ctx.actor.role, "/zadaci") ? `(recipient = $${p.length} OR recipient IS NULL)` : `recipient = $${p.length}`;
};

export const crmReminderProcedures = {
  notificationList: publicQuery.input(z.object({ limit: z.number().int().min(1).max(200).default(30) }).optional()).query(async ({ input, ctx }) => {
    const p: any[] = [];
    const w = recipientWhere(ctx, p);
    const rows = await q(`SELECT * FROM crm_notifications WHERE ${w} ORDER BY (read_at IS NULL) DESC, created_at DESC LIMIT ${input?.limit ?? 30}`, p);
    const unread = (await q(`SELECT COUNT(*)::int n FROM crm_notifications WHERE read_at IS NULL AND ${w}`, p))[0]?.n ?? 0;
    return { unread, items: rows.map((r) => ({ id: Number(r.id), kind: r.kind as string, title: r.title as string, link: r.link as string | null, recipient: r.recipient as string | null, read: !!r.read_at, createdAt: r.created_at })) };
  }),
  notificationRead: publicQuery.input(z.object({ id: z.number() })).mutation(async ({ input, ctx }) => {
    const p: any[] = [];
    const w = recipientWhere(ctx, p);
    await q(`UPDATE crm_notifications SET read_at = now() WHERE read_at IS NULL AND ${w} AND id = $${p.length + 1}`, [...p, input.id]);
    return { success: true };
  }),
  notificationReadAll: publicQuery.mutation(async ({ ctx }) => {
    const p: any[] = [];
    const w = recipientWhere(ctx, p);
    await q(`UPDATE crm_notifications SET read_at = now() WHERE read_at IS NULL AND ${w}`, p);
    return { success: true };
  }),
  crmRemindersGet: publicQuery.query(async () => {
    const { mailReady } = await import("./mail-router");
    const s = await getCrmReminderSettings();
    return { ...s, mailReady: await mailReady(), disabledOnServer: process.env.CRM_REMINDERS_DISABLED === "true" || process.env.DISABLE_REMINDERS === "true" };
  }),
  crmRemindersSet: publicQuery.input(crmReminderSettingsSchema).mutation(async ({ input }) => {
    await kvSet("crm_reminders", JSON.stringify(input));
    return { success: true };
  }),
  crmRemindersRunNow: publicQuery.mutation(async () => runCrmReminders()),
};
