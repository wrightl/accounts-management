/** Shared facts for the privacy notice and terms. Update the date when either page changes. */
export const LEGAL_ENTITY = "Dot and Dash Consulting Ltd";
export const LEGAL_COMPANY_NUMBER = "15552561";
export const LEGAL_JURISDICTION = "England and Wales";
/** The registered office in parts, for structured data. */
export const LEGAL_ADDRESS = {
  streetAddress: "Apartment 8, Whiteley Wood House, 50 Woofindin Avenue",
  addressLocality: "Sheffield",
  addressRegion: "England",
  postalCode: "S11 7FG",
  addressCountry: "GB",
} as const;
export const LEGAL_REGISTERED_OFFICE = [
  LEGAL_ADDRESS.streetAddress,
  LEGAL_ADDRESS.addressLocality,
  LEGAL_ADDRESS.addressRegion,
  LEGAL_ADDRESS.postalCode,
].join(", ");
/** The company's page on the Companies House register. */
export const LEGAL_COMPANIES_HOUSE_URL = `https://find-and-update.company-information.service.gov.uk/company/${LEGAL_COMPANY_NUMBER}`;
/** The maker's own website. */
export const MAKER_WEBSITE = "https://www.dotanddashconsulting.com";
export const LEGAL_CONTACT_EMAIL = "support@dotanddashconsulting.com";
export const LEGAL_LAST_UPDATED = "4 December 2026";
/**
 * Version of the Terms (with the data processing terms) and Privacy Notice that people agree to.
 * Bump only for a material change: everyone is asked to agree again. Leave it for typo fixes.
 */
export const LEGAL_TERMS_VERSION = "2026-12-03";

export type SubProcessor = {
  name: string;
  purpose: string;
  location: string;
};

/** Third parties that process personal data for Alfa. Keep in step with the stack. */
export const SUB_PROCESSORS: SubProcessor[] = [
  {
    name: "Vercel Inc.",
    purpose: "Hosting, private file storage (receipts, logos, PDFs), cookie-free analytics, and the AI Gateway that routes AI requests",
    location: "USA / global edge network",
  },
  {
    name: "Neon (Databricks, Inc.)",
    purpose: "Postgres database that holds your books",
    location: "UK (London)",
  },
  {
    name: "Clerk, Inc.",
    purpose: "Sign-in, Google sign-in, and session management",
    location: "USA",
  },
  {
    name: "Anthropic, PBC",
    purpose: "AI model (Claude) behind the AI bookkeeper and AI receipt reading, reached through Vercel AI Gateway",
    location: "USA",
  },
  {
    name: "Resend (Plus Five Five, Inc.)",
    purpose: "Sending quotes, invoices, reminders and notifications by email, and receiving forwarded receipt emails",
    location: "USA",
  },
  {
    name: "Stripe Payments Europe, Ltd. and Stripe, Inc.",
    purpose: "Subscription billing, and card payments on invoices if you connect your own Stripe account",
    location: "Ireland / USA",
  },
  {
    name: "Plaid Financial Ltd. and Plaid Inc.",
    purpose: "Live bank feeds: connecting to your bank, with your consent, and fetching your business account's transactions, if you turn feeds on",
    location: "UK / USA",
  },
  {
    name: "Google (Firebase Cloud Messaging)",
    purpose: "Push notifications to the mobile app, if you turn them on",
    location: "USA",
  },
];
