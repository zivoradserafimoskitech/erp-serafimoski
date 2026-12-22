import { cn } from "@/lib/utils";

/** Стругано лице: светлината на метал што се обработува во круг. */
const FACE = (turn: number) =>
  `repeating-radial-gradient(circle, rgb(34 14 34 / 0.05) 0 1px, transparent 1px 4px),
   conic-gradient(from ${turn}deg, #b9b3bd, #f6f4f7 7%, #cfcad2 13%, #8f8893 24%, #c8c2cb 33%, #fbfafb 41%, #bdb6c1 48%, #847c88 60%, #b5aeb9 70%, #efecf0 80%, #a59eaa 90%, #b9b3bd)`;

/** Трага од ласерот околу отворот: најжешко до работ (светлосина), па сина, сливова, бронза и сламена. */
const TINT = (edge: number) =>
  `radial-gradient(closest-side, rgb(var(--sidebar-background)) ${edge}%, rgb(34 14 34 / 0.9) ${edge + 0.8}%, rgb(159 200 238 / 0.92) ${edge + 2}%, rgb(61 113 184 / 0.92) ${edge + (100 - edge) * 0.24}%, rgb(75 75 152 / 0.9) ${edge + (100 - edge) * 0.38}%, rgb(113 54 95 / 0.86) ${edge + (100 - edge) * 0.5}%, rgb(156 77 58 / 0.8) ${edge + (100 - edge) * 0.6}%, rgb(205 138 52 / 0.72) ${edge + (100 - edge) * 0.71}%, rgb(236 194 106 / 0.5) ${edge + (100 - edge) * 0.83}%, rgb(236 194 106 / 0) 100%)`;

const BOLTS = Array.from({ length: 8 }, (_, i) => {
  const a = ((i * 45 + 22.5) * Math.PI) / 180;
  return { left: 50 + 37.5 * Math.cos(a), top: 50 + 37.5 * Math.sin(a) };
});

/** Челична прирабница со ласерски сечени отвори. Само за екраните за најава. */
export default function SteelFlange({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn("pointer-events-none aspect-square select-none rounded-full", className)}
      style={{ background: FACE(18), boxShadow: "inset 0 0 0 2px rgb(255 255 255 / 0.55), inset 0 0 0 7px rgb(34 14 34 / 0.14), inset 0 -30px 70px rgb(34 14 34 / 0.35), 0 40px 90px rgb(0 0 0 / 0.5)" }}>
      {/* издигнато заптивно лице */}
      <div className="absolute inset-[26%] rounded-full" style={{ background: FACE(64), boxShadow: "0 0 0 2px rgb(255 255 255 / 0.4), 0 14px 34px rgb(34 14 34 / 0.45)" }} />
      <div className="absolute inset-[29%] rounded-full" style={{ background: TINT(74) }} />
      {BOLTS.map((b) => (
        <div key={b.left + b.top} className="absolute size-[18%] -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: `${b.left}%`, top: `${b.top}%`, background: TINT(56) }} />
      ))}
    </div>
  );
}
