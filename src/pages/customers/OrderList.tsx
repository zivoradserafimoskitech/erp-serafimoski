import { useState } from "react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PlainTable } from "@/components/ui/plain-table";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import ListLimitNote from "@/components/ListLimitNote";
import { DocBadge } from "@/components/crm/shared";
import { orderPriority, orderStatus } from "@/lib/doc-status";
import { fmtAmount, fmtQty } from "@/lib/format";
import { formatDate } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { toast } from "sonner";
import { Eye, Search, Trash2 } from "lucide-react";
import { Facts } from "./parts";

/** Нарачки од клиенти: статус, приоритет, износ и налог за производство. */
export default function OrderList({ openId, onOpen }: { openId: number | null; onOpen: (id: number | null) => void }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const { data, isLoading, error, refetch } = trpc.customers.orderList.useQuery({ search: search.trim() || undefined, status: status || undefined }, { placeholderData: (prev: any) => prev });
  const refresh = () => { utils.customers.invalidate(); utils.crm.invalidate(); utils.dashboard.stats.invalidate(); };
  const fail = (e: { message: string }) => toast.error(e.message);
  const update = trpc.customers.orderUpdate.useMutation({ onSuccess: (r) => { refresh(); if (r.warnings?.length) toast.warning(r.warnings.join(" · ")); }, onError: fail });
  const del = trpc.customers.orderDelete.useMutation({ onSuccess: () => { refresh(); toast.success("Нарачката е избришана"); }, onError: fail });
  const makeWo = trpc.production.orderFromChain.useMutation({ onSuccess: (d) => { toast.success(`Креиран е работен налог ${d.woNumber}`); refresh(); }, onError: fail });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input className="pl-9" aria-label="Пребарај нарачки" placeholder="Број на нарачка, клиент..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <Select value={status || "all"} onValueChange={(v) => setStatus(v === "all" ? "" : v)}>
          <SelectTrigger className="w-44" aria-label="Статус"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Сите статуси</SelectItem>{Object.entries(orderStatus).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      <Card>
        <CardContent className="p-0">
          {error ? <ErrorState message={error.message} onRetry={() => refetch()} /> : isLoading ? <LoadingBlock /> : !data?.length ? (
            <EmptyState title={search.trim() || status ? "Нема нарачка што одговара" : "Уште нема нарачки"} description={search.trim() || status ? undefined : "Нарачката се прави од прифатена понуда, или рачно со копчето „Нова нарачка“."} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow><TableHead>Број</TableHead><TableHead>Клиент</TableHead><TableHead>Статус</TableHead><TableHead>Приоритет</TableHead><TableHead className="text-right">Износ</TableHead><TableHead>Испорака</TableHead><TableHead>Производство</TableHead><TableHead><span className="sr-only">Акции</span></TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {data.map((o: any) => {
                  const st = orderStatus[o.status] ?? orderStatus.pending;
                  const pr = orderPriority[o.priority] ?? orderPriority.normal;
                  return (
                    <TableRow key={o.id}>
                      <TableCell><button type="button" className="font-medium hover:text-primary" onClick={() => onOpen(o.id)}>{o.orderNumber}</button></TableCell>
                      <TableCell className="max-w-[18rem] truncate"><Link to={`/klienti/${o.customerId}`} className="hover:text-primary hover:underline">{o.customerCompany || o.customerName}</Link></TableCell>
                      <TableCell>
                        {can("customers.orderUpdate") ? (
                          <Select value={o.status} onValueChange={(v) => update.mutate({ id: o.id, status: v as any })}>
                            <SelectTrigger className="h-7 w-36" aria-label={`Статус на ${o.orderNumber}`}><Badge className={st.cls}>{st.label}</Badge></SelectTrigger>
                            <SelectContent>{Object.entries(orderStatus).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
                          </Select>
                        ) : <Badge className={st.cls}>{st.label}</Badge>}
                      </TableCell>
                      <TableCell><Badge className={pr.cls}>{pr.label}</Badge></TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{fmtAmount(o.totalAmount, o.currency)}</TableCell>
                      <TableCell className="text-muted-foreground">{o.deliveryDate ? formatDate(o.deliveryDate) : "—"}</TableCell>
                      <TableCell className="text-[13px] text-muted-foreground">
                        {o.status === "confirmed" && can("production.orderFromChain") ? <Button size="sm" variant="outline" disabled={makeWo.isPending} onClick={() => makeWo.mutate({ orderId: o.id })}>Направи налог</Button>
                          : o.status === "pending" ? "прво се потврдува" : o.status === "in_production" ? "има налог" : "—"}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="icon-sm" variant="ghost" title="Отвори" aria-label={`Отвори ${o.orderNumber}`} onClick={() => onOpen(o.id)}><Eye className="size-3.5" /></Button>
                        {can("customers.orderDelete") && <Button size="icon-sm" variant="ghost" className="text-red-600" title="Избриши" aria-label={`Избриши ${o.orderNumber}`} onClick={() => { if (confirm(`Да се избрише нарачката ${o.orderNumber}?`)) del.mutate({ id: o.id }); }}><Trash2 className="size-3.5" /></Button>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          <ListLimitNote count={data?.length} />
        </CardContent>
      </Card>
      {openId !== null && <OrderDetail id={openId} onClose={() => onOpen(null)} />}
    </div>
  );
}

function OrderDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: o, isLoading, error } = trpc.customers.orderById.useQuery({ id });
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{o ? `Нарачка ${o.orderNumber}` : "Нарачка"}</DialogTitle>
        <DialogDescription className="sr-only">Податоци и ставки на нарачката</DialogDescription>
        {isLoading ? <LoadingBlock /> : !o ? <p className="py-4 text-sm text-red-600">{error?.message ?? "Нарачката не постои"}</p> : (
          <div className="space-y-4">
            <Facts rows={[
              ["Клиент", o.customer && <Link className="text-primary hover:underline" to={`/klienti/${o.customer.id}`}>{o.customer.company || o.customer.name}</Link>],
              ["Статус", <DocBadge kind="order" status={o.status} />],
              ["Приоритет", <Badge className={orderPriority[o.priority]?.cls}>{orderPriority[o.priority]?.label ?? o.priority}</Badge>],
              ["Испорака", o.deliveryDate && formatDate(o.deliveryDate)],
              ["Продавач", o.salesperson],
              ["Белешка", o.notes && <span className="whitespace-pre-line">{o.notes}</span>],
            ]} />
            {!!o.items.length && (
              <PlainTable>
                <thead><tr className="border-b text-left text-[13px] text-gray-600"><th className="py-1.5 font-semibold">Ставка</th><th className="py-1.5 text-right font-semibold">Количина</th><th className="py-1.5 text-right font-semibold">Цена</th><th className="py-1.5 text-right font-semibold">Вкупно</th></tr></thead>
                <tbody>
                  {o.items.map((x: any) => (
                    <tr key={x.id} className="border-b last:border-0">
                      <td className="py-1.5">{x.description}<span className="block text-[13px] text-muted-foreground">{[x.drawingNumber && `цртеж ${x.drawingNumber}`, x.material, x.dimensions, Number(x.deliveredQty) > 0 && `испорачано ${fmtQty(x.deliveredQty)}`].filter(Boolean).join(" · ")}</span></td>
                      <td className="py-1.5 text-right tabular-nums">{fmtQty(x.quantity)}</td>
                      <td className="py-1.5 text-right tabular-nums">{fmtAmount(x.unitPrice, o.currency)}</td>
                      <td className="py-1.5 text-right tabular-nums">{fmtAmount(x.totalPrice, o.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </PlainTable>
            )}
            <p className="text-right text-sm font-semibold tabular-nums">Вкупно без ДДВ: {fmtAmount(o.totalAmount, o.currency)}</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
