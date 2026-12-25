import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import PageHeader from "@/components/layout/PageHeader";
import PageTabs from "@/components/layout/PageTabs";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { cn } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { ACT_META, type ActivityRow } from "@/components/crm/shared";
import { ActivityTimeline } from "@/components/crm/ActivityLog";
import { TaskRow } from "@/components/crm/TaskRow";
import { TaskDialog } from "@/components/crm/TaskDialog";
import ReminderSettingsDialog from "@/components/crm/ReminderSettingsDialog";
import { BellRing, ChevronRight, ListTodo, NotebookText, Phone, Plus } from "lucide-react";

const TABS = [
  { key: "zadaci", label: "Задачи", icon: ListTodo },
  { key: "dnevnik", label: "Дневник на разговори", icon: NotebookText },
] as const;
type Tab = (typeof TABS)[number]["key"];

/** Што треба да се направи денес и до кога, и сè што е разговарано со клиентите. */
export default function Tasks() {
  const { can } = useRole();
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get("tab") === "dnevnik" ? "dnevnik" : "zadaci";
  const [who, setWho] = useState("me");
  const [kind, setKind] = useState("");
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);
  const { data: people } = trpc.crm.crmPeopleList.useQuery();
  const mine = trpc.crm.myTasksList.useQuery(who === "me" ? {} : who === "all" ? { all: true } : { assignee: who.slice(2) }, { placeholderData: (prev) => prev, refetchInterval: 60_000 });
  const log = trpc.crm.activityFeedList.useQuery({ kind: (kind || undefined) as any, limit: 300 }, { enabled: tab === "dnevnik", placeholderData: (prev) => prev });
  const t = mine.data;
  // без вистинска најава нема „мои“: се гледаат задачите на сите
  const anonymous = who === "me" && !!t && !t.who;
  const single = who !== "all" && !anonymous;
  const none = !!t && !Object.values(t.counts).some(Boolean);

  return (
    <div className="space-y-5">
      <PageHeader title="Мои задачи" description="Кому да се јавиш, што си ветил и до кога. Задачите за понуди без одговор програмата ги става сама."
        actions={<>
          {can("crm.crmRemindersSet") && <Button variant="outline" onClick={() => setSettings(true)}><BellRing className="h-4 w-4 mr-1.5" />Потсетници</Button>}
          {can("crm.activityUpsert") && <Button onClick={() => setAdding(true)}><Plus className="h-4 w-4 mr-1.5" />Нова задача</Button>}
        </>} />
      <PageTabs tabs={TABS} value={tab} onChange={(k) => setParams(k === "zadaci" ? {} : { tab: k }, { replace: true })} />

      {tab === "zadaci" && (
        <div className="space-y-4">
          <Select value={anonymous ? "all" : who} onValueChange={setWho}>
            <SelectTrigger className="w-full sm:w-64" aria-label="Чии задачи"><SelectValue /></SelectTrigger>
            <SelectContent>
              {!anonymous && <SelectItem value="me">Мои задачи</SelectItem>}
              <SelectItem value="all">Задачи на сите</SelectItem>
              {(people ?? []).map((p) => <SelectItem key={p} value={`p:${p}`}>{p}</SelectItem>)}
            </SelectContent>
          </Select>
          {(who === "me" || who === "all") && <NewFirms all={who === "all" || anonymous} />}
          {mine.error ? <Card><ErrorState message={mine.error.message} onRetry={() => mine.refetch()} /></Card> : !t ? <LoadingBlock /> : none ? (
            <Card><EmptyState title="Нема отворени задачи" description="Задача се додава тука, на клиентот или на картичката во „Потенцијални продажби“." /></Card>
          ) : (
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
              <div className="min-w-0 space-y-5">
                {!!t.overdue.length && <Group title="Со поминат рок" late rows={t.overdue} showAssignee={!single} />}
                <Group title="Денес" rows={t.today} showAssignee={!single} empty="Нема задачи за денес" />
              </div>
              <div className="min-w-0 space-y-5">
                <Group title="Следните 7 дена" rows={t.upcoming} showAssignee={!single} empty="Нема задачи за следните 7 дена" />
                {!!t.later.length && <Group title="Подоцна или без рок" rows={t.later} showAssignee={!single} />}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "dnevnik" && (
        <div className="space-y-4">
          <Select value={kind || "all"} onValueChange={(v) => setKind(v === "all" ? "" : v)}>
            <SelectTrigger className="w-full sm:w-64" aria-label="Вид"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="all">Сите записи</SelectItem>{Object.entries(ACT_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
          </Select>
          <Card><CardContent>{log.error ? <ErrorState message={log.error.message} onRetry={() => log.refetch()} /> : log.isLoading ? <LoadingBlock /> : <ActivityTimeline rows={log.data} empty="Уште нема записи. Разговор се запишува на клиентот или на картичката." />}</CardContent></Card>
        </div>
      )}

      {adding && <TaskDialog onClose={() => setAdding(false)} />}
      {settings && <ReminderSettingsDialog onClose={() => setSettings(false)} />}
    </div>
  );
}

/** Фирми од „Најди клиенти“ на кои денес треба да им се јави. Ги нема меѓу задачите, зашто уште не се клиенти. */
function NewFirms({ all }: { all: boolean }) {
  const { sees } = useRole();
  const { data } = trpc.prospects.dueStats.useQuery();
  const n = (all ? data?.all : data?.mine) ?? 0;
  if (!n || !sees("/najdi-klienti")) return null;
  return (
    <Link to="/najdi-klienti?tab=spisok" className="flex items-center gap-3 rounded-lg border bg-card px-5 py-3.5 text-sm transition-colors hover:bg-muted">
      <Phone className="size-4 shrink-0 text-primary" /><span className="min-w-0">Нови фирми за јавување денес: <strong className="font-semibold tabular-nums">{n.toLocaleString("mk-MK")}</strong></span><ChevronRight className="ml-auto size-4 shrink-0 text-gray-400" />
    </Link>
  );
}

function Group({ title, rows, late, showAssignee, empty }: { title: string; rows: ActivityRow[]; late?: boolean; showAssignee?: boolean; empty?: string }) {
  return (
    <Card>
      <CardHeader><CardTitle className={cn(late && "text-red-600")}>{title} <span className="font-normal text-muted-foreground">{rows.length || ""}</span></CardTitle></CardHeader>
      <CardContent>{!rows.length ? <p className="text-sm text-muted-foreground">{empty}</p> : <ul className="-my-2.5 divide-y">{rows.map((t) => <TaskRow key={t.id} t={t} showAssignee={showAssignee} />)}</ul>}</CardContent>
    </Card>
  );
}
