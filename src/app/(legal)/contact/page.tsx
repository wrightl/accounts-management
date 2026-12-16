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
import { CONTACT } from "@/lib/marketing/company";
import { SITE_URL } from "@/lib/marketing/facts";

export const metadata: Metadata = {
  title: CONTACT.title,
  description: CONTACT.description,
  alternates: { canonical: `${SITE_URL}/contact` },
};

const sections = [
  { id: "email", title: "Email" },
  { id: "post", title: "Post" },
  { id: "company", title: "Company details" },
];

export default function ContactPage() {
  return (
    <>
      <StructuredData data={generateOrganizationSchema()} />
      <StructuredData
        data={generateCompanyPageSchema("ContactPage", "/contact", CONTACT.title, CONTACT.description)}
      />
      <StructuredData
        data={generateBreadcrumbSchema([
          { name: "Home", url: "/" },
          { name: "Contact", url: "/contact" },
        ])}
      />
      <main id="main-content" tabIndex={-1} className="flex flex-1 flex-col bg-background">
        <GuideLayout title={CONTACT.title} description={CONTACT.description} sections={sections}>
          <GuideSection id="email" title="Email">
            <GuideParagraph>
              Email{" "}
              <a href={`mailto:${CONTACT.email}`} className="font-medium text-navy underline">
                {CONTACT.email}
              </a>{" "}
              for:
            </GuideParagraph>
            <GuideBulletList items={[...CONTACT.emailUses]} />
            <GuideParagraph>
              Support is by email. If you already use Alfa, say which company
              your question is about.
            </GuideParagraph>
          </GuideSection>

          <GuideSection id="post" title="Post">
            <address className="text-sm not-italic leading-relaxed text-foreground/90">
              {CONTACT.postalName}
              <br />
              {CONTACT.registeredOffice}
            </address>
          </GuideSection>

          <GuideSection id="company" title="Company details">
            <GuideParagraph>
              {CONTACT.postalName}, company no.{" "}
              <a href={CONTACT.companiesHouseUrl} className="text-navy underline" rel="noopener">
                {CONTACT.companyNumber}
              </a>
              . Read more <Link href="/about" className="text-navy underline">about us</Link>, our{" "}
              <Link href="/privacy" className="text-navy underline">privacy notice</Link> and our{" "}
              <Link href="/terms" className="text-navy underline">terms</Link>.
            </GuideParagraph>
          </GuideSection>
        </GuideLayout>
      </main>
    </>
  );
}
