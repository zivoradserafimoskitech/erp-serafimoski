import { describe, it, expect } from "vitest";
import { planReminders, buildEmailLog, smtpFromEnv, followupDays, dailyTasksText, countMk } from "./crm-automation";

const base = { today: "2026-10-10", quoteFollowupDays: 3, quotes: [], deals: [], tasks: [] };

describe("planReminders", () => {
  it("„Јави се“ само за испратени понуди постари од N дена; датумот на праќање е дел од клучот", () => {
    const r = planReminders({
      ...base,
      quotes: [
        { id: 1, number: "П-1", customerId: 5, customer: "Метал Про", sentAt: "2026-10-06", status: "sent", opportunityId: 9, owner: "Марко" },
        { id: 2, number: "П-2", customerId: 5, customer: null, sentAt: "2026-10-08", status: "sent", opportunityId: null, owner: null },
        { id: 3, number: "П-3", customerId: 5, customer: null, sentAt: "2026-09-01", status: "accepted", opportunityId: null, owner: null },
      ],
    });
    expect(r.tasks.map((t) => t.autoKey)).toEqual(["quote_followup:1:2026-10-06"]);
    expect(r.tasks[0]).toMatchObject({ assignee: "Марко", customerId: 5, opportunityId: 9, quotationId: 1, dueDate: "2026-10-10", subject: "Јави се за понудата П-1 — Метал Про (испратена 06.10.2026, нема одговор)" });
    expect(r.notifications[0]).toMatchObject({ dedupeKey: "quote_followup:1:2026-10-06", recipient: "Марко", link: "/ponudi?open=1" });
  });

  it("ги почитува поставените денови", () => {
    const q = { id: 1, number: "П-1", customerId: 1, customer: null, sentAt: "2026-10-06", status: "sent", opportunityId: null, owner: null };
    expect(planReminders({ ...base, quoteFollowupDays: 5, quotes: [q] }).tasks).toHaveLength(0);
    expect(planReminders({ ...base, quoteFollowupDays: 4, quotes: [q] }).tasks).toHaveLength(1);
  });

  it("картичка со поминат рок → задача; рокот е дел од клучот (нов рок = нов потсетник)", () => {
    const r = planReminders({
      ...base,
      deals: [
        { id: 7, title: "Хала", customerId: 2, expectedClose: "2026-10-09", stage: "quoted", owner: "Елена" },
        { id: 8, title: "Ограда", customerId: 2, expectedClose: "2026-10-10", stage: "new", owner: null },
        { id: 9, title: "Стара", customerId: 2, expectedClose: "2026-01-01", stage: "won", owner: null },
      ],
    });
    expect(r.tasks.map((t) => t.autoKey)).toEqual(["deal_overdue:7:2026-10-09"]);
    expect(r.notifications[0]).toMatchObject({ link: "/crm?deal=7", title: "Помина рокот за одлука (09.10.2026): Хала" });
  });

  it("задачи што доцнат → едно известување дневно по човек, без нова задача", () => {
    const t = (id: number, dueDate: string | null, assignee: string | null) => ({ id, subject: `Задача ${id}`, dueDate, assignee });
    const r = planReminders({ ...base, tasks: [t(1, "2026-10-09", "Марко"), t(2, "2026-10-01", "Марко"), t(3, "2026-10-08", "Елена"), t(4, "2026-10-10", "Елена"), t(5, null, null), t(6, "2026-10-02", null)] });
    expect(r.tasks).toHaveLength(0);
    expect(r.notifications.map((n) => [n.dedupeKey, n.recipient, n.title])).toEqual([
      ["tasks_overdue:Марко:2026-10-10", "Марко", "2 задачи доцнат, најстарата од 01.10.2026"],
      ["tasks_overdue:Елена:2026-10-10", "Елена", "Задача што доцни: Задача 3"],
      ["tasks_overdue::2026-10-10", null, "Задача без извршител доцни: Задача 6"],
    ]);
  });
});

describe("buildEmailLog", () => {
  const contacts = [{ id: 1, email: "Ana@MetalPro.mk" }, { id: 2, email: "ivan@metalpro.mk" }, { id: 3, email: null }];
  it("активност по погоден контакт (to + cc, без разлика на големи букви)", () => {
    const r = buildEmailLog({ to: ["ana@metalpro.mk"], cc: ["ivan@metalpro.mk"], subject: "Понуда П-1", body: "Почитувани", attachment: "Ponuda-P-1.pdf",
      customerId: 5, opportunityId: 9, quotationId: 1, contacts, sentBy: "Марко" });
    expect(r.activities.map((a) => a.contactId)).toEqual([1, 2]);
    expect(r.activities[0]).toMatchObject({ kind: "email", subject: "Е-пошта: Понуда П-1", customerId: 5, opportunityId: 9, quotationId: 1, createdBy: "Марко" });
    expect(r.activities[0].notes).toContain("прилог: Ponuda-P-1.pdf");
    expect(r.log).toMatchObject({ direction: "out", contactId: 1, toAddr: "ana@metalpro.mk", ccAddr: "ivan@metalpro.mk" });
  });
  it("без погоден контакт → една активност на фирмата", () => {
    const r = buildEmailLog({ to: ["drug@x.mk"], subject: "S", body: "B", customerId: 5, opportunityId: null, quotationId: 1, contacts, sentBy: null });
    expect(r.activities).toHaveLength(1);
    expect(r.activities[0].contactId).toBeNull();
    expect(r.log.contactId).toBeNull();
  });
});

describe("помошници", () => {
  it("smtpFromEnv", () => {
    expect(smtpFromEnv({})).toBeNull();
    expect(smtpFromEnv({ SMTP_HOST: "smtp.x.mk", SMTP_USER: "u@x.mk", SMTP_PASS: "p" })).toMatchObject({ port: 587, secure: false, from: "u@x.mk", source: "env" });
    expect(smtpFromEnv({ SMTP_HOST: "h", SMTP_PORT: "465", SMTP_FROM: "ERP <erp@x.mk>" })).toMatchObject({ port: 465, secure: true, from: "ERP <erp@x.mk>" });
    expect(smtpFromEnv({ SMTP_HOST: "h", SMTP_PORT: "465", SMTP_SECURE: "false" })?.secure).toBe(false);
  });
  it("followupDays: поставка → сервер → 3", () => {
    expect(followupDays(undefined)).toBe(3);
    expect(followupDays(undefined, "5")).toBe(5);
    expect(followupDays(7, "5")).toBe(7);
    expect(followupDays(0, "abc")).toBe(3);
  });
  it("countMk: 1 и 21 се еднина, 11 не е", () => {
    expect([1, 2, 11, 21].map((n) => countMk(n, "задача", "задачи"))).toEqual(["1 задача", "2 задачи", "11 задачи", "21 задача"]);
  });
  it("dailyTasksText: доцнат и за денес одделно; клиентот не се повторува", () => {
    const t = dailyTasksText("Марко", "2026-10-10", [
      { subject: "Јави се за понудата П-1 — Метал Про", dueDate: "2026-10-08", customer: "Метал Про" },
      { subject: "Побарај цртеж", dueDate: "2026-10-10", customer: "Градба" },
    ], "https://erp.x.mk/");
    expect(t).toBe("Здраво Марко,\n\nДоцнат:\n  • Јави се за понудата П-1 — Метал Про — од 08.10.2026\n\nЗа денес:\n  • Побарај цртеж (Градба)\n\nОтвори ги: https://erp.x.mk/zadaci");
  });
});
