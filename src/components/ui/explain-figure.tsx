"use client";

import Link from "next/link";
import { CircleHelp } from "lucide-react";
import { useState, useTransition } from "react";
import { explainFigureAction, type ExplainFigureResult } from "@/actions/explain";
import { buttonClasses } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TermWords } from "@/components/ui/term";
import type { FigureExplanation, FigureId } from "@/lib/explain/figure-ids";
import { formatGBP } from "@/lib/money";
import { cn } from "@/lib/utils";

/** A signed amount for the workings: taken-away lines show a minus sign. */
function signed(pence: number, first: boolean): string {
  if (first || pence === 0) return formatGBP(pence);
  return pence < 0 ? `− ${formatGBP(-pence)}` : `+ ${formatGBP(pence)}`;
}

/** The question to start the Ask box with, naming the figure and its dates. */
export function askAboutQuestion(e: FigureExplanation): string {
  const when = e.periodLabel ? ` for ${e.periodLabel}` : "";
  return `Explain my ${e.title} figure of ${formatGBP(e.valuePence)}${when}. What's behind it?`;
}

export function FigureExplanationView({
  explanation: e,
  askAvailable,
}: {
  explanation: FigureExplanation;
  askAvailable: boolean;
}) {
  return (
    <div className="space-y-5 text-sm">
      <div>
        <p className="font-display text-3xl font-semibold tabular-nums">
          {formatGBP(e.valuePence)}
        </p>
        {e.periodLabel ? <p className="mt-1 text-xs text-muted">{e.periodLabel}</p> : null}
        <p className="mt-3 text-base">{e.sentence}</p>
        <p className="mt-2 text-muted">{e.why}</p>
      </div>

      <section aria-labelledby={`${e.id}-workings`}>
        <h3 id={`${e.id}-workings`} className="font-medium">
          How it adds up
        </h3>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-6 gap-y-2">
          {e.parts.map((part, i) => (
            <div key={part.label} className="contents">
              <dt>
                {part.href ? (
                  <Link href={part.href} className="underline decoration-navy/30 underline-offset-2 hover:decoration-navy">
                    {part.label}
                  </Link>
                ) : (
                  part.label
                )}
                {part.note ? <span className="block text-xs text-muted">{part.note}</span> : null}
              </dt>
              <dd className="text-right tabular-nums">{signed(part.pence, i === 0)}</dd>
            </div>
          ))}
          <dt className="border-t border-border pt-2 font-medium">
            {e.term ? <TermWords id={e.term} /> : e.title}
          </dt>
          <dd className="border-t border-border pt-2 text-right font-medium tabular-nums">
            {formatGBP(e.valuePence)}
          </dd>
        </dl>
      </section>

      {e.notes.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
          {e.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Link href={e.source.href} className={buttonClasses("secondary")}>
          Open {e.source.label}
        </Link>
        {askAvailable ? (
          <Link
            href={`/bookkeeper?ask=${encodeURIComponent(askAboutQuestion(e))}`}
            className={buttonClasses("ghost")}
          >
            Ask a question about it
          </Link>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A help icon beside a figure that opens "where did this number come from?":
 * one plain sentence, the workings that add up to it, and links to the
 * records. Loads only when opened, so it costs nothing on the page.
 */
export function ExplainFigure({
  figure,
  period,
  label,
  className,
}: {
  figure: FigureId;
  /** The dates the figure was worked out for, when it has them: see ExplainContext. */
  period?: string;
  /** What the figure is called on screen, for the button's accessible name. */
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<ExplainFigureResult | null>(null);
  const [pending, startTransition] = useTransition();
  const title = `Where does ${label} come from?`;

  function show() {
    setOpen(true);
    // Load fresh each time: the books may have changed since it was last opened.
    startTransition(async () => {
      setResult(await explainFigureAction(figure, period));
    });
  }

  return (
    <>
      <button
        type="button"
        className={buttonClasses("ghost", cn("size-8 shrink-0 border-transparent px-0", className))}
        aria-label={title}
        title={title}
        aria-haspopup="dialog"
        onClick={show}
      >
        <CircleHelp className="h-4 w-4" aria-hidden />
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={result?.ok ? result.explanation.title : label}
        // A bottom sheet on phones and a side panel on wider screens.
        className="max-h-[85dvh] overflow-y-auto max-sm:mb-0 max-sm:rounded-b-none sm:mr-0 sm:h-dvh sm:max-h-dvh sm:rounded-r-none"
      >
        <div aria-live="polite" aria-busy={pending}>
          {pending || !result ? (
            <p className="text-sm text-muted">Working it out…</p>
          ) : result.ok ? (
            <FigureExplanationView
              explanation={result.explanation}
              askAvailable={result.askAvailable}
            />
          ) : (
            <p className="text-sm text-destructive">{result.error}</p>
          )}
        </div>
      </Dialog>
    </>
  );
}
