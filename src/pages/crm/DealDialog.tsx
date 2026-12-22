import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import SearchPick from "@/components/SearchPick";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { inputNum, parseNum } from "@/lib/format";
import { openBase64 } from "@/lib/stored-file";
import { DOC_KIND, INVOICE_KIND } from "@/lib/doc-status";
import { useRole } from "@/lib/use-role";
import { DocBadge, PeopleDatalist, StageBadge } from "@/components/crm/shared";
import { ActivityQuickAdd, ActivityTimeline } from "@/components/crm/ActivityLog";
import { Paperclip, Plus } from "lucide-react";
import { DEAL_STAGES, DEAL_STAGE_LABEL, isOpenStage, STAGE_PROBABILITY, type DealStage } from "@contracts/crm";
import { CustomerDialog } from "../customers/CustomerDialog";
import { ContactDialog, emptyContact } from "../customers/ContactDialog";
import LostDialog, { LostReasonSelect } from "./LostDialog";
import { quoteChangedText, SOURCES, type Deal } from "./deal";

type Form = {
  customerId: number | null; contactId: number | null; title: string; products: string; value: string; currency: string; probability: string; stage: DealStage;
  expectedClose: string; source: string; owner: string; notes: string; lostReason: string; lostNote: string;
};
const toForm = (d?: Deal, preset?: { customerId: number | null; contactId: number | null }): Form => ({
  customerId: d?.customerId ?? preset?.customerId ?? null, contactId: d?.contactId ?? preset?.contactId ?? null, title: d?.title ?? "", products: d?.products ?? "",
  value: d?.value ? inputNum(d.value) : "", currency: d?.currency ?? "MKD", probability: String(d?.probability ?? STAGE_PROBABILITY.new), stage: (d?.stage ?? "new") as DealStage,
  expectedClose: d?.expectedClose ?? "", source: d?.source ?? "", owner: d?.owner ?? "", notes: d?.notes ?? "", lostReason: d?.lostReason ?? "", lostNote: d?.lostNote ?? "",
});
const num = (s: string) => parseNum(s) ?? 0;

/** Картичка на потенцијална продажба: нова или постоечка. */
export default function DealDialog({ id, preset, onClose }: { id: number | null; preset?: { customerId: number | null; contactId: number | null }; onClose: () => void }) {
  const { ready } = useRole();
  const { data, isLoading, error } = trpc.crm.oppList.useQuery({ id: id! }, { enabled: id !== null });
  const deal = id === null ? undefined : data?.[0];
  if (!ready || (id !== null && !deal)) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent><DialogTitle>Потенцијална продажба</DialogTitle><DialogDescription className="sr-only">Се вчитува картичката</DialogDescription>
          {isLoading || !ready ? <LoadingBlock /> : <p className="text-sm text-red-600">{error?.message ?? "Картичката не постои. Можеби е избришана."}</p>}</DialogContent>
      </Dialog>
    );
  }
  return <DealForm key={id ?? "new"} deal={deal} preset={preset} onClose={onClose} />;
}

function DealForm({ deal, preset, onClose }: { deal?: Deal; preset?: { customerId: number | null; contactId: number | null }; onClose: () => void }) {
  const utils = trpc.useUtils();
  const navigate = useNavigate();
  const { can, sees } = useRole();
  const [f, setF] = useState<Form>(() => toForm(deal, preset));
  const set = (patch: Partial<Form>) => setF((p) => ({ ...p, ...patch }));
  const [addCustomer, setAddCustomer] = useState(false);
  const [addContact, setAddContact] = useState(false);
  const [lost, setLost] = useState(false);
  const editable = can("crm.oppSave");

  const { data: customers } = trpc.crm.firmList.useQuery();
  const { data: contacts } = trpc.crm.contactList.useQuery({ customerId: f.customerId! }, { enabled: !!f.customerId });
  const { data: log } = trpc.crm.activityFeedList.useQuery({ opportunityId: deal?.id }, { enabled: !!deal });
  const { data: files } = trpc.crm.oppFiles.useQuery({ id: deal?.id ?? 0 }, { enabled: !!deal?.files });
  const { data: timeline } = trpc.crm.oppTimeline.useQuery({ id: deal?.id ?? 0 }, { enabled: !!deal });
  // неактивен клиент не се нуди, освен ако е веќе избран на картичката
  const items = useMemo(() => (customers ?? []).filter((c) => c.active || c.id === f.customerId).map((c) => ({ id: c.id, label: c.name, sub: [c.city, c.taxNumber].filter(Boolean).join(" · ") || null })), [customers, f.customerId]);
  const customer = customers?.find((c) => c.id === f.customerId);
  const contact = contacts?.find((c) => c.id === f.contactId);

  // нова картичка: главниот контакт и продавачот на клиентот се пополнуваат сами
  useEffect(() => {
    if (deal || !customer) return;
    setF((p) => (p.owner || !customer.owner ? p : { ...p, owner: customer.owner }));
  }, [customer?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (deal || !contacts?.length || contacts[0].customerId !== f.customerId) return;
    setF((p) => (p.contactId ? p : { ...p, contactId: (contacts.find((c) => c.isPrimary) ?? contacts[0]).id }));
  }, [contacts]); // eslint-disable-line react-hooks/exhaustive-deps
  // колоната може да се смени и на серверот додека е отворена (запишан повик, пратена понуда)
  const known = useRef({ stage: deal?.stage, probability: deal?.probability });
  useEffect(() => {
    if (!deal) return;
    const was = known.current;
    if (was.stage !== deal.stage || was.probability !== deal.probability)
      setF((p) => ({ ...p, stage: p.stage === was.stage ? (deal.stage as DealStage) : p.stage, probability: p.probability === String(was.probability) ? String(deal.probability) : p.probability }));
    known.current = { stage: deal.stage, probability: deal.probability };
  }, [deal?.stage, deal?.probability]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (e: { message: string }) => { toast.error(e.message); };
  const save = trpc.crm.oppSave.useMutation({ onError: fail });
  const toQuote = trpc.crm.oppToQuotation.useMutation({ onError: fail });
  const move = trpc.crm.dealMove.useMutation({ onError: fail });
  const del = trpc.crm.oppDelete.useMutation({ onSuccess: () => { toast.success("Картичката е избришана"); utils.crm.invalidate(); onClose(); }, onError: fail });
  const busy = save.isPending || toQuote.isPending || move.isPending;

  const dirty = deal ? JSON.stringify(f) !== JSON.stringify(toForm(deal)) : !!(f.title.trim() || f.products.trim() || f.notes.trim() || f.value.trim());
  const missing = !f.customerId ? "Избери клиент" : f.title.trim().length < 2 ? "Напиши што бара клиентот" : f.stage === "lost" && !f.lostReason ? "Избери зошто е изгубена" : null;

  /** Ја запишува картичката; враќа број на картичката, или null ако не успеало (грешката е веќе прикажана). */
  const persist = async (): Promise<number | null> => {
    if (missing) { toast.error(missing); return null; }
    const r = await save.mutateAsync({
      id: deal?.id, customerId: f.customerId!, contactId: f.contactId, title: f.title.trim(), products: f.products.trim() || undefined, value: Math.max(0, num(f.value)), currency: f.currency,
      probability: Math.max(0, Math.min(100, Math.round(num(f.probability)))), stage: f.stage, expectedClose: f.expectedClose || null, source: f.source || undefined, owner: f.owner.trim() || undefined,
      notes: f.notes.trim() || undefined, lostReason: f.lostReason || null, lostNote: f.lostNote.trim() || null,
    }).catch(() => null);
    if (r?.quote) toast.info(quoteChangedText(r.quote));
    return r?.id ?? null;
  };
  /** Пред чекор надвор од картичката прво се запишува сменетото. */
  const current = async () => (deal && !dirty ? deal.id : editable ? persist() : deal?.id ?? null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((await persist()) === null) return;
    toast.success(deal ? "Картичката е зачувана" : "Додадена е нова потенцијална продажба");
    utils.crm.invalidate();
    onClose();
  };
  const makeQuote = async () => {
    const id = await current();
    if (id === null) return;
    const r = await toQuote.mutateAsync({ opportunityId: id }).catch(() => null);
    utils.crm.invalidate(); utils.quotation.invalidate();
    if (!r) return;
    toast.success(r.existing ? `Понудата ${r.quoteNumber ?? ""} веќе постои` : `Направена е понуда ${r.quoteNumber}`);
    navigate(`/ponudi?open=${r.id}`);
  };
  const go = async (href: string) => { if ((await current()) !== null) { utils.crm.invalidate(); navigate(href); } };
  const won = async () => {
    const id = await current();
    if (id === null) return;
    const r = await move.mutateAsync({ id, stage: "won" }).catch(() => null);
    if (r) toast.success("Добиена!", { description: quoteChangedText(r.quote) });
    utils.crm.invalidate(); utils.quotation.invalidate();
  };
  const markLost = async () => { if ((await current()) !== null) setLost(true); };
  const close = () => { if (!editable || !dirty || confirm("Има незачувани промени. Да се затвори без зачувување?")) onClose(); };

  const next = timeline?.next;
  const field = "min-w-0 space-y-1";
  const people = (contacts ?? []).map((c) => ({ id: c.id, name: c.name }));
  const fromRequest = deal && !f.contactId ? [deal.contactName, deal.phone, deal.email].filter(Boolean).join(" · ") : "";

  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className={cn("max-h-[92vh] overflow-y-auto pb-0", deal ? "sm:max-w-2xl lg:max-w-5xl" : "sm:max-w-2xl")}>
        <div className="space-y-1 pr-6">
          <DialogTitle className="leading-snug">{deal ? deal.title : "Нова потенцијална продажба"}</DialogTitle>
          <DialogDescription asChild>
            <div>{deal ? <StageBadge stage={deal.stage} /> : "Клиент прашал за нешто: запиши што бара и за колку. Понудата се прави подоцна, од картичката."}</div>
          </DialogDescription>
        </div>

        {deal && next && next.action !== "lost" && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-primary/30 bg-primary/5 px-4 py-2.5">
            <p className="min-w-0 flex-[1_1_16rem] text-sm"><b>Следен чекор.</b> {next.text}</p>
            {next.action === "create_quote" ? (can("crm.oppToQuotation") && <Button size="sm" disabled={busy} onClick={makeQuote}>{next.label}</Button>)
              : next.href && sees(next.href.split("?")[0]) && <Button size="sm" disabled={busy} onClick={() => go(next.href!)}>{next.label}</Button>}
          </div>
        )}

        <div className={cn("grid min-w-0 gap-x-8 gap-y-6", deal && "lg:grid-cols-2")}>
          <form id="deal-form" onSubmit={submit} className="min-w-0">
            <fieldset disabled={!editable} className="grid min-w-0 grid-cols-2 gap-3">
              <div className={cn(field, "col-span-2")}>
                <Label>Клиент *</Label>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1"><SearchPick items={items} value={f.customerId} onChange={(v) => set({ customerId: v, contactId: null })} placeholder="Избери клиент" clearable={false} /></div>
                  {editable && can("customers.customerCreate") && <Button type="button" variant="outline" className="shrink-0" onClick={() => setAddCustomer(true)}><Plus className="size-4 sm:mr-1" /><span className="max-sm:sr-only">Нов клиент</span></Button>}
                </div>
                {deal && !f.customerId && deal.company && <p className="text-[13px] text-amber-700">На картичката пишува „{deal.company}“, а нема избран клиент. Избери го од листата или додај го како нов.</p>}
                {customer && (deal || customer.phone) && (
                  <p className="text-[13px] text-muted-foreground">
                    {deal && <button type="button" className="text-primary hover:underline" onClick={() => go(`/klienti/${customer.id}`)}>Отвори го клиентот</button>}{deal && customer.phone ? " · " : ""}{customer.phone}
                  </p>
                )}
              </div>
              <div className={cn(field, "col-span-2")}>
                <Label htmlFor="deal-contact">Контакт лице</Label>
                <div className="flex gap-2">
                  <Select value={f.contactId ? String(f.contactId) : "none"} onValueChange={(v) => set({ contactId: v === "none" ? null : Number(v) })} disabled={!f.customerId || !editable}>
                    <SelectTrigger id="deal-contact" className="min-w-0 flex-1"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="none">{f.customerId ? "Не е избрано" : "Прво избери клиент"}</SelectItem>{(contacts ?? []).map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}{c.position ? ` · ${c.position}` : ""}</SelectItem>)}</SelectContent>
                  </Select>
                  {can("crm.contactSave") && <Button type="button" variant="outline" className="shrink-0" disabled={!f.customerId} onClick={() => setAddContact(true)}><Plus className="size-4 sm:mr-1" /><span className="max-sm:sr-only">Нов контакт</span></Button>}
                </div>
                {contact && (contact.phone || contact.email) && (
                  <p className="break-words text-[13px] text-muted-foreground">
                    {contact.phone && <a className="text-primary hover:underline" href={`tel:${contact.phone}`}>{contact.phone}</a>}{contact.phone && contact.email ? " · " : ""}{contact.email && <a className="text-primary hover:underline" href={`mailto:${contact.email}`}>{contact.email}</a>}
                  </p>
                )}
                {fromRequest && <p className="break-words text-[13px] text-muted-foreground">Од барањето: {fromRequest}</p>}
              </div>
              <div className={cn(field, "col-span-2")}><Label htmlFor="deal-title">Што бара клиентот *</Label><Input id="deal-title" value={f.title} onChange={(e) => set({ title: e.target.value })} placeholder="пр. Ограда 40 m, ласерски рез 2 mm" /></div>
              <div className={cn(field, "col-span-2")}><Label htmlFor="deal-products">Опис на производите</Label><Input id="deal-products" value={f.products} onChange={(e) => set({ products: e.target.value })} placeholder="пр. панел-ограда и порта, поцинкувано" /></div>
              <div className={cn(field, "max-sm:col-span-2")}>
                <Label htmlFor="deal-value">Очекуван износ без ДДВ</Label>
                <div className="flex gap-2">
                  <Input id="deal-value" className="min-w-0 flex-1" inputMode="decimal" data-thousands="" value={f.value} onChange={(e) => set({ value: e.target.value })} placeholder="пр. 250000" />
                  <Select value={f.currency} onValueChange={(v) => set({ currency: v })} disabled={!editable}><SelectTrigger className="w-[5.2rem] shrink-0" aria-label="Валута"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="MKD">ден</SelectItem><SelectItem value="EUR">EUR</SelectItem><SelectItem value="USD">USD</SelectItem></SelectContent></Select>
                </div>
              </div>
              <div className={field}><Label htmlFor="deal-probability">Веројатност %</Label><Input id="deal-probability" inputMode="numeric" value={f.probability} onChange={(e) => set({ probability: e.target.value })} disabled={!isOpenStage(f.stage)} /></div>
              <div className={field}><Label>Рок за одлука</Label><DateInput value={f.expectedClose} disabled={!editable} onChange={(e) => set({ expectedClose: e.target.value })} /></div>
              <div className={field}><Label htmlFor="deal-owner">Продавач</Label><Input id="deal-owner" list="crm-people-deal" value={f.owner} onChange={(e) => set({ owner: e.target.value })} placeholder={deal ? undefined : "Празно: јас"} /><PeopleDatalist id="crm-people-deal" /></div>
              <div className={field}><Label htmlFor="deal-stage">Фаза</Label>
                <Select value={f.stage} onValueChange={(v) => set({ stage: v as DealStage, probability: String(STAGE_PROBABILITY[v as DealStage]) })} disabled={!editable}><SelectTrigger id="deal-stage"><SelectValue /></SelectTrigger>
                  <SelectContent>{DEAL_STAGES.map((k) => <SelectItem key={k} value={k}>{DEAL_STAGE_LABEL[k]}</SelectItem>)}</SelectContent></Select></div>
              <div className={cn(field, "max-sm:col-span-2")}><Label htmlFor="deal-source">Од каде дојде</Label>
                <Select value={f.source || "none"} onValueChange={(v) => set({ source: v === "none" ? "" : v })} disabled={!editable}><SelectTrigger id="deal-source"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="none">Не е внесено</SelectItem>{Object.entries(SOURCES).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select></div>
              {f.stage === "lost" && (
                <>
                  <div className={field}><Label htmlFor="deal-lost">Зошто е изгубена *</Label><LostReasonSelect id="deal-lost" value={f.lostReason} onChange={(v) => set({ lostReason: v })} /></div>
                  <div className={field}><Label htmlFor="deal-lost-note">Белешка за губењето</Label><Input id="deal-lost-note" value={f.lostNote} onChange={(e) => set({ lostNote: e.target.value })} /></div>
                </>
              )}
              <div className={cn(field, "col-span-2")}><Label htmlFor="deal-notes">Интерна белешка</Label><Textarea id="deal-notes" rows={3} value={f.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Останува само кај нас, не се печати на понудата" /></div>
            </fieldset>
          </form>

          {deal && (
            <div className="min-w-0 space-y-5">
              <section>
                <h3 className="font-display text-[15px] font-semibold">Документи</h3>
                {!timeline?.steps.length ? <p className="mt-1 text-sm text-gray-400">Уште нема понуда</p> : (
                  <ul className="mt-1 divide-y text-sm">
                    {timeline.steps.map((s) => s && (
                      <li key={`${s.kind}-${s.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                        <span className="min-w-0 flex-1">{s.kind === "invoice" ? INVOICE_KIND[s.invoiceType] ?? DOC_KIND.invoice : DOC_KIND[s.kind]}{" "}
                          {sees(s.href.split("?")[0]) ? <button type="button" className="font-medium text-primary hover:underline" onClick={() => go(s.href)}>{s.number || "без број"}</button> : <b>{s.number || "без број"}</b>}</span>
                        <DocBadge kind={s.kind} status={s.status} />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {!!files?.length && (
                <section>
                  <h3 className="font-display text-[15px] font-semibold">Прикачени датотеки</h3>
                  <ul className="mt-1 text-sm">
                    {files.map((x) => (
                      <li key={x.id}><button type="button" className="inline-flex items-center gap-1.5 py-0.5 text-left text-primary hover:underline" onClick={() => {
                        const m = /^data:([^;]*);base64,(.*)$/s.exec(x.data);
                        try { openBase64(m ? m[2] : x.data, (m && m[1]) || x.mime || "application/octet-stream"); } catch { toast.error("Датотеката не може да се отвори"); }
                      }}><Paperclip className="size-3.5 shrink-0" />{x.fileName}</button></li>
                    ))}
                  </ul>
                </section>
              )}
              <section className="space-y-2">
                <h3 className="font-display text-[15px] font-semibold">Белешки и задачи</h3>
                <ActivityQuickAdd customerId={f.customerId} opportunityId={deal.id} contacts={people} />
                <ActivityTimeline rows={log} showLinks={false} />
              </section>
            </div>
          )}
        </div>

        <div className="sticky bottom-0 -mx-6 flex flex-wrap items-center justify-end gap-2 border-t bg-card px-6 py-3">
          {deal && (
            <div className="mr-auto flex flex-wrap gap-2">
              {isOpenStage(deal.stage) && can("crm.dealMove") && (
                <>
                  <Button type="button" variant="outline" className="text-emerald-700" disabled={busy} onClick={won}>Добиена</Button>
                  <Button type="button" variant="outline" className="text-red-600" disabled={busy} onClick={markLost}>Изгубена</Button>
                </>
              )}
              {can("crm.oppDelete") && <Button type="button" variant="ghost" className="text-red-600" disabled={del.isPending} onClick={() => { if (confirm("Да се избрише картичката? Понудата и белешките остануваат кај клиентот.")) del.mutate({ id: deal.id }); }}>Избриши</Button>}
            </div>
          )}
          <Button type="button" variant="outline" onClick={close}>Затвори</Button>
          {editable && !deal && can("crm.oppToQuotation") && <Button type="button" variant="outline" disabled={!!missing || busy} onClick={makeQuote}>Зачувај и направи понуда</Button>}
          {editable && <Button type="submit" form="deal-form" disabled={!!missing || busy}>Зачувај</Button>}
        </div>

        {addCustomer && <CustomerDialog quick initial={deal && !deal.customerId ? { name: deal.company ?? "", contactPerson: deal.contactName ?? "", email: deal.email ?? "", phone: deal.phone ?? "" } : undefined} onClose={() => setAddCustomer(false)} onSaved={(id) => set({ customerId: id, contactId: null })} />}
        {addContact && f.customerId && (
          <ContactDialog lockCustomer initial={{ ...emptyContact(f.customerId, deal?.contactName ?? ""), email: fromRequest ? deal?.email ?? "" : "", phone: fromRequest ? deal?.phone ?? "" : "" }}
            onClose={() => setAddContact(false)} onSaved={(id) => set({ contactId: id })} />
        )}
        {lost && deal && <LostDialog deal={deal} onClose={() => setLost(false)} onDone={onClose} />}
      </DialogContent>
    </Dialog>
  );
}
