import { useEffect, useMemo, useRef, useState } from "react";
import { FileUp, Loader2 } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { todayIso } from "@/lib/utils";
import { readTable, type ReadSheet } from "@/lib/xlsx-read";
import { findHeader, guessColumns, IMPORT_FIELDS, IMPORT_KEYS, IMPORT_LIMIT, readImport, type ImportField } from "@contracts/prospect-import";
import { firms } from "./shared";
import { CallPlanFields, toPlan } from "./SaveBar";

/** Листот што најмногу личи на список фирми: има столб со име и најмногу препознаени столбови. */
function bestSheet(sheets: ReadSheet[]): number {
  const score = sheets.map((s) => { const g = guessColumns(s.rows[findHeader(s.rows)] ?? []); return (g.includes("name") || g.includes("legalName") ? 100 : 0) + g.filter(Boolean).length; });
  return score.indexOf(Math.max(...score));
}

/** Увоз од Excel или CSV: програмата сама препознава што е во кој столб, а пред увоз кажува кои фирми веќе ги имате. */
export default function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<{ name: string; sheets: ReadSheet[] } | null>(null);
  const [sheet, setSheet] = useState(0);
  const [columns, setColumns] = useState<(ImportField | null)[]>([]);
  const [plan, setPlan] = useState({ from: todayIso(), perDay: "5" });
  const [dated, setDated] = useState(true);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => file?.sheets[sheet]?.rows ?? [], [file, sheet]);
  const at = useMemo(() => findHeader(rows), [rows]);
  const header = useMemo(() => { const width = Math.max(0, ...rows.slice(Math.max(0, at)).map((r) => r.length)); return Array.from({ length: Math.min(60, width) }, (_, i) => rows[at]?.[i] ?? ""); }, [rows, at]);
  const body = useMemo(() => rows.slice(at + 1), [rows, at]);
  const chooseSheet = (sheets: ReadSheet[], i: number) => { setSheet(i); setColumns(guessColumns(sheets[i].rows[findHeader(sheets[i].rows)] ?? [])); };
  const open = async (f: File | undefined) => {
    if (!f) return; setError(null); setReading(true);
    try { const sheets = await readTable(f); setFile({ name: f.name, sheets }); chooseSheet(sheets, bestSheet(sheets)); } catch (e) { setFile(null); setError((e as Error).message); } finally { setReading(false); }
  };

  const named = columns.includes("name") || columns.includes("legalName");
  const found = useMemo(() => (named ? readImport(body, columns) : []), [named, body, columns]);
  const check = trpc.prospects.prospectImport.useMutation({ onError: (e) => setError(e.message) });
  const { mutate: runCheck, reset } = check;
  useEffect(() => {
    reset(); setError(null); if (!found.length || found.length > IMPORT_LIMIT || !file) return;
    const t = setTimeout(() => runCheck({ file: file.name.slice(0, 120), dryRun: true, rows: found, calls: null }), 300);
    return () => clearTimeout(t);
  }, [found, file, runCheck, reset]);
  const save = trpc.prospects.prospectImport.useMutation({
    onSuccess: ({ counts: n }) => { toast.success([n.new && `Внесени: ${firms(n.new)}`, n.moved && `од предлозите на списокот: ${n.moved}`].filter(Boolean).join(", ") || "Нема нови фирми"); onDone(); },
    onError: (e) => toast.error(e.message),
  });
  const c = check.data?.counts, known = (check.data?.results ?? []).filter((r) => r.result === "customer" || r.result === "listed");
  const setCol = (i: number, f: ImportField | null) => setColumns((l) => header.map((_, k) => (k === i ? f : f && l[k] === f ? null : l[k] ?? null)));
  // предлозите што ги има и во табелата исто така одат на списокот
  const canSave = !!c && (c.new > 0 || c.moved > 0) && !save.isPending;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle>Увези фирми од табела</DialogTitle>
        <DialogDescription>Excel (.xlsx) или CSV. Доволно е да има име на фирмата; другото се внесува ако го има.</DialogDescription>
        <input ref={pick} type="file" className="hidden" aria-label="Датотека" accept=".xlsx,.csv,.txt" onChange={(e) => { void open(e.target.files?.[0]); e.target.value = ""; }} />
        <div className="flex flex-wrap items-center gap-3">
          <Button variant={file ? "outline" : "default"} disabled={reading} onClick={() => pick.current?.click()}>{reading ? <Loader2 className="animate-spin" /> : <FileUp />}{file ? "Друга датотека" : "Избери датотека"}</Button>
          {file && <span className="min-w-0 break-all text-sm">{file.name}</span>}
          {file && file.sheets.length > 1 && (
            <Select value={String(sheet)} onValueChange={(v) => chooseSheet(file.sheets, Number(v))}><SelectTrigger className="w-full sm:ml-auto sm:w-60" aria-label="Лист"><SelectValue /></SelectTrigger>
              <SelectContent>{file.sheets.map((s, i) => <SelectItem key={i} value={String(i)}>Лист: {s.name}</SelectItem>)}</SelectContent></Select>
          )}
        </div>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        {file && !!header.length && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Што е во кој столб</Label>
              <ul className="max-h-[34vh] divide-y overflow-y-auto rounded-md border">
                {header.map((h, i) => {
                  const samples = body.map((r) => r[i]).filter(Boolean).slice(0, 2);
                  if (!h && !samples.length) return null;
                  return (
                    <li key={i} className="grid grid-cols-1 items-center gap-x-4 gap-y-1.5 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_16rem]">
                      <div className="min-w-0 text-sm"><p className="font-medium">{h || `Столб ${i + 1}`}</p><p className="truncate text-[13px] text-muted-foreground">{samples.join(" · ") || "празно"}</p></div>
                      <Select value={columns[i] ?? "none"} onValueChange={(v) => setCol(i, v === "none" ? null : (v as ImportField))}><SelectTrigger className="w-full" aria-label={`Столб: ${h || i + 1}`}><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="none">Не се внесува</SelectItem>{IMPORT_KEYS.map((k) => <SelectItem key={k} value={k}>{IMPORT_FIELDS[k].label}</SelectItem>)}</SelectContent></Select>
                    </li>
                  );
                })}
              </ul>
            </div>
            {!named ? <p className="text-sm text-amber-700">Избери во кој столб е името на фирмата.</p> : !found.length ? <p className="text-sm text-amber-700">Во листот нема ниту една фирма.</p>
              : found.length > IMPORT_LIMIT ? <p className="text-sm text-amber-700">Во листот има {firms(found.length)}, а одеднаш може најмногу {IMPORT_LIMIT.toLocaleString("mk-MK")}. Подели ја табелата.</p>
              : !c ? !check.error && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />Проверувам кои веќе ги имате…</p> : (
                <div className="space-y-2 rounded-md border bg-gray-50 px-3.5 py-3 text-sm">
                  <p><b>Нови: {firms(c.new)}</b>{!!c.customer && ` · веќе ваши клиенти: ${c.customer}`}{!!c.listed && ` · веќе најдени: ${c.listed}${c.moved ? ` (од нив ${c.moved} од предлозите ќе одат на списокот)` : ""}`}{!!c.repeat && ` · двапати во табелата: ${c.repeat}`}</p>
                  {!!known.length && <details><summary className="w-fit cursor-pointer text-primary hover:underline">Кои веќе ги имате</summary><ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">{known.map((r) => <li key={r.row}>{r.name}{r.match && r.match !== r.name && <span className="text-muted-foreground"> = {r.match}</span>}{r.result === "customer" && <span className="text-muted-foreground"> (клиент)</span>}</li>)}</ul></details>}
                </div>
              )}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={dated} onChange={(e) => setDated(e.target.checked)} />Распредели ги јавувањата по денови</label>
              {dated && <CallPlanFields value={plan} onChange={setPlan} many />}
            </div>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Откажи</Button>
          {file && <Button disabled={!canSave} onClick={() => save.mutate({ file: file.name.slice(0, 120), dryRun: false, rows: found, calls: dated ? toPlan(plan) : null })}>{save.isPending ? "Се внесуваат…" : c?.new || c?.moved ? `Внеси ${firms(c.new + c.moved)}` : "Внеси"}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
