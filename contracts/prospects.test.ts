import { describe, it, expect } from "vitest";
import {
  activityOf, cleanUrl, codesOf, countryCodeOf, countryLabel, cyrillicNeedle, FirmIndex, fmtPhone, groupContracts, isDayOff, isInstitution, mailDomain, mergeFirms, nameKey, phoneKey,
  pickFinds, productOfCode, searchKey, shortName, siteDomain, spreadDays, stem, tidySubject, toFirm, townFromLegalName, townOf, wordHit, workDayAfter, type Contract, type Find, type Identity,
  type PlaceRow,
} from "./prospects";

describe("споредба на имиња", () => {
  it("кирилица и латиница даваат ист клуч", () => {
    for (const x of ["Челик", "Čelik", "Celik", "Chelik", "ЧЕЛИК"]) expect(searchKey(x)).toBe("celik");
    expect(searchKey("Браварија Јованоски")).toBe(searchKey("Bravarija Jovanoski"));
  });
  it("правната форма, општите зборови и градот не се дел од името", () => {
    const k = nameKey("Метал Груп ДООЕЛ Скопје");
    for (const x of ["Metal Group", "МЕТАЛ ГРУП", "Метал Група ДОО увоз-извоз Скопје"]) expect(nameKey(x)).toBe(k);
    expect(nameKey("Македонија")).not.toBe(""); // ако остане само општ збор, се чува
  });
  it("кус назив од судскиот", () => {
    expect(shortName("Друштво за градежништво, трговија и услуги ХИДРО ТУИЗ увоз-извоз ДОО Скопје")).toBe("ХИДРО ТУИЗ");
    expect(shortName("Метал Арт ДООЕЛ Битола")).toBe("Метал Арт");
    expect(shortName("Челик")).toBe("Челик");
  });
  it("местото од судскиот назив и од слободен текст", () => {
    expect(townFromLegalName("Друштво за услуги ПРИМЕР ДООЕЛ увоз-извоз Струмица")).toBe("Струмица");
    expect(townFromLegalName("Пример ДООЕЛ")).toBeNull();
    expect(townOf("Skopje - Centar")).toBe("Скопје"); expect(townOf("Opština Kavadarci")).toBe("Кавадарци"); expect(townOf("Виена")).toBeNull();
  });
  it("држава по име или ознака", () => {
    expect(countryCodeOf("Северна Македонија")).toBe("MK"); expect(countryCodeOf("Србија")).toBe("RS"); expect(countryCodeOf("de")).toBe("DE"); expect(countryCodeOf("Нарнија")).toBeNull(); expect(countryCodeOf("")).toBeNull();
  });
});

describe("телефон, е-пошта и страница", () => {
  it("ист број напишан на три начини", () => {
    expect(new Set(["+389 70 123 456", "070/123-456", "0038970123456"].map(phoneKey)).size).toBe(1);
    expect(phoneKey("123")).toBeNull(); expect(phoneKey("0000000")).toBeNull();
  });
  it("домашниот број е во читлив облик, странскиот останува", () => {
    expect(fmtPhone("+38922401280")).toBe("+389 2 2401 280"); expect(fmtPhone("0038970123456")).toBe("+389 70 123 456"); expect(fmtPhone("+43 1 2345678")).toBe("+43 1 2345678");
  });
  it("профил на општа мрежа или бесплатна пошта не кажува која е фирмата", () => {
    expect(siteDomain("https://www.primer.mk/kontakt")).toBe("primer.mk"); expect(siteDomain("https://facebook.com/primer")).toBeNull();
    expect(mailDomain("info@primer.mk")).toBe("primer.mk"); expect(mailDomain("primer@gmail.com")).toBeNull();
  });
  it("се отвора само веб-адреса", () => {
    expect(cleanUrl("primer.mk")).toBe("https://primer.mk"); expect(cleanUrl("javascript:alert(1)")).toBeNull(); expect(cleanUrl("https://a.mk/<b>")).toBeNull();
  });
});

describe("дејност", () => {
  it("по видот, а за општ вид по името", () => {
    expect(activityOf("metal_fabricator", "Пример")).toBe("metal"); expect(activityOf("professional_service", "Браварија Јован")).toBe("metal"); expect(activityOf(null, "АЛУ ПЛАСТ")).toBe("prozorci");
    expect(activityOf("contractor", "Метал Пример")).toBe("metal"); // градежна со „метал“ во името е попрво браварија
    expect(activityOf("dentist", "Стоматолог Пример", ["health_and_medical"])).toBe("ostanato");
  });
  it("село, река и споменик не се фирми", () => { expect(activityOf("river", "Вардар")).toBeNull(); expect(activityOf(null, "с. Лесковец")).toBeNull(); });
});

describe("именик", () => {
  const row = (o: Partial<PlaceRow> & { name: string }): PlaceRow => ({ id: o.name, confidence: 0.9, names: { primary: o.name }, addresses: [{ locality: "Shtip", country: "MK" }], taxonomy: { primary: "metal_fabricator", hierarchy: [] }, bbox: { xmin: 22.19, ymin: 41.74 }, ...o });
  it("запис → фирма со град, телефон и своја страница", () => {
    const f = toFirm(row({ name: "Metal Primer", phones: ["+38970123456"], websites: ["https://facebook.com/metal"], emails: ["INFO@Primer.mk"] }), "MK")!;
    expect(f).toMatchObject({ area: "Штип", activity: "metal", phone: "+389 70 123 456", email: "info@primer.mk", website: null, social: "https://facebook.com/metal" });
  });
  it("затворена, без име или со многу ниска доверба без контакт не влегува", () => {
    expect(toFirm(row({ name: "Стара", operating_status: "permanently_closed" }), "MK")).toBeNull();
    expect(toFirm(row({ name: "Сомнителна", confidence: 0.1 }), "MK")).toBeNull();
  });
  it("иста фирма внесена двапати е една, со сите контакти", () => {
    const a = toFirm(row({ name: "Метал Пример", phones: ["+38970123456"] }), "MK")!, b = toFirm({ ...row({ name: "Metal Primer DOO", emails: ["a@primer.mk"] }), id: "2" }, "MK")!;
    const m = mergeFirms([a, b]); expect(m).toHaveLength(1); expect(m[0]).toMatchObject({ phone: "+389 70 123 456", email: "a@primer.mk" });
  });
});

describe("зборови во огласите", () => {
  it("сите облици на зборот, но не и дел од друг збор", () => {
    for (const x of ["Набавка на огради", "Поставување ограда", "Жичена ОГРАДА"]) expect(wordHit(x, "ограда")).toBe(true);
    expect(wordHit("Доградба на училиште", "ограда")).toBe(false); expect(wordHit("Метален мост и конструкции", "метална конструкција")).toBe(true); expect(wordHit("Метални врати", "метална конструкција")).toBe(false);
    expect(stem("огради")).toBe(stem("ограда"));
  });
  it("придавката е кај својата именка", () => {
    const hits = (phrase: string, l: string[]) => l.map((x) => wordHit(x, phrase));
    expect(hits("урбана опрема", ["Поставување на урбана опрема- монтажно-демонтажни јавни паркинзи", "Набавка на урбана и детска опрема", "URBANA OPREMA - klupi", "Опрема, урбана"])).toEqual([true, true, true, true]);
    expect(hits("урбана опрема", ["Набавка на професионална опрема за одржување на урбани зелени површини во Скопје", "Урбан план за блок 7 и набавка на канцелариска опрема"])).toEqual([false, false]);
    expect(hits("браварски работи", ["Молерски, браварски, столарски и други занаетчиски работи", "Работи во браварска работилница"])).toEqual([true, true]);
    expect(hits("челична конструкција", ["Хала со конструкција од челик", "Челична носечка конструкција", "Реконструкција на пат и челични цевки"])).toEqual([true, true, false]);
    expect(wordHit("Ограда во двор на основно училиште", "ограда училиште")).toBe(true); // две именки: доволно е да ги има
  });
  it("до изворот оди најточниот збор, на кирилица, без завршеток", () => {
    expect(cyrillicNeedle("ограда")).toBe("оград"); expect(cyrillicNeedle("ograda")).toBe("оград"); expect(cyrillicNeedle("метална конструкција")).toMatch(/^металн/); expect(cyrillicNeedle("челични огради")).toBe("оград");
    expect(cyrillicNeedle("а")).toBeNull();
  });
  it("шифри за европските огласи", () => {
    expect(codesOf(["ogradi", "nema"])).toContain("34928200"); expect(productOfCode("34928220")).toBe("Огради и гелендери"); expect(productOfCode("99999999")).toBeNull();
  });
  it("предметот е чиста реченица", () => { expect(tidySubject("  НАБАВКА НА   ОГРАДИ.. ")).toBe("Набавка на огради"); expect(tidySubject("а".repeat(10) + " " + "б".repeat(300), 40).endsWith("…")).toBe(true); });
});

describe("иста фирма", () => {
  const find = (have: Identity, look: Identity) => { const i = new FirmIndex<string>(); i.add(have, "ја имаме"); return i.find(look); };
  it("по даночен број, телефон, е-пошта или страница, и ако името е друго", () => {
    expect(find({ name: "А", taxNo: "МК4030999123456" }, { name: "Б", taxNo: "4030999123456" })).toBe("ја имаме");
    expect(find({ name: "А", phone: "070 123 456" }, { name: "Б", phone: "+389 70 123 456" })).toBe("ја имаме");
    expect(find({ name: "А", website: "https://primer.mk" }, { name: "Б", email: "info@primer.mk" })).toBe("ја имаме");
    expect(find({ name: "А", email: "a@gmail.com" }, { name: "Б", email: "b@gmail.com" })).toBeNull();
  });
  it("по името, на двете писма и со судскиот назив", () => {
    expect(find({ name: "Хидро Туиз" }, { name: "X", legalName: "Друштво за градежништво ХИДРО ТУИЗ ДОО Скопје" })).toBe("ја имаме");
    expect(find({ name: "Hidro Tuiz", city: "Скопје" }, { name: "ХИДРО ТУИЗ", city: "Битола" })).toBe("ја имаме"); // две зборови, доволно препознатливо
  });
  it("име од еден збор важи само во истото место", () => {
    expect(find({ name: "Фортуна ДОО", city: "Скопје" }, { name: "Fortuna", city: "Битола" })).toBeNull();
    expect(find({ name: "Фортуна ДОО", city: "Скопје" }, { name: "Fortuna", city: "Skopje" })).toBe("ја имаме");
    expect(find({ name: "Фортуна ДОО" }, { name: "Fortuna", city: "Битола" })).toBe("ја имаме"); // местото не е внесено
    expect(find({ name: "МГ", city: "" }, { name: "MG", city: "Битола" })).toBeNull(); // премногу кусо
  });
  it("исто име во друга држава е друга фирма", () => { expect(find({ name: "Метал Арт Дизајн", country: "MK" }, { name: "Metal Art Dizajn", country: "RS" })).toBeNull(); });
  it("установите по целиот назив", () => {
    expect(isInstitution("ООУ Гоце Делчев Штип")).toBe(true); expect(isInstitution("Општина Кочани")).toBe(true); expect(isInstitution("Агенција Пример ДООЕЛ")).toBe(false); expect(isInstitution("Градба Пример")).toBe(false);
    expect(find({ name: "ООУ Гоце Делчев Штип" }, { name: "ООУ Гоце Делчев Скопје", type: "institution" })).toBeNull();
    expect(find({ name: "Општина Кочани" }, { name: "Општина Штип", type: "institution" })).toBeNull();
    expect(find({ name: "Општина Кочани" }, { name: "ОПШТИНА КОЧАНИ", type: "institution" })).toBe("ја имаме");
  });
});

describe("договори и предлози", () => {
  const c = (o: Partial<Contract>): Contract => ({ id: "1", subject: "Огради", buyer: "Општина Пример", winner: "Пример ДОО Штип", winnerRegNo: "1234567", date: "2026-10-01", amount: 100, currency: "MKD", url: "https://x", ...o });
  it("се групираат по добитник (матичен број) и по купувач", () => {
    const l = [c({}), c({ id: "2", winner: "ПРИМЕР доо", date: "2026-11-01", amount: 50 }), c({ id: "3", winner: "Друг ДОО Битола", winnerRegNo: "7654321", amount: null })];
    const w = groupContracts(l, "winner"); expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({ regNo: "1234567", count: 2, total: 150, lastDate: "2026-11-01" }); expect(w[0].contracts[0].id).toBe("2");
    expect(groupContracts(l, "buyer")).toHaveLength(1);
  });
  it("најитните огласи се први, исто нешто се зема еднаш", () => {
    const f = (ref: string, kind: Find["kind"], deadline?: string): Find => ({ ref, kind, name: ref, type: "firm", country: "MK", reason: "x", deadline });
    expect(pickFinds([f("d", "directory"), f("n2", "notice", "2027-02-01"), f("n1", "notice", "2027-01-01"), f("n1", "notice", "2027-01-01"), f("w", "won")], 3).map((x) => x.ref)).toEqual(["n1", "n2", "w"]);
  });
});

describe("датуми за јавување", () => {
  it("викенд, државен празник, поместен празник, Божиќ и вториот ден Велигден се неработни", () => {
    const off = (y: number) => { const out: string[] = []; for (let d = new Date(Date.UTC(y, 0, 1, 12)); d.getUTCFullYear() === y; d.setUTCDate(d.getUTCDate() + 1)) { const s = d.toISOString().slice(0, 10); if (d.getUTCDay() % 6 && isDayOff(s)) out.push(s.slice(5)); } return out.join(" "); };
    expect(off(2026)).toBe("01-01 01-07 04-13 05-01 05-25 08-03 09-08 10-12 10-23 12-08");
    expect(off(2027)).toBe("01-01 01-07 05-03 05-24 08-02 09-08 10-11 12-08");
    expect(isDayOff("2026-12-26")).toBe(true); expect(isDayOff("2026-12-28")).toBe(false);
  });
  it("по толку дневно, на работни денови", () => {
    expect(spreadDays("2026-12-31", 2, 5)).toEqual(["2026-12-31", "2026-12-31", "2027-01-04", "2027-01-04", "2027-01-05"]);
    expect(spreadDays("2026-12-26", 1, 1)).toEqual(["2026-12-28"]);
    expect(spreadDays("2026-12-28", 5, 0)).toEqual([]);
    expect(workDayAfter("2026-12-25", 2)).toBe("2026-12-28"); expect(workDayAfter("2026-12-24", 14)).toBe("2027-01-08");
  });
});

describe("држави надвор од списокот", () => {
  it("се препознаваат по име на македонски и на англиски", () => {
    expect(["Турција", "Turkey", "САД", "Канада", "Велика Британија", "se"].map(countryCodeOf)).toEqual(["TR", "TR", "US", "CA", "GB", null]);
    expect(["TR", "MK", "XK", "??"].map(countryLabel)).toEqual(["Турција", "Македонија", "Косово", "??"]);
  });
});
it("комора и здружение не се фирма од дејноста на членовите", () => {
  expect(activityOf(null, "Комора на овластени архитекти")).toBe("ostanato"); expect(activityOf("architect", "Здружение на архитекти")).toBe("ostanato"); expect(activityOf(null, "Архитектонско биро Пример")).toBe("proektanti");
});
describe("установи што делат лице за набавки", () => {
  const same = (a: Identity, b: Identity) => { const i = new FirmIndex<string>(); i.add(a, "иста"); return i.find(b); };
  const mail = "nabavki@primer.mk", phone = "032 480 000";
  it("општина и училиште со ист телефон и е-пошта се две установи", () => {
    expect(same({ name: "Општина Пробиштип", email: mail, phone }, { name: "ООУ Проба - Битола", email: mail, phone })).toBeNull();
    expect(same({ name: "Општина Свети Николе", email: mail }, { name: "ООУ Гоце Делчев Свети Николе", email: mail })).toBeNull();
    expect(same({ name: "Општина Берово", email: mail }, { name: "Општина Пехчево", email: mail })).toBeNull();
  });
  it("иста установа со поинаку напишан назив", () => {
    expect(same({ name: "ООУ Гоце Делчев - Битола", email: mail }, { name: "Општинско основно училиште „Гоце Делчев“ Битола", email: mail })).toBe("иста");
    expect(same({ name: "Општина Кочани", phone }, { name: "Општина Кочани, општинска управа", phone })).toBe("иста");
    expect(same({ name: "ЈП Водовод Битола", taxNo: "4002000000001" }, { name: "Водовод", taxNo: "4002000000001" })).toBe("иста");
  });
  it("фирми со ист телефон остануваат една", () => { expect(same({ name: "Метал А ДООЕЛ", phone }, { name: "Лим Б ДОО", phone })).toBe("иста"); });
  it("Ѕ, dz и z се исто", () => { expect(new Set(["Еко Ѕидање", "Eko Zidanje", "Eko Dzidanje"].map(nameKey)).size).toBe(1); expect(activityOf(null, "Надзор Инженеринг")).toBe("proektanti"); });
});
