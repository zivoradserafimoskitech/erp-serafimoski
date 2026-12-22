import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Check, RefreshCw } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import { DEAL_STAGES } from "@/lib/deal-stages";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import PageHeader from "@/components/layout/PageHeader";
import StatStrip from "@/components/StatStrip";
import MyTasksWidget from "@/components/crm/MyTasksWidget";

const money = (v: unknown) => Number(v ?? 0).toLocaleString("mk-MK", { maximumFractionDigits: 0 });
const den = (v: unknown) => `${money(v)} ден`;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const MONTHS = ["јануари", "февруари", "март", "април", "мај", "јуни", "јули", "август", "септември", "октомври", "ноември", "декември"];

export default function Dashboard() {
  // Таблата се освежува сама на 30 секунди (и веднаш по секое зачувување во апликацијата)
  const { data: stats, dataUpdatedAt, isFetching, refetch } = trpc.dashboard.stats.useQuery(undefined, { refetchInterval: 30_000 });
  const { data: parsedDocs, refetch: refetchParsed } = trpc.ocr.parsedDocumentList.useQuery({ documentType: "receipt" }, { refetchInterval: 30_000 });
  const { data: deals, refetch: refetchDeals } = trpc.ops.dealList.useQuery({ includeClosed: false }, { refetchInterval: 60_000 });
  const now = new Date();
  const { data: profit } = trpc.ops.profitabilityReport.useQuery({ from: `${now.getFullYear()}-01-01`, to: ymd(now) }, { refetchInterval: 60_000 });
  const { data: vat } = trpc.finance.vatBooks.useQuery({ from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(now) }, { refetchInterval: 60_000 });
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 5000); return () => clearInterval(t); }, []);
  const ago = dataUpdatedAt ? Math.max(0, Math.round((Date.now() - dataUpdatedAt) / 1000)) : null;

  const k = stats?.kpi;
  const pendingParsed = parsedDocs?.filter((d: any) => d.status === "parsed").length ?? 0;
  const pt = profit?.totals;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Контролна табла"
        description="Каде стојат нарачките и парите и што бара внимание. Секоја бројка води до својата листа."
        actions={
          <Button variant="outline" size="sm" className="font-normal text-muted-foreground" title="Освежи сега" onClick={() => { refetch(); refetchParsed(); refetchDeals(); }}>
            <RefreshCw className={cn("size-3.5", isFetching && "animate-spin text-primary")} />
            {isFetching ? "Се освежува..." : ago === null ? "Освежи" : ago < 5 ? "Освежено сега" : `Освежено пред ${ago < 60 ? `${ago} сек` : `${Math.round(ago / 60)} мин`}`}
          </Button>
        }
      />

      <StatStrip items={[
        { label: "Нарачки во тек", value: k?.ordersOpen ?? 0, to: "/tek", hint: `неиспорачани и неоткажани · вкупно ${k?.ordersTotal ?? 0} нарачки` },
        { label: "Налози во производство", value: k?.woActive ?? 0, to: "/proizvodstvo", hint: `${k?.woInProgress ?? 0} во тек · ${k?.woPending ?? 0} чекаат` },
        { label: "Понуди што чекаат одговор", value: stats?.quotes.pending ?? 0, to: "/ponudi", hint: `во нацрт или испратени · вкупно ${stats?.quotes.total ?? 0} понуди` },
        { label: "Активни клиенти", value: stats?.customers.active ?? 0, to: "/klienti", hint: `од вкупно ${stats?.customers.total ?? 0} внесени клиенти` },
      ]} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <StageCard deals={deals} />
        <AttentionCard
          ready={!!stats}
          items={[
            { count: stats?.storage.lowStock ?? 0, label: "Материјали под минимум", ok: "Залихите се над поставениот минимум", to: "/sklad", tone: "bad",
              hint: "под поставениот минимум; провери ги потребите во Набавка" },
            { count: k?.qualityOpen ?? 0, label: "Отворени неусогласености", ok: "Нема отворени неусогласености", to: "/kvalitet", tone: "bad",
              hint: "грешки, рекламации и проблеми со добавувачи што не се затворени" },
            { count: stats?.orders.inProductionNoWo ?? 0, label: "Нарачки без работен налог", ok: "Секоја нарачка во производство има налог", to: "/tek", tone: "warn",
              hint: "се „во производство“, а немаат отворен работен налог" },
            { count: stats?.production.onHold ?? 0, label: "Паузирани работни налози", ok: "Нема паузирани налози", to: "/proizvodstvo", tone: "warn",
              hint: "запрени и чекаат да продолжат" },
            { count: pendingParsed, label: "Скенирани приемници за преглед", ok: "Нема скенирани приемници за преглед", to: "/priemnici", tone: "warn",
              hint: "прочитани од PDF, уште не се потврдени" },
            { count: stats?.storage.noMinStock ?? 0, label: "Материјали без поставен минимум", to: "/sklad",
              hint: "за нив нема предупредување кога се при крај" },
          ]}
        />
      </div>

      <MyTasksWidget limit={5} />

      <Card>
        <CardHeader><CardTitle>Пари</CardTitle></CardHeader>
        <CardContent className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          <Balance
            receivables={Number(k?.receivables ?? 0)}
            payables={Number(k?.payables ?? 0)}
            receivablesHint={`${k?.receivablesCount ?? 0} отворени излезни фактури, по уплатите (банка + благајна)${(k as any)?.manualReceivables ? ` · вклучени ${den((k as any).manualReceivables)} од рачни налози` : ""}`}
            payablesHint={`${k?.payablesCount ?? 0} отворени влезни фактури, по плаќањата${(k as any)?.manualPayables ? ` · вклучени ${den((k as any).manualPayables)} од рачни налози` : ""}`}
          />
          <StatStrip
            className="self-start rounded-md shadow-none max-sm:grid-cols-1 xl:grid-cols-2"
            items={[
              { label: `Фактурирано ${k?.year ?? ""}`, value: money(k?.invoicedYear), unit: "ден", to: "/smetkovodstvo",
                hint: `без ДДВ, од ${k?.invoicedYearCount ?? 0} издадени фактури (минус книжни одобренија)${k?.invoicedNoRate ? ` · ${k.invoicedNoRate} без курс не се бројат` : ""}` },
              { label: `Добивка по нарачки ${k?.year ?? ""}`, value: pt?.counted ? money(pt.profit) : "—", unit: pt?.counted ? "ден" : undefined, to: "/finansii?tab=profit",
                tone: !pt?.counted ? undefined : pt.profit >= 0 ? "good" : "bad",
                hint: pt?.counted
                  ? `приход ${den(pt.revenue)} − трошок ${den(pt.actualCost)}${pt.revenue ? ` · маржа ${Math.round((pt.profit / pt.revenue) * 100)}%` : ""} · ${pt.counted} нарачки`
                  : "нема нарачка со познат приход и трошок" },
              { label: `ДДВ за ${MONTHS[now.getMonth()]}`, value: vat ? money(Math.abs(vat.summary.payable)) : "—", unit: vat ? "ден" : undefined, to: "/finansii?tab=vat",
                hint: vat ? `${vat.summary.payable > 0 ? "за плаќање" : vat.summary.payable < 0 ? "за поврат" : "нула"} · излезен ${den(vat.summary.outVat)} − влезен ${den(vat.summary.inVat)}` : undefined },
              { label: "Вредност на залихата", value: money(stats?.storage.inventoryValue), unit: "ден", to: "/sklad",
                hint: `количина × просечна набавна цена · ${stats?.storage.totalMaterials ?? 0} материјали` },
            ]}
          />
        </CardContent>
      </Card>

      {/* Состојба по оддели: секој ред води до листата */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <StatusCard title="Нарачки по статус" footer={`${stats?.orders.cancelled ?? 0} откажани не се прикажани`} rows={[
          { label: "На чекање", value: stats?.orders.pending ?? 0, to: "/tek" },
          { label: "Потврдени", value: stats?.orders.confirmed ?? 0, to: "/tek" },
          { label: "Во производство", value: stats?.orders.inProduction ?? 0, to: "/tek" },
          { label: "Готови за испорака", value: stats?.orders.ready ?? 0, to: "/tek" },
          { label: "Испорачани", value: stats?.orders.delivered ?? 0, to: "/tek" },
        ]} />
        <StatusCard title="Работни налози" footer="статус на секој работен налог" rows={[
          { label: "Чекаат почеток", value: stats?.production.pending ?? 0, to: "/proizvodstvo" },
          { label: "Во тек", value: stats?.production.inProgress ?? 0, to: "/proizvodstvo" },
          { label: "Паузирани", value: stats?.production.onHold ?? 0, to: "/proizvodstvo" },
          { label: "Завршени (вкупно)", value: stats?.production.completed ?? 0, to: "/proizvodstvo" },
        ]} />
        <StatusCard title="Набавка" footer="нарачки кон добавувачи и приемници" rows={[
          { label: "Нарачки неиспратени до добавувач", value: stats?.procurement.draft ?? 0, to: "/nabavka" },
          { label: "Испратени, чекаме стока", value: stats?.procurement.sent ?? 0, to: "/nabavka" },
          { label: "Делумно примени", value: stats?.procurement.partial ?? 0, to: "/nabavka" },
          { label: "Приемници во нацрт (непотврдени)", value: stats?.procurement.receiptsDraft ?? 0, to: "/priemnici" },
        ]} />
      </div>
    </div>
  );
}

type DealRow = { dealKey: string; quoteNumber: string; customer: string | null; currentStage: string | null };

/** Колку нарачки стојат на секој чекор; секој ред ја отвора таа листа во „Тек на нарачки“. */
function StageCard({ deals }: { deals: DealRow[] | undefined }) {
  const rows = DEAL_STAGES.map((s) => ({ ...s, deals: (deals ?? []).filter((d) => d.currentStage === s.key) }));
  const max = Math.max(1, ...rows.map((r) => r.deals.length));
  const total = rows.reduce((n, r) => n + r.deals.length, 0);
  const top = total ? rows.filter((r) => r.deals.length === max) : [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Каде се нарачките</CardTitle>
        <CardDescription>
          {!deals ? "Се вчитува…"
            : !total ? "Нема понуди и нарачки во тек."
            : <>{total} {total === 1 ? "понуда или нарачка" : "понуди и нарачки"} во тек. Најмногу чекаат на: <b className="font-semibold text-foreground">{top.map((r) => r.label).join(", ")}</b> ({max}).</>}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul>
          {rows.map((r) => (
            <li key={r.key}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Link to={`/tek?stage=${r.key}`} className="-mx-2 grid h-9 grid-cols-[6.5rem_minmax(0,1fr)] items-stretch gap-3 rounded-md px-2 hover:bg-gray-50">
                    <span className="self-center text-sm text-gray-600">{r.label}</span>
                    <span className="flex items-center gap-2 border-l border-gray-300">
                      <span
                        className={cn("h-5 shrink-0 rounded-r", r.deals.length ? "bg-primary" : "w-0")}
                        style={r.deals.length ? { width: `calc((100% - 2.5rem) * ${r.deals.length / max})` } : undefined}
                      />
                      <span className={cn("text-sm", r.deals.length ? "font-semibold" : "text-gray-400")}>{r.deals.length}</span>
                    </span>
                  </Link>
                </TooltipTrigger>
                {r.deals.length ? (
                  <TooltipContent side="right" align="center" className="max-w-xs text-left">
                    {r.deals.slice(0, 5).map((d) => (
                      <p key={d.dealKey} className="truncate leading-5"><span className="font-mono">{d.quoteNumber}</span>{d.customer ? ` · ${d.customer}` : ""}</p>
                    ))}
                    {r.deals.length > 5 ? <p className="leading-5 opacity-70">и уште {r.deals.length - 5}</p> : null}
                  </TooltipContent>
                ) : null}
              </Tooltip>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

type Attention = { count: number; label: string; hint: string; to: string; ok?: string; tone?: "warn" | "bad" };

/** Прво она што бара постапка, па деловите што се во ред. */
function AttentionCard({ items, ready }: { items: Attention[]; ready: boolean }) {
  const open = items.filter((i) => i.count > 0);
  const ok = items.filter((i) => i.count === 0 && i.ok);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Бара внимание</CardTitle>
        {!ready ? <CardDescription>Се вчитува…</CardDescription> : !open.length ? <CardDescription>Ништо не чека на постапка.</CardDescription> : null}
      </CardHeader>
      {ready ? (
        <CardContent>
          <ul className="divide-y border-t">
            {open.map((i) => (
              <li key={i.label}>
                <Link to={i.to} className="group -mx-2 flex items-start gap-3 rounded-md px-2 py-2.5 hover:bg-gray-50">
                  <span className={cn("w-8 shrink-0 text-xl font-semibold leading-6", i.tone === "bad" ? "text-red-600" : i.tone === "warn" ? "text-amber-700" : "text-gray-600")}>{i.count}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium leading-6">{i.label}</span>
                    <span className="block text-xs leading-snug text-muted-foreground">{i.hint}</span>
                  </span>
                  <ArrowRight className="mt-1 size-4 shrink-0 text-gray-300 transition-colors group-hover:text-primary" strokeWidth={1.75} />
                </Link>
              </li>
            ))}
            {ok.map((i) => (
              <li key={i.label} className="flex items-center gap-3 py-2 text-sm text-muted-foreground">
                <span className="w-8 shrink-0"><Check className="size-4 text-emerald-600" /></span>
                <span>{i.ok}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      ) : null}
    </Card>
  );
}

/** Што треба да дојде наспроти што треба да се плати, на иста скала. */
function Balance({ receivables, payables, receivablesHint, payablesHint }: { receivables: number; payables: number; receivablesHint: string; payablesHint: string }) {
  const max = Math.max(receivables, payables, 1);
  const diff = receivables - payables;
  const rows = [
    { label: "Ненаплатено од купувачи", value: receivables, hint: receivablesHint, to: "/smetkovodstvo", cls: "bg-primary" },
    { label: "Неплатено кон добавувачи", value: payables, hint: payablesHint, to: "/vlezni-fakturi", cls: "bg-orange-500" },
  ];
  return (
    <div className="space-y-4">
      {rows.map((r) => (
        <Link key={r.to} to={r.to} className="-mx-2 -my-1.5 block rounded-md px-2 py-1.5 hover:bg-gray-50">
          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm text-gray-600">{r.label}</span>
            <span className="text-[22px] font-semibold leading-tight tracking-[-0.01em]">{money(r.value)} <span className="text-sm font-medium tracking-normal text-muted-foreground">ден</span></span>
          </span>
          <span className="mt-1.5 block border-l border-gray-300">
            <span className={cn("block h-3 rounded-r", r.cls)} style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="mt-1.5 block text-xs leading-snug text-muted-foreground">{r.hint}</span>
        </Link>
      ))}
      <p className="border-t pt-3 text-sm text-muted-foreground">
        {diff === 0 ? "Побарувањата и обврските се изедначени." : (
          <>Разлика: <b className="font-semibold text-foreground">{den(Math.abs(diff))}</b> {diff > 0 ? "повеќе треба да добиеме отколку да платиме" : "повеќе треба да платиме отколку да добиеме"}.</>
        )}
      </p>
    </div>
  );
}

function StatusCard({ title, rows, footer }: { title: string; rows: { label: string; value: number; to: string }[]; footer?: string }) {
  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="flex flex-1 flex-col">
        <ul className="divide-y">
          {rows.map((r) => (
            <li key={r.label}>
              <Link to={r.to} className="-mx-2 flex items-center gap-3 rounded-md px-2 py-2 text-sm hover:bg-gray-50">
                <span className="flex-1 text-gray-600">{r.label}</span>
                <span className={r.value ? "font-semibold" : "text-gray-400"}>{r.value}</span>
              </Link>
            </li>
          ))}
        </ul>
        {footer ? <p className="mt-auto pt-3 text-xs text-muted-foreground">{footer}</p> : null}
      </CardContent>
    </Card>
  );
}
