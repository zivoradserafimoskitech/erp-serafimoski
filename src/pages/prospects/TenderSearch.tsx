import { useState } from "react";
import { Loader2, Search } from "lucide-react";
import { alone, trpc, type RouterOutputs } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { day, money } from "@/components/crm/shared";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { DEFAULT_SETTINGS, PRODUCT_GROUPS, PRODUCT_KEYS, TED_CODES, TED_COUNTRIES, type ProductGroup } from "@contracts/prospects";
import { amountText, Chips, ContactLine, Deadline, KnownTag, Meta, OutLink, placeOf, SourceLink } from "./shared";
import SaveBar from "./SaveBar";
import { canPick, keptText } from "./pick";

type Out = RouterOutputs["prospects"];
type Row = Out["noticeFind"][number] | Out["planFind"][number] | Out["contractFind"]["winners"][number] | Out["contractFind"]["buyers"][number] | Out["tedFind"]["open"][number] | Out["tedFind"]["won"][number];
type Group = { key: string; label: string; about: string; rows: Row[] | undefined; busy: boolean; error: { message: string } | null; retry: () => void; empty: string };

/** Одговорот доаѓа од надворешен сервер и се памети таму каде што е побаран: не се бара повторно секоја минута. */
const OUTSIDE = { ...alone, refetchInterval: false, refetchOnWindowFocus: false, staleTime: Infinity, retry: false } as const;
const PERIOD: Record<string, string> = { "6": "последните 6 месеци", "12": "последната година", "24": "последните 2 години", "36": "последните 3 години" };
const MAX_PICK = 50;

/** Јавни набавки во Македонија: кој бара понуди, кој планира да купи, кој веќе купувал и кој ја добил работата. */
export function TenderSearch({ words, onOpen, onListed }: { words: string[]; onOpen: (id: number) => void; onListed: () => void }) {
  const [f, setF] = useState({ word: "", months: "12" });
  const [asked, setAsked] = useState<{ word: string; months: string } | null>(null);
  const word = asked?.word ?? "", on = { ...OUTSIDE, enabled: !!asked };
  const notices = trpc.prospects.noticeFind.useQuery({ word }, on), plans = trpc.prospects.planFind.useQuery({ word }, on);
  const deals = trpc.prospects.contractFind.useQuery({ word, months: Number(asked?.months ?? 12) }, on);
  const ask = (w: string, months = f.months) => { if (w.trim().length < 3) return; setF({ word: w, months }); setAsked({ word: w.trim(), months }); };
  const groups: Group[] = [
    { key: "notice", label: "Бараат понуди", about: "Отворени огласи. Понудата се поднесува преку е-набавки, до рокот.", rows: notices.data, busy: notices.isFetching, error: notices.error, retry: () => void notices.refetch(), empty: "Моментално нема отворен оглас со овој збор" },
    { key: "plan", label: "Планираат да купат", about: "Од годишните планови: огласот уште не е објавен, па е време да се јавиш.", rows: plans.data, busy: plans.isFetching, error: plans.error, retry: () => void plans.refetch(), empty: "Во годишните планови нема ништо со овој збор од овој месец натаму" },
    { key: "bought", label: "Веќе купувале", about: `Институции што купиле такво нешто во ${PERIOD[asked?.months ?? "12"]}. Кој купил еднаш, обично купува пак.`, rows: deals.data?.buyers, busy: deals.isFetching, error: deals.error, retry: () => void deals.refetch(), empty: "Нема склучен договор со овој збор во избраниот период" },
    { key: "won", label: "Добиле договор", about: "Фирми што ја добиле работата. Некои може да ви се конкуренција, а на некои може да им треба изработка.", rows: deals.data?.winners, busy: deals.isFetching, error: deals.error, retry: () => void deals.refetch(), empty: "Нема склучен договор со овој збор во избраниот период" },
  ];
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); ask(f.word); }}>
          <div className="min-w-0 flex-[1_1_16rem] space-y-1"><Label htmlFor="tender-word">Што се купува</Label>
            <div className="relative"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" /><Input id="tender-word" className="pl-9" placeholder="пр. ограда" value={f.word} onChange={(e) => setF({ ...f, word: e.target.value })} /></div></div>
          <div className="space-y-1 max-sm:w-full"><Label>Склучени договори од</Label>
            <Select value={f.months} onValueChange={(v) => (asked ? ask(f.word || asked.word, v) : setF({ ...f, months: v }))}><SelectTrigger className="w-full sm:w-52" aria-label="Склучени договори од"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(PERIOD).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select></div>
          <Button type="submit" className="max-sm:w-full" disabled={f.word.trim().length < 3}>Барај</Button>
        </form>
        {!!words.length && <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm"><span className="text-muted-foreground">Ваши зборови:</span>{words.map((w) => <button key={w} type="button" className="text-primary hover:underline" onClick={() => ask(w)}>{w}</button>)}</p>}
      </Card>
      {asked && <Results key={`${asked.word}|${asked.months}`} groups={groups} onOpen={onOpen} onListed={onListed} />}
    </div>
  );
}

/** Огласи од Европската унија: кој бара понуди и кој добил работа, по производ и држава. */
export function EuropeSearch({ onOpen, onListed }: { onOpen: (id: number) => void; onListed: () => void }) {
  const [f, setF] = useState({ products: [...DEFAULT_SETTINGS.products] as ProductGroup[], countries: ["BGR", "GRC", "HRV", "SVN"], months: "2" });
  const [asked, setAsked] = useState<typeof f | null>(null);
  const q = trpc.prospects.tedFind.useQuery({ products: asked?.products ?? ["ogradi"], countries: asked?.countries ?? ["BGR"], months: Number(asked?.months ?? 2) }, { ...OUTSIDE, enabled: !!asked });
  const flip = <T extends string>(l: T[], k: T) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]);
  const groups: Group[] = [
    { key: "notice", label: "Бараат понуди", about: "Отворени огласи во Европската унија. Насловот е на јазикот од огласот; условите за понудувач надвор од Унијата се пишуваат во самиот оглас.", rows: q.data?.open, busy: q.isFetching, error: q.error, retry: () => void q.refetch(), empty: "Моментално нема отворен оглас за избраното" },
    { key: "won", label: "Добиле работа", about: "Странски фирми што добиле договор за такви производи: можни партнери на кои им треба изработка.", rows: q.data?.won, busy: q.isFetching, error: q.error, retry: () => void q.refetch(), empty: "Нема објавен договор за избраното во тој период" },
  ];
  const chip = (on: boolean) => cn("h-8 rounded-full border px-3 text-[13px]", on ? "border-primary bg-primary/10 font-medium text-primary" : "bg-card text-gray-600 hover:bg-muted");
  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        <div className="space-y-1.5"><Label>Производи</Label><div className="flex flex-wrap gap-1.5">{PRODUCT_KEYS.map((k) => <button key={k} type="button" aria-pressed={f.products.includes(k)} className={chip(f.products.includes(k))} onClick={() => setF({ ...f, products: flip(f.products, k) })}>{PRODUCT_GROUPS[k].label}</button>)}</div></div>
        <div className="space-y-1.5"><Label>Држави</Label><div className="flex flex-wrap gap-1.5">{TED_CODES.map((k) => <button key={k} type="button" aria-pressed={f.countries.includes(k)} className={chip(f.countries.includes(k))} onClick={() => setF({ ...f, countries: flip(f.countries, k) })}>{TED_COUNTRIES[k].label}</button>)}</div></div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1 max-sm:w-full"><Label>Склучени договори од</Label>
            <Select value={f.months} onValueChange={(v) => setF({ ...f, months: v })}><SelectTrigger className="w-full sm:w-52" aria-label="Склучени договори од"><SelectValue /></SelectTrigger>
              <SelectContent>{[["1", "последниот месец"], ["2", "последните 2 месеци"], ["6", "последните 6 месеци"]].map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select></div>
          <Button className="max-sm:w-full" disabled={!f.products.length || !f.countries.length} onClick={() => setAsked({ ...f })}>Барај</Button>
          {(!f.products.length || !f.countries.length) && <p className="py-2 text-sm text-muted-foreground">Избери барем еден производ и една држава.</p>}
        </div>
      </Card>
      {asked && <Results key={JSON.stringify(asked)} groups={groups} onOpen={onOpen} onListed={onListed} />}
    </div>
  );
}

/** Групите со број; секоја се вчитува сама, па бавен извор не ги задржува другите. */
function Results({ groups, onOpen, onListed }: { groups: Group[]; onOpen: (id: number) => void; onListed: () => void }) {
  const { can } = useRole();
  const [tab, setTab] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlyMap<string, Row>>(new Map());
  const keep = trpc.prospects.prospectKeep.useMutation({
    onSuccess: (r) => { setPicked(new Map()); toast.success(keptText(r), { action: { label: "Отвори го списокот", onClick: onListed } }); },
    onError: (e) => toast.error(e.message),
  });
  const canSave = can("prospects.prospectKeep");
  // додека не е избрана група: првата во која има нешто
  const g = groups.find((x) => x.key === tab) ?? groups.find((x) => x.rows?.length) ?? groups[0];
  const toggle = (r: Row, on: boolean) => setPicked((m) => {
    const n = new Map(m); if (!on) n.delete(r.ref); else if (n.size >= MAX_PICK) toast.error(`Одеднаш најмногу ${MAX_PICK}`); else n.set(r.ref, r);
    return n;
  });
  return (
    <div className="space-y-4">
      <Chips label="Резултати" value={g.key} onChange={setTab} items={groups.map((x) => ({ key: x.key, label: x.label, count: x.rows ? x.rows.length : x.error ? undefined : null }))} />
      <p className="max-w-[80ch] text-sm text-muted-foreground">{g.about}</p>
      <Card>
        {g.error ? <ErrorState message={g.error.message} onRetry={g.retry} /> : !g.rows ? <LoadingBlock label="Прашувам во изворот. Обично трае до десетина секунди." /> : !g.rows.length ? <EmptyState title={g.empty} description="Пробај со друг, пократок збор." /> : (
          <ul className="divide-y">
            {g.rows.map((r) => (
              <li key={r.ref} className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
                {canSave && <input type="checkbox" className="mt-1" aria-label={`Избери: ${r.name}`} disabled={!canPick(r)} checked={picked.has(r.ref)} onChange={(e) => toggle(r, e.target.checked)} />}
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><span className="font-medium">{r.name}</span><KnownTag customer={r.customer} listed={r.listed} onOpen={onOpen} /></p>
                  <ResultText r={r} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <SaveBar count={picked.size} busy={keep.isPending} slow onClear={() => setPicked(new Map())}
        onSave={(calls) => keep.mutate({ calls, finds: [...picked.values()].map((r) => ({
          ref: r.ref, kind: r.kind, name: r.name, legalName: r.legalName, type: r.type, activity: r.activity, country: r.country, city: r.city, address: r.address, contactPerson: r.contactPerson, phone: r.phone, email: r.email, website: r.website,
          taxNo: r.taxNo, regNo: r.regNo, reason: r.reason, url: r.url, amount: r.amount, currency: r.currency, date: r.date, deadline: r.deadline, lookup: "lookup" in r ? r.lookup : undefined,
        })) })} />
    </div>
  );
}

/** Што бара, купил или добил; кај повеќе договори списокот се отвора. */
function ResultText({ r }: { r: Row }) {
  const contracts = "contracts" in r ? r.contracts : null, count = "count" in r ? r.count : 0;
  return (
    <>
      <p className="max-w-[90ch] text-sm">{r.reason}</p>
      <Meta>{[placeOf(r), r.deadline && <Deadline key="d" date={r.deadline} />, amountText(r), !r.deadline && r.date && `${r.kind === "plan" ? "објавен" : "склучен"} ${day(r.date)}`, r.url && <SourceLink key="s" kind={r.kind} url={r.url} />]}</Meta>
      {contracts && count > 1 && (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer text-primary hover:underline">{count > contracts.length ? `Последните ${contracts.length} од ${count} договори` : `Сите договори (${count})`}{"total" in r && r.total ? `, вкупно ${money(r.total, r.currency)}` : ""}</summary>
          <ul className="mt-2 space-y-1.5 border-l-2 pl-3">
            {contracts.map((c, i) => <li key={i}>{c.subject}<span className="block text-[13px] text-muted-foreground">{day(c.date)} · {r.kind === "won" ? c.buyer : c.winner} · {money(c.amount, c.currency)} · <OutLink href={c.url}>Договорот</OutLink></span></li>)}
          </ul>
        </details>
      )}
      <Contact r={r} />
    </>
  );
}

/** Контактот е во огласот или во договорот, па се зема кога ќе се побара; кога ќе се стави на списокот се зема сам. */
function Contact({ r }: { r: Row }) {
  const [ask, setAsk] = useState(false);
  const lookup = "lookup" in r ? r.lookup : undefined;
  const { data, isFetching, error } = trpc.prospects.contactFind.useQuery(lookup ?? { from: "notice", id: "" }, { ...OUTSIDE, enabled: ask && !!lookup });
  if (!lookup || r.phone || r.email) return <ContactLine f={r} />;
  if (data) return <ContactLine f={{ ...r, contactPerson: data.person, phone: data.phone, email: data.email, website: data.website }} />;
  if (isFetching) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Го земам контактот…</p>;
  if (ask && (error || data === null)) return <><p className="text-sm text-muted-foreground">{error?.message ?? "Во изворот нема контакт."}</p><ContactLine f={r} /></>;
  return <button type="button" className="text-sm text-primary hover:underline" onClick={() => setAsk(true)}>Прикажи контакт</button>;
}
