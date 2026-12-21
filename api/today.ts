// Денешен датум во Скопје. Серверот работи во UTC: new Date().toISOString() по полноќ (до 01/02 ч.) дава вчерашен датум.
export function mkToday(): string {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Skopje", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${g("year")}-${g("month")}-${g("day")}`;
}

/** Тековната година во Скопје (броевите на документи по година; 31.12 по 23 ч. UTC е веќе нова година во Скопје). */
export function mkYear(): number {
  return Number(mkToday().slice(0, 4));
}
