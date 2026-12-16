import type { MetadataRoute } from "next";
import { languageUrls, locales, localePaths, siteOrigin } from "@/i18n/config";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    ...locales.map(locale => ({
      url: siteOrigin + localePaths[locale],
      alternates: { languages: languageUrls },
    })),
    { url: siteOrigin + "/privacy/" },
  ];
}
