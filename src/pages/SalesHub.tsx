import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { todayIso } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import PageHeader from "@/components/layout/PageHeader";
import {
  Target, FileText, Users, Workflow, Truck, Calculator, Tags, BarChart3,
  ShoppingBag, ExternalLink, Info, RotateCcw,
} from "lucide-react";

const fmt = (n: number) => n.toLocaleString("mk-MK", { maximumFractionDigits: 0 });
const today = todayIso;

/** Преглед на продажба: брзи акции, бројки и врски кон сите продажни делови. */
export default function SalesHub() {
  const yearStart = `${today().slice(0, 4)}-01-01`;
  const { data: stats } = trpc.crm.crmStats.useQuery({ from: yearStart, to: today() });
  const { data: deals } = trpc.ops.dealList.useQuery({ includeClosed: false });
  const openDeals = deals?.length ?? 0;
  const weighted = (stats?.pipeline ?? []).reduce((s, p) => s + p.weighted, 0);

  const tiles = [
    { to: "/crm", title: "Потенцијални продажби", desc: "Барања пред понуда, задачи, успешност", icon: Target, color: "text-sky-700 bg-sky-50" },
    { to: "/ponudi", title: "Понуди", desc: "Направи, испрати, претвори во нарачка", icon: FileText, color: "text-violet-700 bg-violet-50" },
    { to: "/klienti", title: "Клиенти и нарачки", desc: "Нарачки од клиенти и контакти", icon: Users, color: "text-teal-700 bg-teal-50" },
    { to: "/tek", title: "Тек на нарачки", desc: "Секоја нарачка од понуда до наплата", icon: Workflow, color: "text-amber-700 bg-amber-50" },
    { to: "/ispratnici", title: "Испратници", desc: "Испорака и атести", icon: Truck, color: "text-orange-700 bg-orange-50" },
    { to: "/smetkovodstvo", title: "Фактури", desc: "Про-фактура, фактура, книжно одобрување", icon: Calculator, color: "text-emerald-700 bg-emerald-50" },
    { to: "/smetkovodstvo?tab=returns", title: "Поврати", desc: "Вратена роба, книжно одобрување, залиха", icon: RotateCcw, color: "text-rose-700 bg-rose-50" },
    { to: "/cenovnici", title: "Ценовници", desc: "Попуст и цени по клиент", icon: Tags, color: "text-indigo-700 bg-indigo-50" },
    { to: "/izvestai?view=salesSummary&r=sales-summary", title: "Извештаи", desc: "Продажба по купувач/продавач", icon: BarChart3, color: "text-rose-700 bg-rose-50" },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Преглед на продажба"
        description="Работно место за комерцијала — од потенцијална продажба до наплата. Секоја нарачка чекор по чекор е во „Тек на нарачки“."
        icon={<ShoppingBag className="h-6 w-6 text-amber-600" />}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild className="bg-amber-500 hover:bg-amber-600"><Link to="/crm">Нова потенцијална продажба</Link></Button>
            <Button asChild variant="outline"><Link to="/ponudi">Нова понуда</Link></Button>
            <Button asChild variant="outline"><Link to="/tek">Отвори тек →</Link></Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card><CardContent className="p-4"><p className="text-[11px] uppercase text-gray-400 font-semibold">Очекувана вредност во тек</p><p className="text-2xl font-bold">{fmt(weighted)} <span className="text-sm">ден</span></p>
          <p className="text-[11px] text-gray-400 mt-0.5">вредност × веројатност, во денари{stats?.noRate ? ` · ${stats.noRate} без курс` : ""}</p></CardContent></Card>
        <Card><CardContent className="p-4"><p className="text-[11px] uppercase text-gray-400 font-semibold">Добиени понуди</p><p className="text-2xl font-bold text-emerald-700">{stats?.quotes.won ?? 0}<span className="text-sm text-gray-400"> / {stats?.quotes.total ?? 0}</span></p></CardContent></Card>
        <Card><CardContent className="p-4"><p className="text-[11px] uppercase text-gray-400 font-semibold">Успешност на понуди</p><p className="text-2xl font-bold">{stats?.quotes.winRate == null ? "—" : `${Math.round(stats.quotes.winRate * 100)}%`}</p></CardContent></Card>
        <Card><CardContent className="p-4"><p className="text-[11px] uppercase text-gray-400 font-semibold">Нарачки во тек</p><p className="text-2xl font-bold">{openDeals}</p></CardContent></Card>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {tiles.map((t) => {
          const Icon = t.icon;
          return (
            <Link key={t.to} to={t.to} className="rounded-xl border bg-white p-4 hover:border-amber-300 hover:shadow-sm transition-all">
              <div className={`h-9 w-9 rounded-lg flex items-center justify-center ${t.color}`}><Icon className="h-5 w-5" /></div>
              <p className="mt-3 font-semibold text-gray-800 text-sm">{t.title}</p>
              <p className="text-xs text-gray-500 mt-0.5">{t.desc}</p>
            </Link>
          );
        })}
      </div>

      <Card className="border-dashed">
        <CardContent className="p-4 flex gap-3 text-sm text-gray-600">
          <Info className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-medium text-gray-800">УЈП е-фактура</p>
            <p className="text-xs mt-1">
              Е-фактурите се во Фактури → „УЈП е-фактури“. Испраќањето е подготвено за тест-околината на УЈП;
              пред вистинска употреба треба да се провери со УЈП (дигитален сертификат и потврда на форматот).
            </p>
            <Link to="/smetkovodstvo?tab=einvoice" className="inline-flex items-center gap-1 text-amber-700 hover:underline text-xs mt-2">
              Отвори УЈП таб <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
