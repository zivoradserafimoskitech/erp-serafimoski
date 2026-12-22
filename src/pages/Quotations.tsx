import { useState, useEffect } from "react";
import DxfCalcDialog from "@/components/DxfCalcDialog";
import { DateInput } from "@/components/ui/date-input";
import { printQuotation, printInvoice, quotationHtml, type DocLang } from "@/lib/print-documents";
import SendEmailDialog from "@/components/SendEmailDialog";
import DealFlow from "@/components/DealFlow";
import { useSearchParams } from "react-router";
import { formatDate } from "@/lib/utils";
import { curMk, fmtAmount, fmtMoney, fmtQty, inputNum, unitMk } from "@/lib/format";
import { trpc } from "@/providers/trpc";
import { useRole } from "@/lib/use-role";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import ListLimitNote from "@/components/ListLimitNote";
import { AddTile, MaterialPicker } from "@/components/MaterialPicker";
import { PaymentTermsEditor } from "@/components/PaymentTermsEditor";
import { type Installment, parseSchedule, describeSchedule, scheduleTotal } from "@contracts/payment-terms";
import { isDomesticCountry } from "@contracts/country";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Search, Plus, Trash2, Eye, ArrowRight, FileText, Wrench, Package, Pencil, Truck, CalendarClock, CreditCard, Building2, Receipt, Mail, Boxes, DraftingCompass } from "lucide-react";

// Status configs
import { qStatus, svcCodes, svcTypes, svcUnits, prodCats, prodUnits, matUnits } from "./quotations/constants";
import { PageTitle } from "@/components/layout/PageHeader";
import PageTabs from "@/components/layout/PageTabs";
export default function Quotations() {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const [tab, setTab] = useState("quotations");
  const [search, setSearch] = useState("");

  const { data: quotationsData } = trpc.quotation.quotationList.useQuery({ search: search || undefined });
  const { data: servicesData } = trpc.quotation.serviceList.useQuery({ search: search || undefined });
  const { data: productsData } = trpc.quotation.productList.useQuery({ search: search || undefined });

  const [qDialog, setQDialog] = useState(false);
  const [customDialog, setCustomDialog] = useState(false);
  const [customForm, setCustomForm] = useState({ name: "", unit: "pcs", quantity: "1", salePrice: "" });
  const [estMats, setEstMats] = useState<{ materialId: number; name: string; quantity: string; price: number }[]>([]);
  const [estSvcs, setEstSvcs] = useState<{ serviceId: number; name: string; quantity: string; rate: number }[]>([]);
  const estCost = estMats.reduce((a, m) => a + Number(m.quantity || 0) * m.price, 0) + estSvcs.reduce((a, s) => a + Number(s.quantity || 0) * s.rate, 0);
  const { data: nextQNum } = trpc.quotation.quotationNextNumber.useQuery(undefined, { enabled: qDialog });
  const [svcDialog, setSvcDialog] = useState(false);
  const [prodDialog, setProdDialog] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [convertDialog, setConvertDialog] = useState(false);
  const [selQ, setSelQ] = useState<number | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  // ?open=ID од брзото пребарување / тек на нарачка
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const id = Number(params.get("open"));
    if (id) {
      setSelQ(id); setDetailOpen(true);
      if (params.get("action") === "proforma") setPendingAction("proforma");
      params.delete("open"); params.delete("action"); setParams(params, { replace: true });
    }
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [convOrderNum, setConvOrderNum] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);

  const { data: companySettings } = trpc.settings.settingsGet.useQuery();
  const quoToWO = trpc.quotation.quotationToWorkOrder.useMutation({ onSuccess: (d) => toast.success(`Креиран налог ${d.woNumber} (${d.materialsCopied} материјали од естимација)`) });
  const { data: qDetail, isFetched: qFetched } = trpc.quotation.quotationById.useQuery({ id: selQ! }, { enabled: !!selQ });

  const DEFAULT_SCHEDULE: Installment[] = [{ percent: 100, when: "after_invoice", days: 14 }];
  // Стари понуди имаат само текст („14 дена“) -- претвори го во рата по фактура
  const scheduleFrom = (raw: unknown, text?: string | null): Installment[] =>
    parseSchedule(raw) ?? [{ percent: 100, when: "after_invoice", days: parseInt(String(text ?? "").match(/\d+/)?.[0] ?? "14", 10) || 14 }];
  const [qSchedule, setQSchedule] = useState<Installment[]>(DEFAULT_SCHEDULE);
  // Странство = клиент од друга држава или валута различна од денари -> извоз, без ДДВ
  const isForeign = (customerId: string | number, currency: string) =>
    currency !== "MKD" || !isDomesticCountry(customers?.find((c: any) => String(c.id) === String(customerId))?.country);
  const [qForm, setQForm] = useState({
    quoteNumber: "", customerId: "", validUntil: "", deliveryDays: "14",
    paymentTerms: "14 дена", notes: "", currency: "MKD", vatRate: "18", salesperson: "",
  });
  const [qItems, setQItems] = useState<Array<{
    itemType: "material" | "service" | "product"; referenceId: number | null;
    description: string; quantity: string; unit: string; unitPrice: string;
    totalPrice: string; notes: string; sortOrder: number;
    weightPerUnit?: string; weightKg?: string;
    priceMode?: "unit" | "kg"; pricePerKg?: string;
    unitCost?: string; totalCost?: string;
  }>>([]);
  const [dxfOpen, setDxfOpen] = useState(false);

  const [svcForm, setSvcForm] = useState({ name: "", code: "", type: "laser_cutting" as keyof typeof svcTypes, unit: "m2" as keyof typeof svcUnits, description: "", saleRate: "0", costRate: "0" });
  const [prodForm, setProdForm] = useState({ name: "", code: "", category: "laser_fence" as keyof typeof prodCats, unit: "m2" as keyof typeof prodUnits, description: "", defaultPrice: "0", materialCost: "0", laborCost: "0" });

  // BOM Estimator state
  const [estDialog, setEstDialog] = useState(false);
  const [estProduct, setEstProduct] = useState<number | null>(null);
  const [estForm, setEstForm] = useState({ area: "", perimeter: "", length: "", quantity: "1", width: "", height: "" });
  const { data: estimateData } = trpc.quotation.estimateFromProduct.useQuery(
    { productId: estProduct!, area: estForm.area, perimeter: estForm.perimeter || undefined, length: estForm.length || undefined, quantity: estForm.quantity },
    { enabled: !!estProduct && !!estForm.area }
  );
  const { data: estBom } = trpc.catalog.bomList.useQuery({ productId: estProduct! }, { enabled: !!estProduct });
  const estScales = new Set((estBom ?? []).map((c: any) => c.scale));
  const estNeedsPerimeter = estScales.has("perimeter");
  const estNeedsArea = estScales.has("area") || estNeedsPerimeter;
  const estNeedsLength = estScales.has("length");

  const { data: customers } = trpc.customers.customerList.useQuery({});
  const { data: materialsData } = trpc.quotation.materialList.useQuery({});

  const createQ = trpc.quotation.quotationCreate.useMutation({
    onSuccess: (d: any) => {
      utils.quotation.quotationList.invalidate();
      setQDialog(false);
      if (d?.quoteNumber && d.quoteNumber !== qForm.quoteNumber) {
        toast.success(`Понудата е зачувана како ${d.quoteNumber} (предложениот број веќе беше зафатен)`);
      } else {
        toast.success(`Понудата ${d?.quoteNumber ?? ""} е зачувана`);
      }
      resetQForm();
    },
  });
  const createSvc = trpc.quotation.serviceCreate.useMutation({
    onSuccess: () => { utils.quotation.serviceList.invalidate(); setSvcDialog(false); setSvcForm({ name: "", code: "", type: "laser_cutting", unit: "m2", description: "", saleRate: "0", costRate: "0" }); },
  });
  const createProd = trpc.quotation.productCreate.useMutation({
    onSuccess: () => { utils.quotation.productList.invalidate(); setProdDialog(false); setProdForm({ name: "", code: "", category: "laser_fence", unit: "m2", description: "", defaultPrice: "0", materialCost: "0", laborCost: "0" }); },
  });
  const delQ = trpc.quotation.quotationDelete.useMutation({
    onSuccess: () => { utils.quotation.quotationList.invalidate(); toast.success("Понудата е избришана"); },
    onError: (e) => toast.error(e.message),
  });
  // услуга/производ што веќе е во документи се деактивира наместо да се избрише
  const delSvc = trpc.quotation.serviceDelete.useMutation({
    onSuccess: (r: any) => { utils.quotation.serviceList.invalidate(); if (r?.deactivated) toast.info(r.message); else toast.success("Услугата е избришана"); },
    onError: (e) => toast.error(e.message),
  });
  const delProd = trpc.quotation.productDelete.useMutation({
    onSuccess: (r: any) => { utils.quotation.productList.invalidate(); if (r?.deactivated) toast.info(r.message); else toast.success("Производот е избришан"); },
    onError: (e) => toast.error(e.message),
  });
  const updateQ = trpc.quotation.quotationUpdate.useMutation({
    onSuccess: () => { utils.quotation.quotationList.invalidate(); utils.quotation.quotationById.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const updateQFull = trpc.quotation.quotationUpdate.useMutation({
    onSuccess: () => {
      utils.quotation.quotationList.invalidate();
      utils.quotation.quotationById.invalidate();
      toast.success("Понудата е зачувана");
      setQDialog(false);
      setEditingId(null);
      resetQForm();
    },
  });
  // ===== ПРО-ФАКТУРА ОД ПОНУДА =====
  const [pfOpen, setPfOpen] = useState(false);
  const [pf, setPf] = useState({
    language: "mk" as DocLang, currency: "MKD", rate: "61.5", vatRate: "18", exportExempt: false,
    issueDate: "", dueDate: "", notes: "", descriptions: [] as string[], schedule: DEFAULT_SCHEDULE,
  });
  const isoDay = (d: Date) => d.toISOString().slice(0, 10);
  const pfDefaultNotes = (lang: DocLang, exempt: boolean, quoteNo: string) => {
    const lines: string[] = [];
    if (lang === "en") {
      lines.push(`Based on quotation ${quoteNo.replace(/ПО/g, "PO")}.`);
      if (exempt) lines.push("VAT exempt – export of goods (Art. 26, Law on VAT of the Republic of North Macedonia).");
      lines.push("Payment by bank transfer. Bank charges (OUR) are borne by the payer.");
    } else {
      lines.push(`Според понуда ${quoteNo}.`);
      if (exempt) lines.push("Ослободено од ДДВ согласно член 26 од Законот за ДДВ (извоз на добра).");
    }
    return lines.join("\n");
  };
  // множител на цените од понудата кон валутата на про-фактурата (null = не може да се пресмета)
  const pfFactor = (): number | null => {
    const from = qDetail?.currency ?? "MKD";
    if (pf.currency === from) return 1;
    const r = parseFloat(pf.rate);
    if (!(r > 0)) return null;
    if (from === "MKD") return 1 / r;
    if (pf.currency === "MKD") return r;
    return null;
  };
  const openProforma = (lang?: DocLang) => {
    if (!qDetail) return;
    const cur = qDetail.currency ?? "MKD";
    const language: DocLang = lang ?? (cur !== "MKD" ? "en" : "mk");
    const exempt = cur !== "MKD";
    const schedule = scheduleFrom(qDetail.paymentSchedule, qDetail.paymentTerms);
    // рок: аванс → 7 дена; прва рата „X дена по фактура“ → X дена; инаку 14
    const first = schedule[0];
    const days = first.when === "after_invoice" ? (first.days ?? 14) : first.when === "advance" ? 7 : 14;
    const today = new Date();
    setPf({
      language, currency: cur, rate: "61.5", vatRate: exempt ? "0" : String(Number(qDetail.vatRate ?? 18)), exportExempt: exempt,
      issueDate: isoDay(today), dueDate: isoDay(new Date(today.getTime() + days * 86400000)),
      notes: pfDefaultNotes(language, exempt, qDetail.quoteNumber),
      descriptions: (qDetail.items ?? []).map((i: any) => i.description),
      schedule,
    });
    setPfOpen(true);
  };
  useEffect(() => {
    if (pendingAction === "proforma" && qDetail && qDetail.id === selQ) { setPendingAction(null); openProforma(); }
  }, [pendingAction, qDetail]); // eslint-disable-line react-hooks/exhaustive-deps
  const createPf = trpc.quotation.quotationToProforma.useMutation({
    onSuccess: async (d) => {
      utils.accounting.invoiceList.invalidate();
      utils.ops.dealFlow.invalidate();
      toast.success(`Креирана про-фактура ${d.invoiceNumber}`);
      setPfOpen(false);
      const inv = await utils.accounting.invoiceById.fetch({ id: d.id });
      if (inv) printInvoice(inv, companySettings, pf.language);
    },
    onError: (e) => toast.error(e.message),
  });
  const pfPreview = (() => {
    const f = pfFactor();
    if (f === null || !qDetail) return null;
    const sub = (qDetail.items ?? []).reduce((a: number, i: any) =>
      a + (f === 1 ? Number(i.totalPrice) : Number(i.quantity) * Math.round(Number(i.unitPrice) * f * 100) / 100), 0);
    const vat = sub * (parseFloat(pf.vatRate) || 0) / 100;
    return { sub, vat, total: sub + vat };
  })();

  const convertQ = trpc.quotation.quotationConvert.useMutation({
    onSuccess: (r: any) => {
      utils.quotation.quotationList.invalidate(); utils.quotation.quotationById.invalidate(); utils.customers.orderList.invalidate();
      setConvertDialog(false); setConvOrderNum("");
      toast.success(`Направена е нарачка ${r.orderNumber}`);
      if (r.warnings?.length) toast.message(`Чека производство: ${r.warnings.join("; ")}`);
    },
    onError: (e) => toast.error(e.message),
  });
  // следниот број на нарачка по ред (само предлог — празно поле значи истото)
  const { data: nextOrderNum } = trpc.settings.nextDocNumber.useQuery({ kind: "order" }, { enabled: convertDialog });

  useEffect(() => {
    if (qDialog && nextQNum && !qForm.quoteNumber) {
      setQForm(prev => ({ ...prev, quoteNumber: nextQNum }));
    }
  }, [qDialog, nextQNum]);

  useEffect(() => {
    if (svcDialog && !svcForm.name) {
      setSvcForm(f => ({ ...f, name: svcTypes[f.type], code: `${svcCodes[f.type] ?? "УС"}-${String((servicesData?.length ?? 0) + 1).padStart(2, "0")}` }));
    }
  }, [svcDialog]);

  useEffect(() => {
    if (prodDialog && !prodForm.code) {
      setProdForm(f => ({ ...f, code: `ПРД-${String((productsData?.length ?? 0) + 1).padStart(2, "0")}` }));
    }
  }, [prodDialog]);

  const resetQForm = () => {
    setQForm({ quoteNumber: "", customerId: "", validUntil: "", deliveryDays: "14", paymentTerms: "14 дена", notes: "", currency: "MKD", vatRate: "18", salesperson: "" });
    setQSchedule(DEFAULT_SCHEDULE);
    setQItems([]);
  };
  // ?new=1&customerId=ID — нова понуда, по желба за избран клиент
  useEffect(() => {
    if (params.get("new") !== "1") return;
    const cid = params.get("customerId");
    resetQForm();
    if (cid) setQForm((f) => ({ ...f, customerId: cid }));
    setEditingId(null);
    setQDialog(true);
    params.delete("new"); params.delete("customerId"); setParams(params, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openEditQ = () => {
    if (!qDetail) return;
    setQForm({
      quoteNumber: qDetail.quoteNumber,
      customerId: String(qDetail.customerId),
      validUntil: qDetail.validUntil ? String(qDetail.validUntil).split("T")[0] : "",
      deliveryDays: String(qDetail.deliveryDays ?? "14"),
      paymentTerms: qDetail.paymentTerms ?? "14 дена",
      notes: qDetail.notes ?? "",
      currency: qDetail.currency ?? "MKD",
      // странски клиент / валута -> без ДДВ; инаку стапката од понудата („18.00“ -> „18“)
      vatRate: isForeign(qDetail.customerId, qDetail.currency ?? "MKD") ? "0" : String(Number(qDetail.vatRate ?? 18)),
      salesperson: (qDetail as any).salesperson ?? "",
    });
    setQSchedule(scheduleFrom(qDetail.paymentSchedule, qDetail.paymentTerms));
    setQItems((qDetail.items ?? []).map((i: any) => ({
      itemType: i.itemType, referenceId: i.referenceId ?? null, description: i.description,
      quantity: inputNum(i.quantity), unit: i.unit, unitPrice: inputNum(i.unitPrice), totalPrice: i.totalPrice,
      notes: i.notes ?? "", sortOrder: i.sortOrder ?? 0,
      weightPerUnit: String(i.weightPerUnit ?? "0"), weightKg: String(i.weightKg ?? "0"),
      priceMode: (i.priceMode === "kg" ? "kg" : "unit") as "unit" | "kg",
      pricePerKg: inputNum(i.pricePerKg) || "0",
      unitCost: String(i.unitCost ?? "0"), totalCost: String(i.totalCost ?? "0"),
    })));
    setEditingId(qDetail.id);
    setDetailOpen(false);
    setQDialog(true);
  };

  // причина за одбиена понуда
  const [lostFor, setLostFor] = useState<number | null>(null);
  const [lostReason, setLostReason] = useState("price");
  const [lostNote, setLostNote] = useState("");
  const markLost = trpc.crm.quotationLost.useMutation({ onSuccess: () => { setLostFor(null); setLostNote(""); utils.quotation.invalidate(); utils.crm.invalidate(); toast.success("Запишано — причината се гледа во Продажба"); }, onError: (e) => toast.error(e.message) });
  // кредитен лимит и цени по купувач
  const custIdNum = qForm.customerId ? parseInt(qForm.customerId) : 0;
  const { data: credit } = trpc.crm.creditCheck.useQuery({ customerId: custIdNum, amount: qItems.reduce((s, i) => s + (parseFloat(i.totalPrice) || 0), 0) }, { enabled: !!custIdNum && qDialog });
  const applyCustomerPrice = async (idx: number, type: "material" | "service" | "product", refId: number | null, price: string) => {
    if (!custIdNum || !refId) return;
    try {
      const r = await utils.crm.priceFor.fetch({ customerId: custIdNum, itemType: type, refId, basePrice: parseFloat(price) || 0 });
      if (r.rule && r.price !== (parseFloat(price) || 0)) {
        setQItems((items) => items.map((it, i) => i !== idx ? it : { ...it, unitPrice: r.price.toFixed(2), totalPrice: ((parseFloat(it.quantity) || 0) * r.price).toFixed(2), notes: it.notes || r.rule! }));
        toast.info(`Цена за купувачот: ${r.rule}`);
      }
    } catch { /* без посебна цена */ }
  };

  const addItem = (
    type: "material" | "service" | "product",
    refId: number | null, desc: string, unit: string, price: string,
    weightPerUnit?: string
  ) => {
    const w = Number(weightPerUnit ?? 0) || 0;
    const newItem = {
      itemType: type, referenceId: refId, description: desc, quantity: "1",
      unit, unitPrice: price, totalPrice: price, notes: "", sortOrder: qItems.length,
      weightPerUnit: String(w), weightKg: (w * 1).toFixed(3),
      priceMode: "unit" as "unit" | "kg",
      pricePerKg: w > 0 ? ((Number(price) || 0) / w).toFixed(4) : "0",
    };
    setQItems([...qItems, newItem]);
    void applyCustomerPrice(qItems.length, type, refId, price);
  };

  const updateItem = (idx: number, field: string, value: string) => {
    const items = [...qItems];
    (items[idx] as any)[field] = value;

    if (field === "quantity" || field === "unitPrice" || field === "pricePerKg" || field === "priceMode") {
      const it = items[idx];
      const q = parseFloat(it.quantity) || 0;
      const w = parseFloat(it.weightPerUnit ?? "0") || 0;

      it.weightKg = (q * w).toFixed(3);

      if (it.priceMode === "kg" && w > 0) {
        // Цената доаѓа од килограмите: ден/кг × кг/единица = ден/единица
        const perKg = parseFloat(it.pricePerKg ?? "0") || 0;
        it.unitPrice = (perKg * w).toFixed(2);
      } else if (w > 0) {
        // Обратно: од цена по единица изведи колку испаѓа по килограм
        const p = parseFloat(it.unitPrice) || 0;
        it.pricePerKg = (p / w).toFixed(4);
      }

      const p2 = parseFloat(it.unitPrice) || 0;
      it.totalPrice = (q * p2).toFixed(2);
      if (it.unitCost) it.totalCost = (q * (parseFloat(it.unitCost) || 0)).toFixed(2);
    }
    setQItems(items);
  };

  const togglePriceMode = (idx: number) => {
    const it = qItems[idx];
    const w = parseFloat(it.weightPerUnit ?? "0") || 0;
    if (w <= 0) return;
    updateItem(idx, "priceMode", it.priceMode === "kg" ? "unit" : "kg");
  };

  const removeItem = (idx: number) => setQItems(qItems.filter((_, i) => i !== idx));

  // празно поле не е „без ДДВ“: корисникот штотуку ја менува стапката
  const noVat = qForm.vatRate !== "" && Number(qForm.vatRate) === 0;
  const calcTotals = () => {
    const sub = qItems.reduce((s, i) => s + parseFloat(i.totalPrice), 0);
    const vr = parseFloat(qForm.vatRate);
    const vatR = Number.isFinite(vr) ? vr : 18;
    const vat = sub * vatR / 100;
    return { subtotal: sub.toFixed(2), vatAmount: vat.toFixed(2), total: (sub + vat).toFixed(2) };
  };

  const handleQSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const t = calcTotals();
    if (scheduleTotal(qSchedule) !== 100) { toast.error("Ратите за плаќање мора да се вкупно 100%"); return; }
    const payTerms = { paymentTerms: describeSchedule(qSchedule, "mk").slice(0, 255), paymentSchedule: JSON.stringify(qSchedule) };
    if (editingId) {
      if (credit?.blocked) { toast.error("Кредитниот лимит е надминат — зачувувањето е блокирано (CREDIT_LIMIT_STRICT)"); return; }
      updateQFull.mutate({
        id: editingId,
        customerId: parseInt(qForm.customerId),
        validUntil: qForm.validUntil || undefined,
        deliveryDays: parseInt(qForm.deliveryDays) || 14,
        ...payTerms,
        notes: qForm.notes || undefined,
        vatRate: qForm.vatRate,
        currency: qForm.currency,
        salesperson: qForm.salesperson || null,
        items: qItems.map(i => ({ ...i, referenceId: i.referenceId ?? undefined })),
      });
      return;
    }
    if (credit?.blocked) { toast.error("Кредитниот лимит е надминат — зачувувањето е блокирано (CREDIT_LIMIT_STRICT)"); return; }
    createQ.mutate({
      quoteNumber: qForm.quoteNumber,
      customerId: parseInt(qForm.customerId),
      validUntil: qForm.validUntil || undefined,
      deliveryDays: parseInt(qForm.deliveryDays) || 14,
      ...payTerms,
      notes: qForm.notes || undefined,
      subtotal: t.subtotal,
      vatRate: qForm.vatRate,
      vatAmount: t.vatAmount,
      totalAmount: t.total,
      currency: qForm.currency,
      salesperson: qForm.salesperson || undefined,
      items: qItems.map(i => ({ ...i, referenceId: i.referenceId ?? undefined })),
    });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <PageTitle title="Понуди" description="Креирање понуди со материјали, услуги и производи" />
        <div className="flex gap-2 flex-wrap">
          {tab === "quotations" && (
            <Dialog open={qDialog} onOpenChange={(open) => {
              setQDialog(open);
              if (open) {
                if (!editingId) {
                  const d = new Date(); d.setDate(d.getDate() + 30);
                  setQForm(prev => ({ ...prev, validUntil: prev.validUntil || d.toISOString().slice(0, 10) }));
                }
              } else {
                setEditingId(null);
                resetQForm();
              }
            }}>
              {can("quotation.quotationCreate") && <DialogTrigger asChild><Button onClick={() => setEditingId(null)}><Plus className="h-4 w-4 mr-2" />Нова понуда</Button></DialogTrigger>}
              <DialogContent className="sm:max-w-4xl max-h-[95vh] overflow-y-auto">
                <DialogHeader><DialogTitle>{editingId ? `Измени понуда ${qForm.quoteNumber}` : "Нова понуда"}</DialogTitle></DialogHeader>
                <form onSubmit={handleQSubmit} className="space-y-4">
                  {/* Basic info */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="space-y-2"><Label>Број на понуда *</Label><Input value={qForm.quoteNumber} onChange={e => setQForm({ ...qForm, quoteNumber: e.target.value })} required disabled={!!editingId} placeholder="ПОН-2026-001" /></div>
                    <div className="space-y-2"><Label>Клиент *</Label><Select value={qForm.customerId} onValueChange={v => setQForm({ ...qForm, customerId: v, ...(isForeign(v, qForm.currency) ? { vatRate: "0" } : {}) })}><SelectTrigger className="w-full"><SelectValue placeholder="Избери клиент" /></SelectTrigger><SelectContent>{customers?.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name} {c.company ? `(${c.company})` : ""}</SelectItem>)}</SelectContent></Select></div>
                    <div className="space-y-2"><Label>Важи до</Label><DateInput value={qForm.validUntil} onChange={e => setQForm({ ...qForm, validUntil: e.target.value })} /></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Испорака (денови)</Label><Input inputMode="decimal" value={qForm.deliveryDays} onChange={e => setQForm({ ...qForm, deliveryDays: e.target.value })} /></div>
                    <div className="space-y-2"><Label>Валута</Label><Select value={qForm.currency} onValueChange={v => setQForm({ ...qForm, currency: v, vatRate: isForeign(qForm.customerId, v) ? "0" : (noVat ? "18" : qForm.vatRate) })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="MKD">MKD</SelectItem><SelectItem value="EUR">EUR</SelectItem><SelectItem value="USD">USD</SelectItem></SelectContent></Select></div>
                  </div>
                  <div className="space-y-2"><Label>Продавач</Label><Input value={qForm.salesperson} onChange={e => setQForm({ ...qForm, salesperson: e.target.value })} placeholder="Име на продавач / комерцијалист" /></div>
                  <div className="flex flex-wrap items-center gap-4 rounded-md border px-3 py-2 bg-gray-50">
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={noVat} onChange={e => setQForm({ ...qForm, vatRate: e.target.checked ? "0" : "18" })} />
                      Извоз / странство — без ДДВ
                    </label>
                    {!noVat && (
                      <label className="flex items-center gap-2 text-sm">ДДВ %
                        <Input type="number" min={0} step="any" required className="w-20 h-8" value={qForm.vatRate} onChange={e => setQForm({ ...qForm, vatRate: e.target.value })} />
                      </label>
                    )}
                    {credit && (credit.over || credit.overdueCount > 0 || credit.blocked) && (
                      <span className="text-xs text-red-700 block">{credit.blocked ? "БЛОКИРАНО: строг кредитен лимит (CREDIT_LIMIT_STRICT). " : ""}{credit.over ? `Над кредитниот лимит: отворено ${Math.round(credit.open).toLocaleString("mk-MK")} + оваа понуда > лимит ${Math.round(credit.limit ?? 0).toLocaleString("mk-MK")} ден. ` : ""}{credit.overdueCount ? `${credit.overdueCount} фактури по рок (${Math.round(credit.overdueMkd).toLocaleString("mk-MK")} ден).` : ""}</span>
                    )}
                    {qForm.customerId && isForeign(qForm.customerId, qForm.currency) && !noVat && (
                      <span className="text-xs text-amber-700">Клиентот е од странство / валутата не е денари — обично без ДДВ</span>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label>Услови за плаќање</Label>
                    <PaymentTermsEditor value={qSchedule} onChange={setQSchedule} total={parseFloat(calcTotals().total) || 0} currency={qForm.currency} />
                  </div>

                  {/* Add items section */}
                  <div className="border rounded-lg p-3 space-y-3 bg-gray-50">
                    <h4 className="font-semibold text-sm">Додади ставки во понуда</h4>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                      <MaterialPicker tile={{ icon: Package, label: "Материјал" }} title="Избери материјал" materials={materialsData as any} value={null}
                        onSelect={(m: any) => addItem("material", m.id, m.name, matUnits[m.unit] || m.unit, inputNum(m.lastPurchasePrice ?? m.avgCost) || "0", String(m.weightPerUnit ?? "0"))} />
                      <MaterialPicker tile={{ icon: Wrench, label: "Услуга" }} title="Избери услуга" value={null}
                        materials={servicesData?.map((sv: any) => ({ id: sv.id, code: sv.code, name: sv.name, unit: svcUnits[sv.unit] || sv.unit, lastPurchasePrice: sv.saleRate })) as any}
                        onSelect={(sv: any) => addItem("service", sv.id, sv.name, sv.unit, inputNum(sv.lastPurchasePrice) || "0")} />
                      <MaterialPicker tile={{ icon: Boxes, label: "Производ (каталог)" }} title="Избери производ — ќе се отвори естиматор" value={null}
                        materials={productsData?.map((p: any) => ({ id: p.id, code: p.code, name: p.name, unit: prodUnits[p.unit] || p.unit, lastPurchasePrice: p.defaultPrice })) as any}
                        onSelect={(p: any) => { setEstProduct(p.id); setEstForm({ area: "", perimeter: "", length: "", quantity: "1", width: "", height: "" }); setEstDialog(true); }} />
                      <AddTile icon={Pencil} label="Производ по мерка"
                        onClick={() => { setCustomForm({ name: "", unit: "pcs", quantity: "1", salePrice: "" }); setEstMats([]); setEstSvcs([]); setCustomDialog(true); }} />
                      <AddTile icon={DraftingCompass} label="Од DXF цртеж" onClick={() => setDxfOpen(true)} />
                    </div>

                    {/* Items table */}
                    {qItems.length > 0 && (
                      <div className="space-y-2">
                        <div className="hidden md:grid md:grid-cols-[3rem_1fr_5rem_2.5rem_8.5rem_4.5rem_6rem_2rem] gap-2 px-2 text-xs text-gray-500">
                          <span>Тип</span><span>Опис</span><span>Кол.</span><span>ЕМ</span><span>Цена</span><span className="text-right">Тежина</span><span className="text-right">Вкупно</span><span></span>
                        </div>
                        <div className="space-y-1.5">
                          {qItems.map((item, idx) => (
                            <div key={idx} className="grid grid-cols-[3rem_1fr_2rem] md:grid-cols-[3rem_1fr_5rem_2.5rem_8.5rem_4.5rem_6rem_2rem] gap-2 items-center bg-white border rounded-md px-2 py-1.5">
                              <Badge variant="outline" className="justify-center text-[11px]">{item.itemType === "material" ? "Мат" : item.itemType === "service" ? "Усл" : "Прд"}</Badge>
                              <Input className="h-8 text-xs min-w-0" value={item.description} onChange={e => updateItem(idx, "description", e.target.value)} />
                              {/* на телефон: количина, цена и вкупно се во втор ред под описот */}
                              <div className="order-1 col-span-3 flex flex-wrap items-center gap-2 md:contents">
                              <Input className="h-8 w-20 text-xs md:w-full" type="number" step="0.001" value={item.quantity} onChange={e => updateItem(idx, "quantity", e.target.value)} />
                              <span className="text-xs text-gray-500 text-center">{item.unit}</span>
                              <div className="flex min-w-24 flex-1 items-center gap-1">
                                <div className="flex-1 min-w-0">
                                  <Input className="h-8 text-xs" type="number" step="0.01"
                                    value={item.priceMode === "kg" ? (item.pricePerKg ?? "0") : item.unitPrice}
                                    onChange={e => updateItem(idx, item.priceMode === "kg" ? "pricePerKg" : "unitPrice", e.target.value)} />
                                  {Number(item.weightPerUnit ?? 0) > 0 && (
                                    <div className="text-[11px] leading-tight text-gray-400 px-1">
                                      {item.priceMode === "kg"
                                        ? `= ${fmtMoney(item.unitPrice)} ден/${unitMk(item.unit)}`
                                        : `= ${fmtMoney(item.pricePerKg)} ден/кг`}
                                    </div>
                                  )}
                                </div>
                                {Number(item.weightPerUnit ?? 0) > 0 && (
                                  <button type="button" onClick={() => togglePriceMode(idx)}
                                    title={item.priceMode === "kg" ? "Цена по килограм — кликни за по единица" : "Цена по единица — кликни за по килограм"}
                                    className={`shrink-0 h-8 px-1.5 rounded border text-[11px] font-semibold ${
                                      item.priceMode === "kg"
                                        ? "bg-primary border-primary text-white"
                                        : "bg-gray-50 border-gray-200 text-gray-500 hover:bg-gray-100"
                                    }`}>
                                    {item.priceMode === "kg" ? "кг" : item.unit}
                                  </button>
                                )}
                              </div>
                              <span className="text-xs text-right whitespace-nowrap text-gray-500">
                                {Number(item.weightKg ?? 0) > 0 ? `${fmtQty(item.weightKg, 1)} кг` : "—"}
                              </span>
                              <span className="ml-auto font-medium text-xs text-right whitespace-nowrap">{fmtMoney(item.totalPrice)}</span>
                              </div>
                              <Button size="sm" variant="ghost" className="h-7 w-7 p-0 text-red-500" onClick={() => removeItem(idx)}>×</Button>
                            </div>
                          ))}
                        </div>
                        {qItems.some(i => Number(i.weightKg ?? 0) > 0) && (
                          <div className="flex justify-end text-sm">
                            <span className="text-gray-500">
                              Вкупна тежина: <b className="text-gray-800">
                                {fmtQty(qItems.reduce((a, i) => a + (Number(i.weightKg ?? 0) || 0), 0), 2)} кг
                              </b>
                            </span>
                          </div>
                        )}
                        <div className="flex justify-end gap-4 text-sm">
                          <span className="text-gray-500">Нето: <b>{fmtMoney(calcTotals().subtotal)}</b> {curMk(qForm.currency)}</span>
                          {noVat
                            ? <span className="text-gray-500">Без ДДВ (извоз)</span>
                            : <span className="text-gray-500">ДДВ ({qForm.vatRate}%): <b>{fmtMoney(calcTotals().vatAmount)}</b></span>}
                          <span className="text-gray-800 font-bold">ВКУПНО: {calcTotals().total} {qForm.currency}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2"><Label>Белешки / Опис на понуда</Label><Textarea value={qForm.notes} onChange={e => setQForm({ ...qForm, notes: e.target.value })} placeholder="Технички детали, услови, напомени..." /></div>
                  <div className="space-y-1">
                    <Button type="submit" className="w-full" disabled={createQ.isPending || updateQFull.isPending || !qForm.customerId || qItems.length === 0 || !!credit?.blocked}>
                      {editingId ? (updateQFull.isPending ? "Зачувување..." : "Зачувај измени") : (createQ.isPending ? "Зачувување..." : "Креирај понуда")}
                    </Button>
                    {!qForm.customerId && <p className="text-xs text-red-500 text-center">Избери клиент за да продолжиш</p>}
                    {qForm.customerId && qItems.length === 0 && <p className="text-xs text-red-500 text-center">Додади барем една ставка (материјал, услуга или производ)</p>}
                  </div>
                </form>
                <Dialog open={customDialog} onOpenChange={setCustomDialog}>
                  <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
                    <DialogHeader><DialogTitle>Производ по мерка</DialogTitle></DialogHeader>
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-[1fr_5rem_5rem_7rem] gap-2">
                        <div className="space-y-1"><Label className="text-xs">Назив *</Label><Input value={customForm.name} onChange={e => setCustomForm({ ...customForm, name: e.target.value })} /></div>
                        <div className="space-y-1"><Label className="text-xs">ЕМ</Label><Input value={customForm.unit} onChange={e => setCustomForm({ ...customForm, unit: e.target.value })} /></div>
                        <div className="space-y-1"><Label className="text-xs">Кол.</Label><Input type="number" value={customForm.quantity} onChange={e => setCustomForm({ ...customForm, quantity: e.target.value })} /></div>
                        <div className="space-y-1"><Label className="text-xs">Прод. цена/ЕМ</Label><Input type="number" value={customForm.salePrice} onChange={e => setCustomForm({ ...customForm, salePrice: e.target.value })} /></div>
                      </div>
                      <div className="border rounded-lg p-3 bg-blue-50/40 space-y-2">
                        <p className="text-xs font-semibold text-blue-800">Интерна естимација — само за тебе, не влегува во понудата</p>
                        <div className="grid grid-cols-[1fr_6rem] sm:grid-cols-[1fr_6rem_auto] gap-2 items-end">
                          <MaterialPicker materials={materialsData as any} value={null} placeholder="+ материјал во естимација…"
                            onSelect={(m: any) => setEstMats([...estMats, { materialId: m.id, name: m.name, quantity: "1", price: Number(m.lastPurchasePrice ?? m.avgCost ?? 0) }])} />
                          <Select onValueChange={v => { const s = servicesData?.find((x: any) => x.id.toString() === v); if (s) setEstSvcs([...estSvcs, { serviceId: s.id, name: s.name, quantity: "1", rate: Number(s.costRate ?? s.saleRate ?? 0) }]); }}>
                            <SelectTrigger className="text-xs"><SelectValue placeholder="+ услуга" /></SelectTrigger>
                            <SelectContent>{servicesData?.map((s: any) => <SelectItem key={s.id} value={s.id.toString()}>{s.name}</SelectItem>)}</SelectContent>
                          </Select>
                          <span className="text-xs text-gray-500 pb-2">трошок: <b>{fmtMoney(estCost)}</b> ден</span>
                        </div>
                        {[...estMats.map((m, i) => ({ kind: "m" as const, i, name: m.name, qty: m.quantity, rate: m.price })), ...estSvcs.map((s, i) => ({ kind: "s" as const, i, name: s.name, qty: s.quantity, rate: s.rate }))].map((row, idx) => (
                          <div key={idx} className="grid grid-cols-[1fr_6rem_2rem] sm:grid-cols-[1fr_5rem_6rem_2rem] gap-2 items-center bg-white border rounded px-2 py-1">
                            <span className="col-span-3 flex min-w-0 items-center gap-1.5 text-xs sm:col-span-1">{row.kind === "m" ? <Package className="h-3.5 w-3.5 shrink-0 text-gray-400" /> : <Wrench className="h-3.5 w-3.5 shrink-0 text-gray-400" />}<span className="truncate">{row.name}</span></span>
                            <Input className="h-7 text-xs" type="number" step="0.001" value={row.qty} onChange={e => row.kind === "m" ? setEstMats(estMats.map((m, j) => j === row.i ? { ...m, quantity: e.target.value } : m)) : setEstSvcs(estSvcs.map((s, j) => j === row.i ? { ...s, quantity: e.target.value } : s))} />
                            <span className="text-xs text-right">{fmtMoney(Number(row.qty || 0) * row.rate)} ден</span>
                            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-red-500" onClick={() => row.kind === "m" ? setEstMats(estMats.filter((_, j) => j !== row.i)) : setEstSvcs(estSvcs.filter((_, j) => j !== row.i))}>×</Button>
                          </div>
                        ))}
                        {customForm.quantity && estCost > 0 && <p className="text-xs text-gray-600">Трошок по ЕМ: <b>{fmtMoney(estCost / Math.max(Number(customForm.quantity), 1))}</b> ден {customForm.salePrice && <>· маржа: <b>{(((Number(customForm.salePrice) * Number(customForm.quantity)) - estCost) / Math.max(estCost, 1) * 100).toFixed(0)}%</b></>}</p>}
                      </div>
                      <Button className="w-full" disabled={!customForm.name || !customForm.salePrice}
                        onClick={() => {
                          const notes = JSON.stringify({ materials: estMats.map(m => ({ materialId: m.materialId, quantity: Number(m.quantity) * Number(customForm.quantity || 1) })), services: estSvcs.map(s => ({ serviceId: s.serviceId, quantity: s.quantity })) });
                          setQItems([...qItems, { itemType: "product", referenceId: null, description: customForm.name, quantity: customForm.quantity, unit: customForm.unit, unitPrice: customForm.salePrice, totalPrice: String(Number(customForm.salePrice) * Number(customForm.quantity || 1)), notes, sortOrder: qItems.length }]);
                          setCustomDialog(false);
                        }}>Додади во понуда</Button>
                    </div>
                  </DialogContent>
                </Dialog>
              </DialogContent>
            </Dialog>
          )}
          {tab === "services" && (
            <Dialog open={svcDialog} onOpenChange={setSvcDialog}>
              {can("quotation.serviceCreate") && <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Нова услуга</Button></DialogTrigger>}
              <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Нова услуга</DialogTitle></DialogHeader>
                <form onSubmit={e => { e.preventDefault(); createSvc.mutate(svcForm as any); }} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Назив *</Label><Input value={svcForm.name} onChange={e => setSvcForm({ ...svcForm, name: e.target.value })} required /></div>
                    <div className="space-y-2"><Label>Код *</Label><Input value={svcForm.code} onChange={e => setSvcForm({ ...svcForm, code: e.target.value })} required /></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Тип</Label>
                      <Select value={svcForm.type} onValueChange={v => {
                        const auto = !svcForm.name || svcForm.name === svcTypes[svcForm.type];
                        const autoCode = !svcForm.code || svcForm.code.startsWith(svcCodes[svcForm.type] ?? "");
                        setSvcForm({ ...svcForm, type: v as any,
                          name: auto ? svcTypes[v] : svcForm.name,
                          code: autoCode ? `${svcCodes[v] ?? "УС"}-${String((servicesData?.length ?? 0) + 1).padStart(2, "0")}` : svcForm.code });
                      }}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(svcTypes).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>
                    </div>
                    <div className="space-y-2"><Label>Единица</Label>
                      <Select value={svcForm.unit} onValueChange={v => setSvcForm({ ...svcForm, unit: v as any })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(svcUnits).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>
                    </div>
                  </div>
                  <div className="space-y-2"><Label>Цена на чинење</Label><Input type="number" step="0.01" value={svcForm.costRate} onChange={e => setSvcForm({ ...svcForm, costRate: e.target.value })} /></div>
                  <div className="space-y-2"><Label>Продажна цена</Label><Input type="number" step="0.01" value={svcForm.saleRate} onChange={e => setSvcForm({ ...svcForm, saleRate: e.target.value })} /></div>
                  <div className="space-y-2"><Label>Опис</Label><Textarea value={svcForm.description} onChange={e => setSvcForm({ ...svcForm, description: e.target.value })} /></div>
                  <Button type="submit" className="w-full" disabled={createSvc.isPending}>{createSvc.isPending ? "Зачувување..." : "Зачувај услуга"}</Button>
                </form>
              </DialogContent>
            </Dialog>
          )}
          {tab === "products" && (
            <Dialog open={prodDialog} onOpenChange={setProdDialog}>
              {can("quotation.productCreate") && <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Нов производ</Button></DialogTrigger>}
              <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Нов производ</DialogTitle><p className="text-xs text-gray-500">Производ = готов артикал што го изработуваш и продаваш (панел, ограда, порта...). Услугите се внесуваат одделно.</p></DialogHeader>
                <form onSubmit={e => { e.preventDefault(); createProd.mutate(prodForm as any); }} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Назив *</Label><Input value={prodForm.name} onChange={e => setProdForm({ ...prodForm, name: e.target.value })} placeholder="пр. Декоративен панел ДС-1, Ограда О-3, Порта П-2" required /></div>
                    <div className="space-y-2"><Label>Код *</Label><Input value={prodForm.code} onChange={e => setProdForm({ ...prodForm, code: e.target.value })} required /></div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Категорија</Label>
                      <Select value={prodForm.category} onValueChange={v => setProdForm({ ...prodForm, category: v as any })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(prodCats).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>
                    </div>
                    <div className="space-y-2"><Label>Единица</Label>
                      <Select value={prodForm.unit} onValueChange={v => setProdForm({ ...prodForm, unit: v as any })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent>{Object.entries(prodUnits).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div className="space-y-2"><Label>Продажна цена</Label><Input type="number" step="0.01" value={prodForm.defaultPrice} onChange={e => setProdForm({ ...prodForm, defaultPrice: e.target.value })} /></div>
                    <div className="space-y-2"><Label>Трошок материјал</Label><Input type="number" step="0.01" value={prodForm.materialCost} onChange={e => setProdForm({ ...prodForm, materialCost: e.target.value })} /></div>
                    <div className="space-y-2"><Label>Трошок работа</Label><Input type="number" step="0.01" value={prodForm.laborCost} onChange={e => setProdForm({ ...prodForm, laborCost: e.target.value })} /></div>
                  </div>
                  <div className="space-y-2"><Label>Опис</Label><Textarea value={prodForm.description} onChange={e => setProdForm({ ...prodForm, description: e.target.value })} /></div>
                  <Button type="submit" className="w-full" disabled={createProd.isPending}>{createProd.isPending ? "Зачувување..." : "Зачувај производ"}</Button>
                </form>
              </DialogContent>
            </Dialog>
          )}
        </div>
      </div>

      {/* Tabs */}
      <PageTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "quotations", label: "Понуди", icon: FileText },
          { key: "services", label: "Услуги", icon: Wrench },
          { key: "products", label: "Производи", icon: Boxes },
        ]}
      />

      {/* Search */}
      <div className="relative"><Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" /><Input placeholder="Пребарувај..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" /></div>

      {/* ===== QUOTATIONS ===== */}
      {tab === "quotations" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Број</TableHead><TableHead>Клиент</TableHead><TableHead>Статус</TableHead><TableHead>Вкупно</TableHead><TableHead>Испорака</TableHead><TableHead>Важи до</TableHead><TableHead>Акции</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {!quotationsData?.length ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-400">Нема понуди</TableCell></TableRow> :
                  quotationsData.map((q: any) => (
                    <TableRow key={q.id}>
                      <TableCell className="font-mono text-sm font-medium">{q.quoteNumber}</TableCell>
                      <TableCell>{q.customerName} {q.customerCompany ? `(${q.customerCompany})` : ""}</TableCell>
                      <TableCell><Badge className={qStatus[q.status]?.cls}>{qStatus[q.status]?.label}</Badge>{q.status === "sent" && q.sentAt && <span className="ml-2 text-[13px] text-gray-500">{formatDate(q.sentAt)}</span>}</TableCell>
                      <TableCell className="font-medium">{fmtAmount(q.totalAmount, q.currency)}</TableCell>
                      <TableCell className="text-gray-500">{q.deliveryDays} дена</TableCell>
                      <TableCell className="text-gray-500">{formatDate(q.validUntil)}</TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button size="sm" variant="outline" onClick={() => { setSelQ(q.id); setDetailOpen(true); }}><Eye className="h-3.5 w-3.5" /></Button>
                          {q.status === "accepted" && can("quotation.quotationConvert") && (
                            <Button size="sm" variant="outline" className="text-purple-600" onClick={() => { setSelQ(q.id); setConvertDialog(true); }}><ArrowRight className="h-3.5 w-3.5" /></Button>
                          )}
                          {can("quotation.quotationDelete") && <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) delQ.mutate({ id: q.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button>}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
              <ListLimitNote count={quotationsData?.length} />
          </CardContent>
        </Card>
      )}

      {/* ===== SERVICES ===== */}
      {tab === "services" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Код</TableHead><TableHead>Назив</TableHead><TableHead>Тип</TableHead><TableHead>Единица</TableHead><TableHead>Цена</TableHead><TableHead>Акции</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {!servicesData?.length ? <TableRow><TableCell colSpan={6} className="text-center py-8 text-gray-400">Нема услуги</TableCell></TableRow> :
                  servicesData.map((s: any) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-mono text-sm">{s.code}</TableCell>
                      <TableCell className="font-medium">{s.name}</TableCell>
                      <TableCell><Badge variant="outline">{svcTypes[s.type]}</Badge></TableCell>
                      <TableCell>{svcUnits[s.unit] || s.unit}</TableCell>
                      <TableCell className="font-medium">{fmtMoney(s.saleRate)} ден</TableCell>
                      <TableCell>{can("quotation.serviceDelete") && <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) delSvc.mutate({ id: s.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button>}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ===== PRODUCTS ===== */}
      {tab === "products" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Код</TableHead><TableHead>Назив</TableHead><TableHead>Категорија</TableHead><TableHead>Ед</TableHead><TableHead>Прод.цена</TableHead><TableHead>Трошок</TableHead><TableHead>Акции</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {!productsData?.length ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-400">Нема производи</TableCell></TableRow> :
                  productsData.map((p: any) => (
                    <TableRow key={p.id}>
                      <TableCell className="font-mono text-sm">{p.code}</TableCell>
                      <TableCell className="font-medium">{p.name}</TableCell>
                      <TableCell><Badge variant="outline">{prodCats[p.category]}</Badge></TableCell>
                      <TableCell>{prodUnits[p.unit] || p.unit}</TableCell>
                      <TableCell className="font-medium">{fmtMoney(p.defaultPrice)} ден</TableCell>
                      <TableCell className="text-gray-500">{fmtMoney(p.materialCost)} + {fmtMoney(p.laborCost)}</TableCell>
                      <TableCell>{can("quotation.productDelete") && <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) delProd.mutate({ id: p.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button>}</TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* Detail Dialog */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="sm:max-w-5xl max-h-[92vh] overflow-y-auto p-0 gap-0">
          {!qDetail && (
            <DialogHeader className="px-4 py-7 text-left sm:px-8">
              <DialogTitle className="text-2xl">Понуда</DialogTitle>
              <p className="text-sm text-muted-foreground">{qFetched ? "Понудата не е најдена." : "Се вчитува…"}</p>
            </DialogHeader>
          )}
          {qDetail && (
            <>
              {/* Header */}
              <div className="px-4 sm:pl-8 sm:pr-14 pt-7 pb-5 border-b">
                <DialogHeader className="text-left">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <DialogTitle className="text-2xl">
                        Понуда {qDetail.quoteNumber}
                      </DialogTitle>
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-gray-600">
                        <span className="flex items-center gap-2 text-base font-medium"><Building2 className="h-4 w-4 shrink-0 text-gray-400" />{qDetail.customer?.name}</span>
                        <Badge className={`${qStatus[qDetail.status]?.cls} ml-1`}>{qStatus[qDetail.status]?.label}</Badge>
                        {qDetail.sentAt && <span className="text-sm text-gray-500">{qDetail.status === "sent" ? "на" : "испратена на"} {formatDate(qDetail.sentAt)}</span>}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {qDetail.status !== "converted" && can("quotation.quotationUpdate") && <Button variant="outline" onClick={openEditQ}><Pencil className="h-4 w-4 mr-1.5" />Уреди</Button>}
                      {can("quotation.quotationToWorkOrder") && <Button variant="outline" onClick={() => quoToWO.mutate({ quotationId: qDetail.id })} disabled={quoToWO.isPending}>
                        <ArrowRight className="h-4 w-4 mr-1.5" />Налог
                      </Button>}
                      <Button variant="outline" onClick={() => printQuotation(qDetail, companySettings, "mk")}>
                        <FileText className="h-4 w-4 mr-1.5" />PDF МК
                      </Button>
                      <Button variant="outline" onClick={() => printQuotation(qDetail, companySettings, "en")}>
                        <FileText className="h-4 w-4 mr-1.5" />PDF EN
                      </Button>
                      {can("mail.sendDocument") && <Button variant="outline" onClick={() => setMailOpen(true)}>
                        <Mail className="h-4 w-4 mr-1.5" />Прати
                      </Button>}
                      {can("quotation.quotationToProforma") && <Button onClick={() => openProforma()}>
                        <Receipt className="h-4 w-4 mr-1.5" />Про-фактура
                      </Button>}
                    </div>
                  </div>
                </DialogHeader>
              </div>

              <div className="px-4 sm:px-8 py-6 space-y-6">
                <DealFlow quotationId={qDetail.id} onProforma={() => openProforma()} />
                {qDetail.status !== "converted" && Number(qDetail.vatRate) > 0 && isForeign(qDetail.customerId, qDetail.currency ?? "MKD") && (
                  <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-primary/40 bg-primary/10 px-4 py-3 text-sm sm:flex-nowrap">
                    <span className="text-foreground/80">
                      Понудата е за странство ({qDetail.currency !== "MKD" ? qDetail.currency : "клиент од друга држава"}), а има ДДВ {Number(qDetail.vatRate)}%.
                    </span>
                    {can("quotation.quotationUpdate") && <Button size="sm" className="shrink-0" disabled={updateQ.isPending}
                      onClick={() => updateQ.mutate({ id: qDetail.id, vatRate: "0" })}>
                      Без ДДВ (извоз)
                    </Button>}
                  </div>
                )}
                {/* Totals — ВКУПНО dominant */}
                <div className="rounded-xl bg-gray-50 border p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap gap-x-6 gap-y-3 sm:gap-x-10">
                    <div>
                      <div className="text-xs font-medium text-gray-500 mb-1">Нето</div>
                      <div className="text-xl font-semibold text-gray-800">{fmtMoney(qDetail.subtotal)} <span className="text-sm font-normal text-gray-500">{curMk(qDetail.currency)}</span></div>
                    </div>
                    {Number(qDetail.vatRate) > 0 ? (
                      <div>
                        <div className="text-xs font-medium text-gray-500 mb-1">ДДВ ({Number(qDetail.vatRate)}%)</div>
                        <div className="text-xl font-semibold text-gray-800">{fmtMoney(qDetail.vatAmount)} <span className="text-sm font-normal text-gray-500">{curMk(qDetail.currency)}</span></div>
                      </div>
                    ) : (
                      <div>
                        <div className="text-xs font-medium text-gray-500 mb-1">ДДВ</div>
                        <div className="text-sm font-medium text-gray-600 mt-1.5">Ослободено — извоз</div>
                      </div>
                    )}
                  </div>
                  <div className="sm:text-right">
                    <div className="text-xs font-medium text-gray-500 mb-1">Вкупно за плаќање</div>
                    <div className="text-3xl font-semibold tracking-tight">{fmtMoney(qDetail.totalAmount)} <span className="text-lg font-semibold">{curMk(qDetail.currency)}</span></div>
                  </div>
                </div>

                {/* Meta info with icons */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-4">
                  <div className="flex items-center gap-3 rounded-lg border border-gray-200 px-4 py-3">
                    <Truck className="h-5 w-5 text-gray-400 shrink-0" />
                    <div>
                      <div className="text-xs text-gray-500">Испорака</div>
                      <div className="text-sm font-medium text-gray-800">{qDetail.deliveryDays} дена</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 rounded-lg border border-gray-200 px-4 py-3">
                    <CreditCard className="h-5 w-5 text-gray-400 shrink-0" />
                    <div>
                      <div className="text-xs text-gray-500">Плаќање</div>
                      <div className="text-sm font-medium text-gray-800">{qDetail.paymentTerms}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 rounded-lg border border-gray-200 px-4 py-3">
                    <CalendarClock className="h-5 w-5 text-gray-400 shrink-0" />
                    <div>
                      <div className="text-xs text-gray-500">Важи до</div>
                      <div className="text-sm font-medium text-gray-800">{formatDate(qDetail.validUntil)}</div>
                    </div>
                  </div>
                </div>

                {/* Items */}
                {qDetail.items && qDetail.items.length > 0 && (
                  <div>
                    <h4 className="font-semibold text-gray-800 mb-3">Ставки</h4>
                    <div className="rounded-lg border border-gray-200 overflow-hidden">
                      <Table>
                        <TableHeader>
                          <TableRow className="bg-gray-50 hover:bg-gray-50">
                            <TableHead className="w-16">Тип</TableHead>
                            <TableHead>Опис</TableHead>
                            <TableHead>Кол.</TableHead>
                            <TableHead className="text-right">Цена</TableHead>
                            <TableHead className="text-right">Вкупно</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {qDetail.items.map((i: any) => (
                            <TableRow key={i.id}>
                              <TableCell><Badge variant="outline" className="font-normal">{i.itemType === "material" ? "Мат" : i.itemType === "service" ? "Усл" : "Прд"}</Badge></TableCell>
                              <TableCell className="font-medium text-gray-800">{i.description}
                                {/Цртеж #(\d+)/.test(i.notes ?? "") && (
                                  <button type="button" className="block text-xs font-normal text-primary hover:underline" onClick={async () => {
                                    const d = await utils.quotation.drawingGet.fetch({ id: Number(/Цртеж #(\d+)/.exec(i.notes)![1]) });
                                    if (!d) { toast.error("Цртежот не е пронајден"); return; }
                                    const url = URL.createObjectURL(new Blob([d.dxf], { type: "application/dxf" }));
                                    const a = document.createElement("a"); a.href = url; a.download = d.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30_000);
                                  }}><DraftingCompass className="mr-1 inline h-3.5 w-3.5" />{String(i.notes).split(" · ").slice(0, 4).join(" · ")} — преземи DXF</button>
                                )}
                              </TableCell>
                              <TableCell className="whitespace-nowrap text-gray-600">{fmtQty(i.quantity)} {unitMk(i.unit)}</TableCell>
                              <TableCell className="text-right text-gray-600">{fmtMoney(i.unitPrice)}</TableCell>
                              <TableCell className="text-right font-semibold text-gray-800">{fmtMoney(i.totalPrice)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </div>

              {/* Footer: status + convert */}
              <div className="px-4 sm:px-8 py-4 border-t bg-gray-50 flex flex-wrap items-center gap-3">
                <span className="text-sm text-gray-500">Статус:</span>
                {/* „Претворена“ се добива само со претворање во нарачка; претворената понуда е заклучена */}
                <Select value={qDetail.status} disabled={qDetail.status === "converted" || !can("quotation.quotationUpdate")} onValueChange={v => { if (v === "rejected") setLostFor(qDetail.id); else updateQ.mutate({ id: qDetail.id, status: v as any }); }}>
                  <SelectTrigger className="w-44 bg-white"><SelectValue /></SelectTrigger>
                  <SelectContent>{Object.entries(qStatus).filter(([k]) => k !== "converted" || qDetail.status === "converted").map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}</SelectContent>
                </Select>
                {qDetail.status === "accepted" && can("quotation.quotationConvert") && (
                  <Button className="ml-auto" onClick={() => { setSelQ(qDetail.id); setConvertDialog(true); }}>
                    <ArrowRight className="h-4 w-4 mr-1.5" />Конвертирај во нарачка
                  </Button>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {qDetail && (
        <SendEmailDialog open={mailOpen} onOpenChange={setMailOpen} docType="quotation" docId={qDetail.id} docNumber={qDetail.quoteNumber}
          customerId={(qDetail as any).customerId ?? null}
          defaultTo={qDetail.customer?.email} companyName={companySettings?.nameEn || companySettings?.name}
          defaultLang={(qDetail.currency ?? "MKD") !== "MKD" ? "en" : "mk"}
          buildHtml={(lang) => quotationHtml(qDetail, companySettings, lang)} />
      )}

      {/* Pro-forma Dialog */}
      <Dialog open={pfOpen} onOpenChange={setPfOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Про-фактура од понуда {qDetail?.quoteNumber}</DialogTitle></DialogHeader>
          {qDetail && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="space-y-1"><Label>Јазик</Label>
                  <Select value={pf.language} onValueChange={v => setPf({ ...pf, language: v as DocLang, notes: pfDefaultNotes(v as DocLang, pf.exportExempt, qDetail.quoteNumber) })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="mk">Македонски</SelectItem><SelectItem value="en">English</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="space-y-1"><Label>Валута</Label>
                  <Select value={pf.currency} onValueChange={v => {
                    const exempt = v !== "MKD";
                    setPf({ ...pf, currency: v, exportExempt: exempt, vatRate: exempt ? "0" : String(Number(qDetail.vatRate ?? 18)), notes: pfDefaultNotes(pf.language, exempt, qDetail.quoteNumber) });
                  }}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="MKD">MKD</SelectItem><SelectItem value="EUR">EUR</SelectItem><SelectItem value="USD">USD</SelectItem></SelectContent>
                  </Select>
                </div>
                {pf.currency !== (qDetail.currency ?? "MKD") ? (
                  <div className="space-y-1">
                    <Label>Курс: 1 {pf.currency === "MKD" ? qDetail.currency : pf.currency} = ? MKD</Label>
                    <Input type="number" step="0.0001" value={pf.rate} onChange={e => setPf({ ...pf, rate: e.target.value })} />
                  </div>
                ) : (
                  <div className="space-y-1"><Label>ДДВ %</Label><Input type="number" value={pf.vatRate} disabled={pf.exportExempt} onChange={e => setPf({ ...pf, vatRate: e.target.value })} /></div>
                )}
              </div>
              {pfFactor() === null && (
                <p className="text-sm text-red-600">Конверзија е можна само од/во денари. Понудата е во {qDetail.currency}.</p>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={pf.exportExempt} onChange={e => {
                  const exempt = e.target.checked;
                  setPf({ ...pf, exportExempt: exempt, vatRate: exempt ? "0" : String(Number(qDetail.vatRate ?? 18)), notes: pfDefaultNotes(pf.language, exempt, qDetail.quoteNumber) });
                }} />
                Извоз / странство — ослободено од ДДВ (0%)
              </label>
              {pf.currency !== (qDetail.currency ?? "MKD") && !pf.exportExempt && (
                <div className="space-y-1 w-1/3"><Label>ДДВ %</Label><Input type="number" value={pf.vatRate} onChange={e => setPf({ ...pf, vatRate: e.target.value })} /></div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label>Датум на издавање</Label><DateInput value={pf.issueDate} onChange={e => setPf({ ...pf, issueDate: e.target.value })} /></div>
                <div className="space-y-1"><Label>Рок за плаќање</Label><DateInput value={pf.dueDate} onChange={e => setPf({ ...pf, dueDate: e.target.value })} /></div>
              </div>
              <div className="space-y-1">
                <Label>Описи на ставките {pf.language === "en" && <span className="text-xs font-normal text-amber-700">— преведи ги на англиски</span>}</Label>
                <div className="space-y-1.5">
                  {pf.descriptions.map((d, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <span className="text-xs text-gray-400 w-5 text-right">{i + 1}.</span>
                      <Input value={d} onChange={e => setPf({ ...pf, descriptions: pf.descriptions.map((x, j) => j === i ? e.target.value : x) })} />
                      <span className="text-xs text-gray-500 whitespace-nowrap">{fmtQty(qDetail.items?.[i]?.quantity)} {unitMk(qDetail.items?.[i]?.unit)}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <Label>Услови за плаќање</Label>
                <PaymentTermsEditor value={pf.schedule} onChange={sch => setPf({ ...pf, schedule: sch })} total={pfPreview?.total} currency={pf.currency} />
              </div>
              <div className="space-y-1"><Label>Забелешка на документот</Label><Textarea rows={4} value={pf.notes} onChange={e => setPf({ ...pf, notes: e.target.value })} /></div>
              {(pf.language === "en" || pf.currency !== "MKD") && !companySettings?.iban && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                  Нема внесено IBAN/SWIFT. Внеси ги во Подесувања → Фирма → Девизна сметка за да се печатат на про-фактурата.
                </p>
              )}
              {pfPreview && (
                <div className="rounded-lg bg-blue-50 border border-blue-200 p-3 text-sm flex justify-between">
                  <span>Основица: <b>{fmtMoney(pfPreview.sub)}</b> · ДДВ: <b>{fmtMoney(pfPreview.vat)}</b></span>
                  <span className="font-bold text-blue-700">Вкупно: {fmtAmount(pfPreview.total, pf.currency)}</span>
                </div>
              )}
              <Button className="w-full" disabled={createPf.isPending || pfFactor() === null || !pf.issueDate || scheduleTotal(pf.schedule) !== 100}
                onClick={() => {
                  const f = pfFactor();
                  if (f === null) return;
                  const conv = f !== 1
                    ? (pf.language === "en"
                        ? `\nExchange rate: 1 ${pf.currency === "MKD" ? qDetail.currency : pf.currency} = ${pf.rate} MKD.`
                        : `\nКурс: 1 ${pf.currency === "MKD" ? qDetail.currency : pf.currency} = ${fmtQty(pf.rate, 4)} MKD.`)
                    : "";
                  createPf.mutate({
                    quotationId: qDetail.id, language: pf.language, currency: pf.currency, priceFactor: f,
                    vatRate: pf.exportExempt ? "0" : (pf.vatRate || "0"), issueDate: pf.issueDate, dueDate: pf.dueDate || undefined,
                    notes: (pf.notes + conv).trim() || undefined, descriptions: pf.descriptions,
                    paymentSchedule: JSON.stringify(pf.schedule),
                  });
                }}>
                {createPf.isPending ? "Креирање..." : "Креирај про-фактура и печати"}
              </Button>
              <p className="text-xs text-gray-500">Про-фактурата се зачувува во Фактури и документи → Излезни фактури (тип Проформа), каде може повторно да се печати на МК или EN.</p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Convert Dialog */}
      <Dialog open={convertDialog} onOpenChange={setConvertDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Конвертирај понуда во нарачка</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-gray-600">Понудата ќе се конвертира во потврдена нарачка. Потоа може да се креира работен налог.</p>
            <div className="space-y-2">
              <Label>Број на нарачка</Label>
              <Input value={convOrderNum} onChange={e => setConvOrderNum(e.target.value)} placeholder={nextOrderNum ? `следниот по ред: ${nextOrderNum}` : "следниот по ред"} />
              <p className="text-xs text-gray-500">Оставете празно за следниот број по ред.</p>
            </div>
            <Button className="w-full" disabled={convertQ.isPending} onClick={() => convertQ.mutate({ quotationId: selQ!, orderNumber: convOrderNum.trim() || undefined })}>
              {convertQ.isPending ? "Конвертирање..." : "Конвертирај во нарачка"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* BOM Estimator Dialog */}
      <Dialog open={estDialog} onOpenChange={setEstDialog}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Естиматор — {productsData?.find((x: any) => x.id === estProduct)?.name ?? "производ"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            {estBom && estBom.length === 0 ? (
              <div className="rounded-lg border border-primary/20 bg-primary/10 p-4 text-sm text-foreground/80">
                Овој производ сè уште нема состав (норматив). Оди во Каталог → Нормативи (BOM) и додади материјали/услуги пред да можеш да естимираш.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {estNeedsPerimeter ? (
                  <>
                    <div className="space-y-1">
                      <Label>Ширина (м) *</Label>
                      <Input type="number" step="0.01" value={estForm.width} placeholder="пр. 5"
                        onChange={e => {
                          const w = e.target.value, h = estForm.height;
                          const wn = parseFloat(w) || 0, hn = parseFloat(h) || 0;
                          setEstForm({ ...estForm, width: w, area: (wn * hn).toFixed(2), perimeter: (2 * (wn + hn)).toFixed(2) });
                        }} />
                    </div>
                    <div className="space-y-1">
                      <Label>Висина (м) *</Label>
                      <Input type="number" step="0.01" value={estForm.height} placeholder="пр. 1.8"
                        onChange={e => {
                          const h = e.target.value, w = estForm.width;
                          const wn = parseFloat(w) || 0, hn = parseFloat(h) || 0;
                          setEstForm({ ...estForm, height: h, area: (wn * hn).toFixed(2), perimeter: (2 * (wn + hn)).toFixed(2) });
                        }} />
                    </div>
                  </>
                ) : estNeedsArea && (
                  <div className="space-y-1 col-span-2">
                    <Label>Површина (m²) *</Label>
                    <Input type="number" step="0.01" value={estForm.area} onChange={e => setEstForm({ ...estForm, area: e.target.value })} placeholder="пр. 15.5" />
                  </div>
                )}
                {estNeedsLength && (
                  <div className="space-y-1">
                    <Label>Должина (м) *</Label>
                    <Input type="number" step="0.01" value={estForm.length} onChange={e => setEstForm({ ...estForm, length: e.target.value })} placeholder="пр. 5" />
                  </div>
                )}
                <div className="space-y-1">
                  <Label>Количина (парчиња)</Label>
                  <Input type="number" value={estForm.quantity} onChange={e => setEstForm({ ...estForm, quantity: e.target.value })} />
                </div>
                {estNeedsPerimeter && (Number(estForm.area) > 0) && (
                  <p className="col-span-2 sm:col-span-4 text-xs text-gray-500">
                    Пресметано: {fmtQty(estForm.area)} м² површина · {fmtQty(estForm.perimeter)} м периметар за рамка
                  </p>
                )}
              </div>
            )}
            {estimateData && (
              <div className="space-y-3">
                <div className="flex gap-4 text-sm">
                  <span className="text-gray-600">Материјал: <b>{fmtMoney(estimateData.materialCost)} ден</b></span>
                  <span className="text-gray-600">Услуги: <b>{fmtMoney(estimateData.serviceCost)} ден</b></span>
                  <span className="text-gray-800 font-bold">ВКУПНО: {fmtMoney(estimateData.totalCost)} ден</span>
                </div>
                <Table>
                  <TableHeader><TableRow className="text-xs"><TableHead>Тип</TableHead><TableHead>Опис</TableHead><TableHead>Кол</TableHead><TableHead>Ед</TableHead><TableHead>Цена</TableHead><TableHead>Вкупно</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {estimateData.lineItems.map((li: any, idx: number) => (
                      <TableRow key={idx}><TableCell className="text-xs"><Badge variant="outline">{li.itemType === "material" ? "Мат" : "Усл"}</Badge></TableCell>
                        <TableCell className="text-xs">{li.description}</TableCell><TableCell className="text-xs">{fmtQty(li.quantity)}</TableCell>
                        <TableCell className="text-xs">{unitMk(li.unit)}</TableCell><TableCell className="text-xs">{fmtMoney(li.unitCost)}</TableCell>
                        <TableCell className="text-xs font-medium">{fmtMoney(li.totalCost)}</TableCell></TableRow>
                    ))}
                  </TableBody>
                </Table>
                <Button className="w-full" onClick={() => {
                  const p = productsData?.find((x: any) => x.id === estProduct);
                  if (p && estimateData) {
                    // Add product header item
                    addItem("product", p.id, `${p.name} (${estForm.area}m2)`, prodUnits[p.unit] || "m2", estimateData.totalCost);
                    // Add breakdown items
                    estimateData.lineItems.forEach((li: any) => {
                      addItem(li.itemType as any, li.referenceId, li.description, li.unit, li.totalCost);
                    });
                    setEstDialog(false);
                  }
                }}>Додади ставки во понуда</Button>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
      <DxfCalcDialog open={dxfOpen} onOpenChange={setDxfOpen} materials={materialsData as any[]} onAdd={(it) => setQItems((items) => [...items, {
        itemType: "product", referenceId: null, description: it.description, quantity: it.quantity, unit: it.unit,
        unitPrice: it.unitPrice, totalPrice: ((parseFloat(it.quantity) || 0) * (parseFloat(it.unitPrice) || 0)).toFixed(2), notes: it.notes, sortOrder: items.length,
        weightPerUnit: it.weightPerUnit, weightKg: ((parseFloat(it.quantity) || 0) * (parseFloat(it.weightPerUnit) || 0)).toFixed(3), priceMode: "unit",
        pricePerKg: (parseFloat(it.weightPerUnit) || 0) > 0 ? ((parseFloat(it.unitPrice) || 0) / parseFloat(it.weightPerUnit)).toFixed(4) : "0",
        unitCost: it.unitCost, totalCost: ((parseFloat(it.quantity) || 0) * (parseFloat(it.unitCost) || 0)).toFixed(2),
      }])} />
      <Dialog open={lostFor !== null} onOpenChange={(o) => !o && setLostFor(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Зошто е одбиена понудата?</DialogTitle></DialogHeader>
          <div className="space-y-2">
            <Select value={lostReason} onValueChange={setLostReason}><SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries({ price: "Цена", delivery: "Рок на испорака", competitor: "Отиде кај конкурент", spec: "Не можеме технички", no_response: "Нема одговор", cancelled: "Клиентот се откажа", other: "Друго" }).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent></Select>
            <Input placeholder="Детали (на пр. конкурентот 10% поевтино)" value={lostNote} onChange={(e) => setLostNote(e.target.value)} />
            <Button className="w-full" disabled={markLost.isPending} onClick={() => lostFor && markLost.mutate({ quotationId: lostFor, reason: lostReason, note: lostNote || undefined })}>Запиши</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
