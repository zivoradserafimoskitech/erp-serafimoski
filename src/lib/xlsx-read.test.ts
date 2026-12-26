import { describe, expect, it } from "vitest";
import { buildXlsx } from "./xlsx";
import { readTable } from "./xlsx-read";

const file = (parts: BlobPart[], name: string) => new File(parts, name);

describe("читање табела", () => {
  it("табела направена од програмата се чита назад: текст, броеви, датуми и повеќе листови", async () => {
    const blob = await buildXlsx([
      { name: "Фирми", title: ["Можни купувачи"], header: ["Назив", "ЕДБ", "Кога", "Износ"], rows: [["Метал & Ко <Битола>", "0408001234567", "2026-12-28", 1240.5], ["Само име", null, null, null]] },
      { name: "Празен", header: ["А"], rows: [] },
    ]);
    const sheets = await readTable(file([blob], "proba.xlsx")), rows = sheets[0].rows.filter((r) => r.some(Boolean));
    expect(sheets.map((s) => s.name)).toEqual(["Фирми", "Празен"]);
    expect(rows.find((r) => r[0].startsWith("Метал"))).toEqual(["Метал & Ко <Битола>", "0408001234567", "2026-12-28", "1240.5"]);
    expect(rows.at(-1)![0]).toBe("Само име");
  });
  it("CSV од Excel на кирилица (windows-1251) и utf-8", async () => {
    const cp1251 = (s: string) => new Uint8Array([...s].map((c) => { const n = c.charCodeAt(0); return n < 128 ? n : c === "Ј" ? 0xa3 : c === "ј" ? 0xbc : n - 0x410 + 0xc0; }));
    expect((await readTable(file([cp1251("Назив;Град\r\nПример ДООЕЛ;Скопје\r\n")], "a.csv")))[0].rows).toEqual([["Назив", "Град"], ["Пример ДООЕЛ", "Скопје"]]);
    expect((await readTable(file(["\ufeffНазив,Град\nЅвезда,Ќустендил"], "a.csv")))[0].rows[1]).toEqual(["Ѕвезда", "Ќустендил"]);
  });
  it("погрешна датотека: јасна порака", async () => {
    await expect(readTable(file([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2])], "star.xls"))).rejects.toThrow(/зачувај ја како \.xlsx/);
    await expect(readTable(file([new Uint8Array([0x50, 0x4b, 3, 4, 9, 9])], "x.xlsx"))).rejects.toThrow(/не е исправна/);
    await expect(readTable(file([""], "x.csv"))).rejects.toThrow(/празна/);
  });
});
