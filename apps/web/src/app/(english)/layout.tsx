import type { ReactNode } from "react";
import { SiteDocument } from "@/components/site-document";
import { localizedMetadata } from "@/i18n/config";
import "../globals.css";

export const metadata = localizedMetadata("en");

export default function EnglishLayout({ children }: { children: ReactNode }) {
  return <SiteDocument locale="en">{children}</SiteDocument>;
}
