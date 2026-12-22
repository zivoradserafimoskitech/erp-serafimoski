import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { cn, formatDate } from "@/lib/utils";
import { curMk, fmtQty } from "@/lib/format";
import { docStatus, type DocKind } from "@/lib/doc-status";
import { useRole } from "@/lib/use-role";
import { Phone, Users, Mail, MapPin, StickyNote, ListTodo, CheckCircle2, Circle } from "lucide-react";
import { DEAL_STAGE_LABEL, type DealStage } from "@contracts/crm";

/** Износ за преглед, без децимали: 250.000 ден. Точните износи се на документите. */
export const money = (n: number | null | undefined, currency?: string | null) => (n === null || n === undefined ? "—" : `${fmtQty(n, 0)} ${curMk(currency)}`);
/** Датум ДД.ММ.ГГГГ, а празно кога го нема. */
export const day = (d: string | null | undefined) => (d ? formatDate(`${d.slice(0, 10)}T12:00:00`) : "");

export const ACT_META: Record<string, { label: string; icon: typeof Phone }> = {
  call: { label: "Повик", icon: Phone },
  meeting: { label: "Средба", icon: Users },
  email: { label: "Е-пошта", icon: Mail },
  visit: { label: "Посета", icon: MapPin },
  note: { label: "Белешка", icon: StickyNote },
  task: { label: "Задача", icon: ListTodo },
};

/** Боја на колоната на таблата. */
export const STAGE_LINE: Record<DealStage, string> = {
  new: "bg-[#ecc26a]", contacted: "bg-[#cd8a34]", quoting: "bg-[#9c4d7a]", quoted: "bg-[#3d71b8]", won: "bg-emerald-500", lost: "bg-gray-300",
};

/** Фаза на потенцијална продажба: точка во бојата на колоната и име. */
export function StageBadge({ stage, className }: { stage: string; className?: string }) {
  const s = (stage in DEAL_STAGE_LABEL ? stage : "new") as DealStage;
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]", className)}><span className={cn("size-2 shrink-0 rounded-full", STAGE_LINE[s])} />{DEAL_STAGE_LABEL[s]}</span>;
}

export function DocBadge({ kind, status }: { kind: DocKind; status: string }) {
  const s = docStatus(kind, status);
  return <Badge className={s.cls}>{s.label}</Badge>;
}

export function Tag({ children }: { children: React.ReactNode }) {
  return <span className="inline-flex items-center rounded-sm border bg-gray-50 px-1.5 py-0.5 text-xs leading-4 text-gray-600">{children}</span>;
}

/** Предлози за продавач или извршител: корисници од Продажба и имиња што веќе се користени. */
export function PeopleDatalist({ id }: { id: string }) {
  const { data } = trpc.crm.crmPeopleList.useQuery();
  return <datalist id={id}>{(data ?? []).map((n) => <option key={n} value={n} />)}</datalist>;
}

export type ActivityRow = {
  id: number; kind: string; subject: string; notes: string | null; dueDate: string | null; doneAt: any; assignee: string | null;
  createdBy: string | null; createdAt: any; customer: string | null; customerId: number | null; contact: string | null; contactId: number | null;
  opportunity: string | null; opportunityId: number | null; quotationId: number | null; auto: boolean;
};

const INLINE = "text-primary hover:underline";

/** Со што е поврзан записот: клиент, контакт лице, потенцијална продажба. */
export function ActivityLinks({ a, className }: { a: ActivityRow; className?: string }) {
  const links = [
    a.customerId ? { to: `/klienti/${a.customerId}`, text: a.customer } : null,
    a.contactId ? { to: `/klienti/kontakt/${a.contactId}`, text: a.contact } : null,
    a.opportunityId ? { to: `/crm?deal=${a.opportunityId}`, text: a.opportunity } : null,
  ].filter((l) => l?.text) as { to: string; text: string }[];
  if (!links.length) return null;
  return <span className={className}>{links.map((l, i) => <span key={l.to}>{i ? " · " : ""}<Link className={INLINE} to={l.to}>{l.text}</Link></span>)}</span>;
}

/** Кругче за завршување задача; без дозвола само го покажува статусот. */
export function DoneButton({ a, className }: { a: { id: number; doneAt: any; subject: string }; className?: string }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const done = trpc.crm.activityDone.useMutation({ onSuccess: () => utils.crm.invalidate(), onError: (e) => toast.error(e.message) });
  const label = a.doneAt ? "Врати ја задачата како незавршена" : "Означи како завршена";
  return (
    <button type="button" disabled={!can("crm.activityDone") || done.isPending} title={label} aria-label={`${label}: ${a.subject}`} onClick={() => done.mutate({ id: a.id, done: !a.doneAt })}
      className={cn("-m-1.5 grid size-8 shrink-0 place-items-center rounded-full text-gray-400 enabled:hover:text-primary", className)}>
      {a.doneAt || done.isPending ? <CheckCircle2 className="size-[18px] text-emerald-600" /> : <Circle className="size-[18px]" />}
    </button>
  );
}
