export * from "@contracts/format";

/**
 * Chrome и Edge немаат македонски запис на броеви: за "mk-MK" тивко пишуваат англиски (1,240.50), и на екран
 * и на испечатените документи; Safari и Firefox пишуваат точно. Каде што го нема, "mk-MK" оди преку германскиот —
 * записот е ист. Се повикува еднаш, пред првиот приказ (main.tsx).
 */
export function installMkNumbers() {
  if (Intl.NumberFormat.supportedLocalesOf("mk-MK").length) return;
  const native = Number.prototype.toLocaleString;
  Number.prototype.toLocaleString = function (locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
    return native.call(this, locales === "mk-MK" ? "de-DE" : locales, options);
  };
}
