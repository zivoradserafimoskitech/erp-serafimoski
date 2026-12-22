import { DateInput } from "@/components/ui/date-input";
import { openStoredFile } from "@/lib/stored-file";
import { useState, useRef, useEffect } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import ListLimitNote from "@/components/ListLimitNote";
import { MaterialPicker } from "@/components/MaterialPicker";
import { printInvoice, printDeliveryNote, invoiceHtml } from "@/lib/print-documents";
import SendEmailDialog from "@/components/SendEmailDialog";
import { EXPENSE_CHOICES } from "@contracts/finance";
import IncomingAccountPicker from "@/components/IncomingAccountPicker";
import IncomingAccountReview from "@/components/IncomingAccountReview";
import { useSearchParams, useNavigate } from "react-router";
import { formatDate, todayIso } from "@/lib/utils";
import AccountantPackActions from "@/components/AccountantPackActions";
import { DnCertificates } from "@/components/DnCertificates";
import InvoiceItemForm from "./accounting/InvoiceItemForm";
import SalesReturnsTab from "@/pages/accounting/SalesReturnsTab";
import UJPEFakturaTab from "./accounting/UJPEFakturaTab";
import EmailInvoicesTab from "./accounting/EmailInvoicesTab";
import { matUnits } from "./quotations/constants";
import { Search, Plus, Trash2, Eye, FileText, Download, FileUp, Truck, ArrowUpRight, ArrowDownLeft, Calculator, Upload, Building2, ShieldCheck, Undo2, BarChart3, RotateCcw, ReceiptText, Stamp, ArrowRight, Ban, Pencil } from "lucide-react";

/** Нацрт без број од низата („НАЦРТ-12“) — бројот се доделува при издавање. */
const isDraftNo = (n: unknown) => String(n ?? "").startsWith("НАЦРТ-");
const EXEMPT_LBL: Record<string, string> = { export: "Извоз (со ЕЦД)", reverse_charge: "Пренесена даночна обврска — ДДВ пресметува примателот", exempt: "Ослободено од ДДВ" };
type OutItem = {
  description: string; quantity: string; unit: string; unitPrice: string;
  discount: string; totalPrice: string; vatRate: string; notes: string;
  productId?: number; serviceId?: number; itemType: "product" | "service" | "manual";
};
const emptyOut = () => ({ customerId: "", issueDate: "", dueDate: "", currency: "MKD", notes: "", invoiceType: "standard" as "standard" | "proforma",
  orderId: "", language: "mk" as "mk" | "en", supplyDate: "", vatExemptReason: "" });
/** ДДВ по стапки од ставките: [{ rate, base, vat }] */
const vatGroups = (items: { totalPrice: any; vatRate: any }[]) => {
  const m = new Map<number, { rate: number; base: number; vat: number }>();
  for (const i of items) {
    const rate = Number(i.vatRate) || 0, base = Number(i.totalPrice) || 0;
    const g = m.get(rate) ?? { rate, base: 0, vat: 0 };
    g.base += base; g.vat += base * rate / 100; m.set(rate, g);
  }
  return [...m.values()].sort((a, b) => b.rate - a.rate).map((g) => ({ ...g, base: Math.round(g.base * 100) / 100, vat: Math.round(g.vat * 100) / 100 }));
};

// ===== STATUS CONFIGS =====
const invStatus: Record<string, { label: string; cls: string }> = {
  draft: { label: "Нацрт", cls: "bg-gray-100 text-gray-700" },
  issued: { label: "Издадена", cls: "bg-blue-100 text-blue-700" },
  sent: { label: "Испратена", cls: "bg-warning/15 text-primary" },
  partial: { label: "Делумно платена", cls: "bg-teal-100 text-teal-700" },
  paid: { label: "Платена", cls: "bg-emerald-100 text-emerald-700" },
  overdue: { label: "Задоцнета", cls: "bg-red-100 text-red-700" },
  cancelled: { label: "Откажана", cls: "bg-gray-100 text-gray-500" },
};
const incStatus: Record<string, { label: string; cls: string }> = {
  received: { label: "Примена", cls: "bg-blue-100 text-blue-700" },
  verified: { label: "Верифицирана", cls: "bg-emerald-100 text-emerald-700" },
  partial: { label: "Делумно платена", cls: "bg-teal-100 text-teal-700" },
  paid: { label: "Платена", cls: "bg-emerald-100 text-emerald-700" },
  disputed: { label: "Оспорена", cls: "bg-red-100 text-red-700" },
  cancelled: { label: "Откажана", cls: "bg-gray-100 text-gray-500" },
};
const recStatus: Record<string, { label: string; cls: string }> = {
  draft: { label: "Нацрт", cls: "bg-gray-100 text-gray-700" },
  confirmed: { label: "Потврден", cls: "bg-emerald-100 text-emerald-700" },
  cancelled: { label: "Откажан", cls: "bg-gray-100 text-gray-500" },
};
const ORDER_STATUS_MK: Record<string, string> = {
  pending: "На чекање", confirmed: "Потврдена", in_production: "Во производство", ready: "Готова", delivered: "Испорачана", cancelled: "Откажана",
};
const dnStatus: Record<string, { label: string; cls: string }> = {
  draft: { label: "Нацрт", cls: "bg-gray-100 text-gray-700" },
  issued: { label: "Издадена", cls: "bg-blue-100 text-blue-700" },
  delivered: { label: "Испорачана", cls: "bg-emerald-100 text-emerald-700" },
  cancelled: { label: "Откажана", cls: "bg-gray-100 text-gray-500" },
};

// Брз избор на период за извештајот (локален датум, не UTC)
const ymdLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const toYmd = (v: any) => (!v ? "" : v instanceof Date ? ymdLocal(v) : String(v).slice(0, 10));
const CURRENCIES = ["MKD", "EUR", "USD", "CHF", "GBP"];
function periodPreset(kind: "month" | "prev" | "year") {
  const now = new Date();
  if (kind === "prev") return { startDate: ymdLocal(new Date(now.getFullYear(), now.getMonth() - 1, 1)), endDate: ymdLocal(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (kind === "year") return { startDate: `${now.getFullYear()}-01-01`, endDate: ymdLocal(now) };
  return { startDate: ymdLocal(new Date(now.getFullYear(), now.getMonth(), 1)), endDate: ymdLocal(now) };
}

/** Извоз (0% ДДВ): број и датум на царинската декларација — доказ за ослободувањето од ДДВ. */
function EcdFields({ invoice }: { invoice: any }) {
  const utils = trpc.useUtils();
  const [num, setNum] = useState<string>(invoice.customsDeclaration ?? "");
  const [date, setDate] = useState<string>(invoice.customsDate ? String(invoice.customsDate).slice(0, 10) : "");
  const save = trpc.accounting.invoiceUpdate.useMutation({
    onSuccess: () => { toast.success("ЕЦД е зачуван"); utils.accounting.invoiceById.invalidate(); utils.finance.vatBooks.invalidate(); },
    onError: (e) => toast.error(e.message),
  });
  const changed = num !== (invoice.customsDeclaration ?? "") || date !== (invoice.customsDate ? String(invoice.customsDate).slice(0, 10) : "");
  return (
    <div className={`rounded-lg border p-3 space-y-2 ${num ? "bg-gray-50" : "border-primary/40 bg-primary/10"}`}>
      <p className="text-xs font-medium">Царинска декларација (ЕЦД) за извоз {num ? "" : "— недостасува; без неа 0% ДДВ нема доказ"}</p>
      <div className="flex flex-wrap gap-2">
        <Input className="h-8 w-48" value={num} onChange={(e) => setNum(e.target.value)} placeholder="Број на ЕЦД" />
        <DateInput className="h-8 w-40" value={date} onChange={(e) => setDate(e.target.value)} />
        <Button size="sm" className="h-8" disabled={!changed || save.isPending} onClick={() => save.mutate({ id: invoice.id, customsDeclaration: num || null, customsDate: date || null })}>Зачувај</Button>
      </div>
    </div>
  );
}

/** Табовите на набавката (влезни фактури) — посебна страница „Влезни фактури“ под Набавка. */
const PURCHASE_TABS = ["incoming", "parsed", "email", "receipts"];

/**
 * Фактури (продажба: излезни, испратници, поврати, е-фактури) и Влезни фактури (набавка) — иста логика, два дела во менито.
 * Стари врски (?tab=incoming, ?openIn=…) се пренасочуваат на вистинската страница.
 */
export default function Accounting(props: { embedTab?: string; section?: "sales" | "purchase" } = {}) {
  const { embedTab } = props;
  const section = embedTab ? null : (props.section ?? "sales");
  const navigate = useNavigate();
  const utils = trpc.useUtils();
  const [params, setParams] = useSearchParams();
  const redirect = (() => {
    if (!section) return null;
    const t0 = params.get("tab");
    const purchase = (!!t0 && PURCHASE_TABS.includes(t0)) || !!params.get("openIn");
    const sales = (!!t0 && !PURCHASE_TABS.includes(t0)) || !!params.get("open") || !!params.get("fromProforma");
    if (section === "sales" && purchase) return `/vlezni-fakturi?${params.toString()}`;
    if (section === "purchase" && sales && !purchase) return `/smetkovodstvo?${params.toString()}`;
    return null;
  })();
  useEffect(() => { if (redirect) navigate(redirect, { replace: true }); }, [redirect]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTab] = useState(() => embedTab || params.get("tab") || (section === "purchase" ? "incoming" : "outgoing"));
  useEffect(() => {
    const t0 = embedTab || params.get("tab");
    if (t0 && t0 !== tab) setTab(t0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedTab, params]);
  const [search, setSearch] = useState("");

  // Data queries
  const { data: companySettings } = trpc.settings.settingsGet.useQuery();
  const { data: outgoing } = trpc.accounting.invoiceList.useQuery({ search: search || undefined });
  const { data: incoming } = trpc.accounting.incomingInvoiceList.useQuery({ search: search || undefined });
  const { data: receiptsData } = trpc.accounting.receiptList.useQuery({ search: search || undefined });
  const { data: dnData } = trpc.accounting.deliveryNoteList.useQuery({ search: search || undefined });
  const { data: parsedData } = trpc.accounting.parsedInvoiceList.useQuery({});

  // Mutations
  const onErr = (e: any) => toast.error(e.message);
  const delOut = trpc.accounting.invoiceDelete.useMutation({ onSuccess: () => utils.accounting.invoiceList.invalidate(), onError: onErr });
  const delInc = trpc.accounting.incomingInvoiceDelete.useMutation({ onSuccess: () => utils.accounting.incomingInvoiceList.invalidate(), onError: onErr });
  const delRec = trpc.accounting.receiptDelete.useMutation({ onSuccess: () => utils.accounting.receiptList.invalidate(), onError: onErr });
  const dnChanged = () => {
    utils.accounting.deliveryNoteList.invalidate(); utils.accounting.finishedGoodsList.invalidate();
    utils.customers.orderList.invalidate(); utils.ops.dealFlow.invalidate(); utils.ops.dealList.invalidate(); utils.storage.materialList.invalidate();
  };
  const delDN = trpc.accounting.deliveryNoteDelete.useMutation({ onSuccess: () => { dnChanged(); toast.success("Испратницата е избришана"); }, onError: onErr });
  // откажана испратница: бројот останува, робата се враќа на залиха, испорачаното се враќа на нарачката
  const cancelDN = trpc.accounting.deliveryNoteCancel.useMutation({ onSuccess: () => { dnChanged(); toast.success("Испратницата е откажана — робата е вратена на залиха"); }, onError: onErr });
  const createParsed = trpc.accounting.parsedInvoiceCreate.useMutation({ onSuccess: () => utils.accounting.parsedInvoiceList.invalidate() });

  // Detail dialog
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailType, setDetailType] = useState<"" | "out" | "inc">("");
  const [selId, setSelId] = useState<number | null>(null);
  useEffect(() => {
    if (redirect) return; // врската е за другата страница — таму се отвора
    const id = Number(params.get("open"));
    const inId = Number(params.get("openIn")); // влезна фактура (од главната книга)
    const qq = params.get("q");
    const fromPfId = Number(params.get("fromProforma")); // од текот на зделката: фактура од про-фактура
    if (fromPfId) { void startFromProforma(fromPfId); params.delete("fromProforma"); setParams(params, { replace: true }); }
    if (id) { setSelId(id); setDetailType("out"); setDetailOpen(true); }
    if (inId) { setTab("incoming"); setSelId(inId); setDetailType("inc"); setDetailOpen(true); }
    if (qq) setSearch(qq);
    if (id || inId || qq) { params.delete("open"); params.delete("openIn"); params.delete("q"); setParams(params, { replace: true }); }
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  const [mailOpen, setMailOpen] = useState(false);
  const { data: outDetail } = trpc.accounting.invoiceById.useQuery({ id: selId! }, { enabled: detailType === "out" && !!selId });
  const stornoInv = trpc.accounting.creditNoteCreate.useMutation({
    onSuccess: (r) => { toast.success("Издадено книжно одобрување"); utils.accounting.invoiceList.invalidate(); utils.accounting.invoiceById.invalidate(); setSelId(r.id); },
    onError: (e) => toast.error(e.message),
  });
  // Фактура по испратница (делумна испорака) — нацрт, па „Издади“
  const dnToInvoice = trpc.accounting.deliveryNoteToInvoice.useMutation({
    onSuccess: (r) => {
      utils.accounting.deliveryNoteList.invalidate(); utils.accounting.invoiceList.invalidate(); utils.ops.dealFlow.invalidate();
      toast.success("Фактурата по испратницата е зачувана како нацрт — провери ја и издади ја");
      if (embedTab) navigate(`/smetkovodstvo?open=${r.id}`);
      else { setTab("outgoing"); setSelId(r.id); setDetailType("out"); setDetailOpen(true); }
    },
    onError: (e) => toast.error(e.message),
  });
  // УЈП XML од серверот (податоци за фирмата од Подесувања, клиентот од шифрарникот)
  const downloadUjpXml = async (inv: any) => {
    try {
      const xml = await utils.accounting.ujpGenerateXml.fetch({ invoiceId: inv.id });
      if (!xml) { toast.error("Фактурата не постои"); return; }
      const url = URL.createObjectURL(new Blob([xml], { type: "application/xml" }));
      const a = document.createElement("a");
      a.href = url; a.download = `UJP_${String(inv.invoiceNumber).replace(/[^\w-]+/g, "-")}.xml`; a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) { toast.error(e.message); }
  };
  /** Сторно на цела фактура: книжно одобрување со истите ставки (ДДВ по стапки), денешен датум, следен КН број. */
  const storno = async (inv: any) => {
    if (!confirm(`Да се издаде книжно одобрување (сторно) на целата фактура ${inv.invoiceNumber}?`)) return;
    const num = await utils.accounting.nextCreditNoteNumber.fetch();
    const items = (inv.items ?? []) as any[];
    const base = items.reduce((a, i) => a + (Number(i.totalPrice) || 0), 0);
    const vat = items.reduce((a, i) => a + (Number(i.totalPrice) || 0) * (Number(i.vatRate) || 0) / 100, 0);
    const tol = 0.5 + 0.01 * items.length;
    const fits = items.length > 0 && Math.abs(base - Math.abs(Number(inv.subtotal))) <= tol && Math.abs(vat - Math.abs(Number(inv.vatAmount))) <= tol;
    const rates = [...new Set(items.map((i) => Number(i.vatRate) || 0))];
    stornoInv.mutate({ originalInvoiceId: inv.id, creditNoteNumber: num, issueDate: ymdLocal(new Date()),
      subtotal: String(inv.subtotal), vatRate: String(fits ? (rates.length === 1 ? rates[0] : Math.max(...rates)) : (inv.vatRate ?? "18")),
      vatAmount: String(inv.vatAmount), totalAmount: String(inv.totalAmount),
      notes: `Сторно на фактура ${inv.invoiceNumber}`,
      items: fits ? items.map((i) => ({ description: i.description, quantity: String(i.quantity ?? "1"), unit: i.unit || "ком", unitPrice: String(i.unitPrice ?? "0"),
        discount: String(i.discount ?? "0"), totalPrice: String(i.totalPrice ?? "0"), vatRate: String(i.vatRate ?? inv.vatRate ?? "18"),
        productId: i.productId ?? undefined, itemType: (["product", "service"].includes(i.itemType) ? i.itemType : "manual") as "product" | "service" | "manual" })) : undefined });
  };
  // Издавање на нацрт: дури тогаш фактурата е во книгите, ДДВ и наплатата
  const [issueFor, setIssueFor] = useState<any>(null);
  const [issueForm, setIssueForm] = useState({ issueDate: "", dueDate: "" });
  const openIssue = (inv: any) => {
    const today = ymdLocal(new Date());
    const d = toYmd(inv.issueDate);
    setIssueForm({ issueDate: d && d <= today ? d : today, dueDate: toYmd(inv.dueDate) });
    setDetailOpen(false);
    setIssueFor(inv);
  };
  const issueInv = trpc.accounting.invoiceIssue.useMutation({
    onSuccess: (r, v) => {
      toast.success(`Издадена ${r.invoiceNumber} — во книгите и ДДВ`);
      utils.accounting.invoiceList.invalidate(); utils.accounting.invoiceById.invalidate(); utils.ops.dealFlow.invalidate();
      setIssueFor(null); setSelId(v.id); setDetailType("out"); setDetailOpen(true);
    },
    onError: (e) => toast.error(e.message),
  });
  // Нацрт што не е последен број не се брише (би останала празнина во низата) — се откажува, бројот останува како откажан
  const cancelDraft = trpc.accounting.invoiceUpdate.useMutation({
    onSuccess: () => { toast.success("Нацртот е откажан — бројот останува во низата како откажан"); utils.accounting.invoiceList.invalidate(); utils.accounting.invoiceById.invalidate(); setDetailOpen(false); },
  });
  // Нацрт без број не остава празнина — се брише
  const deleteDraft = trpc.accounting.invoiceDelete.useMutation({
    onSuccess: () => { toast.success("Нацртот е избришан"); utils.accounting.invoiceList.invalidate(); utils.ops.dealFlow.invalidate(); setDetailOpen(false); },
    onError: (e) => toast.error(e.message),
  });
  const { data: incDetail } = trpc.accounting.incomingInvoiceById.useQuery({ id: selId! }, { enabled: detailType === "inc" && !!selId });
  const updIncAccount = trpc.accounting.incomingInvoiceUpdate.useMutation({ onSuccess: () => { utils.accounting.incomingInvoiceById.invalidate(); utils.accounting.incomingInvoiceList.invalidate(); toast.success("Контото е сменето — книжењето ќе се ажурира само"); } });

  // Dialogs
  const [outDialog, setOutDialog] = useState(false);
  const [incDialog, setIncDialog] = useState(false);
  const [recDialog, setRecDialog] = useState(false);
  const { data: nextReceiptNum } = trpc.settings.nextDocNumber.useQuery({ kind: "receipt" }, { enabled: recDialog });
  const [dnDialog, setDnDialog] = useState(false);
  const { data: nextDeliveryNoteNum } = trpc.settings.nextDocNumber.useQuery({ kind: "deliveryNote" }, { enabled: dnDialog });
  const [reportDialog, setReportDialog] = useState(false);

  // Forms
  const [outForm, setOutForm] = useState(emptyOut);
  const [outItems, setOutItems] = useState<OutItem[]>([]);
  // Уредување нацрт: истата форма, зачувува со invoiceDraftUpdate
  const [editId, setEditId] = useState<null | { id: number; number: string; invoiceType: string; lockCustomer: boolean; lockCurrency: boolean }>(null);
  // Фактура од про-фактура: формата за нова фактура се пополнува од неа
  const [fromPf, setFromPf] = useState<null | { id: number; number: string; orderId: number | null; quotationId: number | null; language: string | null }>(null);
  const updOutItem = (idx: number, patch: Partial<{ quantity: string; unitPrice: string }>) =>
    setOutItems((items) => items.map((it, i) => {
      if (i !== idx) return it;
      const n = { ...it, ...patch };
      const total = (parseFloat(n.quantity) || 0) * (parseFloat(n.unitPrice) || 0) * (1 - (parseFloat(n.discount) || 0) / 100);
      return { ...n, totalPrice: (Math.round(total * 100) / 100).toFixed(2) };
    }));
  const [incNeedsKind, setIncNeedsKind] = useState(false);
  const [incForm, setIncForm] = useState({ expenseAccount: "", supplierInvoiceNumber: "", supplierId: "", receivedDate: "", issueDate: "", dueDate: "", vatDate: "", reverseCharge: false, subtotal: "0", vatRate: "18", vatAmount: "0", totalAmount: "0", currency: "MKD", notes: "", pdfBase64: "" });
  const [incItems, setIncItems] = useState<Array<{
    description: string; quantity: string; unit: string; unitPrice: string;
    totalPrice: string; vatRate: string; notes: string;
  }>>([]);
  const [incItemForm, setIncItemForm] = useState({ description: "", quantity: "1", unit: "кг", unitPrice: "", vatRate: "18" });
  const [recForm, setRecForm] = useState({ receiptNumber: "", supplierId: "", receiptDate: "", totalAmount: "0", notes: "" });
  const [dnForm, setDnForm] = useState({ dnNumber: "", customerId: "", orderId: "", issueDate: "", deliveryDate: "", totalItems: 0, notes: "" });
  const { data: openOrders } = trpc.customers.orderList.useQuery(undefined, { enabled: tab === "delivery" || dnDialog || outDialog });
  const orderIdNum = dnForm.orderId ? parseInt(dnForm.orderId) : 0;
  const { data: openOrderDetail } = trpc.customers.orderOpenItems.useQuery({ orderId: orderIdNum }, { enabled: !!orderIdNum && dnDialog });
  const [certDn, setCertDn] = useState<any>(null);
  const [dnItems, setDnItems] = useState<{ description: string; quantity: string; unit: string; productId?: number; materialId?: number; orderItemId?: number; weightPerUnit?: number; itemType?: "product" | "material" | "manual" }[]>([]);
  const { data: materialsData } = trpc.storage.materialList.useQuery({});
  const [reportPeriod, setReportPeriod] = useState(() => periodPreset("month"));

  // Products & services for invoicing
  const { data: productsForInvoice } = trpc.accounting.productListForInvoice.useQuery();
  const { data: servicesForInvoice } = trpc.accounting.serviceListForInvoice.useQuery();
  const { data: finishedGoods } = trpc.accounting.finishedGoodsList.useQuery();
  // Агрегирана залиха по производ за пикерот во испратницата (id = productId, во името стои расположивата количина)
  const fgAggregated = (() => {
    if (!finishedGoods) return [];
    const byProduct = new Map<number, { id: number; code: string; name: string; unit: string; qty: number }>();
    for (const f of finishedGoods as any[]) {
      if (!f.productId) continue;
      const ex = byProduct.get(f.productId);
      const q = parseFloat(String(f.quantity || "0"));
      if (ex) ex.qty += q;
      else byProduct.set(f.productId, { id: f.productId, code: f.productCode ?? "", name: f.productName ?? f.notes ?? `Производ #${f.productId}`, unit: f.unit ?? "ком", qty: q });
    }
    return Array.from(byProduct.values())
      .filter(p => p.qty > 0)
      .map(p => ({ id: p.id, code: p.code, cleanName: p.name, name: `${p.name} (залиха: ${p.qty.toFixed(3).replace(/\.?0+$/, "")} ${p.unit})`, unit: p.unit, lastPurchasePrice: p.qty }));
  })();
  const { data: nextInvoiceNum, refetch: refetchNextNum } = trpc.accounting.nextInvoiceNumber.useQuery();

  const [reportData, setReportData] = useState<any>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const handleGenerateReport = async () => {
    if (!reportPeriod.startDate || !reportPeriod.endDate) {
      toast.error("Изберете ги двете датуми");
      return;
    }
    setReportLoading(true);
    setReportData(null);
    setReportError(null);
    try {
      const res = await fetch("/api/trpc/accounting.accountantReport?input=" + encodeURIComponent(JSON.stringify({ json: { startDate: reportPeriod.startDate, endDate: reportPeriod.endDate } })));
      const json = await res.json();
      if (json.result?.data?.json) {
        setReportData(json.result.data.json);
        toast.success("Извештајот е генериран");
      } else if (json.error) {
        const raw = json.error.message || json.error.json?.message || "";
        console.error("accountantReport:", json.error);
        setReportError(raw || "Непозната грешка од серверот");
        toast.error("Извештајот не е генериран — види ја пораката во прозорецот");
      } else {
        setReportError(null);
        toast.error("Нема податоци за избраниот период");
      }
    } catch (e: any) {
      console.error("accountantReport:", e);
      setReportError(e?.message || "Врската со серверот падна");
      toast.error("Извештајот не е генериран");
    } finally {
      setReportLoading(false);
    }
  };

  const { data: customers } = trpc.customers.customerList.useQuery({});
  const { data: suppliers } = trpc.procurement.supplierList.useQuery({});

  const resetOut = () => { setOutForm(emptyOut()); setOutItems([]); setFromPf(null); setEditId(null); };
  const createOut = trpc.accounting.invoiceCreate.useMutation({
    onSuccess: (r, v) => {
      utils.accounting.invoiceList.invalidate(); utils.ops.dealFlow.invalidate();
      setOutDialog(false); resetOut();
      // нацртот веднаш се отвора: провери ја и издади ја (тогаш добива број)
      toast.success(v.invoiceType === "proforma" ? `Про-фактура ${r.invoiceNumber} е зачувана` : "Фактурата е зачувана како нацрт — провери ја и издади ја (тогаш добива број)");
      setSelId(r.id); setDetailType("out"); setDetailOpen(true);
    },
    onError: (e) => toast.error(e.message),
  });
  const updateDraft = trpc.accounting.invoiceDraftUpdate.useMutation({
    onSuccess: (r) => {
      utils.accounting.invoiceList.invalidate(); utils.accounting.invoiceById.invalidate(); utils.ops.dealFlow.invalidate();
      setOutDialog(false); resetOut();
      toast.success("Нацртот е изменет");
      setSelId(r.id); setDetailType("out"); setDetailOpen(true);
    },
    onError: (e) => toast.error(e.message),
  });
  const itemsFrom = (src: any[], fallbackRate: any): OutItem[] => src.map((it: any) => ({
    description: it.description, quantity: String(Number(it.quantity ?? 1)), unit: it.unit || "ком", unitPrice: String(it.unitPrice ?? "0"),
    discount: String(Number(it.discount ?? 0)), totalPrice: String(it.totalPrice ?? "0"), vatRate: String(Number(it.vatRate ?? fallbackRate ?? 18)), notes: it.notes ?? "",
    productId: it.productId ?? undefined, serviceId: it.serviceId ?? undefined, itemType: (["product", "service"].includes(it.itemType) ? it.itemType : "manual") as OutItem["itemType"],
  }));
  /** Уреди нацрт: формата се пополнува од него (клиентот е заклучен кај нацрт од про-фактура/испратница). */
  const startEdit = (inv: any) => {
    setFromPf(null);
    setEditId({ id: inv.id, number: inv.invoiceNumber, invoiceType: inv.invoiceType, lockCustomer: !!inv.proformaId || !!inv.deliveryNoteId || !!inv.originalInvoiceId, lockCurrency: !!inv.proformaId });
    setOutForm({ customerId: String(inv.customerId), issueDate: toYmd(inv.issueDate), dueDate: toYmd(inv.dueDate), currency: inv.currency || "MKD", notes: inv.notes ?? "",
      invoiceType: inv.invoiceType === "proforma" ? "proforma" : "standard", orderId: inv.orderId ? String(inv.orderId) : "", language: inv.language === "en" ? "en" : "mk",
      supplyDate: toYmd(inv.supplyDate), vatExemptReason: inv.vatExemptReason ?? "" });
    setOutItems(itemsFrom(inv.items ?? [], inv.vatRate));
    setDetailOpen(false);
    if (!embedTab) setTab("outgoing");
    refetchNextNum();
    setOutDialog(true);
  };
  /** Нова фактура пополнета од про-фактура (клиент, валута, ставки); авансот платен по неа се одбива сам. */
  const startFromProforma = async (pfId: number) => {
    try {
      const pf: any = await utils.accounting.invoiceById.fetch({ id: pfId });
      if (!pf || pf.invoiceType !== "proforma") { toast.error("Про-фактурата не постои"); return; }
      if (pf.madeInvoice) {
        toast.message(`Про-фактурата ${pf.invoiceNumber} веќе е фактурирана со ${pf.madeInvoice.number}`);
        setSelId(pf.madeInvoice.id); setDetailType("out"); setDetailOpen(true);
        return;
      }
      const today = ymdLocal(new Date());
      const days = Number(pf.customer?.paymentDays ?? 0);
      setEditId(null);
      setFromPf({ id: pf.id, number: pf.invoiceNumber, orderId: pf.orderId ?? null, quotationId: pf.quotationId ?? null, language: pf.language ?? null });
      setOutForm({ ...emptyOut(), customerId: String(pf.customerId), issueDate: today, dueDate: days > 0 ? ymdLocal(new Date(Date.now() + days * 86400000)) : "",
        currency: pf.currency || "MKD", notes: `По про-фактура ${pf.invoiceNumber}`, invoiceType: "standard", orderId: pf.orderId ? String(pf.orderId) : "",
        language: pf.language === "en" ? "en" : "mk" });
      setOutItems(itemsFrom(pf.items ?? [], pf.vatRate));
      refetchNextNum();
      setDetailOpen(false);
      if (!embedTab) setTab("outgoing");
      setOutDialog(true);
    } catch (e: any) { toast.error(e.message); }
  };
  const createInc = trpc.accounting.incomingInvoiceCreate.useMutation({
    onSuccess: () => { utils.accounting.incomingInvoiceList.invalidate(); setIncDialog(false); setIncForm({ expenseAccount: "", supplierInvoiceNumber: "", supplierId: "", receivedDate: "", issueDate: "", dueDate: "", vatDate: "", reverseCharge: false, subtotal: "0", vatRate: "18", vatAmount: "0", totalAmount: "0", currency: "MKD", notes: "", pdfBase64: "" }); setIncItems([]); },
  });
  const createRec = trpc.accounting.receiptCreate.useMutation({
    onSuccess: () => { utils.accounting.receiptList.invalidate(); setRecDialog(false); setRecForm({ receiptNumber: "", supplierId: "", receiptDate: "", totalAmount: "0", notes: "" }); },
  });
  const createDN = trpc.accounting.deliveryNoteCreate.useMutation({
    onSuccess: (r: any) => {
      utils.accounting.deliveryNoteList.invalidate();
      utils.accounting.finishedGoodsList.invalidate();
      utils.customers.orderList.invalidate();
      setDnDialog(false);
      setDnForm({ dnNumber: "", customerId: "", orderId: "", issueDate: "", deliveryDate: "", totalItems: 0, notes: "" });
      setDnItems([]);
      if (r?.backorders?.length) {
        toast.message(`Останува за испорака: ${r.backorders.map((b: any) => `${b.description} (${b.remaining})`).join(", ")}`);
      }
    },
  });

  // PDF upload ref
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Parse PDF text using pdf-parse via API
    const formData = new FormData();
    formData.append("file", file);
    try {
      const res = await fetch("/api/parse-pdf", { method: "POST", body: formData });
      const data = await res.json();
      if (data.text) {
        // Extract basic info from text
        const text = data.text;
        const invMatch = text.match(/(?:фактура|invoice)\s*[#:]?\s*(\w+[-\/\d]+)/i);
        const totalMatch = text.match(/(?:вкупно|total|износ)\s*[:]?\s*(\d+[\.,]?\d*)/i);
        createParsed.mutate({
          originalFileName: file.name,
          rawText: text.substring(0, 5000),
          invoiceNumber: invMatch?.[1] || undefined,
          totalAmount: totalMatch?.[1]?.replace(",", ".") || undefined,
        });
      }
    } catch {
      // Fallback: just save filename
      createParsed.mutate({ originalFileName: file.name });
    }
  };

  useEffect(() => {
    if (recDialog && nextReceiptNum && !recForm.receiptNumber) {
      setRecForm(prev => ({ ...prev, receiptNumber: nextReceiptNum }));
    }
  }, [recDialog, nextReceiptNum]);

  useEffect(() => {
    if (dnDialog && nextDeliveryNoteNum && !dnForm.dnNumber) {
      setDnForm(prev => ({ ...prev, dnNumber: nextDeliveryNoteNum }));
    }
    // датумот на издавање е денес, освен ако корисникот го смени
    if (dnDialog && !dnForm.issueDate) setDnForm(prev => ({ ...prev, issueDate: prev.issueDate || todayIso() }));
  }, [dnDialog, nextDeliveryNoteNum]);

  // Делумна испорака: пополнни ставки од остатокот на нарачката
  useEffect(() => {
    if (!openOrderDetail?.backorderItems?.length || !dnDialog) return;
    setDnItems(openOrderDetail.backorderItems.map((it: any) => ({
      description: it.description,
      quantity: String(it.remaining),
      unit: "ком",
      productId: it.productId ?? undefined,
      orderItemId: it.id,
      itemType: it.productId ? "product" as const : "manual" as const,
      weightPerUnit: 0,
    })));
    if (openOrderDetail.customerId) setDnForm((f) => ({ ...f, customerId: String(openOrderDetail.customerId) }));
  }, [openOrderDetail?.orderId, dnDialog]);


  return (
    <div className="space-y-6">
      {/* Header */}
      {/* вградено (на пр. „Испратници“): само копчето за нов документ, без наслов и извештаи */}
      <div className={embedTab ? "flex justify-end" : "flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"}>
        {!embedTab && (
        <div>
          <h2 className="text-2xl font-bold text-gray-800">{section === "purchase" ? "Влезни фактури" : "Фактури"}</h2>
          {section === "purchase"
            ? <p className="text-gray-500 mt-1">Фактури од добавувачи — рачно, од PDF или од е-пошта · плаќањата, ДДВ и главна книга се во <button className="text-primary hover:underline" onClick={() => navigate("/finansii")}>Финансии</button></p>
            : <p className="text-gray-500 mt-1">Фактури, про-фактури, книжни одобренија, испратници, поврати и е-фактури · банка, благајна, ДДВ и главна книга се во <button className="text-primary hover:underline" onClick={() => navigate("/finansii")}>Финансии</button></p>}
        </div>
        )}
        <div className="flex gap-2 flex-wrap">
          {tab === "outgoing" && (
            <Dialog open={outDialog} onOpenChange={(open) => {
              setOutDialog(open);
              resetOut();
              if (open) refetchNextNum();
            }}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Нова фактура</Button></DialogTrigger>
              <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>{editId ? (isDraftNo(editId.number) ? (editId.invoiceType === "credit_note" ? "Уреди нацрт книжно одобрување" : "Уреди нацрт фактура") : `Уреди ${editId.invoiceType === "proforma" ? "про-фактура" : "нацрт"} ${editId.number}`) : fromPf ? `Фактура од про-фактура ${fromPf.number}` : outForm.invoiceType === "proforma" ? "Нова про-фактура" : "Нова излезна фактура"}</DialogTitle></DialogHeader>
                <form onSubmit={(e) => {
                e.preventDefault();
                if (!outForm.customerId) { toast.error("Избери клиент"); return; }
                // Збировите од ставките: ДДВ по стапката на секоја ставка
                const groups = vatGroups(outItems);
                const subtotal = Math.round(groups.reduce((s, g) => s + g.base, 0) * 100) / 100;
                const vatAmount = Math.round(groups.reduce((s, g) => s + g.vat, 0) * 100) / 100;
                const totalAmount = Math.round((subtotal + vatAmount) * 100) / 100;
                // стапка во заглавјето: единствената стапка на ставките (или највисоката кога се мешани)
                const rates = groups.map((g) => g.rate);
                const hasZero = rates.includes(0);
                // основ за 0%: избраниот, инаку извоз кога валутата е странска
                const reason = hasZero ? (outForm.vatExemptReason || (outForm.currency !== "MKD" ? "export" : "")) : "";
                const common = {
                  customerId: parseInt(outForm.customerId), issueDate: outForm.issueDate, currency: outForm.currency, language: outForm.language,
                  items: outItems,
                };
                if (editId) {
                  updateDraft.mutate({ ...common, id: editId.id, dueDate: outForm.dueDate || null, supplyDate: outForm.supplyDate || null, notes: outForm.notes || null,
                    orderId: outForm.orderId ? Number(outForm.orderId) : null, vatExemptReason: (reason || null) as any });
                  return;
                }
                createOut.mutate({
                  ...common,
                  invoiceType: fromPf ? "standard" : outForm.invoiceType,
                  dueDate: outForm.dueDate || undefined,
                  supplyDate: outForm.supplyDate || undefined,
                  notes: outForm.notes || undefined,
                  orderId: outForm.orderId ? Number(outForm.orderId) : undefined,
                  vatExemptReason: (reason || undefined) as any,
                  vatRate: String(rates.length === 1 ? rates[0] : Math.max(0, ...rates)),
                  subtotal: subtotal.toFixed(2),
                  vatAmount: vatAmount.toFixed(2),
                  totalAmount: totalAmount.toFixed(2),
                  ...(fromPf ? { proformaId: fromPf.id, quotationId: fromPf.quotationId ?? undefined } : {}),
                });
              }} className="space-y-3 min-w-0">
                  {fromPf && (
                    <div className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs">
                      Ставките се од про-фактурата <b>{fromPf.number}</b> — количините и цените може да се сменат (делумна испорака). Авансот платен по про-фактурата се одбива автоматски и се гледа на фактурата.
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Вид</Label>
                      {editId || fromPf
                        ? <div className="h-9 flex items-center rounded-md border bg-gray-50 px-3 text-sm text-gray-700">{(editId?.invoiceType ?? "standard") === "proforma" ? "Про-фактура" : editId?.invoiceType === "credit_note" ? "Книжно одобрување" : "Фактура"}</div>
                        : <Select value={outForm.invoiceType} onValueChange={(v) => setOutForm({ ...outForm, invoiceType: v as "standard" | "proforma" })}>
                            <SelectTrigger><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="standard">Фактура</SelectItem><SelectItem value="proforma">Про-фактура (за аванс / пред испорака)</SelectItem></SelectContent>
                          </Select>}
                    </div>
                    <div className="space-y-2"><Label>Клиент *</Label><Select value={outForm.customerId} disabled={!!fromPf || !!editId?.lockCustomer} onValueChange={(v) => setOutForm({ ...outForm, customerId: v, orderId: "" })}><SelectTrigger><SelectValue placeholder="Избери клиент" /></SelectTrigger><SelectContent>{customers?.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}</SelectContent></Select></div>
                  </div>
                  <p className="text-xs text-gray-500">
                    Број: {outForm.invoiceType === "proforma" || editId?.invoiceType === "proforma"
                      ? (editId ? <b>{editId.number}</b> : "следниот ПФ број — се доделува при зачувување")
                      : <>се доделува при „Издади“ — по ред, без празнини{nextInvoiceNum ? <> (следен: <b>{nextInvoiceNum}</b>)</> : null}</>}
                  </p>
                  <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-2"><Label>Датум на издавање *</Label><DateInput value={outForm.issueDate} onChange={(e) => setOutForm({ ...outForm, issueDate: e.target.value })} required /></div>
                    <div className="space-y-2"><Label>Рок за плаќање</Label><DateInput value={outForm.dueDate} onChange={(e) => setOutForm({ ...outForm, dueDate: e.target.value })} /></div>
                    <div className="space-y-2"><Label>Валута</Label>
                      <Select value={outForm.currency} onValueChange={(v) => setOutForm({ ...outForm, currency: v })} disabled={!!fromPf || !!editId?.lockCurrency}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{CURRENCIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-2 min-w-0"><Label>Нарачка</Label>
                      <Select value={outForm.orderId || "none"} disabled={!!fromPf || !outForm.customerId} onValueChange={(v) => setOutForm({ ...outForm, orderId: v === "none" ? "" : v })}>
                        <SelectTrigger><SelectValue placeholder="без нарачка" /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">— без нарачка —</SelectItem>
                          {(openOrders ?? []).filter((o: any) => String(o.customerId) === outForm.customerId && (o.status !== "cancelled" || String(o.id) === outForm.orderId))
                            .map((o: any) => <SelectItem key={o.id} value={String(o.id)}>{o.orderNumber}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2"><Label>Јазик за печат</Label>
                      <Select value={outForm.language} onValueChange={(v) => setOutForm({ ...outForm, language: v as "mk" | "en" })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent><SelectItem value="mk">Македонски</SelectItem><SelectItem value="en">English</SelectItem></SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2"><Label title="Датум на испорака/промет, ако е различен од датумот на издавање">Датум на промет</Label><DateInput value={outForm.supplyDate} onChange={(e) => setOutForm({ ...outForm, supplyDate: e.target.value })} /></div>
                  </div>
                  {/* Invoice Items - Products/Services */}
                  <div className="border rounded-lg p-3 space-y-3">
                    <Label className="font-medium">Ставки на фактура</Label>

                    {/* Add Item Form */}
                    <InvoiceItemForm
                      products={productsForInvoice}
                      services={servicesForInvoice}
                      finishedGoods={finishedGoods}
                      onAdd={(item) => {
                        setOutItems([...outItems, item]);
                      }}
                    />

                    {/* Items List */}
                    {outItems.length > 0 && (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Тип</TableHead>
                            <TableHead className="text-xs">Опис</TableHead>
                            <TableHead className="text-xs">Кол</TableHead>
                            <TableHead className="text-xs">Цена</TableHead>
                            <TableHead className="text-xs">ДДВ</TableHead>
                            <TableHead className="text-xs">Вкупно</TableHead>
                            <TableHead className="w-8"></TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {outItems.map((item, idx) => (
                            <TableRow key={idx}>
                              <TableCell className="text-xs">
                                {item.itemType === "product" ? <Badge className="bg-blue-100 text-blue-700 text-xs">Производ</Badge> :
                                 item.itemType === "service" ? <Badge className="bg-purple-100 text-purple-700 text-xs">Услуга</Badge> :
                                 <Badge className="bg-gray-100 text-gray-700 text-xs">Рачно</Badge>}
                              </TableCell>
                              <TableCell className="text-xs whitespace-normal min-w-[160px]">{item.description}</TableCell>
                              <TableCell className="text-xs whitespace-nowrap"><Input className="h-7 w-20 text-xs inline-block" type="number" step="0.001" min="0" value={item.quantity} onChange={(e) => updOutItem(idx, { quantity: e.target.value })} /> {item.unit}</TableCell>
                              <TableCell className="text-xs"><Input className="h-7 w-24 text-xs" type="number" step="0.01" value={item.unitPrice} onChange={(e) => updOutItem(idx, { unitPrice: e.target.value })} /></TableCell>
                              <TableCell className="text-xs">
                                <select aria-label="ДДВ стапка" className="h-7 rounded-md border border-input bg-background px-1 text-xs" value={String(Number(item.vatRate) || 0)}
                                  onChange={(e) => setOutItems((items) => items.map((it, i) => (i === idx ? { ...it, vatRate: e.target.value } : it)))}>
                                  {[...new Set(["18", "10", "5", "0", String(Number(item.vatRate) || 0)])].map((r) => <option key={r} value={r}>{r}%</option>)}
                                </select>
                              </TableCell>
                              <TableCell className="text-xs font-medium tabular-nums">{item.totalPrice}</TableCell>
                              <TableCell>
                                <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-red-500" onClick={() => setOutItems(outItems.filter((_, i) => i !== idx))}>
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}

                    {/* Totals */}
                    {outItems.length > 0 && (
                      <div className="border-t pt-2 space-y-1 text-sm">
                        {(() => {
                          const cl = outForm.currency === "MKD" ? "ден." : outForm.currency;
                          const gs = vatGroups(outItems);
                          const base = gs.reduce((a, g) => a + g.base, 0), vat = gs.reduce((a, g) => a + g.vat, 0);
                          return (<>
                            <div className="flex justify-between"><span className="text-gray-500">Износ без ДДВ:</span><span className="font-medium">{base.toFixed(2)} {cl}</span></div>
                            {gs.map((g) => (
                              <div key={g.rate} className="flex justify-between"><span className="text-gray-500">ДДВ {g.rate}%{gs.length > 1 ? ` (основица ${g.base.toFixed(2)})` : ""}:</span><span className="font-medium">{g.rate === 0 ? "—" : `${g.vat.toFixed(2)} ${cl}`}</span></div>
                            ))}
                            <div className="flex justify-between text-base font-bold"><span>Вкупно:</span><span>{(Math.round((base + vat) * 100) / 100).toFixed(2)} {cl}</span></div>
                          </>);
                        })()}
                      </div>
                    )}
                  </div>

                  {outItems.some((i) => (Number(i.vatRate) || 0) === 0) && (
                    <div className="space-y-1">
                      <Label>Основ за 0% ДДВ</Label>
                      <Select value={outForm.vatExemptReason || (outForm.currency !== "MKD" ? "export" : "none")} onValueChange={(v) => setOutForm({ ...outForm, vatExemptReason: v === "none" ? "" : v })}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">— избери —</SelectItem>
                          {Object.entries(EXEMPT_LBL).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <p className="text-[11px] text-gray-500">Се печати на фактурата и го одредува редот во ДДВ-04. Точниот текст да го потврди сметководителот.</p>
                    </div>
                  )}
                  <div className="space-y-2"><Label>Белешки</Label><Textarea value={outForm.notes} onChange={(e) => setOutForm({ ...outForm, notes: e.target.value })} /></div>
                  <Button type="submit" className="w-full" disabled={createOut.isPending || updateDraft.isPending || outItems.length === 0}>
                    {createOut.isPending || updateDraft.isPending ? "Зачувување..." : outItems.length === 0 ? "Додадете ставки" : editId ? "Зачувај ги промените" : outForm.invoiceType === "proforma" && !fromPf ? "Зачувај про-фактура" : "Зачувај како нацрт"}
                  </Button>
                  <p className="text-[11px] text-gray-500 text-center">
                    {(editId?.invoiceType ?? (fromPf ? "standard" : outForm.invoiceType)) === "proforma"
                      ? "Про-фактурата не се книжи — уплатата по неа е аванс."
                      : "Нацртот не е во книгите — по проверка притисни „Издади“ (тогаш добива број)."}
                  </p>
                </form>
              </DialogContent>
            </Dialog>
          )}
          {tab === "incoming" && (
            <Dialog open={incDialog} onOpenChange={(open) => {
              setIncDialog(open);
              if (!open) {
                setIncItems([]);
                setIncForm({ expenseAccount: "", supplierInvoiceNumber: "", supplierId: "", receivedDate: "", issueDate: "", dueDate: "", vatDate: "", reverseCharge: false, subtotal: "0", vatRate: "18", vatAmount: "0", totalAmount: "0", currency: "MKD", notes: "", pdfBase64: "" });
              }
            }}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Нова влезна фактура</Button></DialogTrigger>
              <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Нова влезна фактура</DialogTitle></DialogHeader>
                <form onSubmit={(e) => {
                  e.preventDefault();
                  if (incNeedsKind) { toast.error("Избери што е купено со оваа фактура"); return; }
                  const subtotal = incItems.reduce((s, i) => s + parseFloat(i.totalPrice || "0"), 0);
                  // обратно оданочување: странскиот добавувач не пресметува ДДВ — го пресметува програмата (18%)
                  const vatAmount = incForm.reverseCharge ? 0 : incItems.reduce((s, i) => s + (parseFloat(i.totalPrice || "0") * parseFloat(i.vatRate) / 100), 0);
                  createInc.mutate({
                    ...incForm,
                    supplierId: parseInt(incForm.supplierId),
                    receivedDate: incForm.receivedDate,
                    issueDate: incForm.issueDate || undefined,
                    dueDate: incForm.dueDate || undefined,
                    vatDate: incForm.vatDate || incForm.receivedDate,
                    reverseCharge: incForm.reverseCharge,
                    ...(incForm.reverseCharge ? { vatRate: "18" } : {}),
                    subtotal: subtotal.toFixed(2),
                    vatAmount: vatAmount.toFixed(2),
                    totalAmount: (subtotal + vatAmount).toFixed(2),
                    items: incItems,
                    fileUrl: incForm.pdfBase64 || undefined,
                  } as any);
                }} className="space-y-4">

                  {/* PDF Upload - Original Invoice */}
                  <div className="border-2 border-dashed border-gray-300 rounded-lg p-4 text-center hover:border-emerald-500 transition-colors cursor-pointer"
                    onClick={() => fileRef.current?.click()}>
                    <Upload className="h-6 w-6 text-gray-400 mx-auto mb-1" />
                    <p className="text-xs font-medium text-gray-600">
                      {incForm.pdfBase64 ? "PDF е прикачен ✓" : "Кликнете за прикачување на оригинална фактура (PDF)"}
                    </p>
                    <input type="file" ref={fileRef} accept=".pdf" className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = (ev) => {
                          const base64 = (ev.target?.result as string)?.split(",")[1] || "";
                          setIncForm({ ...incForm, pdfBase64: base64 });
                        };
                        reader.readAsDataURL(file);
                      }} />
                  </div>

                  {/* Quick Supplier Selection */}
                  <div className="space-y-2">
                    <Label className="text-xs text-gray-500">Најчести добавувачи:</Label>
                    <div className="flex flex-wrap gap-2">
                      {suppliers?.slice(0, 8).map((s: any) => (
                        <Button key={s.id} type="button" size="sm" variant={incForm.supplierId === s.id.toString() ? "default" : "outline"}
                          className="text-xs h-7"
                          onClick={() => setIncForm({ ...incForm, supplierId: s.id.toString() })}>
                          <Building2 className="h-3 w-3 mr-1" />{s.name}
                        </Button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1"><Label>Број од добавувач *</Label><Input value={incForm.supplierInvoiceNumber} onChange={(e) => setIncForm({ ...incForm, supplierInvoiceNumber: e.target.value })} required placeholder="на пр. 1-A-4840" /></div>
                    <div className="space-y-1"><Label>Добавувач *</Label><Select value={incForm.supplierId} onValueChange={(v) => setIncForm({ ...incForm, supplierId: v })}><SelectTrigger className="w-full"><SelectValue placeholder="Избери добавувач" /></SelectTrigger><SelectContent>{suppliers?.map((s: any) => <SelectItem key={s.id} value={s.id.toString()}>{s.name}</SelectItem>)}</SelectContent></Select></div>
                  </div>
                  <IncomingAccountPicker supplierId={incForm.supplierId ? Number(incForm.supplierId) : undefined} text={[incForm.notes, ...incItems.map((i: any) => i.description)].join(" ")}
                    value={incForm.expenseAccount} onChange={(v) => setIncForm(f => ({ ...f, expenseAccount: v }))} onNeedsAnswer={setIncNeedsKind} />
                  <div className="grid grid-cols-3 gap-3">
                    <div className="space-y-1"><Label>Датум на прием *</Label><DateInput value={incForm.receivedDate} onChange={(e) => setIncForm({ ...incForm, receivedDate: e.target.value })} required /></div>
                    <div className="space-y-1"><Label>Датум на фактура</Label><DateInput value={incForm.issueDate} onChange={(e) => setIncForm({ ...incForm, issueDate: e.target.value })} /></div>
                    <div className="space-y-1"><Label>Рок на плаќање</Label><DateInput value={incForm.dueDate} onChange={(e) => setIncForm({ ...incForm, dueDate: e.target.value })} /></div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border bg-gray-50/60 p-3">
                    <div className="space-y-1">
                      <Label>ДДВ период</Label>
                      <DateInput value={incForm.vatDate || incForm.receivedDate} onChange={(e) => setIncForm({ ...incForm, vatDate: e.target.value })} />
                      <p className="text-[11px] text-gray-500">Во кој месец влегува во ДДВ пријавата. По правило — кога е примена.</p>
                    </div>
                    <label className="flex items-start gap-2 text-sm cursor-pointer">
                      <input type="checkbox" className="mt-1 h-4 w-4 accent-primary" checked={incForm.reverseCharge} onChange={(e) => setIncForm({ ...incForm, reverseCharge: e.target.checked })} />
                      <span><b>Услуга од странски добавувач</b> (обратно оданочување)
                        <span className="block text-[11px] text-gray-500">Добавувачот не пресметал ДДВ — програмата пресметува 18% и го книжи и како излезен и како претходен ДДВ. Не важи за увоз на стока (ДДВ се плаќа на царина).</span></span>
                    </label>
                  </div>

                  {/* Invoice Items */}
                  <div className="border rounded-lg p-3 space-y-2">
                    <Label className="font-medium text-sm">Ставки</Label>
                    <div className="grid grid-cols-5 gap-2">
                      <Input className="col-span-2 text-xs" placeholder="Опис на артикл" value={incItemForm.description} onChange={e => setIncItemForm({ ...incItemForm, description: e.target.value })} />
                      <Input className="text-xs" type="number" placeholder="Кол" value={incItemForm.quantity} onChange={e => setIncItemForm({ ...incItemForm, quantity: e.target.value })} />
                      <Input className="text-xs" placeholder="Цена" value={incItemForm.unitPrice} onChange={e => setIncItemForm({ ...incItemForm, unitPrice: e.target.value })} />
                      <Button type="button" size="sm" variant="outline" onClick={() => {
                        if (!incItemForm.description || !incItemForm.unitPrice) return;
                        const qty = parseFloat(incItemForm.quantity || "0");
                        const price = parseFloat(incItemForm.unitPrice || "0");
                        setIncItems([...incItems, {
                          description: incItemForm.description,
                          quantity: incItemForm.quantity,
                          unit: incItemForm.quantity.includes(".") && parseFloat(incItemForm.quantity) > 10 ? "кг" : "ком",
                          unitPrice: incItemForm.unitPrice,
                          totalPrice: (qty * price).toFixed(2),
                          vatRate: incItemForm.vatRate,
                          notes: "",
                        }]);
                        setIncItemForm({ description: "", quantity: "1", unit: "кг", unitPrice: "", vatRate: "18" });
                      }}>Додади</Button>
                    </div>
                    {incItems.length > 0 && (
                      <Table>
                        <TableHeader><TableRow><TableHead className="text-xs">Артикл</TableHead><TableHead className="text-xs">Кол</TableHead><TableHead className="text-xs">Цена</TableHead><TableHead className="text-xs">Вкупно</TableHead><TableHead className="w-8"></TableHead></TableRow></TableHeader>
                        <TableBody>
                          {incItems.map((it, idx) => (
                            <TableRow key={idx}>
                              <TableCell className="text-xs">{it.description}</TableCell>
                              <TableCell className="text-xs">{it.quantity} {it.unit}</TableCell>
                              <TableCell className="text-xs">{it.unitPrice}</TableCell>
                              <TableCell className="text-xs font-medium">{it.totalPrice}</TableCell>
                              <TableCell><Button size="sm" variant="ghost" className="h-5 w-5 p-0 text-red-500" onClick={() => setIncItems(incItems.filter((_, i) => i !== idx))}><Trash2 className="h-3 w-3" /></Button></TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </div>

                  {/* Totals */}
                  {incItems.length > 0 && (
                    <div className="bg-gray-50 p-3 rounded-lg space-y-1 text-sm">
                      <div className="flex justify-between"><span className="text-gray-500">Износ без ДДВ:</span><span className="font-medium">{incItems.reduce((s, i) => s + parseFloat(i.totalPrice || "0"), 0).toFixed(2)} ден.</span></div>
                      <div className="flex justify-between"><span className="text-gray-500">ДДВ (18%):</span><span className="font-medium">{incItems.reduce((s, i) => s + (parseFloat(i.totalPrice || "0") * 0.18), 0).toFixed(2)} ден.</span></div>
                      <div className="flex justify-between text-base font-bold"><span>Вкупно за наплата:</span><span>{incItems.reduce((s, i) => s + (parseFloat(i.totalPrice || "0") * 1.18), 0).toFixed(2)} ден.</span></div>
                    </div>
                  )}

                  <div className="space-y-1"><Label>Белешки</Label><Textarea value={incForm.notes} onChange={(e) => setIncForm({ ...incForm, notes: e.target.value })} /></div>
                  <Button type="submit" className="w-full" disabled={createInc.isPending || !incForm.supplierId}>{createInc.isPending ? "Зачувување..." : "Зачувај влезна фактура"}</Button>
                </form>
              </DialogContent>
            </Dialog>
          )}
          {tab === "receipts" && (
            <Dialog open={recDialog} onOpenChange={setRecDialog}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Нова приемница</Button></DialogTrigger>
              <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Нова приемница</DialogTitle></DialogHeader>
                <form onSubmit={(e) => { e.preventDefault(); createRec.mutate({ ...recForm, supplierId: recForm.supplierId ? parseInt(recForm.supplierId) : undefined, receiptDate: recForm.receiptDate } as any); }} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Број *</Label><Input value={recForm.receiptNumber} onChange={(e) => setRecForm({ ...recForm, receiptNumber: e.target.value })} required /></div>
                    <div className="space-y-2"><Label>Добавувач</Label><Select value={recForm.supplierId} onValueChange={(v) => setRecForm({ ...recForm, supplierId: v })}><SelectTrigger><SelectValue placeholder="Избери" /></SelectTrigger><SelectContent>{suppliers?.map((s: any) => <SelectItem key={s.id} value={s.id.toString()}>{s.name}</SelectItem>)}</SelectContent></Select></div>
                  </div>
                  <div className="space-y-2"><Label>Датум *</Label><DateInput value={recForm.receiptDate} onChange={(e) => setRecForm({ ...recForm, receiptDate: e.target.value })} required /></div>
                  <Button type="submit" className="w-full" disabled={createRec.isPending}>{createRec.isPending ? "Зачувување..." : "Креирај приемница"}</Button>
                </form>
              </DialogContent>
            </Dialog>
          )}
          {tab === "delivery" && (
            <Dialog open={dnDialog} onOpenChange={setDnDialog}>
              <DialogTrigger asChild><Button><Plus className="h-4 w-4 mr-2" />Нова испратница</Button></DialogTrigger>
              <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Нова испратница</DialogTitle></DialogHeader>
                <form onSubmit={(e) => { e.preventDefault(); createDN.mutate({ ...dnForm, customerId: parseInt(dnForm.customerId), orderId: dnForm.orderId ? parseInt(dnForm.orderId) : undefined, issueDate: dnForm.issueDate, deliveryDate: dnForm.deliveryDate || undefined, items: dnItems.map(it => ({ description: it.description, quantity: it.quantity, unit: it.unit, productId: it.productId, materialId: it.materialId, orderItemId: (it as any).orderItemId, itemType: it.itemType, weightKg: ((it.weightPerUnit ?? 0) * (Number(it.quantity) || 0)).toFixed(3) })) } as any); }} className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Број *</Label><Input value={dnForm.dnNumber} onChange={(e) => setDnForm({ ...dnForm, dnNumber: e.target.value })} required /></div>
                    <div className="space-y-2"><Label>Клиент *</Label><Select value={dnForm.customerId} onValueChange={(v) => setDnForm({ ...dnForm, customerId: v })}><SelectTrigger className="w-full"><SelectValue placeholder="Избери клиент" /></SelectTrigger><SelectContent>{customers?.map((c: any) => <SelectItem key={c.id} value={c.id.toString()}>{c.name}</SelectItem>)}</SelectContent></Select></div>
                  </div>
                  <div className="space-y-2">
                    <Label>Нарачка (може и делумна испорака)</Label>
                    <Select value={dnForm.orderId || "__none"} onValueChange={(v) => setDnForm({ ...dnForm, orderId: v === "__none" ? "" : v })}>
                      <SelectTrigger className="w-full"><SelectValue placeholder="Опционално — пополни остаток" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">— без нарачка —</SelectItem>
                        {(openOrders ?? []).filter((o: any) => o.status !== "cancelled" && o.status !== "delivered").map((o: any) => (
                          <SelectItem key={o.id} value={String(o.id)}>{o.orderNumber} · {ORDER_STATUS_MK[o.status] ?? o.status}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {openOrderDetail?.backorderItems?.length ? (
                      <p className="text-xs text-muted-foreground">Остаток за испорака: {openOrderDetail.backorderItems.length} ставки. За делумна испорака намалете ја количината — неиспорачаното останува за следна испратница.</p>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2"><Label>Датум на издавање *</Label><DateInput value={dnForm.issueDate} onChange={(e) => setDnForm({ ...dnForm, issueDate: e.target.value })} required /></div>
                    <div className="space-y-2"><Label>Датум на испорака</Label><DateInput value={dnForm.deliveryDate} onChange={(e) => setDnForm({ ...dnForm, deliveryDate: e.target.value })} /></div>
                  </div>
                  <div className="border rounded-lg p-3 space-y-2 bg-gray-50">
                    <p className="text-xs font-semibold">Ставки за испорака</p>
                    <div className="grid grid-cols-2 gap-2">
                      <MaterialPicker tile={{ icon: "🔩", label: "Материјал од магацин" }} title="Избери материјал" materials={materialsData as any} value={null}
                        onSelect={(mm: any) => setDnItems([...dnItems, { description: mm.name, quantity: "1", unit: mm.unit ?? "pcs", materialId: mm.id, weightPerUnit: Number(mm.weightPerUnit ?? 0) || 0, itemType: "material" }])} />
                      <MaterialPicker tile={{ icon: "📦", label: "Готов производ" }} title="Избери готов производ" value={null}
                        materials={fgAggregated as any}
                        onSelect={(f: any) => setDnItems([...dnItems, { description: f.cleanName ?? f.name, quantity: "1", unit: f.unit ?? "ком", productId: f.id, itemType: "product" }])} />
                    </div>
                    {dnItems.map((it, i) => (
                      <div key={i} className="grid grid-cols-[1fr_3rem_2rem] sm:grid-cols-[1fr_5rem_3rem_2rem] gap-2 items-center bg-white border rounded px-2 py-1">
                        <span className="col-span-3 text-xs truncate sm:col-span-1">{it.description}</span>
                        <Input className="h-7 text-xs" type="number" step="0.001" value={it.quantity} onChange={e => setDnItems(dnItems.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} />
                        <span className="text-xs text-gray-500">
                          {matUnits[it.unit] ?? it.unit}
                          {(it.weightPerUnit ?? 0) > 0 && (
                            <span className="block text-[10px] text-primary leading-none">
                              {((it.weightPerUnit ?? 0) * (Number(it.quantity) || 0)).toFixed(1)} кг
                            </span>
                          )}
                        </span>
                        <Button type="button" size="sm" variant="ghost" className="h-6 w-6 p-0 text-red-500" onClick={() => setDnItems(dnItems.filter((_, j) => j !== i))}>×</Button>
                      </div>
                    ))}
                    {dnItems.some(it => (it.weightPerUnit ?? 0) > 0) && (
                      <div className="flex justify-between text-xs font-semibold border-t pt-2 mt-1">
                        <span>Вкупна тежина</span>
                        <span className="text-primary">
                          {dnItems.reduce((a, it) => a + (it.weightPerUnit ?? 0) * (Number(it.quantity) || 0), 0).toFixed(2)} кг
                        </span>
                      </div>
                    )}
                  </div>
                  <Button type="submit" className="w-full" disabled={createDN.isPending}>{createDN.isPending ? "Зачувување..." : "Креирај испратница"}</Button>
                </form>
              </DialogContent>
            </Dialog>
          )}
          {!embedTab && (
          <Dialog open={reportDialog} onOpenChange={setReportDialog}>
            <Button variant="outline" asChild><a href="/izvestai"><BarChart3 className="h-4 w-4 mr-2" />Сите извештаи</a></Button>
            <DialogTrigger asChild><Button variant="outline"><Calculator className="h-4 w-4 mr-2" />Извештај за сметководител</Button></DialogTrigger>
            <DialogContent className="sm:max-w-5xl max-h-[92vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Извештај за сметководител</DialogTitle></DialogHeader>
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2"><Label>Од датум</Label><DateInput value={reportPeriod.startDate} onChange={(e) => { setReportPeriod({ ...reportPeriod, startDate: e.target.value }); setReportData(null); }} /></div>
                  <div className="space-y-2"><Label>До датум</Label><DateInput value={reportPeriod.endDate} onChange={(e) => { setReportPeriod({ ...reportPeriod, endDate: e.target.value }); setReportData(null); }} /></div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {([["month", "Овој месец"], ["prev", "Претходен месец"], ["year", "Оваа година"]] as const).map(([k, l]) => (
                    <Button key={k} type="button" size="sm" variant="ghost" className="h-8" onClick={() => { setReportPeriod(periodPreset(k)); setReportData(null); }}>{l}</Button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="default"
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700"
                    disabled={!reportPeriod.startDate || !reportPeriod.endDate || reportLoading}
                    onClick={handleGenerateReport}
                  >
                    {reportLoading ? "Се генерира..." : <><Calculator className="h-4 w-4 mr-2" />Генерирај извештај</>}
                  </Button>

                </div>
                {reportData && <AccountantPackActions report={reportData} from={reportPeriod.startDate} to={reportPeriod.endDate} />}
                {reportError && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 space-y-2">
                    <p className="text-sm font-medium text-red-800">Извештајот не е генериран</p>
                    <p className="text-xs text-red-700 font-mono break-words whitespace-pre-wrap">{reportError}</p>
                    {/does not exist|column|relation/i.test(reportError) && (
                      <p className="text-xs text-gray-600">
                        Базата нема некоја колона или табела што апликацијата ја очекува. Отвори
                        <span className="font-mono mx-1">/api/init-db</span>
                        еднаш, па пробај повторно.
                      </p>
                    )}
                  </div>
                )}


                {reportData && (() => {
                  const wo = reportData.workOrders ?? [];
                  const req = reportData.requisitions ?? [];
                  const woCost = wo.reduce((a: number, w: any) => a + (parseFloat(String(w.costAmount ?? "0")) || 0), 0);
                  const mkd = (n: any) => Number(n ?? 0).toLocaleString("mk-MK");
                  const dt = (d: any) => d ? formatDate(d) : "";

                  const Section = ({ title, count, total, headers, rows, color }: any) => (
                    <div className="border rounded-lg overflow-hidden">
                      <div className={`flex items-center justify-between px-4 py-2.5 ${color}`}>
                        <div>
                          <span className="font-semibold text-gray-800">{title}</span>
                          <span className="text-sm text-gray-500 ml-2">{count} · {mkd(total)} ден.</span>
                        </div>
                      </div>
                      <div className="max-h-52 overflow-y-auto">
                        <Table>
                          <TableHeader><TableRow>{headers.map((h: string) => <TableHead key={h} className="text-xs">{h}</TableHead>)}</TableRow></TableHeader>
                          <TableBody>
                            {rows}
                            {count === 0 && <TableRow><TableCell colSpan={headers.length} className="text-center text-sm text-gray-400 py-6">Нема записи во периодот</TableCell></TableRow>}
                          </TableBody>
                        </Table>
                      </div>
                    </div>
                  );

                  return (
                    <div className="space-y-4">
                      {/* KPI grid */}
                      <div className="grid grid-cols-3 gap-3">
                        <Card className="bg-blue-50"><CardContent className="p-3"><p className="text-xs text-gray-600">Излезни фактури</p><p className="text-lg font-bold text-blue-700">{reportData.outgoing.count} · {mkd(reportData.outgoing.total)}</p></CardContent></Card>
                        <Card className="bg-emerald-50"><CardContent className="p-3"><p className="text-xs text-gray-600">Влезни фактури</p><p className="text-lg font-bold text-emerald-700">{reportData.incoming.count} · {mkd(reportData.incoming.total)}</p></CardContent></Card>
                        <Card className="bg-indigo-50"><CardContent className="p-3"><p className="text-xs text-gray-600">Работни налози</p><p className="text-lg font-bold text-indigo-700">{wo.length} · {mkd(woCost)}</p></CardContent></Card>
                        <Card className="bg-primary/10"><CardContent className="p-3"><p className="text-xs text-gray-600">ДДВ излез</p><p className="text-lg font-bold text-primary">{mkd(reportData.outgoing.totalVat)}</p></CardContent></Card>
                        <Card className="bg-purple-50"><CardContent className="p-3"><p className="text-xs text-gray-600">ДДВ влез</p><p className="text-lg font-bold text-purple-700">{mkd(reportData.incoming.totalVat)}</p></CardContent></Card>
                        <Card className="bg-orange-50"><CardContent className="p-3"><p className="text-xs text-gray-600">Требовања</p><p className="text-lg font-bold text-orange-700">{req.length} · {mkd(reportData.totalRequisitionCost)}</p></CardContent></Card>
                      </div>
                      <div className="bg-gray-100 p-3 rounded-lg text-center">
                        {(() => { const b = Number(reportData.vatRecapitulation.vatBalance); return (<>
                          <span className="text-gray-600">{b > 0 ? "ДДВ за плаќање" : b < 0 ? "ДДВ за поврат" : "ДДВ салдо"}: </span>
                          <span className="font-bold text-lg">{mkd(Math.abs(b))} ден.</span>
                          <span className="text-xs text-gray-500 ml-2">(излезен {mkd(reportData.vatRecapitulation.outgoingVat)} − влезен {mkd(reportData.vatRecapitulation.incomingVat)})</span>
                        </>); })()}
                      </div>

                      {/* Излезни фактури */}
                      <Section title="Излезни фактури" count={reportData.outgoing.count} total={reportData.outgoing.total} color="bg-blue-50/60"
                        headers={["Број", "Клиент", "Датум", "Основица (ден)", "ДДВ (ден)", "Вкупно (ден)"]}
                        rows={reportData.outgoing.items.map((i: any) => (
                          <TableRow key={i.id}><TableCell className="font-mono text-xs">{i.invoiceNumber}</TableCell><TableCell className="text-sm">{i.customerName ?? ""}</TableCell><TableCell className="text-sm">{dt(i.issueDate)}</TableCell><TableCell className="text-sm text-right">{mkd(i.baseMkd)}</TableCell><TableCell className="text-sm text-right">{mkd(i.vatMkd)}</TableCell><TableCell className="text-sm text-right font-medium">{mkd(i.totalMkd)}</TableCell></TableRow>
                        ))}
                      />

                      {/* Влезни фактури */}
                      <Section title="Влезни фактури" count={reportData.incoming.count} total={reportData.incoming.total} color="bg-emerald-50/60"
                        headers={["Број", "Добавувач", "Датум", "Основица (ден)", "ДДВ (ден)", "Вкупно (ден)"]}
                        rows={reportData.incoming.items.map((i: any) => (
                          <TableRow key={i.id}><TableCell className="font-mono text-xs">{i.supplierInvoiceNumber}</TableCell><TableCell className="text-sm">{i.supplierName ?? ""}</TableCell><TableCell className="text-sm">{dt(i.issueDate ?? i.receivedDate)}</TableCell><TableCell className="text-sm text-right">{mkd(i.baseMkd)}</TableCell><TableCell className="text-sm text-right">{mkd(i.vatMkd)}</TableCell><TableCell className="text-sm text-right font-medium">{mkd(i.totalMkd)}</TableCell></TableRow>
                        ))}
                      />

                      {/* Работни налози */}
                      <Section title="Работни налози" count={wo.length} total={woCost} color="bg-indigo-50/60"
                        headers={["Број", "Датум", "Опис", "Статус", "Трошок"]}
                        rows={wo.map((w: any) => (
                          <TableRow key={w.id}><TableCell className="font-mono text-xs">{w.woNumber}</TableCell><TableCell className="text-sm">{dt(w.createdAt)}</TableCell><TableCell className="text-sm">{w.description ?? ""}</TableCell><TableCell className="text-sm">{w.status ?? ""}</TableCell><TableCell className="text-sm text-right font-medium">{mkd(w.costAmount)}</TableCell></TableRow>
                        ))}
                      />

                      {/* Требовања */}
                      <Section title="Требовања (потрошен материјал)" count={req.length} total={reportData.totalRequisitionCost} color="bg-orange-50/60"
                        headers={["Раб. налог", "Материјал", "Количина", "Цена", "Вкупно"]}
                        rows={req.map((r: any, n: number) => (
                          <TableRow key={n}><TableCell className="font-mono text-xs">{r.workOrderNumber}</TableCell><TableCell className="text-sm">{r.materialName}</TableCell><TableCell className="text-sm text-right">{r.quantity} {r.unit}</TableCell><TableCell className="text-sm text-right">{mkd(r.unitCost)}</TableCell><TableCell className="text-sm text-right font-medium">{mkd(r.totalCost)}</TableCell></TableRow>
                        ))}
                      />
                    </div>
                  );
                })()}
              </div>
            </DialogContent>
          </Dialog>
          )}
        </div>
      </div>

      {/* Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <Input placeholder="Пребарувај..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
      </div>

      {/* Tabs */}
      {!embedTab && (<>
      <div className="flex flex-wrap gap-1 border-b border-gray-200">
        {(section === "purchase" ? [
          { key: "incoming", label: "Влезни фактури", icon: ArrowDownLeft },
          { key: "parsed", label: "Од PDF", icon: FileUp },
          { key: "email", label: "Од е-пошта", icon: Upload },
        ] : [
          { key: "outgoing", label: "Излезни фактури", icon: ArrowUpRight },
          { key: "delivery", label: "Испратници", icon: Truck },
          { key: "returns", label: "Поврати", icon: RotateCcw },
          { key: "einvoice", label: "УЈП е-фактури", icon: FileText },
        ]).map(t => {
          const Icon = t.icon;
          return (
            <button key={t.key} onClick={() => setTab(t.key)} className={`flex items-center gap-1 px-4 py-2 text-sm font-medium border-b-2 transition-colors ${tab === t.key ? "border-primary text-primary" : "border-transparent text-gray-500 hover:text-gray-700"}`}>
              <Icon className="h-4 w-4" />{t.label}
            </button>
          );
        })}
      </div>
      </>)}

      {/* ===== OUTGOING INVOICES ===== */}
      {tab === "outgoing" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Број</TableHead><TableHead>Клиент</TableHead><TableHead>Статус</TableHead>
                  <TableHead>Тип</TableHead><TableHead>Износ</TableHead><TableHead>ДДВ</TableHead><TableHead>Датум</TableHead><TableHead>Акции</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!outgoing?.length ? <TableRow><TableCell colSpan={8} className="text-center py-8 text-gray-400">Нема фактури</TableCell></TableRow> :
                  outgoing.map((inv: any) => (
                    <TableRow key={inv.id}>
                      <TableCell className={`font-mono text-sm font-medium ${isDraftNo(inv.invoiceNumber) ? "text-gray-400 italic" : ""}`} title={isDraftNo(inv.invoiceNumber) ? "Нацрт — бројот се доделува при издавање" : undefined}>{inv.invoiceNumber}</TableCell>
                      <TableCell className="max-w-[260px] truncate" title={[inv.customerName, inv.customerCompany].filter(Boolean).join(" · ")}>{inv.customerCompany || inv.customerName}</TableCell>
                      <TableCell><Badge className={invStatus[inv.status]?.cls}>{invStatus[inv.status]?.label}</Badge></TableCell>
                      <TableCell>{inv.invoiceType === "standard" ? "Фактура" : inv.invoiceType === "proforma" ? "Про-фактура" : "Книжно одобрување"}</TableCell>
                      <TableCell className="font-medium tabular-nums whitespace-nowrap">{Number(inv.totalAmount).toLocaleString("mk-MK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {inv.currency === "MKD" ? "ден." : inv.currency}</TableCell>
                      <TableCell className="tabular-nums">{Number(inv.vatAmount).toLocaleString("mk-MK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</TableCell>
                      <TableCell className="text-gray-500">{formatDate(inv.issueDate)}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        <div className="flex gap-1">
                          <Button size="sm" variant="outline" onClick={() => { setSelId(inv.id); setDetailType("out"); setDetailOpen(true); }}><Eye className="h-3.5 w-3.5" /></Button>
                          {inv.invoiceType === "proforma" && (inv.madeInvoice
                            ? <Button size="sm" variant="ghost" className="text-emerald-700 px-2" title="Фактурата за оваа про-фактура" onClick={() => { setSelId(inv.madeInvoice.id); setDetailType("out"); setDetailOpen(true); }}><ArrowRight className="h-3.5 w-3.5 mr-1" />{inv.madeInvoice.number}</Button>
                            : <Button size="sm" variant="outline" className="text-primary border-primary/40" title="Направи фактура од оваа про-фактура" onClick={() => startFromProforma(inv.id)}><ReceiptText className="h-3.5 w-3.5 mr-1" />Фактура</Button>)}
                          {inv.status === "draft" && inv.invoiceType !== "proforma" && (
                            <Button size="sm" variant="outline" className="text-blue-700 border-blue-300" title="Издади ја — влегува во главната книга, ДДВ и наплатата" onClick={() => openIssue(inv)}><Stamp className="h-3.5 w-3.5 mr-1" />Издади</Button>
                          )}
                          <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) delOut.mutate({ id: inv.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
              <ListLimitNote count={outgoing?.length} />
          </CardContent>
        </Card>
      )}

      {/* ===== INCOMING INVOICES ===== */}
      {tab === "incoming" && <IncomingAccountReview />}
      {tab === "incoming" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Број</TableHead><TableHead>Добавувач</TableHead><TableHead>Статус</TableHead>
                  <TableHead>Износ</TableHead><TableHead>PDF</TableHead><TableHead>Прием</TableHead><TableHead>Акции</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!incoming?.length ? <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-400">Нема влезни фактури</TableCell></TableRow> :
                  incoming.map((inv: any) => (
                    <TableRow key={inv.id}>
                      <TableCell className="font-mono text-sm font-medium">{inv.supplierInvoiceNumber}</TableCell>
                      <TableCell>{inv.supplierName}</TableCell>
                      <TableCell><Badge className={incStatus[inv.status]?.cls}>{incStatus[inv.status]?.label}</Badge></TableCell>
                      <TableCell className="font-medium">{inv.totalAmount} {inv.currency}</TableCell>
                      <TableCell>
                        {inv.hasFile ? (
                          <Button size="sm" variant="outline" className="text-emerald-600 h-7 text-xs" onClick={() => openStoredFile(utils.accounting.documentFile.fetch, "incoming_invoice", inv.id).catch((e) => toast.error(e.message))}>
                            <FileText className="h-3 w-3 mr-1" /> Оригинал
                          </Button>
                        ) : (
                          <span className="text-gray-400 text-xs">-</span>
                        )}
                      </TableCell>
                      <TableCell className="text-gray-500">{formatDate(inv.receivedDate)}</TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button size="sm" variant="outline" onClick={() => { setSelId(inv.id); setDetailType("inc"); setDetailOpen(true); }}><Eye className="h-3.5 w-3.5" /></Button>
                          <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) delInc.mutate({ id: inv.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ===== RECEIPTS ===== */}
      {tab === "receipts" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Број</TableHead><TableHead>Добавувач</TableHead><TableHead>Статус</TableHead><TableHead>Датум</TableHead><TableHead>Износ</TableHead><TableHead>Акции</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {!receiptsData?.length ? <TableRow><TableCell colSpan={6} className="text-center py-8 text-gray-400">Нема приемници</TableCell></TableRow> :
                  receiptsData.map((r: any) => (
                    <TableRow key={r.id}>
                      <TableCell className="font-mono text-sm font-medium">{r.receiptNumber}</TableCell>
                      <TableCell>{r.supplierName || "-"}</TableCell>
                      <TableCell><Badge className={recStatus[r.status]?.cls}>{recStatus[r.status]?.label}</Badge></TableCell>
                      <TableCell className="text-gray-500">{formatDate(r.receiptDate)}</TableCell>
                      <TableCell className="font-medium">{r.totalAmount} ден.</TableCell>
                      <TableCell><Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) delRec.mutate({ id: r.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button></TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ===== DELIVERY NOTES ===== */}
      {tab === "delivery" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow><TableHead>Број</TableHead><TableHead>Клиент</TableHead><TableHead>Статус</TableHead><TableHead>Датум</TableHead><TableHead>Ставки</TableHead><TableHead>Акции</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {!dnData?.length ? <TableRow><TableCell colSpan={6} className="text-center py-8 text-gray-400">Нема испратници</TableCell></TableRow> :
                  dnData.map((dn: any) => (
                    <TableRow key={dn.id}>
                      <TableCell className="font-mono text-sm font-medium">{dn.dnNumber}</TableCell>
                      <TableCell>{dn.customerName} {dn.customerCompany ? `(${dn.customerCompany})` : ""}</TableCell>
                      <TableCell><Badge className={dnStatus[dn.status]?.cls}>{dnStatus[dn.status]?.label}</Badge></TableCell>
                      <TableCell className="text-gray-500">{formatDate(dn.issueDate)}</TableCell>
                      <TableCell>{dn.totalItems}</TableCell>
                      <TableCell><div className="flex gap-1">
                        {dn.invoice
                          ? <Button size="sm" variant="ghost" className="text-emerald-700 px-2" title={dn.invoice.wholeOrder ? "Нарачката е фактурирана во целост" : "Фактурата по оваа испратница"}
                              onClick={() => { if (embedTab) navigate(`/smetkovodstvo?open=${dn.invoice.id}`); else { setSelId(dn.invoice.id); setDetailType("out"); setDetailOpen(true); } }}>
                              <ArrowRight className="h-3.5 w-3.5 mr-1" />{isDraftNo(dn.invoice.number) ? "нацрт фактура" : dn.invoice.number}</Button>
                          : dn.status !== "cancelled" && <Button size="sm" variant="outline" className="text-primary border-primary/40" disabled={dnToInvoice.isPending} title="Фактура за испорачаното со оваа испратница (делумно фактурирање)"
                              onClick={() => dnToInvoice.mutate({ deliveryNoteId: dn.id })}><ReceiptText className="h-3.5 w-3.5 mr-1" />Фактура</Button>}
                        <Button size="sm" variant="outline" onClick={async () => { const full = await utils.accounting.deliveryNoteById.fetch({ id: dn.id }); printDeliveryNote(full, companySettings); }}><Download className="h-3.5 w-3.5 mr-1" />Печати</Button><Button size="sm" variant="outline" title="Вградени материјали / атести" onClick={async () => { const full = await utils.accounting.deliveryNoteById.fetch({ id: dn.id }); setCertDn(full); }}><ShieldCheck className="h-3.5 w-3.5" /></Button>{dn.status !== "cancelled" && !dn.invoice && <Button size="sm" variant="ghost" className="text-gray-600 px-2" title="Откажи: робата се враќа на залиха, испорачаното се враќа на нарачката (бројот останува)" disabled={cancelDN.isPending}
                          onClick={() => { if (confirm(`Да се откаже испратницата ${dn.dnNumber}?\nГотовите производи и материјалот се враќаат на залиха, а испорачаното се враќа на нарачката. Бројот останува.`)) cancelDN.mutate({ id: dn.id }); }}>Откажи</Button>}
                        <Button size="sm" variant="ghost" className="text-red-500" title="Избриши (само администратор)" onClick={() => { if (confirm(`Да се избрише испратницата ${dn.dnNumber}?${dn.status !== "cancelled" ? "\nРобата се враќа на залиха, а испорачаното на нарачката." : ""}`)) delDN.mutate({ id: dn.id }); }}><Trash2 className="h-3.5 w-3.5" /></Button></div></TableCell>
                    </TableRow>
                  ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* ===== UJP E-INVOICES ===== */}
      {tab === "bank" && (
        <Card><CardContent className="py-10 text-center space-y-3">
          <p className="text-gray-600">Банката е преместена во <b>Финансии</b>, заедно со благајната, ДДВ и главната книга.</p>
          <Button onClick={() => navigate("/finansii?tab=bank")}>Отвори Финансии → Банка</Button>
        </CardContent></Card>
      )}

      {tab === "returns" && <SalesReturnsTab />}
      {tab === "einvoice" && <UJPEFakturaTab />}

      {/* ===== EMAIL INVOICES ===== */}
      {tab === "email" && <EmailInvoicesTab />}

      {/* ===== PDF PARSING ===== */}
      {tab === "parsed" && (
        <div className="space-y-6">
          <Card>
            <CardContent className="p-6">
              <h3 className="text-lg font-semibold mb-4">Вчитај фактура од PDF</h3>
              <p className="text-sm text-gray-600 mb-4">Вчитајте PDF фактура за автоматско препознавање на податоците (број на фактура, износ, добавувач).</p>
              <div className="flex gap-3">
                <input type="file" ref={fileRef} accept=".pdf" className="hidden" onChange={handleFileUpload} />
                <Button onClick={() => fileRef.current?.click()}>
                  <FileUp className="h-4 w-4 mr-2" />Избери PDF
                </Button>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow><TableHead>Фајл</TableHead><TableHead>Добавувач</TableHead><TableHead>Број</TableHead><TableHead className="text-right">Износ</TableHead><TableHead>Датум</TableHead><TableHead>Статус</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {!parsedData?.length ? <TableRow><TableCell colSpan={6} className="text-center py-8 text-gray-400">Нема прочитани фактури</TableCell></TableRow> :
                    parsedData.map((p: any) => (
                      <TableRow key={p.id}>
                        <TableCell className="max-w-[220px] truncate text-xs">{p.originalFileName}</TableCell>
                        <TableCell>
                          <div className="text-sm">{p.supplierName || <span className="text-gray-300">не е препознаен</span>}</div>
                          {(p as any).supplierTaxId && (
                            <div className="text-[11px] text-gray-400 font-mono">
                              ЕДБ {(p as any).supplierTaxId}
                              {!(p as any).matchedSupplierId && <span className="text-primary"> · нема во системот</span>}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="font-mono text-sm">{p.invoiceNumber || <span className="text-gray-300">—</span>}</TableCell>
                        <TableCell className="text-right">
                          <div className="font-medium">{p.totalAmount ? Number(p.totalAmount).toLocaleString("mk-MK", { minimumFractionDigits: 2 }) : "—"}</div>
                          {(p as any).baseAmount && (
                            <div className="text-[11px] text-gray-400">
                              основа {Number((p as any).baseAmount).toLocaleString("mk-MK")}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-gray-500 text-sm">
                          {formatDate(p.issueDate)}
                          {(p as any).dueDate && (
                            <div className="text-[11px] text-gray-400">
                              рок {formatDate((p as any).dueDate)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge className={
                            p.status === "imported" ? "bg-emerald-100 text-emerald-700"
                              : p.status === "verified" ? "bg-blue-100 text-blue-700"
                              : p.status === "needs_review" ? "bg-warning/15 text-foreground/80"
                              : "bg-gray-100 text-gray-700"}>
                            {p.status === "imported" ? "Импортирана"
                              : p.status === "verified" ? "Верифицирана"
                              : p.status === "needs_review" ? "За проверка"
                              : "Прочитана"}
                          </Badge>
                          {typeof (p as any).confidence === "number" && (
                            <div className={`text-[11px] mt-0.5 ${(p as any).confidence >= 80 ? "text-emerald-600" : (p as any).confidence >= 60 ? "text-gray-400" : "text-primary"}`}>
                              сигурност {(p as any).confidence}%
                            </div>
                          )}
                          {(p as any).parseNotes && (
                            <div className="text-[10px] text-primary max-w-[220px] leading-tight mt-0.5">
                              {(p as any).parseNotes}
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Издавање на нацрт */}
      <Dialog open={!!issueFor} onOpenChange={(o) => { if (!o) setIssueFor(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Издади {issueFor?.invoiceType === "credit_note" ? "книжно одобрување" : issueFor?.invoiceType === "proforma" ? "про-фактура" : "фактура"} {isDraftNo(issueFor?.invoiceNumber) ? "" : issueFor?.invoiceNumber}</DialogTitle></DialogHeader>
          {issueFor && (
            <div className="space-y-3 text-sm">
              <p className="text-gray-600">{issueFor.customer?.company || issueFor.customer?.name || issueFor.customerCompany || issueFor.customerName} · <b className="text-gray-900">{Number(issueFor.totalAmount).toLocaleString("mk-MK", { minimumFractionDigits: 2 })} {issueFor.currency === "MKD" ? "ден." : issueFor.currency}</b></p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label>Датум на издавање</Label><DateInput value={issueForm.issueDate} onChange={(e) => setIssueForm({ ...issueForm, issueDate: e.target.value })} /></div>
                <div className="space-y-1"><Label>Рок за плаќање</Label><DateInput value={issueForm.dueDate} onChange={(e) => setIssueForm({ ...issueForm, dueDate: e.target.value })} /></div>
              </div>
              {isDraftNo(issueFor.invoiceNumber) && issueFor.invoiceType === "standard" && (
                <p className="text-xs text-gray-600">Добива следен број по ред{nextInvoiceNum && issueForm.issueDate.slice(0, 4) === nextInvoiceNum.slice(-4) ? <>: <b>{nextInvoiceNum}</b></> : ` за ${issueForm.issueDate.slice(0, 4)}`}.</p>
              )}
              {Array.isArray(issueFor.items) && issueFor.items.some((i: any) => Number(i.vatRate) === 0) && !issueFor.vatExemptReason && issueFor.invoiceType !== "proforma" && (
                <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">Има ставки со 0% ДДВ без избран основ (извоз / пренесена обврска / ослободено) — на фактурата ќе пише само „0%“. Избери го со „Уреди“.</p>
              )}
              {issueFor.invoiceType !== "proforma" && (!companySettings?.edb || !companySettings?.bankAccount) && (
                <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  Во Поставки фали {[!companySettings?.edb && "ЕДБ", !companySettings?.bankAccount && "жиро-сметка"].filter(Boolean).join(" и ")} на фирмата — без тоа фактурата не е исправна. Пополни ги пред да ја пратиш.
                </p>
              )}
              {issueFor.invoiceType !== "proforma" ? (
                <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
                  Со издавањето влегува во главната книга, ДДВ и побарувањата и може да се наплати. Издадена фактура не се менува ниту брише — исправка само со книжно одобрување (сторно).
                  Датумот мора да оди по ред со бројот (не пред претходната издадена фактура).
                </p>
              ) : (
                <p className="text-xs text-gray-500">Про-фактурата не се книжи — издавањето само означува дека е испратена на клиентот.</p>
              )}
              <Button className="w-full" disabled={issueInv.isPending || !issueForm.issueDate}
                onClick={() => issueInv.mutate({ id: issueFor.id, issueDate: issueForm.issueDate, dueDate: issueForm.dueDate || null })}>
                <Stamp className="h-4 w-4 mr-1.5" />{issueInv.isPending ? "Се издава..." : "Издади"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Detail Dialog */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{detailType === "out" && outDetail ? (outDetail.invoiceType === "proforma" ? "Про-фактура" : outDetail.invoiceType === "credit_note" ? "Книжно одобрување" : "Фактура") : "Детали за фактура"}</DialogTitle></DialogHeader>
          {detailType === "out" && outDetail && (
            <div className="space-y-3 text-sm min-w-0">
              <div className="grid grid-cols-2 gap-3">
                <div><span className="text-gray-500">Број:</span> {isDraftNo(outDetail.invoiceNumber) ? <span className="text-gray-400 italic">се доделува при издавање</span> : outDetail.invoiceNumber}</div>
                <div><span className="text-gray-500">Клиент:</span> {outDetail.customer?.name}</div>
                <div><span className="text-gray-500">Статус:</span> <Badge className={invStatus[outDetail.status]?.cls}>{invStatus[outDetail.status]?.label}</Badge></div>
                <div><span className="text-gray-500">Тип:</span> {outDetail.invoiceType === "standard" ? "Фактура" : outDetail.invoiceType === "proforma" ? "Про-фактура" : outDetail.invoiceType === "credit_note" ? "Книжно одобрување" : outDetail.invoiceType}</div>
                <div><span className="text-gray-500">Износ:</span> <span className="font-semibold">{outDetail.totalAmount} {outDetail.currency}</span></div>
                <div><span className="text-gray-500">ДДВ:</span> {outDetail.vatAmount} ({outDetail.vatRate}%)</div>
                <div><span className="text-gray-500">Датум:</span> {formatDate(outDetail.issueDate)}</div>
                <div><span className="text-gray-500">Рок:</span> {formatDate(outDetail.dueDate)}</div>
                {(outDetail as any).supplyDate && <div><span className="text-gray-500">Датум на промет:</span> {formatDate((outDetail as any).supplyDate)}</div>}
                {(outDetail as any).vatExemptReason && <div className="col-span-2"><span className="text-gray-500">Основ за 0% ДДВ:</span> {EXEMPT_LBL[(outDetail as any).vatExemptReason] ?? (outDetail as any).vatExemptReason}</div>}
              </div>
              {((outDetail as any).deliveryNote || (outDetail as any).original) && (
                <div className="text-xs text-gray-600">
                  {(outDetail as any).deliveryNote && <>По испратница <b>{(outDetail as any).deliveryNote.number}</b> — залихата излегла со испратницата. </>}
                  {(outDetail as any).original && <>Одобрување на фактура <button className="font-semibold text-primary hover:underline" onClick={() => setSelId((outDetail as any).original.id)}>{(outDetail as any).original.number}</button></>}
                </div>
              )}
              {(outDetail.items ?? []).length > 0 && (
                <div className="rounded-lg border overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-50 text-gray-500"><tr><th className="text-left px-2 py-1 font-medium">Опис</th><th className="text-right px-2 py-1 font-medium">Кол.</th><th className="text-right px-2 py-1 font-medium">Цена</th><th className="text-right px-2 py-1 font-medium">Износ</th><th className="text-right px-2 py-1 font-medium">ДДВ</th></tr></thead>
                    <tbody>
                      {outDetail.items.map((it: any) => (
                        <tr key={it.id} className="border-t">
                          <td className="px-2 py-1 max-w-[260px] truncate" title={it.description}>{it.description}</td>
                          <td className="px-2 py-1 text-right whitespace-nowrap">{Number(it.quantity).toLocaleString("mk-MK")} {it.unit}</td>
                          <td className="px-2 py-1 text-right whitespace-nowrap">{Number(it.unitPrice).toLocaleString("mk-MK", { minimumFractionDigits: 2 })}{Number(it.discount) > 0 ? ` −${Number(it.discount)}%` : ""}</td>
                          <td className="px-2 py-1 text-right whitespace-nowrap">{Number(it.totalPrice).toLocaleString("mk-MK", { minimumFractionDigits: 2 })}</td>
                          <td className="px-2 py-1 text-right">{Number(it.vatRate)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {((outDetail as any).paymentWarnings ?? []).length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-0.5">
                  {(outDetail as any).paymentWarnings.map((w: string, i: number) => <div key={i}>{w}</div>)}
                </div>
              )}
              {outDetail.invoiceType === "proforma" && (outDetail as any).madeInvoice && (
                <div className="rounded-lg border bg-emerald-50 border-emerald-200 px-3 py-2 text-xs">Фактурирана со <button className="font-semibold text-emerald-800 hover:underline" onClick={() => setSelId((outDetail as any).madeInvoice.id)}>{(outDetail as any).madeInvoice.number}</button></div>
              )}
              {(outDetail as any).proforma && (
                <div className="text-xs text-gray-600">Направена од про-фактура <button className="font-semibold text-primary hover:underline" onClick={() => setSelId((outDetail as any).proforma.id)}>{(outDetail as any).proforma.number}</button></div>
              )}
              {((outDetail as any).advances ?? []).length > 0 && (
                <div className="rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs space-y-0.5">
                  {(outDetail as any).advances.map((a: any) => <div key={a.proformaId}>Аванс по {a.number}: <b>{Number(a.amount).toLocaleString("mk-MK", { minimumFractionDigits: 2 })} {outDetail.currency}</b> — се одбива од износот за плаќање</div>)}
                </div>
              )}
              {outDetail.status === "draft" && outDetail.invoiceType !== "proforma" && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">Нацрт — уште не е во главната книга, ДДВ и наплатата. Провери ја и издади ја.</div>
              )}
              {(outDetail.currency !== "MKD" || Number(outDetail.vatRate) === 0) && outDetail.invoiceType !== "proforma" && (
                <EcdFields key={outDetail.id} invoice={outDetail} />
              )}
              <div className="flex flex-wrap gap-2 pt-2">
                {outDetail.status === "draft" && (
                  <Button size="sm" className="bg-blue-600 hover:bg-blue-700" onClick={() => openIssue(outDetail)}><Stamp className="h-3.5 w-3.5 mr-1" />Издади</Button>
                )}
                {outDetail.status === "draft" && (
                  <Button size="sm" variant="outline" onClick={() => startEdit(outDetail)}><Pencil className="h-3.5 w-3.5 mr-1" />Уреди</Button>
                )}
                {outDetail.status === "draft" && (isDraftNo(outDetail.invoiceNumber) || outDetail.invoiceType === "proforma") && (
                  <Button size="sm" variant="outline" className="text-red-600" disabled={deleteDraft.isPending}
                    onClick={() => { if (confirm(isDraftNo(outDetail.invoiceNumber) ? "Да се избрише нацртот? Нема број, па не останува празнина во низата." : `Да се избрише про-фактурата ${outDetail.invoiceNumber}?`)) deleteDraft.mutate({ id: outDetail.id }); }}>
                    <Trash2 className="h-3.5 w-3.5 mr-1" />Избриши нацрт</Button>
                )}
                {outDetail.status === "draft" && outDetail.invoiceType !== "proforma" && !isDraftNo(outDetail.invoiceNumber) && (
                  <Button size="sm" variant="outline" className="text-gray-600" disabled={cancelDraft.isPending}
                    title="Нацрт што не треба: бројот останува во низата како откажан, без празнина"
                    onClick={() => { if (confirm(`Да се откаже нацртот ${outDetail.invoiceNumber}? Бројот останува во низата како откажан.`)) cancelDraft.mutate({ id: outDetail.id, status: "cancelled" }); }}>
                    <Ban className="h-3.5 w-3.5 mr-1" />Откажи нацрт</Button>
                )}
                {outDetail.invoiceType === "proforma" && !(outDetail as any).madeInvoice && outDetail.status !== "cancelled" && (
                  <Button size="sm" variant="outline" className="text-primary border-primary/40" onClick={() => startFromProforma(outDetail.id)}><ReceiptText className="h-3.5 w-3.5 mr-1" />Направи фактура</Button>
                )}
                {outDetail.invoiceType !== "proforma" && !["draft", "cancelled"].includes(outDetail.status) && (
                  <Button size="sm" variant="outline" title="е-фактура во XML (UBL) — податоците за фирмата се од Подесувања" onClick={() => downloadUjpXml(outDetail)}><FileText className="h-3.5 w-3.5 mr-1" />УЈП XML</Button>
                )}
                <Button size="sm" variant="outline" onClick={() => printInvoice(outDetail, companySettings, "mk")}><Download className="h-3.5 w-3.5 mr-1" />PDF МК</Button>
                <Button size="sm" variant="outline" onClick={() => printInvoice(outDetail, companySettings, "en")}><Download className="h-3.5 w-3.5 mr-1" />PDF EN</Button>
                <Button size="sm" variant="outline" onClick={() => setMailOpen(true)}><FileText className="h-3.5 w-3.5 mr-1" />Прати по е-пошта</Button>
                {outDetail.invoiceType === "standard" && !["draft", "cancelled"].includes(outDetail.status) && (
                  <Button size="sm" variant="outline" className="text-violet-700 border-violet-300" disabled={stornoInv.isPending}
                    title="Книжно одобрување на целиот износ, со истите ставки и денешен датум — така се поништува издадена фактура"
                    onClick={() => void storno(outDetail)}><Undo2 className="h-3.5 w-3.5 mr-1" />Сторно (книжно одобрување)</Button>
                )}
              </div>
              <SendEmailDialog open={mailOpen} onOpenChange={setMailOpen} docType="invoice" docId={outDetail.id} docNumber={outDetail.invoiceNumber}
                defaultTo={outDetail.customer?.email} companyName={companySettings?.name}
                defaultLang={(outDetail as any).language === "en" || outDetail.currency !== "MKD" ? "en" : "mk"}
                variant={outDetail.invoiceType === "proforma" ? "proforma" : outDetail.invoiceType === "credit_note" ? "credit_note" : undefined}
                warning={outDetail.status === "draft" && outDetail.invoiceType !== "proforma" ? "Ова е нацрт — уште нема број и не е во книгите. На купувачот прати ја издадената фактура (прво „Издади“)." : null}
                onSent={() => { utils.accounting.invoiceList.invalidate(); utils.accounting.invoiceById.invalidate(); utils.ops.dealFlow.invalidate(); }}
                buildHtml={(lang) => invoiceHtml(outDetail, companySettings, lang)} />
            </div>
          )}
          {detailType === "inc" && incDetail && (
            <div className="space-y-3 text-sm min-w-0">
              <div className="grid grid-cols-2 gap-3">
                <div><span className="text-gray-500">Број:</span> {incDetail.supplierInvoiceNumber}</div>
                <div><span className="text-gray-500">Добавувач:</span> {incDetail.supplier?.name}</div>
                <div><span className="text-gray-500">Статус:</span> <Badge className={incStatus[incDetail.status]?.cls}>{incStatus[incDetail.status]?.label}</Badge></div>
                <div><span className="text-gray-500">Износ:</span> <span className="font-semibold">{incDetail.totalAmount} {incDetail.currency}</span></div>
                <div><span className="text-gray-500">ДДВ:</span> {incDetail.vatAmount}</div>
                <div className="col-span-2 flex items-center gap-2"><span className="text-gray-500 shrink-0">Конто:</span>
                  <Select value={(incDetail as any).expenseAccount || "310"} onValueChange={(v) => updIncAccount.mutate({ id: incDetail.id, expenseAccount: v })}>
                    <SelectTrigger className="h-8 w-full min-w-0 max-w-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>{EXPENSE_CHOICES.map(c => <SelectItem key={c.code} value={c.code}><span className="font-mono text-xs mr-1.5">{c.code}</span>{c.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div><span className="text-gray-500">Прием:</span> {formatDate(incDetail.receivedDate)}</div>
              </div>
              {/* PDF Preview */}
              {incDetail.fileUrl && (
                <div className="border rounded p-2">
                  <p className="text-xs text-gray-500 mb-1">Оригинална фактура (PDF):</p>
                  <Button size="sm" variant="outline" className="text-emerald-600 text-xs" onClick={() => openStoredFile(utils.accounting.documentFile.fetch, "incoming_invoice", incDetail.id).catch((e) => toast.error(e.message))}>
                    <FileText className="h-3 w-3 mr-1" /> Отвори PDF
                  </Button>
                </div>
              )}
              {/* Items */}
              {incDetail.items && incDetail.items.length > 0 && (
                <div>
                  <p className="text-xs text-gray-500 mb-1">Ставки:</p>
                  <Table>
                    <TableHeader><TableRow><TableHead className="text-xs">Артикл</TableHead><TableHead className="text-xs">Кол</TableHead><TableHead className="text-xs">Цена</TableHead><TableHead className="text-xs">Вкупно</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {incDetail.items.map((it: any, idx: number) => (
                        <TableRow key={idx}>
                          <TableCell className="text-xs">{it.description}</TableCell>
                          <TableCell className="text-xs">{it.quantity} {it.unit}</TableCell>
                          <TableCell className="text-xs">{it.unitPrice}</TableCell>
                          <TableCell className="text-xs font-medium">{it.totalPrice}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {certDn && (
        <DnCertificates deliveryNote={certDn} settings={companySettings}
          open={!!certDn} onOpenChange={(v) => { if (!v) setCertDn(null); }} />
      )}
    </div>
  );
}

// ===== INVOICE ITEM FORM COMPONENT =====
