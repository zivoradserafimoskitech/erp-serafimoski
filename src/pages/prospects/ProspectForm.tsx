import { useState } from "react";
import { Link } from "react-router";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PeopleDatalist } from "@/components/crm/shared";
import { toast } from "sonner";
import { todayIso } from "@/lib/utils";
import { validEmail } from "@/pages/customers/CustomerDialog";
import { ACTIVITIES, ACTIVITY_KEYS, COUNTRY_CODES, countryLabel, PROSPECT_LABEL, type ActivityKey } from "@contracts/prospects";

type Full = RouterOutputs["prospects"]["prospectById"];
type Duplicate = NonNullable<RouterOutputs["prospects"]["prospectSave"]["duplicate"]>;
const FIELDS = ["name", "legalName", "contactPerson", "phone", "email", "website", "city", "address", "taxNo", "regNo", "reason", "owner", "notes"] as const;
type Field = (typeof FIELDS)[number];

/** Податоци за можен клиент: нов рачен внес или измена. Ако фирмата веќе ја има, прво се покажува која е. */
export default function ProspectForm({ row, onDone, onCancel, onOpen }: { row?: Full; onDone: (id: number) => void; onCancel: () => void; onOpen: (id: number) => void }) {
  const [f, setF] = useState(() => ({
    ...(Object.fromEntries(FIELDS.map((k) => [k, row?.[k] ?? ""])) as Record<Field, string>), country: row?.country ?? "MK", activity: (row?.activity ?? "") as ActivityKey | "", nextDate: row ? row.nextDate ?? "" : todayIso(),
  }));
  const [dup, setDup] = useState<Duplicate | null>(null);
  const save = trpc.prospects.prospectSave.useMutation({
    onSuccess: (r) => { if (r.duplicate) { setDup(r.duplicate); return; } toast.success(row ? "Зачувано" : "Додадена на списокот"); onDone(r.id!); },
    onError: (e) => toast.error(e.message),
  });
  const ready = f.name.trim().length >= 2 && validEmail(f.email) && !save.isPending;
  const send = (force: boolean) => save.mutate({ ...(Object.fromEntries(FIELDS.map((k) => [k, f[k].trim() || null])) as Record<Field, string | null>), name: f.name.trim(), id: row?.id, force, country: f.country, activity: f.activity || null, nextDate: f.nextDate || null });
  const text = (k: Field, label: string, props: React.ComponentProps<typeof Input> = {}, wide = false) => (
    <div className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}><Label htmlFor={`pr-${k}`}>{label}</Label><Input id={`pr-${k}`} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); setDup(null); }} {...props} /></div>
  );
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (ready) send(false); }}>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {text("name", "Име на фирмата *", { autoFocus: !row, maxLength: 255 }, true)}
        {text("contactPerson", "Контакт лице", { placeholder: "Име и презиме" })}
        {text("phone", "Телефон", { type: "tel" })}
        {text("email", "Е-пошта", { type: "email", "aria-invalid": !validEmail(f.email) })}
        {text("website", "Веб-страница")}
        {text("city", "Место")}
        <div className="min-w-0 space-y-1"><Label>Држава</Label>
          <Select value={f.country} onValueChange={(v) => setF({ ...f, country: v })}><SelectTrigger className="w-full" aria-label="Држава"><SelectValue /></SelectTrigger>
            <SelectContent>{[...new Set([...COUNTRY_CODES, f.country])].map((c) => <SelectItem key={c} value={c}>{countryLabel(c)}</SelectItem>)}</SelectContent></Select></div>
        {text("address", "Адреса", {}, true)}
        <div className="min-w-0 space-y-1"><Label>Дејност</Label>
          <Select value={f.activity || "none"} onValueChange={(v) => setF({ ...f, activity: v === "none" ? "" : (v as ActivityKey) })}><SelectTrigger className="w-full" aria-label="Дејност"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="none">Непозната</SelectItem>{ACTIVITY_KEYS.map((a) => <SelectItem key={a} value={a}>{ACTIVITIES[a].label}</SelectItem>)}</SelectContent></Select></div>
        {text("legalName", "Полн назив")}
        {text("taxNo", "Даночен број")}
        {text("regNo", "Матичен број")}
        {text("reason", "Зошто е можен клиент", { placeholder: "пр. Градат нов погон и бараат огради", maxLength: 500 }, true)}
        {text("owner", "Кој се јавува", { list: "crm-people-prospect", placeholder: "Празно: јас" })}
        <PeopleDatalist id="crm-people-prospect" />
        <div className="min-w-0 space-y-1"><Label htmlFor="pr-next">Кога да се јави</Label><DateInput id="pr-next" value={f.nextDate} onChange={(e) => setF({ ...f, nextDate: e.target.value })} /></div>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="pr-notes">Белешка</Label><Textarea id="pr-notes" rows={3} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
      </div>
      {dup && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800" role="alert">
          {dup.customer ? <>Веќе е ваш клиент: <Link className="font-medium underline" to={`/klienti/${dup.customer.id}`}>{dup.customer.name}</Link>.</>
            : <>Веќе е внесена, со статус „{PROSPECT_LABEL[dup.listed!.status]}“. <button type="button" className="font-medium underline" onClick={() => onOpen(dup.listed!.id)}>Отвори ја</button></>}
          {" "}<button type="button" className="underline" onClick={() => send(true)}>Друга фирма е, сепак внеси ја</button>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>Откажи</Button>
        <Button type="submit" disabled={!ready}>{save.isPending ? "Се зачувува…" : "Зачувај"}</Button>
      </div>
    </form>
  );
}
