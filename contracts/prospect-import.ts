// Увоз на можни клиенти од табела (Excel или CSV): кој столб што значи и што пишува во него. Чиста логика, покриена со тест.
import { ACTIVITIES, ACTIVITY_KEYS, activityOf, cleanEmail, phoneKey, searchKey, type ActivityKey } from "./prospects";

/** Насловите се споредуваат преку searchKey, па „Company“ тука е „compani“, а „Town“ е „tovn“. */
export const IMPORT_FIELDS = {
  name: { label: "Име на фирмата", match: /^(firma|kompania|naziv|institucia|ustanova|fabrika|klient|kupuvac|dobitnik|partner|subiekt|compani|name|ime( na)?( firma| kompania)?$|ime na )/ },
  legalName: { label: "Полн назив", match: /^(poln|celosn|praven naziv|legal)/ },
  city: { label: "Место", match: /^(grad|mesto|citi|tovn|naseleno|kade e)/ },
  address: { label: "Адреса", match: /^(adres|ulica|street)/ },
  country: { label: "Држава", match: /^(drzav|zemia|countri)/ },
  contact: { label: "Контакт (лице, телефон, е-пошта)", match: /^(kontakt|contact|lice|odgovorn|ovlasten)/ },
  phone: { label: "Телефон", match: /^(tel|mob|phone|broi za kontakt)/ },
  email: { label: "Е-пошта", match: /^(e ?posta|e ?mail|mail|elektronska)/ },
  website: { label: "Веб-страница", match: /^(veb|stranica|sait|internet|url)/ },
  taxNo: { label: "Даночен број", match: /^(edb|danocen|ddv|vat|tax)/ },
  regNo: { label: "Матичен број", match: /^(embs|maticen|reg)/ },
  activity: { label: "Дејност", match: /^(deinost|sto proizveduva|sto raboti|industri|sektor|granka|activiti|kategoria)/ },
  reason: { label: "Зошто е можен клиент", match: /^(sto kupuval|sto dobil|zosto|pricina|primer|interes|bara)/ },
  notes: { label: "Белешка", match: /^(belesk|napomen|zabelesk|komentar|note|opis|sleden cekor)/ },
  nextDate: { label: "Кога да се јави", match: /^(sleden datum|sleden kontakt|datum za|kogo|koga)/ },
} as const satisfies Record<string, { label: string; match: RegExp }>;
export type ImportField = keyof typeof IMPORT_FIELDS;
export const IMPORT_KEYS = Object.keys(IMPORT_FIELDS) as ImportField[];

export type ImportRow = {
  name: string; legalName?: string | null; city?: string | null; address?: string | null; country?: string | null; contactPerson?: string | null; phone?: string | null; email?: string | null; website?: string | null;
  taxNo?: string | null; regNo?: string | null; activity?: ActivityKey | null; reason?: string | null; notes?: string | null; nextDate?: string | null;
};
/** Најмногу редови во еден увоз. */
export const IMPORT_LIMIT = 2000;

export function guessField(header: string): ImportField | null {
  const k = searchKey(header); if (!k) return null;
  return IMPORT_KEYS.find((f) => IMPORT_FIELDS[f].match.test(k)) ?? null;
}
/** Редот со насловите не мора да е прв (над табелата често има наслов и напомена): се зема првиот со барем два познати столба. */
export function findHeader(rows: string[][]): number {
  let best = -1, most = 0;
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const n = new Set(rows[i].map(guessField).filter(Boolean)).size;
    if (n > most) { most = n; best = i; }
  }
  return most >= 2 ? best : rows.findIndex((r) => r.some((c) => c.trim()));
}
/** Предлог: кој столб е што; секое поле само еднаш. */
export function guessColumns(header: string[]): (ImportField | null)[] {
  const used = new Set<ImportField>();
  return header.map((h) => { const f = guessField(h); if (!f || used.has(f)) return null; used.add(f); return f; });
}

const EMAIL = /[^\s,;<>()]+@[^\s,;<>()]+\.[a-z]{2,}/i;
const PHONE = /(?:\+|00)?\d[\d\s/().-]{5,}\d/;
/** „Ана Анева, 070 123 456, ana@firma.mk“ → лице, телефон и е-пошта. */
export function splitContact(text: string): { person: string | null; phone: string | null; email: string | null } {
  const email = EMAIL.exec(text)?.[0] ?? null; let rest = email ? text.replace(email, " ") : text;
  const phone = PHONE.exec(rest)?.[0] ?? null; if (phone) rest = rest.replace(phone, " ");
  const person = rest.replace(/\b(тел|моб|tel|mob|е-?пошта|e-?mail|контакт|лице)\b\.?:?/gi, " ").replace(/(^|\s)(тел|моб|е-?пошта|контакт|лице)\.?:?(?=\s|$)/gi, " ").replace(/[\s,;:|/–-]+/g, " ").trim();
  return { person: /\p{L}{2,}/u.test(person) ? person.slice(0, 255) : null, phone: phoneKey(phone) ? phone!.trim() : null, email: cleanEmail(email) };
}

/** Датум како што го пишуваат луѓето или како што го дава Excel. */
export function parseDay(v: string): string | null {
  const s = v.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s), mk = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/.exec(s);
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : mk ? [mk[3], mk[2].padStart(2, "0"), mk[1].padStart(2, "0")] : [];
  if (!y || !m || !d) return null;
  const t = new Date(`${y}-${m}-${d}T12:00:00Z`);
  return !Number.isNaN(+t) && t.toISOString().slice(0, 10) === `${y}-${m}-${d}` ? `${y}-${m}-${d}` : null;
}

/** Дејност од слободен текст: прво нашите имиња на дејности, па по зборови. */
export function activityFromText(text: string): ActivityKey | null {
  const k = searchKey(text); if (!k) return null;
  const exact = ACTIVITY_KEYS.find((a) => searchKey(ACTIVITIES[a].label) === k || searchKey(ACTIVITIES[a].one) === k); if (exact) return exact;
  const a = activityOf(null, text); return a === "ostanato" ? null : a;
}

/** Редовите од табелата → фирми. Ред без име се прескокнува; сè што не е препознаено останува во белешката. */
export function readImport(rows: string[][], columns: (ImportField | null)[]): ImportRow[] {
  const out: ImportRow[] = [];
  for (const r of rows) {
    const v: Partial<Record<ImportField, string>> = {};
    columns.forEach((f, i) => { const t = (r[i] ?? "").replace(/\s+/g, " ").trim(); if (f && t && !v[f]) v[f] = t; });
    const name = v.name ?? v.legalName; if (!name || !searchKey(name)) continue;
    const c = splitContact(v.contact ?? ""), next = v.nextDate ? parseDay(v.nextDate) : null;
    const notes = [v.notes, v.nextDate && !next ? v.nextDate : null].filter(Boolean).join(". ");
    out.push({
      name: name.slice(0, 255), legalName: v.legalName && v.legalName !== name ? v.legalName.slice(0, 400) : null, city: v.city?.slice(0, 120) ?? null, address: v.address?.slice(0, 300) ?? null, country: v.country?.slice(0, 60) ?? null,
      contactPerson: c.person, phone: v.phone ? v.phone.slice(0, 60) : c.phone, email: cleanEmail(EMAIL.exec(v.email ?? "")?.[0]) ?? c.email, website: v.website?.slice(0, 300) ?? null,
      taxNo: v.taxNo?.slice(0, 50) ?? null, regNo: v.regNo?.slice(0, 50) ?? null, activity: v.activity ? activityFromText(v.activity) : null, reason: v.reason?.slice(0, 400) ?? null, notes: notes.slice(0, 4000) || null, nextDate: next,
    });
  }
  return out;
}

/** Текст од CSV: сам го препознава знакот меѓу столбовите (; , таб) и наводниците. */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\ufeff/, ""), first = t.slice(0, (t.indexOf("\n") + 1 || t.length + 1) - 1);
  const sep = [";", "\t", ","].map((s) => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; continue; }
    if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}
