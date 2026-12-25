import { useEffect, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { toast } from "sonner";
import { useRole } from "@/lib/use-role";
import { ACTIVITIES, ACTIVITY_KEYS, DIRECTORY_CODES, DIRECTORY_COUNTRIES, MK_TOWNS, type ActivityKey } from "@contracts/prospects";
import { activityLabel, ContactLine, firms, KnownTag, Meta } from "./shared";
import SaveBar from "./SaveBar";
import { canPick, keptText } from "./pick";

const TOWNS = MK_TOWNS.map(([n]) => n).sort((a, b) => a.localeCompare(b, "mk"));
/** За странство именикот ги има само фирмите што може да ни бидат купувачи. */
const activitiesFor = (country: string) => ACTIVITY_KEYS.filter((a) => country === "MK" || ("abroad" in ACTIVITIES[a] && ACTIVITIES[a].abroad));
const PAGE = 50;

/** Именик на фирми: по име, дејност и место. */
export default function FirmSearch({ onOpen, onListed }: { onOpen: (id: number) => void; onListed: () => void }) {
  const { can } = useRole();
  const [f, setF] = useState({ text: "", activity: "" as ActivityKey | "", town: "", country: "MK", contact: true });
  const [typed, setTyped] = useState({ text: "", town: "" });
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { const t = setTimeout(() => { setTyped({ text: f.text.trim(), town: f.town.trim() }); setLimit(PAGE); }, 250); return () => clearTimeout(t); }, [f.text, f.town]);
  const set = (patch: Partial<typeof f>) => { setF((p) => ({ ...p, ...patch })); setLimit(PAGE); };

  const input = { text: typed.text, activities: f.activity ? [f.activity] : [], town: typed.town, country: f.country, contact: f.contact };
  const asked = !!(typed.text.length >= 2 || f.activity || typed.town);
  const find = trpc.prospects.directoryFind.useQuery({ ...input, limit: Math.min(100, limit), offset: 0 }, { placeholderData: (prev) => prev, refetchInterval: (q) => (q.state.data?.loading ? 1500 : false) });
  // над 100 се чита на парчиња, за одговорот да остане мал
  const more = trpc.prospects.directoryFind.useQuery({ ...input, limit: 100, offset: 100 }, { enabled: limit > 100, placeholderData: (prev) => prev, refetchInterval: false });
  const load = trpc.prospects.directoryLoad.useMutation({ onSuccess: () => find.refetch(), onError: (e) => toast.error(e.message) });
  const keep = trpc.prospects.prospectKeep.useMutation({
    onSuccess: (r) => { setPicked(new Set()); toast.success(keptText(r), { action: { label: "Отвори го списокот", onClick: onListed } }); },
    onError: (e) => toast.error(e.message),
  });

  const d = find.data, label = DIRECTORY_COUNTRIES[f.country].label, rows = [...(d?.rows ?? []), ...(limit > 100 ? more.data?.rows ?? [] : [])];
  const canSave = can("prospects.prospectKeep"), free = rows.filter(canPick);
  const toggle = (ids: string[], on: boolean) => setPicked((s) => { const n = new Set(s); for (const id of ids) if (on) n.add(id); else n.delete(id); return n; });
  const allOn = free.length > 0 && free.every((r) => picked.has(r.id));

  return (
    <div className="space-y-4">
      <Card className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input className="pl-9" aria-label="Име или збор од името" placeholder="Име или збор од името" value={f.text} onChange={(e) => set({ text: e.target.value })} />
        </div>
        <Select value={f.activity || "all"} onValueChange={(v) => set({ activity: v === "all" ? "" : (v as ActivityKey) })}>
          <SelectTrigger className="w-full" aria-label="Дејност"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Сите дејности</SelectItem>{activitiesFor(f.country).map((a) => <SelectItem key={a} value={a}>{ACTIVITIES[a].label}</SelectItem>)}</SelectContent>
        </Select>
        {f.country === "MK" ? (
          <Select value={f.town || "all"} onValueChange={(v) => set({ town: v === "all" ? "" : v })}>
            <SelectTrigger className="w-full" aria-label="Град и околина"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Сите градови</SelectItem>{TOWNS.map((t) => <SelectItem key={t} value={t}>{t} и околина</SelectItem>)}</SelectContent>
          </Select>
        ) : <Input aria-label="Место" placeholder="Место" value={f.town} onChange={(e) => set({ town: e.target.value })} />}
        <Select value={f.country} onValueChange={(v) => { set({ country: v, town: "", activity: f.activity && activitiesFor(v).includes(f.activity) ? f.activity : "" }); setPicked(new Set()); }}>
          <SelectTrigger className="w-full" aria-label="Држава"><SelectValue /></SelectTrigger>
          <SelectContent>{DIRECTORY_CODES.map((c) => <SelectItem key={c} value={c}>{DIRECTORY_COUNTRIES[c].label}</SelectItem>)}</SelectContent>
        </Select>
        <label className="flex items-center gap-2 text-sm text-gray-600 sm:col-span-2 lg:col-span-4"><input type="checkbox" checked={f.contact} onChange={(e) => set({ contact: e.target.checked })} />Само фирми со телефон или е-пошта</label>
      </Card>

      {find.error ? <Card><ErrorState message={find.error.message} onRetry={() => find.refetch()} /></Card> : !d ? <LoadingBlock /> : d.loading || load.isPending ? (
        <Card><LoadingBlock label={`Го вчитувам именикот за ${label}. ${d.loading ?? ""}`} /></Card>
      ) : !d.loaded ? (
        <Card>
          <EmptyState title={`Именикот за ${label} уште не е вчитан`} description="Се презема еднаш, за помалку од една минута, а потоа се освежува сам секој месец."
            action={can("prospects.directoryLoad") ? <Button onClick={() => load.mutate({ country: f.country })}>Вчитај го именикот</Button> : undefined} />
        </Card>
      ) : !asked ? (
        <Card><EmptyState title={`Во именикот има ${firms(d.loaded.rows)} (${label})`} description="Избери дејност или место, или напиши збор од името." /></Card>
      ) : !d.total ? (
        <Card><EmptyState title="Нема таква фирма во именикот" description={f.contact ? "Пробај со друг збор, или исклучи го „Само фирми со телефон или е-пошта“." : "Пробај со друг збор, дејност или место."} /></Card>
      ) : (
        <Card>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 text-sm text-muted-foreground sm:px-5">
            {canSave && !!free.length && <label className="flex items-center gap-2 text-foreground"><input type="checkbox" checked={allOn} onChange={(e) => toggle(free.map((r) => r.id), e.target.checked)} />Избери ги прикажаните</label>}
            <span className="ml-auto inline-flex items-center gap-2">{find.isFetching && <Loader2 className="size-3.5 animate-spin" />}{firms(d.total)}</span>
          </div>
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="flex items-start gap-3 px-4 py-3 sm:px-5">
                {canSave && <input type="checkbox" className="mt-1" aria-label={`Избери: ${r.name}`} disabled={!canPick(r)} checked={picked.has(r.id)} onChange={(e) => toggle([r.id], e.target.checked)} />}
                <div className="min-w-0 flex-1 gap-x-6 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><span className="font-medium">{r.name}</span><KnownTag customer={r.customer} listed={r.listed} onOpen={onOpen} /></p>
                    <Meta>{[activityLabel(r.activity), [r.city, r.address && r.address !== r.city ? r.address : null].filter(Boolean).join(", ")]}</Meta>
                  </div>
                  <ContactLine f={r} className="mt-1.5 lg:mt-0" />
                </div>
              </li>
            ))}
          </ul>
          {d.total > rows.length && (limit < 200
            ? <div className="border-t p-3 text-center"><Button variant="ghost" size="sm" disabled={find.isFetching || more.isFetching} onClick={() => setLimit((n) => (n >= 100 ? 200 : 100))}>Прикажи уште</Button></div>
            : <p className="border-t px-4 py-3 text-center text-sm text-muted-foreground">Прикажани се првите 200. За другите избери дејност или место.</p>)}
        </Card>
      )}
      <SaveBar count={picked.size} busy={keep.isPending} onClear={() => setPicked(new Set())} onSave={(calls) => keep.mutate({ directoryIds: [...picked].slice(0, 200), calls })} />
    </div>
  );
}
