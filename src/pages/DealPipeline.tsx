import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import DealFlow, { DealFlowMini } from "@/components/DealFlow";
import { Search } from "lucide-react";
import { PageTitle } from "@/components/layout/PageHeader";
import { DEAL_STAGES } from "@/lib/deal-stages";
import { cn } from "@/lib/utils";

const money = (n: number, c: string) => `${n.toLocaleString("mk-MK", { maximumFractionDigits: 0 })} ${c === "MKD" ? "ден" : c}`;

export default function DealPipeline() {
  const navigate = useNavigate();
  const [showClosed, setShowClosed] = useState(false);
  const [search, setSearch] = useState("");
  // избраниот чекор е во адресата (?stage=wo), за да може да се отвори од контролната табла
  const [params, setParams] = useSearchParams();
  const stageF = DEAL_STAGES.some(s => s.key === params.get("stage")) ? params.get("stage") : null;
  const setStageF = (key: string | null) => setParams(key ? { stage: key } : {}, { replace: true });
  const [open, setOpen] = useState<{ quotationId: number | null; orderId: number | null; number: string } | null>(null);
  const { data, isLoading } = trpc.ops.dealList.useQuery({ includeClosed: showClosed });
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const d of data ?? []) if (d.currentStage) m[d.currentStage] = (m[d.currentStage] ?? 0) + 1;
    return m;
  }, [data]);
  const rows = (data ?? []).filter(d =>
    (!stageF || d.currentStage === stageF) &&
    (!search || `${d.quoteNumber} ${d.customer ?? ""}`.toLowerCase().includes(search.toLowerCase())));

  return (
    <div className="space-y-6">
      <PageTitle title="Тек на нарачки" description="Секоја понуда и нарачка од прифаќање до наплата — на кој чекор е и што е следно" />

      {/* Чекорите по редослед; клик го филтрира списокот */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border shadow-xs sm:grid-cols-4 lg:grid-cols-8">
        {DEAL_STAGES.map(s => {
          const on = stageF === s.key, n = counts[s.key] ?? 0;
          return (
            <button key={s.key} type="button" aria-pressed={on} onClick={() => setStageF(on ? null : s.key)}
              className={cn("px-3 py-2.5 text-left transition-colors focus-visible:-outline-offset-2", on ? "bg-primary text-white" : "bg-card hover:bg-gray-50")}>
              <span className={cn("block text-[13px]", on ? "text-white" : "text-muted-foreground")}>{s.label}</span>
              <span className={cn("block text-[22px] font-semibold leading-tight", !on && !n && "text-gray-400")}>{n}</span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]"><Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input className="pl-9" placeholder="Пребарај понуда, нарачка или клиент..." value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        <label className="flex items-center gap-2 text-sm text-gray-600"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />Прикажи и завршени</label>
      </div>

      <Card><CardContent className="p-0">
        {isLoading ? <p className="py-10 text-center text-sm text-gray-400">Вчитување...</p>
          : !rows.length ? <p className="py-10 text-center text-sm text-gray-400">Нема нарачки во тек{stageF ? " на овој чекор" : ""}</p>
          : rows.map(d => {
            const cur = d.stages.find(s => s.status === "current");
            return (
              <button key={d.dealKey} onClick={() => setOpen({ quotationId: d.quotationId, orderId: d.orderId, number: d.quoteNumber })}
                className="w-full flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 border-b last:border-b-0 hover:bg-gray-50 text-left">
                <div className="w-44 min-w-0">
                  <div className="font-mono text-xs font-semibold text-gray-800">{d.quoteNumber}</div>
                  <div className="text-sm text-gray-600 truncate">{d.customer}</div>
                </div>
                <div className="text-sm tabular-nums text-gray-700 w-28 text-right">{money(d.total, d.currency)}</div>
                <DealFlowMini stages={d.stages} />
                <div className="flex-1 min-w-[160px] text-sm">
                  {d.closed ? <span className="text-emerald-700">Завршена</span> : <><span className="text-gray-400">Следно: </span><b className="text-gray-800">{cur?.label}</b><span className="text-gray-400"> · {cur?.detail}</span></>}
                </div>
              </button>
            );
          })}
      </CardContent></Card>

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader><DialogTitle>Тек на нарачка · {open?.number}</DialogTitle></DialogHeader>
          {open && <DealFlow quotationId={open.quotationId ?? undefined} orderId={open.quotationId ? undefined : open.orderId ?? undefined} />}
          {open?.quotationId && <button className="text-sm text-primary hover:underline text-left" onClick={() => navigate(`/ponudi?open=${open.quotationId}`)}>Отвори ја понудата →</button>}
          {open && !open.quotationId && open.orderId && <button className="text-sm text-primary hover:underline text-left" onClick={() => navigate(`/klienti?order=${open.orderId}`)}>Отвори ја нарачката →</button>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
