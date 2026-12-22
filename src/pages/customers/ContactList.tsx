import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { formatDate } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { Pencil, Plus, Search } from "lucide-react";
import { ContactDialog, contactForm, emptyContact, type ContactForm } from "./ContactDialog";

type Contact = { id: number; customerId: number; customer: string | null; name: string; position: string | null; email: string | null; phone: string | null; isPrimary: boolean; notes: string | null; lastActivity: any };

/** Табела со контакт лица; клик го отвора контактот. */
export function ContactTable({ rows, showCustomer }: { rows: Contact[]; showCustomer?: boolean }) {
  const navigate = useNavigate();
  const { can } = useRole();
  const [edit, setEdit] = useState<ContactForm | null>(null);
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Име</TableHead>{showCustomer && <TableHead>Клиент</TableHead>}<TableHead>Позиција</TableHead><TableHead>Телефон</TableHead><TableHead>Е-пошта</TableHead><TableHead>Последен запис</TableHead>
            <TableHead><span className="sr-only">Акции</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((c) => (
            <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/klienti/kontakt/${c.id}`)}>
              <TableCell><Link to={`/klienti/kontakt/${c.id}`} className="font-medium hover:text-primary" onClick={(e) => e.stopPropagation()}>{c.name}</Link>{c.isPrimary && <span className="text-[13px] text-muted-foreground"> · главен контакт</span>}</TableCell>
              {showCustomer && <TableCell className="max-w-[18rem] truncate"><Link to={`/klienti/${c.customerId}`} className="hover:text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{c.customer}</Link></TableCell>}
              <TableCell>{c.position ?? "—"}</TableCell>
              <TableCell>{c.phone ? <a href={`tel:${c.phone}`} className="hover:text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{c.phone}</a> : "—"}</TableCell>
              <TableCell>{c.email ? <a href={`mailto:${c.email}`} className="hover:text-primary hover:underline" onClick={(e) => e.stopPropagation()}>{c.email}</a> : "—"}</TableCell>
              <TableCell className="text-muted-foreground">{c.lastActivity ? formatDate(c.lastActivity) : "—"}</TableCell>
              <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                {can("crm.contactSave") && <Button variant="ghost" size="icon-sm" title="Измени" aria-label={`Измени: ${c.name}`} onClick={() => setEdit(contactForm(c))}><Pencil className="size-3.5" /></Button>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {edit && <ContactDialog initial={edit} lockCustomer={!showCustomer} onClose={() => setEdit(null)} />}
    </>
  );
}

/** Сите контакт лица кај клиентите. */
export default function ContactList() {
  const { can } = useRole();
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const { data, isLoading, error, refetch } = trpc.crm.contactList.useQuery({ search: search.trim() || undefined }, { placeholderData: (prev) => prev });
  const add = can("crm.contactSave") ? <Button variant="outline" onClick={() => setCreating(true)}><Plus className="h-4 w-4 mr-1.5" />Ново контакт лице</Button> : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input className="pl-9" aria-label="Пребарај контакт лица" placeholder="Име, телефон, е-пошта, клиент..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {add}
      </div>
      <Card>
        <CardContent className="p-0">
          {error ? <ErrorState message={error.message} onRetry={() => refetch()} /> : isLoading ? <LoadingBlock /> : !data?.length ? (
            <EmptyState title={search.trim() ? "Нема контакт што одговара" : "Уште нема контакт лица"} description={search.trim() ? undefined : "Контакт лице се додава на клиент: со кого се разговара, на кој телефон и на која е-пошта се праќа понудата."} />
          ) : <ContactTable rows={data} showCustomer />}
        </CardContent>
      </Card>
      {creating && <ContactDialog initial={emptyContact()} onClose={() => setCreating(false)} />}
    </div>
  );
}
