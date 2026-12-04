import { describe, it, expect } from "vitest";
import { appDatabaseUrl, postgresConnectionString } from "@/db/connection-string";

describe("appDatabaseUrl", () => {
  const owner = "postgresql://neondb_owner:o@ep-x-pooler.aws.neon.tech/neondb";
  const app = "postgresql://alfa_app:a@ep-x-pooler.aws.neon.tech/neondb";

  it("prefers DATABASE_URL_APP, so production runs as alfa_app beside Neon's owner URL", () => {
    expect(appDatabaseUrl({ NODE_ENV: "production", DATABASE_URL: owner, DATABASE_URL_APP: app })).toBe(app);
  });

  it("falls back to DATABASE_URL when DATABASE_URL_APP is unset or blank", () => {
    expect(appDatabaseUrl({ NODE_ENV: "development", DATABASE_URL: owner })).toBe(owner);
    expect(appDatabaseUrl({ NODE_ENV: "development", DATABASE_URL: owner, DATABASE_URL_APP: "" })).toBe(owner);
  });

  it("is undefined with no database configured", () => {
    expect(appDatabaseUrl({ NODE_ENV: "test" })).toBeUndefined();
  });
});

describe("postgresConnectionString", () => {
  it("upgrades Neon sslmode=require to verify-full without touching credentials", () => {
    expect(
      postgresConnectionString(
        "postgresql://user:p%40ss@ep-x.aws.neon.tech/neondb?sslmode=require",
      ),
    ).toBe(
      "postgresql://user:p%40ss@ep-x.aws.neon.tech/neondb?sslmode=verify-full",
    );
  });

  it("keeps extra query params when rewriting aliased modes", () => {
    expect(
      postgresConnectionString(
        "postgresql://u:p@host/db?sslmode=prefer&channel_binding=require",
      ),
    ).toBe(
      "postgresql://u:p@host/db?sslmode=verify-full&channel_binding=require",
    );
  });

  it("leaves verify-full, disable, and urls without sslmode unchanged", () => {
    expect(
      postgresConnectionString(
        "postgresql://u:p@host/db?sslmode=verify-full",
      ),
    ).toBe("postgresql://u:p@host/db?sslmode=verify-full");
    expect(
      postgresConnectionString("postgresql://u:p@host/db?sslmode=disable"),
    ).toBe("postgresql://u:p@host/db?sslmode=disable");
    expect(postgresConnectionString("postgresql://u:p@host/db")).toBe(
      "postgresql://u:p@host/db",
    );
  });

  it("does not rewrite urls that opted into libpq sslmode semantics", () => {
    const url =
      "postgresql://u:p@host/db?uselibpqcompat=true&sslmode=require";
    expect(postgresConnectionString(url)).toBe(url);
  });
});
