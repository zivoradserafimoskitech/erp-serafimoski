import { useEffect, useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { toast } from "sonner";
import { useRole } from "@/lib/use-role";

const validEmail = (s: string) => !s.trim() || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.trim());

/** Кога програмата сама става задача „Јави се“ и дали наутро праќа порака со задачите. */
export default function ReminderSettingsDialog({ onClose }: { onClose: () => void }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const canSave = can("crm.crmRemindersSet");
  const { data } = trpc.crm.crmRemindersGet.useQuery();
  const { data: people } = trpc.crm.crmPeopleList.useQuery();
  const [f, setF] = useState({ enabled: true, days: "", digest: false, emails: {} as Record<string, string> });
  useEffect(() => { if (data) setF({ enabled: data.enabled, days: String(data.quoteFollowupDays ?? data.effectiveDays), digest: data.digest, emails: { ...data.emails } }); }, [data]);
  const fail = (e: { message: string }) => toast.error(e.message);
  const save = trpc.crm.crmRemindersSet.useMutation({ onSuccess: () => { toast.success("Зачувано"); utils.crm.crmRemindersGet.invalidate(); onClose(); }, onError: fail });
  const run = trpc.crm.crmRemindersRunNow.useMutation({
    onSuccess: (r) => { utils.crm.invalidate(); toast.success(r.tasksCreated ? `Додадени задачи: ${r.tasksCreated}` : "Проверено: нема нови задачи"); },
    onError: fail,
  });
  const names = [...new Set([...(people ?? []), ...Object.keys(f.emails)])];
  const days = parseInt(f.days, 10);
  const bad = !(days >= 1 && days <= 60) || Object.values(f.emails).some((e) => !validEmail(e));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (bad) return;
    save.mutate({ enabled: f.enabled, quoteFollowupDays: days, digest: f.digest, emails: Object.fromEntries(Object.entries(f.emails).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)) });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle>Потсетници</DialogTitle>
        <DialogDescription>Програмата сама става задача кога пратена понуда стои без одговор и кога ќе помине рокот за одлука. Задачата се затвора сама штом понудата се прифати, одбие или прати повторно.</DialogDescription>
        {!data ? <LoadingBlock /> : (
          <form onSubmit={submit} className="space-y-5">
            {data.disabledOnServer && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Потсетниците се исклучени во поставките на серверот, па нема да работат додека не се вклучат таму.</p>}
            <fieldset disabled={!canSave} className="min-w-0 space-y-5">
              <div className="flex items-center justify-between gap-4"><Label htmlFor="rem-on">Става задачи сама</Label><Switch id="rem-on" checked={f.enabled} onCheckedChange={(v) => setF({ ...f, enabled: v })} /></div>
              <div className="flex items-center justify-between gap-4">
                <Label htmlFor="rem-days">По колку дена без одговор на понуда</Label>
                <Input id="rem-days" type="number" min={1} max={60} className="w-20 text-right" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} />
              </div>
              <div className="space-y-3 border-t pt-4">
                <div className="flex items-start justify-between gap-4">
                  <div><Label htmlFor="rem-mail">Утринска порака со задачите</Label><p className="mt-0.5 text-[13px] text-muted-foreground">{data.mailReady ? "По 7 часот, на секој што има задачи за тој ден или задачи со поминат рок." : "Прво внеси поставки за праќање е-пошта во „Подесувања“."}</p></div>
                  <Switch id="rem-mail" checked={f.digest} disabled={!data.mailReady && !f.digest} onCheckedChange={(v) => setF({ ...f, digest: v })} />
                </div>
                {f.digest && (names.length ? (
                  <ul className="space-y-2">
                    {names.map((n) => (
                      <li key={n} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] items-center gap-3 text-sm">
                        <span className="truncate">{n}</span>
                        <Input type="email" aria-label={`Е-пошта на ${n}`} aria-invalid={!validEmail(f.emails[n] ?? "")} placeholder="не му се праќа порака" value={f.emails[n] ?? ""} onChange={(e) => setF({ ...f, emails: { ...f.emails, [n]: e.target.value } })} />
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-sm text-muted-foreground">Уште нема продавачи. Тие се појавуваат тука штом ќе се внесат на клиент, понуда или задача.</p>)}
              </div>
            </fieldset>
            <div className="flex flex-wrap justify-end gap-2">
              {can("crm.crmRemindersRunNow") && <Button type="button" variant="ghost" className="mr-auto" disabled={run.isPending} onClick={() => run.mutate()}>Провери сега</Button>}
              <Button type="button" variant="outline" onClick={onClose}>Затвори</Button>
              {canSave && <Button type="submit" disabled={bad || save.isPending}>Зачувај</Button>}
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
