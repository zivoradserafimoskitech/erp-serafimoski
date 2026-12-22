import { useEffect, useMemo, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import SearchPick from "@/components/SearchPick";
import { PeopleDatalist } from "@/components/crm/shared";
import { orderPriority } from "@/lib/doc-status";
import { fmtMoney, parseNum } from "@/lib/format";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";

type Item = { description: string; drawingNumber: string; quantity: string; unitPrice: string; material: string };
const EMPTY: Item = { description: "", drawingNumber: "", quantity: "1", unitPrice: "", material: "" };
const num = (s: string) => parseNum(s) ?? 0;

/** Рачно внесена нарачка (без понуда). Нарачка од прифатена понуда се прави од самата понуда. */
export default function OrderDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const utils = trpc.useUtils();
  const { data: next } = trpc.settings.nextDocNumber.useQuery({ kind: "order" });
  const { data: customers } = trpc.crm.firmList.useQuery({ inactive: false });
  const [f, setF] = useState({ orderNumber: "", customerId: null as number | null, priority: "normal", deliveryDate: "", salesperson: "", notes: "" });
  const [items, setItems] = useState<Item[]>([EMPTY]);
  useEffect(() => { if (next) setF((x) => (x.orderNumber ? x : { ...x, orderNumber: next })); }, [next]);
  const picks = useMemo(() => (customers ?? []).map((c) => ({ id: c.id, label: c.name, sub: c.city ?? null })), [customers]);
  const create = trpc.customers.orderCreate.useMutation({
    onSuccess: (r) => {
      utils.customers.invalidate(); utils.crm.invalidate(); utils.dashboard.stats.invalidate();
      if (r.warnings?.length) toast.warning(r.warnings.join(" · "));
      else toast.success("Нарачката е креирана");
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  const set = (i: number, patch: Partial<Item>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const total = items.reduce((s, x) => s + num(x.quantity) * num(x.unitPrice), 0);
  const ready = !!f.customerId && !!f.orderNumber.trim() && !!items.length && items.every((x) => x.description.trim() && num(x.quantity) > 0) && !create.isPending;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    create.mutate({
      orderNumber: f.orderNumber.trim(), customerId: f.customerId!, priority: f.priority as any, status: "confirmed",
      deliveryDate: f.deliveryDate || undefined, notes: f.notes.trim() || undefined, salesperson: f.salesperson.trim() || undefined,
      items: items.map((x) => ({ description: x.description.trim(), drawingNumber: x.drawingNumber.trim() || undefined, material: x.material.trim() || undefined, quantity: num(x.quantity), unitPrice: num(x.unitPrice).toFixed(2), totalPrice: (num(x.quantity) * num(x.unitPrice)).toFixed(2) })),
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle>Нова нарачка</DialogTitle>
        <DialogDescription>За нарачка што не доаѓа од понуда. Ако има прифатена понуда, нарачката се прави од неа и ставките се преземаат сами.</DialogDescription>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0 space-y-1"><Label htmlFor="order-number">Број на нарачка *</Label><Input id="order-number" value={f.orderNumber} onChange={(e) => setF({ ...f, orderNumber: e.target.value })} /></div>
            <div className="min-w-0 space-y-1"><Label>Клиент *</Label>
              <SearchPick items={picks} value={f.customerId} placeholder="Избери клиент" onChange={(v) => setF({ ...f, customerId: v, salesperson: f.salesperson || (customers?.find((c) => c.id === v)?.owner ?? "") })} /></div>
            <div className="min-w-0 space-y-1"><Label>Приоритет</Label>
              <Select value={f.priority} onValueChange={(v) => setF({ ...f, priority: v })}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(orderPriority).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent></Select></div>
            <div className="min-w-0 space-y-1"><Label>Датум на испорака</Label><DateInput value={f.deliveryDate} onChange={(e) => setF({ ...f, deliveryDate: e.target.value })} /></div>
          </div>
          <div className="space-y-2">
            <Label>Ставки *</Label>
            {items.map((x, i) => (
              <div key={i} className="grid grid-cols-2 items-center gap-2 rounded-md border bg-gray-50 p-2 sm:grid-cols-[minmax(0,3fr)_minmax(0,1.4fr)_minmax(0,1.4fr)_5rem_7rem_2rem]">
                <Input className="col-span-2 bg-card sm:col-span-1" aria-label="Опис" placeholder="Опис *" value={x.description} onChange={(e) => set(i, { description: e.target.value })} />
                <Input className="bg-card" aria-label="Број на цртеж" placeholder="Цртеж бр." value={x.drawingNumber} onChange={(e) => set(i, { drawingNumber: e.target.value })} />
                <Input className="bg-card" aria-label="Материјал" placeholder="Материјал" value={x.material} onChange={(e) => set(i, { material: e.target.value })} />
                <Input className="bg-card" aria-label="Количина" inputMode="decimal" placeholder="Кол." value={x.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
                <Input className="bg-card" aria-label="Единечна цена во денари" inputMode="decimal" placeholder="Цена (ден)" value={x.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} />
                <Button type="button" variant="ghost" size="icon-sm" className="justify-self-end text-red-600 max-sm:col-span-2" aria-label="Тргни ја ставката" disabled={items.length === 1} onClick={() => setItems(items.filter((_, j) => j !== i))}><Trash2 className="size-3.5" /></Button>
              </div>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setItems([...items, EMPTY])}><Plus className="size-3.5 mr-1" />Додај ставка</Button>
              <p className="text-sm font-semibold tabular-nums">Вкупно без ДДВ: {fmtMoney(total)} ден</p>
            </div>
          </div>
          <div className="space-y-1"><Label htmlFor="order-salesperson">Продавач</Label><Input id="order-salesperson" list="crm-people-order" value={f.salesperson} onChange={(e) => setF({ ...f, salesperson: e.target.value })} /><PeopleDatalist id="crm-people-order" /></div>
          <div className="space-y-1"><Label htmlFor="order-notes">Белешка</Label><Textarea id="order-notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Затвори</Button>
            <Button type="submit" disabled={!ready}>{create.isPending ? "Се зачувува..." : "Креирај нарачка"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
