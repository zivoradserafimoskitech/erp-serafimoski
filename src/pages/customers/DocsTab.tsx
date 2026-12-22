import type { ReactNode } from "react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { DocBadge, day } from "@/components/crm/shared";
import { INVOICE_KIND } from "@/lib/doc-status";
import { fmtAmount } from "@/lib/format";
import { formatDateTime } from "@/lib/utils";
import { useRole } from "@/lib/use-role";

type Row = { id: number; number: string; date: string | null; status: string; total: number; currency: string; extra?: ReactNode; note?: string };

function DocCard({ title, kind, rows, extraHead, href, empty }: { title: string; kind: "quote" | "order" | "invoice"; rows: Row[]; extraHead: string; href?: (id: number) => string; empty: string }) {
  return (
    <Card className="min-w-0">
      <CardHeader><CardTitle>{title}{rows.length ? <span className="ml-1.5 font-normal text-muted-foreground">{rows.length}</span> : null}</CardTitle></CardHeader>
      <CardContent className="p-0">
        {!rows.length ? <p className="px-5 pb-5 text-sm text-gray-400">{empty}</p> : (
          <Table>
            <TableHeader><TableRow><TableHead>Број</TableHead><TableHead>Датум</TableHead><TableHead>Статус</TableHead><TableHead>{extraHead}</TableHead><TableHead className="text-right">Износ</TableHead></TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{href ? <Link to={href(r.id)} className="font-medium text-primary hover:underline">{r.number}</Link> : <span className="font-medium">{r.number}</span>}{r.note && <span className="block text-[13px] text-muted-foreground">{r.note}</span>}</TableCell>
                  <TableCell>{day(r.date) || "—"}</TableCell>
                  <TableCell><DocBadge kind={kind} status={r.status} /></TableCell>
                  <TableCell className="text-muted-foreground">{r.extra || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{fmtAmount(r.total, r.currency)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

/** Понуди, нарачки, фактури и пратена е-пошта за клиентот. */
export default function DocsTab({ customerId }: { customerId: number }) {
  const { sees } = useRole();
  const { data: d } = trpc.crm.firmDocsList.useQuery({ id: customerId });
  const { data: emails } = trpc.crm.firmEmailsList.useQuery({ id: customerId });
  if (!d) return <LoadingBlock />;
  return (
    <div className="space-y-5">
      <DocCard title="Понуди" kind="quote" extraHead="Испратена" empty="Уште нема понуди за овој клиент" href={sees("/ponudi") ? (id) => `/ponudi?open=${id}` : undefined} rows={d.quotes.map((r) => ({ ...r, extra: day(r.sentAt) }))} />
      <DocCard title="Нарачки" kind="order" extraHead="Испорака" empty="Уште нема нарачки од овој клиент" href={(id) => `/klienti?order=${id}`} rows={d.orders.map((r) => ({ ...r, extra: day(r.deliveryDate) }))} />
      <DocCard title="Фактури" kind="invoice" extraHead="Рок" empty="Уште нема фактури за овој клиент" href={sees("/smetkovodstvo") ? (id) => `/smetkovodstvo?open=${id}` : undefined}
        rows={d.invoices.map((r) => ({ ...r, number: r.number || "без број (нацрт)", extra: day(r.dueDate), note: r.type && r.type !== "standard" ? INVOICE_KIND[r.type] : undefined }))} />
      <Card className="min-w-0">
        <CardHeader><CardTitle>Пратена е-пошта</CardTitle></CardHeader>
        <CardContent>
          {!emails?.length ? <p className="text-sm text-gray-400">Уште нема пратени пораки. Тука влегува сè што се праќа со копчето „Прати“ на понуда или фактура.</p> : (
            <ul className="-my-2.5 divide-y">
              {emails.map((e) => (
                <li key={e.id} className="py-2.5 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3"><span className="font-medium">{e.subject}</span><span className="text-[13px] text-muted-foreground">{formatDateTime(e.sentAt)}{e.sentBy ? ` · ${e.sentBy}` : ""}</span></div>
                  <p className="text-[13px] text-muted-foreground">
                    до {e.to}{e.cc ? `, копија до ${e.cc}` : ""}{e.attachment ? ` · прилог: ${e.attachment}` : ""}
                    {e.quotationId && e.quoteNumber && <> · <Link to={`/ponudi?open=${e.quotationId}`} className="text-primary hover:underline">{e.quoteNumber}</Link></>}
                  </p>
                  {e.body && <details className="mt-1 text-[13px]"><summary className="cursor-pointer text-muted-foreground hover:text-foreground">Текст на пораката</summary><p className="mt-1 whitespace-pre-line">{e.body}</p></details>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
