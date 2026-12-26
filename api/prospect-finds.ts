// Од ред од изворот до „најдена фирма“: причина на македонски, врска до изворот и лице за контакт.
import { buyerContact, contractContact, noticeContact, type BuyerContact, type Notice, type Plan } from "./prospect-tenders";
import type { TedOpen, TedWinner } from "./prospect-ted";
import type { DirectoryRow } from "./prospect-directory";
import { ACTIVITIES, activityOf, isInstitution, nameKey, shortName, type ActivityKey, type ContractParty, type Find } from "@contracts/prospects";

const more = (count: number) => (count > 1 ? ` и уште ${count - 1} ${count === 2 ? "договор" : "договори"}` : "");
/** Насловот на европскиот оглас е на туѓ јазик, па прво стои што се бара, на македонски. */
const withProduct = (product: string | null, title: string) => `${product ? `${product}: ` : ""}„${title}“`;
const month = (iso: string) => `${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
export type FindWithLookup = Find & { lookup?: { from: "notice" | "buyer" | "contract"; id: string } };

/** Купувач што е трговско друштво („Друштво за производство … ДООЕЛ“) се пишува кусо; установите остануваат со целиот назив. */
const buyerName = (full: string) => { const name = isInstitution(full) ? full : shortName(full); return name === full ? { name } : { name, legalName: full }; };

export const fromNotice = (n: Notice): FindWithLookup => ({
  ref: `n:${n.id}`, kind: "notice", ...buyerName(n.buyer), type: "institution", activity: "javni", country: "MK", city: n.city, reason: `„${n.subject}“`, url: n.url, date: n.published, deadline: n.deadline, lookup: { from: "notice", id: n.id },
});
export const fromPlan = (p: Plan): FindWithLookup => ({
  ref: `p:${p.id}`, kind: "plan", ...buyerName(p.buyer), type: "institution", activity: "javni", country: "MK", city: p.city, reason: `„${p.subject}“${p.expected ? `, почеток ${month(p.expected)}` : ""}`, url: p.url, date: p.published, lookup: { from: "buyer", id: p.buyerId },
});
/** Добитник на договор: фирма што ја работи таа работа и на која може да ѝ треба изработка. */
export const fromWinner = (w: ContractParty): FindWithLookup => {
  const c = w.contracts[0];
  const act = activityOf(null, w.legalName);
  return { ref: `w:${c.id}:${w.regNo ?? nameKey(w.legalName)}`.slice(0, 160), kind: "won", name: w.name, legalName: w.legalName, type: "firm", activity: act === "ostanato" ? null : act, country: "MK", city: w.city, regNo: w.regNo,
    reason: `„${c.subject}“ за ${c.buyer}${more(w.count)}`, url: c.url, amount: c.amount, currency: c.currency, date: c.date };
};
export const fromBuyer = (b: ContractParty): FindWithLookup => {
  const c = b.contracts[0];
  return { ref: `b:${c.id}`, kind: "bought", ...buyerName(b.name), type: "institution", activity: "javni", country: "MK", city: b.city, reason: `„${c.subject}“${more(b.count)}`, url: c.url, amount: c.amount, currency: c.currency, date: c.date, lookup: { from: "contract", id: c.id } };
};
export const fromTedOpen = (t: TedOpen): Find => ({
  ref: `eo:${t.id}`, kind: "notice", name: t.buyer, type: "institution", activity: "javni", country: t.country, city: t.city, phone: t.phone, email: t.email, reason: withProduct(t.product, t.title), url: t.url, date: t.published, deadline: t.deadline,
});
export const fromTedWinner = (t: TedWinner): Find => ({
  ref: `ew:${t.id}`, kind: "won", name: t.name, type: "firm", activity: "gradezni", country: t.country, city: t.city, phone: t.phone, email: t.email, website: t.website, taxNo: t.taxNo,
  reason: withProduct(t.product, t.title), url: t.url, amount: t.amount, currency: t.currency, date: t.published,
});
export const fromDirectory = (d: DirectoryRow): Find => {
  const a = ACTIVITIES[d.activity as ActivityKey];
  return { ref: `d:${d.id}`, kind: "directory", name: d.name, type: "firm", activity: d.activity, country: d.country, city: d.city, address: d.address, phone: d.phone, email: d.email, website: d.website ?? d.social, reason: `${a.one}${a.why ? `. Може да им треба: ${a.why}` : ""}` };
};

/** Лицето за контакт од огласот, од договорот или од последниот оглас на истата институција. Ако изворот не одговори, фирмата останува без контакт. */
export async function withContact(f: FindWithLookup): Promise<Find> {
  const { lookup, ...rest } = f;
  if (!lookup || rest.email) return rest;
  let c: BuyerContact | null = null;
  try { c = await (lookup.from === "notice" ? noticeContact(lookup.id) : lookup.from === "buyer" ? buyerContact(lookup.id) : contractContact(lookup.id)); } catch { return rest; }
  if (!c) return rest;
  return { ...rest, contactPerson: rest.contactPerson ?? c.person, phone: rest.phone ?? c.phone, email: c.email, city: rest.city ?? c.city, address: rest.address ?? c.address, website: rest.website ?? c.website,
    amount: rest.amount ?? (rest.kind === "notice" ? c.estimate : null), currency: rest.currency ?? (rest.kind === "notice" && c.estimate ? "MKD" : null) };
}
