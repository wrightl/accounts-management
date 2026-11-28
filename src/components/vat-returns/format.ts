import { formatGBP } from "@/lib/money";

/** A box figure: pounds and pence for Boxes 1 to 5, whole pounds for 6 to 9. */
export function formatBox(value: number, unit: "pence" | "pounds"): string {
  if (unit === "pence") return formatGBP(value);
  const sign = value < 0 ? "-" : "";
  return `${sign}£${new Intl.NumberFormat("en-GB").format(Math.abs(value))}`;
}

export const PERIOD_STATUS_LABEL = {
  in_progress: "In progress",
  open: "To file",
  filed: "Filed",
} as const;

export const PERIOD_STATUS_STYLE = {
  in_progress: "bg-wash text-muted",
  open: "bg-accent/30 text-navy",
  filed: "bg-success/15 text-success",
} as const;
