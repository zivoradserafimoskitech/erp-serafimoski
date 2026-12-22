import { describe, expect, it } from "vitest";
import { afterSeparator, maybeThousands, pastedNumber } from "./decimal-input";

describe("запис на броеви во полињата за внес", () => {
  it("залепен износ, во записот што го пишува програмата", () => {
    expect(["12,5", "1.240,50", "1.234.567,89", "1.240", "12.500", "1.240,50 ден", "€ 1.240,50", "1 240,50", "-3,25", " 7 ", ",5"].map(pastedNumber))
      .toEqual(["12.5", "1240.50", "1234567.89", "1240", "12500", "1240.50", "1240.50", "1240.50", "-3.25", "7", ".5"]);
  });
  it("залепен износ со децимална точка", () => {
    expect(["12.5", "0.125", "1240.500", "1,240.50", "1,234,567"].map(pastedNumber))
      .toEqual(["12.5", "0.125", "1240.500", "1240.50", "1234567"]);
  });
  it("тоа што не е еден број не се чепка", () => {
    expect(["", "ден", "12,5 x 30", "10 20", "22.12.2026", "1.2.3"].map(pastedNumber)).toEqual([null, null, null, null, null, null]);
  });
  it("внесена запирка или втора точка", () => {
    expect([afterSeparator("12", ","), afterSeparator("", ","), afterSeparator("1.240", ","), afterSeparator("1.234.567", ",")]).toEqual([null, null, "1240.", "1234567."]);
    expect([afterSeparator("12.5", ","), afterSeparator("12.5", "."), afterSeparator("1.240", "."), afterSeparator("12", ".")]).toEqual(["12.5", "12.5", "1240", null]);
  });
  it("двосмислен внес", () => {
    expect(["1.240", "12.500", "0.125", "1240.500", "12.5", "1240"].map(maybeThousands)).toEqual(["1240", "12500", null, null, null, null]);
  });
});
