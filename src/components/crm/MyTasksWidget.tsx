import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useRole } from "@/lib/use-role";
import { TaskRow } from "./TaskRow";

/** Моите задачи што доцнат, за денес и за следните 7 дена. Се гледа само кај улогите што работат во Продажба. */
export default function MyTasksWidget({ limit = 6 }: { limit?: number }) {
  const { sees } = useRole();
  const show = sees("/zadaci");
  const { data } = trpc.crm.myTasksList.useQuery(undefined, { refetchInterval: 60_000, enabled: show });
  if (!show) return null;
  const rows = [...(data?.overdue ?? []), ...(data?.today ?? []), ...(data?.upcoming ?? [])];
  const c = data?.counts;
  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <CardTitle>{data && !data.who ? "Задачи" : "Мои задачи"}</CardTitle>
        {!!c && (
          <p className="text-[13px] text-muted-foreground">
            {!!c.overdue && <span className="font-semibold text-red-600">{c.overdue} со поминат рок · </span>}
            {c.today} за денес · {c.upcoming} следните 7 дена
          </p>
        )}
      </CardHeader>
      <CardContent>
        {data && !rows.length ? (
          <p className="py-2 text-sm text-muted-foreground">Нема задачи за следните 7 дена.</p>
        ) : (
          <ul className="-my-2.5 divide-y">{rows.slice(0, limit).map((t) => <TaskRow key={t.id} t={t} />)}</ul>
        )}
        <Link to="/zadaci" className="mt-5 inline-block text-sm font-medium text-primary hover:underline">Сите задачи{rows.length > limit ? ` (уште ${rows.length - limit})` : ""}</Link>
      </CardContent>
    </Card>
  );
}
