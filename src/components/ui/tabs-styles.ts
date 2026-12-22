/**
 * Изглед на јазичиња, заеднички за Tabs и PageTabs.
 * line  – делови на страница: линија на широк екран, а блок од плочки кога нема место во еден ред (телефон, таблет)
 * plate – избор внатре во прозорец или картичка
 */
export const tabListLine =
  "flex w-full flex-wrap gap-1 rounded-lg border bg-muted p-1 sm:w-fit sm:max-w-full xl:w-full xl:max-w-none xl:items-end xl:gap-y-0 xl:rounded-none xl:border-0 xl:border-b xl:bg-transparent xl:p-0";
export const tabListPlate = "inline-flex w-fit max-w-full flex-wrap items-center rounded-md bg-muted p-[3px]";

const base =
  "relative inline-flex items-center justify-center gap-1.5 whitespace-nowrap text-sm font-medium text-gray-600 transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground [&>svg]:mx-0 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-gray-400 [&>svg]:data-[state=active]:text-primary";

// Активното јазиче го носи потписот на изгледот: преливот на загреан челик
export const tabLine = `${base} h-10 flex-auto rounded-md px-3 after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:rounded-full after:opacity-0 after:transition-opacity after:temper data-[state=active]:bg-card data-[state=active]:shadow-xs data-[state=active]:after:opacity-100 xl:flex-none xl:rounded-b-none xl:after:inset-x-2 xl:after:-bottom-px xl:data-[state=active]:bg-transparent xl:data-[state=active]:shadow-none`;
export const tabPlate = `${base} h-8 rounded px-3 data-[state=active]:bg-card data-[state=active]:shadow-sm`;
