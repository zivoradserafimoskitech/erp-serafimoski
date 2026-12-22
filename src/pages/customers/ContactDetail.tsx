import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import PageHeader from "@/components/layout/PageHeader";
import LoadingBlock from "@/components/layout/LoadingBlock";
import ErrorState from "@/components/layout/ErrorState";
import { ActivityQuickAdd, ActivityTimeline } from "@/components/crm/ActivityLog";
import { useRole } from "@/lib/use-role";
import { ArrowLeft, Pencil, Plus } from "lucide-react";
import { ContactDialog, contactForm } from "./ContactDialog";
import { DealTable, Facts } from "./parts";

/** Контакт лице: податоци, потенцијални продажби и сите разговори. */
export default function ContactDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const { can, sees } = useRole();
  const { data: c, isLoading, error } = trpc.crm.contactById.useQuery({ id }, { enabled: Number.isInteger(id) && id > 0, retry: false });
  const [edit, setEdit] = useState(false);
  const back = <Link to={c ? `/klienti/${c.customerId}?tab=kontakti` : "/klienti?tab=kontakti"} className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-primary"><ArrowLeft className="size-3.5" />{c?.customer ?? "Контакт лица"}</Link>;
  if (isLoading) return <LoadingBlock />;
  if (error || !c) return <div>{back}<ErrorState message={error?.message ?? "Контактот не постои"} /></div>;
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        {back}
        <PageHeader title={c.name} description={[c.position, c.customer, c.isPrimary ? "главен контакт" : null].filter(Boolean).join(" · ")}
          actions={<>
            {can("crm.contactSave") && <Button variant="outline" onClick={() => setEdit(true)}><Pencil className="h-4 w-4 mr-1.5" />Измени</Button>}
            {can("crm.oppSave") && <Button onClick={() => navigate(`/crm?new=1&customerId=${c.customerId}&contactId=${c.id}`)}><Plus className="h-4 w-4 mr-1.5" />Нова потенцијална продажба</Button>}
          </>} />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="min-w-0 space-y-5">
          <Card>
            <CardHeader><CardTitle>Податоци</CardTitle></CardHeader>
            <CardContent>
              <Facts rows={[
                ["Клиент", <Link className="text-primary hover:underline" to={`/klienti/${c.customerId}`}>{c.customer}</Link>],
                ["Телефон", c.phone && <a className="hover:text-primary hover:underline" href={`tel:${c.phone}`}>{c.phone}</a>],
                ["Е-пошта", c.email && <a className="break-all hover:text-primary hover:underline" href={`mailto:${c.email}`}>{c.email}</a>],
                ["Белешка", c.notes && <span className="whitespace-pre-line">{c.notes}</span>],
              ]} />
            </CardContent>
          </Card>
          {sees("/crm") && (
            <Card>
              <CardHeader><CardTitle>Потенцијални продажби</CardTitle></CardHeader>
              <CardContent>{!c.deals.length ? <p className="text-sm text-gray-400">Нема потенцијални продажби со овој контакт</p> : <DealTable rows={c.deals} />}</CardContent>
            </Card>
          )}
        </div>
        <Card className="min-w-0 lg:col-span-2">
          <CardHeader><CardTitle>Белешки и задачи</CardTitle></CardHeader>
          <CardContent className="space-y-2"><ActivityQuickAdd customerId={c.customerId} contactId={c.id} /><ActivityTimeline rows={c.activities} /></CardContent>
        </Card>
      </div>
      {edit && <ContactDialog initial={contactForm(c)} onClose={() => setEdit(false)} onDeleted={() => navigate(`/klienti/${c.customerId}?tab=kontakti`)} />}
    </div>
  );
}
