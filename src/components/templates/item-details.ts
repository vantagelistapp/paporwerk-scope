import { formatMoney } from "@/lib/calc/decimal";
import type { TemplateItem } from "@/lib/templates/system";
import { unitShort } from "@/components/scope/types";

/** What an item says beyond its one-line work description. */
export function itemDetails(i: TemplateItem): { label: string; text: string }[] {
  const out: { label: string; text: string }[] = [];
  if (i.materialSpec) out.push({ label: "Material", text: i.materialSpec });
  if (i.laborDescription) out.push({ label: "Labor", text: i.laborDescription });
  if (i.assumptions) out.push({ label: "Assumes", text: i.assumptions });
  if (i.exclusions) out.push({ label: "Excludes", text: i.exclusions });
  if (i.notes) out.push({ label: "Note", text: i.notes });
  const unit = i.unit ? ` / ${unitShort(i.unit)}` : "";
  if (i.materialUnitCost) out.push({ label: "Default material", text: `${formatMoney(i.materialUnitCost)}${unit}` });
  if (i.laborUnitCost) out.push({ label: "Default labor", text: `${formatMoney(i.laborUnitCost)}${unit}` });
  return out;
}

