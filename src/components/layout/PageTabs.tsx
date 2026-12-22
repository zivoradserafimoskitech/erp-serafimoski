import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { tabLine, tabListLine } from "@/components/ui/tabs-styles";

export type PageTab<K extends string> = { key: K; label: ReactNode; icon?: React.ComponentType<{ className?: string }> };

/** Делови на страница кога содржината не е во <Tabs> (ист изглед како TabsList). */
export default function PageTabs<K extends string>({ tabs, value, onChange, className }: {
  tabs: readonly PageTab<K>[];
  value: K;
  onChange: (key: K) => void;
  className?: string;
}) {
  return (
    <div role="tablist" className={cn(tabListLine, className)}>
      {tabs.map((t) => {
        const Icon = t.icon;
        const active = t.key === value;
        return (
          <button key={t.key} type="button" role="tab" aria-selected={active} data-state={active ? "active" : "inactive"} onClick={() => onChange(t.key)} className={tabLine}>
            {Icon ? <Icon /> : null}
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
