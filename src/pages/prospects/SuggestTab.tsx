import { useState } from "react";
import { Link } from "react-router";
import { trpc } from "@/providers/trpc";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import EmptyState from "@/components/layout/EmptyState";
import ErrorState from "@/components/layout/ErrorState";
import LoadingBlock from "@/components/layout/LoadingBlock";
import { toast } from "sonner";
import { useRole } from "@/lib/use-role";
import { FIND_KINDS, FIND_LABEL, type FindKind } from "@contracts/prospects";
import { amountText, Chips, ContactLine, Deadline, KindBadge, Meta, placeOf, SourceLink, type Prospect } from "./shared";

/** Што значи групата и што се прави со неа. */
const ABOUT: Record<FindKind | "all", string> = {
  all: "Прегледај ги: фирмите што ги ставаш на список те чекаат во „Мој список“ со датум за јавување, другите не се нудат повторно.",
  notice: "Овие институции сега бараат понуди. Понудата се поднесува преку системот во огласот, до рокот.",
  plan: "Овие институции го најавиле купувањето во годишниот план, а огласот уште не е објавен. Добро време да се јавиш.",
  won: "Овие фирми добиле работа во која може да им треба изработка. Некои може да ви се конкуренција, провери пред да се јавиш.",
  bought: "Овие институции веќе купувале такво нешто.",
  directory: "Фирми од дејностите што ги избра во „Што да бара“, по неколку секој ден.",
};

/** Предлози: што нашла програмата, со причина. Човек одлучува дали фирмата оди на списокот. */
export default function SuggestTab({ onOpen, onSearch, searched }: { onOpen: (id: number) => void; onSearch: (() => void) | null; searched: boolean }) {
  const { can } = useRole();
  const [kind, setKind] = useState<FindKind | "all">("all");
  const [limit, setLimit] = useState(50);
  const [gone, setGone] = useState<ReadonlySet<number>>(new Set());
  const counts = trpc.prospects.prospectCounts.useQuery();
  const list = trpc.prospects.prospectList.useQuery({ view: "suggest", kind: kind === "all" ? undefined : kind, limit }, { placeholderData: (prev) => prev });
  const hide = (id: number, on: boolean) => setGone((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  const move = trpc.prospects.prospectMove.useMutation();
  const canMove = can("prospects.prospectMove");

  const decide = (p: Prospect, status: "todo" | "no") => {
    hide(p.id, true);
    move.mutate({ ids: [p.id], status }, {
      onError: (e) => { hide(p.id, false); toast.error(e.message); },
      onSuccess: () => toast.success(status === "todo" ? `На списокот: ${p.name}` : p.type === "institution" ? "Овој оглас е тргнат. Ќе се предложи пак ако објават друг." : "Фирмата нема повеќе да се предлага", {
        action: { label: "Врати", onClick: () => move.mutate({ ids: [p.id], status: "new" }, { onSuccess: () => hide(p.id, false), onError: (e) => toast.error(e.message) }) },
      }),
    });
  };

  const c = counts.data, kinds = FIND_KINDS.filter((k) => c?.kinds[k]);
  const rows = (list.data?.rows ?? []).filter((p) => !gone.has(p.id)), total = list.data?.total ?? 0;
  if (list.error) return <Card><ErrorState message={list.error.message} onRetry={() => list.refetch()} /></Card>;
  if (!list.data || !c) return <LoadingBlock />;
  if (!c.suggest) {
    return (
      <Card>
        <EmptyState title={searched ? "Сите предлози се прегледани" : "Уште не е барано"}
          description={searched ? "Новите доаѓаат со следното барање. Дотогаш можеш и сам да бараш во „Пребарај“." : "Првото барање трае една до две минути: огласи, планови, склучени договори и фирми од именикот."}
          action={!searched && onSearch ? <Button onClick={onSearch}>Барај сега</Button> : undefined} />
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      {kinds.length > 1 && <Chips label="Вид на предлог" value={kind} onChange={(k) => { setKind(k); setLimit(50); }} items={[{ key: "all" as const, label: "Сите", count: c.suggest }, ...kinds.map((k) => ({ key: k, label: FIND_LABEL[k].many, count: c.kinds[k] }))]} />}
      <p className="max-w-[80ch] text-sm text-muted-foreground">{ABOUT[kinds.length === 1 ? kinds[0] : kind]}</p>
      <Card>
        {!rows.length ? <EmptyState title="Во оваа група нема повеќе предлози" /> : (
          <ul className="divide-y">
            {rows.map((p) => (
              <li key={p.id} className="flex flex-col gap-x-6 gap-y-3 px-4 py-4 sm:px-5 lg:flex-row lg:items-start">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <button type="button" className="text-left text-[15px] font-semibold leading-snug hover:text-primary" onClick={() => onOpen(p.id)}>{p.name}</button>
                    <KindBadge kind={p.kind} />
                    {p.customerId && <Link to={`/klienti/${p.customerId}`}><Badge variant="success">Ваш клиент</Badge></Link>}
                  </p>
                  {p.reason && <p className="max-w-[90ch] text-sm">{p.reason}</p>}
                  <Meta>{[placeOf(p), p.deadline && <Deadline key="d" date={p.deadline} />, amountText(p), p.reasonUrl && <SourceLink key="s" kind={p.kind} url={p.reasonUrl} />]}</Meta>
                  <ContactLine f={p} />
                </div>
                {canMove && (
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" onClick={() => decide(p, "todo")}>На список</Button>
                    <Button size="sm" variant="outline" onClick={() => decide(p, "no")}>Не е за нас</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {total > limit && <div className="border-t p-3 text-center"><Button variant="ghost" size="sm" disabled={list.isFetching} onClick={() => setLimit((n) => Math.min(200, n + 50))}>Прикажи уште</Button></div>}
      </Card>
    </div>
  );
}
