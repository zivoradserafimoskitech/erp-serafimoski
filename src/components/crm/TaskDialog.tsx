import { useMemo, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import SearchPick from "@/components/SearchPick";
import { toast } from "sonner";
import { todayIso } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { ACT_META, PeopleDatalist, type ActivityRow } from "./shared";

/** Нова или постоечка задача, односно белешка од разговор: клиент, контакт лице, потенцијална продажба, рок и извршител. */
export function TaskDialog({ row, onClose }: { row?: ActivityRow; onClose: () => void }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const [f, setF] = useState({
    kind: row?.kind ?? "task", subject: row?.subject ?? "", notes: row?.notes ?? "", dueDate: row ? row.dueDate ?? "" : todayIso(), assignee: row?.assignee ?? "",
    customerId: row?.customerId ?? null, contactId: row?.contactId ?? null, opportunityId: row?.opportunityId ?? null,
  });
  const isTask = f.kind === "task";
  const { data: customers } = trpc.crm.firmList.useQuery({ inactive: false });
  const { data: contacts } = trpc.crm.contactList.useQuery({ customerId: f.customerId! }, { enabled: !!f.customerId });
  const { data: deals } = trpc.crm.oppList.useQuery({ customerId: f.customerId!, includeClosed: !!row }, { enabled: !!f.customerId });
  const items = useMemo(() => {
    const list = (customers ?? []).map((c) => ({ id: c.id, label: c.name, sub: c.city ?? null }));
    if (row?.customerId && !list.some((c) => c.id === row.customerId)) list.unshift({ id: row.customerId, label: row.customer ?? "", sub: null });
    return list;
  }, [customers, row]);
  const after = (text: string) => { toast.success(text); utils.crm.invalidate(); onClose(); };
  const save = trpc.crm.activityUpsert.useMutation({ onSuccess: () => after(isTask ? "Задачата е зачувана" : "Запишано"), onError: (e) => toast.error(e.message) });
  const del = trpc.crm.activityDelete.useMutation({ onSuccess: () => after("Избришано"), onError: (e) => toast.error(e.message) });
  const ready = !!f.customerId && f.subject.trim().length >= 2 && !save.isPending;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // прозорецот може да е отворен од друг формулар
    if (!ready) return;
    save.mutate({
      id: row?.id, customerId: f.customerId, contactId: f.contactId, opportunityId: f.opportunityId, quotationId: row?.quotationId ?? null, kind: f.kind as any,
      subject: f.subject.trim(), notes: f.notes.trim() || null, dueDate: isTask ? f.dueDate || null : null, assignee: isTask ? f.assignee.trim() || null : null, done: isTask ? !!row?.doneAt : undefined,
    });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>{row ? (isTask ? "Измени задача" : "Измени запис") : "Нова задача"}</DialogTitle>
        <DialogDescription className="sr-only">Што треба да се направи, до кога и за кој клиент</DialogDescription>
        <form onSubmit={submit} className="space-y-4">
          <fieldset disabled={!can("crm.activityUpsert")} className="grid min-w-0 grid-cols-2 gap-3">
            <div className="space-y-1"><Label>Вид</Label>
              <Select value={f.kind} onValueChange={(v) => setF({ ...f, kind: v })} disabled={!!row?.auto}><SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(ACT_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent></Select></div>
            {isTask && <div className="space-y-1"><Label>Рок</Label><DateInput value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>}
            <div className="col-span-2 space-y-1"><Label htmlFor="task-subject">{isTask ? "Што треба да се направи *" : "Што е разговарано или договорено *"}</Label>
              <Input id="task-subject" autoFocus={!row} value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder={isTask ? "пр. Јави се за мерките" : "пр. Бараат понуда до петок"} /></div>
            <div className="col-span-2 space-y-1"><Label>Клиент *</Label>
              <SearchPick items={items} value={f.customerId} onChange={(v) => setF({ ...f, customerId: v, contactId: null, opportunityId: null })} placeholder="Избери клиент" /></div>
            <div className="min-w-0 space-y-1 max-sm:col-span-2"><Label>Контакт лице</Label>
              <Select value={f.contactId ? String(f.contactId) : "none"} onValueChange={(v) => setF({ ...f, contactId: v === "none" ? null : Number(v) })} disabled={!f.customerId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="none">—</SelectItem>{(contacts ?? []).map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}</SelectContent></Select></div>
            <div className="min-w-0 space-y-1 max-sm:col-span-2"><Label>Потенцијална продажба</Label>
              <Select value={f.opportunityId ? String(f.opportunityId) : "none"} onValueChange={(v) => setF({ ...f, opportunityId: v === "none" ? null : Number(v) })} disabled={!f.customerId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="none">—</SelectItem>{(deals ?? []).map((d) => <SelectItem key={d.id} value={String(d.id)}>{d.title}</SelectItem>)}</SelectContent></Select></div>
            {isTask && <div className="col-span-2 space-y-1"><Label htmlFor="task-who">Кој треба да ја заврши</Label>
              <Input id="task-who" list="crm-people-task" value={f.assignee} onChange={(e) => setF({ ...f, assignee: e.target.value })} placeholder="Празно: јас" /><PeopleDatalist id="crm-people-task" /></div>}
            <div className="col-span-2 space-y-1"><Label htmlFor="task-notes">Детали</Label><Textarea id="task-notes" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
          </fieldset>
          <div className="flex flex-wrap justify-end gap-2">
            {row && can("crm.activityDelete") && <Button type="button" variant="ghost" className="mr-auto text-red-600" disabled={del.isPending} onClick={() => { if (confirm("Да се избрише записот?")) del.mutate({ id: row.id }); }}>Избриши</Button>}
            <Button type="button" variant="outline" onClick={onClose}>Затвори</Button>
            {can("crm.activityUpsert") && <Button type="submit" disabled={!ready}>Зачувај</Button>}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
