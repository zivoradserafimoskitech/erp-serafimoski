import type { ReactNode } from "react";
import { Link } from "react-router";
import { money, StageBadge } from "@/components/crm/shared";

/** Податоци во два столба: што е и колку/кој. Празните не се покажуваат. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false);
  if (!shown.length) return <p className="text-sm text-gray-400">Нема внесени податоци</p>;
  return (
    <dl className="grid grid-cols-[minmax(6.5rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      {shown.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
    </dl>
  );
}

/** Кратка листа на потенцијални продажби: наслов, фаза и износ. */
export function DealTable({ rows }: { rows: { id: number; title: string; stage: string; value: number; currency: string | null }[] }) {
  return (
    <ul className="-my-2 divide-y">
      {rows.map((d) => (
        <li key={d.id} className="py-2">
          <Link to={`/crm?deal=${d.id}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm hover:text-primary">
            <span className="min-w-0 flex-1 font-medium">{d.title}</span>
            <span className="whitespace-nowrap tabular-nums">{money(d.value, d.currency)}</span>
          </Link>
          <StageBadge stage={d.stage} className="text-muted-foreground" />
        </li>
      ))}
    </ul>
  );
}
