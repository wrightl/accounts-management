import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { PublicHeader } from "@/components/marketing/public-header";
import { PublicFooter } from "@/components/marketing/public-footer";
import { MarketingHero } from "@/components/marketing/hero";
import { AudienceStrip } from "@/components/marketing/audience-strip";
import { ProblemSection } from "@/components/marketing/problem-section";
import { ProductVideo } from "@/components/marketing/product-video";
import { FeatureSplits } from "@/components/marketing/feature-splits";
import { InsightFeatures } from "@/components/marketing/insight-features";
import { HowItWorks } from "@/components/marketing/how-it-works";
import {
  DifferentiatorSection,
  WhoItsFor,
} from "@/components/marketing/who-its-for";
import { CalmFocusSection } from "@/components/marketing/calm-focus";
import { FaqSection } from "@/components/marketing/faq";
import { GuidesTeaser } from "@/components/marketing/guides-teaser";
import { FinalCta } from "@/components/marketing/final-cta";
import {
  StructuredData,
  generateOrganizationSchema,
  generateSoftwareApplicationSchema,
  generateFaqSchema,
} from "@/lib/structured-data";
import { HOME_FAQS } from "@/lib/marketing/home";

export const metadata: Metadata = {
  title: "UK Accounting Software for Limited Companies & Sole Traders",
  description:
    "Alfa is accounting software for UK consultancies, studios, small agencies, and neurodiverse founders. Quotes, invoices, expenses, bank reconciliation, VAT, cash forecasts, project margins, filing deadlines and an AI bookkeeper — plus display and focus controls (motion, text size, contrast, readable font). Free 30-day trial.",
  keywords: [
    "UK accounting software",
    "UK bookkeeping software",
    "limited company accounting UK",
    "sole trader accounting UK",
    "UK consultancy accounting",
    "UK freelancer invoicing",
    "UK small business accounting",
    "UK expense tracking",
    "UK invoice software",
    "UK VAT software",
    "UK quote software",
    "accounting for UK consultancies",
    "UK studio accounting",
    "UK agency bookkeeping",
    "neurodiverse founders accounting",
    "accessible UK bookkeeping",
  ],
  openGraph: {
    title: "Alfa - UK Accounting Software for Limited Companies & Sole Traders",
    description:
      "Replace spreadsheets with integrated bookkeeping. Built for UK service firms and neurodiverse founders — with display and focus controls. Free 30-day trial.",
    url: "https://alfa.dotanddashconsulting.com",
    siteName: "Alfa by Dot+Dash",
    locale: "en_GB",
    type: "website",
    images: [
      {
        url: "https://alfa.dotanddashconsulting.com/marketing/dashboard.png",
        width: 1440,
        height: 900,
        alt: "Alfa dashboard showing receivables, overdue invoices, and needs-attention items",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Alfa - UK Accounting Software for Limited Companies & Sole Traders",
    description:
      "Books for UK consultancies and neurodiverse founders. Clear language, quieter screens, display controls. Free 30-day trial.",
    images: ["https://alfa.dotanddashconsulting.com/marketing/dashboard.png"],
  },
  alternates: {
    canonical: "https://alfa.dotanddashconsulting.com",
  },
};


export default async function Home() {
  const { userId } = await auth();
  if (userId) redirect("/dashboard");

  return (
    <>
      <StructuredData data={generateOrganizationSchema()} />
      <StructuredData data={generateSoftwareApplicationSchema()} />
      <StructuredData data={generateFaqSchema([...HOME_FAQS])} />
      <PublicHeader />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex flex-1 flex-col bg-navy text-foreground"
      >
        <MarketingHero />
        <AudienceStrip />
        <ProblemSection />
        <ProductVideo />
        <FeatureSplits />
        <InsightFeatures />
        <HowItWorks />
        <DifferentiatorSection />
        <CalmFocusSection />
        <WhoItsFor />
        <FaqSection />
        <GuidesTeaser />
        <FinalCta
          body="Sign up and set up your company in minutes. Clear language, quieter screens, and display controls when you need them."
        />
      </main>
      <PublicFooter />
    </>
  );
}
