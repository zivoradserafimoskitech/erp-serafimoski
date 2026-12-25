import type { ReactNode } from "react";
import { Link } from "react-router";
import { ExternalLink, Globe, Mail, Phone, Search, UserRound } from "lucide-react";
import type { RouterOutputs } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { day, money, Tag } from "@/components/crm/shared";
import { cn, todayIso } from "@/lib/utils";
import { activity, countryLabel, FIND_LABEL, PROSPECT_LABEL, type FindKind, type ProspectStatus } from "@contracts/prospects";

export type Prospect = RouterOutputs["prospects"]["prospectList"]["rows"][number];
export type SearchState = RouterOutputs["prospects"]["searchState"];

const KIND_OTHER: Record<string, string> = { manual: "Додадена рачно", import: "Увезена од табела" };
const KIND_OTHER_MANY: Record<string, string> = { manual: "Додадени рачно", import: "Увезени од табела" };
/** За група: „Отворени огласи“, „Добиле договор“… */
export const kindMany = (kind: string) => FIND_LABEL[kind as FindKind]?.many ?? KIND_OTHER_MANY[kind] ?? kind;
/** Од каде е фирмата и зошто е тука: „Бара понуди“, „Доби договор“… */
export const kindLabel = (kind: string) => FIND_LABEL[kind as FindKind]?.label ?? KIND_OTHER[kind] ?? kind;
/** Отворениот оглас има рок, па единствен е обоен. */
export const KindBadge = ({ kind }: { kind: string }) => (kind === "notice" ? <Badge variant="info">{kindLabel(kind)}</Badge> : <Tag>{kindLabel(kind)}</Tag>);

const STATUS_VARIANT: Record<ProspectStatus, "secondary" | "info" | "success" | "outline"> = { new: "secondary", todo: "info", contacted: "info", client: "success", no: "outline", expired: "outline" };
export const StatusBadge = ({ status }: { status: ProspectStatus }) => <Badge variant={STATUS_VARIANT[status]}>{PROSPECT_LABEL[status]}</Badge>;

/** Место; државата се пишува само кога не е Македонија. */
export const placeOf = (f: { city?: string | null; country?: string | null }) => [f.city, f.country && f.country !== "MK" ? countryLabel(f.country) : null].filter(Boolean).join(", ");
export const activityLabel = (key: string | null | undefined) => (key && key !== "ostanato" ? activity(key)?.one ?? null : null);

const daysTo = (iso: string) => Math.round((Date.parse(`${iso}T12:00:00Z`) - Date.parse(`${todayIso()}T12:00:00Z`)) / 86_400_000);
const inDays = (n: number) => (n === 0 ? "денес" : n === 1 ? "утре" : `уште ${n} дена`);
/** Рок за понуди: последните три дена се истакнати. */
export function Deadline({ date }: { date: string }) {
  const n = daysTo(date);
  return <span className={cn("whitespace-nowrap", n < 0 ? "text-muted-foreground" : n <= 3 ? "font-semibold text-amber-700" : "")}>рок {day(date)} ({n < 0 ? "помина" : inDays(n)})</span>;
}
/** Кога да се јави: доцнењето е црвено. */
export function CallDate({ date }: { date: string | null }) {
  if (!date) return <span className="whitespace-nowrap text-muted-foreground">без датум</span>;
  const n = daysTo(date);
  return <span className={cn("whitespace-nowrap tabular-nums", n < 0 ? "font-semibold text-red-600" : n === 0 ? "font-semibold" : "text-muted-foreground")}>{n === 0 ? "јави се денес" : `јави се ${day(date)}`}{n < 0 ? ` (доцни ${-n} ${n === -1 ? "ден" : "дена"})` : ""}</span>;
}

const OUT = "inline-flex items-center gap-1 text-primary hover:underline [&>svg]:size-3.5 [&>svg]:shrink-0";
/** Врска надвор од програмата, во нов прозорец. */
export const OutLink = ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
  <a className={cn(OUT, className)} href={href} target="_blank" rel="noreferrer">{children}<ExternalLink /></a>
);
const SOURCE_TEXT: Record<string, string> = { notice: "Огласот", plan: "Годишниот план", won: "Договорот", bought: "Договорот" };
export const SourceLink = ({ kind, url }: { kind: string; url: string | null | undefined }) => (url ? <OutLink href={url}>{SOURCE_TEXT[kind] ?? "Извор"}</OutLink> : null);

const siteText = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/.*$/, "");
/** Пребарување на интернет со името на фирмата, во прелистувачот на корисникот. */
export const webSearchUrl = (f: { name: string; city?: string | null; country?: string | null }) => `https://www.google.com/search?q=${encodeURIComponent([f.name, placeOf(f), "телефон"].filter(Boolean).join(" "))}`;

type ContactOf = { name: string; city?: string | null; country?: string | null; contactPerson?: string | null; phone?: string | null; email?: string | null; website?: string | null; fromDirectory?: boolean };
/** Лице, телефон, е-пошта и страница. Без телефон: врска што го бара на интернет. */
export function ContactLine({ f, className, search = true }: { f: ContactOf; className?: string; search?: boolean }) {
  return (
    <p className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-sm [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-gray-400", className)}>
      {f.contactPerson && <span className="inline-flex items-center gap-1.5"><UserRound />{f.contactPerson}</span>}
      {f.phone && <a className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium hover:text-primary" href={`tel:${f.phone.replace(/[^\d+]/g, "")}`}><Phone />{f.phone}</a>}
      {f.email && <a className="inline-flex min-w-0 items-center gap-1.5 break-all hover:text-primary" href={`mailto:${f.email}`}><Mail />{f.email}</a>}
      {f.website && <a className="inline-flex min-w-0 items-center gap-1.5 break-all hover:text-primary" href={f.website} target="_blank" rel="noreferrer"><Globe />{siteText(f.website)}</a>}
      {!f.phone && search && <a className="inline-flex items-center gap-1.5 text-primary hover:underline [&>svg]:text-primary" href={webSearchUrl(f)} target="_blank" rel="noreferrer"><Search />Побарај телефон на интернет</a>}
      {f.fromDirectory && (f.phone || f.email) && <span className="text-[13px] text-muted-foreground">од именикот, провери го</span>}
    </p>
  );
}

/** Износот е проценка кај отворените огласи, а вредност на договорот кај склучените. */
export const amountText = (f: { kind: string; amount?: number | null; currency?: string | null }) => (f.amount ? `${f.kind === "notice" || f.kind === "plan" ? "проценето" : "договор"} ${money(f.amount, f.currency)}` : null);

/** Ситните податоци под причината, одделени со точка. */
export function Meta({ children, className }: { children: ReactNode[]; className?: string }) {
  const shown = children.filter(Boolean);
  return shown.length ? <p className={cn("text-[13px] text-muted-foreground", className)}>{shown.map((c, i) => <span key={i}>{i ? " · " : ""}{c}</span>)}</p> : null;
}

/** Веќе ја имаме: клиент или на списокот. */
export function KnownTag({ customer, listed, onOpen }: { customer: { id: number; name: string } | null; listed: { id: number; status: ProspectStatus } | null; onOpen: (id: number) => void }) {
  if (customer) return <Link to={`/klienti/${customer.id}`} className="rounded-sm" title={`Клиент: ${customer.name}`}><Badge variant="success">Ваш клиент</Badge></Link>;
  if (!listed) return null;
  return <button type="button" className="rounded-sm" title="Отвори ја фирмата" onClick={() => onOpen(listed.id)}><StatusBadge status={listed.status} /></button>;
}

/** Избор меѓу неколку групи со број: ист изглед на трите дела. */
export function Chips<K extends string>({ items, value, onChange, label }: { items: { key: K; label: string; count?: number | null }[]; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {items.map((x) => (
        <button key={x.key} type="button" aria-pressed={value === x.key} onClick={() => onChange(x.key)}
          className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors", value === x.key ? "border-primary bg-primary/10 font-medium text-primary" : "bg-card text-gray-600 hover:bg-muted")}>
          {x.label}{x.count !== undefined && <span className="tabular-nums">{x.count === null ? "…" : x.count.toLocaleString("mk-MK")}</span>}
        </button>
      ))}
    </div>
  );
}

/** „1 фирма“, „21 фирма“, „35 фирми“. */
export const firms = (n: number) => `${n.toLocaleString("mk-MK")} ${n % 10 === 1 && n % 100 !== 11 ? "фирма" : "фирми"}`;
