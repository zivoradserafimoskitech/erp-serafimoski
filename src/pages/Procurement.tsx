import { useState, useEffect } from "react";
import { RfqTab, PricesTab, MatchTab, ApprovalsBar } from "@/components/purch/PurchTabs";
import { useSearchParams } from "react-router";
import { formatDate } from "@/lib/utils";
import { trpc } from "@/providers/trpc";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import PurchaseOrderCreateDialog from "@/components/PurchaseOrderCreateDialog";
import PurchaseOrderDetailDialog from "@/components/PurchaseOrderDetailDialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ProcurementNeeds from "@/components/ProcurementNeeds";
import {
  Search,
  Plus,
  ShoppingCart,
  Truck,
  Trash2,
  Eye,
  AlertTriangle, Pencil } from "lucide-react";
import { PageTitle } from "@/components/layout/PageHeader";

const poStatusConfig: Record<string, { label: string; className: string }> = {
  draft: { label: "Нацрт", className: "bg-gray-100 text-gray-700" },
  sent: { label: "Испратена", className: "bg-blue-100 text-blue-700" },
  confirmed: { label: "Потврдена", className: "bg-emerald-100 text-emerald-700" },
  partial: { label: "Делумно примена", className: "bg-amber-100 text-amber-700" },
  received: { label: "Примена", className: "bg-teal-100 text-teal-700" },
  cancelled: { label: "Откажана", className: "bg-red-100 text-red-700" },
};

export default function Procurement() {
  const utils = trpc.useUtils();
  const [tab, setTab] = useState("suppliers");
  const [search, setSearch] = useState("");
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const qq = params.get("q");
    if (qq) { setSearch(qq); params.delete("q"); setParams(params, { replace: true }); }
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  const [supplierDialog, setSupplierDialog] = useState(false);
  const [poDialog, setPoDialog] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedPO, setSelectedPO] = useState<number | null>(null);

  const [supForm, setSupForm] = useState({
    name: "", edb: "", bankAccount: "", leadTimeDays: "", contactPerson: "", email: "", phone: "",
    address: "", city: "", country: "Македонија", materials: "",
  });


  const { data: suppliers } = trpc.procurement.supplierList.useQuery({
    search: search || undefined,
  });

  const { data: purchaseOrders } = trpc.procurement.poList.useQuery({
    search: search || undefined,
  });



  const supCreate = trpc.procurement.supplierCreate.useMutation({
    onSuccess: () => {
      utils.procurement.supplierList.invalidate();
      setSupplierDialog(false);
      setSupForm({ name: "", edb: "", bankAccount: "", leadTimeDays: "", contactPerson: "", email: "", phone: "", address: "", city: "", country: "Македонија", materials: "" });
    },
  });

  // добавувач со документи се деактивира наместо да се избрише (историјата останува)
  const supDelete = trpc.procurement.supplierDelete.useMutation({
    onSuccess: (r: any) => { utils.procurement.supplierList.invalidate(); if (r?.deactivated) toast.info(r.message); else toast.success("Добавувачот е избришан"); },
  });

  const poUpdate = trpc.procurement.poUpdate.useMutation({
    onSuccess: () => {
      utils.procurement.poList.invalidate();
      utils.procurement.poById.invalidate();
      utils.dashboard.stats.invalidate();
    },
  });

  const poDelete = trpc.procurement.poDelete.useMutation({
    onSuccess: () => {
      utils.procurement.poList.invalidate();
      utils.dashboard.stats.invalidate();
    },
  });

  const [editingSup, setEditingSup] = useState<number | null>(null);
  const supUpdate = trpc.procurement.supplierUpdate.useMutation({
    onSuccess: () => { utils.procurement.supplierList.invalidate(); setSupplierDialog(false); setEditingSup(null); },
  });
  const handleSupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const payload: any = { ...supForm, leadTimeDays: supForm.leadTimeDays ? parseInt(supForm.leadTimeDays) : undefined };
    if (editingSup) supUpdate.mutate({ id: editingSup, ...payload, bankAccount: payload.bankAccount?.replace(/\s+/g, "") || undefined });
    else supCreate.mutate(payload);
  };
  const openSupEdit = (s: any) => {
    setEditingSup(s.id);
    setSupForm({ name: s.name ?? "", edb: s.edb ?? "", bankAccount: s.bankAccount ?? "", leadTimeDays: s.leadTimeDays != null ? String(s.leadTimeDays) : "", contactPerson: s.contactPerson ?? "",
      email: s.email ?? "", phone: s.phone ?? "", address: s.address ?? "", city: s.city ?? "", country: s.country ?? "Македонија", materials: s.materials ?? "" });
    setSupplierDialog(true);
  };


  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <PageTitle title="Набавка" description="Добавувачи и набавни нарачки" />
        <div className="flex flex-wrap gap-2">
          <Dialog open={supplierDialog} onOpenChange={(o) => { setSupplierDialog(o); if (!o && editingSup) { setEditingSup(null); setSupForm({ name: "", edb: "", bankAccount: "", leadTimeDays: "", contactPerson: "", email: "", phone: "", address: "", city: "", country: "Македонија", materials: "" }); } }}>
            <DialogTrigger asChild>
              <Button variant="outline">
                <Plus className="h-4 w-4 mr-2" />
                Нов добавувач
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{editingSup ? "Измени добавувач" : "Нов добавувач"}</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleSupSubmit} className="space-y-3">
                <div className="space-y-2">
                  <Label>Назив *</Label>
                  <Input value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} required />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>ЕДБ</Label>
                    <Input value={supForm.edb} onChange={(e) => setSupForm({ ...supForm, edb: e.target.value })} placeholder="40..." />
                  </div>
                  <div className="space-y-2">
                    <Label>Жиро-сметка</Label>
                    <Input value={supForm.bankAccount} onChange={(e) => setSupForm({ ...supForm, bankAccount: e.target.value })} placeholder="300000000000000" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Рок на испорака (денови)</Label>
                  <Input type="number" value={supForm.leadTimeDays} onChange={(e) => setSupForm({ ...supForm, leadTimeDays: e.target.value })} placeholder="7" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Контакт лице</Label>
                    <Input value={supForm.contactPerson} onChange={(e) => setSupForm({ ...supForm, contactPerson: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Телефон</Label>
                    <Input value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Е-пошта</Label>
                  <Input type="email" value={supForm.email} onChange={(e) => setSupForm({ ...supForm, email: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Адреса</Label>
                  <Input value={supForm.address} onChange={(e) => setSupForm({ ...supForm, address: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Град</Label>
                    <Input value={supForm.city} onChange={(e) => setSupForm({ ...supForm, city: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Држава</Label>
                    <Input value={supForm.country} onChange={(e) => setSupForm({ ...supForm, country: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Материјали што ги нуди</Label>
                  <Textarea value={supForm.materials} onChange={(e) => setSupForm({ ...supForm, materials: e.target.value })} placeholder="на пр. Челични лимови, профили..." />
                </div>
                <Button type="submit" className="w-full" disabled={supCreate.isPending}>
                  {supCreate.isPending ? "Зачувување..." : "Зачувај добавувач"}
                </Button>
              </form>
            </DialogContent>
          </Dialog>

          <Button onClick={() => setPoDialog(true)}>
            <Plus className="h-4 w-4 mr-2" />
            Нова набавна нарачка
          </Button>
          <PurchaseOrderCreateDialog open={poDialog} onOpenChange={setPoDialog} onCreated={(id) => { setSelectedPO(id); setDetailOpen(true); }} />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="suppliers">
            <Truck className="h-4 w-4 mr-1" />
            Добавувачи
          </TabsTrigger>
          <TabsTrigger value="orders">
            <ShoppingCart className="h-4 w-4 mr-1" />
            Набавни нарачки
          </TabsTrigger>
          <TabsTrigger value="needs">
            <AlertTriangle className="h-4 w-4 mr-1" />
            Потреби
          </TabsTrigger>
          <TabsTrigger value="rfq">Барања за понуда</TabsTrigger>
          <TabsTrigger value="prices">Ценовници</TabsTrigger>
          <TabsTrigger value="match">Нарачка–приемница–фактура</TabsTrigger>
        </TabsList>
        {(tab === "suppliers" || tab === "orders") && (
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
            <Input placeholder={tab === "suppliers" ? "Пребарувај добавувачи..." : "Пребарувај нарачки..."} value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
        )}
        <TabsContent value="rfq"><RfqTab /></TabsContent>
        <TabsContent value="prices"><PricesTab /></TabsContent>
        <TabsContent value="match"><MatchTab /></TabsContent>

        <TabsContent value="needs">
          <ProcurementNeeds />
        </TabsContent>

        <TabsContent value="suppliers">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Назив</TableHead>
                    <TableHead>Контакт</TableHead>
                    <TableHead>Телефон</TableHead>
                    <TableHead>Град</TableHead>
                    <TableHead>Материјали</TableHead>
                    <TableHead>Акции</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {suppliers?.length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="text-center py-8 text-gray-400">Нема добавувачи</TableCell></TableRow>
                  ) : (
                    suppliers?.map((s: any) => (
                      <TableRow key={s.id}>
                        <TableCell className="font-medium">{s.name}</TableCell>
                        <TableCell>{s.contactPerson || "-"}</TableCell>
                        <TableCell>{s.phone || "-"}</TableCell>
                        <TableCell>{s.city || "-"}</TableCell>
                        <TableCell className="max-w-xs truncate">{s.materials || "-"}</TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Button size="sm" variant="ghost" onClick={() => openSupEdit(s)}><Pencil className="h-3.5 w-3.5" /></Button>
                          <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) supDelete.mutate({ id: s.id }); }}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="orders" className="space-y-3">
          <ApprovalsBar />
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Број</TableHead>
                    <TableHead>Добавувач</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead>Износ</TableHead>
                    <TableHead>Очекуван датум</TableHead>
                    <TableHead>Акции</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {purchaseOrders?.length === 0 ? (
                    <TableRow><TableCell colSpan={6} className="text-center py-8 text-gray-400">Нема набавни нарачки</TableCell></TableRow>
                  ) : (
                    purchaseOrders?.map((po: any) => {
                      const st = poStatusConfig[po.status] || poStatusConfig.draft;
                      return (
                        <TableRow key={po.id} className="cursor-pointer hover:bg-accent/40" onClick={() => { setSelectedPO(po.id); setDetailOpen(true); }}>
                          <TableCell className="font-mono text-sm font-medium">{po.poNumber}</TableCell>
                          <TableCell>{po.supplierName}</TableCell>
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            <Select value={po.status} onValueChange={(v) => poUpdate.mutate({ id: po.id, status: v as any })}>
                              <SelectTrigger className="h-7 w-32">
                                <Badge className={st.className + " text-xs"}>{st.label}</Badge>
                              </SelectTrigger>
                              <SelectContent>
                                {/* „Делумно/Примена“ ги поставува приемницата; по примена роба останува само затворање („Примена“) */}
                                {Object.entries(poStatusConfig).filter(([k]) => k === po.status
                                  || (["partial", "received"].includes(po.status) ? k === "received" : !["partial", "received"].includes(k))).map(([k, v]) => (
                                  <SelectItem key={k} value={k}>{k === "received" && po.status === "partial" ? "Затвори — остатокот нема да дојде" : v.label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell className="font-medium tabular-nums">{Number(po.totalAmount).toLocaleString("mk-MK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ден.</TableCell>
                          <TableCell className="text-gray-500">{formatDate(po.expectedDate)}</TableCell>
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            <div className="flex gap-1">
                              <Button size="sm" variant="outline" title="Отвори · печати · прати" onClick={() => { setSelectedPO(po.id); setDetailOpen(true); }}>
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                              <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) poDelete.mutate({ id: po.id }); }}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* PO Detail Dialog */}
      <PurchaseOrderDetailDialog poId={selectedPO} open={detailOpen} onOpenChange={setDetailOpen} />
    </div>
  );
}
