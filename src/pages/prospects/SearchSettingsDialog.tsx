import { useState } from "react";
import { X } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { PeopleDatalist } from "@/components/crm/shared";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { ACTIVITIES, ACTIVITY_KEYS, DIRECTORY_CODES, DIRECTORY_COUNTRIES, MK_TOWNS, PRODUCT_GROUPS, PRODUCT_KEYS, TED_CODES, TED_COUNTRIES, type ProspectSettings } from "@contracts/prospects";

const TOWNS = MK_TOWNS.map(([n]) => n);
const MAX_WORDS = 15, MAX_COUNTRIES = 6, MAX_TED = 12;

/** Што бара програмата секое утро: зборови во набавките, дејности во именикот и производи во европските огласи. */
export default function SearchSettingsDialog({ onClose }: { onClose: () => void }) {
  const { data } = trpc.prospects.searchState.useQuery();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>Што да бара</DialogTitle>
        <DialogDescription>Програмата бара секое утро по 6 часот. Промените важат од следното барање.</DialogDescription>
        {!data ? <LoadingBlock /> : <SettingsForm initial={data.settings} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function SettingsForm({ initial, onClose }: { initial: ProspectSettings; onClose: () => void }) {
  const { can } = useRole();
  const canSave = can("prospects.searchSettingsSave");
  const [f, setF] = useState<ProspectSettings>(initial);
  const [word, setWord] = useState("");
  const set = (patch: Partial<ProspectSettings>) => setF((p) => ({ ...p, ...patch }));
  const { data: best } = trpc.prospects.bestReport.useQuery(undefined, { refetchInterval: false });
  const save = trpc.prospects.searchSettingsSave.useMutation({ onSuccess: () => { toast.success("Зачувано"); onClose(); }, onError: (e) => toast.error(e.message) });
  const addWord = () => { const w = word.trim(); if (w.length < 3) return; if (!f.words.some((x) => x.toLowerCase() === w.toLowerCase())) set({ words: [...f.words, w].slice(0, MAX_WORDS) }); setWord(""); };
  const flip = <T,>(l: T[], k: T, max = 99) => (l.includes(k) ? l.filter((x) => x !== k) : l.length >= max ? l : [...l, k]);
  const chip = (on: boolean) => cn("min-h-8 rounded-full border px-3 py-1 text-left text-[13px] transition-colors disabled:opacity-60", on ? "border-primary bg-primary/10 font-medium text-primary" : "bg-card text-gray-600 enabled:hover:bg-muted");
  const chips = <T extends string>(keys: readonly T[], on: readonly T[], label: (k: T) => string, onFlip: (k: T) => void) => <div className="flex flex-wrap gap-1.5">{keys.map((k) => <button key={k} type="button" aria-pressed={on.includes(k)} className={chip(on.includes(k))} onClick={() => onFlip(k)}>{label(k)}</button>)}</div>;
  // дејностите на најдобрите купувачи се предлагаат само ако уште не се избрани
  const similar = (best ?? []).slice(0, 6), missing = similar.filter((b) => !f.activities.includes(b.activity));
  const submit = (e: React.FormEvent) => { e.preventDefault(); const w = word.trim(); save.mutate({ ...f, words: w.length >= 3 && !f.words.includes(w) ? [...f.words, w].slice(0, MAX_WORDS) : f.words, owner: f.owner.trim() }); };

  return (
    <form onSubmit={submit} className="space-y-6">
      <fieldset disabled={!canSave} className="min-w-0 space-y-6">
        <div className="flex items-center justify-between gap-4"><Label htmlFor="ps-on">Барај секое утро</Label><Switch id="ps-on" checked={f.enabled} disabled={!canSave} onCheckedChange={(v) => set({ enabled: v })} /></div>

        <section className="space-y-2 border-t pt-4">
          <div><h3 className="font-display text-[15px] font-semibold">Јавни набавки во Македонија</h3><p className="text-[13px] text-muted-foreground">Зборови што се бараат во огласите, годишните планови и склучените договори. Доволен е еднина: „ограда“ ги наоѓа и „огради“.</p></div>
          <div className="flex flex-wrap gap-1.5">
            {f.words.map((w) => <span key={w} className="inline-flex h-8 items-center gap-1 rounded-full border bg-gray-50 pl-3 pr-1 text-[13px]">{w}<button type="button" className="grid size-6 place-items-center rounded-full text-gray-500 hover:bg-gray-200 hover:text-foreground" aria-label={`Тргни: ${w}`} onClick={() => set({ words: f.words.filter((x) => x !== w) })}><X className="size-3.5" /></button></span>)}
          </div>
          {f.words.length < MAX_WORDS ? (
            <div className="flex max-w-sm gap-2"><Input aria-label="Нов збор" placeholder="Додај збор" maxLength={60} value={word} onChange={(e) => setWord(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addWord(); } }} /><Button type="button" variant="outline" disabled={word.trim().length < 3} onClick={addWord}>Додај</Button></div>
          ) : <p className="text-[13px] text-muted-foreground">Најмногу {MAX_WORDS} зборови. Тргни некој за да додадеш нов.</p>}
        </section>

        <section className="space-y-3 border-t pt-4">
          <div><h3 className="font-display text-[15px] font-semibold">Фирми од именикот</h3><p className="text-[13px] text-muted-foreground">Секој ден предлага неколку фирми од избраните дејности што уште ги немате.</p></div>
          <div className="flex items-center gap-3 text-sm"><Label htmlFor="ps-day">По колку нови фирми дневно</Label><Input id="ps-day" type="number" min={0} max={20} className="w-20 text-right" value={f.perDay} onChange={(e) => set({ perDay: Math.min(20, Math.max(0, Math.round(Number(e.target.value)) || 0)) })} /></div>
          {!!similar.length && (
            <p className="rounded-md border bg-gray-50 px-3 py-2 text-sm">Вашите најдобри купувачи во последните две години се: {similar.map((b) => `${ACTIVITIES[b.activity].label.toLowerCase()} (${b.count})`).join(", ")}.
              {canSave && !!missing.length && <> <button type="button" className="text-primary hover:underline" onClick={() => set({ activities: [...f.activities, ...missing.map((b) => b.activity)] })}>Барај слични</button></>}</p>
          )}
          <div className="space-y-1.5"><Label>Дејности</Label>{chips(ACTIVITY_KEYS.filter((a) => a !== "ostanato"), f.activities, (a) => ACTIVITIES[a].label, (a) => set({ activities: flip(f.activities, a) }))}</div>
          <details className="text-sm"><summary className="w-fit cursor-pointer text-primary hover:underline">Градови во Македонија: {f.towns.length ? f.towns.join(", ") : "сите"}</summary>
            <div className="mt-2 space-y-2">{chips(TOWNS, f.towns, (t) => t, (t) => set({ towns: flip(f.towns, t, 40) }))}{!!f.towns.length && <button type="button" className="text-primary hover:underline" onClick={() => set({ towns: [] })}>Сите градови</button>}</div></details>
          <div className="space-y-1.5"><Label>Држави</Label>{chips(DIRECTORY_CODES, f.countries, (c) => DIRECTORY_COUNTRIES[c].label, (c) => set({ countries: flip(f.countries, c, MAX_COUNTRIES) }))}</div>
        </section>

        <section className="space-y-3 border-t pt-4">
          <div><h3 className="font-display text-[15px] font-semibold">Европски огласи</h3><p className="text-[13px] text-muted-foreground">Кој бара понуди и кој добил работа за овие производи. Без избран производ или држава не се бара.</p></div>
          <div className="space-y-1.5"><Label>Производи</Label>{chips(PRODUCT_KEYS, f.products, (k) => PRODUCT_GROUPS[k].label, (k) => set({ products: flip(f.products, k) }))}</div>
          <div className="space-y-1.5"><Label>Држави</Label>{chips(TED_CODES, f.tedCountries, (k) => TED_COUNTRIES[k].label, (k) => set({ tedCountries: flip(f.tedCountries, k, MAX_TED) }))}</div>
        </section>

        <section className="space-y-1 border-t pt-4"><Label htmlFor="ps-owner">Кому да му се јави кога ќе најде нови</Label><Input id="ps-owner" className="max-w-sm" list="crm-people-search" placeholder="Празно: на сите во продажба" value={f.owner} onChange={(e) => set({ owner: e.target.value })} /><PeopleDatalist id="crm-people-search" /></section>
      </fieldset>
      <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={onClose}>Затвори</Button>{canSave && <Button type="submit" disabled={save.isPending}>Зачувај</Button>}</div>
    </form>
  );
}
