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

const FAQ_DATA = [
  {
    q: "Is this full accounting software?",
    a: "It replaces the spreadsheets and folders you use day to day: quotes, invoices, credit notes, expenses, bank CSV matching and reports. It also forecasts cash, shows project margins, keeps track of your filing deadlines and, for limited companies, tracks director's loans and what's safe to pay yourself. Alfa files VAT returns and Income Tax updates with HMRC; your accountant still files company accounts and corporation tax and handles Companies House.",
  },
  {
    q: "Do you support VAT or Making Tax Digital?",
    a: "Yes. Alfa works out your VAT return from the books and submits it to HMRC under Making Tax Digital, and sole traders can send their quarterly Income Tax updates and final declaration. An admin submits; your accountant can prepare. You can still export a period VAT CSV if your accountant prefers to file.",
  },
  {
    q: "Is there a live bank feed?",
    a: "No. Export a CSV from your bank (Starling, Monzo, and others), import it, and match payments to invoices.",
  },
  {
    q: "Can my accountant use it?",
    a: "Yes. Invite them read-only. They can export an accountant pack with CSVs, invoice PDFs, receipts, and bank data.",
  },
  {
    q: "Limited company or sole trader?",
    a: "Both. Day-to-day books are the same, and both get their filing deadlines worked out with reminders — Self Assessment for sole traders; accounts, confirmation statement and corporation tax for limited companies. Limited companies also get shareholders, dividends with board minutes and vouchers, director's loans, a corporation tax estimate and a reserves check. See our UK Financial Guides for obligations by structure.",
  },
  {
    q: "How does Alfa use AI?",
    a: "The AI bookkeeper suggests categories for bank payments, pairs receipts with card payments, and answers questions about your figures, up to 40 a day per company. AI also reads receipts and old invoice PDFs so you don't have to type them in. Nothing changes in your books until someone checks and accepts it. You can also connect your own assistant, such as Claude or ChatGPT, to ask about your books. It can make drafts for you to check, but never sends, pays or approves anything, and an admin decides whether it's on.",
  },
  {
    q: "What currency do you support?",
    a: "Your books are kept in pounds. You can send quotes and invoices in US dollars, euros and other major currencies, and expenses paid in them are converted to sterling at the Bank of England rate for that day.",
  },
  {
    q: "Is this built for neurodiverse users?",
    a: "We design for neurodiverse founders and small startups: plain language, quieter screens, and Profile controls for motion, text size, contrast, font, and success messages. Alfa works with VoiceOver, TalkBack, magnification, and dictation on your device. We have not been independently certified for accessibility.",
  },
];

export default async function Home() {
  const { userId } = await auth();
  if (userId) redirect("/dashboard");

  return (
    <>
      <StructuredData data={generateOrganizationSchema()} />
      <StructuredData data={generateSoftwareApplicationSchema()} />
      <StructuredData data={generateFaqSchema(FAQ_DATA)} />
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
