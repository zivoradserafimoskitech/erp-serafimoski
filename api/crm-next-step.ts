/** Следен чекор за потенцијална продажба: што треба да се направи сега и каде, според фазата и поврзаните документи. */
export type NextStep = {
  action: "create_quote" | "open_quote" | "open_order" | "open_delivery" | "open_invoice" | "done" | "lost";
  /** Состојбата и што треба, во една реченица. */
  text: string;
  /** Име на копчето. */
  label: string;
  href?: string;
};

type Doc = { id: number; status: string; number?: string | null };
const named = (what: string, d: Doc) => (d.number ? `${what} ${d.number}` : what);
const dmy = (iso: string) => iso.slice(0, 10).split("-").reverse().join(".");

function quoteText(quote: Doc & { sentAt?: string | null }): string {
  const name = named("Понудата", quote);
  switch (quote.status) {
    case "sent": return `${name} е пратена${quote.sentAt ? ` на ${dmy(quote.sentAt)}` : ""}. Провери дали клиентот одлучил.`;
    case "accepted": return `${name} е прифатена. Направи нарачка од неа.`;
    case "expired": return `${name} е истечена. Договори нов рок или направи нова.`;
    case "rejected": return `${name} е одбиена. Ако клиентот сè уште бара, смени ја и прати ја повторно.`;
    case "converted": return `Од понудата${quote.number ? ` ${quote.number}` : ""} е направена нарачка што е откажана.`;
    default: return `${name} уште не е пратена. Доврши ја и прати ја.`;
  }
}

export function nextStepFromTimeline(input: {
  stage: string;
  quote: (Doc & { sentAt?: string | null }) | null;
  order: Doc | null;
  hasDn: boolean;
  hasInvoice: boolean;
}): NextStep {
  const { stage, quote, order } = input;
  const openOrder = order ? { label: "Отвори ја нарачката", href: `/klienti?order=${order.id}` } : null;
  if (stage === "lost") return { action: "lost", text: "Изгубена, нема следен чекор.", label: "" };
  if (stage === "won" && input.hasInvoice) return { action: "done", text: "Завршено: направена е и фактура.", label: "", ...openOrder };
  if (!quote) return { action: "create_quote", text: stage === "won" ? "Добиена е, а нема понуда. Направи понуда, па нарачка од неа." : "Уште нема понуда.", label: "Направи понуда" };
  if (!order) return { action: "open_quote", text: quoteText(quote), label: "Отвори ја понудата", href: `/ponudi?open=${quote.id}` };
  if (!input.hasDn) return { action: "open_delivery", text: `${named("Нарачката", order)} уште не е испорачана.`, label: "Отвори испратници", href: `/ispratnici` };
  if (!input.hasInvoice) return { action: "open_invoice", text: "Робата е испорачана, а нема фактура.", label: "Отвори фактури", href: `/smetkovodstvo` };
  return { action: "open_order", text: `${named("Нарачката", order)} е испорачана и фактурирана.`, ...openOrder! };
}
