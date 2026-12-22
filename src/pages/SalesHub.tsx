import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { todayIso } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import PageHeader from "@/components/layout/PageHeader";
import StatStrip from "@/components/StatStrip";
import LinkGrid from "@/components/LinkGrid";
import {
  Target, FileText, Users, Workflow, Truck, Calculator, Tags, BarChart3, RotateCcw,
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
    { to: "/crm", title: "Потенцијални продажби", desc: "Барања пред понуда, задачи, успешност", icon: Target },
    { to: "/ponudi", title: "Понуди", desc: "Направи, испрати, претвори во нарачка", icon: FileText },
    { to: "/klienti", title: "Клиенти и нарачки", desc: "Нарачки од клиенти и контакти", icon: Users },
    { to: "/tek", title: "Тек на нарачки", desc: "Секоја нарачка од понуда до наплата", icon: Workflow },
    { to: "/ispratnici", title: "Испратници", desc: "Испорака и атести", icon: Truck },
    { to: "/smetkovodstvo", title: "Фактури", desc: "Про-фактура, фактура, книжно одобрување", icon: Calculator },
    { to: "/smetkovodstvo?tab=returns", title: "Поврати", desc: "Вратена роба, книжно одобрување, залиха", icon: RotateCcw },
    { to: "/cenovnici", title: "Ценовници", desc: "Попуст и цени по клиент", icon: Tags },
    { to: "/izvestai?view=salesSummary&r=sales-summary", title: "Извештаи", desc: "Продажба по купувач/продавач", icon: BarChart3 },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Преглед на продажба"
        description="Работно место за комерцијала — од потенцијална продажба до наплата. Секоја нарачка чекор по чекор е во „Тек на нарачки“."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link to="/tek">Отвори тек</Link></Button>
            <Button asChild variant="outline"><Link to="/ponudi">Нова понуда</Link></Button>
            <Button asChild><Link to="/crm">Нова потенцијална продажба</Link></Button>
          </div>
        }
      />

      <StatStrip items={[
        { label: "Очекувана вредност во тек", value: fmt(weighted), unit: "ден", to: "/crm", hint: `вредност × веројатност, во денари${stats?.noRate ? ` · ${stats.noRate} без курс` : ""}` },
        { label: "Добиени понуди", value: stats?.quotes.won ?? 0, unit: `од ${stats?.quotes.total ?? 0}`, to: "/ponudi", hint: "од почетокот на годината" },
        { label: "Успешност на понуди", value: stats?.quotes.winRate == null ? "—" : `${Math.round(stats.quotes.winRate * 100)}%`, to: "/ponudi" },
        { label: "Понуди и нарачки во тек", value: openDeals, to: "/tek", hint: "од понуда до наплата" },
      ]} />

      <LinkGrid items={tiles.map((t) => ({ key: t.to, to: t.to, title: t.title, description: t.desc, icon: t.icon }))} />

      <Card>
        <CardHeader><CardTitle>УЈП е-фактура</CardTitle></CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          <p className="max-w-[80ch]">
            Е-фактурите се во Фактури → „УЈП е-фактури“. Испраќањето е подготвено за тест-околината на УЈП;
            пред вистинска употреба треба да се провери со УЈП (дигитален сертификат и потврда на форматот).
          </p>
          <Link to="/smetkovodstvo?tab=einvoice" className="mt-2 inline-block font-medium text-primary hover:underline">Отвори УЈП е-фактури</Link>
        </CardContent>
      </Card>
    </div>
  );
}
