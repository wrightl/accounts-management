/**
 * Markdown versions of the public pages, for agents that send
 * `Accept: text/markdown`. src/proxy.ts rewrites those requests (for the
 * paths in markdown-negotiation.ts) to /api/markdown/<path>, which serves what
 * `pageMarkdown` returns. The guides, privacy and terms, whose text lives only
 * in their JSX, have no Markdown version and are served as HTML as usual.
 *
 * Built from the same facts as the HTML pages and llms.txt, so all three agree.
 */
import { MAKER_LEGAL, PRODUCT_LOCKUP } from "@/lib/product";
import {
  AUDIENCES,
  FACTS_UPDATED,
  FEATURE_GROUPS,
  LIMITATIONS,
  NOT_A_FIT,
  ONE_LINE_SUMMARY,
  PLANS,
  PRICING_NOTES,
} from "@/lib/marketing/facts";
import {
  COMPARE_INDEX,
  COMPETITORS,
  COMPETITORS_CHECKED,
  competitorBySlug,
} from "@/lib/marketing/competitors";
import { USE_CASES, USE_CASES_INDEX, findUseCase } from "@/lib/marketing/use-cases";
import { HOME_FAQS } from "@/lib/marketing/home";
import { ABOUT, CONTACT } from "@/lib/marketing/company";
import {
  bullets,
  comparisonMarkdown,
  priceLines,
  url,
  useCaseMarkdown,
  type PriceLabels,
} from "@/lib/marketing/llms";

/** Links every Markdown page ends with, matching the site footer. */
function footer(): string {
  return `---

- [Home](${url("/")}) · [Pricing](${url("/pricing")}) · [Compare](${url("/compare")}) · [Use cases](${url("/use-cases")}) · [Guides](${url("/guides")})
- [About](${url("/about")}) · [Contact](${url("/contact")}) · [Privacy](${url("/privacy")}) · [Terms](${url("/terms")})
- Email: [${CONTACT.email}](mailto:${CONTACT.email})
- Everything in one file: ${url("/llms-full.txt")}
`;
}

function page(body: string): string {
  return `${body.trim()}\n\n${footer()}`;
}

function home(prices: PriceLabels): string {
  const features = FEATURE_GROUPS.map((g) => `### ${g.name}\n\n${bullets(g.items)}`).join("\n\n");
  const faqs = HOME_FAQS.map((f) => `### ${f.q}\n\n${f.a}`).join("\n\n");
  return page(`# ${PRODUCT_LOCKUP}: UK accounting software for limited companies and sole traders

> ${ONE_LINE_SUMMARY}

Made by ${MAKER_LEGAL}. Facts checked ${FACTS_UPDATED}.

## Who it's for

${bullets(AUDIENCES)}

## Features

${features}

## Pricing

${bullets(priceLines(prices))}
${bullets(PRICING_NOTES)}

Full plan details: ${url("/pricing")}

## What Alfa does not do

${bullets(LIMITATIONS)}

## Questions

${faqs}

## Get started

Start a 30-day free trial at ${url("/sign-up")}. No card required.`);
}

function pricing(prices: PriceLabels): string {
  const plans = PLANS.map(
    (p) => `## ${p.name} (${p.users})\n\n${p.summary}\n\n${bullets(p.includes)}`,
  ).join("\n\n");
  return page(`# Alfa pricing

${bullets(priceLines(prices))}
${bullets(PRICING_NOTES)}

${plans}

## Not a fit for

${bullets(NOT_A_FIT)}`);
}

function compareIndex(): string {
  return page(`# ${COMPARE_INDEX.title}

> ${COMPARE_INDEX.description}

Competitor details are from their public websites, checked ${COMPETITORS_CHECKED} unless a comparison gives its own date.

${COMPETITORS.map((c) => `- [Alfa vs ${c.name}](${url(`/compare/${c.slug}`)}): ${c.kind}`).join("\n")}

## What Alfa does not do

${bullets(LIMITATIONS)}`);
}

function useCasesIndex(): string {
  return page(`# ${USE_CASES_INDEX.title}

> ${USE_CASES_INDEX.description}

${USE_CASES.map((u) => `- [${u.title}](${url(`/use-cases/${u.slug}`)}): ${u.answer}`).join("\n")}`);
}

function about(): string {
  return page(`# ${ABOUT.title}

> ${ABOUT.description}

## What Alfa is

${ABOUT.summary}

## Who it's for

${bullets(ABOUT.audiences)}

## Who makes it

${ABOUT.maker.join("\n\n")}

## Company details

- Company: ${CONTACT.postalName}
- Company number: [${CONTACT.companyNumber}](${CONTACT.companiesHouseUrl}) (Companies House)
- Registered office: ${CONTACT.registeredOffice}
- Email: [${CONTACT.email}](mailto:${CONTACT.email})
- Website: ${CONTACT.website}`);
}

function contact(): string {
  return page(`# ${CONTACT.title}

> ${CONTACT.description}

## Email

Email [${CONTACT.email}](mailto:${CONTACT.email}) for:

${bullets(CONTACT.emailUses)}

Support is by email. If you already use Alfa, say which company your question is about.

## Post

${CONTACT.postalName}
${CONTACT.registeredOffice}

## Company details

${CONTACT.postalName}, company no. [${CONTACT.companyNumber}](${CONTACT.companiesHouseUrl}).`);
}

function pageMarkdownBuilder(path: string): ((prices: PriceLabels) => string) | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  switch (clean) {
    case "/":
      return home;
    case "/pricing":
      return pricing;
    case "/compare":
      return compareIndex;
    case "/use-cases":
      return useCasesIndex;
    case "/about":
      return about;
    case "/contact":
      return contact;
  }
  const compare = clean.match(/^\/compare\/([a-z0-9-]+)$/);
  if (compare) {
    const c = competitorBySlug(compare[1]);
    return c ? () => page(comparisonMarkdown(c, 1)) : null;
  }
  const useCase = clean.match(/^\/use-cases\/([a-z0-9-]+)$/);
  if (useCase) {
    const u = findUseCase(useCase[1]);
    return u ? () => page(useCaseMarkdown(u, 1)) : null;
  }
  return null;
}

/** The Markdown version of a public page, or null when it has none. */
export function pageMarkdown(path: string, prices: PriceLabels): string | null {
  const build = pageMarkdownBuilder(path);
  return build ? build(prices) : null;
}
