import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateInput } from "@/components/ui/date-input";
import { PlainTable } from "@/components/ui/plain-table";
import { toast } from "sonner";
import { downloadTableXlsx } from "@/lib/xlsx";
import { fmtQty } from "@/lib/format";
import PageHeader from "@/components/layout/PageHeader";
import LinkGrid from "@/components/LinkGrid";
import StatStrip from "@/components/StatStrip";
import LoadingBlock from "@/components/layout/LoadingBlock";
import EmptyState from "@/components/layout/EmptyState";
import {
  BarChart3, Users, Package, Cog, CalendarRange, Target, Download, Search, Landmark, Receipt, TrendingUp,
  Scale, BookOpen, Warehouse, Factory, ShoppingBag, Tags, ArrowLeft, Handshake,
} from "lucide-react";

const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "—" : Math.round(n).toLocaleString("mk-MK"));
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Math.round(n * 100)}%`);
const MONTHS = ["Јан", "Феб", "Мар", "Апр", "Мај", "Јун", "Јул", "Авг", "Сеп", "Окт", "Ное", "Дек"];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const change = (cur: number, prev: number) => (prev ? (cur - prev) / Math.abs(prev) : null);

type ReportDef = {
  id: string;
  category: "sales" | "finance" | "ops";
  title: string;
  description: string;
  view?: string;
  href?: string;
  icon: typeof BarChart3;
};

const CATALOG: ReportDef[] = [
  { id: "profit-customer", category: "sales", title: "Добивка по купувач", description: "Приход, трошок и маржа по клиент", view: "customer", icon: Users },
  { id: "profit-product", category: "sales", title: "Добивка по производ", description: "Маржа по производ / ставка", view: "product", icon: Package },
  { id: "profit-order", category: "sales", title: "Добивка по нарачка", description: "План и остварено по нарачка", href: "/finansii?tab=profit", icon: TrendingUp },
  { id: "sales-yoy", category: "sales", title: "Година спрема година", description: "Промет и тренд по месеци", view: "yoy", icon: CalendarRange },
  { id: "sales-budget", category: "sales", title: "Буџет и остварување", description: "План и отстапувања", view: "budget", icon: Target },
  { id: "crm-report", category: "sales", title: "Добиени и изгубени продажби", description: "Отворени по фаза, успешност по продавач, зошто губиме", view: "crm", icon: Handshake },
  { id: "deal-flow", category: "sales", title: "Тек на нарачки", description: "Од понуда до наплата", href: "/tek", icon: TrendingUp },
  { id: "sales-summary", category: "sales", title: "Продажба по купувач / продавач", description: "Фактуриран промет и нарачки по продавач", view: "salesSummary", icon: ShoppingBag },
  { id: "price-lists", category: "sales", title: "Ценовници", description: "Попусти и цени по клиент", href: "/cenovnici", icon: Tags },

  { id: "vat", category: "finance", title: "ДДВ (КИФ / КУФ)", description: "Книги и рекапитулација", href: "/finansii?tab=vat", icon: Receipt },
  { id: "statements", category: "finance", title: "Биланси", description: "Биланс на состојба / успех", href: "/finansii?tab=statements", icon: BookOpen },
  { id: "trial", category: "finance", title: "Бруто биланс", description: "Салда по конта", href: "/finansii?tab=trial", icon: Scale },
  { id: "journal", category: "finance", title: "Главна книга / налози", description: "Книжења", href: "/finansii?tab=journal", icon: Landmark },
  { id: "accountant", category: "finance", title: "Пакет за сметководител", description: "Излезни/влезни, ДДВ, налози за период", href: "/smetkovodstvo", icon: Receipt },
  { id: "machine", category: "ops", title: "Добивка по машина", description: "Искористеност и маржа", view: "machine", icon: Cog },
  { id: "stock", category: "ops", title: "Склад / залихи", description: "Материјали и ниски залихи", href: "/sklad", icon: Warehouse },
  { id: "production", category: "ops", title: "Производство", description: "Налози и распоред", href: "/proizvodstvo", icon: Factory },
];

const CAT_LABEL: Record<string, string> = {
  sales: "Продажба",
  finance: "Финансии и сметководство",
  ops: "Производство и склад",
};

/** Извештаите што живеат во друг дел од апликацијата: каде води врската. */
const MODULE: Record<string, string> = {
  "/finansii": "во Финансии", "/tek": "во Продажба", "/cenovnici": "во Продажба",
  "/smetkovodstvo": "во Фактури", "/sklad": "во Склад", "/proizvodstvo": "во Производство",
};

/** Единствено место за сите извештаи во апликацијата. */
export default function Reports() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");
  const view = (params.get("view") || "") as "customer" | "product" | "machine" | "yoy" | "budget" | "salesSummary" | "crm" | "";
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [to, setTo] = useState(ymd(new Date()));

  const filtered = useMemo(() => {
    const qq = q.trim().toLowerCase();
    return CATALOG.filter((r) => {
      if (cat !== "all" && r.category !== cat) return false;
      if (!qq) return true;
      return `${r.title} ${r.description} ${CAT_LABEL[r.category]}`.toLowerCase().includes(qq);
    });
  }, [q, cat]);

  const openView = (id: string, v?: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set("view", v);
    else next.delete("view");
    next.set("r", id);
    setParams(next);
  };

  const active = CATALOG.find((r) => r.view && r.view === view);

  return (
    <div className="space-y-6">
      <PageHeader
        title={view ? active?.title ?? "Извештај" : "Извештаи"}
        description={view ? active?.description : "Сите извештаи на едно место: продажба, финансии и производство."}
        actions={view ? (
          <Button variant="outline" onClick={() => { const n = new URLSearchParams(params); n.delete("view"); n.delete("r"); setParams(n); }}>
            <ArrowLeft className="h-4 w-4 mr-1.5" />Сите извештаи
          </Button>
        ) : undefined}
      />

      {!view && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
              <Input className="pl-9" placeholder="Пребарај извештај..." value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="flex flex-wrap gap-1 rounded-lg border bg-white p-0.5">
              <Button size="sm" variant={cat === "all" ? "default" : "ghost"} className="h-8" onClick={() => setCat("all")}>Сите</Button>
              {Object.entries(CAT_LABEL).map(([k, l]) => (
                <Button key={k} size="sm" variant={cat === k ? "default" : "ghost"} className="h-8" onClick={() => setCat(k)}>{l.split(" ")[0]}</Button>
              ))}
            </div>
          </div>

          {!filtered.length ? (
            <Card><CardContent className="p-0"><EmptyState title="Нема извештаи за филтерот" /></CardContent></Card>
          ) : (
            <div className="space-y-6">
              {(["sales", "finance", "ops"] as const).map((c) => {
                const rows = filtered.filter((r) => r.category === c);
                if (!rows.length) return null;
                return (
                  <div key={c}>
                    <h2 className="mb-2.5 font-display text-[17px] font-semibold">{CAT_LABEL[c]}</h2>
                    <LinkGrid items={rows.map((r) => ({
                      key: r.id, title: r.title, description: r.description, icon: r.icon,
                      ...(r.view ? { onSelect: () => openView(r.id, r.view) } : { to: r.href!, note: MODULE[r.href!.split("?")[0]] }),
                    }))} />
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {!!view && (
        <div className="space-y-4">
          {["customer", "product", "machine", "salesSummary", "crm"].includes(view) && (
            <div className="flex flex-wrap gap-3">
              <div className="space-y-1"><Label className="text-xs">Од</Label><DateInput className="h-9 w-40" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
              <div className="space-y-1"><Label className="text-xs">До</Label><DateInput className="h-9 w-40" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            </div>
          )}
          {(view === "customer" || view === "product") && <ProfitBy view={view} from={from} to={to} />}
          {view === "machine" && <ByMachine from={from} to={to} />}
          {view === "yoy" && <Yoy />}
          {view === "budget" && <Budget />}
          {view === "salesSummary" && <SalesSummary from={from} to={to} />}
          {view === "crm" && <SalesResult from={from} to={to} />}
        </div>
      )}
    </div>
  );
}


function ProfitBy({ view, from, to }: { view: "customer" | "product"; from: string; to: string }) {
  const { data, isLoading } = trpc.reports.profitBy.useQuery({ from, to });
  const rows: any[] = (view === "customer" ? data?.byCustomer : data?.byProduct) ?? [];
  const maxP = Math.max(1, ...rows.map((r) => Math.abs(r.profit)));
  const xlsx = () => downloadTableXlsx(`dobivka-po-${view === "customer" ? "kupuvac" : "proizvod"}-${from}-${to}.xlsx`, view === "customer" ? "По купувач" : "По производ",
    [[view === "customer" ? "Купувач" : "Производ", "Нарачки", view === "product" ? "Количина" : "", "Приход", "Трошок", "Добивка", "Маржа %"], ...rows.map((r) => [r.customer ?? r.product, r.orders, r.qty ?? "", r.revenue, r.cost, r.profit, r.marginPct])]);
  return (
    <Card><CardContent className="p-4 space-y-2">
      <div className="flex justify-between items-center"><p className="text-xs text-gray-500">Од „Добивка по нарачка“: само нарачки со познат приход и трошок. {view === "product" ? "Добивката на нарачката се дели по удел на ставката во вредноста." : ""}</p>
        <Button size="sm" variant="outline" onClick={xlsx} disabled={!rows.length}><Download className="h-3.5 w-3.5 mr-1.5" />Excel</Button></div>
      <PlainTable>
        <thead><tr className="text-xs text-gray-500 border-b"><th className="text-left font-medium py-2">{view === "customer" ? "Купувач" : "Производ"}</th><th className="text-right font-medium">Нарачки</th>
          <th className="text-right font-medium">Приход</th><th className="text-right font-medium">Трошок</th><th className="text-right font-medium">Добивка</th><th className="text-right font-medium">Маржа</th><th className="w-40" /></tr></thead>
        <tbody>
          {isLoading ? <tr><td colSpan={7} className="py-8 text-center text-gray-400">Вчитување...</td></tr> : !rows.length ? <tr><td colSpan={7} className="py-8 text-center text-gray-400">Нема податоци за периодот</td></tr> : rows.map((r, i) => (
            <tr key={i} className="border-b border-gray-100">
              <td className="py-1.5 font-medium">{r.customer ?? r.product}{r.qty ? <span className="text-xs text-gray-400"> · {fmtQty(r.qty)} ед.</span> : null}</td>
              <td className="text-right">{r.orders}</td><td className="text-right tabular-nums">{fmt(r.revenue)}</td><td className="text-right tabular-nums text-gray-500">{fmt(r.cost)}</td>
              <td className={`text-right tabular-nums font-semibold ${r.profit < 0 ? "text-red-600" : ""}`}>{fmt(r.profit)}</td>
              <td className={`text-right ${r.marginPct !== null && r.marginPct < 10 ? "text-red-600" : ""}`}>{r.marginPct === null ? "—" : `${fmtQty(r.marginPct, 1)}%`}</td>
              <td className="pl-3"><div className="h-2 rounded bg-gray-100"><div className={`h-2 rounded ${r.profit < 0 ? "bg-red-400" : "bg-emerald-500"}`} style={{ width: `${(Math.abs(r.profit) / maxP) * 100}%` }} /></div></td>
            </tr>
          ))}
        </tbody>
      </PlainTable>
    </CardContent></Card>
  );
}

function ByMachine({ from, to }: { from: string; to: string }) {
  const { data } = trpc.reports.profitByMachine.useQuery({ from, to });
  return (
    <Card><CardContent className="p-4 space-y-2">
      <p className="text-xs text-gray-500">Часови и трошок на завршените операции; приходот на налогот е распределен по машините според уделот во трошокот. Придонес = приход − трошок на машината.</p>
      <PlainTable className="min-w-[46rem]">
        <thead><tr className="text-xs text-gray-500 border-b"><th className="text-left font-medium py-2">Машина</th><th className="text-right font-medium">Часови</th><th className="text-right font-medium">Искористеност</th>
          <th className="text-right font-medium">Трошок</th><th className="text-right font-medium">Приход (распределен)</th><th className="text-right font-medium">Придонес</th><th className="text-right font-medium">Приход/час</th><th className="text-right font-medium">Цена/час</th></tr></thead>
        <tbody>{(data ?? []).map((m) => (
          <tr key={m.machineId} className="border-b border-gray-100">
            <td className="py-1.5 font-medium">{m.machine}</td><td className="text-right tabular-nums">{fmtQty(m.hours, 1)}<span className="text-xs text-gray-400"> / {fmtQty(m.available, 1)}</span></td>
            <td className="text-right">{pct(m.utilization)}</td><td className="text-right tabular-nums">{fmt(m.cost)}</td><td className="text-right tabular-nums">{fmt(m.revenue)}</td>
            <td className={`text-right tabular-nums font-semibold ${m.contribution < 0 ? "text-red-600" : ""}`}>{fmt(m.contribution)}</td>
            <td className="text-right tabular-nums">{fmt(m.revenuePerHour)}</td><td className="text-right tabular-nums text-gray-500">{fmt(m.ratePerHour)}</td>
          </tr>
        ))}</tbody>
      </PlainTable>
    </CardContent></Card>
  );
}

function Yoy() {
  const [year, setYear] = useState(new Date().getFullYear());
  const { data } = trpc.reports.yearOverYear.useQuery({ year });
  const max = Math.max(1, ...(data?.months ?? []).flatMap((m) => [m.current.revenue, m.previous.revenue]));
  return (
    <Card><CardContent className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2"><Label className="text-xs">Година</Label><Input type="number" className="h-8 w-24" value={year} onChange={(e) => setYear(parseInt(e.target.value) || new Date().getFullYear())} /></div>
        {data && <p className="text-sm">До {MONTHS[data.upToMonth - 1]}: приходи <b>{fmt(data.ytd.current.revenue)}</b> наспроти {fmt(data.ytd.previous.revenue)} ({pct(change(data.ytd.current.revenue, data.ytd.previous.revenue))}) · резултат <b className={data.ytd.current.result < 0 ? "text-red-600" : ""}>{fmt(data.ytd.current.result)}</b> наспроти {fmt(data.ytd.previous.result)}</p>}
      </div>
      <PlainTable className="min-w-[46rem]">
        <thead><tr className="text-xs text-gray-500 border-b"><th className="text-left font-medium py-2 w-12">Месец</th><th className="text-left font-medium">Приходи ({year} / {year - 1})</th>
          <th className="text-right font-medium">{year}</th><th className="text-right font-medium">{year - 1}</th><th className="text-right font-medium">Промена</th>
          <th className="text-right font-medium">Расходи {year}</th><th className="text-right font-medium">Резултат {year}</th><th className="text-right font-medium">Резултат {year - 1}</th></tr></thead>
        <tbody>{(data?.months ?? []).map((m) => (
          <tr key={m.month} className={`border-b border-gray-100 ${m.month > (data?.upToMonth ?? 12) ? "is-off" : ""}`}>
            <td className="py-1.5">{MONTHS[m.month - 1]}</td>
            <td className="pr-3"><div className="space-y-0.5"><div className="h-2 rounded-r bg-primary" style={{ width: `${(m.current.revenue / max) * 100}%` }} /><div className="h-2 rounded-r bg-gray-300" style={{ width: `${(m.previous.revenue / max) * 100}%` }} /></div></td>
            <td className="text-right tabular-nums">{fmt(m.current.revenue)}</td><td className="text-right tabular-nums text-gray-500">{fmt(m.previous.revenue)}</td>
            <td className="text-right">{pct(change(m.current.revenue, m.previous.revenue))}</td>
            <td className="text-right tabular-nums text-gray-600">{fmt(m.current.expense)}</td>
            <td className={`text-right tabular-nums font-medium ${m.current.result < 0 ? "text-red-600" : ""}`}>{fmt(m.current.result)}</td>
            <td className="text-right tabular-nums text-gray-500">{fmt(m.previous.result)}</td>
          </tr>
        ))}</tbody>
      </PlainTable>
      <p className="text-xs text-gray-500">Од главната книга (класа 7 приходи, класа 4 расходи), без налогот за затворање на годината. Сино = {year}, сиво = {year - 1}.</p>
    </CardContent></Card>
  );
}

function Budget() {
  const utils = trpc.useUtils();
  const [year, setYear] = useState(new Date().getFullYear());
  const [upTo, setUpTo] = useState(new Date().getFullYear() === year ? new Date().getMonth() + 1 : 12);
  const { data: b } = trpc.reports.budgetGet.useQuery({ year });
  const { data: bva } = trpc.reports.budgetVsActual.useQuery({ year, upToMonth: upTo });
  const [vals, setVals] = useState<Record<string, string>>({});
  useEffect(() => { if (b) setVals(Object.fromEntries(b.values.filter((v) => v.month === 0).map((v) => [v.line, String(v.amount)]))); }, [b]);
  const save = trpc.reports.budgetSave.useMutation({ onSuccess: () => { toast.success("Буџетот е зачуван"); utils.reports.invalidate(); }, onError: (e) => toast.error(e.message) });
  return (
    <Card><CardContent className="p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2"><Label className="text-xs">Година</Label><Input type="number" className="h-8 w-24" value={year} onChange={(e) => setYear(parseInt(e.target.value) || new Date().getFullYear())} /></div>
        <div className="flex items-center gap-2"><Label className="text-xs">Остварено до месец</Label><Input type="number" min={1} max={12} className="h-8 w-20" value={upTo} onChange={(e) => setUpTo(Math.max(1, Math.min(12, parseInt(e.target.value) || 12)))} /></div>
        <span className="flex-1" />
        <Button size="sm"  disabled={save.isPending}
          onClick={() => save.mutate({ year, values: Object.entries(vals).map(([line, v]) => ({ line, month: 0, amount: parseFloat(v.replace(",", ".")) || 0 })) })}>Зачувај буџет</Button>
      </div>
      <p className="text-xs text-gray-500">Внеси годишен буџет по позиција (се дели рамномерно по месеци). Остварувањето е од главната книга; зелено = подобро од планот (повеќе приход / помал трошок).</p>
      <PlainTable className="min-w-[38rem]">
        <thead><tr className="text-xs text-gray-500 border-b"><th className="text-left font-medium py-2">Позиција</th><th className="text-right font-medium w-36">Годишен буџет</th><th className="text-right font-medium">Буџет до {MONTHS[upTo - 1]}</th>
          <th className="text-right font-medium">Остварено</th><th className="text-right font-medium">Разлика</th><th className="text-right font-medium">%</th></tr></thead>
        <tbody>{(bva?.rows ?? []).map((r) => (
          <tr key={r.key} className={`border-b border-gray-100 ${r.kind === "revenue" ? "" : ""}`}>
            <td className="py-1.5">{r.kind === "revenue" ? <b>{r.label}</b> : r.label}</td>
            <td className="pl-2"><Input className="h-7 text-right text-xs" value={vals[r.key] ?? ""} onChange={(e) => setVals({ ...vals, [r.key]: e.target.value })} /></td>
            <td className="text-right tabular-nums text-gray-500">{fmt(r.budget)}</td><td className="text-right tabular-nums">{fmt(r.actual)}</td>
            <td className={`text-right tabular-nums font-medium ${!r.budget ? "" : r.good ? "text-emerald-700" : "text-red-600"}`}>{r.budget ? fmt(r.diff) : "—"}</td>
            <td className="text-right">{pct(r.pct)}</td>
          </tr>
        ))}</tbody>
      </PlainTable>
      {bva && <p className="text-sm">Приходи: {fmt(bva.totals.revenue.actual)} од планирани {fmt(bva.totals.revenue.budget)} · Расходи: {fmt(bva.totals.expense.actual)} од планирани {fmt(bva.totals.expense.budget)}</p>}
    </CardContent></Card>
  );
}

function SalesSummary({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = trpc.reports.salesSummary.useQuery({ from, to });
  const byC = data?.byCustomer ?? [];
  const byS = data?.bySalesperson ?? [];
  const xlsx = () => downloadTableXlsx(`prodazba-${from}-${to}.xlsx`, "Продажба",
    [["Купувач", "Фактури", "Приход"], ...byC.map((r) => [r.customer, r.invoices, r.revenue])],
  );
  const xlsxSp = () => downloadTableXlsx(`prodavaci-${from}-${to}.xlsx`, "Продавачи",
    [["Продавач", "Нарачки", "Вредност"], ...byS.map((r) => [r.salesperson, r.orders, r.orderTotal])],
  );
  return (
    <div className="space-y-4">
      <Card><CardContent className="p-4 flex flex-wrap gap-6 text-sm">
        <div><p className="text-xs text-gray-500 font-semibold">Фактури</p><p className="text-xl font-bold">{data?.totals.invoices ?? "—"}</p></div>
        <div><p className="text-xs text-gray-500 font-semibold">Приход (без ДДВ)</p><p className="text-xl font-bold">{fmt(data?.totals.revenue)}</p></div>
        <div><p className="text-xs text-gray-500 font-semibold">ДДВ</p><p className="text-xl font-bold">{fmt(data?.totals.vat)}</p></div>
        <p className="w-full -mt-3 text-xs text-gray-500">Сè е во денари; фактурите во странска валута по курсот на денот на фактурата{data?.noRate ? ` · ${data.noRate} износи без внесен курс не се бројат` : ""}.</p>
        <div className="flex-1" />
        <Button size="sm" variant="outline" onClick={xlsx} disabled={!byC.length}><Download className="h-3.5 w-3.5 mr-1.5" />Excel купувачи</Button>
        <Button size="sm" variant="outline" onClick={xlsxSp} disabled={!byS.length}><Download className="h-3.5 w-3.5 mr-1.5" />Excel продавачи</Button>
      </CardContent></Card>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card><CardContent className="p-4 space-y-2">
          <p className="text-sm font-semibold">По купувач</p>
          <PlainTable>
            <thead><tr className="text-xs text-gray-500 border-b"><th className="text-left font-medium py-2">Купувач</th><th className="text-right font-medium">Фактури</th><th className="text-right font-medium">Приход</th></tr></thead>
            <tbody>
              {isLoading ? <tr><td colSpan={3} className="py-8 text-center text-gray-400">Вчитување...</td></tr>
                : !byC.length ? <tr><td colSpan={3} className="py-8 text-center text-gray-400">Нема податоци</td></tr>
                : byC.map((r, i) => (
                  <tr key={i} className="border-b border-gray-100"><td className="py-1.5 font-medium">{r.customer}</td><td className="text-right">{r.invoices}</td><td className="text-right tabular-nums">{fmt(r.revenue)}</td></tr>
                ))}
            </tbody>
          </PlainTable>
        </CardContent></Card>
        <Card><CardContent className="p-4 space-y-2">
          <p className="text-sm font-semibold">По продавач</p>
          <PlainTable>
            <thead><tr className="text-xs text-gray-500 border-b"><th className="text-left font-medium py-2">Продавач</th><th className="text-right font-medium">Нарачки</th><th className="text-right font-medium">Вредност</th></tr></thead>
            <tbody>
              {isLoading ? <tr><td colSpan={3} className="py-8 text-center text-gray-400">Вчитување...</td></tr>
                : !byS.length ? <tr><td colSpan={3} className="py-8 text-center text-gray-400">Нема податоци (пополнете поле „Продавач“ на понуда/нарачка)</td></tr>
                : byS.map((r, i) => (
                  <tr key={i} className="border-b border-gray-100"><td className="py-1.5 font-medium">{r.salesperson}</td><td className="text-right">{r.orders}</td><td className="text-right tabular-nums">{fmt(r.orderTotal)}</td></tr>
                ))}
            </tbody>
          </PlainTable>
        </CardContent></Card>
      </div>
    </div>
  );
}

const ACT_LABEL: Record<string, string> = { call: "Повици", meeting: "Средби", visit: "Посети", email: "Пораки", note: "Белешки", task: "Задачи" };
const seller = (who: string) => (who === "—" ? "Без продавач" : who);

/** Потенцијални продажби: што е отворено сега, а што е добиено и изгубено во периодот. */
function SalesResult({ from, to }: { from: string; to: string }) {
  const { data } = trpc.crm.crmReport.useQuery({ from, to });
  const { data: stats } = trpc.crm.crmStats.useQuery({ from, to });
  if (!data) return <LoadingBlock />;
  const reasons = stats?.lostReasons ?? [];
  const maxValue = Math.max(1, ...data.pipeline.map((p) => p.value));
  const maxReason = Math.max(1, ...reasons.map((r) => r.count));
  const closed = data.deals.won + data.deals.lost;
  const head = "border-b text-xs text-gray-500 [&_th]:py-2 [&_th]:font-medium";
  const xlsx = () => downloadTableXlsx(`potencijalni-prodazbi-${from}-${to}.xlsx`, "Продажба", [
    ["Отворени сега", "Број", "Износ (ден)", "Очекувано (ден)"], ...data.pipeline.map((p) => [p.label, p.count, p.value, p.weighted]), [],
    ["Продавач", "Добиени", "Изгубени", "Успешност", "Вредност на добиените (ден)"], ...data.winBySalesperson.map((r) => [seller(r.who), r.won, r.lost, pct(r.winRate), Math.round(r.wonValue)]), [],
    ["Зошто губиме", "Број"], ...reasons.map((r) => [r.label, r.count]), [],
    ["Продавач", ...Object.values(ACT_LABEL), "Завршени задачи"], ...data.activitiesBySalesperson.map((r) => [seller(r.who), ...Object.keys(ACT_LABEL).map((k) => r.byKind[k] ?? 0), r.tasksDone]),
  ]);
  return (
    <div className="space-y-5">
      <StatStrip items={[
        { label: "Добиени продажби", value: data.deals.won, unit: `од ${closed} затворени`, hint: data.deals.winRate === null ? "нема затворени во периодот" : `успешност ${pct(data.deals.winRate)}` },
        { label: "Вредност на добиените", value: fmt(data.deals.wonValue), unit: "ден" },
        { label: "Понуди што станале нарачка", value: pct(data.quoteToOrder.rate), hint: `${data.quoteToOrder.converted} од ${data.quoteToOrder.quotes} понуди направени во периодот` },
        { label: "Од барање до добиена", value: data.deals.avgDaysToClose === null ? "—" : fmtQty(data.deals.avgDaysToClose, 1), unit: data.deals.avgDaysToClose === null ? undefined : "дена", hint: "просечно, само за добиените" },
      ]} />
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle>Отворени сега, по фаза</CardTitle>
          <Button size="sm" variant="outline" onClick={xlsx}><Download className="h-3.5 w-3.5 mr-1.5" />Excel</Button>
        </CardHeader>
        <CardContent>
          <PlainTable className="min-w-[34rem]">
            <thead><tr className={head}><th className="text-left">Фаза</th><th className="w-[34%]" /><th className="text-right">Број</th><th className="text-right">Износ (ден)</th><th className="text-right">Очекувано (ден)</th></tr></thead>
            <tbody>{data.pipeline.map((p) => (
              <tr key={p.stage} className="border-b border-gray-100 last:border-0">
                <td className="whitespace-nowrap py-2">{p.label}</td>
                <td><div className="h-2 rounded bg-gray-100"><div className="h-2 rounded bg-primary" style={{ width: `${(p.value / maxValue) * 100}%` }} /></div></td>
                <td className="text-right tabular-nums">{p.count}</td><td className="text-right tabular-nums">{fmt(p.value)}</td><td className="text-right tabular-nums text-gray-500">{fmt(p.weighted)}</td>
              </tr>
            ))}</tbody>
          </PlainTable>
          <p className="mt-3 text-xs text-gray-500">Очекувано = износ × веројатност на секоја картичка. Странските валути се по последниот внесен курс{!data.noRate ? "" : data.noRate === 1 ? "; 1 износ без внесен курс не се брои" : `; ${data.noRate} износи без внесен курс не се бројат`}.</p>
        </CardContent>
      </Card>
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Зошто губиме</CardTitle></CardHeader>
          <CardContent>
            {!reasons.length ? <p className="text-sm text-gray-500">Во периодот нема изгубена продажба со внесена причина.</p> : (
              <ul className="space-y-2.5 text-sm">{reasons.map((r) => (
                <li key={r.reason}>
                  <div className="flex justify-between gap-3"><span>{r.label}</span><span className="tabular-nums">{r.count}</span></div>
                  <div className="mt-1 h-2 rounded bg-gray-100"><div className="h-2 rounded bg-red-400" style={{ width: `${(r.count / maxReason) * 100}%` }} /></div>
                </li>
              ))}</ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Успешност по продавач</CardTitle></CardHeader>
          <CardContent>
            {!data.winBySalesperson.length ? <p className="text-sm text-gray-500">Во периодот нема добиена ни изгубена продажба.</p> : (
              <PlainTable>
                <thead><tr className={head}><th className="text-left">Продавач</th><th className="text-right">Добиени</th><th className="text-right">Изгубени</th><th className="text-right">Успешност</th><th className="text-right">Вредност (ден)</th></tr></thead>
                <tbody>{data.winBySalesperson.map((r) => (
                  <tr key={r.who} className="border-b border-gray-100 last:border-0"><td className="py-2">{seller(r.who)}</td><td className="text-right tabular-nums">{r.won}</td><td className="text-right tabular-nums">{r.lost}</td><td className="text-right tabular-nums">{pct(r.winRate)}</td><td className="text-right tabular-nums">{fmt(r.wonValue)}</td></tr>
                ))}</tbody>
              </PlainTable>
            )}
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader><CardTitle>Разговори и задачи по продавач</CardTitle></CardHeader>
        <CardContent>
          {!data.activitiesBySalesperson.length ? <p className="text-sm text-gray-500">Во периодот нема запишани разговори ни задачи.</p> : (
            <PlainTable className="min-w-[40rem]">
              <thead><tr className={head}><th className="text-left">Продавач</th>{Object.values(ACT_LABEL).map((l) => <th key={l} className="text-right">{l}</th>)}<th className="text-right">Завршени задачи</th></tr></thead>
              <tbody>{data.activitiesBySalesperson.map((r) => (
                <tr key={r.who} className="border-b border-gray-100 last:border-0"><td className="py-2">{seller(r.who)}</td>{Object.keys(ACT_LABEL).map((k) => <td key={k} className="text-right tabular-nums">{r.byKind[k] ?? 0}</td>)}<td className="text-right tabular-nums">{r.tasksDone}</td></tr>
              ))}</tbody>
            </PlainTable>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
