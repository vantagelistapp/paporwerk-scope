"use client";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui";

export function RetryButton() {
  return (
    <Button size="lg" className="mt-6" onClick={() => location.reload()}>
      <RotateCw className="size-5" /> Try again
    </Button>
  );
}
