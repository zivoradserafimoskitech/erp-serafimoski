// Статуси на документи за нарачка, испратница и фактура: ист назив и боја секаде.
// Статусите на понудите се во pages/quotations/constants (qStatus).
import { qStatus } from "@/pages/quotations/constants";

export type StatusLook = { label: string; cls: string };

export const orderStatus: Record<string, StatusLook> = {
  pending: { label: "На чекање", cls: "bg-gray-100 text-gray-700" },
  confirmed: { label: "Потврдена", cls: "bg-blue-100 text-blue-700" },
  in_production: { label: "Во производство", cls: "bg-amber-100 text-amber-700" },
  ready: { label: "Готова", cls: "bg-emerald-100 text-emerald-700" },
  delivered: { label: "Испорачана", cls: "bg-teal-100 text-teal-700" },
  cancelled: { label: "Откажана", cls: "bg-red-100 text-red-700" },
};
export const invStatus: Record<string, StatusLook> = {
  draft: { label: "Нацрт", cls: "bg-gray-100 text-gray-700" },
  issued: { label: "Издадена", cls: "bg-blue-100 text-blue-700" },
  sent: { label: "Испратена", cls: "bg-violet-100 text-violet-700" },
  partial: { label: "Делумно платена", cls: "bg-teal-100 text-teal-700" },
  paid: { label: "Платена", cls: "bg-emerald-100 text-emerald-700" },
  overdue: { label: "Задоцнета", cls: "bg-red-100 text-red-700" },
  cancelled: { label: "Откажана", cls: "bg-gray-100 text-gray-500" },
};
export const dnStatus: Record<string, StatusLook> = {
  draft: { label: "Нацрт", cls: "bg-gray-100 text-gray-700" },
  issued: { label: "Издадена", cls: "bg-blue-100 text-blue-700" },
  delivered: { label: "Испорачана", cls: "bg-emerald-100 text-emerald-700" },
  cancelled: { label: "Откажана", cls: "bg-gray-100 text-gray-500" },
};

export const orderPriority: Record<string, StatusLook> = {
  low: { label: "Низок", cls: "bg-gray-100 text-gray-600" },
  normal: { label: "Нормален", cls: "bg-blue-100 text-blue-700" },
  high: { label: "Висок", cls: "bg-orange-100 text-orange-700" },
  urgent: { label: "Итен", cls: "bg-red-100 text-red-700" },
};

const BY_KIND = { quote: qStatus, order: orderStatus, delivery: dnStatus, invoice: invStatus };
export type DocKind = keyof typeof BY_KIND;
export const DOC_KIND: Record<DocKind, string> = { quote: "Понуда", order: "Нарачка", delivery: "Испратница", invoice: "Фактура" };
export const INVOICE_KIND: Record<string, string> = { standard: "Фактура", proforma: "Про-фактура", credit_note: "Книжно одобрување" };

/** Назив и боја на статус; непознат статус се покажува како што е запишан. */
export const docStatus = (kind: DocKind, status: string): StatusLook => BY_KIND[kind][status] ?? { label: status, cls: "bg-gray-100 text-gray-700" };
