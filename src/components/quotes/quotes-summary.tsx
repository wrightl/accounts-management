"use client";

import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { Card, CardTitle } from "@/components/ui/card";
import type { QuotesSummaryData } from "@/lib/quotes/summary";

const SLICE_COLORS = [
  "var(--periwinkle)",
  "var(--destructive)",
  "var(--accent)",
  "var(--navy)",
  "var(--muted)",
  "#94a3b8",
  "#64748b",
];

/**
 * The quotes list's breakdown, folded away under the table: decline reasons,
 * quotes by status and a few details, for the quotes the filters match.
 * The headline figures are the page's SummaryStrip and results bar.
 */
export function QuotesBreakdown({ summary }: { summary: QuotesSummaryData }) {
  if (summary.totalCount === 0) return null;

  const chartData = summary.declineReasons.map((slice) => ({
    name: slice.category,
    value: slice.count,
    percent: slice.percent,
    grossFormatted: slice.grossFormatted,
  }));

  return (
    <details className="group mt-8">
      <summary className="cursor-pointer select-none font-display text-lg font-semibold">
        Breakdown
        <span className="ml-2 text-sm font-normal text-muted">
          {summary.filtersActive
            ? "of the quotes these filters match"
            : "of all quotes"}
        </span>
      </summary>
      <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {chartData.length > 0 ? (
          <Card>
            <CardTitle>Decline reasons</CardTitle>
            <div className="mt-4 h-44">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={chartData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={48}
                    outerRadius={72}
                    paddingAngle={2}
                  >
                    {chartData.map((entry, index) => (
                      <Cell
                        key={entry.name}
                        fill={SLICE_COLORS[index % SLICE_COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(_value, _name, item) => {
                      const payload = item?.payload as
                        (typeof chartData)[number] | undefined;
                      return [
                        `${payload?.value ?? 0} (${payload?.percent ?? 0}%) · ${payload?.grossFormatted ?? ""}`,
                        payload?.name ?? "",
                      ];
                    }}
                    contentStyle={{
                      borderRadius: "12px",
                      border: "1px solid var(--border)",
                      background: "var(--surface)",
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <ul className="mt-3 space-y-1.5 text-sm">
              {summary.declineReasons.map((row, index) => (
                <li
                  key={row.category}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="flex items-center gap-2 text-muted">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{
                        background: SLICE_COLORS[index % SLICE_COLORS.length],
                      }}
                    />
                    {row.category}
                  </span>
                  <span className="tabular-nums">
                    {row.count}
                    <span className="ml-2 text-muted">
                      {row.grossFormatted}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <Card>
          <CardTitle>By status</CardTitle>
          <ul className="mt-3 space-y-2 text-sm">
            {summary.byStatus.map((row) => (
              <li
                key={row.status}
                className="flex items-center justify-between gap-2"
              >
                <span className="text-muted">{row.label}</span>
                <span className="text-right tabular-nums">
                  {row.count}
                  <span className="ml-2 text-muted">{row.grossFormatted}</span>
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardTitle>Details</CardTitle>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt className="text-muted">Sent</dt>
              <dd className="tabular-nums">{summary.sentCount}</dd>
            </div>
            {summary.expiringSoonCount > 0 ? (
              <div className="flex justify-between gap-2">
                <dt className="text-muted">Expiring within 30 days</dt>
                <dd className="tabular-nums text-warning">
                  {summary.expiringSoonCount}
                </dd>
              </div>
            ) : null}
            {summary.largestQuote ? (
              <div className="flex justify-between gap-2 border-t border-border pt-2">
                <dt className="text-muted">Largest quote</dt>
                <dd className="text-right">
                  <span className="block font-medium">
                    {summary.largestQuote.number}
                  </span>
                  <span className="tabular-nums text-muted">
                    {summary.largestQuote.grossFormatted}
                  </span>
                </dd>
              </div>
            ) : null}
          </dl>
        </Card>
      </div>
    </details>
  );
}
