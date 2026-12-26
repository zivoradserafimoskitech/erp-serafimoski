import { useState } from "react";
import { Building2, Gavel, Globe } from "lucide-react";
import { tabListPlate, tabPlate } from "@/components/ui/tabs-styles";
import FirmSearch from "./FirmSearch";
import { EuropeSearch, TenderSearch } from "./TenderSearch";

export type Mode = "firmi" | "nabavki" | "evropa";
export const asMode = (s: string | null): Mode => (s === "nabavki" || s === "evropa" ? s : "firmi");
const MODES = [
  { key: "firmi", label: "Фирми по дејност", icon: Building2 },
  { key: "nabavki", label: "Набавки во Македонија", icon: Gavel },
  { key: "evropa", label: "Огласи во Европа", icon: Globe },
] as const;

/** Сопствено барање: во именикот на фирми, во јавните набавки и во европските огласи. Пребаруваното останува додека страницата е отворена. */
export default function SearchTab({ mode, onMode, words, onOpen, onListed }: { mode: Mode; onMode: (m: Mode) => void; words: string[]; onOpen: (id: number) => void; onListed: () => void }) {
  const [seen, setSeen] = useState<Mode[]>([mode]);
  if (!seen.includes(mode)) setSeen([...seen, mode]);
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Каде да се бара" className={tabListPlate}>
        {MODES.map((m) => <button key={m.key} type="button" role="tab" aria-selected={mode === m.key} data-state={mode === m.key ? "active" : "inactive"} className={tabPlate} onClick={() => onMode(m.key)}><m.icon />{m.label}</button>)}
      </div>
      {seen.includes("firmi") && <div hidden={mode !== "firmi"}><FirmSearch onOpen={onOpen} onListed={onListed} /></div>}
      {seen.includes("nabavki") && <div hidden={mode !== "nabavki"}><TenderSearch words={words} onOpen={onOpen} onListed={onListed} /></div>}
      {seen.includes("evropa") && <div hidden={mode !== "evropa"}><EuropeSearch onOpen={onOpen} onListed={onListed} /></div>}
    </div>
  );
}
