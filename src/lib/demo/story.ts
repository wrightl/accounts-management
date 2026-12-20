/**
 * The fixed cast of the demo company. Every name is made up, and every
 * client email is on example.com, which can't receive mail.
 */

import type { BankSpendingCategory } from "@/lib/bank/categories";
import type { ExpenseCategory as SharedExpenseCategory } from "@/lib/expenses/categories";

export const DEMO_COMPANY = {
  name: "Brightwater Advisory",
  legalName: "Brightwater Advisory Ltd",
  slugBase: "brightwater-advisory-demo",
  companyNumber: "15734862",
  vatNumber: "GB 318 4627 05",
  utr: null,
  addressLines: "Unit 4, Harbourside Works\n12 Canon's Road\nBristol\nBS1 5UH",
  email: "hello@brightwater-advisory.example.com",
  bankName: "Starling Bank",
  bankAccountName: "Brightwater Advisory Ltd",
  sortCode: "60-83-71",
  accountNumber: "41829736",
  invoiceNumberPrefix: "BWA",
  invoicePaymentTermsDays: 30,
  openingReservesPence: 3_800_000,
  openingCurrentAccountPence: 4_200_000,
  openingSavingsPence: 2_500_000,
} as const;

/** The two directors, who are also the only shareholders. */
export const DEMO_DIRECTORS = {
  lead: { name: "Sam Carter", shares: 60, email: "sam@brightwater-advisory.example.com" },
  second: { name: "Priya Shah", shares: 40, email: "priya.shah@brightwater-advisory.example.com" },
} as const;

export const DEMO_ACCOUNTANT_NAME = "Jordan Ellis";

/** Which demo business: the limited company or the sole trader. */
export type DemoStoryKey = "ltd" | "sole_trader";

/**
 * Everything that differs between the two demo businesses. Both share the
 * same clients, projects and everyday costs; the sole trader works at a
 * fraction of the scale (`revenueScale`), takes drawings instead of a salary
 * and dividends, pays Self Assessment instead of corporation tax, and files
 * quarterly Income Tax updates under Making Tax Digital.
 */
export interface DemoProfile {
  key: DemoStoryKey;
  entityType: "limited_company" | "sole_trader";
  /** Seeds the story's random choices, so each business has its own history. */
  seed: string;
  company: {
    name: string;
    legalName: string;
    slugBase: string;
    companyNumber: string | null;
    vatNumber: string;
    addressLines: string;
    email: string;
    bankName: string;
    bankAccountName: string;
    sortCode: string;
    accountNumber: string;
    invoiceNumberPrefix: string;
    invoicePaymentTermsDays: number;
    openingReservesPence: number;
    openingCurrentAccountPence: number;
    openingSavingsPence: number;
  };
  /** The owner (lead director, or the sole trader) and the second person on the team. */
  lead: { name: string; shares: number; email: string };
  second: { name: string; shares: number; email: string };
  /** Multiplies day rates, retainers and associate costs. */
  revenueScale: number;
}

export const LTD_PROFILE: DemoProfile = {
  key: "ltd",
  entityType: "limited_company",
  seed: "brightwater",
  company: DEMO_COMPANY,
  lead: DEMO_DIRECTORS.lead,
  second: DEMO_DIRECTORS.second,
  revenueScale: 1,
};

export const SOLE_TRADER_PROFILE: DemoProfile = {
  key: "sole_trader",
  entityType: "sole_trader",
  seed: "morgan-strategy",
  company: {
    name: "Morgan Strategy",
    legalName: "Alex Morgan trading as Morgan Strategy",
    slugBase: "morgan-strategy-demo",
    companyNumber: null,
    vatNumber: "GB 274 5518 32",
    addressLines: "Studio 2, The Paintworks\nBath Road\nBristol\nBS4 3EH",
    email: "alex@morgan-strategy.example.com",
    bankName: "Starling Bank",
    bankAccountName: "Alex Morgan",
    sortCode: "60-83-71",
    accountNumber: "52917384",
    invoiceNumberPrefix: "MS",
    invoicePaymentTermsDays: 30,
    openingReservesPence: 0,
    openingCurrentAccountPence: 1_400_000,
    openingSavingsPence: 800_000,
  },
  lead: { name: "Alex Morgan", shares: 0, email: "alex@morgan-strategy.example.com" },
  second: { name: "Jamie Fox", shares: 0, email: "jamie.fox@morgan-strategy.example.com" },
  revenueScale: 0.3,
};

export const DEMO_PROFILES: Record<DemoStoryKey, DemoProfile> = {
  ltd: LTD_PROFILE,
  sole_trader: SOLE_TRADER_PROFILE,
};

/** The profile for a demo company, from its entity type. */
export function demoProfileFor(entityType: string | null | undefined): DemoProfile {
  return entityType === "sole_trader" ? SOLE_TRADER_PROFILE : LTD_PROFILE;
}

/** A made-up National Insurance number in HMRC's format, for the sole trader. */
export const DEMO_NINO = "ZY999999A";

export type PayHabit = "prompt" | "average" | "slow";

export type DemoClientSpec = {
  key: string;
  name: string;
  contact: string;
  email: string;
  address: string;
  /** Month the client starts, counted from the first month of records. */
  from: { start: number } | { end: number };
  /** Last month of work, counted the same way; null while still a client. */
  until: { start: number } | { end: number } | null;
  habit: PayHabit;
  termsDays: number;
  /** Monthly retainer in pence (net), billed on the 1st. */
  retainerPence?: number;
  /** Consultancy days billed each month end at the day rate. */
  timeAndMaterials?: boolean;
  /** Takes on fixed-price projects (quotes, orders and milestones). */
  projects?: boolean;
  /** Line discount the client gets, in percent. */
  discountPercent?: number;
  notes?: string;
};

export const DEMO_CLIENTS: readonly DemoClientSpec[] = [
  {
    key: "harbor",
    name: "Harbor Point Logistics Ltd",
    contact: "Elaine Porter",
    email: "accounts@harborpoint.example.com",
    address: "Dock Road\nAvonmouth\nBristol\nBS11 9AA",
    from: { start: 0 },
    until: null,
    habit: "prompt",
    termsDays: 14,
    retainerPence: 350_000,
    projects: true,
    notes: "Longest-standing client. Monthly advisory retainer since the start.",
  },
  {
    key: "northbridge",
    name: "Northbridge Housing Association",
    contact: "Martin Okafor",
    email: "payables@northbridge-housing.example.com",
    address: "1 Riverside Walk\nCardiff\nCF10 4AB",
    from: { start: 0 },
    until: null,
    habit: "slow",
    termsDays: 30,
    projects: true,
    timeAndMaterials: true,
    notes: "Pays through a monthly payment run; often a few weeks late.",
  },
  {
    key: "meridian",
    name: "Meridian Health Partners Ltd",
    contact: "Dr Hannah Reid",
    email: "finance@meridianhealth.example.com",
    address: "Meridian House\n40 Park Row\nBristol\nBS1 5LJ",
    from: { start: 1 },
    until: null,
    habit: "prompt",
    termsDays: 30,
    projects: true,
  },
  {
    key: "kestrel",
    name: "Kestrel Engineering Ltd",
    contact: "Graham Webb",
    email: "ap@kestrel-eng.example.com",
    address: "Units 7–9 Western Approach\nSwindon\nSN5 7XJ",
    from: { start: 0 },
    until: null,
    habit: "average",
    termsDays: 30,
    timeAndMaterials: true,
  },
  {
    key: "lumen",
    name: "Lumen Retail Group plc",
    contact: "Sophie Grant",
    email: "invoices@lumenretail.example.com",
    address: "Lumen House\n2 Temple Back\nBristol\nBS1 6FL",
    from: { start: 4 },
    until: { start: 26 },
    habit: "average",
    termsDays: 14,
    retainerPence: 300_000,
    notes: "Retainer ended after their restructure.",
  },
  {
    key: "oakfield",
    name: "Oakfield Schools Trust",
    contact: "Rachel Hughes",
    email: "finance@oakfieldtrust.example.com",
    address: "Oakfield Academy\nGloucester Road\nBath\nBA1 8QR",
    from: { start: 6 },
    until: null,
    habit: "average",
    termsDays: 30,
    projects: true,
  },
  {
    key: "brightside",
    name: "Brightside Community Foundation",
    contact: "Tom Ashby",
    email: "office@brightside-foundation.example.com",
    address: "The Old Library\nStokes Croft\nBristol\nBS1 3QY",
    from: { start: 3 },
    until: null,
    habit: "prompt",
    termsDays: 30,
    projects: true,
    discountPercent: 15,
    notes: "Registered charity: 15% discount on all work.",
  },
  {
    key: "ashgrove",
    name: "Ashgrove Manufacturing Ltd",
    contact: "Neil Barker",
    email: "accounts@ashgrove-mfg.example.com",
    address: "Ashgrove Works\nYate\nBS37 5NN",
    from: { start: 8 },
    until: { start: 19 },
    habit: "slow",
    termsDays: 30,
    timeAndMaterials: true,
    notes: "Went into administration. Last two invoices written off as bad debt.",
  },
  {
    key: "copperfield",
    name: "Copperfield Legal LLP",
    contact: "Amelia Stone",
    email: "billing@copperfieldlegal.example.com",
    address: "14 Queen Square\nBristol\nBS1 4NT",
    from: { start: 10 },
    until: null,
    habit: "prompt",
    termsDays: 30,
    timeAndMaterials: true,
  },
  {
    key: "vantage",
    name: "Vantage Fintech Ltd",
    contact: "Oliver Chen",
    email: "ap@vantagefintech.example.com",
    address: "Floor 3, The Engine Shed\nStation Approach\nBristol\nBS1 6QH",
    from: { start: 14 },
    until: null,
    habit: "prompt",
    termsDays: 14,
    retainerPence: 420_000,
    projects: true,
  },
  {
    key: "silverline",
    name: "Silverline Media Ltd",
    contact: "Jess Morgan",
    email: "finance@silverlinemedia.example.com",
    address: "27 Corn Street\nBristol\nBS1 1HT",
    from: { end: 8 },
    until: null,
    habit: "average",
    termsDays: 30,
    projects: true,
  },
  {
    key: "pennant",
    name: "Pennant Data Systems Ltd",
    contact: "Ravi Patel",
    email: "accounts@pennantdata.example.com",
    address: "Pennant House\n9 Aztec West\nAlmondsbury\nBS32 4TD",
    from: { end: 3 },
    until: null,
    habit: "prompt",
    termsDays: 14,
    retainerPence: 280_000,
  },
];

/** Fixed-price project templates: lines are [description, days]. */
export const DEMO_PROJECTS: ReadonlyArray<{
  title: string;
  lines: ReadonlyArray<readonly [string, number]>;
}> = [
  { title: "Operating model review", lines: [["Discovery interviews and workshops", 4], ["Current-state analysis", 6], ["Target operating model and roadmap", 5]] },
  { title: "Data strategy roadmap", lines: [["Stakeholder workshops", 3], ["Data maturity assessment", 5], ["Roadmap and business case", 4]] },
  { title: "Procurement process redesign", lines: [["Process mapping", 4], ["Supplier spend analysis", 5], ["Future process design and playbook", 6]] },
  { title: "Board reporting pack", lines: [["KPI framework design", 3], ["Reporting pack build", 4], ["Handover and training", 1.5]] },
  { title: "Digital transformation discovery", lines: [["Discovery sprint", 8], ["Options appraisal", 4], ["Executive presentation", 1]] },
  { title: "Customer journey mapping", lines: [["Customer research", 5], ["Journey mapping workshops", 3], ["Improvement backlog", 3]] },
  { title: "Cost reduction programme", lines: [["Baseline and opportunity scan", 6], ["Savings plan", 5], ["Implementation support", 8]] },
  { title: "ERP vendor selection", lines: [["Requirements gathering", 5], ["Vendor shortlisting and demos", 6], ["Selection report", 3]] },
  { title: "Change management support", lines: [["Change impact assessment", 4], ["Communications plan", 3], ["Change champion training", 2]] },
  { title: "Workforce planning", lines: [["Capacity modelling", 5], ["Skills gap analysis", 4], ["Five-year workforce plan", 4]] },
];

export const DEMO_DECLINE_REASONS = [
  "Price",
  "Timing",
  "Went with another supplier",
  "Scope changed",
] as const;

export const DEMO_LABELS = [
  { key: "rechargeable", name: "Rechargeable", color: "amber" },
  { key: "subscription", name: "Subscription", color: "teal" },
  { key: "entertaining", name: "Client entertaining", color: "pink" },
  { key: "conference", name: "Conference", color: "purple" },
  { key: "accountant", name: "Check with accountant", color: "red" },
] as const;

export type DemoLabelKey = (typeof DEMO_LABELS)[number]["key"];

/** The expense categories the demo uses, from the shared list. */
export type ExpenseCategory = Extract<
  SharedExpenseCategory,
  | "Travel"
  | "Mileage"
  | "Subsistence"
  | "Client entertainment"
  | "Staff costs"
  | "Software"
  | "Office"
  | "Marketing"
  | "Professional fees"
  | "Equipment"
  | "Training"
  | "Insurance"
  | "Other"
>;

/** Bank spending category for each expense category: the same name, as the list is shared. */
export const SPENDING_CATEGORY: Record<ExpenseCategory, BankSpendingCategory> = {
  Travel: "Travel",
  // Mileage is paid back to the person, not spent on the card; the payment is travel.
  Mileage: "Travel",
  Subsistence: "Subsistence",
  "Client entertainment": "Client entertainment",
  "Staff costs": "Staff costs",
  Software: "Software",
  Office: "Office",
  Marketing: "Marketing",
  "Professional fees": "Professional fees",
  Equipment: "Equipment",
  Training: "Training",
  Insurance: "Insurance",
  Other: "Other",
};

export const ASSOCIATES_CATEGORY = "Associates";

/** Monthly subscriptions and bills paid on the company card. */
export const DEMO_MONTHLY_BILLS: ReadonlyArray<{
  supplier: string;
  description: string;
  category: ExpenseCategory;
  day: number;
  /** Gross in pence. */
  amountPence: number;
  vatRate: number;
  /** Charged in US dollars: the dollar amount in cents. */
  usdCents?: number;
  fromMonth?: number;
}> = [
  { supplier: "Harbourside Works", description: "Coworking desks — two members", category: "Office", day: 1, amountPence: 42_000, vatRate: 20 },
  { supplier: "Cloudline Workspace", description: "Email and file storage — 3 users", category: "Software", day: 3, amountPence: 4_140, vatRate: 20 },
  { supplier: "Notably Docs", description: "Shared notes and wiki", category: "Software", day: 7, amountPence: 1_920, vatRate: 20 },
  { supplier: "Tallyhub CRM", description: "CRM subscription", category: "Software", day: 12, amountPence: 3_890, vatRate: 0, usdCents: 4_900 },
  { supplier: "Meetly Video", description: "Video calls subscription", category: "Software", day: 15, amountPence: 1_270, vatRate: 0, usdCents: 1_599 },
  { supplier: "Northwave Mobile", description: "Mobile phones — two lines", category: "Office", day: 18, amountPence: 4_320, vatRate: 20 },
  { supplier: "Ashford & Lane Accountants", description: "Monthly bookkeeping and payroll fee", category: "Professional fees", day: 20, amountPence: 21_600, vatRate: 20 },
  { supplier: "Pixelwise Design Suite", description: "Design software subscription", category: "Software", day: 22, amountPence: 2_519, vatRate: 20, fromMonth: 10 },
];

/** Everyday spending: [supplier, description, category, min £, max £, VAT rate]. */
export const DEMO_TRAVEL = [
  ["RailPass UK", "Train to client site", "Travel", 38, 186, 0],
  ["Metro Cabs", "Taxi from station to client office", "Travel", 12, 34, 0],
  ["Hotel Albion", "Hotel — overnight for client workshop", "Travel", 89, 165, 20],
  ["CityPark", "Parking at client site", "Travel", 6, 18, 20],
] as const;

export const DEMO_MEALS = [
  ["Bean & Leaf Café", "Coffee meeting with client", "Client entertainment", 7, 19, 20],
  ["The Copper Kettle", "Client lunch", "Client entertainment", 32, 96, 20],
  ["Harbour Kitchen", "Team lunch after workshop", "Staff costs", 24, 71, 20],
] as const;

export const DEMO_OCCASIONAL = [
  ["OfficeHub Supplies", "Printer paper and stationery", "Office", 11, 58, 20],
  ["ProNetwork Ads", "Sponsored posts — monthly campaign", "Marketing", 150, 420, 20],
  ["Printwell", "Business cards and leaflets", "Marketing", 45, 160, 20],
  ["Agile Academy", "Facilitation skills course", "Training", 395, 690, 20],
  ["Data Skills Institute", "Data analysis workshop", "Training", 240, 480, 20],
] as const;

export const DEMO_ASSOCIATES = ["Reeve Consulting Ltd", "Clarity Data Ltd", "Hollis Change Partners"] as const;

export const DEMO_SPECIALS = {
  insurance: { supplier: "Shieldsure Insurance", description: "Professional indemnity and public liability insurance — annual", category: "Insurance" as ExpenseCategory, amountPence: 68_400, vatRate: 0, month: 1 },
  hosting: { supplier: "Webnest Hosting", description: "Website hosting and domains — annual", category: "Software" as ExpenseCategory, amountPence: 11_520, vatRate: 20, month: 2 },
  laptop: { supplier: "Techbase Direct", description: "Laptop for consultant", category: "Equipment" as ExpenseCategory, amountPence: 149_880, vatRate: 20 },
  monitor: { supplier: "Techbase Direct", description: "27-inch monitor", category: "Equipment" as ExpenseCategory, amountPence: 22_900, vatRate: 20 },
  conference: { supplier: "Future of Work Summit", description: "Conference exhibitor stand", category: "Marketing" as ExpenseCategory, amountPence: 144_000, vatRate: 20 },
};

/** Mileage trips for personal-car claims: [from, to, miles each way]. */
export const DEMO_TRIPS = [
  ["Bristol", "Swindon", 42],
  ["Bristol", "Cardiff", 45],
  ["Bristol", "Bath", 13],
  ["Bristol", "Gloucester", 37],
  ["Bristol", "Exeter", 83],
] as const;

/**
 * Clients abroad, billed in their own currency. Advice to a business outside
 * the UK is outside the scope of UK VAT, so their invoices carry no VAT.
 * `fxRate` is roughly what £1 buys in that currency; each invoice's rate
 * wanders a little around it, and the client pays the exact foreign amount,
 * so the pounds received differ slightly from the pounds booked.
 */
export const DEMO_FOREIGN_CLIENTS: ReadonlyArray<
  DemoClientSpec & {
    currency: "USD" | "EUR";
    fxRate: number;
    /** Invoice every this many months, from `from` to today. */
    everyMonths: number;
    /** Net amount per invoice, in the currency's minor units: [min, max]. */
    amountMinor: readonly [number, number];
    service: string;
  }
> = [
  {
    key: "lumen",
    name: "Lumen Analytics Inc.",
    contact: "Dana Whitfield",
    email: "ap@lumen-analytics.example.com",
    address: "455 Market Street, Suite 900\nSan Francisco, CA 94105\nUnited States",
    from: { end: 14 },
    until: null,
    habit: "average",
    termsDays: 30,
    currency: "USD",
    fxRate: 1.27,
    everyMonths: 2,
    amountMinor: [850_000, 1_250_000],
    service: "UK market entry advisory",
    notes: "US client entering the UK market. Invoiced in US dollars.",
  },
  {
    key: "kessler",
    name: "Kessler Beratung GmbH",
    contact: "Jonas Kessler",
    email: "buchhaltung@kessler-beratung.example.com",
    address: "Friedrichstraße 120\n10117 Berlin\nGermany",
    from: { end: 5 },
    until: null,
    habit: "prompt",
    termsDays: 21,
    currency: "EUR",
    fxRate: 1.17,
    everyMonths: 1,
    amountMinor: [420_000, 560_000],
    service: "Operating model review",
    notes: "German partner firm. Invoiced in euros.",
  },
];

/** Audit action for a prospect starting a demo copy, filed with no company so it outlives the copy. */
export const DEMO_COPY_CREATED_ACTION = "demo.copy.created";

/**
 * A demo's made-up people (the second person and the accountant) get an
 * address here: `.invalid` can never receive mail, and nobody can verify one
 * at sign-up, so no real person can ever claim their rows.
 */
export const DEMO_CHARACTER_DOMAIN = "demo.invalid";

/** The address a copy's made-up person has, unique to the copy. */
export function demoCharacterEmail(companyId: string, who: "second" | "accountant"): string {
  return `${who}.${companyId.replace(/-/g, "")}@${DEMO_CHARACTER_DOMAIN}`;
}

export function isDemoCharacterEmail(email: string | null | undefined): boolean {
  return !!email && email.toLowerCase().endsWith(`@${DEMO_CHARACTER_DOMAIN}`);
}
