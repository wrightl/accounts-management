import type { Metadata } from "next";
import Link from "next/link";
import { GuideLayout } from "@/components/guides/guide-layout";
import {
  GuideBulletList,
  GuideParagraph,
  GuideSection,
} from "@/components/guides/guide-section";
import {
  StructuredData,
  generateBreadcrumbSchema,
  generateCompanyPageSchema,
  generateOrganizationSchema,
} from "@/lib/structured-data";
import { ABOUT, CONTACT } from "@/lib/marketing/company";
import { SITE_URL } from "@/lib/marketing/facts";

export const metadata: Metadata = {
  title: ABOUT.title,
  description: ABOUT.description,
  alternates: { canonical: `${SITE_URL}/about` },
};

const sections = [
  { id: "what", title: "What Alfa is" },
  { id: "who-for", title: "Who it's for" },
  { id: "maker", title: "Who makes it" },
  { id: "company", title: "Company details" },
];

export default function AboutPage() {
  return (
    <>
      <StructuredData data={generateOrganizationSchema()} />
      <StructuredData
        data={generateCompanyPageSchema("AboutPage", "/about", ABOUT.title, ABOUT.description)}
      />
      <StructuredData
        data={generateBreadcrumbSchema([
          { name: "Home", url: "/" },
          { name: "About", url: "/about" },
        ])}
      />
      <main id="main-content" tabIndex={-1} className="flex flex-1 flex-col bg-background">
        <GuideLayout title={ABOUT.title} description={ABOUT.description} sections={sections}>
          <GuideSection id="what" title="What Alfa is">
            <GuideParagraph>{ABOUT.summary}</GuideParagraph>
            <GuideParagraph>
              See <Link href="/pricing" className="text-navy underline">pricing</Link>,{" "}
              <Link href="/compare" className="text-navy underline">how Alfa compares</Link>{" "}
              and <Link href="/use-cases" className="text-navy underline">use cases</Link>.
            </GuideParagraph>
          </GuideSection>

          <GuideSection id="who-for" title="Who it's for">
            <GuideBulletList items={[...ABOUT.audiences]} />
          </GuideSection>

          <GuideSection id="maker" title="Who makes it">
            {ABOUT.maker.map((p) => (
              <GuideParagraph key={p}>{p}</GuideParagraph>
            ))}
          </GuideSection>

          <GuideSection id="company" title="Company details">
            <GuideBulletList
              items={[
                `Company: ${CONTACT.postalName}`,
                <>
                  Company number:{" "}
                  <a href={CONTACT.companiesHouseUrl} className="text-navy underline" rel="noopener">
                    {CONTACT.companyNumber}
                  </a>{" "}
                  (Companies House)
                </>,
                `Registered office: ${CONTACT.registeredOffice}`,
                <>
                  Email:{" "}
                  <a href={`mailto:${CONTACT.email}`} className="text-navy underline">
                    {CONTACT.email}
                  </a>
                </>,
                <>
                  Website:{" "}
                  <a href={CONTACT.website} className="text-navy underline" rel="noopener">
                    {CONTACT.website.replace(/^https:\/\//, "")}
                  </a>
                </>,
              ]}
            />
            <GuideParagraph>
              More ways to reach us are on the{" "}
              <Link href="/contact" className="text-navy underline">contact page</Link>.
            </GuideParagraph>
          </GuideSection>
        </GuideLayout>
      </main>
    </>
  );
}
