import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { Tag, money } from "@/components/crm/shared";
import { cn, formatDate } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { Pencil, Search, Trash2 } from "lucide-react";
import { CustomerDialog, useCustomerDelete } from "./CustomerDialog";

/** Сите клиенти: кој работи со нив, што е отворено и кога последен пат е разговарано. Клик го отвора клиентот. */
export default function CustomerList({ initialSearch = "" }: { initialSearch?: string }) {
  const navigate = useNavigate();
  const { can, sees } = useRole();
  const remove = useCustomerDelete();
  const [search, setSearch] = useState(initialSearch);
  const [tag, setTag] = useState("");
  const [owner, setOwner] = useState("");
  const [withInactive, setWithInactive] = useState(false);
  const [edit, setEdit] = useState<number | null>(null);
  const { data, isLoading, error, refetch } = trpc.crm.firmList.useQuery(
    { search: search.trim() || undefined, tag: tag || undefined, owner: owner || undefined, inactive: withInactive ? undefined : false },
    { placeholderData: (prev) => prev },
  );
  const { data: tags } = trpc.crm.firmTagsList.useQuery();
  const { data: people } = trpc.crm.crmPeopleList.useQuery();
  const rows = data ?? [];
  const filtered = !!(search.trim() || tag || owner);
  const showSales = sees("/crm");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input className="pl-9" aria-label="Пребарај клиенти" placeholder="Назив, контакт лице, ЕДБ, град, телефон..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {!!tags?.length && (
          <Select value={tag || "all"} onValueChange={(v) => setTag(v === "all" ? "" : v)}>
            <SelectTrigger className="w-40" aria-label="Ознака"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Сите ознаки</SelectItem>{tags.map((t) => <SelectItem key={t.tag} value={t.tag}>{t.tag} ({t.count})</SelectItem>)}</SelectContent>
          </Select>
        )}
        {!!people?.length && (
          <Select value={owner || "all"} onValueChange={(v) => setOwner(v === "all" ? "" : v)}>
            <SelectTrigger className="w-44" aria-label="Продавач"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Сите продавачи</SelectItem>{people.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <label className="flex items-center gap-2 text-sm text-muted-foreground"><input type="checkbox" checked={withInactive} onChange={(e) => setWithInactive(e.target.checked)} />Прикажи и неактивни</label>
      </div>

      <Card>
        <CardContent className="p-0">
          {error ? <ErrorState message={error.message} onRetry={() => refetch()} /> : isLoading ? <LoadingBlock /> : !rows.length ? (
            <EmptyState title={filtered ? "Нема клиент што одговара" : "Уште нема клиенти"} description={filtered ? "Провери го пребарувањето или прикажи ги и неактивните." : "Додај го првиот клиент со копчето „Нов клиент“."} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Клиент</TableHead><TableHead>Контакт лице</TableHead><TableHead>Град</TableHead><TableHead>Продавач</TableHead>
                  {showSales && <TableHead className="text-right">Отворени продажби</TableHead>}
                  <TableHead>Последен контакт</TableHead><TableHead><span className="sr-only">Акции</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} className={cn("cursor-pointer", !r.active && "is-off")} onClick={() => navigate(`/klienti/${r.id}`)}>
                    <TableCell className="min-w-[11rem] max-w-[24rem] whitespace-normal">
                      <Link to={`/klienti/${r.id}`} className="font-medium hover:text-primary" onClick={(e) => e.stopPropagation()}>{r.name}</Link>
                      {!r.active && <span className="text-muted-foreground"> · неактивен</span>}
                      {r.legalName !== r.name && <span className="block text-[13px] text-muted-foreground">{r.legalName}</span>}
                      {!!r.tags.length && <span className="mt-1 flex flex-wrap gap-1">{r.tags.map((t) => <Tag key={t}>{t}</Tag>)}</span>}
                    </TableCell>
                    <TableCell>{r.contactPerson ?? "—"}{r.phone && <span className="block text-[13px] text-muted-foreground">{r.phone}</span>}</TableCell>
                    <TableCell>{r.city || "—"}</TableCell>
                    <TableCell>{r.owner ?? "—"}</TableCell>
                    {showSales && <TableCell className="text-right tabular-nums">{r.openDeals ? <>{r.openValue ? money(r.openValue) : "—"}<span className="block text-[13px] text-muted-foreground">{r.openDeals} {r.openDeals === 1 ? "отворена" : "отворени"}</span></> : "—"}</TableCell>}
                    <TableCell className="text-muted-foreground">{r.lastActivity ? formatDate(r.lastActivity) : "—"}</TableCell>
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      {can("customers.customerUpdate") && <Button variant="ghost" size="icon-sm" title="Измени" aria-label={`Измени: ${r.name}`} onClick={() => setEdit(r.id)}><Pencil className="size-3.5" /></Button>}
                      {can("customers.customerDelete") && <Button variant="ghost" size="icon-sm" className="text-red-600" title="Избриши" aria-label={`Избриши: ${r.name}`} onClick={() => remove(r)}><Trash2 className="size-3.5" /></Button>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {rows.length >= 1000 && <p className="border-t bg-gray-50 px-4 py-2 text-xs text-gray-500">Прикажани се првите 1.000 клиенти. За другите користи пребарување.</p>}
        </CardContent>
      </Card>
      {edit !== null && <CustomerDialog id={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}
