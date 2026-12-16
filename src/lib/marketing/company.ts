/**
 * The About and Contact pages' facts, shared by the HTML pages and their
 * Markdown versions (src/lib/marketing/markdown.ts) so the two always agree.
 * State only what is true today.
 */
import { MAKER_LEGAL, PRODUCT_NAME } from "@/lib/product";
import { AUDIENCES, ONE_LINE_SUMMARY, SUPPORT_EMAIL } from "@/lib/marketing/facts";
import {
  LEGAL_COMPANIES_HOUSE_URL,
  LEGAL_COMPANY_NUMBER,
  LEGAL_JURISDICTION,
  LEGAL_REGISTERED_OFFICE,
  MAKER_WEBSITE,
} from "@/lib/legal";

export const ABOUT = {
  title: `About ${PRODUCT_NAME}`,
  description: `${PRODUCT_NAME} is UK accounting software made by ${MAKER_LEGAL}, a company registered in ${LEGAL_JURISDICTION}.`,
  summary: ONE_LINE_SUMMARY,
  maker: [
    `${PRODUCT_NAME} is designed, built and run by ${MAKER_LEGAL}, a UK company registered in ${LEGAL_JURISDICTION} (company no. ${LEGAL_COMPANY_NUMBER}).`,
    `${PRODUCT_NAME} is a tool, not an accountant or tax adviser. It keeps your day-to-day books in order and gives your accountant what they need; your accountant still files returns.`,
  ],
  audiences: AUDIENCES,
} as const;

export const CONTACT = {
  title: "Contact us",
  description: `How to reach ${MAKER_LEGAL}, the company behind ${PRODUCT_NAME}.`,
  email: SUPPORT_EMAIL,
  emailUses: [
    "Questions about Alfa before you sign up",
    "Help with your account, billing or your books",
    "Privacy and data protection requests",
  ],
  postalName: MAKER_LEGAL,
  registeredOffice: LEGAL_REGISTERED_OFFICE,
  companyNumber: LEGAL_COMPANY_NUMBER,
  companiesHouseUrl: LEGAL_COMPANIES_HOUSE_URL,
  website: MAKER_WEBSITE,
} as const;
