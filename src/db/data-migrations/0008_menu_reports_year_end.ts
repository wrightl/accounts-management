import { and, isNotNull, sql } from "drizzle-orm";
import { companyMemberships } from "@/db/schema";
import type { DataMigration } from "./types";

/** Pages that were always in the menu and are now optional. */
const NEWLY_OPTIONAL = ["reports", "yearEnd"];

/**
 * Reports and Year end became optional menu pages. A saved menu lists the
 * optional pages someone shows, so without this everyone who had saved a menu
 * would lose both. Add them to every saved list that lacks them; people who
 * never saved one (null) already see everything.
 */
export const migration: DataMigration = {
  id: "0008_menu_reports_year_end",
  async up(ctx) {
    const added = sql`ARRAY[${sql.join(
      NEWLY_OPTIONAL.map((f) => sql`${f}`),
      sql`, `,
    )}]::text[]`;
    // Every membership, across companies: this changes each person's own
    // menu choice, never company records.
    await ctx.db
      .update(companyMemberships)
      .set({
        menuFeatures: sql`ARRAY(SELECT DISTINCT unnest(${companyMemberships.menuFeatures} || ${added}))`,
      })
      .where(
        and(
          isNotNull(companyMemberships.menuFeatures),
          sql`NOT (${companyMemberships.menuFeatures} @> ${added})`,
        ),
      );
  },
};
