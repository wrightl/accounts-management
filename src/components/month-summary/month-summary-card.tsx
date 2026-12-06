import { Card } from "@/components/ui/card";
import { ListenButton } from "@/components/month-summary/listen-button";

/** "Explain my month": last month in a few sentences, to read or listen to. */
export function MonthSummaryCard({
  monthName,
  text,
  className,
}: {
  monthName: string;
  text: string;
  className?: string;
}) {
  return (
    <Card className={className}>
      <section id="month-summary" aria-labelledby="month-summary-title">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="month-summary-title" className="font-display text-base font-semibold">
            Your {monthName} explained
          </h2>
          <ListenButton text={text} />
        </div>
        <p className="mt-3 max-w-3xl text-sm leading-relaxed">{text}</p>
        <p className="mt-2 text-xs text-muted">
          Earned and spent use invoice and expense dates, before VAT, as Reports does.
        </p>
      </section>
    </Card>
  );
}
