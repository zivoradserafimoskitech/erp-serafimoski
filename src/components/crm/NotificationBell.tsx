import { useState } from "react";
import { useNavigate } from "react-router";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn, formatDateTime } from "@/lib/utils";
import { AlarmClock, Bell, CalendarClock, FileText, Inbox } from "lucide-react";

const ICON: Record<string, typeof Bell> = { quote_followup: FileText, deal_overdue: CalendarClock, tasks_overdue: AlarmClock, portal_request: Inbox };

/** Ѕвонче во заглавјето: понуда без одговор, поминат рок за одлука, задачи што доцнат, барање од порталот. */
export default function NotificationBell({ className }: { className?: string }) {
  const nav = useNavigate();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const { data } = trpc.crm.notificationList.useQuery({ limit: 30 }, { refetchInterval: 5 * 60_000, retry: false });
  const after = { onSuccess: () => utils.crm.notificationList.invalidate() };
  const read = trpc.crm.notificationRead.useMutation(after);
  const readAll = trpc.crm.notificationReadAll.useMutation(after);
  const unread = data?.unread ?? 0;
  const label = unread ? `Известувања, ${unread} ${unread === 1 ? "непрочитано" : "непрочитани"}` : "Известувања";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className={cn("relative", className)} title={label} aria-label={label}>
          <Bell className="h-4 w-4" />
          {unread > 0 && (
            <span className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-none text-white">{unread > 99 ? "99+" : unread}</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
          <span className="font-display text-[15px] font-semibold">Известувања</span>
          {unread > 0 && <button type="button" className="text-[13px] text-primary hover:underline" disabled={readAll.isPending} onClick={() => readAll.mutate()}>Прочитај ги сите</button>}
        </div>
        <div className="max-h-[60vh] divide-y overflow-auto">
          {!data?.items.length ? (
            <p className="px-4 py-8 text-center text-sm text-muted-foreground">Нема известувања</p>
          ) : data.items.map((n) => {
            const Icon = ICON[n.kind] ?? Bell;
            return (
              <button key={n.id} type="button" className="flex w-full gap-3 px-4 py-2.5 text-left hover:bg-gray-50"
                onClick={() => { if (!n.read) read.mutate({ id: n.id }); if (n.link) { setOpen(false); nav(n.link); } }}>
                <Icon className={cn("mt-0.5 size-4 shrink-0", n.read ? "text-gray-300" : "text-primary")} />
                <span className="min-w-0 flex-1">
                  <span className={cn("block text-sm leading-snug", n.read ? "text-muted-foreground" : "font-medium")}>{n.title}</span>
                  <span className="block text-xs text-muted-foreground">{formatDateTime(n.createdAt)}{n.recipient ? ` · ${n.recipient}` : ""}</span>
                </span>
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
