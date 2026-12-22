import { useState } from "react";
import { cn, todayIso } from "@/lib/utils";
import { ActivityLinks, day, DoneButton, type ActivityRow } from "./shared";
import { TaskDialog } from "./TaskDialog";

/** Една задача во листа: кругче за завршување, што треба, за кого и до кога. Клик на текстот ја отвора. */
export function TaskRow({ t, showAssignee }: { t: ActivityRow; showAssignee?: boolean }) {
  const [open, setOpen] = useState(false);
  const today = todayIso();
  const late = !!t.dueDate && t.dueDate < today;
  return (
    <li className="flex items-start gap-3 py-2.5">
      <DoneButton a={t} />
      <div className="min-w-0 flex-1">
        <button type="button" className="block text-left text-sm hover:text-primary" onClick={() => setOpen(true)}>{t.subject}</button>
        <p className="text-xs text-muted-foreground">
          <ActivityLinks a={t} />
          {showAssignee && <>{t.customerId ? " · " : ""}{t.assignee ?? "без извршител"}</>}
        </p>
      </div>
      <span className={cn("shrink-0 whitespace-nowrap text-[13px] tabular-nums", late ? "font-semibold text-red-600" : "text-muted-foreground")}>
        {!t.dueDate ? "без рок" : t.dueDate === today ? "денес" : day(t.dueDate)}
      </span>
      {open && <TaskDialog row={t} onClose={() => setOpen(false)} />}
    </li>
  );
}
