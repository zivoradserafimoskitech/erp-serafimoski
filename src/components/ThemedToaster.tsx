import { useEffect, useState } from "react";
import { Toaster as Sonner } from "sonner";

const isDark = () => document.documentElement.classList.contains("dark");

/** Пораките во аголот ја следат темата на апликацијата, не само онаа на системот. */
export function Toaster() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const o = new MutationObserver(() => setDark(isDark()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => o.disconnect();
  }, []);
  return <Sonner richColors position="top-right" theme={dark ? "dark" : "light"} style={{ fontFamily: "inherit" }} />;
}
