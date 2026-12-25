import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { trpc, type RouterOutputs } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import LoadingBlock from "@/components/layout/LoadingBlock";
import SearchPick from "@/components/SearchPick";
import { tabListPlate, tabPlate } from "@/components/ui/tabs-styles";
import { toast } from "sonner";
import { parseNum } from "@/lib/format";
import { todayIso } from "@/lib/utils";
import { validEmail } from "@/pages/customers/CustomerDialog";
import { countryLabel, workDayAfter } from "@contracts/prospects";

type Full = RouterOutputs["prospects"]["prospectById"];

/** „Стана клиент“: клиент (нов или постоен), картичка на таблата и следен чекор, без повторно внесување на податоците. */
export default function ConvertDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const { data: p, error } = trpc.prospects.prospectById.useQuery({ id });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>Стана клиент{p ? `: ${p.name}` : ""}</DialogTitle>
        <DialogDescription>Разговорите и белешките се пренесуваат кај клиентот.</DialogDescription>
        {error ? <p className="py-4 text-sm text-red-600">{error.message}</p> : !p ? <LoadingBlock /> : <ConvertForm key={p.id} p={p} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function ConvertForm({ p, onClose }: { p: Full; onClose: () => void }) {
  const navigate = useNavigate();
  const subject = /„(.+?)“/.exec(p.reason ?? "")?.[1] ?? "";
  const [mode, setMode] = useState<"new" | "old">(p.customerId ? "old" : "new");
  const [customerId, setCustomerId] = useState<number | null>(p.customerId);
  const [c, setC] = useState({
    name: p.legalName || p.name, company: p.legalName && p.legalName !== p.name ? p.name : "", taxNumber: p.taxNo ?? "", contactPerson: p.contactPerson ?? "", phone: p.phone ?? "", email: p.email ?? "", city: p.city ?? "", address: p.address ?? "",
  });
  const [deal, setDeal] = useState({ on: true, title: p.kind === "notice" || p.kind === "plan" ? subject : "", value: "", currency: p.currency === "EUR" ? "EUR" : "MKD" });
  const [step, setStep] = useState({ subject: "", dueDate: workDayAfter(todayIso(), 2) });

  // ако фирмата веќе е кај клиентите, се нуди поврзување наместо уште еден ист клиент
  const same = trpc.prospects.firmCheck.useQuery({ id: p.id, name: p.name, legalName: p.legalName, city: p.city, country: p.country, phone: p.phone, email: p.email, website: p.website, taxNo: p.taxNo, regNo: p.regNo }, { enabled: !p.customerId, refetchInterval: false });
  const found = same.data?.customer ?? null;
  useEffect(() => { if (found) { setMode("old"); setCustomerId((x) => x ?? found.id); } }, [found?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: customers } = trpc.crm.firmList.useQuery({ inactive: false });
  const items = useMemo(() => {
    const l = (customers ?? []).map((x) => ({ id: x.id, label: x.name, sub: x.city ?? null }));
    for (const x of [found, p.customerId ? { id: p.customerId, name: p.customer ?? "" } : null]) if (x && !l.some((y) => y.id === x.id)) l.unshift({ id: x.id, label: x.name, sub: null });
    return l;
  }, [customers, found, p.customerId, p.customer]);

  const convert = trpc.prospects.prospectConvert.useMutation({
    onSuccess: (r) => {
      toast.success(r.created ? "Клиентот е додаден" : "Поврзана со клиентот", { action: { label: r.opportunityId ? "Отвори ја картичката" : "Отвори го клиентот", onClick: () => navigate(r.opportunityId ? `/crm?deal=${r.opportunityId}` : `/klienti/${r.customerId}`) } });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  const ready = (mode === "old" ? !!customerId : c.name.trim().length >= 2 && validEmail(c.email)) && (!deal.on || deal.title.trim().length >= 2) && !convert.isPending;
  const submit = (e: React.FormEvent) => {
    e.preventDefault(); e.stopPropagation(); if (!ready) return;
    convert.mutate({
      id: p.id, ...(mode === "old" ? { customerId: customerId! } : { customer: { ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.trim() || null])), name: c.name.trim(), country: countryLabel(p.country), website: p.website, owner: p.owner } }),
      deal: deal.on ? { title: deal.title.trim(), value: parseNum(deal.value) ?? 0, currency: deal.currency } : undefined,
      nextStep: step.subject.trim().length >= 2 && step.dueDate ? { subject: step.subject.trim(), dueDate: step.dueDate } : undefined,
    });
  };
  const text = (k: keyof typeof c, label: string, props: React.ComponentProps<typeof Input> = {}, wide = false) => (
    <div className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}><Label htmlFor={`cv-${k}`}>{label}</Label><Input id={`cv-${k}`} value={c[k]} onChange={(e) => setC({ ...c, [k]: e.target.value })} {...props} /></div>
  );
  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="space-y-3">
        <div role="tablist" aria-label="Клиент" className={tabListPlate}>
          {([["new", "Нов клиент"], ["old", "Веќе е внесен"]] as const).map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={mode === k} data-state={mode === k ? "active" : "inactive"} className={tabPlate} onClick={() => setMode(k)}>{l}</button>)}
        </div>
        {found && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Веќе го имате клиентот „{found.name}“, па нов не е потребен.</p>}
        {mode === "old" ? <div className="space-y-1"><Label>Клиент *</Label><SearchPick items={items} value={customerId} onChange={setCustomerId} placeholder="Избери клиент" /></div> : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {text("name", "Назив *", {}, true)}{text("company", "Кус назив")}{text("taxNumber", "ЕДБ / VAT број")}{text("contactPerson", "Контакт лице")}{text("phone", "Телефон", { type: "tel" })}{text("email", "Е-пошта", { type: "email", "aria-invalid": !validEmail(c.email) })}{text("city", "Град")}{text("address", "Адреса", {}, true)}
          </div>
        )}
      </div>
      <div className="space-y-3 border-t pt-4">
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={deal.on} onChange={(e) => setDeal({ ...deal, on: e.target.checked })} />Додај и потенцијална продажба</label>
        {deal.on && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_6rem]">
            <div className="col-span-2 min-w-0 space-y-1 sm:col-span-1"><Label htmlFor="cv-title">Што им треба *</Label><Input id="cv-title" value={deal.title} onChange={(e) => setDeal({ ...deal, title: e.target.value })} placeholder="пр. Ограда 120 м" maxLength={300} /></div>
            <div className="space-y-1"><Label htmlFor="cv-value">Износ</Label><Input id="cv-value" inputMode="decimal" data-thousands="" className="text-right" value={deal.value} onChange={(e) => setDeal({ ...deal, value: e.target.value })} placeholder="по желба" /></div>
            <div className="space-y-1"><Label>Валута</Label><Select value={deal.currency} onValueChange={(v) => setDeal({ ...deal, currency: v })}><SelectTrigger className="w-full" aria-label="Валута"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="MKD">ден</SelectItem><SelectItem value="EUR">EUR</SelectItem></SelectContent></Select></div>
          </div>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 border-t pt-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <div className="min-w-0 space-y-1"><Label htmlFor="cv-step">Следен чекор</Label><Input id="cv-step" value={step.subject} onChange={(e) => setStep({ ...step, subject: e.target.value })} placeholder="пр. Прати понуда (по желба)" maxLength={300} /></div>
        <div className="space-y-1"><Label htmlFor="cv-due">До кога</Label><DateInput id="cv-due" value={step.dueDate} onChange={(e) => setStep({ ...step, dueDate: e.target.value })} /></div>
      </div>
      <div className="flex justify-end gap-2"><Button type="button" variant="outline" onClick={onClose}>Откажи</Button><Button type="submit" disabled={!ready}>{convert.isPending ? "Се зачувува…" : "Зачувај"}</Button></div>
    </form>
  );
}
