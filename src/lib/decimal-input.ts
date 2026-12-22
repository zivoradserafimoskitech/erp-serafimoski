/** „1.240“, „12.500“, „1.234.567“: точки само пред по три цифри, па може да се за илјади. */
const THOUSANDS = /^-?[1-9]\d{0,2}(\.\d{3})+$/;

/**
 * Залепен текст → број со точка; null = не е еден број, прелистувачот нека работи по свое.
 * Важи истиот запис што го пишува програмата: „1.240,50 ден“ → 1240.50, „1.240“ → 1240, „12,5“ → 12.5.
 */
export function pastedNumber(text: string): string | null {
  const joined = text.trim().replace(/(\d)\s(?=\d{3}(?!\d))/g, "$1"); // „1 240,50“
  const n = /^\D*?(-?[\d.,]*\d)\D*$/.exec(joined)?.[1];
  if (!n) return null;
  const comma = n.lastIndexOf(",");
  const out = comma < 0 ? (THOUSANDS.test(n) ? n.replace(/\./g, "") : n)
    // запирката е децимална кога е последниот и единствен таков знак; инаку е за илјади („1,240.50“)
    : comma > n.lastIndexOf(".") && comma === n.indexOf(",") ? n.replace(/\./g, "").replace(",", ".") : n.replace(/,/g, "");
  return /^-?\d*\.?\d+$/.test(out) ? out : null;
}

/** Внесена запирка или втора точка кога во полето веќе пишува value: што да пишува потоа (null = само додај го знакот). */
export function afterSeparator(value: string, sep: "," | "."): string | null {
  if (!value.includes(".")) return null;
  // „1.240“ па запирка → „1240.“; „1.240“ па точка („1.240.000“) → „1240“
  if (THOUSANDS.test(value)) return value.replace(/\./g, "") + (sep === "," ? "." : "");
  return value; // „12.5“ веќе има децимала
}

/** Рачно внесено „1.240“ се чита како 1,24, а можеби се мислело 1240. Враќа што би било со точка за илјади. */
export function maybeThousands(value: string): string | null {
  return THOUSANDS.test(value) ? value.replace(/\./g, "") : null;
}

/**
 * Запис на броеви во полињата за внес. Chrome на англиски ја фрла запирката („12,5“ станува 125, без порака),
 * а во обичните полиња parseFloat ја сече децималата („12,5“ станува 12). Еден слушател за целата апликација:
 * важи за type="number" и за inputMode="decimal", за внес и за лепење. Се повикува еднаш (main.tsx).
 * onMaybe: јави кога е внесено „1.240“ со точка, што може да се прочита на два начина (со запирка е јасно, без порака).
 * Поле со data-thousands (проценет износ, кредитен лимит) нема двоумење: „250.000“ станува 250000.
 */
export function installDecimalComma(onMaybe?: (value: string, thousands: string) => void) {
  // Firefox сам ја разбира запирката (по јазикот на страницата), па таму бројните полиња не се чепкаат
  const firefox = /firefox/i.test(navigator.userAgent);
  const isNumeric = (el: EventTarget | null): el is HTMLInputElement =>
    el instanceof HTMLInputElement && (el.type === "number" || el.inputMode === "decimal");
  const clear = new WeakSet<HTMLInputElement>(); // полиња каде што децималата е внесена со запирка
  let own = false; // нашето внесување повторно јавува beforeinput
  const insert = (text: string) => { own = true; try { document.execCommand("insertText", false, text); } finally { own = false; } };

  document.addEventListener("beforeinput", (e) => {
    const el = e.target;
    if (own || !e.cancelable || !isNumeric(el) || (el.type === "number" && firefox)) return;
    const text = e.data ?? e.dataTransfer?.getData("text/plain") ?? "";
    if (text.includes(",")) clear.add(el); else if (text.includes(".")) clear.delete(el);
    if (text === "," || text === ".") {
      const next = afterSeparator(el.value, text);
      if (next === null && text === ".") return;
      e.preventDefault();
      if (next === null) insert(".");
      else if (next !== el.value) { el.select(); insert(next); }
      return;
    }
    const n = text.length > 1 ? pastedNumber(text) : null;
    if (n === null || n === text) return;
    e.preventDefault();
    insert(n);
  }, true);

  // тастатура што внесува без (откажлив) beforeinput: во обичното поле останува запирка, па се исправа пред React да ја прочита
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  const fixComma = (el: EventTarget | null) => {
    if (!isNumeric(el) || el.type === "number" || !el.value.includes(",")) return false;
    clear.add(el);
    const v = el.value, head = v.slice(0, -1), at = el.selectionStart ?? v.length;
    setValue.call(el, v.endsWith(",") ? afterSeparator(head, ",") ?? `${head}.` : pastedNumber(v) ?? v.replace(",", "."));
    const pos = Math.min(at, el.value.length);
    el.setSelectionRange(pos, pos);
    return true;
  };
  // додека тастатурата го составува зборот, полето не смее да се менува — се исправа кога ќе заврши
  document.addEventListener("input", (e) => { if (!(e as InputEvent).isComposing) fixComma(e.target); }, true);
  document.addEventListener("compositionend", (e) => {
    if (fixComma(e.target)) e.target!.dispatchEvent(new Event("input", { bubbles: true }));
  }, true);

  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!isNumeric(el) || clear.has(el)) return;
    const thousands = maybeThousands(el.value);
    if (!thousands) return;
    if (el.dataset.thousands === undefined) { onMaybe?.(el.value, thousands); return; }
    setValue.call(el, thousands);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, true);
}
