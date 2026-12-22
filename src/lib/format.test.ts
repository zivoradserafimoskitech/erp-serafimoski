import { afterEach, describe, expect, it, vi } from "vitest";
import { fmtAmount, fmtMm, fmtMoney, fmtPrice, fmtQty, inputNum, installMkNumbers, parseNum, unitMk } from "./format";

describe("броеви", () => {
  it("количина и износ од базата", () => {
    expect(["6.000", "12.500", "1763.050", 0, null, "x"].map((v) => fmtQty(v))).toEqual(["6", "12,5", "1.763,05", "0", "0", "0"]);
    expect(["11800.00", 1240.5, "-60", undefined].map(fmtMoney)).toEqual(["11.800,00", "1.240,50", "-60,00", "0,00"]);
    expect(["0.0850", 12.5, "1058.1250"].map(fmtPrice)).toEqual(["0,085", "12,50", "1.058,125"]);
    expect([fmtMoney(-0.001), fmtQty(-0.0001), fmtQty("-2.5"), fmtMoney(-0.125), fmtMoney(0.125)]).toEqual(["0,00", "0", "-2,5", "-0,13", "0,13"]);
    expect([fmtMm("1500.00"), fmtMm(749.6), fmtMm(1500.55, 1), fmtMm(null)]).toEqual(["1500", "750", "1500,6", "0"]);
    expect([fmtAmount("590.00", "MKD"), fmtAmount(100, "EUR"), fmtAmount(1)]).toEqual(["590,00 ден", "100,00 EUR", "1,00 ден"]);
  });

  it("поле за внес: без нули што се читаат како илјади, празното останува празно", () => {
    expect(["6.000", "0.0000", "12.50", "", null, undefined, "abc"].map(inputNum)).toEqual(["6", "0", "12.5", "", "", "", ""]);
  });

  it("внесено во поле → број", () => {
    expect(["12,5", "12.5", " 1 240,50 ", "0", "", "abc"].map(parseNum)).toEqual([12.5, 12.5, 1240.5, 0, null, null]);
  });

  it("единица мерка", () => {
    expect([unitMk("kg"), unitMk("ком"), unitMk(null)]).toEqual(["кг", "ком", ""]);
  });
});

describe("Chrome нема македонски запис на броеви", () => {
  const native = Number.prototype.toLocaleString;
  afterEach(() => { Number.prototype.toLocaleString = native; vi.restoreAllMocks(); });

  it("mk-MK оди преку германскиот, другите јазици остануваат", () => {
    vi.spyOn(Intl.NumberFormat, "supportedLocalesOf").mockReturnValue([]);
    // како Chrome: за mk-MK враќа англиски
    Number.prototype.toLocaleString = function (l, o) { return native.call(this, l === "mk-MK" ? "en-US" : l, o); };
    expect(fmtMoney(1240.5)).toBe("1,240.50");
    installMkNumbers();
    expect(fmtMoney(1234567.5)).toBe("1.234.567,50");
    expect((1240.5).toLocaleString("en-GB", { minimumFractionDigits: 2 })).toBe("1,240.50"); // документ на англиски
  });

  it("каде што го има, ништо не се менува", () => {
    installMkNumbers();
    expect(Number.prototype.toLocaleString).toBe(native);
  });
});
