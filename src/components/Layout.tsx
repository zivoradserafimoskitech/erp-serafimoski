import { trpc } from "@/providers/trpc";
import { cn } from "@/lib/utils";
import { logout as appLogout } from "@/lib/auth";
import { ROLES, canSeeMenu, type Role } from "@contracts/roles";
import { useEffect, useState } from "react";
import GlobalSearch from "@/components/GlobalSearch";
import { Link, useLocation, useNavigate } from "react-router";
import { useAuth } from "@/hooks/useAuth";
import ThemeToggle from "@/components/ThemeToggle";
import NotificationBell from "@/components/crm/NotificationBell";
import {
  LayoutDashboard, Warehouse, Factory, Users, ShoppingCart, LogOut, Menu, X,
  ShieldCheck, Calculator, FileText, ClipboardCheck, Settings, BookOpen,
  Building2, Landmark, Search, Workflow, Contact, Target, BarChart3, Truck,
  ShoppingBag, Tags, FileInput, ListTodo, Radar,
} from "lucide-react";

type NavItem = { path: string; label: string; icon: typeof LayoutDashboard };
type NavGroup = { id: string; label: string; items: NavItem[] };

/**
 * Редослед според текот на работата: продажба (од барање до наплата) → набавка (од нарачка до влезна фактура)
 * → производство и склад → финансии → систем.
 */
const navGroups: NavGroup[] = [
  {
    id: "home",
    label: "",
    items: [{ path: "/", label: "Контролна табла", icon: LayoutDashboard }],
  },
  {
    id: "sales",
    label: "Продажба",
    items: [
      { path: "/prodazba", label: "Преглед на продажба", icon: ShoppingBag },
      { path: "/zadaci", label: "Мои задачи", icon: ListTodo },
      { path: "/najdi-klienti", label: "Најди клиенти", icon: Radar },
      { path: "/crm", label: "Потенцијални продажби", icon: Target },
      { path: "/ponudi", label: "Понуди", icon: FileText },
      { path: "/klienti", label: "Клиенти и нарачки", icon: Users },
      { path: "/tek", label: "Тек на нарачки", icon: Workflow },
      { path: "/ispratnici", label: "Испратници", icon: Truck },
      { path: "/smetkovodstvo", label: "Фактури", icon: Calculator },
      { path: "/cenovnici", label: "Ценовници", icon: Tags },
    ],
  },
  {
    id: "purchase",
    label: "Набавка",
    items: [
      { path: "/nabavka", label: "Набавка и добавувачи", icon: ShoppingCart },
      { path: "/priemnici", label: "Приемници", icon: ClipboardCheck },
      { path: "/vlezni-fakturi", label: "Влезни фактури", icon: FileInput },
    ],
  },
  {
    id: "ops",
    label: "Производство и склад",
    items: [
      { path: "/proizvodstvo", label: "Производство", icon: Factory },
      { path: "/sklad", label: "Склад", icon: Warehouse },
      { path: "/kvalitet", label: "Квалитет и одржување", icon: ShieldCheck },
      { path: "/katalog", label: "Каталог", icon: BookOpen },
    ],
  },
  {
    id: "finance",
    label: "Финансии",
    items: [
      { path: "/finansii", label: "Финансии", icon: Landmark },
      { path: "/sredstva", label: "Основни средства", icon: Building2 },
      { path: "/vraboteni", label: "Вработени и плати", icon: Contact },
      { path: "/izvestai", label: "Извештаи", icon: BarChart3 },
    ],
  },
  {
    id: "admin",
    label: "Систем",
    items: [{ path: "/podesuvanja", label: "Подесувања", icon: Settings }],
  },
];

const flatNav = navGroups.flatMap((g) => g.items);
/** Делот од менито на кој му припаѓа страницата: /klienti/12 е во „Клиенти и нарачки“. */
const navFor = (pathname: string) => flatNav.find((n) => n.path === pathname || (n.path !== "/" && pathname.startsWith(`${n.path}/`)));

const HEADER_ICON = "size-11 shrink-0 text-inherit hover:bg-sidebar-accent hover:text-sidebar-accent-foreground lg:size-9 lg:text-muted-foreground lg:hover:bg-accent lg:hover:text-foreground";

const WEEKDAYS = ["недела", "понеделник", "вторник", "среда", "четврток", "петок", "сабота"];
const longToday = () => {
  const d = new Date();
  return `${WEEKDAYS[d.getDay()]}, ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
};

export default function Layout({ children }: { children: React.ReactNode }) {
  const { data: me } = trpc.appUsers.appUsersMe.useQuery();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Јазичето на прелистувачот го кажува делот, за да се распознаваат повеќе отворени прозорци
  const here = navFor(location.pathname);
  const pageName = here?.label;
  useEffect(() => {
    document.title = pageName ? `${pageName} · Serafimoski Tech` : "Serafimoski Tech ERP";
  }, [pageName]);
  const { user, logout } = useAuth();
  const role = (me?.role ?? "admin") as string;
  const userName = me?.name || user?.name || "Корисник";

  return (
    <div className="flex h-screen bg-sidebar supports-[height:100dvh]:h-dvh">
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 bg-black/60 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-[17rem] shrink-0 flex-col bg-sidebar text-sidebar-foreground transition-transform duration-200 lg:static lg:w-60 lg:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="shrink-0 px-5 pt-5 lg:pt-4">
          <div className="flex items-center justify-between gap-2 pb-4 lg:pb-3">
            <img src="/logo.png?v=3" alt="Serafimoski Tech" className="h-auto w-full max-w-[168px] object-contain" />
            <button
              className="-mr-2 grid size-10 shrink-0 place-items-center rounded-md text-sidebar-muted hover:text-sidebar-accent-foreground lg:hidden"
              onClick={() => setSidebarOpen(false)}
              aria-label="Затвори мени"
            >
              <X className="size-5" />
            </button>
          </div>
          <div className="temper h-[3px] rounded-full" />
        </div>

        <nav
          aria-label="Главно мени"
          className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 pt-3 lg:py-2 [scrollbar-color:rgb(var(--sidebar-border))_transparent] [scrollbar-width:thin]"
        >
          {navGroups.map((group) => {
            const items = group.items.filter((item) => canSeeMenu(role, item.path));
            if (!items.length) return null;
            return (
              <div key={group.id} className={group.label ? "mt-3 lg:mt-2.5" : undefined}>
                {group.label ? (
                  <p className="px-3 pb-1 font-display text-[13px] lg:pb-0.5 font-semibold text-sidebar-muted lg:text-xs">{group.label}</p>
                ) : null}
                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive = here?.path === item.path;
                  return (
                    <Link
                      key={item.path}
                      to={item.path}
                      ref={isActive ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                      onClick={() => setSidebarOpen(false)}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(
                        "flex h-11 items-center gap-3 rounded-md px-3 text-[15px] transition-colors focus-visible:outline-sidebar-ring lg:h-[29px] lg:gap-2.5 lg:text-[13.5px]",
                        isActive
                          ? "bg-sidebar-primary font-semibold text-sidebar-primary-foreground"
                          : "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                      )}
                    >
                      <Icon className={cn("size-[18px] shrink-0 lg:size-4", isActive ? "text-primary" : "text-sidebar-muted")} strokeWidth={1.75} />
                      <span className="flex-1 whitespace-nowrap">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-2 border-t border-sidebar-border px-5 py-3 lg:py-2.5">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium text-sidebar-accent-foreground">{userName}</p>
            <p className="truncate text-xs text-sidebar-muted">{ROLES[(me?.role ?? "viewer") as Role]?.label ?? "Преглед"}</p>
          </div>
          <button
            type="button"
            className="-mr-2 flex h-9 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] text-sidebar-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            onClick={() => { if (me?.gate) void appLogout(); else logout(); }}
          >
            <LogOut className="size-4" strokeWidth={1.75} />
            Одјава
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background lg:my-2 lg:mr-2 lg:rounded-xl">
        <header className="shrink-0 bg-sidebar text-sidebar-foreground lg:bg-transparent lg:text-foreground">
          <div className="flex h-14 items-center gap-1 px-2 lg:h-[4.25rem] lg:gap-4 lg:px-6">
            <button className="grid size-11 shrink-0 place-items-center rounded-md lg:hidden" onClick={() => setSidebarOpen(true)} aria-label="Отвори мени">
              <Menu className="size-6" strokeWidth={1.75} />
            </button>
            <Link to="/" className="min-w-0 lg:hidden" aria-label="Контролна табла">
              <img src="/logo.png?v=3" alt="Serafimoski Tech" className="h-[22px] w-auto object-contain" />
            </Link>
            <button
              onClick={() => setSearchOpen(true)}
              aria-label="Пребарај сè"
              className="ml-auto grid size-11 shrink-0 place-items-center rounded-md lg:ml-0 lg:flex lg:h-10 lg:w-full lg:max-w-md lg:shrink lg:gap-2.5 lg:border lg:border-input lg:bg-card lg:px-3 lg:text-sm lg:text-muted-foreground lg:transition-colors lg:hover:border-gray-400"
            >
              <Search className="size-5 lg:size-4" strokeWidth={1.75} />
              <span className="hidden min-w-0 flex-1 truncate text-left lg:block">Пребарај клиент, понуда, фактура, материјал…</span>
              <kbd className="hidden rounded border bg-muted px-1.5 py-0.5 font-sans text-xs text-muted-foreground lg:block">Ctrl K</kbd>
            </button>
            <span className="ml-auto hidden whitespace-nowrap text-[13px] text-muted-foreground lg:block">{longToday()}</span>
            <div className="flex shrink-0 items-center lg:gap-1">
              {canSeeMenu(role, "/zadaci") && <NotificationBell className={HEADER_ICON} />}
              <ThemeToggle className={HEADER_ICON} />
            </div>
          </div>
          <div className="temper h-[3px] lg:hidden" />
        </header>

        {/* relative: скриените полиња од паѓачките листи остануваат во површината што се лизга */}
        <main className="relative flex-1 overflow-auto p-4 lg:px-6 lg:pb-8 lg:pt-1">
          {me && me.gate === false && me.role === "admin" && (
            <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-red-200 bg-red-50 py-2 pl-3.5 pr-2 text-sm text-red-900">
              <ShieldCheck className="size-4 shrink-0" />
              <span className="min-w-[12rem] flex-1">Апликацијата е <b>отворена за секој што ја има адресата</b> — без најава. Додај администратор со код.</span>
              <button className="h-8 rounded-md border border-red-300 bg-white px-3 text-[13px] font-medium transition-colors hover:bg-red-100" onClick={() => navigate("/podesuvanja?tab=users")}>Додај администратор</button>
            </div>
          )}
          {children}
        </main>
      </div>

      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
    </div>
  );
}
