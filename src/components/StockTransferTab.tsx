import { useMemo, useState } from "react";
import { DateInput } from "@/components/ui/date-input";
import { formatDate, todayIso } from "@/lib/utils";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import SearchPick from "@/components/SearchPick";
import WarehousesDialog from "@/components/WarehousesDialog";
import { printStockTransfer } from "@/lib/print-documents";
import { ArrowLeft, ArrowLeftRight, ArrowRight, CheckCircle2, Pencil, Plus, Printer, Trash2, Undo2, Warehouse, XCircle } from "lucide-react";
import { toast } from "sonner";

const STATUS: Record<string, { label: string; cls: string }> = {
  draft: { label: "Нацрт", cls: "bg-warning/15 text-primary" },
  confirmed: { label: "Потврден", cls: "bg-emerald-100 text-emerald-700" },
  cancelled: { label: "Откажан", cls: "bg-muted text-muted-foreground" },
  reversed: { label: "Сторниран", cls: "bg-red-100 text-red-700" },
};
const FILTERS = [["all", "Сите"], ["draft", "Нацрти"], ["confirmed", "Потврдени"], ["cancelled", "Откажани"]] as const;
const UNIT_MK: Record<string, string> = { kg: "кг", m: "м", m2: "м²", pcs: "ком", l: "л", sheet: "табла", hour: "ч", m_cut: "м", bend: "свив." };
const unitMk = (u: string) => UNIT_MK[u] ?? u;
const fmt = (n: number, digits = 3) => n.toLocaleString("mk-MK", { maximumFractionDigits: digits });
const EPS = 0.0005;

function StatusBadge({ t }: { t: { status: string; reversed: boolean } }) {
  const c = STATUS[t.reversed ? "reversed" : t.status] ?? { label: t.status, cls: "bg-muted text-muted-foreground" };
  return <Badge className={c.cls}>{c.label}</Badge>;
}

type EditTransfer = {
  id: number; transferNumber: string; fromWarehouseId: number; toWarehouseId: number; transferDate: string; notes: string | null;
  items: { materialId: number; materialName: string; quantity: number; notes: string | null }[];
};
type Line = { key: number; materialId: number | null; quantity: string; notes?: string };
let lineKey = 0;
const newLine = (materialId: number | null = null, quantity = "", notes?: string): Line => ({ key: ++lineKey, materialId, quantity, notes });

// ---------- Нов пренос / измена на нацрт ----------
function TransferForm({ edit, onClose, onSaved }: { edit?: EditTransfer; onClose: () => void; onSaved: (id: number) => void }) {
  const [f, setF] = useState({
    number: edit?.transferNumber ?? "", from: edit?.fromWarehouseId ?? 0, to: edit?.toWarehouseId ?? 0, date: edit?.transferDate ?? todayIso(), notes: edit?.notes ?? "",
  });
  const [lines, setLines] = useState<Line[]>(() => edit?.items.length ? edit.items.map((i) => newLine(i.materialId, String(i.quantity), i.notes ?? undefined)) : [newLine()]);
  const [whOpen, setWhOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const { data: warehouses } = trpc.warehouse.warehouseOverview.useQuery();
  const { data: nextNum } = trpc.settings.nextDocNumber.useQuery({ kind: "transfer" }, { enabled: !edit });
  const active = (warehouses ?? []).filter((w) => w.active);
  // без избор: од главниот магацин за материјали
  const from = f.from || active.find((w) => w.main)?.id || 0;
  const source = active.find((w) => w.id === from);
  const { data: stock } = trpc.warehouse.transferSourceStock.useQuery({ warehouseId: from }, { enabled: !!from });
  const stockOf = useMemo(() => new Map((stock ?? []).map((s) => [s.materialId, s])), [stock]);
  const items = useMemo(() => {
    const list = (stock ?? []).map((s) => ({ id: s.materialId, label: s.name, sub: [s.code, `има ${fmt(s.quantity)} ${unitMk(s.unit)}`].filter(Boolean).join(" · ") }));
    // нацрт со материјал што во меѓувреме го снемало — останува видлив, за да може да се тргне или смени
    for (const i of edit?.items ?? []) if (!list.some((x) => x.id === i.materialId)) list.push({ id: i.materialId, label: i.materialName, sub: "нема на залиха" });
    return list;
  }, [stock, edit]);

  const create = trpc.warehouse.transferCreate.useMutation();
  const update = trpc.warehouse.transferUpdate.useMutation();
  const confirmMut = trpc.warehouse.transferConfirm.useMutation({ onError: (e) => toast.error(e.message) });

  const setLine = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const qtyOf = (l: Line) => parseFloat(l.quantity.replace(",", ".")) || 0;
  const filled = lines.filter((l) => l.materialId || l.quantity);
  const ready = filled.filter((l) => l.materialId && qtyOf(l) > 0);
  const short = !!stock && ready.some((l) => qtyOf(l) > (stockOf.get(l.materialId!)?.quantity ?? 0) + EPS);
  const blocker = !from ? "Изберете од кој магацин"
    : !f.to ? "Изберете во кој магацин"
    : !f.date ? "Внесете датум"
    : !filled.length ? "Додадете барем еден материјал"
    : ready.length < filled.length ? "Изберете материјал и количина на секоја ставка"
    : null;

  const save = async (confirmNow: boolean) => {
    const typed = f.number.trim();
    const data = {
      // непроменет предлог не се праќа: серверот го дава следниот број при зачувување (двајца истовремено нема да добијат ист)
      transferNumber: typed && typed !== nextNum && typed !== edit?.transferNumber ? typed : undefined,
      fromWarehouseId: from, toWarehouseId: f.to, transferDate: f.date, notes: f.notes,
      items: ready.map((l) => ({ materialId: l.materialId!, quantity: String(qtyOf(l)), notes: l.notes })),
    };
    setBusy(true);
    try {
      let id: number, number: string;
      if (edit) { await update.mutateAsync({ id: edit.id, ...data }); id = edit.id; number = typed || edit.transferNumber; }
      else { const r = await create.mutateAsync(data); id = r.id; number = r.transferNumber; }
      const confirmed = confirmNow && await confirmMut.mutateAsync({ id }).then(() => true, () => false);
      toast.success(confirmed ? `Преносот ${number} е потврден — залихата е преместена` : `Преносот ${number} е зачуван како нацрт`);
      onSaved(id);
    } catch { /* пораката ја прикажува заедничкиот toast; внесеното останува во формата */ } finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="grid-cols-1 sm:max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{edit ? `Измени пренос ${edit.transferNumber}` : "Нов пренос"}</DialogTitle>
          <DialogDescription>Залихата се мести дури кога преносот ќе се потврди.</DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label>Од магацин *</Label>
            <Select value={from ? String(from) : ""} onValueChange={(v) => { const id = Number(v); setF({ ...f, from: id, to: f.to === id ? 0 : f.to }); setLines([newLine()]); }}>
              <SelectTrigger className="w-full" aria-label="Од магацин"><SelectValue placeholder="Избери магацин" /></SelectTrigger>
              <SelectContent>{active.map((w) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Во магацин *</Label>
            <Select value={f.to ? String(f.to) : ""} onValueChange={(v) => setF({ ...f, to: Number(v) })}>
              <SelectTrigger className="w-full" aria-label="Во магацин"><SelectValue placeholder="Избери магацин" /></SelectTrigger>
              <SelectContent>{active.filter((w) => w.id !== from).map((w) => <SelectItem key={w.id} value={String(w.id)}>{w.name}</SelectItem>)}</SelectContent>
            </Select>
            <button type="button" className="text-xs text-primary hover:underline" onClick={() => setWhOpen(true)}>Го нема во списокот? Додај магацин</button>
          </div>
          <div className="space-y-1">
            <Label htmlFor="tr-number">Број</Label>
            <Input id="tr-number" value={f.number || nextNum || ""} onChange={(e) => setF({ ...f, number: e.target.value })} />
          </div>
          <div className="space-y-1">
            <Label>Датум *</Label>
            <DateInput aria-label="Датум на пренос" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </div>
        </div>

        <div className="space-y-2">
          <Label>Што се пренесува *</Label>
          {!!from && stock && !items.length ? (
            <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">Во „{source?.name}“ нема материјал на залиха.</p>
          ) : lines.map((l) => {
            const s = l.materialId ? stockOf.get(l.materialId) : undefined;
            const have = s?.quantity ?? 0, qty = qtyOf(l), unit = s ? unitMk(s.unit) : "";
            // колку од преносот би зело од она што чека за отворени работни налози
            const eats = s && s.reserved > 0 ? Math.max(0, qty - Math.max(0, have - s.reserved)) : 0;
            return (
              <div key={l.key} className="rounded-lg border p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                    <SearchPick clearable={false} placeholder="Избери материјал" emptyText="Нема таков материјал во магацинот" value={l.materialId}
                      items={items.filter((i) => i.id === l.materialId || !lines.some((o) => o.materialId === i.id))}
                      onChange={(id) => setLine(l.key, { materialId: id })} />
                  </div>
                  <Input type="number" step="0.001" min="0" inputMode="decimal" aria-label="Количина" placeholder="количина" className="h-9 flex-1 text-right sm:w-28 sm:flex-none"
                    value={l.quantity} onChange={(e) => setLine(l.key, { quantity: e.target.value })} />
                  <span className="w-9 text-sm text-muted-foreground">{unit}</span>
                  <Button type="button" size="icon" variant="ghost" className="h-9 w-9 text-muted-foreground hover:text-red-600" aria-label="Тргни ставка"
                    onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [newLine()]))}><Trash2 className="h-4 w-4" /></Button>
                </div>
                {l.materialId && stock && (
                  qty > have + EPS ? <p className="mt-1 px-1 text-xs text-red-600 dark:text-red-400">Во магацинот има само {fmt(have)} {unit}.</p>
                  : eats > EPS ? <p className="mt-1 px-1 text-xs text-amber-700 dark:text-amber-400">{fmt(eats)} {unit} од ова се потребни за отворени работни налози, а тие издаваат од овој магацин.</p>
                  : <p className="mt-1 px-1 text-xs text-muted-foreground">Има {fmt(have)} {unit}
                    {Math.abs(qty - have) > EPS && <> · <button type="button" className="text-primary hover:underline" onClick={() => setLine(l.key, { quantity: String(have) })}>пренеси сè</button></>}</p>
                )}
              </div>
            );
          })}
          {!!items.length && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={lines.length >= items.length} onClick={() => setLines((ls) => [...ls, newLine()])}><Plus className="h-4 w-4 mr-1" />Додај ставка</Button>
              {source && !source.main && !!stock?.length && (
                <Button type="button" size="sm" variant="ghost" title="За враќање на сè што останало, пр. од градилиште"
                  onClick={() => setLines(stock.map((s) => newLine(s.materialId, String(s.quantity))))}>Додај сè од магацинот</Button>
              )}
            </div>
          )}
        </div>

        <div className="space-y-1">
          <Label htmlFor="tr-notes">Белешки</Label>
          <Textarea id="tr-notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="пр. возило, кој ја зема робата" />
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
          <p className="text-xs text-muted-foreground sm:mr-auto">{blocker ?? (short ? "Нема доволно за сите ставки — може да се зачува само како нацрт." : "")}</p>
          <Button variant="outline" disabled={!!blocker || busy} onClick={() => save(false)}>Зачувај како нацрт</Button>
          <Button disabled={!!blocker || short || busy} onClick={() => save(true)}>{busy ? "Зачувување..." : "Зачувај и потврди"}</Button>
        </div>
        <WarehousesDialog open={whOpen} onOpenChange={setWhOpen} onCreated={(id) => setF((x) => ({ ...x, to: id }))} />
      </DialogContent>
    </Dialog>
  );
}

// ---------- Еден пренос ----------
function TransferDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const { data: t, isLoading } = trpc.warehouse.transferById.useQuery({ id });
  const isDraft = t?.status === "draft";
  const { data: stock } = trpc.warehouse.transferSourceStock.useQuery({ warehouseId: t?.fromWarehouseId ?? 0 }, { enabled: isDraft });
  const { data: settings } = trpc.settings.settingsGet.useQuery();
  const [editOpen, setEditOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");

  const confirmMut = trpc.warehouse.transferConfirm.useMutation({
    onSuccess: () => toast.success("Преносот е потврден — залихата е преместена"),
    onError: (e) => toast.error(e.message),
  });
  const cancelMut = trpc.warehouse.transferCancel.useMutation({
    onSuccess: (r) => { toast.success(r.reversed ? "Преносот е сторниран — робата е вратена" : "Преносот е откажан"); setCancelOpen(false); setReason(""); },
    onError: (e) => toast.error(e.message),
  });

  const back = (
    <button onClick={onBack} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
      <ArrowLeft className="h-4 w-4" /> Назад на сите преноси
    </button>
  );
  if (!t) return <div className="space-y-4">{back}<p className="py-8 text-center text-muted-foreground">{isLoading ? "Вчитувам..." : "Преносот не постои"}</p></div>;

  const haveOf = (materialId: number) => stock?.find((s) => s.materialId === materialId)?.quantity ?? 0;
  const value = t.items.reduce((s, i) => s + i.quantity * (i.unitCost ?? 0), 0);
  const withNotes = t.items.some((i) => i.notes);

  return (
    <div className="space-y-4">
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold">Пренос {t.transferNumber}</h3>
            <StatusBadge t={t} />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm">{t.fromName} <ArrowRight className="h-4 w-4 text-muted-foreground" aria-label="во" /> <b>{t.toName}</b></p>
          <p className="text-sm text-muted-foreground">{formatDate(t.transferDate)}</p>
          {t.notes && <p className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{t.notes}</p>}
        </div>
        {t.status !== "cancelled" && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => printStockTransfer(t, settings)}><Printer className="h-4 w-4 mr-2" />Печати</Button>
            {isDraft && <Button variant="outline" onClick={() => setEditOpen(true)}><Pencil className="h-4 w-4 mr-2" />Уреди</Button>}
            <Button variant="outline" className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300" onClick={() => setCancelOpen(true)}>
              {isDraft ? <><XCircle className="h-4 w-4 mr-2" />Откажи</> : <><Undo2 className="h-4 w-4 mr-2" />Сторнирај</>}
            </Button>
            {isDraft && (
              <Button className="bg-emerald-600 hover:bg-emerald-700 text-white" disabled={confirmMut.isPending} onClick={() => confirmMut.mutate({ id })}>
                <CheckCircle2 className="h-4 w-4 mr-2" />{confirmMut.isPending ? "Се потврдува..." : "Потврди пренос"}
              </Button>
            )}
          </div>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Материјал</TableHead>
                <TableHead className="text-right">Количина</TableHead>
                {isDraft ? <TableHead className="text-right">Има во магацинот</TableHead> : <>
                  <TableHead className="hidden text-right sm:table-cell">Набавна цена</TableHead><TableHead className="text-right">Вредност</TableHead></>}
                {withNotes && <TableHead>Белешка</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.items.map((i) => (
                <TableRow key={i.id}>
                  <TableCell className="whitespace-normal">
                    <div className="text-sm font-medium">{i.materialName}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">{i.materialCode}</div>
                  </TableCell>
                  <TableCell className="text-right text-sm whitespace-nowrap">{fmt(i.quantity)} {unitMk(i.unit)}</TableCell>
                  {isDraft ? (
                    <TableCell className={`text-right text-sm whitespace-nowrap ${stock && haveOf(i.materialId) < i.quantity - EPS ? "font-semibold text-red-600 dark:text-red-400" : "text-muted-foreground"}`}>
                      {stock ? `${fmt(haveOf(i.materialId))} ${unitMk(i.unit)}` : "…"}
                    </TableCell>
                  ) : <>
                    <TableCell className="hidden text-right text-sm text-muted-foreground whitespace-nowrap sm:table-cell">{i.unitCost == null ? "-" : `${fmt(i.unitCost, 2)} ден.`}</TableCell>
                    <TableCell className="text-right text-sm whitespace-nowrap">{i.unitCost == null ? "-" : `${fmt(i.quantity * i.unitCost, 2)} ден.`}</TableCell>
                  </>}
                  {withNotes && <TableCell className="whitespace-normal text-sm text-muted-foreground">{i.notes}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {t.status === "confirmed" && value > 0 && (
        <p className="text-right text-sm">Пренесена вредност: <b>{fmt(value, 2)} ден.</b><span className="block text-xs text-muted-foreground">Вкупната вредност на залихата не се менува.</span></p>
      )}

      {editOpen && <TransferForm edit={t} onClose={() => setEditOpen(false)} onSaved={() => setEditOpen(false)} />}
      <Dialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{isDraft ? "Откажи" : "Сторнирај"} пренос {t.transferNumber}</DialogTitle>
            <DialogDescription>{isDraft ? "Залихата не се менува. Преносот останува во списокот како откажан."
              : `Робата се враќа од „${t.toName}“ во „${t.fromName}“. Преносот останува во списокот како сторниран.`}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor="tr-reason">Причина</Label>
            <Input id="tr-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="пр. погрешен магацин" />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setCancelOpen(false)}>Назад</Button>
            <Button variant="destructive" disabled={cancelMut.isPending} onClick={() => cancelMut.mutate({ id, reason: reason || undefined })}>
              {cancelMut.isPending ? "Се зачувува..." : isDraft ? "Откажи пренос" : "Сторнирај пренос"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------- Список на преноси ----------
export default function StockTransferTab({ openId }: { openId?: number }) {
  const [selected, setSelected] = useState<number | null>(openId ?? null);
  const [createOpen, setCreateOpen] = useState(false);
  const [whOpen, setWhOpen] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const { data: transfers, isLoading } = trpc.warehouse.transferList.useQuery();

  if (selected) return <TransferDetail key={selected} id={selected} onBack={() => setSelected(null)} />;

  const list = (transfers ?? []).filter((t) => filter === "all" || t.status === filter);
  const n = (k: string) => (transfers ?? []).filter((t) => k === "all" || t.status === k).length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted-foreground">Материјал од еден во друг магацин или на градилиште. Атестите одат со робата, а вкупната залиха останува иста.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setWhOpen(true)}><Warehouse className="h-4 w-4 mr-2" />Магацини</Button>
          <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4 mr-2" />Нов пренос</Button>
        </div>
      </div>

      {!!transfers?.length && (
        <div className="flex flex-wrap gap-1">
          {FILTERS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}
              className={`rounded-full border px-3 py-1 text-xs ${filter === k ? "border-primary bg-primary/10 font-medium text-primary" : "text-muted-foreground hover:bg-muted"}`}>{label} ({n(k)})</button>
          ))}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Број</TableHead>
                <TableHead className="hidden sm:table-cell">Датум</TableHead>
                <TableHead>Од → во</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Ставки</TableHead>
                <TableHead>Статус</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">Вчитувам...</TableCell></TableRow>
              ) : !transfers?.length ? (
                <TableRow><TableCell colSpan={5} className="whitespace-normal text-center py-12 text-muted-foreground">
                  <ArrowLeftRight className="h-8 w-8 mx-auto mb-2 text-muted-foreground/50" />Нема преноси. Кликни „Нов пренос“ за да префрлиш материјал во друг магацин.
                </TableCell></TableRow>
              ) : !list.length ? (
                <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">Нема преноси со овој статус</TableCell></TableRow>
              ) : list.map((t) => (
                <TableRow key={t.id} className="cursor-pointer" onClick={() => setSelected(t.id)}>
                  <TableCell>
                    <button type="button" className="font-mono text-sm hover:underline" onClick={() => setSelected(t.id)}>{t.transferNumber}</button>
                    <div className="text-xs text-muted-foreground sm:hidden">{formatDate(t.transferDate)}</div>
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{formatDate(t.transferDate)}</TableCell>
                  <TableCell className="whitespace-normal text-sm">{t.fromName} <span className="text-muted-foreground">→</span> <span className="font-medium">{t.toName}</span></TableCell>
                  <TableCell className="hidden text-right text-sm sm:table-cell">{t.itemCount}</TableCell>
                  <TableCell><StatusBadge t={t} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {createOpen && <TransferForm onClose={() => setCreateOpen(false)} onSaved={(id) => { setCreateOpen(false); setSelected(id); }} />}
      <WarehousesDialog open={whOpen} onOpenChange={setWhOpen} />
    </div>
  );
}
