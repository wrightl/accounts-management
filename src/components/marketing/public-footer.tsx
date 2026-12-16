import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { PricingAwareSignUpLink } from "@/components/marketing/pricing-aware-sign-up-link";
import {
  LEGAL_COMPANY_NUMBER,
  LEGAL_ENTITY,
  LEGAL_JURISDICTION,
  LEGAL_REGISTERED_OFFICE,
  MAKER_WEBSITE,
} from "@/lib/legal";
import { SUPPORT_EMAIL } from "@/lib/marketing/facts";
import { COMPETITORS } from "@/lib/marketing/competitors";
import { webMcpScript } from "@/lib/marketing/webmcp-script";

const WEBMCP_SCRIPT = webMcpScript(COMPETITORS.map(({ slug, name }) => ({ slug, name })));

export function PublicFooter() {
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-white/10 bg-navy px-6 py-12 text-white">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 md:flex-row md:items-start md:justify-between">
        <div>
          <Logo size={36} />
          <p className="mt-3 max-w-xs text-sm text-white/60">
            Books for UK consultancies, studios, and small agencies — quotes,
            invoices, expenses, and an accountant pack in one place.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-8 text-sm sm:grid-cols-3">
          <div>
            <p className="font-medium text-white">Product</p>
            <ul className="mt-3 space-y-2 text-white/60">
              <li>
                <Link href="/#product" className="hover:text-white">
                  Features
                </Link>
              </li>
              <li>
                <Link href="/#how" className="hover:text-white">
                  How it works
                </Link>
              </li>
              <li>
                <Link href="/pricing" className="hover:text-white">
                  Pricing
                </Link>
              </li>
              <li>
                <Link href="/compare" className="hover:text-white">
                  Compare
                </Link>
              </li>
              <li>
                <Link href="/use-cases" className="hover:text-white">
                  Use cases
                </Link>
              </li>
              <li>
                <a href="/llms.txt" className="hover:text-white">
                  For AI assistants
                </a>
              </li>
              <li>
                <PricingAwareSignUpLink location="footer" className="hover:text-white">
                  Sign up
                </PricingAwareSignUpLink>
              </li>
              <li>
                <Link href="/sign-in" className="hover:text-white">
                  Sign in
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-white">UK Financial Guides</p>
            <ul className="mt-3 space-y-2 text-white/60">
              <li>
                <Link href="/guides" className="hover:text-white">
                  All guides
                </Link>
              </li>
              <li>
                <Link href="/guides/limited-companies" className="hover:text-white">
                  Limited companies
                </Link>
              </li>
              <li>
                <Link href="/guides/sole-traders" className="hover:text-white">
                  Sole traders
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <p className="font-medium text-white">Company</p>
            <ul className="mt-3 space-y-2 text-white/60">
              <li>
                <Link href="/about" className="hover:text-white">
                  About
                </Link>
              </li>
              <li>
                <Link href="/contact" className="hover:text-white">
                  Contact
                </Link>
              </li>
              <li>
                <a href={`mailto:${SUPPORT_EMAIL}`} className="break-all hover:text-white">
                  {SUPPORT_EMAIL}
                </a>
              </li>
              <li>
                <a
                  href={MAKER_WEBSITE}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-white"
                >
                  Dot + Dash Consulting
                </a>
              </li>
              <li>
                <Link href="/privacy" className="hover:text-white">
                  Privacy
                </Link>
              </li>
              <li>
                <Link href="/terms" className="hover:text-white">
                  Terms
                </Link>
              </li>
            </ul>
          </div>
        </div>
      </div>
      <div className="mx-auto mt-10 max-w-6xl space-y-1 border-t border-white/10 pt-6 text-center text-xs text-white/40">
        <p>© {year} {LEGAL_ENTITY}</p>
        <p>
          Registered in {LEGAL_JURISDICTION}, company no. {LEGAL_COMPANY_NUMBER}.
          Registered office: {LEGAL_REGISTERED_OFFICE}.
        </p>
      </div>
      {/* WebMCP tools for in-browser AI agents (src/lib/marketing/webmcp-script.ts).
          Inline so they exist when the page loads; here because every public
          page has this footer. */}
      <script
        id="alfa-webmcp"
        dangerouslySetInnerHTML={{ __html: WEBMCP_SCRIPT }}
        suppressHydrationWarning
      />
    </footer>
  );
}
