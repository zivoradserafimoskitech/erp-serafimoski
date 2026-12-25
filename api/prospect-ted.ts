// Европски огласи (TED, ted.europa.eu): отворени огласи и фирми што добиле работа од нашата струка, со нивниот контакт.
import { cached, sourceJson } from "./prospect-http";
import { cleanEmail, cleanUrl, codesOf, productOfCode, searchKey, siteDomain, TED_COUNTRIES, tidySubject } from "@contracts/prospects";

export const TED = "TED (европски огласи)";
const API = "https://api.ted.europa.eu/v3/notices/search";
const FIELDS = [
  "publication-number", "publication-date", "notice-title", "main-classification-proc", "buyer-name", "buyer-country", "buyer-city", "buyer-email", "organisation-tel-buyer", "deadline-receipt-tender-date-lot",
  "winner-name", "winner-country", "winner-city", "winner-email", "winner-internet-address", "winner-identifier", "organisation-name-tenderer", "organisation-tel-tenderer", "tender-value", "tender-value-cur",
];
type Multi = string | string[] | Record<string, string | string[]> | null | undefined;
type Row = Record<string, Multi> & { "publication-number": string };

/** Поле од TED: текст, листа или листа по јазик → обична листа (англиски ако има). */
export function listOf(v: Multi): string[] {
  if (v == null) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.map(String);
  const one = v.eng ?? v.mul ?? Object.values(v)[0];
  return one == null ? [] : Array.isArray(one) ? one.map(String) : [String(one)];
}
/** „Germany – Structural steelworks – 318.2 Stahlbau“ → вистинскиот наслов, без државата и шифрата. */
function titleOf(v: Multi) {
  const t = listOf(v)[0] ?? ""; const parts = t.split(" – ");
  return tidySubject(parts.length > 2 ? parts.slice(2).join(" – ") : t, 200);
}
const day = (v: Multi) => { const d = listOf(v).map((x) => x.slice(0, 10)).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort(); return d; };
const phone = (v: string | undefined) => { const s = (v ?? "").replace(/\s+/g, " ").trim(); const d = s.replace(/\D/g, ""); return d.length >= 6 && !/^0+$/.test(d) && s.length <= 40 ? s : null; };
const label = (codes: Multi) => productOfCode(listOf(codes)[0]);
const country = (c: string | undefined) => TED_COUNTRIES[c ?? ""]?.code ?? null;
const url = (no: string) => `https://ted.europa.eu/en/notice/-/detail/${encodeURIComponent(no)}`;

async function search(query: string): Promise<Row[]> {
  const r = await sourceJson<{ notices?: Row[] }>(TED, API, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query, fields: FIELDS, limit: 50, page: 1, scope: "ALL", paginationMode: "PAGE_NUMBER" }),
  });
  return r.notices ?? [];
}
const codes = (groups: readonly string[]) => codesOf(groups).join(" ");
/** По едно барање за секоја држава: заедно, Германија ги истиснува сите други од листата. */
async function perCountry(key: string, minutes: number, countries: readonly string[], query: (c: string) => string): Promise<Row[]> {
  const list = countries.filter((c) => c in TED_COUNTRIES);
  return (await Promise.all(list.map((c) => cached(`ted:${key}:${c}`, minutes, () => search(query(c)))))).flat();
}
const compact = (iso: string) => iso.replace(/-/g, "");

export type TedOpen = { id: string; buyer: string; country: string; city: string | null; email: string | null; phone: string | null; product: string | null; title: string; published: string | null; deadline: string; url: string };
/** Отворени огласи за избраните производи и држави (подредени како што се избрани државите, најновите прво). */
export async function searchTedOpen(groups: readonly string[], countries: readonly string[], today: string): Promise<TedOpen[]> {
  const c = codes(groups); if (!c) return [];
  const rows = await perCountry(`open:${c}:${today}`, 120, countries, (p) =>
    `main-classification-proc IN (${c}) AND form-type=competition AND buyer-country IN (${p}) AND deadline-receipt-tender-date-lot>=${compact(today)} SORT BY publication-date DESC`);
  return rows.flatMap((r) => {
    const buyer = listOf(r["buyer-name"])[0]?.trim(), deadline = day(r["deadline-receipt-tender-date-lot"]).find((d) => d >= today), code = country(listOf(r["buyer-country"])[0]);
    if (!buyer || !deadline || !code) return [];
    return [{ id: r["publication-number"], buyer: buyer.slice(0, 255), country: code, city: listOf(r["buyer-city"])[0]?.slice(0, 120) ?? null, email: cleanEmail(listOf(r["buyer-email"])[0]), phone: phone(listOf(r["organisation-tel-buyer"])[0]),
      product: label(r["main-classification-proc"]), title: titleOf(r["notice-title"]), published: day(r["publication-date"])[0] ?? null, deadline, url: url(r["publication-number"]) }];
  });
}

export type TedWinner = {
  id: string; name: string; country: string; city: string | null; email: string | null; phone: string | null; website: string | null; taxNo: string | null; product: string | null; title: string; buyer: string;
  amount: number | null; currency: string | null; published: string; url: string;
};
/** Фирми од избраните држави што добиле работа за избраните производи: можни партнери на кои им треба изработка. */
export async function searchTedWinners(groups: readonly string[], countries: readonly string[], from: string): Promise<TedWinner[]> {
  const c = codes(groups); if (!c) return [];
  const rows = await perCountry(`won:${c}:${from}`, 240, countries, (p) =>
    `main-classification-proc IN (${c}) AND form-type=result AND winner-country IN (${p}) AND publication-date>=${compact(from)} SORT BY publication-date DESC`);
  const wanted = new Set(countries), seen = new Set<string>();
  return rows.flatMap((r) => {
    const names = listOf(r["winner-name"]), n = names.length, no = r["publication-number"];
    // повеќе добитници: контактот се зема само кога листите се исто долги, инаку не се знае чиј е
    const at = (f: string, i: number) => { const l = listOf(r[f]); return l.length === n ? l[i] : undefined; };
    const tenderers = listOf(r["organisation-name-tenderer"]), tels = listOf(r["organisation-tel-tenderer"]);
    const values = listOf(r["tender-value"]).map(Number), value = n === 1 && values.length === 1 && values[0] > 1 ? values[0] : null;
    return names.flatMap((raw, i) => {
      const name = raw.replace(/\s+/g, " ").trim().slice(0, 255), c3 = at("winner-country", i), code = country(c3), key = `${code}:${searchKey(name)}`;
      if (!name || !code || !wanted.has(c3!) || seen.has(key)) return []; seen.add(key);
      const site = cleanUrl(at("winner-internet-address", i)), vat = (at("winner-identifier", i) ?? "").replace(/[\s.-]/g, "").toUpperCase();
      const tel = tenderers.length === tels.length ? tels[tenderers.findIndex((t) => searchKey(t) === searchKey(name))] : undefined;
      return [{ id: `${no}:${i}`, name, country: code, city: at("winner-city", i)?.slice(0, 120) ?? null, email: cleanEmail(at("winner-email", i)), phone: phone(tel), website: site && siteDomain(site) ? site : null,
        taxNo: /^[A-Z]{2}[A-Z0-9]{7,13}$/.test(vat) && /\d{6}/.test(vat) ? vat : null, product: label(r["main-classification-proc"]), title: titleOf(r["notice-title"]), buyer: listOf(r["buyer-name"])[0]?.trim().slice(0, 255) ?? "",
        amount: value, currency: value ? listOf(r["tender-value-cur"])[0] ?? "EUR" : null, published: day(r["publication-date"])[0] ?? from, url: url(no) }];
    });
  });
}
