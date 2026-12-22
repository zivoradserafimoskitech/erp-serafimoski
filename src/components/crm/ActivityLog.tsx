import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { cn, formatDateTime, todayIso } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { Pencil, StickyNote } from "lucide-react";
import { ACT_META, ActivityLinks, day, DoneButton, PeopleDatalist, type ActivityRow } from "./shared";
import { TaskDialog } from "./TaskDialog";

/** Белешки и задачи по ред, најновото прво. */
export function ActivityTimeline({ rows, showLinks = true, empty = "Уште нема белешки ни задачи" }: { rows: ActivityRow[] | undefined; showLinks?: boolean; empty?: string }) {
  const { can } = useRole();
  const [edit, setEdit] = useState<ActivityRow | null>(null);
  if (!rows) return null;
  if (!rows.length) return <p className="py-6 text-center text-sm text-gray-400">{empty}</p>;
  const today = todayIso();
  return (
    <>
      <ul className="divide-y">
        {rows.map((a) => {
          const isTask = a.kind === "task";
          const I = ACT_META[a.kind]?.icon ?? StickyNote;
          return (
            <li key={a.id} className="group flex items-start gap-3 py-2.5">
              {isTask ? <DoneButton a={a} /> : <span className="mt-0.5 grid w-5 shrink-0 place-items-center text-gray-400"><I className="size-[18px]" aria-label={ACT_META[a.kind]?.label} /></span>}
              <div className="min-w-0 flex-1">
                <p className={cn("text-sm", isTask && a.doneAt && "text-gray-500 line-through")}>{a.subject}</p>
                {a.notes && <p className="mt-0.5 line-clamp-4 whitespace-pre-line text-[13px] text-muted-foreground">{a.notes}</p>}
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {isTask && a.dueDate && <><span className={cn(!a.doneAt && a.dueDate < today && "font-semibold text-red-600")}>рок {day(a.dueDate)}</span> · </>}
                  {isTask && a.assignee && <>{a.assignee} · </>}
                  {isTask ? "внесена" : ACT_META[a.kind]?.label} {formatDateTime(a.createdAt)}{a.auto ? " автоматски" : a.createdBy ? ` · ${a.createdBy}` : ""}
                  {showLinks && (a.customerId || a.contactId || a.opportunityId) && <> · <ActivityLinks a={a} /></>}
                </p>
              </div>
              {can("crm.activityUpsert") && !(a.auto && !isTask) && (
                <Button variant="ghost" size="icon-sm" className="shrink-0 text-gray-400 hover:text-foreground" title="Измени" aria-label={`Измени: ${a.subject}`} onClick={() => setEdit(a)}><Pencil className="size-3.5" /></Button>
              )}
            </li>
          );
        })}
      </ul>
      {edit && <TaskDialog row={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

/** Брз внес на разговор, белешка или задача за клиент, контакт лице или потенцијална продажба. */
export function ActivityQuickAdd({ customerId, contactId, opportunityId, contacts }: {
  customerId?: number | null; contactId?: number | null; opportunityId?: number | null; contacts?: { id: number; name: string }[];
}) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const empty = { subject: "", notes: "", dueDate: "", assignee: "" };
  const [a, setA] = useState({ kind: "call", ...empty, contactId: contactId ?? null });
  const isTask = a.kind === "task";
  const add = trpc.crm.activityUpsert.useMutation({
    onSuccess: () => { toast.success(isTask ? "Задачата е додадена" : "Запишано"); setA({ ...a, ...empty }); utils.crm.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  if (!can("crm.activityUpsert")) return null;
  const ready = a.subject.trim().length >= 2 && !add.isPending;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    add.mutate({
      customerId: customerId ?? null, contactId: contactId ?? a.contactId, opportunityId: opportunityId ?? null, kind: a.kind as any,
      subject: a.subject.trim(), notes: a.notes.trim() || null, dueDate: isTask ? a.dueDate || todayIso() : null, assignee: isTask ? a.assignee.trim() || null : null,
    });
  };
  return (
    <form onSubmit={submit} className="space-y-2 rounded-md border bg-gray-50 p-2.5">
      <div className="flex flex-wrap gap-2">
        <Select value={a.kind} onValueChange={(v) => setA({ ...a, kind: v })}>
          <SelectTrigger className="w-32 bg-card" aria-label="Вид"><SelectValue /></SelectTrigger>
          <SelectContent>{Object.entries(ACT_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
        </Select>
        <Input className="min-w-[12rem] flex-1 bg-card" aria-label={isTask ? "Што треба да се направи" : "Што е договорено"} placeholder={isTask ? "Што треба да се направи" : "Што е разговарано или договорено"} value={a.subject} onChange={(e) => setA({ ...a, subject: e.target.value })} />
      </div>
      <div className="flex flex-wrap gap-2">
        {isTask && (
          <>
            <DateInput className="w-40 bg-card" aria-label="Рок" value={a.dueDate} onChange={(e) => setA({ ...a, dueDate: e.target.value })} placeholder="Рок (празно: денес)" />
            <Input className="w-44 bg-card" list="crm-people-quick" aria-label="Кој треба да ја заврши" placeholder="Кој (празно: јас)" value={a.assignee} onChange={(e) => setA({ ...a, assignee: e.target.value })} />
            <PeopleDatalist id="crm-people-quick" />
          </>
        )}
        {!!contacts?.length && !contactId && (
          <Select value={a.contactId ? String(a.contactId) : "none"} onValueChange={(v) => setA({ ...a, contactId: v === "none" ? null : Number(v) })}>
            <SelectTrigger className="w-44 bg-card" aria-label="Контакт лице"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="none">Со кого?</SelectItem>{contacts.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <Input className="min-w-[10rem] flex-1 bg-card" aria-label="Белешка" placeholder="Детали (по желба)" value={a.notes} onChange={(e) => setA({ ...a, notes: e.target.value })} />
        <Button type="submit" disabled={!ready}>Запиши</Button>
      </div>
    </form>
  );
}
