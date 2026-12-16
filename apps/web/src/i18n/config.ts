import type { Metadata } from "next";
import en from "./en.json";
import zhTW from "./zh-TW.json";
import zhCN from "./zh-CN.json";

export type Locale = "en" | "zh-TW" | "zh-CN";
export const locales: Locale[] = ["en", "zh-TW", "zh-CN"];
export const dictionaries: Record<Locale, typeof en> = { en, "zh-TW": zhTW, "zh-CN": zhCN };
export const localePaths = { en: "/", "zh-TW": "/zh-TW/", "zh-CN": "/zh-CN/" } satisfies Record<Locale, string>;

export const siteOrigin = "https://repopeek.dev";
export const languageUrls = {
  ...Object.fromEntries(locales.map(locale => [locale, siteOrigin + localePaths[locale]])),
  "x-default": siteOrigin + "/",
};
const ogLocales = { en: "en_US", "zh-TW": "zh_TW", "zh-CN": "zh_CN" };

export function localizedMetadata(locale: Locale): Metadata {
  const { title, description, imageAlt } = dictionaries[locale].Meta;
  const url = siteOrigin + localePaths[locale];
  const image = { url: siteOrigin + "/share/" + locale + ".png", width: 1200, height: 630, alt: imageAlt };
  return {
    metadataBase: new URL(siteOrigin),
    title,
    description,
    applicationName: "RepoPeek",
    alternates: { canonical: url, languages: languageUrls },
    robots: { index: true, follow: true, googleBot: { "max-image-preview": "large" } },
    icons: { icon: "/repopeek-icon.svg" },
    openGraph: {
      title, description, url, siteName: "RepoPeek", type: "website",
      locale: ogLocales[locale],
      alternateLocale: locales.filter(other => other !== locale).map(other => ogLocales[other]),
      images: [{ ...image, type: "image/png" }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}
