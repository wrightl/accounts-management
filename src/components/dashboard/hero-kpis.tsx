import Link from "next/link";
import { Card, CardTitle, CardValue } from "@/components/ui/card";
import type { HeroKpi } from "@/lib/dashboard/queries";
import { cn } from "@/lib/utils";
import { ExplainFigure } from "@/components/ui/explain-figure";
import { TermWords } from "@/components/ui/term";
import type { FigureId } from "@/lib/explain/figure-ids";
import type { PlainWordId } from "@/lib/plain-words";

/** Headline titles that have everyday words when plain language is on. */
const HERO_TERMS: Partial<Record<string, PlainWordId>> = {
  outstanding: "outstanding",
  pipeline: "pipeline",
};

/** The explanation behind each headline figure. */
const HERO_FIGURES: Record<HeroKpi["key"], FigureId> = {
  collected: "dashboard.collected",
  outstanding: "dashboard.outstanding",
  profit: "dashboard.profit",
  pipeline: "dashboard.pipeline",
};

const lineTone = {
  up: "text-success",
  down: "text-destructive",
  flat: "text-muted",
} as const;

/** The four headline figures: a title, the figure and one plain-English line. */
export function HeroKpis({ heroes, period }: { heroes: HeroKpi[]; period?: string }) {
  return (
    <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {heroes.map((hero) => (
        <Card
          key={hero.key}
          // Simple view keeps the three figures about money in and out.
          className={cn(
            "relative h-full transition-colors hover:bg-wash/40",
            hero.key === "pipeline" && "full-only",
          )}
        >
          <div className="flex items-start justify-between gap-2">
            <CardTitle>
              {/* The whole card opens the list; the explain button sits above it. */}
              <Link href={hero.href} className="after:absolute after:inset-0 after:content-['']">
                {HERO_TERMS[hero.key] ? <TermWords id={HERO_TERMS[hero.key]!} /> : hero.title}
              </Link>
            </CardTitle>
            <ExplainFigure
              figure={HERO_FIGURES[hero.key]}
              period={period}
              label={hero.title}
              className="relative z-10 -mr-2 -mt-1"
            />
          </div>
          <CardValue
            className={cn("text-3xl", hero.accent === "destructive" && "text-destructive")}
          >
            {hero.value}
          </CardValue>
          <p className={cn("mt-2 text-sm", lineTone[hero.line.direction])}>
            {hero.line.label}
          </p>
        </Card>
      ))}
    </div>
  );
}
