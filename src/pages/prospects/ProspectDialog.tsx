import { useState } from "react";
import { Link } from "react-router";
import { CircleDot, Pencil, Phone, StickyNote, Trash2 } from "lucide-react";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { day, money } from "@/components/crm/shared";
import { toast } from "sonner";
import { formatDateTime } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { FIND_LABEL, type FindKind } from "@contracts/prospects";
import { activityLabel, amountText, CallDate, ContactLine, Deadline, KindBadge, Meta, OutLink, placeOf, SourceLink, StatusBadge } from "./shared";
import CallDialog from "./CallDialog";
import ConvertDialog from "./ConvertDialog";
import ProspectForm from "./ProspectForm";

type Full = RouterOutputs["prospects"]["prospectById"];

/** Сè за една фирма: зошто е тука, контакт, историја и што понатаму. */
export default function ProspectDialog({ id, onClose, onOpen }: { id: number; onClose: () => void; onOpen: (id: number) => void }) {
  const { data: p, error } = trpc.prospects.prospectById.useQuery({ id }, { retry: false });
  const [edit, setEdit] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <div className="space-y-1 pr-6">
          <DialogTitle className="leading-snug">{p ? (edit ? `Измени: ${p.name}` : p.name) : "Можен клиент"}</DialogTitle>
          <DialogDescription className={p && !edit ? undefined : "sr-only"}>{p ? [p.legalName && p.legalName !== p.name ? p.legalName : null, activityLabel(p.activity), placeOf(p), p.address].filter(Boolean).join(" · ") || "Можен клиент" : "Податоци за можен клиент"}</DialogDescription>
        </div>
        {error ? <p className="py-4 text-sm text-red-600">{error.message}</p> : !p ? <LoadingBlock /> : edit ? <ProspectForm key={p.id} row={p} onDone={() => setEdit(false)} onCancel={() => setEdit(false)} onOpen={onOpen} /> : <Details key={p.id} p={p} onEdit={() => setEdit(true)} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function Details({ p, onEdit, onClose }: { p: Full; onEdit: () => void; onClose: () => void }) {
  const { can } = useRole();
  const [note, setNote] = useState("");
  const [dialog, setDialog] = useState<"call" | "convert" | null>(null);
  const fail = (e: { message: string }) => { toast.error(e.message); };
  const move = trpc.prospects.prospectMove.useMutation({ onError: fail });
  const addNote = trpc.prospects.prospectNote.useMutation({ onSuccess: () => { setNote(""); toast.success("Запишано"); }, onError: fail });
  const del = trpc.prospects.prospectDelete.useMutation({ onSuccess: () => { toast.success("Избришана"); onClose(); }, onError: fail });
  const go = (status: "todo" | "no", text: string) => move.mutate({ ids: [p.id], status }, { onSuccess: () => { toast.success(text); if (status === "no") onClose(); } });
  const working = p.status === "todo" || p.status === "contacted", canWork = can("prospects.prospectMove");
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"><StatusBadge status={p.status} />{working && <CallDate date={p.nextDate} />}{p.owner && <span className="text-muted-foreground">се јавува: {p.owner}</span>}</p>
        <ContactLine f={p} />
        {(p.taxNo || p.regNo) && <Meta>{[p.taxNo && `даночен број ${p.taxNo}`, p.regNo && `матичен број ${p.regNo}`]}</Meta>}
      </div>
      {(p.reason || p.reasonUrl) && (
        <div className="space-y-1.5 rounded-md border bg-gray-50 px-3.5 py-3">
          <KindBadge kind={p.kind} />
          {p.reason && <p className="text-sm">{p.reason}</p>}
          <Meta>{[p.deadline && <Deadline key="d" date={p.deadline} />, amountText(p), p.reasonUrl && <SourceLink key="s" kind={p.kind} url={p.reasonUrl} />]}</Meta>
        </div>
      )}
      {p.customerId && <p className="text-sm">Клиент: <Link className="font-medium text-primary hover:underline" to={`/klienti/${p.customerId}`}>{p.customer}</Link>{p.opportunityId && <> · <Link className="text-primary hover:underline" to={`/crm?deal=${p.opportunityId}`}>потенцијална продажба</Link></>}</p>}
      {p.notes && <p className="whitespace-pre-line text-sm">{p.notes}</p>}
      {canWork && (
        <div className="flex flex-wrap gap-2">
          {working ? <Button onClick={() => setDialog("call")}><Phone />Запиши јавување</Button> : p.status !== "client" && <Button disabled={move.isPending} onClick={() => go("todo", "На списокот")}>{p.status === "new" ? "На список" : "Врати на списокот"}</Button>}
          {p.status !== "client" && <Button variant="outline" onClick={() => setDialog("convert")}>Стана клиент</Button>}
          {p.status !== "no" && p.status !== "client" && <Button variant="outline" disabled={move.isPending} onClick={() => go("no", p.type === "institution" ? "Тргната. Со нов оглас пак ќе се предложи." : "Фирмата нема повеќе да се предлага")}>Не е за нас</Button>}
          <Button variant="ghost" className="px-2.5" onClick={onEdit}><Pencil />Измени</Button>
          {can("prospects.prospectDelete") && <Button variant="ghost" size="icon" className="text-red-600" aria-label="Избриши" title="Избриши" disabled={del.isPending} onClick={() => { if (confirm(`Да се избрише „${p.name}“ со историјата? Избришана фирма програмата може пак да ја предложи.`)) del.mutate({ id: p.id }); }}><Trash2 /></Button>}
        </div>
      )}
      <div className="space-y-3 border-t pt-4">
        <p className="font-display text-[15px] font-semibold">Историја</p>
        {can("prospects.prospectNote") && (
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (note.trim()) addNote.mutate({ id: p.id, text: note.trim() }); }}>
            <Input aria-label="Белешка" placeholder="Напиши белешка" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            <Button type="submit" variant="outline" disabled={!note.trim() || addNote.isPending}>Запиши</Button>
          </form>
        )}
        <ul className="divide-y">
          {p.events.map((e) => {
            const found = e.kind in FIND_LABEL, Icon = e.kind === "call" ? Phone : e.kind === "note" ? StickyNote : CircleDot;
            return (
              <li key={e.id} className="flex items-start gap-3 py-2.5">
                <Icon className="mt-0.5 size-4 shrink-0 text-gray-400" />
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-line text-sm">{found && <span className="font-medium">{FIND_LABEL[e.kind as FindKind].label}: </span>}{e.text}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{[formatDateTime(e.at), e.by].filter(Boolean).join(" · ")}{e.deadline && ` · рок ${day(e.deadline)}`}{e.amount ? ` · ${money(e.amount, e.currency)}` : ""}{e.url && <> · <OutLink href={e.url}>извор</OutLink></>}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {dialog === "call" && <CallDialog firm={p} onClose={() => setDialog(null)} onConvert={can("prospects.prospectConvert") ? () => setDialog("convert") : null} />}
      {dialog === "convert" && <ConvertDialog id={p.id} onClose={() => setDialog(null)} />}
    </div>
  );
}
