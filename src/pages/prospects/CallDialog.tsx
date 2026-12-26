import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn, todayIso } from "@/lib/utils";
import { day } from "@/components/crm/shared";
import { CALL_OUTCOMES, workDayAfter, type CallOutcome } from "@contracts/prospects";
import { ContactLine } from "./shared";

type Firm = React.ComponentProps<typeof ContactLine>["f"] & { id: number; type: "firm" | "institution" };

/** Што излезе од јавувањето. Следниот датум се предлага според исходот, а може да се смени. */
export default function CallDialog({ firm, onClose, onConvert }: { firm: Firm; onClose: () => void; onConvert: (() => void) | null }) {
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [note, setNote] = useState("");
  const [next, setNext] = useState("");
  const save = trpc.prospects.prospectCall.useMutation();
  const submit = (convert: boolean) => {
    if (!outcome) return;
    save.mutate({ id: firm.id, outcome, note: note.trim() || null, nextDate: next || null }, {
      onSuccess: () => { toast.success(outcome === "no" ? "Тргната од списокот" : next ? `Запишано. Следно јавување: ${day(next)}` : "Запишано"); onClose(); if (convert) onConvert?.(); },
      onError: (e) => toast.error(e.message),
    });
  };
  const pick = (k: CallOutcome) => { setOutcome(k); const d = CALL_OUTCOMES[k].days; setNext(d === null ? "" : workDayAfter(todayIso(), d)); };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>Јавување: {firm.name}</DialogTitle>
        <DialogDescription className="sr-only">Исход од јавувањето, белешка и следен датум</DialogDescription>
        <ContactLine f={firm} />
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); submit(false); }}>
          <div className="space-y-1.5"><Label>Како заврши *</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(Object.keys(CALL_OUTCOMES) as CallOutcome[]).map((k) => (
                <button key={k} type="button" aria-pressed={outcome === k} onClick={() => pick(k)}
                  className={cn("rounded-md border px-3 py-2 text-left text-sm transition-colors", outcome === k ? "border-primary bg-primary/10 font-medium text-primary" : "bg-card hover:bg-gray-50")}>{CALL_OUTCOMES[k].label}</button>
              ))}
            </div></div>
          <div className="space-y-1"><Label htmlFor="call-note">Белешка</Label><Textarea id="call-note" rows={3} maxLength={900} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Со кого разговаравте и што рекоа" /></div>
          {outcome && (outcome === "no"
            ? <p className="text-sm text-muted-foreground">{firm.type === "institution" ? "Се трга од списокот. Ако објават нов оглас, пак ќе се предложи." : "Се трга од списокот и нема повеќе да се предлага."}</p>
            : <div className="space-y-1"><Label htmlFor="call-next">Кога да се јавиш пак</Label><DateInput id="call-next" className="w-44" min={todayIso()} value={next} onChange={(e) => setNext(e.target.value)} /></div>)}
          <div className="flex flex-wrap justify-end gap-2">
            {onConvert && outcome === "interested" && <Button type="button" variant="ghost" className="mr-auto" disabled={save.isPending} onClick={() => submit(true)}>Зачувај и внеси како клиент</Button>}
            <Button type="button" variant="outline" onClick={onClose}>Откажи</Button>
            <Button type="submit" disabled={!outcome || save.isPending}>Зачувај</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
