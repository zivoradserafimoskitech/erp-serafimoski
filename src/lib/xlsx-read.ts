// Читање табела од корисникот: .xlsx (преку jszip, без тешка библиотека) или .csv. Сè се враќа како текст, датумите како ГГГГ-ММ-ДД.
import { parseCsv } from "@contracts/prospect-import";

export type ReadSheet = { name: string; rows: string[][] };
/** Толку редови се доволни за список фирми; поголема датотека само би го замрзнала прелистувачот. */
const MAX_ROWS = 5000;

const decode = (s: string) => s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
/** Сите парчиња текст во ќелијата (Excel го дели текстот кога дел од него е задебелен). */
const textOf = (xml: string) => decode([...xml.replace(/<rPh[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
const attr = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const column = (ref: string) => { let n = 0; for (const c of /^[A-Z]+/.exec(ref)?.[0] ?? "A") n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };
const excelDay = (n: number) => new Date(Math.round((n - 25569) * 86400_000)).toISOString().slice(0, 10);

/** Стилови што се датум: вградените 14–22 и 45–47, и своите формати со ден, месец или година. */
function dateStyles(styles: string): Set<number> {
  const own = new Set([...styles.matchAll(/<numFmt\s([^>]*)\/?>/g)].filter((m) => /[dmyгд]/i.test((attr(m[1], "formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, ""))).map((m) => Number(attr(m[1], "numFmtId"))));
  const xfs = /<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? "";
  return new Set([...xfs.matchAll(/<xf\s([^>]*?)\/?>/g)].flatMap((m, i) => { const id = Number(attr(m[1], "numFmtId")); return (id >= 14 && id <= 22) || (id >= 45 && id <= 47) || own.has(id) ? [i] : []; }));
}

async function readXlsx(data: ArrayBuffer): Promise<ReadSheet[]> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(data).catch(() => { throw new Error("Датотеката не е исправна Excel-табела (.xlsx). Стара .xls зачувај ја како .xlsx."); });
  const part = async (path: string) => (await zip.file(path)?.async("string")) ?? "";
  const book = await part("xl/workbook.xml"); if (!book) throw new Error("Датотеката не е Excel-табела (.xlsx)");
  const rels = new Map([...(await part("xl/_rels/workbook.xml.rels")).matchAll(/<Relationship\s([^>]*)\/?>/g)].map((m) => [attr(m[1], "Id"), attr(m[1], "Target") ?? ""]));
  const shared = [...(await part("xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textOf(m[1] ?? ""));
  const dates = dateStyles(await part("xl/styles.xml"));
  const out: ReadSheet[] = [];
  for (const m of book.matchAll(/<sheet\s([^>]*)\/?>/g)) {
    const target = rels.get(attr(m[1], "r:id")); if (!target || attr(m[1], "state") === "hidden") continue;
    const xml = await part(target.startsWith("/") ? target.slice(1) : `xl/${target}`), rows: string[][] = [];
    for (const r of xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
      const row: string[] = []; let next = 0;
      for (const c of r[1].matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const a = c[1] ?? "", ref = attr(a, "r"), at = ref ? column(ref) : next, type = attr(a, "t"), body = c[2] ?? ""; next = at + 1;
        const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        let t = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? textOf(body) : type === "e" ? "" : decode(v);
        if ((!type || type === "n") && v && Number.isFinite(Number(v))) t = dates.has(Number(attr(a, "s") ?? -1)) && Number(v) > 20000 && Number(v) < 80000 ? excelDay(Number(v)) : /e/i.test(v) ? Number(v).toLocaleString("en", { useGrouping: false, maximumFractionDigits: 6 }) : v;
        if (at < 100) { while (row.length < at) row.push(""); row[at] = t.trim(); }
      }
      rows.push(row); if (rows.length > MAX_ROWS) break;
    }
    if (rows.some((r) => r.some(Boolean))) out.push({ name: decode(attr(m[1], "name") ?? "Лист"), rows });
  }
  if (!out.length) throw new Error("Во табелата нема податоци");
  return out;
}

/** Датотека од корисникот → листови со редови. */
export async function readTable(file: File): Promise<ReadSheet[]> {
  if (file.size > 20 * 1024 * 1024) throw new Error("Датотеката е поголема од 20 MB");
  const data = await file.arrayBuffer(), head = new Uint8Array(data.slice(0, 4));
  if (head[0] === 0x50 && head[1] === 0x4b) return readXlsx(data);
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error("Ова е стар формат (.xls). Отвори ја во Excel и зачувај ја како .xlsx.");
  // CSV од Excel на кирилица често е windows-1251
  let text: string; try { text = new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { text = new TextDecoder("windows-1251").decode(data); }
  const rows = parseCsv(text).slice(0, MAX_ROWS); if (!rows.length) throw new Error("Датотеката е празна");
  return [{ name: file.name, rows }];
}
