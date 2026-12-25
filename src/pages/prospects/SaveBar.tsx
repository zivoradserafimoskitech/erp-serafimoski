import { useState } from "react";
import { Loader2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { todayIso } from "@/lib/utils";
import { firms } from "./shared";

export type CallPlan = { from: string; perDay: number };

/** Од кој ден и по колку фирми дневно да се јавува; кога е една фирма, само денот. */
export function CallPlanFields({ value, onChange, many }: { value: { from: string; perDay: string }; onChange: (v: { from: string; perDay: string }) => void; many: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
      <label className="flex items-center gap-2 whitespace-nowrap">{many ? "Јавување од" : "Јавување на"}<DateInput className="w-36" min={todayIso()} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} /></label>
      {many && <label className="flex items-center gap-2 whitespace-nowrap">по<Input type="number" min={1} max={500} className="w-16 text-right" value={value.perDay} onChange={(e) => onChange({ ...value, perDay: e.target.value })} />дневно</label>}
    </div>
  );
}
export const toPlan = (v: { from: string; perDay: string }): CallPlan | null => (v.from ? { from: v.from, perDay: Math.min(500, Math.max(1, Math.round(Number(v.perDay)) || 5)) } : null);

/** Лента што се појавува кога е избрана барем една фирма: распоред на јавувањата и „Стави на списокот“. */
export default function SaveBar({ count, busy, slow, onSave, onClear }: { count: number; busy: boolean; /** контактите се земаат од изворот, па трае */ slow?: boolean; onSave: (calls: CallPlan | null) => void; onClear: () => void }) {
  const settings = trpc.prospects.searchState.useQuery().data?.settings;
  const [plan, setPlan] = useState<{ from: string; perDay: string } | null>(null);
  if (!count) return null;
  const v = plan ?? { from: todayIso(), perDay: String(settings?.perDay || 5) };
  return (
    <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-x-5 gap-y-3 rounded-lg border bg-card px-4 py-3 shadow-lg">
      <p className="text-sm"><b>Избрани: {firms(count)}</b> <button type="button" className="ml-1.5 text-primary hover:underline" disabled={busy} onClick={onClear}>Поништи</button></p>
      <CallPlanFields value={v} onChange={setPlan} many={count > 1} />
      <Button className="ml-auto max-sm:w-full" disabled={busy} onClick={() => onSave(toPlan(v))}>{busy && <Loader2 className="animate-spin" />}{busy ? (slow ? "Ги земам контактите…" : "Се запишува…") : "Стави на списокот"}</Button>
    </div>
  );
}
