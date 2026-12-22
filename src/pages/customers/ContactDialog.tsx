import { useMemo, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import SearchPick from "@/components/SearchPick";
import { toast } from "sonner";
import { useRole } from "@/lib/use-role";
import { validEmail } from "./CustomerDialog";

export type ContactForm = { id?: number; customerId: number | null; name: string; position: string; email: string; phone: string; isPrimary: boolean; notes: string };
export const emptyContact = (customerId: number | null = null, name = ""): ContactForm => ({ customerId, name, position: "", email: "", phone: "", isPrimary: false, notes: "" });
export const contactForm = (c: { id: number; customerId: number; name: string; position: string | null; email: string | null; phone: string | null; isPrimary: boolean; notes: string | null }): ContactForm =>
  ({ id: c.id, customerId: c.customerId, name: c.name, position: c.position ?? "", email: c.email ?? "", phone: c.phone ?? "", isPrimary: c.isPrimary, notes: c.notes ?? "" });

/** Контакт лице кај клиент. */
export function ContactDialog({ initial, lockCustomer, onClose, onSaved, onDeleted }: {
  initial: ContactForm; lockCustomer?: boolean; onClose: () => void; onSaved?: (id: number) => void; onDeleted?: () => void;
}) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const [f, setF] = useState<ContactForm>(initial);
  const { data: customers } = trpc.crm.firmList.useQuery({ inactive: false }, { enabled: !lockCustomer });
  const items = useMemo(() => (customers ?? []).map((c) => ({ id: c.id, label: c.name, sub: c.city ?? null })), [customers]);
  const refresh = () => { utils.crm.invalidate(); utils.customers.invalidate(); };
  const save = trpc.crm.contactSave.useMutation({ onSuccess: (r) => { toast.success("Контактот е зачуван"); refresh(); onClose(); onSaved?.(r.id); }, onError: (e) => toast.error(e.message) });
  const del = trpc.crm.contactDelete.useMutation({ onSuccess: () => { toast.success("Контактот е избришан"); onClose(); onDeleted?.(); refresh(); }, onError: (e) => toast.error(e.message) });
  const ready = !!f.customerId && f.name.trim().length >= 2 && validEmail(f.email) && !save.isPending;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // прозорецот може да е отворен од друг формулар
    if (ready) save.mutate({ id: f.id, customerId: f.customerId!, name: f.name.trim(), position: f.position.trim() || null, email: f.email.trim() || null, phone: f.phone.trim() || null, isPrimary: f.isPrimary, notes: f.notes.trim() || null });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>{f.id ? "Измени контакт лице" : "Ново контакт лице"}</DialogTitle>
        <DialogDescription className="sr-only">Име, позиција, е-пошта и телефон</DialogDescription>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {!lockCustomer && (
              <div className="space-y-1 sm:col-span-2"><Label>Клиент *</Label><SearchPick items={items} value={f.customerId} onChange={(v) => setF({ ...f, customerId: v })} placeholder="Избери клиент" /></div>
            )}
            <div className="space-y-1"><Label htmlFor="contact-name">Име и презиме *</Label><Input id="contact-name" autoFocus={!f.id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="contact-position">Позиција</Label><Input id="contact-position" value={f.position} onChange={(e) => setF({ ...f, position: e.target.value })} placeholder="пр. Набавка, Управител" /></div>
            <div className="space-y-1"><Label htmlFor="contact-email">Е-пошта</Label><Input id="contact-email" type="email" aria-invalid={!validEmail(f.email)} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="contact-phone">Телефон</Label><Input id="contact-phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
            <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" className="mt-0.5" checked={f.isPrimary} onChange={(e) => setF({ ...f, isPrimary: e.target.checked })} />Главен контакт: прв се предлага кога се праќа понуда</label>
            <div className="space-y-1 sm:col-span-2"><Label htmlFor="contact-notes">Белешка</Label><Textarea id="contact-notes" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            {!!f.id && can("crm.contactDelete") && <Button type="button" variant="ghost" className="mr-auto text-red-600" disabled={del.isPending} onClick={() => { if (confirm(`Да се избрише контактот „${f.name}“?`)) del.mutate({ id: f.id! }); }}>Избриши</Button>}
            <Button type="button" variant="outline" onClick={onClose}>Затвори</Button>
            {can("crm.contactSave") && <Button type="submit" disabled={!ready}>Зачувај</Button>}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
