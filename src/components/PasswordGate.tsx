import { useEffect, useState, type ReactNode } from "react";
import { login, remember } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import SteelFlange from "@/components/SteelFlange";

type AuthCheck = {
  ok: boolean;
  gate?: boolean;
  needsSetup?: boolean;
  message?: string;
  name?: string;
  role?: string;
  token?: string;
  wait?: number;
};

async function authCheck(password = ""): Promise<AuthCheck> {
  const res = await fetch("/api/auth-check", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(password ? {} : {}) },
    body: JSON.stringify({ password }),
  });
  return res.json().catch(() => ({ ok: false }));
}

async function createFirstAdmin(name: string, passcode: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await fetch("/api/setup-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, passcode }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) return { ok: false, message: data.message ?? "Неуспешно создавање на администратор" };
    return { ok: true };
  } catch {
    return { ok: false, message: "Серверот не е достапен" };
  }
}

/** Заедничка рамка за најава и прво подесување: слика лево (на телефон горе), формулар десно. */
function GateScreen({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background supports-[height:100dvh]:min-h-dvh lg:flex-row">
      <div className="relative isolate h-60 shrink-0 overflow-hidden bg-sidebar sm:h-72 lg:h-auto lg:w-[56%]">
        <SteelFlange className="absolute left-[34%] top-[5.5rem] -z-10 w-[34rem] sm:w-[44rem] lg:left-[12%] lg:top-[24%] lg:w-[118%]" />
        <img src="/logo.png?v=3" alt="Serafimoski Tech" className="m-6 h-9 w-auto lg:m-10 lg:h-12" onError={(e) => ((e.target as HTMLImageElement).style.display = "none")} />
      </div>
      <div className="temper h-1 shrink-0 lg:h-auto lg:w-1 lg:[background-image:linear-gradient(180deg,#ecc26a,#cd8a34_18%,#9c4d3a_35%,#71365f_51%,#4b4b98_68%,#3d71b8_84%,#8fbce8)]" />
      <div className="flex flex-1 items-start justify-center px-6 py-10 lg:items-center">{children}</div>
    </div>
  );
}

/**
 * Најава — fail-safe затворена по подразбирање.
 * Ако нема APP_PASSWORD ниту админ → setup екран за прв администратор.
 */
export function PasswordGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<"checking" | "locked" | "setup" | "open">("checking");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [setupName, setSetupName] = useState("Администратор");
  const [setupCode, setSetupCode] = useState("");
  const [setupCode2, setSetupCode2] = useState("");
  const [busy, setBusy] = useState(false);

  const verify = async (candidate: string | null) => {
    try {
      const d = await authCheck(candidate ?? "");
      if (d.needsSetup) {
        setState("setup");
        if (d.message) setErr(d.message);
        return false;
      }
      if (!d.gate || d.ok) {
        if (d.ok && d.token) remember(d);
        setState("open");
        return true;
      }
      if (d.message) setErr(d.message);
      return false;
    } catch {
      setErr("Серверот не е достапен — провери ја врската");
      setState("locked");
      return false;
    }
  };

  useEffect(() => {
    verify(window.localStorage.getItem("appKey")).then((ok) => {
      if (!ok) {
        // verify веќе стави setup или locked
        setState((s) => (s === "checking" ? "locked" : s));
      }
    });
  }, []);

  if (window.location.pathname.startsWith("/portal/")) return <>{children}</>;
  if (state === "checking") return null;
  if (state === "open") return <>{children}</>;

  if (state === "setup") {
    return (
      <GateScreen>
        <form
          className="w-full max-w-sm space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setErr("");
            if (setupCode.length < 4) {
              setErr("Кодот мора да има барем 4 знаци");
              return;
            }
            if (setupCode !== setupCode2) {
              setErr("Кодовите не се совпаѓаат");
              return;
            }
            setBusy(true);
            const r = await createFirstAdmin(setupName.trim() || "Администратор", setupCode);
            setBusy(false);
            if (!r.ok) {
              setErr(r.message ?? "Грешка");
              return;
            }
            const d = await login(setupCode);
            if (d.ok) {
              setState("open");
              return;
            }
            setErr(d.message ?? "Админот е создаден — најави се со новиот код");
            setState("locked");
            setPw(setupCode);
          }}
        >
          <div>
            <h1 className="font-display text-[30px] font-semibold leading-tight">Прво подесување</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
              Системот е затворен додека нема администратор. Создај го првиот администраторски профил,
              или постави <code className="rounded bg-muted px-1 font-mono text-[13px]">APP_PASSWORD</code> во
              опкружувањето на серверот и рестартирај.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="setup-name">Име</Label>
            <Input id="setup-name" className="h-11" autoComplete="name" value={setupName} onChange={(e) => setSetupName(e.target.value)} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="setup-code">Личен код</Label>
            <Input id="setup-code" type="password" className="h-11" autoComplete="new-password" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} required minLength={4} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="setup-code2">Повтори го кодот</Label>
            <Input id="setup-code2" type="password" className="h-11" autoComplete="new-password" value={setupCode2} onChange={(e) => setSetupCode2(e.target.value)} required minLength={4} />
          </div>
          {err && <p role="alert" className="text-sm text-red-600">{err}</p>}
          <Button type="submit" size="lg" disabled={busy} className="h-11 w-full">
            {busy ? "Се создава..." : "Создај администратор"}
          </Button>
        </form>
      </GateScreen>
    );
  }

  return (
    <GateScreen>
      <form
        className="w-full max-w-sm space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setErr("");
          const d = await login(pw).catch(() => null);
          if (d?.needsSetup) {
            setState("setup");
            setErr(d.message ?? "");
            return;
          }
          if (d && (d.ok || !d.gate)) {
            setState("open");
            return;
          }
          setErr(d?.message ?? "Погрешен код — провери со администраторот");
        }}
      >
        <div>
          <h1 className="font-display text-[30px] font-semibold leading-tight">Најава</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Внеси го својот код за пристап до ERP.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gate-code">Личен код или лозинка</Label>
          <Input id="gate-code" type="password" className="h-11" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </div>
        {err && <p role="alert" className="text-sm text-red-600">{err}</p>}
        <Button type="submit" size="lg" className="h-11 w-full">Влези</Button>
      </form>
    </GateScreen>
  );
}
