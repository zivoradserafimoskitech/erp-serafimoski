import { useEffect, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { toast } from "sonner";
import { parseNum } from "@/lib/format";
import { useRole } from "@/lib/use-role";
import { PeopleDatalist } from "@/components/crm/shared";
import { countryCodeOf } from "@contracts/prospects";

const EMPTY = {
  name: "", company: "", taxNumber: "", contactPerson: "", email: "", phone: "", address: "", city: "", country: "Македонија", website: "",
  owner: "", tags: "", paymentDays: "", creditLimit: "", notes: "", active: true,
};
type Form = typeof EMPTY;

export const validEmail = (s: string) => !s.trim() || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.trim());

/** Дали таков клиент веќе го има, по даночен број, телефон, е-пошта или име. Само предупредува: внесувањето не се запира. */
function AlreadyThere({ id, f }: { id?: number; f: Form }) {
  const [asked, setAsked] = useState<Form | null>(null);
  const { name, company, taxNumber, phone, email, website, city, country } = f;
  useEffect(() => { const t = setTimeout(() => setAsked(f), 400); return () => clearTimeout(t); }, [name, company, taxNumber, phone, email, website, city, country]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data } = trpc.prospects.firmCheck.useQuery(
    { customerId: id, name: asked?.name ?? "", legalName: asked?.company, taxNo: asked?.taxNumber, phone: asked?.phone, email: asked?.email, website: asked?.website, city: asked?.city, country: countryCodeOf(asked?.country) ?? "MK" },
    { enabled: !!asked && asked.name.trim().length >= 3, placeholderData: (prev) => prev, refetchInterval: false });
  if (name.trim().length < 3 || !data) return null;
  const link = "font-medium underline", { customer, listed } = data;
  if (customer) return <p className={NOTE} role="status">Веќе го имате: <a className={link} href={`/klienti/${customer.id}`} target="_blank" rel="noreferrer">{customer.name}</a>. Ако е истата фирма, не внесувај ја пак.</p>;
  if (id || !listed || !["new", "todo", "contacted"].includes(listed.status)) return null;
  return <p className={NOTE} role="status">Фирмата е во „Најди клиенти“. <a className={link} href={`/najdi-klienti?tab=spisok&firma=${listed.id}`} target="_blank" rel="noreferrer">Внеси ја оттаму</a>, за да се пренесат контактот и разговорите.</p>;
}
const NOTE = "rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800";

/**
 * Нов клиент или измена на податоците — единствен формулар за клиент во целата програма.
 * `quick`: само најпотребното, кога клиентот се додава среде друга работа (пр. нова потенцијална продажба).
 */
export function CustomerDialog({ id, quick, initial, onClose, onSaved }: { id?: number; quick?: boolean; initial?: Partial<Form>; onClose: () => void; onSaved?: (id: number) => void }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const { data: c, error } = trpc.crm.firmById.useQuery({ id: id! }, { enabled: !!id });
  const [f, setF] = useState<Form>({ ...EMPTY, ...initial });
  useEffect(() => {
    if (c) setF({ ...EMPTY, name: c.legalName ?? "", company: c.company ?? "", taxNumber: c.taxNumber ?? "", email: c.email ?? "", phone: c.phone ?? "", address: c.address ?? "", city: c.city ?? "",
      country: c.country ?? "", website: c.website ?? "", owner: c.owner ?? "", tags: c.tags.join(", "), notes: c.notes ?? "", active: c.active });
  }, [c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { utils.crm.invalidate(); utils.customers.invalidate(); };
  const create = trpc.customers.customerCreate.useMutation({ onSuccess: (r) => { toast.success("Клиентот е додаден"); refresh(); onClose(); onSaved?.(r.id); }, onError: (e) => toast.error(e.message) });
  const update = trpc.customers.customerUpdate.useMutation({ onSuccess: () => { toast.success("Податоците се зачувани"); refresh(); onClose(); onSaved?.(id!); }, onError: (e) => toast.error(e.message) });
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const busy = create.isPending || update.isPending;
  const ready = !!f.name.trim() && validEmail(f.email) && !busy && (!id || !!c);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation(); // прозорецот може да е отворен од друг формулар
    if (!ready) return;
    const common = {
      name: f.name.trim(), company: f.company.trim(), email: f.email.trim(), phone: f.phone.trim(), address: f.address.trim(), city: f.city.trim(), country: f.country.trim(),
      website: f.website.trim(), owner: f.owner.trim(), tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), notes: f.notes.trim(),
    };
    if (id && c) update.mutate({ id, ...common, isActive: f.active ? "active" : "inactive", ...(f.taxNumber.trim() !== (c.taxNumber ?? "") ? { taxNumber: f.taxNumber.trim() } : {}) });
    else create.mutate({ ...common, taxNumber: f.taxNumber.trim(), contactPerson: f.contactPerson.trim(), paymentDays: f.paymentDays ? Math.max(0, Math.min(365, Math.round(parseNum(f.paymentDays) ?? 0))) : null, creditLimit: f.creditLimit ? parseNum(f.creditLimit) : null });
  };

  const text = (k: keyof Form, label: string, props: React.ComponentProps<typeof Input> & { "data-thousands"?: "" } = {}, wide = false) => (
    <div className={`min-w-0 space-y-1 ${wide ? "sm:col-span-2" : ""}`}>
      <Label htmlFor={`cust-${k}`}>{label}</Label>
      <Input id={`cust-${k}`} value={f[k] as string} onChange={set(k)} {...props} />
    </div>
  );
  const email = text("email", "Е-пошта", { type: "email", "aria-invalid": !validEmail(f.email) });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={`max-h-[92vh] overflow-y-auto ${quick ? "sm:max-w-lg" : "sm:max-w-2xl"}`}>
        <DialogTitle>{id ? `Измени клиент${c ? `: ${c.name}` : ""}` : "Нов клиент"}</DialogTitle>
        <DialogDescription className={quick ? undefined : "sr-only"}>{quick ? "Најпотребното. Другите податоци се дополнуваат подоцна, на страницата на клиентот." : "Податоци за клиентот, како што се печатат на документите"}</DialogDescription>
        {id && !c ? (error ? <p className="py-6 text-sm text-red-600">{error.message}</p> : <LoadingBlock />) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {text("name", "Назив *", { required: true, placeholder: "пр. Метал Про ДООЕЛ Битола", autoFocus: !id }, quick)}
              {!quick && text("company", "Кус назив", { placeholder: "пр. Метал Про" })}
              {quick ? (
                <>
                  {text("taxNumber", "ЕДБ / VAT број")}
                  {text("city", "Град")}
                  {text("contactPerson", "Контакт лице", { placeholder: "Име и презиме" })}
                  {text("phone", "Телефон", { type: "tel" })}
                  <div className="sm:col-span-2">{email}</div>
                </>
              ) : (
                <>
                  {text("taxNumber", "ЕДБ / VAT број")}
                  {text("owner", "Продавач", { list: "crm-people-customer", placeholder: "Кој работи со клиентот" })}
                  <PeopleDatalist id="crm-people-customer" />
                  {!id && text("contactPerson", "Контакт лице", { placeholder: "Име и презиме" })}
                  {text("phone", "Телефон", { type: "tel" })}
                  {email}
                  {text("website", "Веб-страница")}
                  {text("address", "Адреса", {}, true)}
                  {text("city", "Град")}
                  {text("country", "Држава")}
                  {!id && text("paymentDays", "Рок на плаќање (денови)", { inputMode: "numeric", placeholder: "пр. 30" })}
                  {!id && text("creditLimit", "Кредитен лимит (ден)", { inputMode: "decimal", placeholder: "без лимит", "data-thousands": "" })}
                  {text("tags", "Ознаки", { placeholder: "одделени со запирка, пр. ограда, извоз" }, true)}
                  <div className="space-y-1 sm:col-span-2"><Label htmlFor="cust-notes">Белешка</Label><Textarea id="cust-notes" rows={2} value={f.notes} onChange={set("notes")} /></div>
                </>
              )}
            </div>
            <AlreadyThere id={id} f={f} />
            {!!id && (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Активен клиент
              </label>
            )}
            {!!id && !quick && <p className="text-[13px] text-muted-foreground">Попустот, посебните цени, рокот на плаќање и кредитниот лимит се во „Услови и цени“ на клиентот.</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>Затвори</Button>
              {can(id ? "customers.customerUpdate" : "customers.customerCreate") && <Button type="submit" disabled={!ready}>{busy ? "Се зачувува..." : "Зачувај"}</Button>}
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Бришење со прашање; клиент со документи само се деактивира. */
export function useCustomerDelete(onDeleted?: () => void) {
  const utils = trpc.useUtils();
  const del = trpc.customers.customerDelete.useMutation({
    onSuccess: (r) => {
      if (r.deactivated) toast.info(r.message);
      else { toast.success("Клиентот е избришан"); onDeleted?.(); }
      utils.crm.invalidate(); utils.customers.invalidate();
    },
    onError: (e) => toast.error(e.message),
  });
  return (c: { id: number; name: string }) => {
    if (confirm(`Да се избрише клиентот „${c.name}“ со неговите контакт лица и белешки?\n\nКлиент што има понуди, нарачки или фактури не се брише, туку станува неактивен.`)) del.mutate({ id: c.id });
  };
}
