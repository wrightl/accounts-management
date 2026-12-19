import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/*
 * The parts of a list page, top to bottom:
 *
 *   PageHeader → notices → SummaryStrip → ViewTabs → filter bar →
 *   ListResultsBar → table → ListPagination
 *
 * Anything above the filter bar ignores the filters: the SummaryStrip says
 * where the company stands. Anything below follows them: the ListResultsBar
 * counts and totals what the filters match.
 */

/** Classes for the box round a list's filters, so every filter bar looks the same. */
export function filterBarClasses(className?: string): string {
  return cn("grid gap-3 rounded-xl border border-border bg-surface p-4", className);
}

/** The muted link at the end of a filter bar that clears every filter. */
export function ClearFiltersLink({
  href,
  active,
  scroll,
}: {
  href: string;
  active: boolean;
  scroll?: boolean;
}) {
  if (!active) return null;
  return (
    <Link
      href={href}
      scroll={scroll}
      className="text-sm text-muted hover:text-foreground hover:underline"
    >
      Clear filters
    </Link>
  );
}

const tones = {
  success: "text-success",
  warning: "text-warning",
  destructive: "text-destructive",
} as const;

/** One figure in a SummaryStrip. A figure with `href` links to the rows behind it. */
export function Figure({
  label,
  value,
  note,
  href,
  tone,
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  href?: string;
  tone?: keyof typeof tones;
}) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={cn("font-display text-xl tabular-nums", tone && tones[tone])}>
        {href ? (
          <Link
            href={href}
            className="underline decoration-navy/30 underline-offset-4 hover:decoration-navy"
          >
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
      {note ? <dd className="text-xs text-muted">{note}</dd> : null}
    </div>
  );
}

/**
 * The page's key figures, in one card above the filters. They don't follow
 * the filters. Give it two to five Figures; leave it out when none are worth
 * showing, and when the page has no records yet.
 */
export function SummaryStrip({
  children,
  label = "Key figures",
  className,
}: {
  children: ReactNode;
  label?: string;
  className?: string;
}) {
  return (
    <Card className={cn("mt-6", className)}>
      <dl
        aria-label={label}
        className="grid grid-cols-2 gap-4 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]"
      >
        {children}
      </dl>
    </Card>
  );
}

export type ViewTab = { label: ReactNode; href: string; current: boolean };

/** Fixed views of a list (All / Pending / Paid), above its filter bar. */
export function ViewTabs({
  tabs,
  label,
  className,
}: {
  tabs: ViewTab[];
  /** What the tabs choose between, for screen readers: "Run status". */
  label: string;
  className?: string;
}) {
  return (
    <nav aria-label={label} className={cn("mt-6 flex flex-wrap gap-2", className)}>
      {tabs.map((tab) => (
        <Link
          key={tab.href}
          href={tab.href}
          scroll={false}
          aria-current={tab.current ? "page" : undefined}
          className={buttonClasses(tab.current ? "secondary" : "ghost", "text-sm")}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The line above a list's table: how many records the filters match and what
 * they add up to, across every page. Controls for the whole list (view
 * toggle, bulk actions) go in `actions`, on the right. Put it first inside
 * the list's container. Hidden when nothing matches, since the empty state
 * says so.
 */
export function ListResultsBar({
  count,
  noun,
  plural = `${noun}s`,
  filtered,
  total,
  notInTotal,
  detail,
  actions,
  className,
}: {
  count: number;
  /** One record: "expense". */
  noun: string;
  /** More than one, when adding "s" is wrong: "queries". */
  plural?: string;
  /** True when filters or a view narrow the list. */
  filtered: boolean;
  /** What the matching records add up to. */
  total?: ReactNode;
  /** Records counted but left out of the total: "2 void". */
  notInTotal?: ReactNode;
  /** Figures that don't fit "totalling…", shown after a colon instead. */
  detail?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  if (count === 0 && !actions) return null;
  return (
    <div className={cn("mb-3 flex flex-wrap items-center justify-between gap-3", className)}>
      {count > 0 ? (
        <p className="text-sm text-muted" aria-live="polite">
          <span className="font-medium text-foreground tabular-nums">{count}</span>{" "}
          {count === 1 ? noun : plural}
          {filtered ? (count === 1 ? " matches these filters" : " match these filters") : ""}
          {total != null ? (
            <>
              , totalling <span className="font-medium text-foreground tabular-nums">{total}</span>
              {notInTotal ? <>, not counting {notInTotal}</> : null}
            </>
          ) : null}
          {detail != null ? <>: {detail}</> : null}
        </p>
      ) : (
        <span />
      )}
      {actions ? <div className="flex flex-wrap items-center gap-3">{actions}</div> : null}
    </div>
  );
}
