import { useState } from "react";
import { fmtMoney, fmtQty, inputNum, unitMk } from "@/lib/format";
import RoutingEditor from "@/components/mfg/RoutingEditor";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Cog, Users, Percent, Layers, Calculator, Zap, Wrench, Fuel, Clock } from "lucide-react";
import { PageTitle } from "@/components/layout/PageHeader";

const machineTypes: Record<string, string> = { laser: "Ласер", plasma: "Плазма", bending: "Апкант", welding: "Заварување", painting: "Фарбање", grinding: "Брусење", drilling: "Бушило", cnc: "ЦНЦ", other: "Друго" };
const rateTypes: Record<string, string> = { pct_of_labor: "% од труд", per_hour: "по час", per_m2: "по m2", fixed: "фиксен" };

/** Поле со натпис: „0“ само по себе не кажува што е. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0 space-y-1"><Label className="text-xs">{label}</Label>{children}</div>;
}

export default function CatalogPage() {
  const utils = trpc.useUtils();
  const { data: machinesData } = trpc.catalog.machineList.useQuery();
  const { data: laborData } = trpc.catalog.laborRateList.useQuery();
  const { data: overheadData } = trpc.catalog.overheadList.useQuery();
  const { data: productsData } = trpc.quotation.productList.useQuery();
  const { data: materialsData } = trpc.storage.materialList.useQuery();
  const { data: servicesData } = trpc.quotation.serviceList.useQuery();

  const [activeProduct, setActiveProduct] = useState<number | null>(null);
  const { data: bomData } = trpc.catalog.bomList.useQuery({ productId: activeProduct! }, { enabled: !!activeProduct });

  // Machine form
  const [machForm, setMachForm] = useState({ name: "", code: "", type: "laser" as string, costPerHour: "0", costPerMeter: "0", annualAmortization: "0", annualElectricity: "0", annualGas: "0", annualService: "0", annualHours: "2000" });
  const machCreate = trpc.catalog.machineCreate.useMutation({ onSuccess: () => { utils.catalog.machineList.invalidate(); setMachForm({ name: "", code: "", type: "laser", costPerHour: "0", costPerMeter: "0", annualAmortization: "0", annualElectricity: "0", annualGas: "0", annualService: "0", annualHours: "2000" }); } });
  const machDelete = trpc.catalog.machineDelete.useMutation({ onSuccess: (r: any) => { utils.catalog.machineList.invalidate(); if (r?.deactivated) toast.info(r.message); else toast.success("Машината е избришана"); } });

  // Machine hour calculator
  const [calcMachineId, setCalcMachineId] = useState<string>("");
  const [calcForm, setCalcForm] = useState({
    annualAmortization: "",
    annualElectricity: "",
    annualGas: "",
    annualService: "",
    annualOther: "",
    annualHours: "2000",
  });
  const [calcResult, setCalcResult] = useState<any>(null);
  const machineCalcMutation = trpc.catalog.machineCalculate.useMutation({
    onSuccess: (data) => {
      setCalcResult(data);
      utils.catalog.machineList.invalidate();
      toast.success(`Машински час пресметан: ${fmtMoney(data.costPerHour)} ден/час`);
    },
    onError: (e) => toast.error(e.message),
  });

  // Labor form
  const [laborForm, setLaborForm] = useState({ role: "", roleCode: "", costPerHour: "", grossSalary: "0", contributionsPct: "32", description: "" });
  const laborCreate = trpc.catalog.laborRateCreate.useMutation({ onSuccess: () => { utils.catalog.laborRateList.invalidate(); setLaborForm({ role: "", roleCode: "", costPerHour: "", grossSalary: "0", contributionsPct: "32", description: "" }); } });
  const laborDelete = trpc.catalog.laborRateDelete.useMutation({ onSuccess: () => utils.catalog.laborRateList.invalidate() });

  // Overhead form
  const [ohForm, setOhForm] = useState({ name: "", rateType: "pct_of_labor" as string, rateValue: "", annualAmount: "0", description: "" });
  const ohCreate = trpc.catalog.overheadCreate.useMutation({ onSuccess: () => { utils.catalog.overheadList.invalidate(); setOhForm({ name: "", rateType: "pct_of_labor", rateValue: "", annualAmount: "0", description: "" }); } });
  const ohDelete = trpc.catalog.overheadDelete.useMutation({ onSuccess: () => utils.catalog.overheadList.invalidate() });

  // BOM form
  const [bomForm, setBomForm] = useState({ kind: "material" as string, refId: "", perUnit: "", wastePct: "0", scale: "area" as string, notes: "", sortOrder: 0 });
  const bomCreate = trpc.catalog.bomCreate.useMutation({ onSuccess: () => utils.catalog.bomList.invalidate() });
  const bomDelete = trpc.catalog.bomDelete.useMutation({ onSuccess: () => utils.catalog.bomList.invalidate() });
  const productRecalc = trpc.catalog.productRecalc.useMutation({
    onSuccess: (d) => {
      utils.quotation.productList.invalidate();
      toast.success(
        `Прекалкулирано: материјал ${fmtMoney(d.materialCost)} ден · труд/услуги ${fmtMoney(d.laborCost)} ден · вкупно ${fmtMoney(d.totalCost)} ден`
        + (d.skippedPerimeter > 0 ? ` (${d.skippedPerimeter} ставки по периметар прескокнати -- бараат димензии од конкретна понуда)` : "")
      );
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <div className="space-y-6">
      <PageTitle title="Каталог" description="Машини, труд, режија и нормативи — основа за пресметка на цените" />
      <Tabs defaultValue="machines">
        <TabsList>
          <TabsTrigger value="machines"><Cog className="h-4 w-4 mr-1" /> Машини</TabsTrigger>
          <TabsTrigger value="labor"><Users className="h-4 w-4 mr-1" /> Труд</TabsTrigger>
          <TabsTrigger value="overhead"><Percent className="h-4 w-4 mr-1" /> Режија</TabsTrigger>
          <TabsTrigger value="bom"><Layers className="h-4 w-4 mr-1" /> Нормативи (BOM)</TabsTrigger>
        </TabsList>

        <TabsContent value="machines" className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Машини</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-6">
                <Field label="Назив"><Input value={machForm.name} onChange={e => setMachForm({ ...machForm, name: e.target.value })} /></Field>
                <Field label="Код"><Input value={machForm.code} onChange={e => setMachForm({ ...machForm, code: e.target.value })} /></Field>
                <Field label="Тип">
                  <Select value={machForm.type} onValueChange={v => setMachForm({ ...machForm, type: v })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(machineTypes).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field label="Цена/час (ден.)"><Input inputMode="decimal" value={machForm.costPerHour} onChange={e => setMachForm({ ...machForm, costPerHour: e.target.value })} /></Field>
                <Field label="Цена/метар (ден.)"><Input inputMode="decimal" value={machForm.costPerMeter} onChange={e => setMachForm({ ...machForm, costPerMeter: e.target.value })} /></Field>
                <Button variant="outline" disabled={!machForm.name.trim() || !machForm.code.trim() || machCreate.isPending} title={!machForm.name.trim() || !machForm.code.trim() ? "Внеси назив и шифра" : undefined} onClick={() => machCreate.mutate(machForm as any)}>Додади</Button>
              </div>
              <Table>
                <TableHeader><TableRow><TableHead>Код</TableHead><TableHead>Назив</TableHead><TableHead>Тип</TableHead><TableHead>Цена/час</TableHead><TableHead>Амортизација</TableHead><TableHead className="w-20"></TableHead></TableRow></TableHeader>
                <TableBody>
                  {machinesData?.map((m: any) => (
                    <TableRow key={m.id}><TableCell className="font-medium">{m.code}</TableCell><TableCell>{m.name}</TableCell><TableCell>{machineTypes[m.type]}</TableCell>
                      <TableCell>{fmtMoney(m.costPerHour)} ден</TableCell><TableCell>{fmtMoney(m.annualAmortization)} ден/год</TableCell>
                      <TableCell><Button size="sm" variant="ghost" className="text-red-600" onClick={() => { if (confirm("Дали сте сигурни дека сакате да избришете?")) machDelete.mutate({ id: m.id }); }}>Избриши</Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              {/* Machine Hour Calculator */}
              <div className="border rounded-lg p-4 space-y-4 mt-4 bg-slate-50">
                <h4 className="font-medium flex items-center gap-2">
                  <Calculator className="h-4 w-4 text-emerald-700" />
                  Калкулатор за машински час
                </h4>
                <p className="text-xs text-gray-500">
                  (амортизација + струја + гас + сервис + други) / работни часови = ден/час
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Машина *</Label>
                    <Select value={calcMachineId} onValueChange={(v) => {
                      setCalcMachineId(v);
                      const m = machinesData?.find((x: any) => x.id.toString() === v);
                      if (m) {
                        setCalcForm({
                          annualAmortization: inputNum(m.annualAmortization),
                          annualElectricity: inputNum(m.annualElectricity),
                          annualGas: inputNum(m.annualGas),
                          annualService: inputNum(m.annualService),
                          annualOther: "",
                          annualHours: inputNum(m.annualHours) || "2000",
                        });
                      }
                    }}>
                      <SelectTrigger className="w-full"><SelectValue placeholder="Избери машина..." /></SelectTrigger>
                      <SelectContent>{machinesData?.map((m: any) => <SelectItem key={m.id} value={m.id.toString()}>{m.name} ({m.code})</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><Zap className="h-3 w-3 text-gray-400" />Годишна амортизација (ден.)</Label>
                    <Input type="number" value={calcForm.annualAmortization} onChange={e => setCalcForm({ ...calcForm, annualAmortization: e.target.value })} placeholder="напр. 1200000" />
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><Zap className="h-3 w-3 text-gray-400" />Струја (ден/год)</Label>
                    <Input type="number" value={calcForm.annualElectricity} onChange={e => setCalcForm({ ...calcForm, annualElectricity: e.target.value })} placeholder="300000" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><Fuel className="h-3 w-3 text-gray-400" />Гас (ден/год)</Label>
                    <Input type="number" value={calcForm.annualGas} onChange={e => setCalcForm({ ...calcForm, annualGas: e.target.value })} placeholder="200000" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><Wrench className="h-3 w-3 text-gray-400" />Сервис (ден/год)</Label>
                    <Input type="number" value={calcForm.annualService} onChange={e => setCalcForm({ ...calcForm, annualService: e.target.value })} placeholder="150000" />
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Други трошоци (ден/год)</Label>
                    <Input type="number" value={calcForm.annualOther} onChange={e => setCalcForm({ ...calcForm, annualOther: e.target.value })} placeholder="50000" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs flex items-center gap-1"><Clock className="h-3 w-3 text-gray-400" />Работни часови годишно *</Label>
                    <Input type="number" value={calcForm.annualHours} onChange={e => setCalcForm({ ...calcForm, annualHours: e.target.value })} placeholder="2000" />
                  </div>
                </div>

                <Button
                  className="w-full"
                  disabled={!calcMachineId || machineCalcMutation.isPending}
                  onClick={() => machineCalcMutation.mutate({
                    id: parseInt(calcMachineId),
                    ...calcForm,
                  })}
                >
                  {machineCalcMutation.isPending ? "Се пресметува..." : <><Calculator className="h-4 w-4 mr-2" />Пресметај машински час</>}
                </Button>

                {calcResult && (
                  <div className="bg-white rounded-lg p-3 space-y-2 border">
                    <h5 className="text-sm font-medium">Резултат</h5>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="flex justify-between"><span className="text-gray-500">Амортизација:</span><span>{fmtQty(calcResult.breakdown.amortization, 0)} ден</span></div>
                      <div className="flex justify-between"><span className="text-gray-500">Струја:</span><span>{fmtQty(calcResult.breakdown.electricity, 0)} ден</span></div>
                      <div className="flex justify-between"><span className="text-gray-500">Гас:</span><span>{fmtQty(calcResult.breakdown.gas, 0)} ден</span></div>
                      <div className="flex justify-between"><span className="text-gray-500">Сервис:</span><span>{fmtQty(calcResult.breakdown.service, 0)} ден</span></div>
                      <div className="flex justify-between"><span className="text-gray-500">Други:</span><span>{fmtQty(calcResult.breakdown.other, 0)} ден</span></div>
                      <div className="flex justify-between font-medium border-t pt-1"><span className="text-gray-700">Вкупни трошоци:</span><span>{fmtQty(calcResult.totalCosts, 0)} ден</span></div>
                      <div className="flex justify-between"><span className="text-gray-500">Работни часови:</span><span>{fmtQty(calcResult.hours, 0)} ч/год</span></div>
                      <div className="flex justify-between text-base font-bold text-emerald-700 border-t pt-1">
                        <span>Машински час:</span>
                        <span>{fmtMoney(calcResult.costPerHour)} ден/час</span>
                      </div>
                    </div>
                    <p className="text-xs text-emerald-600 bg-emerald-50 p-2 rounded">
                      Цената е зачувана во машината. Се користи за пресметка на цена на чинење на производите.
                    </p>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="labor" className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Тарифи на труд</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-5">
                <Field label="Улога"><Input value={laborForm.role} onChange={e => setLaborForm({ ...laborForm, role: e.target.value })} /></Field>
                <Field label="Код"><Input value={laborForm.roleCode} onChange={e => setLaborForm({ ...laborForm, roleCode: e.target.value })} /></Field>
                <Field label="Цена/час (ден.)"><Input inputMode="decimal" value={laborForm.costPerHour} onChange={e => setLaborForm({ ...laborForm, costPerHour: e.target.value })} /></Field>
                <Field label="Бруто плата (ден.)"><Input inputMode="decimal" value={laborForm.grossSalary} onChange={e => setLaborForm({ ...laborForm, grossSalary: e.target.value })} /></Field>
                <Button variant="outline" disabled={!laborForm.role.trim() || !laborForm.roleCode.trim() || !laborForm.costPerHour || laborCreate.isPending} title="Внеси улога, шифра и цена по час" onClick={() => laborCreate.mutate(laborForm as any)}>Додади</Button>
              </div>
              <Table>
                <TableHeader><TableRow><TableHead>Улога</TableHead><TableHead>Код</TableHead><TableHead>Цена/час</TableHead><TableHead>Бруто плата</TableHead><TableHead>Придонеси %</TableHead><TableHead className="w-20"></TableHead></TableRow></TableHeader>
                <TableBody>
                  {laborData?.map((l: any) => (
                    <TableRow key={l.id}><TableCell className="font-medium">{l.role}</TableCell><TableCell>{l.roleCode}</TableCell><TableCell>{fmtMoney(l.costPerHour)} ден</TableCell>
                      <TableCell>{fmtMoney(l.grossSalary)} ден</TableCell><TableCell>{fmtQty(l.contributionsPct, 2)}%</TableCell>
                      <TableCell><Button size="sm" variant="ghost" className="text-red-600" onClick={() => { if (confirm("Дали сте сигурни дека сакате да избришете?")) laborDelete.mutate({ id: l.id }); }}>Избриши</Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="overhead" className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Производствена режија</CardTitle></CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-5">
                <Field label="Назив"><Input value={ohForm.name} onChange={e => setOhForm({ ...ohForm, name: e.target.value })} /></Field>
                <Field label="Тип">
                  <Select value={ohForm.rateType} onValueChange={v => setOhForm({ ...ohForm, rateType: v })}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{Object.entries(rateTypes).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field label="Вредност"><Input inputMode="decimal" value={ohForm.rateValue} onChange={e => setOhForm({ ...ohForm, rateValue: e.target.value })} /></Field>
                <Field label="Годишен износ (ден.)"><Input inputMode="decimal" value={ohForm.annualAmount} onChange={e => setOhForm({ ...ohForm, annualAmount: e.target.value })} /></Field>
                <Button variant="outline" disabled={!ohForm.name.trim() || !ohForm.rateValue || ohCreate.isPending} title="Внеси назив и вредност" onClick={() => ohCreate.mutate(ohForm as any)}>Додади</Button>
              </div>
              <Table>
                <TableHeader><TableRow><TableHead>Назив</TableHead><TableHead>Тип</TableHead><TableHead>Вредност</TableHead><TableHead>Годишно</TableHead><TableHead className="w-20"></TableHead></TableRow></TableHeader>
                <TableBody>
                  {overheadData?.map((o: any) => (
                    <TableRow key={o.id}><TableCell className="font-medium">{o.name}</TableCell><TableCell>{rateTypes[o.rateType]}</TableCell>
                      <TableCell>{fmtQty(o.rateValue, 4)}</TableCell><TableCell>{fmtMoney(o.annualAmount)} ден</TableCell>
                      <TableCell><Button size="sm" variant="ghost" className="text-red-600" onClick={() => { if (confirm("Дали сте сигурни дека сакате да избришете?")) ohDelete.mutate({ id: o.id }); }}>Избриши</Button></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="bom" className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Card>
              <CardHeader><CardTitle>Производ</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                <Select value={activeProduct?.toString() ?? ""} onValueChange={v => setActiveProduct(parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="Избери производ" /></SelectTrigger>
                  <SelectContent>{productsData?.map((p: any) => <SelectItem key={p.id} value={p.id.toString()}>{p.name} ({p.code})</SelectItem>)}</SelectContent>
                </Select>
                {activeProduct && (
                  <div className="space-y-2 pt-2">
                    <div className="grid grid-cols-2 gap-2">
                      <Select value={bomForm.kind} onValueChange={v => setBomForm({ ...bomForm, kind: v })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="material">Материјал</SelectItem><SelectItem value="service">Услуга</SelectItem><SelectItem value="product">Подсклоп (друг производ)</SelectItem></SelectContent>
                      </Select>
                      <Select value={bomForm.refId} onValueChange={v => setBomForm({ ...bomForm, refId: v })}>
                        <SelectTrigger><SelectValue placeholder={bomForm.kind === "material" ? "Материјал" : bomForm.kind === "product" ? "Подсклоп" : "Услуга"} /></SelectTrigger>
                        <SelectContent>
                          {bomForm.kind === "material"
                            ? materialsData?.map((m: any) => <SelectItem key={m.id} value={m.id.toString()}>{m.name}</SelectItem>)
                            : bomForm.kind === "product"
                              ? productsData?.filter((p: any) => p.id !== activeProduct).map((p: any) => <SelectItem key={p.id} value={p.id.toString()}>{p.name} ({p.code})</SelectItem>)
                              : servicesData?.map((s: any) => <SelectItem key={s.id} value={s.id.toString()}>{s.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <Input inputMode="decimal" placeholder="По единица" value={bomForm.perUnit} onChange={e => setBomForm({ ...bomForm, perUnit: e.target.value })} />
                      <Input inputMode="decimal" placeholder="Отпад %" value={bomForm.wastePct} onChange={e => setBomForm({ ...bomForm, wastePct: e.target.value })} />
                      <Select value={bomForm.scale} onValueChange={v => setBomForm({ ...bomForm, scale: v })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="area">По m2</SelectItem><SelectItem value="perimeter">По периметар</SelectItem>
                          <SelectItem value="length">По должина</SelectItem><SelectItem value="fixed">Фиксно</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => bomCreate.mutate({ ...bomForm, productId: activeProduct, refId: parseInt(bomForm.refId), sortOrder: bomForm.sortOrder } as any)}>Додади во норматив</Button>
                    {bomForm.kind === "product" && <p className="text-xs text-gray-500">Подсклоп: делот со свој норматив (на пр. носач во рамка). Се пресметува по неговата цена на чинење, а за набавка се разложува до материјали.</p>}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0">
                <CardTitle>Норматив за производот</CardTitle>
                {activeProduct && (
                  <Button size="sm" disabled={productRecalc.isPending}
                    onClick={() => productRecalc.mutate({ productId: activeProduct })}>
                    <Calculator className="h-3.5 w-3.5 mr-1" />{productRecalc.isPending ? "Прекалкулирам..." : "Прекалкулирај"}
                  </Button>
                )}
              </CardHeader>
              <CardContent>
                {activeProduct && (() => {
                  const p = productsData?.find((x: any) => x.id === activeProduct);
                  return p ? (
                    <div className="text-xs text-gray-500 mb-3 flex gap-4">
                      <span>Материјал: <b className="text-gray-800">{fmtMoney(p.materialCost)} ден</b></span>
                      <span>Труд/услуги: <b className="text-gray-800">{fmtMoney(p.laborCost)} ден</b></span>
                      <span>Вкупно: <b className="text-gray-800">{fmtMoney(p.totalCost)} ден</b></span>
                    </div>
                  ) : null;
                })()}
                {bomData && bomData.length > 0 ? (
                  <Table>
                    <TableHeader><TableRow><TableHead>Тип</TableHead><TableHead>Ставка</TableHead><TableHead>По ед.</TableHead><TableHead>Отпад</TableHead><TableHead>Скала</TableHead><TableHead className="w-20"></TableHead></TableRow></TableHeader>
                    <TableBody>
                      {bomData.map((c: any) => (
                        <TableRow key={c.id}>
                          <TableCell><Badge className={c.kind === "material" ? "bg-blue-100 text-blue-800" : c.kind === "product" ? "bg-violet-100 text-violet-800" : "bg-amber-100 text-amber-800"}>{c.kind === "material" ? "Мат" : c.kind === "product" ? "Подск." : "Усл"}</Badge></TableCell>
                          <TableCell className="text-xs">{c.refName}</TableCell><TableCell>{fmtQty(c.perUnit, 6)}</TableCell><TableCell>{fmtQty(c.wastePct, 2)}%</TableCell>
                          <TableCell className="text-xs">{c.scale === "area" ? "м²" : c.scale === "perimeter" ? "перим." : c.scale === "length" ? "долж." : "фикс"}</TableCell>
                          <TableCell><Button size="sm" variant="ghost" className="text-red-600" onClick={() => { if (confirm("Дали сте сигурни дека сакате да избришете?")) bomDelete.mutate({ id: c.id }); }}>Избриши</Button></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : <p className="text-gray-500 text-sm text-center py-4">{activeProduct ? "Нема компоненти" : "Избери производ"}</p>}
                {activeProduct && <ExplodedBom productId={activeProduct} />}
              </CardContent>
            </Card>
          </div>
          {activeProduct && <Card><CardContent className="p-4"><RoutingEditor productId={activeProduct} /></CardContent></Card>}
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** Нормативот разложен до материјали низ сите подсклопови — тоа е она што MRP го бара за набавка. */
function ExplodedBom({ productId }: { productId: number }) {
  const [qty, setQty] = useState("1");
  const { data } = trpc.mfg.bomExplode.useQuery({ productId, quantity: Math.max(0.001, parseFloat(qty) || 1) });
  if (!data?.length) return null;
  return (
    <div className="mt-4 border-t pt-3 text-xs space-y-1">
      <div className="flex items-center gap-2"><span className="font-semibold text-gray-600">Вкупно материјал за</span><Input inputMode="decimal" className="h-7 w-20 text-xs" value={qty} onChange={(e) => setQty(e.target.value)} /><span className="text-gray-500">единици (со подсклоповите и отпадот)</span></div>
      {data.map((m) => (
        <div key={m.materialId} className="flex justify-between gap-2">
          <span>{m.name}</span>
          <span className={m.quantity > m.stock ? "text-red-600" : "text-gray-600"}>{fmtQty(m.quantity)} {unitMk(m.unit)} · залиха {fmtQty(m.stock)} · {fmtMoney(m.cost)} ден</span>
        </div>
      ))}
    </div>
  );
}
