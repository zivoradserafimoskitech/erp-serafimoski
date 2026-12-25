import { isOpenStage } from "@contracts/crm";
import { qStatus } from "@/pages/quotations/constants";
import type { RouterOutputs } from "@/providers/trpc";

/** Картичка на таблата како што ја враќа серверот. */
export type Deal = RouterOutputs["crm"]["oppList"][number];

export const SOURCES: Record<string, string> = {
  phone: "Телефон", email: "Е-пошта", web: "Веб-страница", portal: "Портал", fair: "Саем", referral: "Препорака", search: "Најди клиенти", existing: "Постоечки клиент", other: "Друго",
};

/** Преместената картичка го менува и статусот на понудата — тоа мора да се види. */
export const quoteChangedText = (q: { number: string; status: string } | null | undefined) =>
  q ? `И понудата ${q.number} сега е „${qStatus[q.status]?.label ?? q.status}“.` : undefined;

type Ordered = Pick<Deal, "id" | "stage" | "expectedClose" | "nextTask" | "closedAt">;
const soonest = (d: Ordered) => [d.nextTask?.dueDate, d.expectedClose].filter((x): x is string => !!x).sort()[0] ?? "9999";
/**
 * Горе е картичката со најблизок рок (следна задача или одлука), без рок се подолу, затворените се последни.
 * Не зависи од последната измена, па картичките не скокаат додека се преместуваат.
 */
export function byUrgency(a: Ordered, b: Ordered): number {
  const open = isOpenStage(a.stage);
  if (open !== isOpenStage(b.stage)) return open ? -1 : 1;
  const d = open ? soonest(a).localeCompare(soonest(b)) : +new Date(b.closedAt ?? 0) - +new Date(a.closedAt ?? 0);
  return d || a.id - b.id;
}
