import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

/**
 * Читливост на темата: контраст најмалку 4,5 : 1 меѓу текст и подлога, во светла и темна тема.
 * Боите се одредуваат во tailwind.palette.cjs и src/index.css; ако некоја се смени, ова кажува што повеќе не се чита.
 */
const palette = createRequire(import.meta.url)("../../tailwind.palette.cjs") as {
  ALIAS: Record<string, string>;
  vars: (theme: "light" | "dark") => Record<string, string>;
};
const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");

type Vars = Record<string, string>;
const block = (selector: string): Vars => {
  const start = css.indexOf(`\n  ${selector} {`);
  if (start < 0) throw new Error(`Нема ${selector} во index.css`);
  const body = css.slice(start, css.indexOf("\n  }", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [`--${m[1]}`, m[2].trim()]));
};
const light: Vars = { ...palette.vars("light"), ...block(":root") };
const dark: Vars = { ...light, ...palette.vars("dark"), ...block(".dark") };

const color = (vars: Vars, name: string): number[] => {
  let v = vars[name];
  while (v?.startsWith("var(")) v = vars[v.slice(4, -1)];
  const rgb = (v ?? "").split(" ").map(Number);
  if (rgb.length !== 3 || rgb.some(Number.isNaN)) throw new Error(`${name} не е боја „R G B“: ${v}`);
  return rgb;
};
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const SCALES = [...new Set(Object.values(palette.ALIAS))];
const WHITE = [255, 255, 255];
const SURFACES = ["--card", "--background", "--bg-steel-50", "--bg-steel-100"];

describe.each([["светла", light], ["темна", dark]] as const)("%s тема", (_name, vars) => {
  const weak = (pairs: [string, number[], string][]) =>
    pairs.map(([text, rgb, bg]) => [text, bg, contrast(rgb, color(vars, bg))] as const)
      .filter(([, , ratio]) => ratio < 4.5)
      .map(([text, bg, ratio]) => `${text} на ${bg}: ${ratio.toFixed(2)}`);

  it("сив текст (gray-400 до gray-900) се чита на картичка, страница и сиви подлоги", () => {
    expect(weak([400, 500, 600, 700, 800, 900].flatMap((s) =>
      SURFACES.map((bg): [string, number[], string] => [`gray-${s}`, color(vars, `--ink-steel-${s}`), bg])))).toEqual([]);
  });

  it("обоен текст (500 до 900) се чита на сите подлоги и на својата бледа подлога", () => {
    expect(weak(SCALES.filter((n) => n !== "steel").flatMap((n) => [500, 600, 700, 800, 900].flatMap((s) =>
      [...SURFACES, `--bg-${n}-50`, `--bg-${n}-100`].map((bg): [string, number[], string] => [`${n}-${s}`, color(vars, `--ink-${n}-${s}`), bg]))))).toEqual([]);
  });

  it("бел текст се чита на полни копчиња и ознаки", () => {
    expect(weak([
      ...SCALES.flatMap((n) => [`--bg-${n}-600`, `--bg-${n}-700`]),
      "--primary", "--primary-hover", "--destructive", "--success", "--info",
    ].map((bg): [string, number[], string] => ["бело", WHITE, bg]))).toEqual([]);
  });

  it("основните парови текст и подлога се читливи", () => {
    const pairs: [string, string][] = [
      ["foreground", "background"], ["card-foreground", "card"], ["popover-foreground", "popover"],
      ["muted-foreground", "background"], ["muted-foreground", "card"], ["muted-foreground", "muted"],
      ["accent-foreground", "accent"], ["secondary-foreground", "secondary"], ["warning-foreground", "warning"],
      ["primary-ink", "card"], ["primary-ink", "background"], ["primary-ink", "accent"],
      ["destructive-ink", "card"], ["success-ink", "card"], ["warning-ink", "card"], ["info-ink", "card"],
      ["sidebar-foreground", "sidebar-background"], ["sidebar-muted", "sidebar-background"],
      ["sidebar-primary-foreground", "sidebar-primary"], ["sidebar-accent-foreground", "sidebar-accent"],
    ];
    expect(weak(pairs.map(([text, bg]) => [text, color(vars, `--${text}`), `--${bg}`]))).toEqual([]);
  });
});
