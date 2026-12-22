import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Едноставна табела внатре во картичка. На тесен екран се лизга настрана сама, а не целата страница. */
export function PlainTable({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full text-sm [&_td+td]:pl-3 [&_th+th]:pl-3 [&_th]:whitespace-nowrap [&_td.tabular-nums]:whitespace-nowrap", className)}>{children}</table>
    </div>
  );
}
