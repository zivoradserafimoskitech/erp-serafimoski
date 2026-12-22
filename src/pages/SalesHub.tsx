import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { todayIso } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import PageHeader from "@/components/layout/PageHeader";
import StatStrip from "@/components/StatStrip";
import LinkGrid from "@/components/LinkGrid";
import MyTasksWidget from "@/components/crm/MyTasksWidget";
import { StageBadge } from "@/components/crm/shared";
import { useRole } from "@/lib/use-role";
import {
  Target, FileText, Users, Workflow, Truck, Calculator, Tags, BarChart3, RotateCcw, ListTodo,
} from "lucide-react";

const fmt = (n: number) => n.toLocaleString("mk-MK", { maximumFractionDigits: 0 });

/** Преглед на продажба: што треба да се направи, каде стојат продажбите и врски кон сите продажни делови. */
export default function SalesHub() {
  const { can } = useRole();
  const today = todayIso();
  const period = { from: `${today.slice(0, 4)}-01-01`, to: today };
  const { data: stats } = trpc.crm.crmStats.useQuery(period);
  const { data: report } = trpc.crm.crmReport.useQuery(period);
  const { data: deals } = trpc.ops.dealList.useQuery({ includeClosed: false });
  const openDeals = deals?.length ?? 0;
  const stages = report?.pipeline ?? [];
  const weighted = stages.reduce((s, p) => s + p.weighted, 0);

  const tiles = [
    { to: "/crm", title: "Потенцијални продажби", desc: "Барања од клиенти, од првиот разговор до одлуката", icon: Target },
    { to: "/zadaci", title: "Мои задачи", desc: "Кому да се јавиш и до кога", icon: ListTodo },
    { to: "/ponudi", title: "Понуди", desc: "Направи, испрати, претвори во нарачка", icon: FileText },
    { to: "/klienti", title: "Клиенти и нарачки", desc: "Клиенти, контакт лица, нарачки", icon: Users },
    { to: "/tek", title: "Тек на нарачки", desc: "Секоја нарачка од понуда до наплата", icon: Workflow },
    { to: "/ispratnici", title: "Испратници", desc: "Испорака и атести", icon: Truck },
    { to: "/smetkovodstvo", title: "Фактури", desc: "Про-фактура, фактура, книжно одобрување", icon: Calculator },
    { to: "/smetkovodstvo?tab=returns", title: "Поврати", desc: "Вратена роба, книжно одобрување, залиха", icon: RotateCcw },
    { to: "/cenovnici", title: "Ценовници", desc: "Попуст и цени по клиент", icon: Tags },
    { to: "/izvestai?view=salesSummary&r=sales-summary", title: "Извештаи", desc: "Продажба по купувач и продавач", icon: BarChart3 },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Преглед на продажба"
        description="Работно место за комерцијала: од потенцијална продажба до наплата. Секоја нарачка чекор по чекор е во „Тек на нарачки“."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link to="/tek">Отвори тек</Link></Button>
            {can("quotation.quotationCreate") && <Button asChild variant="outline"><Link to="/ponudi?new=1">Нова понуда</Link></Button>}
            {can("crm.oppSave") && <Button asChild><Link to="/crm?new=1">Нова потенцијална продажба</Link></Button>}
          </div>
        }
      />

      <StatStrip items={[
        { label: "Очекувано од отворените", loading: !report, value: fmt(weighted), unit: "ден", to: "/crm", hint: `износ × веројатност${report?.noRate ? `, ${report.noRate} без внесен курс` : ""}` },
        { label: "Добиени понуди", loading: !stats, value: stats?.quotes.won ?? 0, unit: `од ${stats?.quotes.total ?? 0}`, to: "/ponudi", hint: "од почетокот на годината" },
        { label: "Успешност на понуди", loading: !stats, value: stats?.quotes.winRate == null ? "—" : `${Math.round(stats.quotes.winRate * 100)}%`, to: "/ponudi", hint: "прифатени наспроти одбиени" },
        { label: "Понуди и нарачки во тек", loading: !deals, value: openDeals, to: "/tek", hint: "од понуда до наплата" },
      ]} />

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <MyTasksWidget limit={5} />
        <Card>
          <CardHeader><CardTitle>Отворени потенцијални продажби</CardTitle></CardHeader>
          <CardContent>
            <ul className="-my-2 divide-y text-sm">
              {stages.map((p) => (
                <li key={p.stage} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="min-w-0"><StageBadge stage={p.stage} className="text-sm" /> <span className="text-muted-foreground">{p.count}</span></span>
                  <span className="whitespace-nowrap tabular-nums">{fmt(p.value)} ден</span>
                </li>
              ))}
            </ul>
            <p className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium">
              <Link to="/crm" className="text-primary hover:underline">Отвори ја таблата</Link>
              <Link to="/izvestai?view=crm&r=crm-report" className="text-primary hover:underline">Добиени и изгубени</Link>
            </p>
          </CardContent>
        </Card>
      </div>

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
