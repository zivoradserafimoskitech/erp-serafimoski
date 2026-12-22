import { useState } from "react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { cn, formatDate, formatDateTime } from "@/lib/utils";
import { useRole } from "@/lib/use-role";
import { Copy, Link2 } from "lucide-react";

/** Таен линк со кој клиентот сам ги гледа нарачките и фактурите и праќа барање за понуда. */
export default function PortalTab({ customerId }: { customerId: number }) {
  const utils = trpc.useUtils();
  const { can } = useRole();
  const { data } = trpc.crm.portalLinks.useQuery({ customerId });
  const [fresh, setFresh] = useState<string | null>(null);
  const create = trpc.crm.portalLinkCreate.useMutation({ onSuccess: (r) => { setFresh(`${window.location.origin}${r.path}`); utils.crm.portalLinks.invalidate(); }, onError: (e) => toast.error(e.message) });
  const revoke = trpc.crm.portalLinkRevoke.useMutation({ onSuccess: () => utils.crm.portalLinks.invalidate(), onError: (e) => toast.error(e.message) });
  const copy = () => { navigator.clipboard?.writeText(fresh!).then(() => toast.success("Линкот е копиран"), () => toast.error("Означи го линкот и копирај го рачно")); };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Портал за клиентот</CardTitle>
        <CardDescription className="max-w-[80ch]">
          Со таен линк, без лозинка, клиентот гледа докле се неговите нарачки, фактурите и колку е неплатено, и сертификатите за материјал. Може и да прати барање за понуда со цртеж: тоа влегува во „Потенцијални продажби“ како ново барање.
          Линкот важи една година, а може да се поништи во секое време.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {can("crm.portalLinkCreate") && <Button disabled={create.isPending} onClick={() => create.mutate({ customerId, days: 365 })}><Link2 className="h-4 w-4 mr-1.5" />Нов линк</Button>}
        {fresh && (
          <div className="space-y-2 rounded-md border border-emerald-200 bg-emerald-50 p-3">
            <p className="text-emerald-800">Копирај го сега и прати му го на клиентот. Подоцна не може повторно да се види.</p>
            <div className="flex gap-2"><Input readOnly className="bg-card font-mono text-xs" aria-label="Линк за порталот" value={fresh} onFocus={(e) => e.target.select()} />
              <Button variant="outline" onClick={copy}><Copy className="h-4 w-4 mr-1.5" />Копирај</Button></div>
          </div>
        )}
        {!data?.length ? <p className="text-gray-400">Уште нема направено линк за овој клиент</p> : (
          <ul className="divide-y">
            {data.map((l) => {
              const expired = !!l.expiresAt && new Date(l.expiresAt) < new Date();
              return (
                <li key={l.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 py-2", (l.revokedAt || expired) && "is-off")}>
                  <span className="min-w-0 flex-1">
                    Направен {formatDate(l.createdAt)}{l.createdBy ? ` · ${l.createdBy}` : ""}
                    <span className="block text-[13px] text-muted-foreground">{l.revokedAt ? `поништен ${formatDate(l.revokedAt)}` : expired ? `истечен ${formatDate(l.expiresAt)}` : `${l.lastUsedAt ? `последно отворен ${formatDateTime(l.lastUsedAt)}` : "клиентот уште не го отворил"} · важи до ${formatDate(l.expiresAt)}`}</span>
                  </span>
                  {!l.revokedAt && !expired && can("crm.portalLinkRevoke") && <Button size="sm" variant="ghost" className="text-red-600" onClick={() => { if (confirm("Да се поништи линкот? Клиентот повеќе нема да може да го отвори.")) revoke.mutate({ id: l.id }); }}>Поништи</Button>}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
