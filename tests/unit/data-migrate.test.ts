import { describe, expect, it, vi } from "vitest";
import {
  assertMigrationRegistry,
  DATA_MIGRATE_LOCK_KEY,
  DataMigrationError,
} from "@/db/data-migrate";
import type { DataMigration } from "@/db/data-migrations/types";

// Registered migrations import server modules (0007 uses the secret box).
vi.mock("server-only", () => ({}));

describe("data-migrate helpers", () => {
  it("exports a stable advisory lock key", () => {
    expect(DATA_MIGRATE_LOCK_KEY).toBe(872_014_01);
  });

  it("accepts a contiguous registry matching file ids", () => {
    const migrations: DataMigration[] = [
      { id: "0001_a", up: async () => {} },
      { id: "0002_b", up: async () => {} },
    ];
    expect(() =>
      assertMigrationRegistry(migrations, ["0001_a", "0002_b"]),
    ).not.toThrow();
  });

  it("rejects unregistered files", () => {
    const migrations: DataMigration[] = [
      { id: "0001_a", up: async () => {} },
    ];
    expect(() =>
      assertMigrationRegistry(migrations, ["0001_a", "0002_orphan"]),
    ).toThrow(DataMigrationError);
  });
});
