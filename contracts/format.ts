/** Броеви за читање (екран, печат, пораки): точка за илјади, запирка за децимали — 1.240,50. Исто на серверот и на екранот. */

/** Празно или текст → 0; „-0“ и „-0,00“ → 0. */
const mk = (v: unknown, min: number, max: number, grouping = true) => {
  const n = Number(v ?? 0);
  return (Number.isFinite(n) ? n : 0).toLocaleString("mk-MK", { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: grouping }).replace(/^-(0(,0+)?)$/, "$1");
};

/** Количина или мерка: „6.000“ од базата → 6, 12.5 → 12,5. */
export const fmtQty = (v: unknown, digits = 3) => mk(v, 0, digits);

/** Мерка во милиметри, без точка за илјади: на етикета „1.500 mm“ лесно се чита како милиметар и пол. */
export const fmtMm = (v: unknown, digits = 0) => mk(v, 0, digits, false);

/** Износ, секогаш со две децимали: „1240.5“ → 1.240,50. */
export const fmtMoney = (v: unknown) => mk(v, 2, 2);

/** Цена по единица кај набавка се чува со четири децимали: 0.085 → 0,085, 12.5 → 12,50. */
export const fmtPrice = (v: unknown) => mk(v, 2, 4);

/** Валута за приказ: MKD → ден, другите остануваат. */
export const curMk = (currency?: string | null) => (!currency || currency === "MKD" ? "ден" : currency);

/** Износ со валута: 1.240,50 ден · 1.240,50 EUR. */
export const fmtAmount = (v: unknown, currency?: string | null) => `${fmtMoney(v)} ${curMk(currency)}`;

/** Број од базата во поле за внес: „6.000“ → 6 (инаку се чита како шест илјади). Празно останува празно. */
export const inputNum = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "" : String(Number(v)));

/** Внесено во поле → број: „12,5“, „12.5“ и „1 240“. Празно или текст → null. */
export const parseNum = (s: string) => { const n = parseFloat(s.replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };

const UNIT_MK: Record<string, string> = { kg: "кг", m: "м", m2: "м²", pcs: "ком", l: "л", sheet: "табла", hour: "ч", m_cut: "м", bend: "свив." };

/** Единица мерка на македонски; непозната останува како што е внесена. */
export const unitMk = (u: string | null | undefined) => UNIT_MK[u ?? ""] ?? u ?? "";
