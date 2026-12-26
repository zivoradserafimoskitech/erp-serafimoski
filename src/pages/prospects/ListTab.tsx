import { useEffect, useState } from "react";
import { Link } from "react-router";
import { FileUp, Phone, Plus, Search } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PlainTable } from "@/components/ui/plain-table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { money } from "@/components/crm/shared";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { activityLabel, CallDate, Chips, ContactLine, Deadline, kindLabel, kindMany, Meta, placeOf, SourceLink, StatusBadge, type Prospect } from "./shared";
import CallDialog from "./CallDialog";
import ConvertDialog from "./ConvertDialog";
import ImportDialog from "./ImportDialog";
import ProspectForm from "./ProspectForm";

const VIEWS = [["due", "За денес"], ["list", "Цел список"], ["client", "Станаа клиенти"], ["no", "Не се за нас"], ["expired", "Истечени предлози"]] as const;
type View = (typeof VIEWS)[number][0];
const EMPTY: Record<View, [string, string]> = {
  due: ["За денес нема јавувања", "Во „Цел список“ се и тие за следните денови."],
  list: ["Списокот е празен", "Фирмите доаѓаат тука од „Предлози“ и „Пребарај“, а може и рачно или од табела."],
  client: ["Уште никој не станал клиент", "Кога ќе се договорите, притисни „Стана клиент“ кај фирмата."],
  no: ["Нема отфрлени фирми", "Тука се фирмите означени со „Не е за нас“."],
  expired: ["Нема истечени предлози", "Предлог истекува кога ќе помине рокот на огласот, или по два месеца."],
};

/** Список за јавување: кому денес, што е разговарано и кој станал клиент. */
export default function ListTab({ onOpen }: { onOpen: (id: number) => void }) {
  const { can } = useRole();
  const { data: c } = trpc.prospects.prospectCounts.useQuery();
  const { data: people } = trpc.crm.crmPeopleList.useQuery();
  const [chosen, setChosen] = useState<View | null>(null);
  const [text, setText] = useState(""), [typed, setTyped] = useState("");
  const [owner, setOwner] = useState("");
  const [limit, setLimit] = useState(50);
  const [dialog, setDialog] = useState<{ kind: "call" | "convert"; p: Prospect } | { kind: "add" | "import" } | null>(null);
  useEffect(() => { const t = setTimeout(() => { setTyped(text.trim()); setLimit(50); }, 250); return () => clearTimeout(t); }, [text]);
  const view: View = chosen ?? (c && !c.due ? "list" : "due");
  const list = trpc.prospects.prospectList.useQuery({ view, text: typed || undefined, owner: owner || undefined, limit }, { enabled: !!c, placeholderData: (prev) => prev });
  const move = trpc.prospects.prospectMove.useMutation({ onSuccess: () => { toast.success("Вратена на списокот"); }, onError: (e) => { toast.error(e.message); } });
  const rows = list.data?.rows ?? [], total = list.data?.total ?? 0, filtered = !!(typed || owner), working = view === "due" || view === "list";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Chips label="Дел од списокот" value={view} onChange={(v) => { setChosen(v); setLimit(50); }} items={VIEWS.filter(([k]) => k === "due" || k === "list" || k === view || !!c?.[k]).map(([key, label]) => ({ key, label, count: c?.[key] ?? null }))} />
        {can("prospects.prospectSave") && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "import" })}><FileUp />Увези табела</Button>
            <Button variant="outline" size="sm" onClick={() => setDialog({ kind: "add" })}><Plus />Додај фирма</Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-[14rem] flex-1"><Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input className="pl-9" aria-label="Пребарај во списокот" placeholder="Име, место, лице, телефон…" value={text} onChange={(e) => setText(e.target.value)} /></div>
        {(people?.length ?? 0) > 1 && (
          <Select value={owner || "all"} onValueChange={(v) => { setOwner(v === "all" ? "" : v); setLimit(50); }}><SelectTrigger className="w-full sm:w-52" aria-label="Кој се јавува"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Сите продавачи</SelectItem>{people!.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent></Select>
        )}
      </div>
      <Card>
        {list.error ? <ErrorState message={list.error.message} onRetry={() => list.refetch()} /> : !list.data ? <LoadingBlock /> : !rows.length ? (
          <EmptyState title={filtered ? "Нема фирма што одговара" : EMPTY[view][0]} description={filtered ? "Провери го пребарувањето." : EMPTY[view][1]} />
        ) : (
          <ul className="divide-y">
            {rows.map((p) => (
              <li key={p.id} className="flex flex-col gap-x-6 gap-y-3 px-4 py-4 sm:px-5 lg:flex-row lg:items-start">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm">
                    <button type="button" className="text-left text-[15px] font-semibold leading-snug hover:text-primary" onClick={() => onOpen(p.id)}>{p.name}</button>
                    <StatusBadge status={p.status} />{working && <CallDate date={p.nextDate} />}
                  </p>
                  <Meta>{[activityLabel(p.activity), placeOf(p), p.owner && `се јавува: ${p.owner}`]}</Meta>
                  <ContactLine f={p} search={working} />
                  {p.last ? <p className="max-w-[90ch] text-sm"><span className="text-muted-foreground">{formatDate(p.last.at)}: </span>{p.last.text}</p>
                    : p.reason && <p className="max-w-[90ch] text-sm"><span className="text-muted-foreground">{kindLabel(p.kind)}: </span>{p.reason}</p>}
                  <Meta>{[working && p.deadline && <Deadline key="d" date={p.deadline} />, !p.last && p.reasonUrl && <SourceLink key="s" kind={p.kind} url={p.reasonUrl} />, view === "client" && p.customerId && <Link key="c" className="text-primary hover:underline" to={`/klienti/${p.customerId}`}>Отвори го клиентот</Link>, view === "client" && p.opportunityId && <Link key="o" className="text-primary hover:underline" to={`/crm?deal=${p.opportunityId}`}>Потенцијална продажба</Link>]}</Meta>
                </div>
                {working && can("prospects.prospectCall") && (
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" onClick={() => setDialog({ kind: "call", p })}><Phone />Запиши јавување</Button>
                    <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "convert", p })}>Стана клиент</Button>
                  </div>
                )}
                {(view === "no" || view === "expired") && can("prospects.prospectMove") && <Button size="sm" variant="outline" className="shrink-0 max-lg:w-fit" disabled={move.isPending} onClick={() => move.mutate({ ids: [p.id], status: "todo" })}>Врати на списокот</Button>}
              </li>
            ))}
          </ul>
        )}
        {total > rows.length && !!rows.length && (limit < 200
          ? <div className="border-t p-3 text-center"><Button variant="ghost" size="sm" disabled={list.isFetching} onClick={() => setLimit((n) => Math.min(200, n + 50))}>Прикажи уште (вкупно {total.toLocaleString("mk-MK")})</Button></div>
          : <p className="border-t px-4 py-3 text-center text-sm text-muted-foreground">Прикажани се првите 200 од {total.toLocaleString("mk-MK")}. За другите користи пребарување.</p>)}
      </Card>
      <SourceTable />

      {dialog?.kind === "call" && <CallDialog firm={dialog.p} onClose={() => setDialog(null)} onConvert={can("prospects.prospectConvert") ? () => setDialog({ kind: "convert", p: dialog.p }) : null} />}
      {dialog?.kind === "convert" && <ConvertDialog id={dialog.p.id} onClose={() => setDialog(null)} />}
      {dialog?.kind === "import" && <ImportDialog onClose={() => setDialog(null)} onDone={() => { setDialog(null); setChosen("list"); }} />}
      {dialog?.kind === "add" && (
        <Dialog open onOpenChange={(o) => !o && setDialog(null)}>
          <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl"><DialogTitle>Додај фирма</DialogTitle><DialogDescription className="sr-only">Рачен внес на можен клиент</DialogDescription>
            <ProspectForm onCancel={() => setDialog(null)} onDone={() => { setDialog(null); setChosen("list"); }} onOpen={(id) => { setDialog(null); onOpen(id); }} /></DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** Од каде доаѓаат купувачите: се гледа дури кога некому сте му се јавиле. */
function SourceTable() {
  const { data } = trpc.prospects.sourceReport.useQuery();
  if (!data?.some((r) => r.worked || r.clients)) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Што донесе пребарувањето</CardTitle></CardHeader>
      <CardContent>
        <PlainTable>
          <thead><tr className="border-b text-left text-[13px] text-muted-foreground"><th className="py-2 font-medium">Од каде</th><th className="py-2 text-right font-medium">Најдени</th><th className="py-2 text-right font-medium">Со јавување</th><th className="py-2 text-right font-medium">Станаа клиенти</th><th className="py-2 text-right font-medium">Фактурирано без ДДВ</th></tr></thead>
          <tbody className="divide-y">
            {data.map((r) => <tr key={r.kind}><td className="py-2">{kindMany(r.kind)}</td><td className="py-2 text-right tabular-nums">{r.found.toLocaleString("mk-MK")}</td><td className="py-2 text-right tabular-nums">{r.worked.toLocaleString("mk-MK")}</td><td className="py-2 text-right tabular-nums">{r.clients.toLocaleString("mk-MK")}</td><td className="py-2 text-right tabular-nums">{r.clients ? money(r.invoiced) : "—"}</td></tr>)}
          </tbody>
        </PlainTable>
      </CardContent>
    </Card>
  );
}
