import type { ReactNode } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import { fmtQty } from "@/lib/format";

export type Stat = {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  hint?: ReactNode;
  /** Каде води бројката; целото поле станува врска. */
  to?: string;
  /** Само кога бројката навистина значи нешто добро или лошо; нулите остануваат неутрални. */
  tone?: "good" | "warn" | "bad";
  /** Додека се вчитува стои цртичка, не нула. */
  loading?: boolean;
};

const TONE = { good: "text-emerald-700", warn: "text-amber-700", bad: "text-red-600" } as const;
const COLS: Record<number, string> = { 3: "sm:grid-cols-3", 4: "xl:grid-cols-4", 5: "sm:grid-cols-3 xl:grid-cols-5", 6: "sm:grid-cols-3 xl:grid-cols-6" };

/** Клучни бројки во една лента, разделени со тенка линија. На телефон се по две во ред. */
export default function StatStrip({ items, className }: { items: Stat[]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border shadow-xs", COLS[items.length], className)}>
      {items.map((s, i) => (
        <div
          key={i}
          className={cn(
            "relative min-w-0 bg-card px-4 py-3",
            s.to && "transition-colors focus-within:bg-gray-50 hover:bg-gray-50",
            items.length % 2 === 1 && i === items.length - 1 && "max-sm:col-span-2",
          )}
        >
          <dt className="text-[13px] leading-snug text-muted-foreground">
            {s.to ? <Link to={s.to} className="after:absolute after:inset-0">{s.label}</Link> : s.label}
          </dt>
          <dd className={cn("mt-0.5 text-[22px] font-semibold leading-tight tracking-[-0.01em]", s.loading ? "text-muted-foreground" : s.tone && TONE[s.tone])}>
            {s.loading ? "—" : typeof s.value === "number" ? fmtQty(s.value) : s.value}
            {s.unit && !s.loading ? <span className="ml-1 text-sm font-medium tracking-normal text-muted-foreground">{s.unit}</span> : null}
          </dd>
          {s.hint && !s.loading ? <dd className="mt-1 text-xs leading-snug text-muted-foreground">{s.hint}</dd> : null}
        </div>
      ))}
    </dl>
  );
}
