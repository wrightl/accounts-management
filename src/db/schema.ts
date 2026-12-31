import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  pgTable,
  pgEnum,
  primaryKey,
  uuid,
  text,
  integer,
  boolean,
  date,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  check,
  doublePrecision,
  numeric,
} from "drizzle-orm/pg-core";
import type { GenericCsvMapping } from "@/lib/bank/types";
import type { ParsedInvoice } from "@/lib/invoices/import/parse";
import { TAX_CODES } from "@/lib/tax-codes";
import { VAT_ACCOUNTING_SCHEMES } from "@/lib/vat-schemes";
import type { BusinessProfile } from "@/lib/onboarding/business";
import type { DeadlineReminderSteps } from "@/lib/deadlines/reminder-steps";

/**
 * Currency columns shared by client documents (invoices, quotes, orders).
 * The `*_pence` totals are always sterling book values; the `*_minor` totals
 * are what the client sees and owes, in `currency`. Line-item prices are in
 * `currency`. For GBP documents the two sets are equal and `fx_rate` is 1.
 */
function documentCurrencyColumns() {
  return {
    currency: text("currency").notNull().default("GBP"),
    /** Units of `currency` per £1 (same convention as `fx_rates`). */
    fxRate: doublePrecision("fx_rate").notNull().default(1),
    /** Bank of England observation date the rate came from, or the date it was set by hand. */
    fxRateDate: date("fx_rate_date"),
    fxRateSource: text("fx_rate_source").$type<"boe" | "manual">(),
    netMinor: integer("net_minor").notNull().default(0),
    vatMinor: integer("vat_minor").notNull().default(0),
    grossMinor: integer("gross_minor").notNull().default(0),
  };
}

/** A GBP document's document-currency totals equal its sterling totals. */
function sterlingTotalsMatch(t: {
  currency: AnyPgColumn;
  netPence: AnyPgColumn;
  vatPence: AnyPgColumn;
  grossPence: AnyPgColumn;
  netMinor: AnyPgColumn;
  vatMinor: AnyPgColumn;
  grossMinor: AnyPgColumn;
}) {
  return sql`${t.currency} <> 'GBP' OR (${t.netMinor} = ${t.netPence} AND ${t.vatMinor} = ${t.vatPence} AND ${t.grossMinor} = ${t.grossPence})`;
}

/** Only standard and reduced carry a rate; every other tax code stores 0%. */
function taxCodeMatchesRate(t: { taxCode: AnyPgColumn; vatRate: AnyPgColumn }) {
  return sql`${t.taxCode} IS NULL OR ${t.taxCode} IN ('standard', 'reduced') OR ${t.vatRate} = 0`;
}

/**
 * `platform_admin` is no longer used: platform access is `users.is_platform_admin`.
 * It stays in the enum because Postgres can't drop an enum value in place, and
 * the `users_role_not_platform_admin` check keeps it from being written.
 */
export const roleEnum = pgEnum("role", [
  "admin",
  "user",
  "accountant",
  "pending",
  "platform_admin",
]);
export const entityTypeEnum = pgEnum("entity_type", [
  "limited_company",
  "sole_trader",
]);
/** How a sole trader's profit is worked out: when money moves, or when it is earned and owed. */
export const accountingBasisEnum = pgEnum("accounting_basis", ["cash", "accruals"]);
export const invoiceSourceEnum = pgEnum("invoice_source", ["alfa", "import"]);
/** Where an expense's VAT figure came from: worked out from the rate, read from the receipt, or typed. */
export const vatPenceSourceEnum = pgEnum("vat_pence_source", ["derived", "receipt", "manual"]);
/** VAT tax codes; see src/lib/tax-codes.ts. */
export const taxCodeEnum = pgEnum("tax_code", TAX_CODES);

export { VAT_ACCOUNTING_SCHEMES, type VatAccountingScheme } from "@/lib/vat-schemes";
export const vatAccountingSchemeEnum = pgEnum("vat_accounting_scheme", VAT_ACCOUNTING_SCHEMES);
export const invoiceStatusEnum = pgEnum("invoice_status", [
  "draft",
  "sent",
  "paid",
  "overdue",
  "void",
]);
// Order matches the database: "pending" was added later with ADD VALUE.
export const expenseStatusEnum = pgEnum("expense_status", [
  "recorded", // logged, not yet classified
  "reimbursable", // owed back to a founder
  "reimbursed", // paid back to the founder
  "company_paid", // paid directly by the company
  "pending", // submitted by email, awaiting review
  "disallowed", // a claim that shouldn't have been made; kept, but counted nowhere
  "in_opening_balance", // someone paid; what they're owed is in their opening loan balance
]);
export const expenseSourceEnum = pgEnum("expense_source", ["manual", "email"]);
export const expensePaymentSourceEnum = pgEnum("expense_payment_source", [
  "personal", // the person claiming paid, so the company owes them
  "company", // paid from a company account or card
]);
export const inboundEmailJobStatusEnum = pgEnum("inbound_email_job_status", [
  "pending",
  "processed",
  "rejected",
  "failed",
]);
export const reimbursementStatusEnum = pgEnum("reimbursement_status", [
  "pending",
  "paid",
]);
export const sendJobKindEnum = pgEnum("send_job_kind", [
  "invoice_send",
  "invoice_remind",
]);
export const sendJobStatusEnum = pgEnum("send_job_status", [
  "pending",
  "sent",
  "failed",
]);

/**
 * One row per legal entity (tenant). Replaces the old singleton
 * `company_settings` table.
 */
export const companies = pgTable("companies", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityType: entityTypeEnum("entity_type").notNull(),
  name: text("name").notNull(),
  legalName: text("legal_name").notNull(),
  /**
   * Stable slug for inbound expense plus-addresses
   * (`alfa.expenses+{slug}.{user}@inbound.dotanddashconsulting.com`). Generated once; not renamed.
   */
  slug: text("slug").notNull().unique(),
  companyNumber: text("company_number"),
  /**
   * Unique Taxpayer Reference (optional): the company's for Corporation Tax,
   * or a sole trader's for Self Assessment. Sealed with
   * src/lib/crypto/secret-box.ts: write and read it through
   * src/lib/company-utr.ts.
   */
  utr: text("utr"),
  vatNumber: text("vat_number"), // null when not VAT registered
  /** When true, document lines use selectable VAT rates (default below). */
  vatRegistered: boolean("vat_registered").notNull().default(false),
  /** Default VAT rate percentage for new lines when registered (e.g. 20). */
  defaultVatRate: integer("default_vat_rate").notNull().default(20),
  /** How the company accounts for VAT; only "standard" can file from Alfa for now. */
  vatAccountingScheme: vatAccountingSchemeEnum("vat_accounting_scheme").notNull().default("standard"),
  /** Default tax code for new lines when registered. Null until set; then it wins over the rate. */
  defaultTaxCode: taxCodeEnum("default_tax_code"),
  addressLines: text("address_lines"),
  email: text("email"),
  /**
   * Where clients write about money: shown on documents and used as Reply-To on
   * client email. Optional; `email` and the sending user stand in when null.
   */
  accountsEmail: text("accounts_email"),
  /**
   * Catalog slug from `BANK_PROVIDERS` (`starling`, `monzo`, …, `other`).
   * Null until the company picks a bank in Settings / onboarding.
   */
  bankProvider: text("bank_provider"),
  /** Invoice PDF display name; catalog label for known banks, freetext for other. */
  bankName: text("bank_name"),
  bankAccountName: text("bank_account_name"),
  sortCode: text("sort_code"),
  accountNumber: text("account_number"),
  financialYearEndMonth: integer("financial_year_end_month").notNull().default(3),
  logoUrl: text("logo_url"),
  /**
   * Named library template (`TEMPLATES` in lib/pdf/templates/registry) used
   * for invoice PDFs. Quotes and credit notes have their own below.
   */
  invoiceTemplateKey: text("invoice_template_key").notNull().default("modern"),
  /**
   * A design from the template designer, used for invoices in place of the
   * library template while the plan includes the designer.
   */
  invoiceCustomTemplateId: uuid("invoice_custom_template_id").references(
    (): AnyPgColumn => invoiceTemplates.id,
    { onDelete: "set null" },
  ),
  /** Library template for quotes; see invoiceTemplateKey. */
  quoteTemplateKey: text("quote_template_key").notNull().default("modern"),
  /** A quote design from the template designer, used in place of the library template. */
  quoteCustomTemplateId: uuid("quote_custom_template_id").references(
    (): AnyPgColumn => invoiceTemplates.id,
    { onDelete: "set null" },
  ),
  /** Library template for credit notes; see invoiceTemplateKey. */
  creditNoteTemplateKey: text("credit_note_template_key").notNull().default("modern"),
  /** A credit note design from the template designer, used in place of the library template. */
  creditNoteCustomTemplateId: uuid("credit_note_custom_template_id").references(
    (): AnyPgColumn => invoiceTemplates.id,
    { onDelete: "set null" },
  ),
  /** Invoice number prefix, e.g. "DD" → DD-2026-0001. */
  invoiceNumberPrefix: text("invoice_number_prefix").notNull().default("DD"),
  /** Quote number prefix, e.g. "Q" → Q-2026-0001. */
  quoteNumberPrefix: text("quote_number_prefix").notNull().default("Q"),
  /** Order number prefix, e.g. "O" → O-2026-0001. */
  orderNumberPrefix: text("order_number_prefix").notNull().default("O"),
  /** Superseded by documentSequences, as are the other *NextSeq and *SeqYear columns; no longer read or written. */
  invoiceNextSeq: integer("invoice_next_seq").notNull().default(1),
  invoiceSeqYear: integer("invoice_seq_year"),
  quoteNextSeq: integer("quote_next_seq").notNull().default(1),
  quoteSeqYear: integer("quote_seq_year"),
  orderNextSeq: integer("order_next_seq").notNull().default(1),
  orderSeqYear: integer("order_seq_year"),
  /** Credit note number prefix, e.g. "CN" → CN-2026-0001. */
  creditNoteNumberPrefix: text("credit_note_number_prefix").notNull().default("CN"),
  creditNoteNextSeq: integer("credit_note_next_seq").notNull().default(1),
  creditNoteSeqYear: integer("credit_note_seq_year"),
  /**
   * Stripe Connect account (Standard: the company's own Stripe account) that
   * receives online invoice payments. Null until connected in Settings.
   */
  stripeConnectAccountId: text("stripe_connect_account_id"),
  /** Mirrors the account's `charges_enabled`; pay-now shows only when true. */
  stripeConnectChargesEnabled: boolean("stripe_connect_charges_enabled")
    .notNull()
    .default(false),
  /** Default days from issue date until invoice due date. */
  invoicePaymentTermsDays: integer("invoice_payment_terms_days").notNull().default(14),
  /**
   * A limited company's own lower mileage rate in pence per mile, used while
   * it is below HMRC's. Null means HMRC's rate for the journey date (see
   * HMRC_MILEAGE_RATES). Always null for sole traders, whose simplified
   * expenses must use HMRC's rate.
   */
  defaultMileageRatePence: integer("default_mileage_rate_pence"),
  /**
   * Optional cash at bank on the cutover date (spreadsheet migration).
   * Context only — not used in P&L.
   */
  openingCashPence: integer("opening_cash_pence"),
  openingCashAsAt: date("opening_cash_as_at"),
  /** Total issued ordinary shares (Ltd only; must match active shareholder sum). */
  totalShares: integer("total_shares"),
  /**
   * Books are closed up to and including this date: nothing dated on or before
   * it can be created, changed or removed. Set by an admin or accountant.
   */
  booksLockedThrough: date("books_locked_through"),
  /**
   * Last day before Alfa's records start (a financial year end). Opening
   * reserves and directors' opening loan balances are as at this date, and
   * earlier records are left out of reserves and director's loan figures.
   */
  /** Imported invoices dated before this are brought forward, outside the accounts. */
  invoiceCutoverDate: date("invoice_cutover_date"),
  openingBalancesAsAt: date("opening_balances_as_at"),
  /** Retained earnings (distributable reserves) at openingBalancesAsAt. */
  openingReservesPence: integer("opening_reserves_pence"),
  /** Associated companies for corporation tax limits (Ltd only). */
  associatedCompanies: integer("associated_companies").notNull().default(0),
  /**
   * Let people connect their own AI assistant (Claude, ChatGPT…) to read this
   * company's books over MCP. Off until an admin turns it on.
   */
  aiAssistantEnabled: boolean("ai_assistant_enabled").notNull().default(false),
  /** Automatic payment reminders for sent invoices. */
  remindersEnabled: boolean("reminders_enabled").notNull().default(true),
  /**
   * When to remind, in days relative to the due date: negative before it,
   * positive after. Each step is sent once per invoice.
   */
  reminderScheduleDays: integer("reminder_schedule_days")
    .array()
    .notNull()
    .default(sql`'{-3,1,7,14}'::integer[]`),
  /**
   * Add statutory interest and fixed compensation (Late Payment of
   * Commercial Debts (Interest) Act 1998) to overdue reminders.
   */
  latePaymentCharges: boolean("late_payment_charges").notNull().default(false),
  /**
   * VAT quarter stagger: the month (1–3) the first VAT quarter of the year
   * ends in, so 3 means quarters ending March, June, September and December.
   */
  vatQuarterEndMonth: integer("vat_quarter_end_month").notNull().default(3),
  /** Months of average spending to keep back in "safe to pay yourself". */
  safeToPayBufferMonths: integer("safe_to_pay_buffer_months").notNull().default(1),
  /** Date of incorporation (Ltd), from Companies House or entered by hand. */
  incorporatedOn: date("incorporated_on"),
  /**
   * Sole trader only: the accounting year is the tax year, 6 April to 5 April,
   * rather than ending on the last day of financialYearEndMonth.
   */
  yearEndOnFifthApril: boolean("year_end_on_fifth_april").notNull().default(true),
  /** Sole trader only: cash basis or traditional accruals. Null until chosen. */
  accountingBasis: accountingBasisEnum("accounting_basis"),
  /** Sole trader only: the date the business started trading. */
  tradingStartedOn: date("trading_started_on"),
  /**
   * Sole trader only: the owner's National Insurance number, which HMRC's
   * Income Tax APIs take (roadmap item 19). Sealed with
   * src/lib/crypto/secret-box.ts like the HMRC tokens, never stored in the
   * clear: read and write it through src/lib/income-tax/settings.ts.
   */
  nino: text("nino"),
  /**
   * Sole trader only: income from self-employment and property, before
   * expenses, by tax year ("2025-26" to pence), as the owner gave it for the
   * check on when Making Tax Digital for Income Tax applies to them.
   */
  itsaQualifyingIncome: jsonb("itsa_qualifying_income").$type<Record<string, number>>(),
  /**
   * What the owner said about the business at sign-up, in everyday words
   * (src/lib/onboarding/business.ts). Null for companies set up before it was asked.
   */
  businessProfile: jsonb("business_profile").$type<BusinessProfile>(),
  /** Sole trader only: the member who owns the business. Null means the earliest admin. */
  ownerUserId: uuid("owner_user_id").references((): AnyPgColumn => users.id, {
    onDelete: "set null",
  }),
  /** Equipment costing more than this (net) is listed at the year end as a possible fixed asset. */
  fixedAssetThresholdPence: integer("fixed_asset_threshold_pence").notNull().default(25000),
  /** Current directors, one per line, for board minutes and vouchers. */
  directorNames: text("director_names"),
  /** Next annual accounts deadline as Companies House records it. */
  accountsDue: date("accounts_due"),
  /** Next confirmation statement deadline as Companies House records it. */
  confirmationStatementDue: date("confirmation_statement_due"),
  /** When the details above were last fetched from Companies House. */
  companiesHouseSyncedAt: timestamp("companies_house_synced_at", { withTimezone: true }),
  /** When set, tenant writes and outbound cron for this company are blocked. */
  suspendedAt: timestamp("suspended_at", { withTimezone: true }),
  suspendedReason: text("suspended_reason"),
  /**
   * A fictional company for sales demos (see `src/lib/demo`). Only the demo
   * code sets it. Its data can be wiped and rebuilt, and it never emails clients.
   */
  isDemo: boolean("is_demo").notNull().default(false),
  /**
   * A prospect's own copy of a demo (`src/lib/demo/copy.ts`): who asked for
   * it. Null for the shared demos the demo script sets up.
   */
  demoOwnerUserId: uuid("demo_owner_user_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  /**
   * When a prospect's demo copy is deleted by the daily cron. Set on every
   * prospect's copy, whoever owns it now; null for the demos we keep.
   */
  demoExpiresAt: timestamp("demo_expires_at", { withTimezone: true }),
  /**
   * When a prospect's demo copy finished building. Until then it isn't handed
   * out: a build cut off part way leaves a copy that is rebuilt, not opened.
   */
  demoReadyAt: timestamp("demo_ready_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("companies_stripe_connect_account_id_unique").on(t.stripeConnectAccountId),
  index("idx_companies_demo_expires").on(t.demoExpiresAt).where(sql`${t.demoExpiresAt} is not null`),
  // One copy of each demo business per person, however many requests race to build it.
  uniqueIndex("uniq_companies_demo_owner_entity")
    .on(t.demoOwnerUserId, t.entityType)
    .where(sql`${t.demoOwnerUserId} is not null`),
]);

/** Invoice, quote and credit note designs a company made in the template designer. */
export const invoiceTemplates = pgTable(
  "invoice_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** The document it is for: "invoice", "quote" or "credit-note" (a `DocumentKind`). */
    kind: text("kind").notNull().default("invoice"),
    /** A `TemplateDesign` (lib/pdf/designer/schema); validated on every read. */
    design: jsonb("design").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_invoice_templates_company").on(t.companyId)],
);

/** Images uploaded for use in a company's designs. */
export const invoiceTemplateAssets = pgTable(
  "invoice_template_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: "cascade" }),
    blobPath: text("blob_path").notNull(),
    contentType: text("content_type").notNull(),
    filename: text("filename").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_invoice_template_assets_company").on(t.companyId)],
);

export const documentSequenceKindEnum = pgEnum("document_sequence_kind", [
  "invoice",
  "quote",
  "order",
  "credit_note",
]);

/** The next number for each company, document kind and issue-date calendar year. */
export const documentSequences = pgTable(
  "document_sequences",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: documentSequenceKindEnum("kind").notNull(),
    year: integer("year").notNull(),
    nextSeq: integer("next_seq").notNull(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.kind, t.year] })],
);

/**
 * The last reference number given to an expense or reimbursement in each company.
 * Written only by the assign_record_number trigger (migration 0093), in the same
 * transaction as the insert it numbers, so numbers never repeat and are never reused.
 */
export const recordCounters = pgTable(
  "record_counters",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    lastNumber: integer("last_number").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.kind] }),
    check("record_counters_kind_known", sql`${t.kind} in ('expense', 'reimbursement')`),
  ],
);

/** Local mirror of Clerk users, with the app role and optional tenant.
 *  Platform operators have `isPlatformAdmin` set. It sits alongside their
 *  company role and memberships, so one account can use both Alfa and the
 *  platform portal.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clerkUserId: text("clerk_user_id").unique(),
    email: text("email").notNull(),
    name: text("name"),
    role: roleEnum("role").notNull().default("pending"),
    /**
     * May use the platform portal (`/platform`). Independent of `role` and
     * `companyId`. `PLATFORM_ADMIN_EMAILS` grants the same access without it.
     */
    isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
    /** Null until onboarding completes (self-serve) or invite claims a company. */
    companyId: uuid("company_id").references(() => companies.id, {
      onDelete: "restrict",
    }),
    /**
     * Per-user inbound expense local-part tag
     * (`alfa.expenses+{companySlug}.{expenseInboundSlug}@inbound.dotanddashconsulting.com`). Stable once set.
     * Legacy: still routes, but new addresses use `company_memberships.inbound_alias`.
     */
    expenseInboundSlug: text("expense_inbound_slug"),
    /**
     * Display and focus preferences (motion, text size, contrast, font, toasts).
     * Shape: {@link import("@/lib/ui-prefs").UiPrefs}
     */
    uiPrefs: jsonb("ui_prefs")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** `LEGAL_TERMS_VERSION` the person last agreed to on /accept-terms. Null until they do. */
    termsAcceptedVersion: text("terms_accepted_version"),
    /** When they agreed to `termsAcceptedVersion`. */
    termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }),
    /** Set when an admin invites this user; used for invite-accepted notifications. */
    invitedByUserId: uuid("invited_by_user_id").references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_users_company").on(t.companyId),
    uniqueIndex("uniq_users_company_expense_inbound_slug")
      .on(t.companyId, t.expenseInboundSlug)
      .where(sql`${t.companyId} is not null and ${t.expenseInboundSlug} is not null`),
    check("users_role_not_platform_admin", sql`${t.role} <> 'platform_admin'`),
  ],
);

/**
 * Per-company membership. Accountants may belong to many companies;
 * founders (admin/user) stay 1:1. `users.companyId` / `users.role` mirror
 * the currently selected membership for session tenancy.
 * `platform_admin` is never stored on memberships (or anywhere: see `roleEnum`).
 */
export const companyMemberships = pgTable(
  "company_memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull().default("pending"),
    /**
     * Optional menu items this person shows for this company
     * ({@link import("@/lib/menu/features").MenuFeature}). Null shows everything.
     */
    menuFeatures: text("menu_features").array(),
    /** Menu suggestions this person dismissed, so they are not offered again. */
    menuSuggestionsDismissed: text("menu_suggestions_dismissed")
      .array()
      .notNull()
      .default([]),
    /**
     * When this person hid Getting started (the first step and the history
     * checklist) for this company. Null shows it until it is finished.
     */
    gettingStartedHiddenAt: timestamp("getting_started_hidden_at", { withTimezone: true }),
    /**
     * Short inbound expense mailbox (`{inboundAlias}@inbound.dotanddashconsulting.com`)
     * for this person in this company. Unique across all companies; the person can rename it.
     */
    inboundAlias: text("inbound_alias"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_company_memberships_user_company").on(t.userId, t.companyId),
    uniqueIndex("uniq_company_memberships_inbound_alias").on(t.inboundAlias),
    index("idx_company_memberships_company").on(t.companyId),
    index("idx_company_memberships_user").on(t.userId),
    check(
      "company_memberships_tenant_role",
      sql`${t.role} <> 'platform_admin'`,
    ),
  ],
);

/**
 * Inbound aliases someone renamed away from. Nobody else can claim one for a
 * cool-down, so mail still sent to it is never delivered to another person or
 * company. The membership that released it may take it back.
 */
export const releasedInboundAliases = pgTable("released_inbound_aliases", {
  alias: text("alias").primaryKey(),
  membershipId: uuid("membership_id").references(() => companyMemberships.id, {
    onDelete: "set null",
  }),
  releasedAt: timestamp("released_at", { withTimezone: true }).defaultNow().notNull(),
});

export const clients = pgTable(
  "clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    companyName: text("company_name"),
    email: text("email"),
    addressLines: text("address_lines"),
    notes: text("notes"),
    /** Currency new documents for this client start in. Null means GBP. */
    defaultCurrency: text("default_currency"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_clients_company").on(t.companyId)],
);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    status: invoiceStatusEnum("status").notNull().default("draft"),
    issueDate: date("issue_date"),
    dueDate: date("due_date"),
    notes: text("notes"),
    /** Sterling book values. */
    netPence: integer("net_pence").notNull().default(0),
    vatPence: integer("vat_pence").notNull().default(0),
    grossPence: integer("gross_pence").notNull().default(0),
    ...documentCurrencyColumns(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    paymentMilestoneId: uuid("payment_milestone_id").references(
      () => orderPaymentMilestones.id,
      { onDelete: "set null" },
    ),
    /** Set on an invoice that claims statutory late payment interest on another. */
    latePaymentForInvoiceId: uuid("late_payment_for_invoice_id").references(
      (): AnyPgColumn => invoices.id,
      { onDelete: "set null" },
    ),
    /** Blob pathname for the generated PDF (served via authorised route). */
    pdfBlobPath: text("pdf_blob_path"),
    recurringInvoiceId: uuid("recurring_invoice_id").references(
      () => recurringInvoices.id,
      { onDelete: "set null" },
    ),
    /** Unguessable token for the client's view-and-pay page (`/i/{token}`). */
    publicToken: text("public_token")
      .notNull()
      .default(sql`replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')`),
    /** First time the client opened the public page. */
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    source: invoiceSourceEnum("source").notNull().default("alfa"),
    /** Imported and dated before the company cutover: still owed, but outside the accounts. */
    broughtForward: boolean("brought_forward").notNull().default(false),
    /** Whether reminders and overdue alerts apply. Imports start off until the user opts in. */
    chaseEnabled: boolean("chase_enabled").notNull().default(true),
    /**
     * Whether emails about this invoice carry the "View and pay online" link.
     * Only off when the user sent it without one, to be paid by bank transfer.
     */
    emailPaymentLink: boolean("email_payment_link").notNull().default(true),
    /** The PDF the client actually received, served instead of a generated one. */
    originalDocumentPath: text("original_document_path"),
    originalDocumentFilename: text("original_document_filename"),
    originalDocumentSize: integer("original_document_size"),
    originalDocumentSha256: text("original_document_sha256"),
    importBatchId: uuid("import_batch_id").references((): AnyPgColumn => invoiceImportBatches.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    check(
      "invoices_brought_forward_requires_import",
      sql`NOT ${t.broughtForward} OR ${t.source} = 'import'`,
    ),
    check("invoices_sterling_totals_match", sterlingTotalsMatch(t)),
    uniqueIndex("uniq_invoices_company_number").on(t.companyId, t.number),
    /** One non-void invoice per payment milestone (matches drizzle/0012). */
    uniqueIndex("uniq_invoice_milestone_active")
      .on(t.paymentMilestoneId)
      .where(sql`${t.status} <> 'void' AND ${t.paymentMilestoneId} IS NOT NULL`),
    index("idx_invoices_company").on(t.companyId),
    index("idx_invoices_client").on(t.clientId),
    index("idx_invoices_recurring").on(t.recurringInvoiceId),
    index("idx_invoices_status").on(t.status),
    index("idx_invoices_order").on(t.orderId),
    index("idx_invoices_payment_milestone").on(t.paymentMilestoneId),
    index("idx_invoices_import_batch").on(t.importBatchId),
    uniqueIndex("uniq_invoices_public_token").on(t.publicToken),
  ],
);

/** One uploaded file of invoices issued before the company joined alfa. */
export const invoiceImportBatches = pgTable(
  "invoice_import_batches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"csv" | "pdf">().notNull(),
    status: text("status")
      .$type<"draft" | "committed" | "undone" | "discarded">()
      .notNull()
      .default("draft"),
    filename: text("filename"),
    skippedRows: jsonb("skipped_rows")
      .$type<{ rows: number[]; number: string | null; reason: string }[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    committedAt: timestamp("committed_at", { withTimezone: true }),
    undoneAt: timestamp("undone_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_invoice_import_batches_company").on(t.companyId, t.createdAt),
    check("invoice_import_batches_kind_known", sql`${t.kind} in ('csv', 'pdf')`),
    check(
      "invoice_import_batches_status_known",
      sql`${t.status} in ('draft', 'committed', 'undone', 'discarded')`,
    ),
  ],
);

/** PDFs read per calendar month (YYYY-MM), which deleting a draft doesn't reduce. */
export const invoicePdfReads = pgTable(
  "invoice_pdf_reads",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    reads: integer("reads").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.month] })],
);

/** One invoice staged from a batch, reviewed before it becomes a real invoice. */
export const invoiceImportDrafts = pgTable(
  "invoice_import_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => invoiceImportBatches.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    status: text("status")
      .$type<"needs_review" | "ready" | "skipped" | "committed">()
      .notNull(),
    parsed: jsonb("parsed").$type<ParsedInvoice>().notNull(),
    /** The client this invoice is saved against. Null creates one from the file on saving. */
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    /** The import created this client, so undoing it can remove the client too. */
    clientCreated: boolean("client_created").notNull().default(false),
    errors: jsonb("errors").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    warnings: jsonb("warnings").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** The uploaded PDF, which becomes the invoice's original when the draft is saved. */
    documentPath: text("document_path"),
    documentFilename: text("document_filename"),
    documentSize: integer("document_size"),
    documentSha256: text("document_sha256"),
    invoiceId: uuid("invoice_id").references((): AnyPgColumn => invoices.id, {
      onDelete: "set null",
    }),
    /** The bank payment chosen on review. Saving records the payment against it. */
    bankTransactionId: uuid("bank_transaction_id").references(
      (): AnyPgColumn => bankTransactions.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_invoice_import_drafts_batch").on(t.batchId, t.position),
    index("idx_invoice_import_drafts_company_sha").on(t.companyId, t.documentSha256),
    index("idx_invoice_import_drafts_client").on(t.clientId),
    check(
      "invoice_import_drafts_status_known",
      sql`${t.status} in ('needs_review', 'ready', 'skipped', 'committed')`,
    ),
  ],
);

export const invoiceLineItems = pgTable(
  "invoice_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    /** Fractional quantities allowed (e.g. 1.5 days). */
    quantity: numeric("quantity", { precision: 12, scale: 3, mode: "number" })
      .notNull()
      .default(1),
    /** In the invoice's currency (minor units); pence only for GBP invoices. */
    unitPricePence: integer("unit_price_pence").notNull().default(0),
    vatRate: integer("vat_rate").notNull().default(0),
    /** What kind of supply this is (item 17). Required since migration 0099. */
    taxCode: taxCodeEnum("tax_code").notNull(),
    /** The backfill could only guess the tax code; a person should check it. */
    taxCodeNeedsReview: boolean("tax_code_needs_review").notNull().default(false),
    /** Line discount percentage (0–100), applied before VAT. */
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    position: integer("position").notNull().default(0),
    /** Set when this line recharges a rebillable expense. */
    expenseId: uuid("expense_id").references((): AnyPgColumn => expenses.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    index("idx_line_items_invoice").on(t.invoiceId),
    check("invoice_line_items_tax_code_rate", taxCodeMatchesRate(t)),
    index("idx_line_items_expense").on(t.expenseId),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    /** Sterling that reached the company (book value). */
    amountPence: integer("amount_pence").notNull(),
    /** Amount paid in the invoice's currency; settles the invoice. */
    amountMinor: integer("amount_minor").notNull(),
    /** Sterling was estimated at the BoE rate because the actual figure wasn't known yet. */
    amountPenceEstimated: boolean("amount_pence_estimated").notNull().default(false),
    method: text("method"),
    reference: text("reference"),
    receivedAt: timestamp("received_at", { withTimezone: true }).defaultNow().notNull(),
    /** Set for online card payments; makes webhook delivery idempotent. */
    stripeCheckoutSessionId: text("stripe_checkout_session_id"),
    /** Sent by the phone so a retried Record payment isn't saved twice. */
    clientRequestId: text("client_request_id"),
  },
  (t) => [
    index("idx_payments_invoice").on(t.invoiceId),
    uniqueIndex("uniq_payments_stripe_checkout_session").on(t.stripeCheckoutSessionId),
    uniqueIndex("uniq_payments_client_request")
      .on(t.invoiceId, t.clientRequestId)
      .where(sql`${t.clientRequestId} is not null`),
  ],
);

export const creditNoteStatusEnum = pgEnum("credit_note_status", ["issued", "void"]);

/**
 * Credit note raised against a sent or paid invoice (full or partial). Reduces
 * the invoice's amount due; any excess over what was still owed is a refund
 * due to the client, settled with `refundedPence`. Void is allowed only before
 * the note is sent and while nothing has been refunded.
 */
export const creditNotes = pgTable(
  "credit_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    number: text("number").notNull(),
    status: creditNoteStatusEnum("status").notNull().default("issued"),
    issueDate: date("issue_date").notNull(),
    reason: text("reason").notNull(),
    /** Sterling book values, converted at the invoice's rate. */
    netPence: integer("net_pence").notNull().default(0),
    vatPence: integer("vat_pence").notNull().default(0),
    grossPence: integer("gross_pence").notNull().default(0),
    /** Amounts in the invoice's currency. */
    netMinor: integer("net_minor").notNull().default(0),
    vatMinor: integer("vat_minor").notNull().default(0),
    grossMinor: integer("gross_minor").notNull().default(0),
    /** Money returned to the client against this credit note (sterling). */
    refundedPence: integer("refunded_pence").notNull().default(0),
    /** The same refund in the invoice's currency. */
    refundedMinor: integer("refunded_minor").notNull().default(0),
    refundedAt: date("refunded_at"),
    refundReference: text("refund_reference"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_credit_notes_company_number").on(t.companyId, t.number),
    index("idx_credit_notes_company").on(t.companyId),
    index("idx_credit_notes_invoice").on(t.invoiceId),
    index("idx_credit_notes_issue_date").on(t.issueDate),
  ],
);

export const invoiceWriteOffKindEnum = pgEnum("invoice_write_off_kind", [
  "bank_charges",
  "bad_debt",
  "fx_difference",
]);

/**
 * Part of an invoice's balance the company has stopped expecting: fees the
 * client's bank kept (bank charges) or money that won't be collected (bad
 * debt). Reduces the amount due without changing the invoice or its VAT; it
 * counts as an expense on its date. An agreed discount is a credit note instead.
 */
export const invoiceWriteOffs = pgTable(
  "invoice_write_offs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    kind: invoiceWriteOffKindEnum("kind").notNull(),
    /**
     * Sterling book value. For `fx_difference` it is signed: positive is an
     * exchange loss, negative a gain.
     */
    amountPence: integer("amount_pence").notNull(),
    /** Amount in the invoice's currency; 0 for `fx_difference`. */
    amountMinor: integer("amount_minor").notNull(),
    writtenOffOn: date("written_off_on").notNull(),
    note: text("note"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_invoice_write_offs_company").on(t.companyId),
    index("idx_invoice_write_offs_invoice").on(t.invoiceId),
  ],
);

export const creditNoteLineItems = pgTable(
  "credit_note_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    creditNoteId: uuid("credit_note_id")
      .notNull()
      .references(() => creditNotes.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    quantity: numeric("quantity", { precision: 12, scale: 3, mode: "number" })
      .notNull()
      .default(1),
    unitPricePence: integer("unit_price_pence").notNull().default(0),
    vatRate: integer("vat_rate").notNull().default(0),
    /** What kind of supply this is (item 17). Required since migration 0099. */
    taxCode: taxCodeEnum("tax_code").notNull(),
    /** The backfill could only guess the tax code; a person should check it. */
    taxCodeNeedsReview: boolean("tax_code_needs_review").notNull().default(false),
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    index("idx_credit_note_lines_credit_note").on(t.creditNoteId),
    check("credit_note_line_items_tax_code_rate", taxCodeMatchesRate(t)),
  ],
);

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /**
     * Shown as EXP-0001. Set once by a database trigger when the row is inserted,
     * whatever value is supplied, and never changed or reused. The default only
     * lets inserts leave it out.
     */
    refNumber: integer("ref_number").notNull().default(0),
    description: text("description").notNull(),
    category: text("category"),
    spentAt: date("spent_at"),
    amountPence: integer("amount_pence").notNull().default(0),
    /** VAT rate percentage used to derive vatPence from inclusive amountPence. */
    vatRate: integer("vat_rate").notNull().default(0),
    /** What kind of supply this is (item 17). Required since migration 0099. */
    taxCode: taxCodeEnum("tax_code").notNull(),
    /** The backfill could only guess the tax code; a person should check it. */
    taxCodeNeedsReview: boolean("tax_code_needs_review").notNull().default(false),
    vatPence: integer("vat_pence").notNull().default(0),
    /**
     * Where vatPence came from. "derived" works it out from the rate and the
     * gross amount; "receipt" and "manual" keep the figure as given.
     */
    vatPenceSource: vatPenceSourceEnum("vat_pence_source").notNull().default("derived"),
    /** The VAT the receipt shows, in pence, kept to compare even when it isn't used. GBP receipts only. */
    receiptVatPence: integer("receipt_vat_pence"),
    status: expenseStatusEnum("status").notNull().default("recorded"),
    source: expenseSourceEnum("source").notNull().default("manual"),
    /** Rebillable: recharge this to the client on a later invoice. */
    billable: boolean("billable").notNull().default(false),
    /** The client (project) this cost belongs to, rebillable or not. */
    clientId: uuid("client_id").references(() => clients.id, {
      onDelete: "set null",
    }),
    /** The order (project) this cost belongs to; its client is copied to clientId. */
    orderId: uuid("order_id").references((): AnyPgColumn => orders.id, {
      onDelete: "set null",
    }),
    paidByUserId: uuid("paid_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    submittedByUserId: uuid("submitted_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    mileageMiles: integer("mileage_miles"),
    /** The rate for the claim's miles, other than any in lowerRateMiles. */
    mileageRatePence: integer("mileage_rate_pence"),
    /** What was driven. Null on a mileage claim means a car or van (claims from before this was asked). */
    vehicleType: text("vehicle_type"),
    /** How many of mileageMiles are past 10,000 in the tax year, paid at lowerRatePence. Null for none. */
    lowerRateMiles: integer("lower_rate_miles"),
    lowerRatePence: integer("lower_rate_pence"),
    /**
     * Use of home at HMRC's flat rate: the first day of the month claimed for.
     * Null on every other expense, including use of home at actual cost.
     */
    homeMonth: date("home_month"),
    /** Hours worked at home in the month (sole traders). */
    homeHours: integer("home_hours"),
    /** Weeks worked at home (limited companies). Null with no hours means the whole month. */
    homeWeeks: integer("home_weeks"),
    /** Whose claim it is, so nobody claims a month twice. */
    homeWorkerId: uuid("home_worker_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /**
     * Currency the expense was paid in when not sterling (e.g. USD, EUR),
     * detected on the receipt or chosen on the form. Null means GBP.
     * amountPence is always sterling; the foreign amount is originalAmountMinor.
     */
    detectedCurrency: text("detected_currency"),
    /** The amount in detectedCurrency, in minor units (cents). Null for GBP. */
    originalAmountMinor: integer("original_amount_minor"),
    /**
     * How the sender of an emailed claim says it was paid. A hint for the
     * reviewer, who still picks the status when approving.
     */
    statedPaymentSource: expensePaymentSourceEnum("stated_payment_source"),
    /** "email" (said in the claim), "reply" (answered our question) or "assistant" (told the AI assistant). */
    statedPaymentSourceVia: text("stated_payment_source_via"),
    /** Last four digits of the card shown on the receipt, when it shows one. */
    receiptCardLast4: text("receipt_card_last4"),
    /**
     * Who emailed this claim, when it wasn't the submitter themselves (a supplier,
     * or anyone who knows the address). The reviewer should check it first.
     */
    externalSenderEmail: text("external_sender_email"),
    notes: text("notes"),
    /**
     * The period this cost pays for, when it runs past the day it was spent
     * (an annual subscription, insurance). Listed at the year end as a possible prepayment.
     */
    coversFrom: date("covers_from"),
    coversTo: date("covers_to"),
    /** The team chose to show this note to their accountant (screens and pack). */
    noteSharedWithAccountant: boolean("note_shared_with_accountant").notNull().default(false),
    /** Set while the claim is marked as not allowed (status "disallowed"), and cleared if it is restored. */
    disallowedAt: timestamp("disallowed_at", { withTimezone: true }),
    disallowedByUserId: uuid("disallowed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    disallowedReason: text("disallowed_reason"),
    /** The status to go back to if the claim is restored. */
    disallowedFromStatus: expenseStatusEnum("disallowed_from_status"),
    /** The inbound email this expense came from; one email can create several. */
    inboundEmailJobId: uuid("inbound_email_job_id").references(
      (): AnyPgColumn => inboundEmailJobs.id,
      { onDelete: "set null" },
    ),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Set by the phone so a capture retried after going offline isn't saved twice. */
    clientRequestId: text("client_request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_expenses_company").on(t.companyId),
    uniqueIndex("uniq_expenses_company_ref_number").on(t.companyId, t.refNumber),
    uniqueIndex("uniq_expenses_client_request")
      .on(t.companyId, t.clientRequestId)
      .where(sql`${t.clientRequestId} is not null`),
    uniqueIndex("uniq_expenses_home_claim")
      .on(t.companyId, t.homeWorkerId, t.homeMonth)
      // A claim marked as not allowed doesn't use up the month.
      .where(sql`${t.homeMonth} is not null and ${t.disallowedAt} is null`),
    // A sole trader's is one a month for the business, even after a change of owner.
    uniqueIndex("uniq_expenses_home_claim_hours")
      .on(t.companyId, t.homeMonth)
      .where(sql`${t.homeHours} is not null and ${t.disallowedAt} is null`),
    index("idx_expenses_inbound_email_job").on(t.inboundEmailJobId),
    index("idx_expenses_status").on(t.status),
    index("idx_expenses_paid_by").on(t.paidByUserId),
    index("idx_expenses_client").on(t.clientId),
    index("idx_expenses_order").on(t.orderId),
    check("expenses_tax_code_rate", taxCodeMatchesRate(t)),
    check(
      "expenses_category_known",
      // EXPENSE_CATEGORIES (from src/lib/categories/catalogue.ts), in the same order; tests/unit/category-catalogue.test.ts checks this.
      sql`${t.category} is null or ${t.category} in (
        'Stock and materials', 'Construction subcontractors', 'Subcontractors and freelancers',
        'Staff costs', 'Travel', 'Vehicle and fuel', 'Mileage', 'Subsistence',
        'Rent and rates', 'Utilities', 'Insurance', 'Use of home', 'Repairs and maintenance',
        'Office', 'Phone and internet', 'Software', 'Marketing', 'Client entertainment',
        'Loan interest', 'Bank charges', 'Professional fees', 'Equipment', 'Training',
        'Subscriptions and memberships', 'Charity donations', 'Other'
      )`,
    ),
    check("expenses_ref_number_assigned", sql`${t.refNumber} > 0`),
    // VEHICLE_TYPES in src/lib/expenses/mileage.ts.
    check(
      "expenses_vehicle_type_known",
      sql`${t.vehicleType} is null or ${t.vehicleType} in ('car_or_van', 'motorcycle', 'bicycle')`,
    ),
    check(
      "expenses_lower_rate_miles_within_claim",
      sql`(${t.lowerRateMiles} is null) = (${t.lowerRatePence} is null) and (${t.lowerRateMiles} is null
        or (${t.mileageMiles} is not null and ${t.lowerRateMiles} between 1 and ${t.mileageMiles} and ${t.lowerRatePence} > 0))`,
    ),
    check(
      "expenses_home_claim_valid",
      sql`case when ${t.homeMonth} is null
        then ${t.homeHours} is null and ${t.homeWeeks} is null and ${t.homeWorkerId} is null
        else extract(day from ${t.homeMonth}) = 1 and ${t.mileageMiles} is null
          and (${t.homeHours} is null or ${t.homeWeeks} is null)
          and (${t.homeHours} is null or ${t.homeHours} >= 25)
          and (${t.homeWeeks} is null or ${t.homeWeeks} between 1 and 4) end`,
    ),
    check(
      "expenses_stated_payment_source_via_known",
      sql`${t.statedPaymentSourceVia} is null or ${t.statedPaymentSourceVia} in ('email', 'reply', 'assistant')`,
    ),
  ],
);

export const expenseReceipts = pgTable(
  "expense_receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    // Blob pathname (NOT a public URL) — served via an authorised route.
    blobPath: text("blob_path").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type"),
    sizeBytes: integer("size_bytes"),
    /** SHA-256 of the file, so the same receipt sent twice can be spotted. Null on older uploads. */
    contentSha256: text("content_sha256"),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_receipts_expense").on(t.expenseId),
    index("idx_receipts_sha256").on(t.contentSha256),
  ],
);

export const reimbursements = pgTable(
  "reimbursements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    payeeUserId: uuid("payee_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** Shown as REIMB-0001. Set once by a database trigger on insert, like expenses.refNumber. */
    refNumber: integer("ref_number").notNull().default(0),
    status: reimbursementStatusEnum("status").notNull().default("pending"),
    totalPence: integer("total_pence").notNull().default(0),
    /** Free text typed by the user, such as a bank payment reference. */
    reference: text("reference"),
    /** Date the run is paid on. Optional while pending; set from paidAt once paid. */
    reimbursementDate: date("reimbursement_date"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_reimbursements_company").on(t.companyId),
    uniqueIndex("uniq_reimbursements_company_ref_number").on(t.companyId, t.refNumber),
    check("reimbursements_ref_number_assigned", sql`${t.refNumber} > 0`),
  ],
);

export const reimbursementItems = pgTable(
  "reimbursement_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reimbursementId: uuid("reimbursement_id")
      .notNull()
      .references(() => reimbursements.id, { onDelete: "cascade" }),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "restrict" }),
  },
  (t) => [
    index("idx_reimb_items_reimb").on(t.reimbursementId),
    uniqueIndex("uniq_reimb_items_expense").on(t.expenseId),
  ],
);

/**
 * A company admin's permission for Alfa support to see the company's books,
 * read-only, until `expiresAt` or until revoked. A platform admin opens the
 * company with it from the platform portal; see src/lib/support/access.ts.
 */
export const supportAccessGrants = pgTable(
  "support_access_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    grantedByUserId: uuid("granted_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Why the admin turned it on, if they said. */
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** When support first opened the company with it, so the admins are told once. */
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }),
  },
  (t) => [index("idx_support_grants_company").on(t.companyId, t.expiresAt)],
);

/** Append-only audit trail of sensitive actions. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").references(() => companies.id, {
      onDelete: "cascade",
    }),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: text("action").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    meta: jsonb("meta"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_audit_company").on(t.companyId),
    index("idx_audit_entity").on(t.entityType, t.entityId),
  ],
);

// --- Phase 4: bank import & reconciliation ---

export const bankAccountSourceEnum = pgEnum("bank_account_source", ["csv", "feed"]);

/** Open Banking aggregators Alfa can take bank feeds from. */
export const bankFeedProviderEnum = pgEnum("bank_feed_provider", ["plaid"]);

export const bankConnectionStatusEnum = pgEnum("bank_connection_status", [
  "active",
  /** The bank wants the person to sign in again, or consent needs reconfirming. */
  "reauth_required",
  /** Syncs keep failing for another reason; see lastErrorCode. */
  "error",
  /** Disconnected by someone at the company, or removed at the bank. */
  "revoked",
]);

export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    provider: text("provider").notNull(),
    currency: text("currency").notNull().default("GBP"),
    /**
     * Last successful generic CSV column mapping (Other bank only).
     */
    csvMapping: jsonb("csv_mapping").$type<GenericCsvMapping>(),
    /**
     * Last four digits of the cards that pay from this account, so a card
     * shown on an emailed receipt can be recognised as a company card.
     */
    cardLast4s: text("card_last4s").array().notNull().default([]),
    /**
     * The account's balance at the close of openingBalanceDate, from a bank
     * statement. Balances at any other date are worked out from it and the
     * imported transactions.
     */
    openingBalancePence: integer("opening_balance_pence"),
    openingBalanceDate: date("opening_balance_date"),
    /** Where transactions come from: uploaded CSVs, or a live bank feed. */
    source: bankAccountSourceEnum("source").notNull().default("csv"),
    /** The live bank feed this account syncs from; null for CSV-only accounts. */
    connectionId: uuid("connection_id").references(() => bankConnections.id, { onDelete: "set null" }),
    /** The feed provider's id for this account, e.g. Plaid's account_id. */
    externalAccountId: text("external_account_id"),
    /** Last digits of the account number, as the feed provider gives them, to tell accounts apart. */
    accountMask: text("account_mask"),
    /**
     * Feed transactions booked before this date are not imported. Set to the
     * day after the last CSV row when an account with CSV history is linked,
     * so the two sources don't overlap.
     */
    feedStartDate: date("feed_start_date"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_bank_accounts_company").on(t.companyId),
    uniqueIndex("uniq_bank_accounts_feed_account")
      .on(t.connectionId, t.externalAccountId)
      .where(sql`${t.connectionId} is not null`),
    check(
      "bank_accounts_feed_account_linked",
      sql`(${t.connectionId} is null) or (${t.externalAccountId} is not null)`,
    ),
  ],
);


/**
 * A company's consent, through an aggregator, to read one bank login. One
 * connection can cover several bank_accounts (a current and a savings account,
 * for example). Credentials are sealed with the secret box and never leave
 * the server.
 */
export const bankConnections = pgTable(
  "bank_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    provider: bankFeedProviderEnum("provider").notNull(),
    /** The provider's id for the connection, e.g. Plaid's item_id. Webhooks name it. */
    externalId: text("external_id").notNull(),
    /** The provider's id for the bank, e.g. Plaid's institution_id. */
    institutionId: text("institution_id"),
    institutionName: text("institution_name"),
    status: bankConnectionStatusEnum("status").notNull().default("active"),
    /** Sealed provider credentials (Plaid's access_token); null once revoked. */
    credentialsSealed: text("credentials_sealed"),
    /** Where the next incremental sync carries on from, e.g. Plaid's next_cursor. */
    syncCursor: text("sync_cursor"),
    /** When the bank's consent runs out and must be reconfirmed; null when it doesn't. */
    consentExpiresAt: timestamp("consent_expires_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    lastErrorMessage: text("last_error_message"),
    /** Syncs that have failed in a row; reset by a successful one. Drives backoff. */
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** Scheduled syncs wait until this time after failures; null to sync on the next run. */
    nextSyncAfter: timestamp("next_sync_after", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    index("idx_bank_connections_company").on(t.companyId),
    uniqueIndex("uniq_bank_connections_external").on(t.provider, t.externalId),
    check(
      "bank_connections_credentials_while_live",
      sql`(${t.revokedAt} is null) = (${t.credentialsSealed} is not null)`,
    ),
  ],
);

export const bankSyncTriggerEnum = pgEnum("bank_sync_trigger", [
  "initial",
  "scheduled",
  "manual",
  "webhook",
]);

/** One sync of a bank connection, for support and the platform admin screens. */
export const bankSyncRuns = pgTable(
  "bank_sync_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => bankConnections.id, { onDelete: "cascade" }),
    trigger: bankSyncTriggerEnum("trigger").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Booked transactions the provider returned. */
    fetched: integer("fetched").notNull().default(0),
    inserted: integer("inserted").notNull().default(0),
    /** Already imported (same external id on the same account). */
    skipped: integer("skipped").notNull().default(0),
    skippedNonGbp: integer("skipped_non_gbp").notNull().default(0),
    /** Booked before the account's feedStartDate. */
    skippedBeforeStart: integer("skipped_before_start").notNull().default(0),
    /** For accounts at the bank that aren't linked to an Alfa bank account. */
    skippedUnlinked: integer("skipped_unlinked").notNull().default(0),
    /** Transactions the provider withdrew. Rows Alfa has are kept and flagged for review. */
    removed: integer("removed").notNull().default(0),
    /** New rows flagged as looking like a CSV row already on the account. */
    possibleDuplicates: integer("possible_duplicates").notNull().default(0),
    /** Rows the bank changed after sending them, updated to match. */
    updated: integer("updated").notNull().default(0),
    /**
     * Rows the bank changed that were already reconciled or in a locked
     * period, and rows it withdrew: left as they were and flagged for review.
     */
    changedForReview: integer("changed_for_review").notNull().default(0),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
  },
  (t) => [
    index("idx_bank_sync_runs_company").on(t.companyId),
    index("idx_bank_sync_runs_connection").on(t.connectionId, t.startedAt),
  ],
);

/** User-defined spending categories (reusable outside built-in Starling labels). */
export const bankSpendingCategories = pgTable(
  "bank_spending_categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_bank_spending_category_company_name").on(
      t.companyId,
      sql`lower(${t.name})`,
    ),
  ],
);

/**
 * What the bank did to a transaction after sending it, kept beside the row
 * for review: changed it (with its new values) or withdrew it.
 */
export type BankRevision =
  | {
      withdrawn?: false;
      bookedAt: string;
      amountPence: number;
      counterparty: string | null;
      reference: string | null;
      description: string | null;
      /** When Alfa received the change (ISO timestamp). */
      receivedAt: string;
    }
  | { withdrawn: true; receivedAt: string };

export const bankTransactions = pgTable(
  "bank_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bankAccountId: uuid("bank_account_id")
      .notNull()
      .references(() => bankAccounts.id, { onDelete: "cascade" }),
    /** Stable dedupe key from import (e.g. hash of date+amount+reference). */
    externalId: text("external_id").notNull(),
    bookedAt: date("booked_at").notNull(),
    amountPence: integer("amount_pence").notNull(),
    counterparty: text("counterparty"),
    reference: text("reference"),
    description: text("description"),
    spendingCategory: text("spending_category"),
    /** Suggested spending category, waiting for someone to accept or dismiss it. */
    suggestedCategory: text("suggested_category"),
    /** One line on why, e.g. "You put 3 earlier payments to Adobe in Software". */
    suggestedCategoryReason: text("suggested_category_reason"),
    /** "history" (learned from earlier categories) or "ai". */
    suggestedCategorySource: text("suggested_category_source"),
    /** Someone dismissed a suggestion here: don't suggest again. */
    categorySuggestionDismissed: boolean("category_suggestion_dismissed")
      .notNull()
      .default(false),
    tags: text("tags").array().notNull().default([]),
    notes: text("notes"),
    /** The team chose to show this note to their accountant (screens and pack). */
    noteSharedWithAccountant: boolean("note_shared_with_accountant").notNull().default(false),
    /**
     * A bank feed row that looks like one already imported from a CSV (same
     * account, date and amount, a similar counterparty). Shown for review,
     * never dropped; cleared when someone says it isn't a duplicate.
     */
    possibleDuplicateOfId: uuid("possible_duplicate_of_id").references(
      (): AnyPgColumn => bankTransactions.id,
      { onDelete: "set null" },
    ),
    raw: jsonb("raw"),
    /**
     * The bank's newer version of a feed row that was already reconciled or
     * in a locked period, so wasn't changed, or a note that the bank withdrew
     * the row. Shown for review; cleared when someone takes the bank's
     * version (removing a withdrawn row) or keeps Alfa's.
     */
    bankRevision: jsonb("bank_revision").$type<BankRevision>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_bank_tx_account").on(t.bankAccountId),
    index("idx_bank_tx_booked").on(t.bookedAt),
    uniqueIndex("uniq_bank_tx_external").on(t.bankAccountId, t.externalId),
  ],
);

/** User-defined coloured labels, shared by bank transactions and expenses. */
export const labels = pgTable(
  "labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    color: text("color").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_label_company_name").on(t.companyId, sql`lower(${t.name})`),
    check(
      "labels_color_known",
      sql`${t.color} in (
        'slate', 'red', 'orange', 'amber', 'green',
        'teal', 'blue', 'indigo', 'purple', 'pink'
      )`,
    ),
  ],
);

export const bankTransactionLabels = pgTable(
  "bank_transaction_labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bankTransactionId: uuid("bank_transaction_id")
      .notNull()
      .references(() => bankTransactions.id, { onDelete: "cascade" }),
    labelId: uuid("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("uniq_bank_transaction_label").on(t.bankTransactionId, t.labelId),
    index("idx_bank_transaction_labels_label").on(t.labelId),
  ],
);

export const expenseLabels = pgTable(
  "expense_labels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => expenses.id, { onDelete: "cascade" }),
    labelId: uuid("label_id")
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("uniq_expense_label").on(t.expenseId, t.labelId),
    index("idx_expense_labels_label").on(t.labelId),
  ],
);

export const reconciliationMatchTypeEnum = pgEnum("reconciliation_match_type", [
  "invoice_payment",
  "expense",
  "reimbursement",
  "other_income",
  "transfer",
  "tax_or_loan",
  "drawings", // sole trader: the owner took money out
  "money_put_in", // sole trader: the owner paid money in
  "salary", // limited company: net pay to a director or employee
]);

export const reconciliationMatches = pgTable(
  "reconciliation_matches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    bankTransactionId: uuid("bank_transaction_id")
      .notNull()
      .references(() => bankTransactions.id, { onDelete: "cascade" }),
    matchType: reconciliationMatchTypeEnum("match_type").notNull(),
    paymentId: uuid("payment_id").references(() => payments.id, {
      onDelete: "set null",
    }),
    invoiceId: uuid("invoice_id").references(() => invoices.id, {
      onDelete: "set null",
    }),
    expenseId: uuid("expense_id").references(() => expenses.id, {
      onDelete: "set null",
    }),
    reimbursementId: uuid("reimbursement_id").references(() => reimbursements.id, {
      onDelete: "set null",
    }),
    /** Who a salary payment went to. */
    personUserId: uuid("person_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Free-text note for credit explanations (other income / transfer / tax). */
    note: text("note"),
    /** Built-in or custom income category label; only for other_income. */
    incomeCategory: text("income_category"),
    /**
     * For a Refund: the expense category it refunds, so it reduces that cost
     * rather than counting as income. Null for other income, and for older
     * refunds still to sort.
     */
    refundCategory: text("refund_category"),
    confirmed: boolean("confirmed").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_recon_tx").on(t.bankTransactionId)],
);

/**
 * Cached Bank of England daily spot rates (foreign currency units per £1).
 * Used when matching foreign-currency expenses to GBP bank debits.
 */
export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    currency: text("currency").notNull(),
    observationDate: date("observation_date").notNull(),
    /** Units of foreign currency per one pound sterling. */
    foreignPerGbp: doublePrecision("foreign_per_gbp").notNull(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("uniq_fx_rates_currency_date").on(t.currency, t.observationDate),
  ],
);

/** Admin-defined other-income categories (in addition to built-ins). */
export const incomeCategories = pgTable(
  "income_categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_income_category_company_name").on(
      t.companyId,
      sql`lower(${t.name})`,
    ),
  ],
);

// --- Phase 5: dividends & shareholders ---

export const shareholders = pgTable(
  "shareholders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    shareCount: integer("share_count").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_shareholders_company").on(t.companyId)],
);

export const directorLoanEntryKindEnum = pgEnum("director_loan_entry_kind", [
  "opening", // signed balance at companies.opening_balances_as_at
  "drawing", // director took money from the company
  "paid_in", // director paid money into the company
]);

/**
 * Manual director's loan account movements. The balance also includes
 * expenses a director paid personally, less reimbursements paid to them.
 */
export const directorLoanEntries = pgTable(
  "director_loan_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    directorUserId: uuid("director_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    kind: directorLoanEntryKindEnum("kind").notNull(),
    entryDate: date("entry_date").notNull(),
    /** Positive for drawings and paid in; signed for opening (negative = overdrawn). */
    amountPence: integer("amount_pence").notNull(),
    description: text("description"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_director_loan_entries_company").on(t.companyId)],
);

/**
 * What a trial balance line was taken as, when one is imported for the
 * opening position. Alfa has no balance sheet, so only bank, director's loan
 * and retained earnings (with the year's profit and loss lines) feed figures;
 * the rest are kept for the accountant in the year-end pack.
 */
export const openingBalanceLineKindEnum = pgEnum("opening_balance_line_kind", [
  "bank",
  "debtors",
  "creditors",
  "vat",
  "corporation_tax",
  "paye",
  "director_loan",
  "share_capital",
  "retained_earnings",
  "profit_and_loss",
  "fixed_assets",
  "other_asset",
  "other_liability",
]);

export type OpeningBalanceLineKind = (typeof openingBalanceLineKindEnum.enumValues)[number];

/** The lines of the trial balance imported for companies.opening_balances_as_at. */
export const openingBalanceLines = pgTable(
  "opening_balance_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    asAt: date("as_at").notNull(),
    position: integer("position").notNull(),
    accountName: text("account_name").notNull(),
    accountCode: text("account_code"),
    debitPence: integer("debit_pence").notNull().default(0),
    creditPence: integer("credit_pence").notNull().default(0),
    kind: openingBalanceLineKindEnum("kind").notNull(),
    bankAccountId: uuid("bank_account_id").references(() => bankAccounts.id, { onDelete: "set null" }),
    directorUserId: uuid("director_user_id").references(() => users.id, { onDelete: "set null" }),
    importedByUserId: uuid("imported_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_opening_balance_lines_company").on(t.companyId, t.asAt)],
);

export const dividendDeclarations = pgTable(
  "dividend_declarations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    declaredAt: date("declared_at").notNull(),
    totalPence: integer("total_pence").notNull(),
    notes: text("notes"),
    /** Distributable reserves estimated when declared, before this dividend. */
    availableReservesPence: integer("available_reserves_pence"),
    /** Declared over the estimate after confirming the accountant had checked. */
    overReservesConfirmed: boolean("over_reserves_confirmed").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_dividend_declarations_company").on(t.companyId)],
);

/**
 * Statutory deadlines marked as filed. Deadlines themselves are worked out
 * from the company's dates (see `src/lib/deadlines`); a row here records that
 * the one of `kind` due on `dueDate` has been dealt with.
 */
export const deadlineFilings = pgTable(
  "deadline_filings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dueDate: date("due_date").notNull(),
    filedOn: date("filed_on").notNull(),
    filedByUserId: uuid("filed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uq_deadline_filings_company_kind_due").on(t.companyId, t.kind, t.dueDate),
  ],
);

export const dividendPayouts = pgTable(
  "dividend_payouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    declarationId: uuid("declaration_id")
      .notNull()
      .references(() => dividendDeclarations.id, { onDelete: "cascade" }),
    shareholderId: uuid("shareholder_id").references(() => shareholders.id, {
      onDelete: "set null",
    }),
    /** Snapshot of shareholder name at declare time (accountant export). */
    shareholderName: text("shareholder_name").notNull(),
    /** Snapshot of share holding at declare time (null on older payouts). */
    shareCount: integer("share_count"),
    amountPence: integer("amount_pence").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_dividend_payouts_declaration").on(t.declarationId)],
);

// --- Phase 6: quotes, orders & recurring invoices ---

export const orderStatusEnum = pgEnum("order_status", [
  "draft",
  "active",
  "completed",
  "cancelled",
]);

export const quoteStatusEnum = pgEnum("quote_status", [
  "draft",
  "sent",
  "accepted",
  "declined",
]);

export const quoteVersionSourceEnum = pgEnum("quote_version_source", [
  "create",
  "edit",
  "rollback",
]);

export const quoteDeclineReasonCategories = pgTable(
  "quote_decline_reason_categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_quote_decline_reason_categories_company_name").on(
      t.companyId,
      sql`lower(${t.name})`,
    ),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    quoteId: uuid("quote_id").unique(),
    status: orderStatusEnum("status").notNull().default("active"),
    issueDate: date("issue_date"),
    notes: text("notes"),
    /** Sterling estimate at the order's rate. */
    netPence: integer("net_pence").notNull().default(0),
    vatPence: integer("vat_pence").notNull().default(0),
    grossPence: integer("gross_pence").notNull().default(0),
    ...documentCurrencyColumns(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("orders_sterling_totals_match", sterlingTotalsMatch(t)),
    uniqueIndex("uniq_orders_company_number").on(t.companyId, t.number),
    index("idx_orders_company").on(t.companyId),
    index("idx_orders_client").on(t.clientId),
    index("idx_orders_status").on(t.status),
  ],
);

export const orderLineItems = pgTable(
  "order_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    /** Fractional quantities allowed (e.g. 1.5 days). */
    quantity: numeric("quantity", { precision: 12, scale: 3, mode: "number" })
      .notNull()
      .default(1),
    unitPricePence: integer("unit_price_pence").notNull().default(0),
    vatRate: integer("vat_rate").notNull().default(0),
    /** What kind of supply this is (item 17). Required since migration 0099. */
    taxCode: taxCodeEnum("tax_code").notNull(),
    /** The backfill could only guess the tax code; a person should check it. */
    taxCodeNeedsReview: boolean("tax_code_needs_review").notNull().default(false),
    /** Line discount percentage (0–100), applied before VAT. */
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    index("idx_order_lines_order").on(t.orderId),
    check("order_line_items_tax_code_rate", taxCodeMatchesRate(t)),
  ],
);

export const orderPaymentMilestones = pgTable(
  "order_payment_milestones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    amountPence: integer("amount_pence"),
    percentBasisPoints: integer("percent_basis_points"),
    dueDate: date("due_date"),
    dueInDays: integer("due_in_days"),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("idx_order_milestones_order").on(t.orderId)],
);

export const quotes = pgTable(
  "quotes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    number: text("number").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    status: quoteStatusEnum("status").notNull().default("draft"),
    /** Monotonic revision number; incremented on each edit or rollback. */
    version: integer("version").notNull().default(1),
    issueDate: date("issue_date"),
    validUntil: date("valid_until"),
    notes: text("notes"),
    /** Sterling estimate at the quote's rate. */
    netPence: integer("net_pence").notNull().default(0),
    vatPence: integer("vat_pence").notNull().default(0),
    grossPence: integer("gross_pence").notNull().default(0),
    ...documentCurrencyColumns(),
    orderId: uuid("order_id")
      .unique()
      .references(() => orders.id, { onDelete: "set null" }),
    declinedReasonCategory: text("declined_reason_category"),
    declinedReasonNarrative: text("declined_reason_narrative"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    /** Unguessable public accept token (raw; only in URL/email and this column). */
    publicToken: text("public_token"),
    /** First time the client opened the public quote page. */
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    /**
     * When the client accepts online, raise the first payment milestone as a
     * sent invoice and take them straight to payment.
     */
    depositOnAccept: boolean("deposit_on_accept").notNull().default(false),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** Blob pathname for the generated PDF (served via authorised route). */
    pdfBlobPath: text("pdf_blob_path"),
  },
  (t) => [
    check("quotes_sterling_totals_match", sterlingTotalsMatch(t)),
    uniqueIndex("uniq_quotes_company_number").on(t.companyId, t.number),
    index("idx_quotes_company").on(t.companyId),
    uniqueIndex("uniq_quotes_public_token")
      .on(t.publicToken)
      .where(sql`${t.publicToken} is not null`),
  ],
);

export const quoteVersions = pgTable(
  "quote_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    clientId: uuid("client_id").notNull(),
    issueDate: date("issue_date"),
    validUntil: date("valid_until"),
    notes: text("notes"),
    /** Sterling estimate at the quote version's rate. */
    netPence: integer("net_pence").notNull().default(0),
    vatPence: integer("vat_pence").notNull().default(0),
    grossPence: integer("gross_pence").notNull().default(0),
    ...documentCurrencyColumns(),
    /** [{ description, quantity, unitPricePence, vatRate, discountPercent?, position }] */
    lines: jsonb("lines").notNull(),
    source: quoteVersionSourceEnum("source").notNull(),
    rolledBackFromVersion: integer("rolled_back_from_version"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("quote_versions_sterling_totals_match", sterlingTotalsMatch(t)),
    uniqueIndex("uniq_quote_versions_quote_version").on(t.quoteId, t.version),
    index("idx_quote_versions_quote").on(t.quoteId),
  ],
);

export const quoteLineItems = pgTable(
  "quote_line_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    /** Fractional quantities allowed (e.g. 1.5 days). */
    quantity: numeric("quantity", { precision: 12, scale: 3, mode: "number" })
      .notNull()
      .default(1),
    unitPricePence: integer("unit_price_pence").notNull().default(0),
    vatRate: integer("vat_rate").notNull().default(0),
    /** What kind of supply this is (item 17). Required since migration 0099. */
    taxCode: taxCodeEnum("tax_code").notNull(),
    /** The backfill could only guess the tax code; a person should check it. */
    taxCodeNeedsReview: boolean("tax_code_needs_review").notNull().default(false),
    /** Line discount percentage (0–100), applied before VAT. */
    discountPercent: numeric("discount_percent", { precision: 5, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    position: integer("position").notNull().default(0),
  },
  (t) => [
    index("idx_quote_lines_quote").on(t.quoteId),
    check("quote_line_items_tax_code_rate", taxCodeMatchesRate(t)),
  ],
);

export const quotePaymentMilestones = pgTable(
  "quote_payment_milestones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    quoteId: uuid("quote_id")
      .notNull()
      .references(() => quotes.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    amountPence: integer("amount_pence"),
    percentBasisPoints: integer("percent_basis_points"),
    dueDate: date("due_date"),
    dueInDays: integer("due_in_days"),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("idx_quote_milestones_quote").on(t.quoteId)],
);

export const sendJobs = pgTable(
  "send_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: sendJobKindEnum("kind").notNull(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    /** User who triggered a manual send; null for cron/recurring jobs. */
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    status: sendJobStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** Processing lease: a worker owns the job until this time (crash recovery). */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /** Reminder schedule step (days from due date) this reminder is for. */
    reminderStep: integer("reminder_step"),
  },
  (t) => [
    index("idx_send_jobs_company").on(t.companyId),
    index("idx_send_jobs_status").on(t.status),
    index("idx_send_jobs_invoice").on(t.invoiceId),
    uniqueIndex("uniq_send_jobs_pending")
      .on(t.kind, t.invoiceId)
      .where(sql`${t.status} = 'pending'`),
  ],
);

export const inboundEmailJobs = pgTable(
  "inbound_email_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    resendEmailId: text("resend_email_id").notNull().unique(),
    fromEmail: text("from_email").notNull(),
    toEmail: text("to_email").notNull(),
    subject: text("subject"),
    status: inboundEmailJobStatusEnum("status").notNull().default("pending"),
    /** First expense created; see expenses.inboundEmailJobId for all of them. */
    expenseId: uuid("expense_id").references((): AnyPgColumn => expenses.id, {
      onDelete: "set null",
    }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    /** Processing lease: a worker owns the job until this time (crash recovery). */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /** When we emailed the sender to ask how they paid (no clue found in the claim). */
    paymentQuestionSentAt: timestamp("payment_question_sent_at", { withTimezone: true }),
    /** Set on a reply to that question: the claim job it answered. */
    answersJobId: uuid("answers_job_id").references((): AnyPgColumn => inboundEmailJobs.id, {
      onDelete: "set null",
    }),
    /** The email body exactly as sent, so reviewers can read it. Either may be null. */
    bodyHtml: text("body_html"),
    bodyText: text("body_text"),
  },
  (t) => [
    index("idx_inbound_email_jobs_company").on(t.companyId),
    index("idx_inbound_email_jobs_status").on(t.status),
    index("idx_inbound_email_jobs_created").on(t.createdAt),
  ],
);

export const recurringInvoices = pgTable(
  "recurring_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "restrict" }),
    /** Display name for the schedule (e.g. "Acme retainer"). */
    name: text("name").notNull(),
    /** JSON line template: [{description, quantity, unitPricePence, vatRate, discountPercent?}] */
    /** Currency of generated invoices; template prices are in it. */
    currency: text("currency").notNull().default("GBP"),
    lineTemplate: jsonb("line_template").notNull(),
    notes: text("notes"),
    /** Day of month to generate (1–28). */
    dayOfMonth: integer("day_of_month").notNull().default(1),
    /** monthly, quarterly or yearly. */
    frequency: text("frequency").notNull().default("monthly"),
    /**
     * Quarterly and yearly only: a month the schedule runs in (1–12). Quarterly
     * also runs every third month from it; null for monthly.
     */
    anchorMonth: integer("anchor_month"),
    /** After create: leave as draft, or email via outbox. */
    onGenerate: text("on_generate").notNull().default("draft"),
    /** Stop generating after this calendar date (inclusive last day). */
    endsOn: date("ends_on"),
    /** Stop after this many successful generations. */
    maxOccurrences: integer("max_occurrences"),
    occurrenceCount: integer("occurrence_count").notNull().default(0),
    /** Cached next run date for UI (YYYY-MM-DD). */
    nextRunOn: date("next_run_on"),
    enabled: boolean("enabled").notNull().default(false),
    lastGeneratedAt: timestamp("last_generated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_recurring_invoices_company").on(t.companyId),
    check(
      "recurring_invoices_day_of_month_range",
      sql`${t.dayOfMonth} >= 1 and ${t.dayOfMonth} <= 28`,
    ),
    check("recurring_invoices_on_generate", sql`${t.onGenerate} in ('draft', 'send')`),
    check(
      "recurring_invoices_frequency",
      sql`${t.frequency} in ('monthly', 'quarterly', 'yearly')`,
    ),
    check(
      "recurring_invoices_anchor_month",
      sql`(${t.frequency} = 'monthly' and ${t.anchorMonth} is null) or (${t.frequency} <> 'monthly' and ${t.anchorMonth} is not null and ${t.anchorMonth} between 1 and 12)`,
    ),
  ],
);

export const billingPlanEnum = pgEnum("billing_plan", [
  "trial",
  "essentials",
  "premium",
]);
export const billingStatusEnum = pgEnum("billing_status", [
  "trialing",
  "active",
  "past_due",
  "canceled",
  "unpaid",
]);
export const billingAccessEnum = pgEnum("billing_access", [
  "standard",
  "complimentary_unlimited",
]);
export const billingIntervalEnum = pgEnum("billing_interval", [
  "month",
  "year",
]);

/** Per-company subscription / trial state (synced from Stripe + platform grants). */
export const companyBilling = pgTable(
  "company_billing",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" })
      .unique(),
    plan: billingPlanEnum("plan").notNull().default("trial"),
    status: billingStatusEnum("status").notNull().default("trialing"),
    access: billingAccessEnum("access").notNull().default("standard"),
    stripeCustomerId: text("stripe_customer_id"),
    stripeSubscriptionId: text("stripe_subscription_id"),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    billingInterval: billingIntervalEnum("billing_interval"),
    complimentaryGrantedAt: timestamp("complimentary_granted_at", {
      withTimezone: true,
    }),
    complimentaryGrantedByUserId: uuid(
      "complimentary_granted_by_user_id",
    ).references(() => users.id, { onDelete: "set null" }),
    complimentaryNote: text("complimentary_note"),
    complimentaryExpiresAt: timestamp("complimentary_expires_at", {
      withTimezone: true,
    }),
    pastDueSince: timestamp("past_due_since", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("idx_company_billing_stripe_customer").on(t.stripeCustomerId),
    index("idx_company_billing_stripe_subscription").on(t.stripeSubscriptionId),
    index("idx_company_billing_status").on(t.status),
  ],
);

/** Editable plan limits (seeded; managed in platform admin). */
export const subscriptionTiers = pgTable("subscription_tiers", {
  slug: text("slug").primaryKey(),
  name: text("name").notNull(),
  /** Max company members; 0 = unlimited for that tier. */
  maxUsers: integer("max_users").notNull(),
  vatExport: boolean("vat_export").notNull().default(false),
  liveBankFeed: boolean("live_bank_feed").notNull().default(false),
  prioritySupport: boolean("priority_support").notNull().default(false),
  /** Choose from the library of invoice, credit note and quote templates. */
  invoiceTemplates: boolean("invoice_templates").notNull().default(true),
  /** Design custom invoice, quote and credit note templates. */
  invoiceDesigner: boolean("invoice_designer").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/** Idempotent Stripe webhook processing. */
export const stripeWebhookEvents = pgTable("stripe_webhook_events", {
  eventId: text("event_id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/** Dedupes lifecycle billing emails (cron + webhook). */
export const billingEmailLog = pgTable(
  "billing_email_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    template: text("template").notNull(),
    periodKey: text("period_key").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_billing_email_log_company_template_period").on(
      t.companyId,
      t.template,
      t.periodKey,
    ),
    index("idx_billing_email_log_company").on(t.companyId),
  ],
);

/** Singleton platform knobs (id = 1). Secrets stay in env. */
export const platformSettings = pgTable("platform_settings", {
  id: integer("id").primaryKey(),
  maintenanceBanner: text("maintenance_banner"),
  /** Platform-wide receipt OCR provider: "local" (Tesseract) or "ai_gateway". */
  defaultReceiptOcrProvider: text("default_receipt_ocr_provider")
    .notNull()
    .default("local"),
  /** Platform-wide AI Gateway model when provider is "ai_gateway". */
  defaultReceiptOcrModel: text("default_receipt_ocr_model")
    .notNull()
    .default("google/gemini-2.5-flash"),
  /** AI Gateway model the bookkeeper answers questions with. */
  assistantModel: text("assistant_model")
    .notNull()
    .default("anthropic/claude-sonnet-5.5"),
  lastCronDailyAt: timestamp("last_cron_daily_at", { withTimezone: true }),
  lastCronInboundAt: timestamp("last_cron_inbound_at", { withTimezone: true }),
  /** Stripe Price IDs for paid plans (managed in Platform → Settings). */
  stripePriceEssentialsMonthly: text("stripe_price_essentials_monthly"),
  stripePriceEssentialsYearly: text("stripe_price_essentials_yearly"),
  stripePricePremiumMonthly: text("stripe_price_premium_monthly"),
  stripePricePremiumYearly: text("stripe_price_premium_yearly"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Persisted app-level errors/warnings for the platform portal. */
export const platformLogs = pgTable(
  "platform_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    level: text("level").notNull(),
    source: text("source").notNull(),
    message: text("message").notNull(),
    digest: text("digest"),
    companyId: uuid("company_id").references(() => companies.id, {
      onDelete: "set null",
    }),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    meta: jsonb("meta"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_platform_logs_level_created").on(t.level, t.createdAt),
    index("idx_platform_logs_source").on(t.source),
    index("idx_platform_logs_created").on(t.createdAt),
  ],
);

/** Append-only support notes visible only in the platform portal. */
export const companySupportNotes = pgTable(
  "company_support_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_company_support_notes_company").on(t.companyId)],
);

/** A question from the accountant to the team, about one record or in general. */
export const accountantQueries = pgTable(
  "accountant_queries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    status: text("status").notNull().default("open"),
    /** Null for a general question. Not a foreign key: it can point at several tables. */
    recordKind: text("record_kind"),
    recordId: uuid("record_id"),
    /** Snapshot such as "INV-0042", so the thread still reads if the record is deleted. */
    recordLabel: text("record_label"),
    raisedByUserId: uuid("raised_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_accountant_queries_status").on(t.companyId, t.status, t.updatedAt),
    index("idx_accountant_queries_record").on(t.companyId, t.recordKind, t.recordId),
    check("accountant_queries_status_known", sql`${t.status} in ('open', 'answered', 'closed')`),
    check(
      "accountant_queries_record_kind_known",
      sql`${t.recordKind} is null or ${t.recordKind} in (
        'invoice', 'credit_note', 'expense', 'reimbursement', 'bank_transaction',
        'dividend_declaration', 'shareholder', 'recurring_invoice'
      )`,
    ),
  ],
);

/** Append-only messages in an accountant query thread. */
export const accountantQueryMessages = pgTable(
  "accountant_query_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    queryId: uuid("query_id")
      .notNull()
      .references(() => accountantQueries.id, { onDelete: "cascade" }),
    authorUserId: uuid("author_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("idx_accountant_query_messages_query").on(t.companyId, t.queryId, t.createdAt)],
);

/** Ledger for install-time data migrations (see src/db/data-migrate.ts). */
/**
 * One row per accounting period someone has reviewed or exported on the Year
 * end page. No row means the year has not been started.
 */
export const yearEndRuns = pgTable(
  "year_end_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    periodFrom: date("period_from").notNull(),
    periodTo: date("period_to").notNull(),
    /** When the checks were last looked at, and how many items they listed. */
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }).defaultNow().notNull(),
    outstandingChecks: integer("outstanding_checks").notNull().default(0),
    exportedAt: timestamp("exported_at", { withTimezone: true }),
    exportedByUserId: uuid("exported_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    uniqueIndex("uniq_year_end_runs_period").on(t.companyId, t.periodFrom, t.periodTo),
  ],
);

/**
 * What the owner said about one item of a period's Notes for the accountant:
 * a confirmation, an explanation, or a yes/no answer. One row per item.
 */
export const yearEndResponses = pgTable(
  "year_end_responses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    periodFrom: date("period_from").notNull(),
    periodTo: date("period_to").notNull(),
    /** Which note item this answers, e.g. `bank-close:<bank account id>` or `general`. Never shown. */
    itemKey: text("item_key").notNull(),
    explanation: text("explanation"),
    /** The answer to the item's yes/no question; null until answered. */
    answer: boolean("answer"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedByUserId: uuid("confirmed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    /** The figure that was confirmed. The confirmation only stands while the note still shows it. */
    confirmedValue: text("confirmed_value"),
    /** Why an earlier confirmation was removed, until the item is confirmed again. */
    clearedReason: text("cleared_reason"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_year_end_responses_item").on(
      t.companyId,
      t.periodFrom,
      t.periodTo,
      t.itemKey,
    ),
  ],
);

export const dataMigrationStatusEnum = pgEnum("data_migration_status", [
  "pending_effects",
  "applied",
  "failed",
]);

export const dataMigrations = pgTable("data_migrations", {
  id: text("id").primaryKey(),
  checksum: text("checksum").notNull(),
  status: dataMigrationStatusEnum("status").notNull(),
  error: text("error"),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const pushPlatformEnum = pgEnum("push_platform", ["web", "fcm", "apns"]);

/**
 * Per-user in-app notification. Soft-deleted via `deletedAt`.
 * `dedupeKey` prevents duplicate scheduled reminders for the same recipient.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    href: text("href"),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    dedupeKey: text("dedupe_key"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    readAt: timestamp("read_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("idx_notifications_user_company_created").on(
      t.userId,
      t.companyId,
      t.createdAt,
    ),
    index("idx_notifications_unread")
      .on(t.userId, t.companyId)
      .where(sql`${t.readAt} is null and ${t.deletedAt} is null`),
    uniqueIndex("uniq_notifications_user_dedupe")
      .on(t.userId, t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null`),
  ],
);

/** Company-wide default channel matrix per notification event type. */
export const notificationPreferences = pgTable("notification_preferences", {
  companyId: uuid("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  defaults: jsonb("defaults")
    .$type<Record<string, unknown>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Sparse per-user channel overrides for a company. */
export const userNotificationPreferences = pgTable(
  "user_notification_preferences",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    overrides: jsonb("overrides")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    /** Push alerts say only "New notification in Alfa", so nothing shows on a locked phone. */
    hidePushDetails: boolean("hide_push_details").notNull().default(false),
    /** When this person is reminded of filing deadlines; null means the defaults. */
    deadlineReminders: jsonb("deadline_reminders").$type<DeadlineReminderSteps>(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_user_notification_prefs").on(t.userId, t.companyId),
  ],
);

/** Browser Web Push and mobile FCM/APNs device subscriptions. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").references(() => companies.id, {
      onDelete: "cascade",
    }),
    platform: pushPlatformEnum("platform").notNull(),
    /** Web Push endpoint URL, or FCM/APNs device token. */
    endpoint: text("endpoint").notNull(),
    keys: jsonb("keys").$type<{ p256dh?: string; auth?: string }>(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("uniq_push_subscriptions_user_endpoint").on(t.userId, t.endpoint),
    index("idx_push_subscriptions_user").on(t.userId),
  ],
);

/**
 * An AI assistant someone has connected to Alfa over MCP, one row per person
 * and OAuth client. Disconnecting sets `revokedAt`, and Alfa refuses that
 * client's tokens from then on, whatever the identity provider still allows.
 */
export const assistantConnections = pgTable(
  "assistant_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    oauthClientId: text("oauth_client_id").notNull(),
    /** What the assistant calls itself, e.g. "claude-ai". Null until it says. */
    clientName: text("client_name"),
    firstUsedAt: timestamp("first_used_at", { withTimezone: true }).defaultNow().notNull(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** The person has let this assistant create drafts. Off until they choose. */
    allowDrafts: boolean("allow_drafts").notNull().default(false),
  },
  (t) => [uniqueIndex("uniq_assistant_connections_user_client").on(t.userId, t.oauthClientId)],
);

/**
 * A draft an assistant asked for, keyed by its details. The unique index lets
 * exactly one of several identical calls create it; the others get its id.
 */
export const assistantDraftRequests = pgTable(
  "assistant_draft_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestKey: text("request_key").notNull(),
    /** What it created; null while it's being created. */
    entityId: uuid("entity_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_assistant_draft_requests_key").on(t.companyId, t.userId, t.requestKey)],
);

/**
 * Fixed-window counters for rate limits (see src/lib/rate-limit.ts). Keys
 * name who is limited, such as an IP or an assistant connection; no company
 * owns a row. The daily cron deletes old windows.
 */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] }), index("idx_rate_limit_buckets_window").on(t.windowStart)],
);

export type EntityType = (typeof entityTypeEnum.enumValues)[number];
export type Company = typeof companies.$inferSelect;
export type PlatformSettings = typeof platformSettings.$inferSelect;
export type PlatformLogLevel = "error" | "warn" | "info";
export type BillingPlan = (typeof billingPlanEnum.enumValues)[number];
export type BillingStatus = (typeof billingStatusEnum.enumValues)[number];
/** Which HMRC environment a connection is for. */
export const hmrcEnvironmentEnum = pgEnum("hmrc_environment", ["sandbox", "production"]);

/**
 * A company's authority for Alfa to call HMRC's APIs on its behalf (roadmap
 * item 17). Tokens are sealed with src/lib/crypto/secret-box.ts and are never
 * stored in the clear. At most one active connection per company and
 * environment; disconnecting keeps the row, with its tokens cleared.
 */
export const hmrcConnections = pgTable(
  "hmrc_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** Space-separated scopes HMRC granted, e.g. "read:vat write:vat". */
    scopes: text("scopes").notNull(),
    /** Sealed; null once disconnected. */
    accessTokenSealed: text("access_token_sealed"),
    refreshTokenSealed: text("refresh_token_sealed"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }).notNull(),
    /** When the company's grant (and so the refresh token) runs out: 18 months after connecting. */
    grantExpiresAt: timestamp("grant_expires_at", { withTimezone: true }).notNull(),
    connectedByUserId: uuid("connected_by_user_id").references(() => users.id, { onDelete: "set null" }),
    connectedAt: timestamp("connected_at", { withTimezone: true }).defaultNow().notNull(),
    lastRefreshedAt: timestamp("last_refreshed_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedByUserId: uuid("revoked_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** When VAT obligations were last fetched over this connection; null until the first sync. */
    vatObligationsSyncedAt: timestamp("vat_obligations_synced_at", { withTimezone: true }),
    /** When VAT liabilities and payments were last fetched over this connection; null until the first sync. */
    vatAccountSyncedAt: timestamp("vat_account_synced_at", { withTimezone: true }),
    /** When Income Tax businesses and obligations were last fetched over this connection; null until the first sync. */
    itsaSyncedAt: timestamp("itsa_synced_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_hmrc_connections_company").on(t.companyId),
    uniqueIndex("uniq_hmrc_connections_active")
      .on(t.companyId, t.environment)
      .where(sql`${t.revokedAt} is null`),
    check(
      "hmrc_connections_tokens_while_active",
      sql`(${t.revokedAt} is null) = (${t.accessTokenSealed} is not null and ${t.refreshTokenSealed} is not null)`,
    ),
  ],
);

/**
 * A pending "Connect to HMRC": the state sent to HMRC, stored as a hash, so
 * the callback can only finish a connection that this company's admin
 * started, once, within a few minutes.
 */
export const hmrcOauthStates = pgTable(
  "hmrc_oauth_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** SHA-256 of the state, base64url. */
    stateHash: text("state_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_hmrc_oauth_states_hash").on(t.stateHash),
    index("idx_hmrc_oauth_states_company").on(t.companyId),
  ],
);

/** What was sent to HMRC. VAT returns first (roadmap item 18); more kinds later. */
export const taxSubmissionKindEnum = pgEnum("tax_submission_kind", ["vat_return", "itsa_quarterly", "itsa_final_declaration"]);

/**
 * Every submission Alfa makes to HMRC for a company, accepted or not: what
 * was sent and what came back (with secrets removed), HMRC's receipt, who
 * submitted it and the books lock date it applied. Recorded by
 * src/lib/tax/submissions.ts, which moves the lock in the same transaction.
 */
export const taxSubmissions = pgTable(
  "tax_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: taxSubmissionKindEnum("kind").notNull(),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** HMRC's key for the period, e.g. "24A1" for a VAT return. */
    periodKey: text("period_key").notNull(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    /** The body sent, with secrets removed. */
    request: jsonb("request").$type<Record<string, unknown>>().notNull(),
    /** HMRC's answer, with secrets removed; null when HMRC couldn't be reached. */
    response: jsonb("response").$type<Record<string, unknown>>(),
    /** HTTP status HMRC answered with; null when it couldn't be reached. */
    httpStatus: integer("http_status"),
    /** HMRC's receipt (the form bundle number for a VAT return), set once accepted. */
    receiptId: text("receipt_id"),
    /** HMRC's X-CorrelationId, for support queries. */
    correlationId: text("correlation_id"),
    submittedByUserId: uuid("submitted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).defaultNow().notNull(),
    /** The books lock date after this submission; null when it didn't move the lock. */
    lockedThrough: date("locked_through", { mode: "string" }),
  },
  (t) => [
    index("idx_tax_submissions_company").on(t.companyId, t.kind, t.periodKey),
    uniqueIndex("uniq_tax_submissions_accepted")
      .on(t.companyId, t.environment, t.kind, t.periodKey)
      .where(sql`${t.receiptId} is not null`),
  ],
);

/**
 * A VAT return someone has prepared (roadmap item 18, PR 3): the boxes as they
 * stood, so whoever submits can see whether anything has changed since. One
 * per company and period; preparing again replaces it.
 */
export const vatReturnPreparations = pgTable(
  "vat_return_preparations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    /** HMRC's key for the period, when it came from HMRC's obligations. */
    periodKey: text("period_key"),
    /** The nine boxes when it was prepared (pence for 1 to 5, whole pounds for 6 to 9). */
    boxes: jsonb("boxes").$type<Record<string, number>>().notNull(),
    note: text("note"),
    preparedByUserId: uuid("prepared_by_user_id").references(() => users.id, { onDelete: "set null" }),
    preparedAt: timestamp("prepared_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_vat_return_preparations_period").on(t.companyId, t.periodStart, t.periodEnd)],
);

export const vatObligationStatusEnum = pgEnum("vat_obligation_status", ["open", "fulfilled"]);

/**
 * The VAT return periods HMRC expects from a company (roadmap item 18), as
 * HMRC's obligations API last reported them. Deadlines show these in place of
 * the calculated quarters once a sync has run for the active connection.
 */
export const vatObligations = pgTable(
  "vat_obligations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** HMRC's key for the period, sent back when the return is submitted. */
    periodKey: text("period_key").notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    status: vatObligationStatusEnum("status").notNull(),
    /** When HMRC received the return; null while open. */
    receivedOn: date("received_on", { mode: "string" }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("uniq_vat_obligations_period").on(t.companyId, t.environment, t.periodKey),
    index("idx_vat_obligations_due").on(t.companyId, t.environment, t.dueDate),
  ],
);

/**
 * What HMRC says the company owes for VAT (roadmap item 18, PR 5), as its
 * liabilities API last reported it. HMRC gives these no id, so each sync
 * replaces the company's rows for the environment.
 */
export const vatLiabilities = pgTable(
  "vat_liabilities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** HMRC's charge type, such as "VAT Return Debit Charge". */
    type: text("type").notNull(),
    periodStart: date("period_start", { mode: "string" }),
    periodEnd: date("period_end", { mode: "string" }),
    originalAmountPence: integer("original_amount_pence").notNull(),
    /** Still to pay; null when HMRC doesn't say, which it does once a charge is cleared. */
    outstandingAmountPence: integer("outstanding_amount_pence"),
    dueDate: date("due_date", { mode: "string" }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("idx_vat_liabilities_company").on(t.companyId, t.environment)],
);

/** VAT payments HMRC has received from the company, as its payments API last reported them. */
export const vatPayments = pgTable(
  "vat_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    amountPence: integer("amount_pence").notNull(),
    /** When HMRC received it; HMRC leaves this out for some payment types. */
    receivedOn: date("received_on", { mode: "string" }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("idx_vat_payments_company").on(t.companyId, t.environment)],
);

/**
 * The VAT returns HMRC holds for filed periods (roadmap item 18, PR 6), read
 * back once each, so a filed period can show HMRC's figures beside what Alfa
 * sent and what the books say now. A filed return doesn't change at HMRC:
 * errors are corrected on a later return.
 */
export const vatFiledReturns = pgTable(
  "vat_filed_returns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    periodKey: text("period_key").notNull(),
    /**
     * The nine boxes as HMRC holds them, in Alfa's units (pence for 1 to 5,
     * whole pounds for 6 to 9). Null when HMRC has no copy to give, as for
     * returns filed before Making Tax Digital.
     */
    boxes: jsonb("boxes").$type<Record<string, number>>(),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex("uniq_vat_filed_returns_period").on(t.companyId, t.environment, t.periodKey)],
);

/**
 * A correction of earlier VAT return errors carried into a later return
 * (roadmap item 18, PR 6; HMRC VAT Notice 700/45). Only errors under the
 * threshold can be corrected this way. The amount is fixed when the
 * correction is added, so later changes to the earlier period show as a new
 * error rather than moving a correction already made.
 */
export const vatReturnCorrections = pgTable(
  "vat_return_corrections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** The filed return the error was on. */
    sourcePeriodKey: text("source_period_key").notNull(),
    sourcePeriodStart: date("source_period_start", { mode: "string" }).notNull(),
    sourcePeriodEnd: date("source_period_end", { mode: "string" }).notNull(),
    /** The return the correction goes on. */
    periodKey: text("period_key").notNull(),
    /** Signed: positive when more VAT is owed to HMRC, negative when HMRC owes the company. */
    netErrorPence: integer("net_error_pence").notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** Set when HMRC accepts the return carrying it; until then it can be taken out again. */
    filedAt: timestamp("filed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("uniq_vat_return_corrections").on(t.companyId, t.environment, t.sourcePeriodKey, t.periodKey),
    index("idx_vat_return_corrections_period").on(t.companyId, t.environment, t.periodKey),
  ],
);

export type TaxSubmission = typeof taxSubmissions.$inferSelect;

export type BillingAccess = (typeof billingAccessEnum.enumValues)[number];
export type BillingInterval = (typeof billingIntervalEnum.enumValues)[number];
export type CompanyBilling = typeof companyBilling.$inferSelect;
export type SubscriptionTier = typeof subscriptionTiers.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type PushPlatform = (typeof pushPlatformEnum.enumValues)[number];

export const schema = {
  rateLimitBuckets,
  hmrcConnections,
  taxSubmissions,
  hmrcOauthStates,
  users,
  companies,
  companyMemberships,
  releasedInboundAliases,
  clients,
  invoices,
  invoiceLineItems,
  payments,
  expenses,
  expenseReceipts,
  reimbursements,
  reimbursementItems,
  recordCounters,
  auditLog,
  bankAccounts,
  bankConnections,
  bankSyncRuns,
  bankSpendingCategories,
  labels,
  bankTransactionLabels,
  expenseLabels,
  bankTransactions,
  reconciliationMatches,
  fxRates,
  incomeCategories,
  shareholders,
  dividendDeclarations,
  dividendPayouts,
  deadlineFilings,
  quotes,
  quoteLineItems,
  quotePaymentMilestones,
  quoteDeclineReasonCategories,
  quoteVersions,
  orders,
  orderLineItems,
  orderPaymentMilestones,
  recurringInvoices,
  sendJobs,
  inboundEmailJobs,
  companyBilling,
  subscriptionTiers,
  stripeWebhookEvents,
  billingEmailLog,
  platformSettings,
  platformLogs,
  companySupportNotes,
  dataMigrations,
  notifications,
  notificationPreferences,
  userNotificationPreferences,
  pushSubscriptions,
};

/** A weekly close: someone worked through the checklist and signed off the week. */
export const weeklyCloses = pgTable(
  "weekly_closes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    closedByUserId: uuid("closed_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    closedAt: timestamp("closed_at", { withTimezone: true }).defaultNow().notNull(),
    /** Latest bank date with every transaction on or before it reconciled. */
    bankReconciledThrough: date("bank_reconciled_through"),
    /** Checklist counts at the time of closing. */
    snapshot: jsonb("snapshot").notNull(),
  },
  (t) => [index("idx_weekly_closes_company").on(t.companyId, t.closedAt)],
);

/**
 * "Always put this payee in this category": applied to new bank rows as they
 * arrive, before the bookkeeper suggests anything. A null category means the
 * person said "Not for this payee", so Alfa stops offering a rule for it.
 */
export const categoryRules = pgTable(
  "category_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /** From `payeeKey` in src/lib/bookkeeper/learn.ts, e.g. "adobe creative". */
    payeeKey: text("payee_key").notNull(),
    /** The payee as it appeared when the rule was made, for showing it. */
    payeeLabel: text("payee_label").notNull(),
    category: text("category"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_category_rules_payee").on(t.companyId, t.payeeKey)],
);

/** A Today list item someone chose "Not now" for, hidden for them until `until`. */
export const todaySnoozes = pgTable(
  "today_snoozes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The item's stable key, such as `chase:<invoice id>` or `bank`. */
    itemKey: text("item_key").notNull(),
    /** Shown again from this date. */
    until: date("until").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_today_snoozes").on(t.companyId, t.userId, t.itemKey)],
);

/**
 * A scheduled notice already sent to someone by email or push only, so a
 * second run of the daily job doesn't send it again. Notices shown in the app
 * are deduped on the notification row itself.
 */
export const notificationSends = pgTable(
  "notification_sends",
  {
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_notification_sends").on(t.userId, t.dedupeKey)],
);

/** "Remind me tomorrow" or "next Monday" on a deadline reminder, for one person. */
export const deadlineReminderSnoozes = pgTable(
  "deadline_reminder_snoozes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    dueDate: date("due_date").notNull(),
    /** Reminded again on this day; the usual reminders before it are held back. */
    remindOn: date("remind_on").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_deadline_reminder_snoozes").on(t.companyId, t.userId, t.kind, t.dueDate)],
);

/**
 * A private calendar link for one person in one company. Only a hash of the
 * token is kept; resetting the link revokes the old row and adds a new one.
 */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("uniq_calendar_feeds_token").on(t.tokenHash),
    uniqueIndex("uniq_calendar_feeds_active")
      .on(t.companyId, t.userId)
      .where(sql`${t.revokedAt} is null`),
  ],
);

/**
 * "Explain my month": one short summary per company per month, made once by
 * the daily job in the first days of the next month.
 */
export const monthlySummaries = pgTable(
  "monthly_summaries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /** The month it covers, "2026-11". */
    month: text("month").notNull(),
    text: text("text").notNull(),
    /** The figures it was written from, so it can be checked later. */
    figures: jsonb("figures").$type<Record<string, unknown>>().notNull(),
    /** "ai" when the AI worded it, "template" for the fixed words. */
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_monthly_summaries").on(t.companyId, t.month)],
);

export type DataOnboardingStatus = "active" | "paused" | "completed" | "dismissed";

/** A step someone ticked off by hand, which beats what the data says. */
export interface DataOnboardingOverride {
  state: "done" | "skipped" | "not_applicable";
  at: string;
  byUserId: string | null;
}

/**
 * The "Bring in your history" checklist for loading historical data, shared by
 * everyone in the company. No row means it hasn't been started. Progress is
 * worked out from the data each time; only manual choices are stored here.
 */
export const dataOnboarding = pgTable("data_onboarding", {
  companyId: uuid("company_id")
    .primaryKey()
    .references(() => companies.id, { onDelete: "cascade" }),
  status: text("status").$type<DataOnboardingStatus>().notNull().default("active"),
  /** First day the company wants its records in Alfa to cover. */
  recordsStartDate: date("records_start_date"),
  /** Keyed by step id ({@link import("@/lib/data-onboarding/steps").StepId}). */
  overrides: jsonb("overrides")
    .$type<Record<string, DataOnboardingOverride>>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  /** The step someone last opened, so Continue goes back to it. */
  lastStepId: text("last_step_id"),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** The kinds of income source HMRC's business details API lists. */
export const itsaBusinessTypeEnum = pgEnum("itsa_business_type", [
  "self-employment",
  "uk-property",
  "foreign-property",
  "property-unspecified",
]);

/**
 * The income sources HMRC holds for a sole trader (roadmap item 19, PR 1), as
 * its business details API last listed them. Each sync replaces the company's
 * rows for the environment. One self-employment is the business these books
 * are for: the only one, or the one the owner picked.
 */
export const itsaBusinesses = pgTable(
  "itsa_businesses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    /** HMRC's id for the income source, such as "XAIS12345678910". */
    businessId: text("business_id").notNull(),
    typeOfBusiness: itsaBusinessTypeEnum("type_of_business").notNull(),
    tradingName: text("trading_name"),
    tradingType: text("trading_type"),
    /** This self-employment is the business these books are for. */
    linked: boolean("linked").notNull().default(false),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("uniq_itsa_businesses_business").on(t.companyId, t.environment, t.businessId),
    uniqueIndex("uniq_itsa_businesses_linked")
      .on(t.companyId, t.environment)
      .where(sql`${t.linked}`),
  ],
);

/**
 * Where a business has chosen to put one of its expense categories in a
 * quarterly update (roadmap item 19, PR 2), in place of Alfa's default. A row
 * also confirms a default that Alfa flags for checking.
 */
export const itsaCategoryMappings = pgTable(
  "itsa_category_mappings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    /** The Alfa expense category, or "No category". */
    category: text("category").notNull(),
    /** One of HMRC_EXPENSE_LINES in src/lib/income-tax/categories.ts. */
    line: text("line").notNull(),
    /** The whole category is in the accounts but not claimed against tax. */
    disallowable: boolean("disallowable").notNull().default(false),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("uniq_itsa_category_mappings_category").on(t.companyId, t.category)],
);

/**
 * A tax calculation Alfa asked HMRC for (roadmap item 19, PR 4). HMRC works
 * it out in the background, so it is pending until Alfa fetches the result,
 * a few seconds later. The summary holds the figures Alfa shows, not HMRC's
 * whole response.
 */
export const itsaCalculations = pgTable(
  "itsa_calculations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    taxYear: text("tax_year").notNull(),
    calculationId: text("calculation_id").notNull(),
    /** "in-year", or "intent-to-finalise" before a final declaration. */
    calculationType: text("calculation_type").notNull(),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }).notNull(),
    triggeredByUserId: uuid("triggered_by_user_id").references(() => users.id, { onDelete: "set null" }),
    /** Null while HMRC is still working it out. */
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }),
    summary: jsonb("summary").$type<Record<string, unknown>>(),
  },
  (t) => [
    uniqueIndex("uniq_itsa_calculations_calculation").on(t.companyId, t.environment, t.calculationId),
    index("idx_itsa_calculations_year").on(t.companyId, t.environment, t.taxYear, t.triggeredAt),
  ],
);

/**
 * The year-end adjustments and capital allowances for one tax year (roadmap
 * item 19, PR 5), entered by hand and sent to HMRC as the annual submission.
 * One row per company, environment and year; sending again replaces HMRC's
 * copy. `nothingToAdd` records that the owner confirmed there are none.
 */
export const itsaAnnualSubmissions = pgTable(
  "itsa_annual_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    taxYear: text("tax_year").notNull(),
    /** Pence by HMRC field name, e.g. { annualInvestmentAllowance: 120000 }. */
    figures: jsonb("figures").$type<Record<string, number>>().notNull(),
    nothingToAdd: boolean("nothing_to_add").notNull().default(false),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    /** When these figures were last accepted by HMRC; null until then, and again after a change. */
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sentCorrelationId: text("sent_correlation_id"),
    /**
     * HMRC holds figures Alfa sent for this year. Stays true after a change or
     * a "nothing to add" until HMRC's copy is replaced or cleared, so the
     * final declaration can't go ahead on figures HMRC shouldn't have.
     */
    hmrcHasFigures: boolean("hmrc_has_figures").notNull().default(false),
  },
  (t) => [uniqueIndex("uniq_itsa_annual_submissions_year").on(t.companyId, t.environment, t.taxYear)],
);

/**
 * A self-employment loss from an earlier year recorded with HMRC to carry
 * forward (roadmap item 19, PR 5). HMRC gives each one an id.
 */
export const itsaLosses = pgTable(
  "itsa_losses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    businessId: text("business_id").notNull(),
    /** The tax year the loss is brought forward from, as HMRC names it. */
    taxYearBroughtForwardFrom: text("tax_year_brought_forward_from").notNull(),
    lossPence: integer("loss_pence").notNull(),
    /** HMRC's id; null while the loss is claimed here but HMRC hasn't confirmed it. */
    hmrcLossId: text("hmrc_loss_id"),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("uniq_itsa_losses_year").on(t.companyId, t.environment, t.businessId, t.taxYearBroughtForwardFrom),
  ],
);

/** A quarterly update for one income source, or the year's final declaration. */
export const itsaObligationKindEnum = pgEnum("itsa_obligation_kind", ["quarterly", "final_declaration"]);

/**
 * What HMRC expects from a sole trader for Income Tax (roadmap item 19, PR 1):
 * quarterly updates for the linked self-employment, and final declarations,
 * as HMRC's obligations API last reported them. HMRC gives these no id, so
 * each sync replaces the company's rows for the environment.
 */
export const itsaObligations = pgTable(
  "itsa_obligations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    environment: hmrcEnvironmentEnum("environment").notNull(),
    kind: itsaObligationKindEnum("kind").notNull(),
    /** The income source a quarterly update is for; null for a final declaration. */
    businessId: text("business_id"),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    periodEnd: date("period_end", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    status: vatObligationStatusEnum("status").notNull(),
    /** When HMRC received the update or declaration; null while open. */
    receivedOn: date("received_on", { mode: "string" }),
    syncedAt: timestamp("synced_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("idx_itsa_obligations_due").on(t.companyId, t.environment, t.dueDate)],
);
export type SupportAccessGrant = typeof supportAccessGrants.$inferSelect;
