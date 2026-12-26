import type { RouterOutputs } from "@/providers/trpc";
import type { ProspectStatus } from "@contracts/prospects";
import { firms } from "./shared";

type Known = { kind: string; customer: { id: number; name: string } | null; listed: { id: number; status: ProspectStatus } | null };
/**
 * Дали фирмата може да се стави на списокот. Таа што е веќе на него, или со која се разговара, не се внесува двапати.
 * Постоен клиент се внесува само ако токму сега бара понуди или планира да купи.
 */
export function canPick(r: Known): boolean {
  if (r.listed && (r.listed.status === "todo" || r.listed.status === "contacted")) return false;
  return !(r.customer || r.listed?.status === "client") || r.kind === "notice" || r.kind === "plan";
}

/** Што стана со избраните: колку се нови, а колку веќе ги имало. */
export function keptText(r: RouterOutputs["prospects"]["prospectKeep"]): string {
  const on = r.added + r.updated, had = r.already + r.customers.length;
  return [on ? `На списокот: ${firms(on)}` : null, had ? `веќе ги имавте: ${had}` : null].filter(Boolean).join(", ") || "Нема што да се додаде";
}
