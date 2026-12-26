import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ClipboardList, Lightbulb, Radar, Search, SlidersHorizontal } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import PageHeader from "@/components/layout/PageHeader";
import PageTabs from "@/components/layout/PageTabs";
import { toast } from "sonner";
import { day } from "@/components/crm/shared";
import { formatDateTime } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { countryLabel } from "@contracts/prospects";
import ListTab from "./prospects/ListTab";
import ProspectDialog from "./prospects/ProspectDialog";
import SearchSettingsDialog from "./prospects/SearchSettingsDialog";
import SearchTab, { asMode } from "./prospects/SearchTab";
import SuggestTab from "./prospects/SuggestTab";
import { firms, type SearchState } from "./prospects/shared";

type Tab = "predlozi" | "prebaraj" | "spisok";
const asTab = (s: string | null): Tab => (s === "prebaraj" || s === "spisok" ? s : "predlozi");

/** Најди клиенти: што нашла програмата, сопствено пребарување и список за јавување. */
export default function FindClients() {
  const { can } = useRole();
  const [params, setParams] = useSearchParams();
  const tab = asTab(params.get("tab")), mode = asMode(params.get("nacin")), firm = Number(params.get("firma")) || null;
  const [settings, setSettings] = useState(false);
  const [searchSeen, setSearchSeen] = useState(tab === "prebaraj");
  if (tab === "prebaraj" && !searchSeen) setSearchSeen(true);
  const change = (patch: Record<string, string | null>) => setParams((p) => { const n = new URLSearchParams(p); for (const [k, v] of Object.entries(patch)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const open = (id: number) => change({ firma: String(id) });
  const toList = () => change({ tab: "spisok" });

  const utils = trpc.useUtils();
  const { data: state } = trpc.prospects.searchState.useQuery(undefined, { refetchInterval: (q) => (q.state.data?.progress || q.state.data?.directory.running ? 1500 : 60_000) });
  const { data: counts } = trpc.prospects.prospectCounts.useQuery();
  const start = trpc.prospects.searchRun.useMutation({ onSuccess: () => { void utils.prospects.searchState.refetch(); }, onError: (e) => { toast.error(e.message); } });
  const running = !!state?.progress || start.isPending;
  // кога барањето ќе заврши додека страницата е отворена, новите веднаш се гледаат
  const was = useRef(false);
  useEffect(() => {
    if (was.current && state && !state.progress) {
      void utils.prospects.invalidate();
      const n = (state.run?.added ?? 0) + (state.run?.updated ?? 0);
      if (n) toast.success(`Најдени: ${firms(n)}`); else toast.info("Нема ништо ново од последното барање");
    }
    was.current = !!state?.progress;
  }, [state, utils]);

  const label = (text: string, n: number | undefined) => <>{text}{!!n && <span className="tabular-nums text-muted-foreground">{n.toLocaleString("mk-MK")}</span>}</>;
  return (
    <div className="space-y-5">
      <PageHeader title="Најди клиенти" description="Секое утро програмата ги прегледува јавните набавки, европските огласи и именикот на фирми, и предлага на кого да му се јавиш и зошто."
        actions={<>
          <Button variant="outline" onClick={() => setSettings(true)}><SlidersHorizontal />Што да бара</Button>
          {can("prospects.searchRun") && <Button disabled={running || !state} onClick={() => start.mutate()}><Radar />{running ? "Се бара…" : "Барај сега"}</Button>}
        </>} />
      {state && <RunLine state={state} />}
      <PageTabs<Tab> value={tab} onChange={(k) => change({ tab: k === "predlozi" ? null : k })} tabs={[
        { key: "predlozi", label: label("Предлози", counts?.suggest), icon: Lightbulb },
        { key: "prebaraj", label: "Пребарај", icon: Search },
        { key: "spisok", label: label("Мој список", counts?.list), icon: ClipboardList },
      ]} />
      {tab === "predlozi" && <SuggestTab onOpen={open} onSearch={can("prospects.searchRun") && !running ? () => start.mutate() : null} searched={!!state?.run} />}
      {searchSeen && <div hidden={tab !== "prebaraj"}><SearchTab mode={mode} onMode={(m) => change({ nacin: m === "firmi" ? null : m })} words={state?.settings.words ?? []} onOpen={open} onListed={toList} /></div>}
      {tab === "spisok" && <ListTab onOpen={open} />}
      {state && <Sources state={state} />}
      {firm && <ProspectDialog key={firm} id={firm} onClose={() => change({ firma: null })} onOpen={open} />}
      {settings && <SearchSettingsDialog onClose={() => setSettings(false)} />}
    </div>
  );
}

/** Напредок додека се бара; инаку кога последен пат е барано и што не успеало. */
function RunLine({ state }: { state: SearchState }) {
  const p = state.progress, r = state.run;
  if (p) {
    return (
      <div className="space-y-2 rounded-lg border bg-card px-4 py-3" aria-live="polite">
        <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm"><span>{p.step}</span><span className="tabular-nums text-muted-foreground">{p.done} од {p.total}</span></p>
        <Progress value={p.total ? Math.round((p.done / p.total) * 100) : 0} />
      </div>
    );
  }
  if (!r) return null;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">Последно барање: {formatDateTime(r.finishedAt ?? r.startedAt)}, {r.added ? `нови: ${firms(r.added)}` : "ништо ново"}{r.updated ? `, дополнети: ${r.updated}` : ""}. {state.settings.enabled ? "Следно: наредното утро по 6 часот." : "Секојдневното барање е исклучено."}</p>
      {(!!r.problems.length || r.note) && (
        <div className="max-w-[90ch] rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800">
          {r.problems.map((m) => <p key={m}>{m}</p>)}{r.note && <p>{r.note}</p>}
        </div>
      )}
    </div>
  );
}

/** Од каде се податоците и колку се свежи. */
function Sources({ state }: { state: SearchState }) {
  const d = state.directory, loaded = Object.entries(d.countries);
  return (
    <p className="max-w-[110ch] text-[13px] leading-relaxed text-muted-foreground">
      Извори: Систем за електронски јавни набавки (e-nabavki.gov.mk), европски огласи TED (ted.europa.eu)
      {loaded.length ? `, именик Overture Maps за ${loaded.map(([c, x]) => `${countryLabel(c)} (${firms(x.rows)}, издание ${day(x.release)})`).join(", ")}` : ", именик Overture Maps"}.
      {" "}Податоците се јавни, но може да се застарени: провери ги пред да пратиш понуда.
      {d.running && ` Во тек е вчитување на именикот за ${countryLabel(d.running.country)}: ${d.running.step.toLowerCase()}.`}
      {!d.running && d.error && ` Именикот за ${countryLabel(d.error.country)} не се вчита: ${d.error.message}`}
    </p>
  );
}
