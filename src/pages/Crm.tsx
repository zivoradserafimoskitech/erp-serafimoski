import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/layout/PageHeader";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import StatStrip from "@/components/StatStrip";
import { toast } from "sonner";
import { cn, todayIso } from "@/lib/utils";
import { fmtQty } from "@/lib/format";
import { useRole } from "@/lib/use-role";
import { day, money, STAGE_LINE, StageBadge } from "@/components/crm/shared";
import { Columns3, List, MoreVertical, Paperclip, Plus, Search, X } from "lucide-react";
import { DEAL_STAGE_LABEL, DEAL_STAGES, daysBetween, isOpenStage, OPEN_STAGES, type DealStage } from "@contracts/crm";
import DealDialog from "./crm/DealDialog";
import LostDialog from "./crm/LostDialog";
import { byUrgency, quoteChangedText, type Deal } from "./crm/deal";

const HELP_KEY = "prodazba-pomos-procitana";
const VIEW_KEY = "prodazba-prikaz";
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* приватен прозорец */ } };
const recall = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };

const HELP = [
  ["Запиши го барањето", "Штом некој праша за нешто, внеси кој е, што бара и за колку отприлика."],
  ["Направи и прати понуда", "Понудата се прави од картичката. Кога ќе ја пратиш, картичката сама минува во „Понуда пратена“."],
  ["Јави се", "Ако нема одговор по неколку дена, програмата ти става задача да се јавиш."],
  ["Затвори ја", "Повлечи ја картичката во „Добиена“ или „Изгубена“. Со причината после се гледа зошто губиме."],
];

/** Потенцијални продажби: секое барање е картичка што се влече од првиот разговор до добиена или изгубена. */
export default function Crm() {
  const utils = trpc.useUtils();
  const navigate = useNavigate();
  const { can, sees } = useRole();
  const [params, setParams] = useSearchParams();
  const [view, setViewState] = useState<"board" | "list">(() => (recall(VIEW_KEY) === "list" ? "list" : "board"));
  const setView = (v: "board" | "list") => { setViewState(v); remember(VIEW_KEY, v); };
  const [withClosed, setWithClosed] = useState(false);
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState("");
  const [help, setHelp] = useState(() => recall(HELP_KEY) !== "1");
  const [lostFor, setLostFor] = useState<{ id: number; title: string } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<DealStage | null>(null);
  /** картички што штотуку се преместени: стојат во новата колона додека серверот не одговори */
  const [moving, setMoving] = useState<Record<number, DealStage>>({});

  const today = todayIso();
  const year = { from: `${today.slice(0, 4)}-01-01`, to: today };
  const { data, isLoading, error, refetch } = trpc.crm.oppList.useQuery({ includeClosed: view === "list" && withClosed }, { placeholderData: (prev) => prev });
  const { data: report } = trpc.crm.crmReport.useQuery(year);
  const { data: tasks } = trpc.crm.myTasksList.useQuery();
  const canMove = can("crm.dealMove");

  // прозорецот се води од адресата: ?deal=ID отвора картичка, ?new=1&customerId=…&contactId=… нова
  const n = (k: string) => Number(params.get(k)) || null;
  const openId = n("deal");
  const isNew = params.get("new") === "1";
  const openNew = () => setParams({ new: "1" });
  const closeDialog = () => setParams({}, { replace: true });

  const deals = useMemo(() => (data ?? []).map((d) => (moving[d.id] ? { ...d, stage: moving[d.id] as string } : d)).sort(byUrgency), [data, moving]);
  const owners = useMemo(() => [...new Set((data ?? []).map((d) => d.owner).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, "mk")), [data]);
  const shown = useMemo(() => {
    const s = search.trim().toLowerCase();
    return deals.filter((d) => (!owner || d.owner === owner) && (!s || [d.title, d.customer, d.contact, d.products, d.quoteNumber].join(" ").toLowerCase().includes(s)));
  }, [deals, search, owner]);
  const open = shown.filter((d) => isOpenStage(d.stage));
  const sum = (list: Deal[]) => list.reduce((s, d) => s + (d.valueMkd ?? 0), 0);
  const expected = open.reduce((s, d) => s + ((d.valueMkd ?? 0) * d.probability) / 100, 0);
  const noRate = open.filter((d) => d.valueMkd === null).length;
  const closed = report?.deals;
  const filtered = !!(search.trim() || owner);

  const move = trpc.crm.dealMove.useMutation();
  const moveTo = async (d: Deal, stage: DealStage) => {
    if (d.stage === stage) return;
    if (stage === "lost") { setLostFor(d); return; }
    setMoving((m) => ({ ...m, [d.id]: stage }));
    try {
      const r = await move.mutateAsync({ id: d.id, stage });
      const title = stage === "won" ? `Добиена: ${d.title}` : `${d.title}: ${DEAL_STAGE_LABEL[stage]}`;
      toast.success(title, { description: quoteChangedText(r.quote), action: stage === "won" ? { label: "Следен чекор", onClick: () => navigate(`/crm?deal=${d.id}`) } : undefined });
      utils.quotation.invalidate();
    } catch (e) { toast.error((e as Error).message); }
    await utils.crm.oppList.invalidate().catch(() => {});
    setMoving(({ [d.id]: _, ...rest }) => rest);
    utils.crm.invalidate();
  };
  const dropZone = (stage: DealStage) => ({
    onDragOver: (e: React.DragEvent) => { if (drag === null) return; e.preventDefault(); if (over !== stage) setOver(stage); },
    onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((s) => (s === stage ? null : s)); },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      const d = deals.find((x) => x.id === drag);
      setDrag(null); setOver(null);
      if (d) moveTo(d, stage);
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Потенцијални продажби"
        description="Секое барање од клиент е картичка: од првиот разговор, преку понуда, до добиена или изгубена продажба."
        actions={<>
          {!help && <Button variant="ghost" onClick={() => setHelp(true)}>Како работи</Button>}
          {can("crm.oppSave") && <Button onClick={openNew}><Plus className="h-4 w-4 mr-1.5" />Нова потенцијална продажба</Button>}
        </>}
      />

      {help && (
        <Card>
          <CardContent className="relative pr-12">
            <Button variant="ghost" size="icon-sm" className="absolute right-2.5 top-2.5" aria-label="Затвори го објаснувањето" onClick={() => { setHelp(false); remember(HELP_KEY, "1"); }}><X className="size-4" /></Button>
            <ol className="grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
              {HELP.map(([title, text], i) => (
                <li key={title} className="text-sm"><p className="font-semibold">{i + 1}. {title}</p><p className="mt-0.5 text-muted-foreground">{text}</p></li>
              ))}
            </ol>
          </CardContent>
        </Card>
      )}

      <StatStrip items={[
        { label: "Отворени", loading: !data, value: fmtQty(sum(open), 0), unit: "ден", hint: `${open.length} ${open.length === 1 ? "потенцијална продажба" : "потенцијални продажби"}${noRate ? `, ${noRate} без внесен курс` : ""}` },
        { label: "Од нив се очекува", loading: !data, value: fmtQty(expected, 0), unit: "ден", hint: "износ × веројатност на секоја картичка" },
        { label: "Добиени оваа година", loading: !report, value: closed?.won ?? 0, unit: `од ${(closed?.won ?? 0) + (closed?.lost ?? 0)} затворени`, hint: closed?.winRate == null ? undefined : `${Math.round(closed.winRate * 100)}% · ${money(closed.wonValue)}` },
        { label: "Задачи за денес", loading: !tasks, value: (tasks?.counts.today ?? 0) + (tasks?.counts.overdue ?? 0), to: "/zadaci", tone: tasks?.counts.overdue ? "bad" : undefined, hint: tasks?.counts.overdue ? `${tasks.counts.overdue} со поминат рок` : undefined },
      ]} />

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border bg-card p-0.5" role="group" aria-label="Приказ">
          {([["board", "Табла", Columns3], ["list", "Листа", List]] as const).map(([k, label, Icon]) => (
            <Button key={k} size="sm" variant={view === k ? "secondary" : "ghost"} aria-pressed={view === k} onClick={() => setView(k)}><Icon className="size-4 mr-1.5" />{label}</Button>
          ))}
        </div>
        <div className="relative min-w-[13rem] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input className="pl-9" aria-label="Пребарај потенцијални продажби" placeholder="Што бара, клиент, контакт лице, број на понуда..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {owners.length > 0 && (
          <Select value={owner || "all"} onValueChange={(v) => setOwner(v === "all" ? "" : v)}>
            <SelectTrigger className="w-44" aria-label="Продавач"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Сите продавачи</SelectItem>{owners.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {view === "list" && <label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={withClosed} onChange={(e) => setWithClosed(e.target.checked)} />Прикажи и затворени</label>}
      </div>

      {error ? <Card><ErrorState message={error.message} onRetry={() => refetch()} /></Card> : isLoading ? <LoadingBlock /> : !deals.length ? (
        <Card><EmptyState title="Нема отворени потенцијални продажби" description="Кога некој ќе праша за цена или за производ, запиши го тука. Од картичката подоцна се прави понудата."
          action={can("crm.oppSave") ? <Button onClick={openNew}><Plus className="h-4 w-4 mr-1.5" />Нова потенцијална продажба</Button> : undefined} /></Card>
      ) : view === "list" ? (
        <Card><CardContent className="p-0">{shown.length ? <DealList rows={shown} today={today} /> : <EmptyState title="Нема картичка што одговара" />}</CardContent></Card>
      ) : (
        <div className="space-y-3">
          {/* на телефон колоните се лизгаат настрана, една по една */}
          <div className="grid grid-cols-1 gap-3 max-md:flex max-md:snap-x max-md:snap-mandatory max-md:overflow-x-auto max-md:pb-2 md:grid-cols-2 xl:grid-cols-4">
            {OPEN_STAGES.map((st) => {
              const list = shown.filter((d) => d.stage === st);
              return (
                <section key={st} aria-label={DEAL_STAGE_LABEL[st]} {...dropZone(st)}
                  className={cn("min-h-[9rem] min-w-0 space-y-2 overflow-hidden rounded-lg border bg-gray-100/60 p-2 pt-0 transition-shadow max-md:w-[84%] max-md:shrink-0 max-md:snap-start", over === st && "ring-2 ring-primary")}>
                  <div className={cn("-mx-2 h-1", STAGE_LINE[st])} />
                  <div className="flex items-baseline justify-between gap-2 px-1 pt-1">
                    <h2 className="text-sm font-semibold">{DEAL_STAGE_LABEL[st]} <span className="font-normal text-gray-500">{list.length}</span></h2>
                    <span className="whitespace-nowrap text-[13px] tabular-nums text-gray-500">{money(sum(list))}</span>
                  </div>
                  {list.map((d) => (
                    <DealCard key={d.id} d={d} today={today} dragging={drag === d.id} canMove={canMove} pending={!!moving[d.id]}
                      onDragStart={() => setDrag(d.id)} onDragEnd={() => { setDrag(null); setOver(null); }} onOpen={() => setParams({ deal: String(d.id) })} onMove={(to) => moveTo(d, to)} />
                  ))}
                  {!list.length && <p className="px-2 py-6 text-center text-[13px] text-gray-500">{filtered ? "Нема картичка што одговара" : canMove ? <><span className="md:hidden">Празно</span><span className="max-md:hidden">Повлечи картичка тука</span></> : "Празно"}</p>}
                </section>
              );
            })}
          </div>
          {/* секогаш на дофат: кај долга табла стојат на дното од екранот */}
          {canMove && (
            <div className="sticky -bottom-4 z-10 hidden gap-3 bg-background py-3 md:grid md:grid-cols-2 lg:-bottom-8">
              {(["won", "lost"] as const).map((st) => (
                <div key={st} {...dropZone(st)}
                  className={cn("flex items-center justify-center gap-2 rounded-lg border-2 border-dashed px-3 py-3 text-sm transition-colors", drag === null ? "text-gray-500" : "text-foreground", over === st && (st === "won" ? "border-emerald-500 bg-emerald-50" : "border-red-400 bg-red-50"))}>
                  <span className={cn("size-2 rounded-full", STAGE_LINE[st])} />
                  {st === "won" ? "Повлечи тука ако е добиена" : "Повлечи тука ако е изгубена"}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {sees("/izvestai") && <p className="text-sm text-muted-foreground">Зошто губиме, успешност по продавач и колку време трае една продажба: <Link className="text-primary hover:underline" to="/izvestai?view=crm&r=crm-report">извештај за продажбата</Link></p>}

      {(openId || isNew) && <DealDialog key={openId ?? "new"} id={openId} preset={{ customerId: n("customerId"), contactId: n("contactId") }} onClose={closeDialog} />}
      {lostFor && <LostDialog deal={lostFor} onClose={() => setLostFor(null)} onDone={() => setLostFor(null)} />}
    </div>
  );
}

/** Колку време чека пратената понуда. */
function waiting(d: Deal, today: string) {
  if (d.stage !== "quoted" || !d.quoteSentAt) return null;
  const days = Math.max(0, daysBetween(new Date(d.quoteSentAt).toLocaleDateString("sv-SE"), today));
  return days === 0 ? "пратена денес" : `чека ${days} ${days === 1 ? "ден" : "дена"}`;
}

function DealCard({ d, today, dragging, pending, canMove, onDragStart, onDragEnd, onOpen, onMove }: {
  d: Deal; today: string; dragging: boolean; pending: boolean; canMove: boolean; onDragStart: () => void; onDragEnd: () => void; onOpen: () => void; onMove: (to: DealStage) => void;
}) {
  const late = !!d.expectedClose && d.expectedClose < today;
  const taskLate = !!d.nextTask?.dueDate && d.nextTask.dueDate < today;
  const wait = waiting(d, today);
  return (
    <article draggable={canMove && !pending} onClick={onOpen}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", d.title); onDragStart(); }} onDragEnd={onDragEnd}
      className={cn("relative rounded-md border bg-white px-3 py-2.5 shadow-xs transition-colors hover:border-primary/60", canMove ? "cursor-grab active:cursor-grabbing" : "cursor-pointer", (dragging || pending) && "opacity-60")}>
      <h3 className={cn("text-sm font-medium leading-snug", canMove && "pr-6")}>
        <Link to={`/crm?deal=${d.id}`} draggable={false} className="line-clamp-2 hover:text-primary" onClick={(e) => e.stopPropagation()}>{d.title}</Link>
      </h3>
      {canMove && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="absolute right-1 top-1 text-gray-400 hover:text-foreground" aria-label={`Премести: ${d.title}`} title="Премести во друга фаза" onClick={(e) => e.stopPropagation()}><MoreVertical className="size-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuLabel>Премести во</DropdownMenuLabel>
            {DEAL_STAGES.filter((s) => s !== d.stage).map((s) => <DropdownMenuItem key={s} onSelect={() => onMove(s)}><span className={cn("size-2 rounded-full", STAGE_LINE[s])} />{DEAL_STAGE_LABEL[s]}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <p className="mt-0.5 truncate text-[13px] text-gray-500">{d.customer ?? "без клиент"}{d.contact ? ` · ${d.contact}` : ""}</p>
      <p className="mt-1.5 flex items-baseline justify-between gap-2 text-[13px]">
        <span className="whitespace-nowrap font-semibold tabular-nums">{d.value ? money(d.value, d.currency) : "без износ"}</span>
        {d.expectedClose && <span className={cn("whitespace-nowrap", late ? "font-semibold text-red-600" : "text-gray-500")}>одлука до {day(d.expectedClose)}</span>}
      </p>
      {(d.quoteNumber || d.files > 0) && (
        <p className="mt-0.5 flex items-center justify-between gap-2 text-[13px] text-gray-500">
          <span>{d.quoteNumber ? <>понуда {d.quoteNumber}{wait ? <>, <b className="font-medium text-foreground">{wait}</b></> : null}</> : null}</span>
          {d.files > 0 && <span className="inline-flex shrink-0 items-center gap-0.5" title="Прикачени датотеки"><Paperclip className="size-3" />{d.files}</span>}
        </p>
      )}
      <div className="mt-1.5 border-t pt-1.5 text-[13px]">
        {d.nextTask ? (
          <p className="line-clamp-2" title={d.nextTask.subject}>
            {d.nextTask.dueDate && <b className={cn("font-semibold", taskLate && "text-red-600")}>{d.nextTask.dueDate === today ? "Денес" : day(d.nextTask.dueDate)}: </b>}{d.nextTask.subject}
          </p>
        ) : <p className="text-gray-500">Нема договорен следен чекор</p>}
      </div>
      {d.owner && <p className="mt-0.5 text-xs text-gray-500">{d.owner}</p>}
    </article>
  );
}

function DealList({ rows, today }: { rows: Deal[]; today: string }) {
  const navigate = useNavigate();
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Што бара</TableHead><TableHead>Клиент</TableHead><TableHead>Фаза</TableHead><TableHead className="text-right">Износ</TableHead><TableHead className="text-right">Веројатност</TableHead><TableHead>Рок за одлука</TableHead><TableHead>Следен чекор</TableHead><TableHead>Продавач</TableHead></TableRow></TableHeader>
      <TableBody>
        {rows.map((d) => {
          const isOpen = isOpenStage(d.stage);
          return (
            <TableRow key={d.id} className={cn("cursor-pointer", !isOpen && "text-muted-foreground")} onClick={() => navigate(`/crm?deal=${d.id}`)}>
              <TableCell className="min-w-[12rem] whitespace-normal"><Link to={`/crm?deal=${d.id}`} className="font-medium hover:text-primary" onClick={(e) => e.stopPropagation()}>{d.title}</Link></TableCell>
              <TableCell className="max-w-[15rem] truncate">{d.customerId ? <Link to={`/klienti/${d.customerId}`} className="hover:text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{d.customer}</Link> : d.customer ?? "—"}</TableCell>
              <TableCell><StageBadge stage={d.stage} />{d.quoteNumber && <p className="mt-0.5 text-xs text-muted-foreground">{d.quoteNumber}</p>}</TableCell>
              <TableCell className="text-right tabular-nums">{d.value ? money(d.value, d.currency) : "—"}</TableCell>
              <TableCell className="text-right tabular-nums">{isOpen ? `${d.probability}%` : "—"}</TableCell>
              <TableCell className={cn(isOpen && d.expectedClose && d.expectedClose < today && "font-semibold text-red-600")}>{day(d.expectedClose) || "—"}</TableCell>
              <TableCell className="min-w-[13rem] whitespace-normal">{d.nextTask ? <span className="line-clamp-2">{d.nextTask.dueDate && <span className={cn("font-medium", d.nextTask.dueDate < today && "text-red-600")}>{d.nextTask.dueDate === today ? "Денес" : day(d.nextTask.dueDate)}: </span>}{d.nextTask.subject}</span> : "—"}</TableCell>
              <TableCell>{d.owner ?? "—"}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
