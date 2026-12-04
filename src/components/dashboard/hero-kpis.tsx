import Link from "next/link";
import { Card, CardTitle, CardValue } from "@/components/ui/card";
import type { HeroKpi } from "@/lib/dashboard/queries";
import { cn } from "@/lib/utils";
import { TermWords } from "@/components/ui/term";
import type { PlainWordId } from "@/lib/plain-words";

/** Headline titles that have everyday words when plain language is on. */
const HERO_TERMS: Partial<Record<string, PlainWordId>> = {
  outstanding: "outstanding",
  pipeline: "pipeline",
};

const lineTone = {
  up: "text-success",
  down: "text-destructive",
  flat: "text-muted",
} as const;

/** The four headline figures: a title, the figure and one plain-English line. */
export function HeroKpis({ heroes }: { heroes: HeroKpi[] }) {
  return (
    <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {heroes.map((hero) => (
        <Link
          key={hero.key}
          href={hero.href}
          // Simple view keeps the three figures about money in and out.
          className={cn("block", hero.key === "pipeline" && "full-only")}
        >
          <Card className="h-full transition-colors hover:bg-wash/40">
            <CardTitle>
              {HERO_TERMS[hero.key] ? <TermWords id={HERO_TERMS[hero.key]!} /> : hero.title}
            </CardTitle>
            <CardValue
              className={cn("text-3xl", hero.accent === "destructive" && "text-destructive")}
            >
              {hero.value}
            </CardValue>
            <p className={cn("mt-2 text-sm", lineTone[hero.line.direction])}>
              {hero.line.label}
            </p>
          </Card>
        </Link>
      ))}
    </div>
  );
}
