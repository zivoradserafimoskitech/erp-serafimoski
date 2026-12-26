import { describe, it, expect } from "vitest";
import { activityFromText, findHeader, guessColumns, parseCsv, parseDay, readImport, splitContact } from "./prospect-import";

describe("увоз од табела", () => {
  it("го наоѓа редот со насловите и ги препознава столбовите", () => {
    const rows = [["Можни купувачи 2026"], ["Извор: сајам"], [], ["Фирма", "Место", "Телефон", "Е-пошта", "Дејност", "Белешка"], ["Пример", "Штип", "070 123 456", "a@primer.mk", "Градежни фирми", "од сајам"]];
    const h = findHeader(rows); expect(h).toBe(3);
    const cols = guessColumns(rows[h]); expect(cols).toEqual(["name", "city", "phone", "email", "activity", "notes"]);
    expect(readImport(rows.slice(h + 1), cols)).toEqual([expect.objectContaining({ name: "Пример", city: "Штип", phone: "070 123 456", email: "a@primer.mk", activity: "gradezni", notes: "од сајам" })]);
  });
  it("препознава и латиница и англиски, секое поле еднаш", () => {
    expect(guessColumns(["Ime na firma", "Grad", "Mob. telefon", "E-mail", "EDB", "Kontakt lice"])).toEqual(["name", "city", "phone", "email", "taxNo", "contact"]);
    expect(guessColumns(["Company", "City", "Phone", "Phone 2", "Нешто друго"])).toEqual(["name", "city", "phone", null, null]);
  });
  it("контакт во еден столб се дели на лице, телефон и е-пошта", () => {
    expect(splitContact("Ана Анева, тел. 070 123 456, ana@primer.mk")).toEqual({ person: "Ана Анева", phone: "070 123 456", email: "ana@primer.mk" });
    expect(splitContact("032/390-111")).toEqual({ person: null, phone: "032/390-111", email: null });
    expect(splitContact("")).toEqual({ person: null, phone: null, email: null });
  });
  it("ред без име се прескокнува; следен чекор што не е датум останува во белешката", () => {
    const cols = guessColumns(["Фирма", "Следен датум", "Белешка"]);
    expect(readImport([["", "", "вкупно"], ["Пример", "15.01.2027", "а"], ["Друг", "по празници", "б"]], cols)).toEqual([expect.objectContaining({ name: "Пример", nextDate: "2027-01-15", notes: "а" }), expect.objectContaining({ name: "Друг", nextDate: null, notes: "б. по празници" })]);
  });
  it("датуми", () => { expect(parseDay("5.1.2027")).toBe("2027-01-05"); expect(parseDay("2027-01-05 00:00:00")).toBe("2027-01-05"); expect(parseDay("31.02.2027")).toBeNull(); expect(parseDay("наскоро")).toBeNull(); });
  it("дејност од слободен текст", () => { expect(activityFromText("Градежна фирма")).toBe("gradezni"); expect(activityFromText("производство на мебел")).not.toBeNull(); expect(activityFromText("нешто")).toBeNull(); });
  it("CSV со точка-запирка, запирка, наводници и нов ред во ќелија", () => {
    expect(parseCsv('Фирма;Место\r\n"Пример ""А""; Б";Штип\r\n')).toEqual([["Фирма", "Место"], ['Пример "А"; Б', "Штип"]]);
    expect(parseCsv('a,b\n"x\ny",2')).toEqual([["a", "b"], ["x\ny", "2"]]);
    expect(parseCsv("\ufeffa\tb\n1\t2\n\n")).toEqual([["a", "b"], ["1", "2"]]);
  });
});
