import { PublicHeader } from "@/components/marketing/public-header";
import { PublicFooter } from "@/components/marketing/public-footer";

/** About, Contact, Privacy and Terms: the public pages about the company. */
export default function LegalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-background">
      <PublicHeader variant="light" />
      {children}
      <PublicFooter />
    </div>
  );
}
