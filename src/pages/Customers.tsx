import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Button } from "@/components/ui/button";
import PageHeader from "@/components/layout/PageHeader";
import PageTabs from "@/components/layout/PageTabs";
import { useRole } from "@/lib/use-role";
import { Building2, ClipboardList, Contact, Plus } from "lucide-react";
import CustomerList from "./customers/CustomerList";
import ContactList from "./customers/ContactList";
import OrderList from "./customers/OrderList";
import OrderDialog from "./customers/OrderDialog";
import { CustomerDialog } from "./customers/CustomerDialog";

const TABS = [
  { key: "klienti", label: "Клиенти", icon: Building2 },
  { key: "kontakti", label: "Контакт лица", icon: Contact },
  { key: "naracki", label: "Нарачки", icon: ClipboardList },
] as const;
type Tab = (typeof TABS)[number]["key"];

/** Клиенти, луѓето кај нив и нивните нарачки. */
export default function Customers() {
  const navigate = useNavigate();
  const { can } = useRole();
  const [params, setParams] = useSearchParams();
  const order = Number(params.get("order")) || null;
  const tab: Tab = order ? "naracki" : (TABS.find((t) => t.key === params.get("tab"))?.key ?? "klienti");
  const q = params.get("q") ?? "";
  const [newCustomer, setNewCustomer] = useState(false);
  const [newOrder, setNewOrder] = useState(false);
  const go = (t: Tab) => setParams(t === "klienti" ? {} : { tab: t }, { replace: true });

  return (
    <div className="space-y-5">
      <PageHeader title="Клиенти и нарачки" description="Секој клиент на едно место: со кого се разговара, што е понудено, што е нарачано и што не е платено."
        actions={<>
          {can("customers.customerCreate") && <Button variant={tab === "naracki" ? "outline" : "default"} onClick={() => setNewCustomer(true)}><Plus className="h-4 w-4 mr-1.5" />Нов клиент</Button>}
          {can("customers.orderCreate") && <Button variant={tab === "naracki" ? "default" : "outline"} onClick={() => setNewOrder(true)}><Plus className="h-4 w-4 mr-1.5" />Нова нарачка</Button>}
        </>} />
      <PageTabs tabs={TABS} value={tab} onChange={go} />
      {tab === "klienti" && <CustomerList key={q} initialSearch={q} />}
      {tab === "kontakti" && <ContactList />}
      {tab === "naracki" && <OrderList openId={order} onOpen={(id) => setParams(id ? { tab: "naracki", order: String(id) } : { tab: "naracki" }, { replace: true })} />}
      {newCustomer && <CustomerDialog onClose={() => setNewCustomer(false)} onSaved={(id) => navigate(`/klienti/${id}`)} />}
      {newOrder && <OrderDialog onClose={() => setNewOrder(false)} onSaved={() => { setNewOrder(false); go("naracki"); }} />}
    </div>
  );
}
