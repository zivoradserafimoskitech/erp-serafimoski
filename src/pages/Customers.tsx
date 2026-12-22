import { useState, useEffect } from "react";
import CustomerCrmDialog from "@/components/CustomerCrmDialog";
import { DateInput } from "@/components/ui/date-input";
import { formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { useSearchParams } from "react-router";
import { trpc } from "@/providers/trpc";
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
  SelectValue,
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Search,
  Plus,
  Users,
  ClipboardList,
  Trash2,
  Eye,
  Pencil, Briefcase } from "lucide-react";
import { PageTitle } from "@/components/layout/PageHeader";

const orderStatusConfig: Record<string, { label: string; className: string }> = {
  pending: { label: "На чекање", className: "bg-gray-100 text-gray-700" },
  confirmed: { label: "Потврдена", className: "bg-blue-100 text-blue-700" },
  in_production: { label: "Во производство", className: "bg-amber-100 text-amber-700" },
  ready: { label: "Готова", className: "bg-emerald-100 text-emerald-700" },
  delivered: { label: "Испорачана", className: "bg-teal-100 text-teal-700" },
  cancelled: { label: "Откажана", className: "bg-red-100 text-red-700" },
};

const priorityConfig: Record<string, { label: string; className: string }> = {
  low: { label: "Низок", className: "bg-gray-100" },
  normal: { label: "Нормален", className: "bg-blue-100 text-blue-700" },
  high: { label: "Висок", className: "bg-orange-100 text-orange-700" },
  urgent: { label: "Итен", className: "bg-red-100 text-red-700" },
};

export default function Customers() {
  const [crmCust, setCrmCust] = useState<{ id: number; name: string } | null>(null);
  const utils = trpc.useUtils();
  const [search, setSearch] = useState("");
  const [customerDialog, setCustomerDialog] = useState(false);
  const [orderDialog, setOrderDialog] = useState(false);
  const { data: nextOrderNum } = trpc.settings.nextDocNumber.useQuery({ kind: "order" }, { enabled: orderDialog });
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedOrder, setSelectedOrder] = useState<number | null>(null);
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const oid = Number(params.get("order"));
    const qq = params.get("q");
    if (oid) { setSelectedOrder(oid); setDetailOpen(true); }
    if (qq) setSearch(qq);
    if (oid || qq) { params.delete("order"); params.delete("q"); setParams(params, { replace: true }); }
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const EMPTY_CUST = { name: "", company: "", contactPerson: "", email: "", phone: "", address: "", city: "", country: "", taxNumber: "", notes: "", isActive: "active" };
  const [custForm, setCustForm] = useState(EMPTY_CUST);
  const [editingCustId, setEditingCustId] = useState<number | null>(null);

  const [orderForm, setOrderForm] = useState({
    orderNumber: "", customerId: "", priority: "normal", deliveryDate: "", notes: "", salesperson: "",
  });

  const [items, setItems] = useState<Array<{
    description: string; drawingNumber: string; quantity: number;
    unitPrice: string; totalPrice: string; material: string; dimensions: string;
  }>>([]);

  const { data: customers } = trpc.customers.customerList.useQuery({
    search: search || undefined,
  });

  const { data: orders } = trpc.customers.orderList.useQuery({
    search: search || undefined,
  });

  const { data: orderDetail } = trpc.customers.orderById.useQuery(
    { id: selectedOrder! },
    { enabled: !!selectedOrder }
  );

  const custCreate = trpc.customers.customerCreate.useMutation({
    onSuccess: () => {
      utils.customers.customerList.invalidate();
      setCustomerDialog(false);
      setCustForm(EMPTY_CUST);
    },
    onError: (e) => toast.error(e.message),
  });

  const custUpdate = trpc.customers.customerUpdate.useMutation({
    onSuccess: () => {
      utils.customers.customerList.invalidate();
      toast.success("Клиентот е изменет");
      setCustomerDialog(false);
      setEditingCustId(null);
      setCustForm(EMPTY_CUST);
    },
    onError: (e) => toast.error(e.message),
  });

  const openNewCust = () => { setEditingCustId(null); setCustForm(EMPTY_CUST); };
  const openEditCust = (c: any) => {
    setEditingCustId(c.id);
    setCustForm({
      name: c.name ?? "", company: c.company ?? "", contactPerson: c.contactPerson ?? "", email: c.email ?? "",
      phone: c.phone ?? "", address: c.address ?? "", city: c.city ?? "", country: c.country ?? "",
      taxNumber: c.taxNumber ?? c.edb ?? "", notes: c.notes ?? "", isActive: c.isActive ?? "active",
    });
    setCustomerDialog(true);
  };

  // клиент со документи се деактивира наместо да се избрише (историјата останува)
  const custDelete = trpc.customers.customerDelete.useMutation({
    onSuccess: (r: any) => { utils.customers.customerList.invalidate(); if (r?.deactivated) toast.info(r.message); else toast.success("Клиентот е избришан"); },
    onError: (e) => toast.error(e.message),
  });

  const orderCreate = trpc.customers.orderCreate.useMutation({
    onSuccess: (r: any) => {
      utils.customers.orderList.invalidate();
      utils.dashboard.stats.invalidate();
      setOrderDialog(false);
      setOrderForm({ orderNumber: "", customerId: "", priority: "normal", deliveryDate: "", notes: "", salesperson: "" });
      setItems([]);
      if (r?.warnings?.length) toast.warning(r.warnings.join(" · "));
      else toast.success("Нарачката е креирана");
    },
    onError: (e) => toast.error(e.message),
  });

  const chainWO = trpc.production.orderFromChain.useMutation({ onSuccess: (d) => { toast.success(`Креиран работен налог ${d.woNumber}`); utils.customers.orderList.invalidate(); }, onError: (e) => toast.error(e.message) });
  const orderUpdate = trpc.customers.orderUpdate.useMutation({
    onSuccess: (r: any) => {
      utils.customers.orderList.invalidate();
      utils.customers.orderById.invalidate();
      utils.dashboard.stats.invalidate();
      if (r?.warnings?.length) toast.warning(r.warnings.join(" · "));
    },
    onError: (e) => toast.error(e.message),
  });

  const orderDelete = trpc.customers.orderDelete.useMutation({
    onSuccess: () => {
      utils.customers.orderList.invalidate();
      utils.dashboard.stats.invalidate();
      toast.success("Нарачката е избришана");
    },
    onError: (e) => toast.error(e.message),
  });

  const handleCustSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const { isActive, ...rest } = custForm;
    if (editingCustId) custUpdate.mutate({ id: editingCustId, ...rest, isActive: isActive as "active" | "inactive" });
    else custCreate.mutate(rest);
  };

  const handleOrderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!orderForm.customerId || items.length === 0) return;
    orderCreate.mutate({
      orderNumber: orderForm.orderNumber,
      customerId: parseInt(orderForm.customerId),
      priority: orderForm.priority as "low" | "normal" | "high" | "urgent",
      deliveryDate: orderForm.deliveryDate || undefined,
      notes: orderForm.notes || undefined,
      salesperson: orderForm.salesperson || undefined,
      status: "confirmed",
      items: items.map((i) => ({ ...i, totalPrice: i.totalPrice })),
    });
  };

  const addItem = () => {
    setItems([...items, { description: "", drawingNumber: "", quantity: 1, unitPrice: "0", totalPrice: "0", material: "", dimensions: "" }]);
  };

  const updateItem = (idx: number, field: string, value: string) => {
    const newItems = [...items];
    (newItems[idx] as any)[field] = value;
    if (field === "quantity" || field === "unitPrice") {
      const q = parseFloat(newItems[idx].quantity.toString()) || 0;
      const p = parseFloat(newItems[idx].unitPrice) || 0;
      newItems[idx].totalPrice = (q * p).toFixed(2);
    }
    setItems(newItems);
  };

  const removeItem = (idx: number) => {
    setItems(items.filter((_, i) => i !== idx));
  };

  useEffect(() => {
    if (orderDialog && nextOrderNum && !orderForm.orderNumber) {
      setOrderForm(prev => ({ ...prev, orderNumber: nextOrderNum }));
    }
  }, [orderDialog, nextOrderNum]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <PageTitle title="Клиенти и нарачки" description="Управување со клиенти и нивни нарачки" />
        <div className="flex gap-2">
          <Dialog open={customerDialog} onOpenChange={(o) => { setCustomerDialog(o); if (!o) setEditingCustId(null); }}>
            <DialogTrigger asChild>
              <Button variant="outline" onClick={openNewCust}>
                <Plus className="h-4 w-4 mr-2" />
                Нов клиент
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>{editingCustId ? `Измени клиент — ${custForm.name}` : "Нов клиент"}</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleCustSubmit} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Назив *</Label>
                    <Input value={custForm.name} onChange={(e) => setCustForm({ ...custForm, name: e.target.value })} required />
                  </div>
                  <div className="space-y-2">
                    <Label>Компанија</Label>
                    <Input value={custForm.company} onChange={(e) => setCustForm({ ...custForm, company: e.target.value })} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Контакт лице</Label>
                    <Input value={custForm.contactPerson} onChange={(e) => setCustForm({ ...custForm, contactPerson: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Телефон</Label>
                    <Input value={custForm.phone} onChange={(e) => setCustForm({ ...custForm, phone: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Е-пошта</Label>
                  <Input type="email" value={custForm.email} onChange={(e) => setCustForm({ ...custForm, email: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Адреса</Label>
                  <Input value={custForm.address} onChange={(e) => setCustForm({ ...custForm, address: e.target.value })} />
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="space-y-2">
                    <Label>Град</Label>
                    <Input value={custForm.city} onChange={(e) => setCustForm({ ...custForm, city: e.target.value })} />
                  </div>
                  <div className="space-y-2">
                    <Label>Држава</Label>
                    <Input value={custForm.country} onChange={(e) => setCustForm({ ...custForm, country: e.target.value })} placeholder="Македонија" />
                  </div>
                  <div className="space-y-2">
                    <Label>ЕДБ / VAT број</Label>
                    <Input value={custForm.taxNumber} onChange={(e) => setCustForm({ ...custForm, taxNumber: e.target.value })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>Белешки</Label>
                  <Textarea value={custForm.notes} onChange={(e) => setCustForm({ ...custForm, notes: e.target.value })} />
                </div>
                {editingCustId && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={custForm.isActive === "active"} onChange={(e) => setCustForm({ ...custForm, isActive: e.target.checked ? "active" : "inactive" })} />
                    Активен клиент
                  </label>
                )}
                <Button type="submit" className="w-full" disabled={custCreate.isPending || custUpdate.isPending}>
                  {custCreate.isPending || custUpdate.isPending ? "Зачувување..." : editingCustId ? "Зачувај измени" : "Зачувај клиент"}
                </Button>
              </form>
            </DialogContent>
          </Dialog>

          <Dialog open={orderDialog} onOpenChange={setOrderDialog}>
            <DialogTrigger asChild>
              <Button>
                <Plus className="h-4 w-4 mr-2" />
                Нова нарачка
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Нова нарачка</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleOrderSubmit} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Број на нарачка *</Label>
                    <Input value={orderForm.orderNumber} onChange={(e) => setOrderForm({ ...orderForm, orderNumber: e.target.value })} required placeholder="на пр. ORD-2026-001" />
                  </div>
                  <div className="space-y-2">
                    <Label>Клиент *</Label>
                    <Select value={orderForm.customerId} onValueChange={(v) => setOrderForm({ ...orderForm, customerId: v })}>
                      <SelectTrigger><SelectValue placeholder="Избери клиент" /></SelectTrigger>
                      <SelectContent>
                        {customers?.map((c: any) => (
                          <SelectItem key={c.id} value={c.id.toString()}>{c.name} {c.company ? `(${c.company})` : ""}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label>Приоритет</Label>
                    <Select value={orderForm.priority} onValueChange={(v) => setOrderForm({ ...orderForm, priority: v })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {Object.entries(priorityConfig).map(([k, v]) => (
                          <SelectItem key={k} value={k}>{v.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Датум на испорака</Label>
                    <DateInput value={orderForm.deliveryDate} onChange={(e) => setOrderForm({ ...orderForm, deliveryDate: e.target.value })} />
                  </div>
                </div>

                {/* Items */}
                <div className="border rounded-lg p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <Label>Ставки во нарачка</Label>
                    <Button type="button" size="sm" variant="outline" onClick={addItem}>
                      <Plus className="h-3.5 w-3.5 mr-1" />
                      Додади ставка
                    </Button>
                  </div>
                  {items.map((item, idx) => (
                    <div key={idx} className="grid grid-cols-2 items-end gap-2 rounded-md bg-gray-50 p-2 sm:grid-cols-12">
                      <div className="col-span-2 sm:col-span-3">
                        <Input size={1} placeholder="Опис" value={item.description} onChange={(e) => updateItem(idx, "description", e.target.value)} />
                      </div>
                      <div className="sm:col-span-2">
                        <Input size={1} placeholder="Цртеж №" value={item.drawingNumber} onChange={(e) => updateItem(idx, "drawingNumber", e.target.value)} />
                      </div>
                      <div className="sm:col-span-2">
                        <Input size={1} type="number" placeholder="Кол." value={item.quantity} onChange={(e) => updateItem(idx, "quantity", e.target.value)} />
                      </div>
                      <div className="sm:col-span-2">
                        <Input size={1} type="number" step="0.01" placeholder="Цена" value={item.unitPrice} onChange={(e) => updateItem(idx, "unitPrice", e.target.value)} />
                      </div>
                      <div className="sm:col-span-2">
                        <Input size={1} placeholder="Материјал" value={item.material} onChange={(e) => updateItem(idx, "material", e.target.value)} />
                      </div>
                      <div className="col-span-2 text-right sm:col-span-1">
                        <Button type="button" size="sm" variant="ghost" className="text-red-600" aria-label="Отстрани ставка" onClick={() => removeItem(idx)}>×</Button>
                      </div>
                    </div>
                  ))}
                  {items.length > 0 && (
                    <div className="text-right text-sm font-semibold">
                      Вкупно: {items.reduce((s, i) => s + parseFloat(i.totalPrice || "0"), 0).toFixed(2)} ден.
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Продавач</Label>
                  <Input value={orderForm.salesperson} onChange={(e) => setOrderForm({ ...orderForm, salesperson: e.target.value })} placeholder="Комерцијалист" />
                </div>
                <div className="space-y-2">
                  <Label>Белешки</Label>
                  <Textarea value={orderForm.notes} onChange={(e) => setOrderForm({ ...orderForm, notes: e.target.value })} />
                </div>
                <Button type="submit" className="w-full" disabled={orderCreate.isPending || !orderForm.customerId || items.length === 0}>
                  {orderCreate.isPending ? "Зачувување..." : "Креирај нарачка"}
                </Button>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <Tabs defaultValue="customers">
        <TabsList>
          <TabsTrigger value="customers">
            <Users className="h-4 w-4 mr-1" />
            Клиенти
          </TabsTrigger>
          <TabsTrigger value="orders">
            <ClipboardList className="h-4 w-4 mr-1" />
            Нарачки
          </TabsTrigger>
        </TabsList>
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input placeholder="Пребарувај клиенти и нарачки..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>

        <TabsContent value="customers">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Назив</TableHead>
                    <TableHead>Компанија</TableHead>
                    <TableHead>Контакт</TableHead>
                    <TableHead>Телефон</TableHead>
                    <TableHead>Град</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead>Акции</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {customers?.length === 0 ? (
                    <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-400">Нема клиенти</TableCell></TableRow>
                  ) : (
                    customers?.map((c: any) => (
                      <TableRow key={c.id}>
                        <TableCell className="font-medium">{c.name}</TableCell>
                        <TableCell>{c.company || "-"}</TableCell>
                        <TableCell>{c.contactPerson || "-"}</TableCell>
                        <TableCell>{c.phone || "-"}</TableCell>
                        <TableCell>{c.city || "-"}</TableCell>
                        <TableCell>
                          <Badge className={c.isActive === "active" ? "bg-emerald-100 text-emerald-700" : "bg-gray-100 text-gray-600"}>
                            {c.isActive === "active" ? "Активен" : "Неактивен"}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Button size="sm" variant="ghost" onClick={() => setCrmCust({ id: c.id, name: c.company || c.name })} title="Услови, активности, портал">
                            <Briefcase className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => openEditCust(c)} title="Измени">
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) custDelete.mutate({ id: c.id }); }}>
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

        <TabsContent value="orders">
          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Број</TableHead>
                    <TableHead>Клиент</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead>Приоритет</TableHead>
                    <TableHead>Износ</TableHead>
                    <TableHead>Испорака</TableHead>
                    <TableHead>Акции</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {orders?.length === 0 ? (
                    <TableRow><TableCell colSpan={7} className="text-center py-8 text-gray-400">Нема нарачки</TableCell></TableRow>
                  ) : (
                    orders?.map((o: any) => {
                      const st = orderStatusConfig[o.status] || orderStatusConfig.pending;
                      const pr = priorityConfig[o.priority] || priorityConfig.normal;
                      return (
                        <TableRow key={o.id}>
                          <TableCell className="font-mono text-sm font-medium">{o.orderNumber}</TableCell>
                          <TableCell>{o.customerName} {o.customerCompany ? `(${o.customerCompany})` : ""}</TableCell>
                          <TableCell>
                            <Select value={o.status} onValueChange={(v) => orderUpdate.mutate({ id: o.id, status: v as any })}>
                              <SelectTrigger className="h-7 w-32">
                                <Badge className={st.className + " text-xs"}>{st.label}</Badge>
                              </SelectTrigger>
                              <SelectContent>
                                {Object.entries(orderStatusConfig).map(([k, v]) => (
                                  <SelectItem key={k} value={k}>{v.label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell><Badge className={pr.className}>{pr.label}</Badge></TableCell>
                          <TableCell className="font-medium whitespace-nowrap">{Number(o.totalAmount || 0).toLocaleString("mk-MK", { maximumFractionDigits: 2 })} {o.currency && o.currency !== "MKD" ? o.currency : "ден."}</TableCell>
                          <TableCell className="text-gray-500">{formatDate(o.deliveryDate)}</TableCell>
                          <TableCell>{o.status === "confirmed" ? <Button size="sm" variant="outline" onClick={() => chainWO.mutate({ orderId: o.id })} disabled={chainWO.isPending}>→ Налог</Button> : o.status === "in_production" ? <span className="text-xs text-gray-500">во налог</span> : <span className="text-xs text-gray-400">потврди прво</span>}</TableCell>
                          <TableCell>
                            <div className="flex gap-1">
                              <Button size="sm" variant="outline" onClick={() => { setSelectedOrder(o.id); setDetailOpen(true); }}>
                                <Eye className="h-3.5 w-3.5" />
                              </Button>
                              <Button size="sm" variant="ghost" className="text-red-500" onClick={() => { if (confirm("Дали сте сигурни?")) orderDelete.mutate({ id: o.id }); }}>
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

      {/* Order Detail Dialog */}
      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Нарачка {orderDetail?.orderNumber}</DialogTitle>
          </DialogHeader>
          {orderDetail && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="text-gray-500">Клиент:</span> {orderDetail.customer?.name}</div>
                <div><span className="text-gray-500">Компанија:</span> {orderDetail.customer?.company || "-"}</div>
                <div><span className="text-gray-500">Статус:</span> <Badge className={orderStatusConfig[orderDetail.status]?.className}>{orderStatusConfig[orderDetail.status]?.label}</Badge></div>
                <div><span className="text-gray-500">Приоритет:</span> <Badge className={priorityConfig[orderDetail.priority]?.className}>{priorityConfig[orderDetail.priority]?.label}</Badge></div>
                <div><span className="text-gray-500">Вкупно (без ДДВ):</span> <span className="font-semibold">{Number(orderDetail.totalAmount || 0).toLocaleString("mk-MK", { maximumFractionDigits: 2 })} {(orderDetail as any).currency && (orderDetail as any).currency !== "MKD" ? (orderDetail as any).currency : "ден."}</span></div>
                <div><span className="text-gray-500">Испорака:</span> {formatDate(orderDetail.deliveryDate)}</div>
              </div>

              {orderDetail.items && orderDetail.items.length > 0 && (
                <div className="border-t pt-3">
                  <h4 className="font-semibold mb-2">Ставки</h4>
                  <div className="space-y-2">
                    {orderDetail.items.map((item: any) => (
                      <div key={item.id} className="bg-gray-50 p-2 rounded text-sm">
                        <div className="font-medium">{item.description}</div>
                        <div className="text-gray-500 flex gap-3 mt-1">
                          <span>Кол: {item.quantity}</span>
                          <span>Цена: {item.unitPrice} ден.</span>
                          <span>Вкупно: {item.totalPrice} ден.</span>
                          {item.material && <span>Мат: {item.material}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {orderDetail.notes && (
                <div className="border-t pt-3">
                  <span className="text-gray-500 text-sm">Белешки: {orderDetail.notes}</span>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
      <CustomerCrmDialog customer={crmCust} onClose={() => setCrmCust(null)} />
    </div>
  );
}
