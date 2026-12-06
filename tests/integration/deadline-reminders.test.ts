import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, type TestDatabase } from "@/db/pglite";
import { setTestDb, type Database } from "@/db";
import { auditLog, companies, notifications, users } from "@/db/schema";
import { seedCompany } from "@/lib/test/seed-company";
import { todayIsoDate } from "@/lib/dates";
import { addDays } from "@/lib/ledger/corporation-tax";
import { nextMonday } from "@/lib/deadlines/effort";
import { scanUpcomingDeadlines } from "@/lib/deadlines/notify";
import { loadReminderSteps, saveReminderSteps, snoozeReminder } from "@/lib/deadlines/reminders";
import { saveUserChannelOverrides } from "@/lib/notifications/prefs";
import { calendarForToken } from "@/lib/calendar/feeds";
import { saveDeadlineReminderSteps, snoozeDeadlineReminder } from "@/actions/deadline-reminders";
import { createCalendarLink, stopCalendarLink } from "@/actions/calendar-feed";
import { GET } from "@/app/api/calendar/[token]/route";
import { sendEmail } from "@/lib/email";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), unstable_cache: <T,>(fn: T) => fn }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: vi.fn(async () => ({ userId: "user_clerk_reminders", sessionClaims: {} })),
  currentUser: vi.fn(async () => ({
    primaryEmailAddress: { emailAddress: "ada@example.com" },
    firstName: "Ada",
    lastName: "Director",
    publicMetadata: {},
  })),
}));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn(async () => ({ id: "email_1" })) }));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDatabase;
let companyId: string;
let userId: string;

beforeEach(async () => {
  vi.mocked(sendEmail).mockClear();
  ctx = await createTestDb();
  db = ctx.db;
  setTestDb(db as unknown as Database);
  const company = await seedCompany(db, {
    name: "Ada Ltd",
    slug: "ada-ltd",
    financialYearEndMonth: 3,
    createdAt: new Date("2020-01-01T00:00:00Z"),
    // Mon 26 Oct 2026: 14 days after Mon 12 Oct, starts by Mon 19 Oct.
    confirmationStatementDue: "2026-10-26",
  });
  companyId = company.id;
  const [user] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_reminders", email: "ada@example.com", name: "Ada", role: "admin" })
    .returning();
  userId = user.id;
});

afterEach(async () => {
  setTestDb(null);
  await ctx.client.close();
});

async function reminders(forUser = userId) {
  return db
    .select()
    .from(notifications)
    .where(and(eq(notifications.type, "deadline.upcoming"), eq(notifications.userId, forUser)))
    .orderBy(notifications.createdAt);
}

async function addAccountant() {
  const [row] = await db
    .insert(users)
    .values({ companyId, clerkUserId: "user_clerk_acct", email: "acct@example.com", name: "Acct", role: "accountant" })
    .returning();
  return row.id;
}

describe("deadline reminders", () => {
  it("say how long it takes and when to start, and go once however often the job runs", async () => {
    expect(await scanUpcomingDeadlines("2026-10-12")).toBe(1);
    expect(await scanUpcomingDeadlines("2026-10-12")).toBe(0);
    expect(await reminders()).toEqual([
      expect.objectContaining({
        title: "Confirmation statement due Mon 26 Oct",
        body: "It takes about 15 minutes. Start by Mon 19 Oct.",
        href: "/deadlines/reminder?d=confirmation_statement:2026-10-26",
      }),
    ]);
  });

  it("remind on the start-by day too, by default", async () => {
    expect(await scanUpcomingDeadlines("2026-10-19")).toBe(1);
    expect((await reminders())[0]).toMatchObject({ body: "It takes about 15 minutes. Start today." });
    expect(await scanUpcomingDeadlines("2026-10-20")).toBe(0);
  });

  it("follow each person's own days", async () => {
    const accountant = await addAccountant();
    await saveReminderSteps(userId, companyId, { days: [7], startBy: false });

    await scanUpcomingDeadlines("2026-10-12");
    expect(await reminders()).toHaveLength(0);
    expect(await reminders(accountant)).toHaveLength(1);

    // 7 days before is also the start-by day: the accountant gets it for that.
    await scanUpcomingDeadlines("2026-10-19");
    expect(await reminders()).toHaveLength(1);
    expect(await reminders(accountant)).toHaveLength(2);
  });

  it("send an email-only reminder once when the job runs twice", async () => {
    await saveUserChannelOverrides(userId, companyId, {
      "deadline.upcoming": { inApp: false, email: true, push: false },
    });
    await scanUpcomingDeadlines("2026-10-12");
    await scanUpcomingDeadlines("2026-10-12");
    const sent = vi.mocked(sendEmail).mock.calls.filter(([m]) => m.subject.startsWith("Confirmation statement"));
    expect(sent).toHaveLength(1);
    expect(sent[0]![0].text).toMatch(/Not now\? Open it to be reminded tomorrow or next Monday instead\./);
    expect(await reminders()).toHaveLength(0);
  });

  it("wait while snoozed, then remind on the snooze's day", async () => {
    await snoozeReminder({ companyId, userId, kind: "confirmation_statement", dueDate: "2026-10-26", remindOn: "2026-10-15" });
    await scanUpcomingDeadlines("2026-10-12");
    expect(await reminders()).toHaveLength(0);
    await scanUpcomingDeadlines("2026-10-15");
    expect(await reminders()).toEqual([expect.objectContaining({ title: "Confirmation statement due Mon 26 Oct" })]);
    // The snooze is used up: the usual start-by reminder follows.
    await scanUpcomingDeadlines("2026-10-19");
    expect(await reminders()).toHaveLength(2);
  });

  it("can be snoozed to tomorrow or next Monday, never past the due date", async () => {
    const today = todayIsoDate();
    const far = addDays(today, 30);
    expect(await snoozeDeadlineReminder("vat_return", far, "tomorrow")).toMatchObject({ ok: true, remindOn: addDays(today, 1) });
    expect(await snoozeDeadlineReminder("vat_return", far, "monday")).toMatchObject({ ok: true, remindOn: nextMonday(today) });
    expect(await snoozeDeadlineReminder("vat_return", addDays(today, 1), "monday")).toMatchObject({
      ok: true,
      remindOn: addDays(today, 1),
    });
    expect(await snoozeDeadlineReminder("vat_return", today, "tomorrow")).toMatchObject({ ok: false });
    expect(await snoozeDeadlineReminder("tea_break", far, "tomorrow")).toMatchObject({ ok: false });
    expect(await snoozeDeadlineReminder("vat_return", far, "never")).toMatchObject({ ok: false });
  });

  it("saves the days someone chooses, and refuses others", async () => {
    expect(await saveDeadlineReminderSteps({ days: [0, 7, 14], startBy: false })).toMatchObject({ ok: true });
    expect(await loadReminderSteps(userId, companyId)).toEqual({ days: [14, 7, 0], startBy: false });
    expect(await saveDeadlineReminderSteps({ days: [30], startBy: true })).toMatchObject({ ok: false });
    expect(await saveDeadlineReminderSteps({ days: "14", startBy: true })).toMatchObject({ ok: false });
    expect(await loadReminderSteps(userId, companyId)).toEqual({ days: [14, 7, 0], startBy: false });
  });
});

describe("the calendar link", () => {
  const soon = addDays(todayIsoDate(), 20);

  beforeEach(async () => {
    await db.update(companies).set({ confirmationStatementDue: soon }).where(eq(companies.id, companyId));
  });

  async function makeLink(): Promise<string> {
    const result = await createCalendarLink();
    expect(result).toMatchObject({ ok: true, url: expect.stringMatching(/\/api\/calendar\/[A-Za-z0-9_-]+\.ics$/) });
    return result.url!.split("/").pop()!.replace(/\.ics$/, "");
  }

  it("lists the company's deadlines with their start-by days", async () => {
    const ics = await calendarForToken(await makeLink());
    expect(ics).toContain(`DTSTART;VALUE=DATE:${soon.replaceAll("-", "")}`);
    expect(ics).toContain("SUMMARY:Due: Confirmation statement");
    expect(ics).toContain("SUMMARY:Start: Confirmation statement (about 15 minutes)");
    expect(ics).toContain("X-WR-CALNAME:Ada Ltd deadlines");
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "calendar_feed.created"));
    expect(audit).toMatchObject({ companyId, actorUserId: userId });
  });

  it("only shows its own company's deadlines", async () => {
    const token = await makeLink();
    const other = await seedCompany(db, {
      name: "Other Ltd",
      slug: "other-ltd",
      createdAt: new Date("2020-01-01T00:00:00Z"),
      confirmationStatementDue: addDays(todayIsoDate(), 25),
    });
    const ours = (await calendarForToken(token))!;
    // Every event's id names the company it belongs to.
    expect(ours).toContain(companyId);
    expect(ours).not.toContain(other.id);
    expect(ours).not.toContain(other.name);
  });

  it("stops working at once when reset or stopped", async () => {
    const first = await makeLink();
    const second = await makeLink();
    expect(await calendarForToken(first)).toBeNull();
    expect(await calendarForToken(second)).not.toBeNull();
    expect(await stopCalendarLink()).toMatchObject({ ok: true });
    expect(await calendarForToken(second)).toBeNull();
  });

  it("stops when the person can no longer see deadlines or the company is suspended", async () => {
    const token = await makeLink();
    await db.update(users).set({ role: "pending" }).where(eq(users.id, userId));
    expect(await calendarForToken(token)).toBeNull();
    await db.update(users).set({ role: "admin" }).where(eq(users.id, userId));
    expect(await calendarForToken(token)).not.toBeNull();
    await db.update(companies).set({ suspendedAt: new Date() }).where(eq(companies.id, companyId));
    expect(await calendarForToken(token)).toBeNull();
  });

  it("is served as a calendar file, and an unknown link is not found", async () => {
    const token = await makeLink();
    const ok = await GET(new Request("http://localhost/"), { params: Promise.resolve({ token: `${token}.ics` }) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("text/calendar; charset=utf-8");
    expect(await ok.text()).toContain("BEGIN:VCALENDAR");
    const missing = await GET(new Request("http://localhost/"), {
      params: Promise.resolve({ token: "A".repeat(43) }),
    });
    expect(missing.status).toBe(404);
  });
});
