import type { ReactNode } from "react";

/** Наслов и краток опис на страница, ист насекаде. */
export function PageTitle({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <div className="min-w-0">
      <h1 className="font-display text-[26px] font-semibold leading-[1.15] tracking-[-0.01em] text-foreground lg:text-[30px]">{title}</h1>
      {description ? <p className="mt-1 max-w-[80ch] text-sm text-muted-foreground">{description}</p> : null}
    </div>
  );
}

/** Наслов со копчиња десно. */
export default function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-[1_1_22rem]"><PageTitle title={title} description={description} /></div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
