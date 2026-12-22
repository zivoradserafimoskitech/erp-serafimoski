import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { LOST_REASONS } from "@contracts/crm";
import { quoteChangedText } from "./deal";

export function LostReasonSelect({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}><SelectValue placeholder="Избери причина" /></SelectTrigger>
      <SelectContent>{Object.entries(LOST_REASONS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
    </Select>
  );
}

/** Изгубена продажба: причината се внесува веднаш, за да се гледа зошто губиме. */
export default function LostDialog({ deal, onClose, onDone }: { deal: { id: number; title: string }; onClose: () => void; onDone: () => void }) {
  const utils = trpc.useUtils();
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const move = trpc.crm.dealMove.useMutation({
    onSuccess: async (r) => {
      toast.success(`Означена како изгубена: ${deal.title}`, { description: quoteChangedText(r.quote) });
      await utils.crm.invalidate();
      onDone();
    },
    onError: (e) => toast.error(e.message),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // прозорецот може да е отворен од друг формулар
    if (reason) move.mutate({ id: deal.id, stage: "lost", lostReason: reason, lostNote: note.trim() || null });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogTitle>Изгубена: {deal.title}</DialogTitle>
        <DialogDescription>Причината влегува во „Зошто губиме“. Ако има понуда, и таа станува „Одбиена“.</DialogDescription>
        <form onSubmit={submit} className="space-y-3">
          <div className="space-y-1"><Label htmlFor="lost-reason">Зошто е изгубена *</Label><LostReasonSelect id="lost-reason" value={reason} onChange={setReason} /></div>
          <div className="space-y-1"><Label htmlFor="lost-note">Белешка</Label><Textarea id="lost-note" rows={2} placeholder="пр. конкурентот понудил 10% поевтино" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Откажи</Button>
            <Button type="submit" disabled={!reason || move.isPending}>Означи како изгубена</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
