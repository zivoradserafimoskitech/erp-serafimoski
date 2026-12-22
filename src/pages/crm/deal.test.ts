import { describe, expect, it } from "vitest";
import { byUrgency } from "./deal";

const deal = (id: number, stage: string, expectedClose: string | null, due: string | null = null, closedAt: string | null = null) =>
  ({ id, stage, expectedClose, nextTask: due ? { subject: "x", dueDate: due } : null, closedAt: closedAt ? new Date(closedAt) : null });
const order = (list: ReturnType<typeof deal>[]) => [...list].sort(byUrgency).map((d) => d.id);

describe("редослед на картичките", () => {
  it("најблискиот рок е горе, задачата и одлуката важат исто, без рок е последна", () => {
    expect(order([deal(1, "new", null), deal(2, "new", "2026-12-30"), deal(3, "quoted", "2027-01-20", "2026-12-22"), deal(4, "new", "2026-12-19")])).toEqual([4, 3, 2, 1]);
  });
  it("затворените се по отворените, најновите прво", () => {
    expect(order([deal(1, "won", "2026-01-01", null, "2026-11-01"), deal(2, "lost", null, null, "2026-12-01"), deal(3, "new", null)])).toEqual([3, 2, 1]);
  });
  it("ист рок: по реден број, без разлика на фазата", () => {
    expect(order([deal(9, "quoted", "2026-12-30"), deal(2, "new", "2026-12-30")])).toEqual([2, 9]);
  });
});
