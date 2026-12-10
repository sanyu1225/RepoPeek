import type { Metadata } from "next";
import en from "./en.json";
import zhTW from "./zh-TW.json";

import zhCN from "./zh-CN.json";

export type Locale = "en" | "zh-TW" | "zh-CN";
export const locales: Locale[] = ["en", "zh-TW", "zh-CN"];
export const dictionaries: Record<Locale, typeof en> = { en, "zh-TW": zhTW, "zh-CN": zhCN };
export const localePaths = { en: "/", "zh-TW": "/zh-TW/", "zh-CN": "/zh-CN/" } satisfies Record<Locale, string>;

export function localizedMetadata(locale: Locale): Metadata {
  const { title, description } = dictionaries[locale].Meta;
  return {
    title,
    description,
    icons: { icon: "/repopeek-icon.svg" },
    openGraph: { title, description, type: "website", locale: locale === "en" ? "en_US" : locale.replace("-", "_") },
  };
}
