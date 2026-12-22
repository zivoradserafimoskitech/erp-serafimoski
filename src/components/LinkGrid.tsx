import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";

export type LinkTile = {
  key: string;
  title: ReactNode;
  description?: ReactNode;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  /** Страница, или onSelect кога се отвора на истата страница. */
  to?: string;
  onSelect?: () => void;
  /** Кратка напомена десно, пр. „во Финансии“. */
  note?: ReactNode;
};

const CELL = "group -mb-px -mr-px flex items-start gap-3.5 border-b border-r px-4 py-4 text-left transition-colors hover:bg-gray-50 focus-visible:-outline-offset-2";

/** Список делови како лист со тенки линии: икона, име, опис. Целото поле е врска. */
export default function LinkGrid({ items }: { items: LinkTile[] }) {
  return (
    <div className="grid grid-cols-1 overflow-hidden rounded-lg border bg-card shadow-xs sm:grid-cols-2 xl:grid-cols-3">
      {items.map((t) => {
        const Icon = t.icon;
        const body = (
          <>
            <Icon className="mt-0.5 size-5 shrink-0 text-primary" strokeWidth={1.75} />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold leading-6">{t.title}</span>
              {t.description ? <span className="block text-[13px] leading-snug text-muted-foreground">{t.description}</span> : null}
            </span>
            {t.note ? <span className="mt-0.5 shrink-0 text-xs leading-5 text-muted-foreground">{t.note}</span> : null}
            <ArrowRight className="mt-1 size-4 shrink-0 text-gray-300 transition-colors group-hover:text-primary" strokeWidth={1.75} />
          </>
        );
        return t.to
          ? <Link key={t.key} to={t.to} className={CELL}>{body}</Link>
          : <button key={t.key} type="button" onClick={t.onSelect} className={CELL}>{body}</button>;
      })}
    </div>
  );
}
