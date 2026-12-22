import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import SearchPick from "@/components/SearchPick";
import StatStrip from "@/components/StatStrip";
import { toast } from "sonner";
import { fmtMoney, fmtQty, inputNum, parseNum } from "@/lib/format";
import { useRole } from "@/lib/use-role";
import { Trash2 } from "lucide-react";

const ITEM: Record<string, string> = { material: "Материјал", service: "Услуга", product: "Производ" };

/** Продажни услови на клиентот: попуст, рок на плаќање, кредитен лимит и посебни цени. */
export default function TermsTab({ customerId }: { customerId: number }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const canSave = can("crm.customerTermsSave");
  const { data } = trpc.crm.customerTerms.useQuery({ customerId });
  const { data: materials } = trpc.quotation.materialList.useQuery({});
  const { data: services } = trpc.quotation.serviceList.useQuery();
  const { data: products } = trpc.quotation.productList.useQuery();
  const [t, setT] = useState({ discountPct: "", creditLimit: "", paymentDays: "" });
  useEffect(() => { if (data) setT({ discountPct: inputNum(data.discountPct), creditLimit: inputNum(data.creditLimit), paymentDays: inputNum(data.paymentDays) }); }, [data]);
  const save = trpc.crm.customerTermsSave.useMutation({ onSuccess: () => { toast.success("Условите се зачувани"); utils.crm.invalidate(); }, onError: (e) => toast.error(e.message) });
  const [p, setP] = useState<{ itemType: "material" | "service" | "product"; refId: number | null; price: string; discountPct: string }>({ itemType: "material", refId: null, price: "", discountPct: "" });
  const savePrice = trpc.crm.customerPriceSave.useMutation({ onSuccess: () => { toast.success("Посебната цена е додадена"); setP({ ...p, refId: null, price: "", discountPct: "" }); utils.crm.invalidate(); }, onError: (e) => toast.error(e.message) });
  const delPrice = trpc.crm.customerPriceDelete.useMutation({ onSuccess: () => utils.crm.invalidate(), onError: (e) => toast.error(e.message) });
  const items = useMemo(() => {
    const src: any[] = p.itemType === "material" ? (materials ?? []) : p.itemType === "service" ? (services ?? []) : (products ?? []);
    return src.map((x) => ({ id: x.id as number, label: x.name, sub: x.code ?? null }));
  }, [p.itemType, materials, services, products]);
  if (!data) return null;
  const over = data.creditLimit !== null && data.openBalance > data.creditLimit;
  const price = parseNum(p.price), pct = parseNum(p.discountPct);
  return (
    <div className="space-y-5">
      <StatStrip items={[
        { label: "Неплатено сега", value: fmtMoney(data.openBalance), unit: "ден", tone: over ? "bad" : undefined, hint: over ? "над кредитниот лимит: при нова понуда или фактура излегува предупредување" : undefined },
        { label: "Кредитен лимит", value: data.creditLimit === null ? "без лимит" : fmtMoney(data.creditLimit), unit: data.creditLimit === null ? undefined : "ден" },
        { label: "Просечно доцни со плаќање", value: data.avgDaysLate === null ? "—" : fmtQty(data.avgDaysLate, 1), unit: data.avgDaysLate === null ? undefined : "дена", hint: `последните 12 месеци · ${data.paidInvoices} платени фактури` },
      ]} />
      <Card>
        <CardHeader><CardTitle>Услови</CardTitle></CardHeader>
        <CardContent>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ customerId, discountPct: parseNum(t.discountPct) ?? 0, creditLimit: parseNum(t.creditLimit), paymentDays: t.paymentDays ? Math.round(parseNum(t.paymentDays) ?? 0) : null }); }}>
            <div className="space-y-1"><Label htmlFor="terms-discount">Општ попуст %</Label><Input id="terms-discount" disabled={!canSave} inputMode="decimal" className="w-32" placeholder="0" value={t.discountPct} onChange={(e) => setT({ ...t, discountPct: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="terms-days">Рок на плаќање (денови)</Label><Input id="terms-days" disabled={!canSave} inputMode="numeric" className="w-44" placeholder="не е договорен" value={t.paymentDays} onChange={(e) => setT({ ...t, paymentDays: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="terms-limit">Кредитен лимит (ден)</Label><Input id="terms-limit" disabled={!canSave} inputMode="decimal" data-thousands="" className="w-44" placeholder="без лимит" value={t.creditLimit} onChange={(e) => setT({ ...t, creditLimit: e.target.value })} /></div>
            {canSave && <Button type="submit" disabled={save.isPending}>Зачувај услови</Button>}
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Посебни цени</CardTitle><CardDescription>Кога ставката се додава на понуда за овој клиент, се зема посебната цена или посебниот попуст. За сè друго важи општиот попуст.</CardDescription></CardHeader>
        <CardContent className="space-y-3">
          {can("crm.customerPriceSave") && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={p.itemType} onValueChange={(v) => setP({ ...p, itemType: v as any, refId: null })}><SelectTrigger className="w-36" aria-label="Вид на ставка"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(ITEM).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent></Select>
              <div className="min-w-[14rem] flex-1"><SearchPick items={items} value={p.refId} onChange={(v) => setP({ ...p, refId: v })} placeholder="Избери ставка" /></div>
              <Input inputMode="decimal" className="w-32" aria-label="Цена во денари" placeholder="цена (ден)" value={p.price} onChange={(e) => setP({ ...p, price: e.target.value })} />
              <Input inputMode="decimal" className="w-32" aria-label="Попуст во проценти" placeholder="или попуст %" value={p.discountPct} onChange={(e) => setP({ ...p, discountPct: e.target.value })} />
              <Button disabled={!p.refId || (price === null && pct === null) || savePrice.isPending} onClick={() => savePrice.mutate({ customerId, itemType: p.itemType, refId: p.refId!, price, discountPct: pct })}>Додај</Button>
            </div>
          )}
          {!data.prices.length ? <p className="py-2 text-sm text-gray-400">Нема посебни цени за овој клиент</p> : (
            <ul className="divide-y text-sm">
              {data.prices.map((x) => (
                <li key={x.id} className="flex items-center gap-3 py-2">
                  <span className="min-w-0 flex-1">{x.item}<span className="text-muted-foreground"> · {ITEM[x.itemType]?.toLowerCase() ?? x.itemType}</span></span>
                  <span className="whitespace-nowrap tabular-nums">{x.price !== null ? `${fmtMoney(x.price)} ден` : `попуст ${fmtQty(x.discountPct, 2)}%`}</span>
                  {can("crm.customerPriceDelete") && <Button variant="ghost" size="icon-sm" className="text-gray-400 hover:text-red-600" title="Тргни ја посебната цена" aria-label={`Тргни ја посебната цена за ${x.item}`} onClick={() => delPrice.mutate({ id: x.id })}><Trash2 className="size-3.5" /></Button>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
