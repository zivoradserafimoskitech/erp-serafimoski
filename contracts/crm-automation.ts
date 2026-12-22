// Потсетници за продажбата и запис на пратена е-пошта — чиста логика (без база). Покриена со тестови.
import { daysBetween } from "./crm";

// ───────────── автоматски потсетници ─────────────

export type ReminderInput = {
  today: string;
  quoteFollowupDays: number;
  /** испратени понуди без одговор */
  quotes: { id: number; number: string; customerId: number | null; customer: string | null; sentAt: string; status: string; opportunityId: number | null; owner: string | null }[];
  /** отворени картички (потенцијални продажби) */
  deals: { id: number; title: string; customerId: number | null; expectedClose: string | null; stage: string; owner: string | null }[];
  /** отворени задачи */
  tasks: { id: number; subject: string; dueDate: string | null; assignee: string | null }[];
};

export type PlannedTask = {
  autoKey: string; kind: "task"; subject: string; dueDate: string; assignee: string | null;
  customerId: number | null; opportunityId: number | null; quotationId: number | null;
};
export type PlannedNotification = { dedupeKey: string; kind: string; title: string; link: string; recipient: string | null };

/** 2026-10-05 → 05.10.2026 */
export const dmy = (ymd: string) => `${ymd.slice(8, 10)}.${ymd.slice(5, 7)}.${ymd.slice(0, 4)}`;

/** 1 задача, 2 задачи, 21 задача, 11 задачи. */
export const countMk = (n: number, one: string, many: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : many}`;

/**
 * Што треба да се создаде сега. Може да се повторува: секој клуч се создава само еднаш, а датумот е дел од клучот.
 *  • понуда испратена пред N или повеќе дена, без одговор → задача „Јави се“ (по секое праќање)
 *  • картичка со поминат рок за одлука → задача да се провери (по секој рок)
 *  • задачи што доцнат → едно известување дневно по човек
 */
export function planReminders(i: ReminderInput): { tasks: PlannedTask[]; notifications: PlannedNotification[] } {
  const tasks: PlannedTask[] = [];
  const notifications: PlannedNotification[] = [];
  const days = Math.max(1, Math.floor(i.quoteFollowupDays || 3));
  for (const q of i.quotes) {
    const sent = q.sentAt.slice(0, 10);
    if (q.status !== "sent" || daysBetween(sent, i.today) < days) continue;
    const key = `quote_followup:${q.id}:${sent}`;
    tasks.push({
      autoKey: key, kind: "task", subject: `Јави се за понудата ${q.number}${q.customer ? ` — ${q.customer}` : ""} (испратена ${dmy(sent)}, нема одговор)`.slice(0, 300),
      dueDate: i.today, assignee: q.owner, customerId: q.customerId, opportunityId: q.opportunityId, quotationId: q.id,
    });
    notifications.push({ dedupeKey: key, kind: "quote_followup", title: `Понудата ${q.number}${q.customer ? ` за ${q.customer}` : ""} чека одговор од ${dmy(sent)}`.slice(0, 300), link: `/ponudi?open=${q.id}`, recipient: q.owner });
  }
  for (const d of i.deals) {
    if (!d.expectedClose || d.stage === "won" || d.stage === "lost" || d.expectedClose >= i.today) continue;
    const key = `deal_overdue:${d.id}:${d.expectedClose}`;
    tasks.push({
      autoKey: key, kind: "task", subject: `Провери „${d.title}“ — рокот за одлука беше ${dmy(d.expectedClose)}. Внеси нов рок или затвори ја.`.slice(0, 300),
      dueDate: i.today, assignee: d.owner, customerId: d.customerId, opportunityId: d.id, quotationId: null,
    });
    notifications.push({ dedupeKey: key, kind: "deal_overdue", title: `Помина рокот за одлука (${dmy(d.expectedClose)}): ${d.title}`.slice(0, 300), link: `/crm?deal=${d.id}`, recipient: d.owner });
  }
  const late = new Map<string, typeof i.tasks>();
  for (const t of i.tasks) if (t.dueDate && t.dueDate < i.today) late.set(t.assignee ?? "", [...(late.get(t.assignee ?? "") ?? []), t]);
  for (const [who, list] of late) {
    const n = list.length;
    notifications.push({
      dedupeKey: `tasks_overdue:${who}:${i.today}`.slice(0, 160), kind: "tasks_overdue", link: "/zadaci", recipient: who || null,
      title: (n === 1 ? `${who ? "Задача што доцни" : "Задача без извршител доцни"}: ${list[0].subject}`
        : `${countMk(n, "задача", "задачи")}${who ? "" : " без извршител"} ${n % 10 === 1 && n % 100 !== 11 ? "доцни" : "доцнат"}, најстарата од ${dmy(list.map((t) => t.dueDate!).sort()[0])}`).slice(0, 300),
    });
  }
  return { tasks, notifications };
}

// ───────────── запис на пратена е-пошта ─────────────

export type EmailLogInput = {
  to: string[]; cc?: string[]; subject: string; body: string; attachment?: string | null;
  customerId: number | null; opportunityId: number | null; quotationId: number | null;
  contacts: { id: number; email: string | null }[];
  sentBy: string | null;
};

/**
 * Од пратена порака: еден ред во лог + по една активност „email“ за секој погоден контакт
 * (или една за фирмата ако не е погоден ниту еден контакт).
 */
export function buildEmailLog(i: EmailLogInput) {
  const lower = new Set([...i.to, ...(i.cc ?? [])].map((e) => e.trim().toLowerCase()));
  const matched = i.contacts.filter((c) => c.email && lower.has(c.email.trim().toLowerCase()));
  const log = {
    direction: "out" as const, customerId: i.customerId, contactId: matched[0]?.id ?? null, opportunityId: i.opportunityId, quotationId: i.quotationId,
    toAddr: i.to.join(", "), ccAddr: i.cc?.length ? i.cc.join(", ") : null, subject: i.subject.slice(0, 300), body: i.body, attachment: i.attachment ?? null, sentBy: i.sentBy,
  };
  const notes = `До: ${log.toAddr}${log.ccAddr ? ` · копија: ${log.ccAddr}` : ""}${i.attachment ? ` · прилог: ${i.attachment}` : ""}\n\n${i.body}`.slice(0, 5000);
  const base = { kind: "email" as const, subject: `Е-пошта: ${i.subject}`.slice(0, 300), notes, customerId: i.customerId, opportunityId: i.opportunityId, quotationId: i.quotationId, createdBy: i.sentBy };
  const activities = matched.length ? matched.map((c) => ({ ...base, contactId: c.id })) : [{ ...base, contactId: null as number | null }];
  return { log, activities };
}

// ───────────── поставка за праќање од серверот ─────────────

export type SmtpConfig = { host: string; port: number; secure: boolean; user: string; pass: string; from: string; source: "settings" | "env" };

/** Од променливите на серверот (SMTP_HOST/PORT/USER/PASS/FROM, по желба SMTP_SECURE); null ако не се поставени. */
export function smtpFromEnv(env: Record<string, string | undefined>): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  if (!host) return null;
  const port = Number(env.SMTP_PORT) || 587;
  const user = env.SMTP_USER?.trim() ?? "";
  const sec = (env.SMTP_SECURE ?? "").toLowerCase();
  return {
    host, port, user, pass: env.SMTP_PASS ?? "",
    secure: sec ? sec === "true" || sec === "1" : port === 465,
    from: env.SMTP_FROM?.trim() || user,
    source: "env",
  };
}

/** По колку дена без одговор се создава „Јави се“: поставка → променлива на серверот → 3. */
export function followupDays(setting: unknown, env?: string): number {
  const n = Number(setting) || Number(env) || 3;
  return Math.min(60, Math.max(1, Math.floor(n)));
}

/** Утринска порака до еден човек: задачите за денес и тие што доцнат. */
export function dailyTasksText(name: string, today: string, tasks: { subject: string; dueDate: string | null; customer: string | null }[], baseUrl?: string): string {
  const line = (t: (typeof tasks)[number]) => `  • ${t.subject}${t.customer && !t.subject.includes(t.customer) ? ` (${t.customer})` : ""}${t.dueDate && t.dueDate < today ? ` — од ${dmy(t.dueDate)}` : ""}`;
  const late = tasks.filter((t) => t.dueDate && t.dueDate < today), now = tasks.filter((t) => !t.dueDate || t.dueDate >= today);
  return [
    `Здраво ${name},`, "",
    ...(late.length ? ["Доцнат:", ...late.map(line), ""] : []),
    ...(now.length ? ["За денес:", ...now.map(line), ""] : []),
    baseUrl ? `Отвори ги: ${baseUrl.replace(/\/$/, "")}/zadaci` : "Сите се во „Мои задачи“ во програмата.",
  ].join("\n");
}
