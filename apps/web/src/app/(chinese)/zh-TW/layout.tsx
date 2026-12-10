import type { ReactNode } from "react";
import { SiteDocument } from "@/components/site-document";
import { localizedMetadata } from "@/i18n/config";
import "../../globals.css";

export const metadata = localizedMetadata("zh-TW");

export default function ChineseLayout({ children }: { children: ReactNode }) {
  return <SiteDocument locale="zh-TW">{children}</SiteDocument>;
}
