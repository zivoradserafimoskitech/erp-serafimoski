import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Pencil, Plus } from "lucide-react";
import { toast } from "sonner";

const TYPES = {
  raw_materials: "Материјали",
  finished_goods: "Готови производи",
  construction_site: "Градилиште",
  other: "Друго",
} as const;
type WhType = keyof typeof TYPES;
type Form = { id?: number; code: string; name: string; type: WhType; address: string };

const count = (n: number, one: string, many: string) => (n ? `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : many}` : null);

/** Магацини: список со залиха, нов магацин (градилиште, втор магацин…), измена и деактивирање на празен магацин. */
export default function WarehousesDialog({ open, onOpenChange, onCreated }: {
  open: boolean; onOpenChange: (o: boolean) => void; onCreated?: (id: number) => void;
}) {
  const { data: list, isLoading } = trpc.warehouse.warehouseOverview.useQuery(undefined, { enabled: open });
  const [form, setForm] = useState<Form | null>(null);
  const close = (o: boolean) => { if (!o) setForm(null); onOpenChange(o); };

  const create = trpc.warehouse.warehouseCreate.useMutation({
    onSuccess: (r) => { toast.success("Магацинот е додаден"); setForm(null); if (onCreated) { onCreated(r.id); close(false); } },
  });
  const update = trpc.warehouse.warehouseUpdate.useMutation({ onError: (e) => toast.error(e.message) });

  const openNew = () => {
    // предлог за шифра: следниот слободен МАГ-број
    const used = new Set((list ?? []).map((w) => w.code.toLowerCase()));
    let n = (list?.length ?? 0) + 1;
    while (used.has(`маг-${n}`)) n++;
    setForm({ code: `МАГ-${n}`, name: "", type: "construction_site", address: "" });
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const data = { name: form.name.trim(), type: form.type, address: form.address.trim() };
    if (form.id) update.mutate({ id: form.id, ...data }, { onSuccess: () => { toast.success("Магацинот е зачуван"); setForm(null); } });
    else create.mutate({ code: form.code.trim(), ...data });
  };
  const toggle = (w: { id: number; name: string; active: boolean }) =>
    update.mutate({ id: w.id, isActive: w.active ? "inactive" : "active" }, { onSuccess: () => toast.success(w.active ? `„${w.name}“ е деактивиран` : `„${w.name}“ е активен`) });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="grid-cols-1 sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Магацини</DialogTitle>
          <DialogDescription>Градилиште, втор магацин или друго место каде што се чува роба.</DialogDescription>
        </DialogHeader>

        {form ? (
          <form onSubmit={save} className="space-y-3 rounded-lg border bg-muted/40 p-3">
            <div className="text-sm font-medium">{form.id ? "Измени магацин" : "Нов магацин"}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="wh-name">Име *</Label>
                <Input id="wh-name" autoFocus required value={form.name} placeholder="пр. Градилиште Велес" onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="wh-code">Шифра *</Label>
                <Input id="wh-code" required disabled={!!form.id} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
              <div className="space-y-1"><Label>Вид</Label>
                <Select value={form.type} onValueChange={(v) => setForm({ ...form, type: v as WhType })}>
                  <SelectTrigger className="w-full" aria-label="Вид на магацин"><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(TYPES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                </Select></div>
              <div className="space-y-1"><Label htmlFor="wh-address">Адреса</Label>
                <Input id="wh-address" value={form.address} placeholder="се печати на преносницата" onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setForm(null)}>Назад</Button>
              <Button type="submit" disabled={!form.name.trim() || !form.code.trim() || create.isPending || update.isPending}>
                {create.isPending || update.isPending ? "Зачувување..." : form.id ? "Зачувај" : "Додај магацин"}
              </Button>
            </div>
          </form>
        ) : (
          <Button variant="outline" className="justify-self-start" onClick={openNew}><Plus className="h-4 w-4 mr-2" />Нов магацин</Button>
        )}

        <div className="space-y-2">
          {isLoading && <p className="py-4 text-center text-sm text-muted-foreground">Вчитувам...</p>}
          {list?.map((w) => (
            <div key={w.id} className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-3 ${w.active ? "" : "opacity-60"}`}>
              <div className="min-w-0 flex-1 basis-48">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-medium">{w.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{w.code}</span>
                  {!w.active && <Badge className="bg-muted text-muted-foreground">Неактивен</Badge>}
                </div>
                <div className="text-xs text-muted-foreground">
                  {[TYPES[w.type as WhType] ?? w.type, w.address,
                    [count(w.materials, "материјал", "материјали"), count(w.products, "производ", "производи")].filter(Boolean).join(" и ") || "празен"].filter(Boolean).join(" · ")}
                </div>
              </div>
              <div className="flex gap-1">
                <Button size="sm" variant="outline" aria-label={`Измени ${w.name}`} title="Измени"
                  onClick={() => setForm({ id: w.id, code: w.code, name: w.name, type: w.type as WhType, address: w.address })}><Pencil className="h-3.5 w-3.5" /></Button>
                {w.system
                  ? <span className="self-center px-2 text-xs text-muted-foreground" title="Производството и продажбата го користат автоматски, па не се деактивира">главен</span>
                  : <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => toggle(w)}>{w.active ? "Деактивирај" : "Активирај"}</Button>}
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
