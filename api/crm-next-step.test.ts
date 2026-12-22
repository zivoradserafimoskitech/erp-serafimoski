import { describe, it, expect } from "vitest";
import { nextStepFromTimeline } from "./crm-next-step";

describe("nextStepFromTimeline", () => {
  it("без понуда → Направи понуда", () => {
    expect(nextStepFromTimeline({ stage: "new", quote: null, order: null, hasDn: false, hasInvoice: false }).action).toBe("create_quote");
  });
  it("со понуда без нарачка → понудата, со објаснување според статусот", () => {
    const next = (status: string, sentAt: string | null = null) => nextStepFromTimeline({ stage: "quoted", quote: { id: 5, number: "П-12", status, sentAt }, order: null, hasDn: false, hasInvoice: false });
    const n = next("sent", "2026-12-03");
    expect(n.action).toBe("open_quote");
    expect(n.href).toContain("open=5");
    expect(n.text).toBe("Понудата П-12 е пратена на 03.12.2026. Провери дали клиентот одлучил.");
    expect(next("draft").text).toContain("уште не е пратена");
    expect(next("accepted").text).toContain("Направи нарачка");
    expect(next("expired").text).toContain("истечена");
  });
  it("испорачана без фактура → фактури; фактурирана добиена → завршено", () => {
    const base = { stage: "won", quote: { id: 1, status: "converted" }, order: { id: 2, number: "Н-7", status: "delivered" }, hasDn: true };
    expect(nextStepFromTimeline({ ...base, hasInvoice: false }).action).toBe("open_invoice");
    expect(nextStepFromTimeline({ ...base, hasInvoice: true })).toMatchObject({ action: "done", href: "/klienti?order=2" });
  });
  it("со нарачка без испратница → испратници", () => {
    expect(nextStepFromTimeline({ stage: "won", quote: { id: 1, status: "converted" }, order: { id: 2, status: "confirmed" }, hasDn: false, hasInvoice: false }).action).toBe("open_delivery");
  });
  it("изгубена → lost", () => {
    expect(nextStepFromTimeline({ stage: "lost", quote: null, order: null, hasDn: false, hasInvoice: false }).action).toBe("lost");
  });
});
