"use client";
import { useEffect } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui";

/** Print toolbar for the print view. Forces the light theme while printing. */
export function PrintButton({ auto = false }: { auto?: boolean }) {
  useEffect(() => {
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    root.classList.remove("dark");
    const t = auto ? window.setTimeout(() => window.print(), 400) : undefined;
    return () => {
      if (t) window.clearTimeout(t);
      if (wasDark) root.classList.add("dark");
    };
  }, [auto]);
  return (
    <Button onClick={() => window.print()} size="md">
      <Printer className="size-4" /> Print
    </Button>
  );
}
