import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import PageHeader from "@/components/layout/PageHeader";
import PageTabs from "@/components/layout/PageTabs";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import StatStrip, { type Stat } from "@/components/StatStrip";
import { Tag, StageBadge, day, money } from "@/components/crm/shared";
import { ActivityQuickAdd, ActivityTimeline } from "@/components/crm/ActivityLog";
import { formatDate } from "@/lib/utils";
import { fmtQty } from "@/lib/format";
import { useRole } from "@/lib/use-role";
import { isOpenStage } from "@contracts/crm";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import { CustomerDialog, useCustomerDelete } from "./CustomerDialog";
import { ContactDialog, emptyContact } from "./ContactDialog";
import { ContactTable } from "./ContactList";
import { DealTable, Facts } from "./parts";
import DocsTab from "./DocsTab";
import TermsTab from "./TermsTab";
import PortalTab from "./PortalTab";

type Tab = "pregled" | "kontakti" | "prodazbi" | "beleski" | "dokumenti" | "uslovi" | "portal";

/** Сè за еден клиент: податоци, контакт лица, потенцијални продажби, разговори, документи, услови и портал. */
export default function CustomerDetail() {
  const id = Number(useParams().id);
  const valid = Number.isInteger(id) && id > 0;
  const navigate = useNavigate();
  const { can, sees } = useRole();
  const [params, setParams] = useSearchParams();
  const showSales = sees("/crm");
  const tabs: { key: Tab; label: string }[] = [
    { key: "pregled", label: "Преглед" },
    { key: "kontakti", label: "Контакт лица" },
    ...(showSales ? [{ key: "prodazbi" as const, label: "Потенцијални продажби" }] : []),
    { key: "beleski", label: "Белешки и задачи" },
    { key: "dokumenti", label: "Документи" },
    { key: "uslovi", label: "Услови и цени" },
    { key: "portal", label: "Портал" },
  ];
  const wanted = params.get("tab") as Tab | null;
  const tab = tabs.some((t) => t.key === wanted) ? wanted! : "pregled";
  const go = (t: Tab) => setParams(t === "pregled" ? {} : { tab: t }, { replace: true });

  const { data: c, isLoading, error } = trpc.crm.firmById.useQuery({ id }, { enabled: valid, retry: false });
  const { data: contacts } = trpc.crm.contactList.useQuery({ customerId: id }, { enabled: valid });
  const { data: deals } = trpc.crm.oppList.useQuery({ customerId: id, includeClosed: true }, { enabled: valid && showSales });
  const { data: log } = trpc.crm.activityFeedList.useQuery({ customerId: id }, { enabled: valid && (tab === "pregled" || tab === "beleski") });
  const [edit, setEdit] = useState(false);
  const [addContact, setAddContact] = useState(false);
  const remove = useCustomerDelete(() => navigate("/klienti"));

  const back = <Link to="/klienti" className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-primary"><ArrowLeft className="size-3.5" />Клиенти</Link>;
  if (valid && isLoading) return <LoadingBlock />;
  if (!c) return <div>{back}<ErrorState message={error?.message ?? "Клиентот не постои"} /></div>;

  const o = c.overview;
  const here = (t: Tab) => `/klienti/${c.id}?tab=${t}`;
  const openDeals = (deals ?? []).filter((d) => isOpenStage(d.stage));
  const people = (contacts ?? []).map((x) => ({ id: x.id, name: x.name }));
  const newDeal = `/crm?new=1&customerId=${c.id}`;
  const stats: Stat[] = [
    { label: "Неплатено", value: money(o.unpaid), to: here("dokumenti"), tone: o.overCredit ? "bad" : undefined, hint: c.creditLimit === null ? undefined : `${o.overCredit ? "над кредитниот лимит од" : "кредитен лимит"} ${money(c.creditLimit)}` },
    { label: "Отворени понуди", value: o.openQuotes, to: here("dokumenti"), hint: o.openQuotes ? money(o.openQuotesValue) : undefined },
    ...(showSales ? [{ label: "Отворени потенцијални продажби", value: o.openDeals, to: here("prodazbi"), hint: o.openDeals ? money(o.openDealsValue) : undefined }] : []),
    { label: "Последен контакт", value: o.lastActivity ? formatDate(o.lastActivity.doneAt ?? o.lastActivity.createdAt) : "—", to: here("beleski"), hint: o.lastActivity?.subject },
  ];

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        {back}
        <PageHeader title={c.name}
          description={[c.legalName !== c.name ? c.legalName : null, c.taxNumber ? `ЕДБ ${c.taxNumber}` : null, c.city, c.owner ? `продавач: ${c.owner}` : null, c.active ? null : "неактивен клиент"].filter(Boolean).join(" · ")}
          actions={<>
            {can("customers.customerUpdate") && <Button variant="outline" onClick={() => setEdit(true)}><Pencil className="h-4 w-4 mr-1.5" />Измени</Button>}
            {can("quotation.quotationCreate") && <Button variant="outline" onClick={() => navigate(`/ponudi?new=1&customerId=${c.id}`)}><Plus className="h-4 w-4 mr-1.5" />Нова понуда</Button>}
            {can("crm.oppSave") && <Button onClick={() => navigate(newDeal)}><Plus className="h-4 w-4 mr-1.5" />Нова потенцијална продажба</Button>}
          </>} />
        {!!c.tags.length && <div className="flex flex-wrap gap-1">{c.tags.map((t) => <Tag key={t}>{t}</Tag>)}</div>}
      </div>

      <StatStrip items={stats} />
      <PageTabs tabs={tabs} value={tab} onChange={go} />

      {tab === "pregled" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="min-w-0 space-y-5">
            <Card>
              <CardHeader><CardTitle>Податоци</CardTitle></CardHeader>
              <CardContent>
                <Facts rows={[
                  ["Адреса", [c.address, c.city, c.country].filter(Boolean).join(", ")],
                  ["Телефон", c.phone && <a className="hover:text-primary hover:underline" href={`tel:${c.phone}`}>{c.phone}</a>],
                  ["Е-пошта", c.email && <a className="break-all hover:text-primary hover:underline" href={`mailto:${c.email}`}>{c.email}</a>],
                  ["Веб-страница", c.website && <a className="break-all text-primary hover:underline" target="_blank" rel="noreferrer" href={/^https?:\/\//i.test(c.website) ? c.website : `https://${c.website}`}>{c.website}</a>],
                  ["Рок на плаќање", c.paymentDays !== null && `${c.paymentDays} дена`],
                  ["Попуст", !!c.discountPct && `${fmtQty(c.discountPct, 2)}%`],
                  ["Посебни цени", !!c.specialPrices && <button type="button" className="text-primary hover:underline" onClick={() => go("uslovi")}>{c.specialPrices}</button>],
                  ["Белешка", c.notes && <span className="whitespace-pre-line">{c.notes}</span>],
                ]} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Контакт лица</CardTitle>{can("crm.contactSave") && <CardAction><Button variant="ghost" size="sm" onClick={() => setAddContact(true)}><Plus className="size-3.5 mr-1" />Додај</Button></CardAction>}</CardHeader>
              <CardContent>
                {!contacts?.length ? <p className="text-sm text-gray-400">Уште нема контакт лице</p> : (
                  <ul className="-my-2 divide-y">
                    {contacts.slice(0, 5).map((x) => (
                      <li key={x.id} className="py-2 text-sm">
                        <Link to={`/klienti/kontakt/${x.id}`} className="font-medium hover:text-primary">{x.name}</Link>
                        <span className="text-muted-foreground">{x.position ? ` · ${x.position}` : ""}{x.isPrimary ? " · главен контакт" : ""}</span>
                        <p className="break-words text-[13px] text-muted-foreground">{[x.phone, x.email].filter(Boolean).join(" · ") || "без телефон и е-пошта"}</p>
                      </li>
                    ))}
                  </ul>
                )}
                {(contacts?.length ?? 0) > 5 && <button type="button" className="mt-3 text-sm font-medium text-primary hover:underline" onClick={() => go("kontakti")}>Сите {contacts!.length}</button>}
              </CardContent>
            </Card>
          </div>
          <div className="min-w-0 space-y-5 lg:col-span-2">
            {showSales && !!openDeals.length && (
              <Card>
                <CardHeader><CardTitle>Отворени потенцијални продажби</CardTitle></CardHeader>
                <CardContent><DealTable rows={openDeals.slice(0, 5)} />{openDeals.length > 5 && <button type="button" className="mt-3 text-sm font-medium text-primary hover:underline" onClick={() => go("prodazbi")}>Сите {openDeals.length}</button>}</CardContent>
              </Card>
            )}
            <Card>
              <CardHeader><CardTitle>Белешки и задачи</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                <ActivityQuickAdd customerId={c.id} contacts={people} />
                <ActivityTimeline rows={log?.slice(0, 8)} />
                {(log?.length ?? 0) > 8 && <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={() => go("beleski")}>Сите белешки и задачи</button>}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {tab === "kontakti" && (
        <div className="space-y-4">
          {can("crm.contactSave") && <div className="flex justify-end"><Button variant="outline" onClick={() => setAddContact(true)}><Plus className="h-4 w-4 mr-1.5" />Ново контакт лице</Button></div>}
          <Card><CardContent className="p-0">{!contacts?.length ? <EmptyState title="Уште нема контакт лице" description="Додај со кого се разговара, на кој телефон и на која е-пошта се праќа понудата." /> : <ContactTable rows={contacts} />}</CardContent></Card>
        </div>
      )}

      {tab === "prodazbi" && (
        <Card><CardContent className="p-0">
          {!deals ? <LoadingBlock /> : !deals.length ? <EmptyState title="Уште нема потенцијални продажби" description="Кога клиентот ќе праша за нешто, запиши го како потенцијална продажба: се гледа докле е и што е следниот чекор." action={can("crm.oppSave") ? <Button onClick={() => navigate(newDeal)}>Нова потенцијална продажба</Button> : undefined} /> : (
            <Table>
              <TableHeader><TableRow><TableHead>Што бара</TableHead><TableHead>Фаза</TableHead><TableHead className="text-right">Износ</TableHead><TableHead>Понуда</TableHead><TableHead>Контакт лице</TableHead><TableHead>Рок за одлука</TableHead><TableHead>Продавач</TableHead></TableRow></TableHeader>
              <TableBody>
                {deals.map((d) => (
                  <TableRow key={d.id} className="cursor-pointer" onClick={() => navigate(`/crm?deal=${d.id}`)}>
                    <TableCell className="min-w-[14rem] whitespace-normal"><Link to={`/crm?deal=${d.id}`} className="font-medium hover:text-primary" onClick={(e) => e.stopPropagation()}>{d.title}</Link></TableCell>
                    <TableCell><StageBadge stage={d.stage} /></TableCell>
                    <TableCell className="text-right tabular-nums">{money(d.value, d.currency)}</TableCell>
                    <TableCell>{d.quoteNumber ?? "—"}</TableCell><TableCell>{d.contact ?? "—"}</TableCell><TableCell>{day(d.expectedClose) || "—"}</TableCell><TableCell>{d.owner ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent></Card>
      )}

      {tab === "beleski" && <Card><CardContent className="space-y-2"><ActivityQuickAdd customerId={c.id} contacts={people} /><ActivityTimeline rows={log} /></CardContent></Card>}
      {tab === "dokumenti" && <DocsTab customerId={c.id} />}
      {tab === "uslovi" && <TermsTab customerId={c.id} />}
      {tab === "portal" && <PortalTab customerId={c.id} />}

      {tab === "pregled" && can("customers.customerDelete") && <div className="flex justify-end"><Button variant="ghost" size="sm" className="text-red-600" onClick={() => remove(c)}>Избриши клиент</Button></div>}
      {edit && <CustomerDialog id={c.id} onClose={() => setEdit(false)} />}
      {addContact && <ContactDialog initial={emptyContact(c.id)} lockCustomer onClose={() => setAddContact(false)} />}
    </div>
  );
}
