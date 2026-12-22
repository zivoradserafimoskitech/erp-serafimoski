/** Чекорите на една нарачка, по редослед (клучевите ги враќа ops.dealList како currentStage). */
export const DEAL_STAGES = [
  { key: "quote", label: "Понуда" },
  { key: "proforma", label: "Про-фактура" },
  { key: "advance", label: "Аванс" },
  { key: "order", label: "Нарачка" },
  { key: "wo", label: "Производство" },
  { key: "delivery", label: "Испратница" },
  { key: "invoice", label: "Фактура" },
  { key: "payment", label: "Наплата" },
] as const;
