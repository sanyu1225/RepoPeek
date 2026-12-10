"use client";

import type { Locale } from "@/i18n/config";

export function LanguageLink({ locale, path }: { locale: Locale; path: string }) {
  return (
    <a className="locale-switch" href={`${path}?lang=${locale}`} hrefLang={locale} lang={locale}
      onClick={event => {
        const url = new URL(window.location.href);
        url.pathname = path;
        url.searchParams.set("lang", locale);
        event.currentTarget.href = url.href;
      }}>
      {locale === "en" ? "English" : locale === "zh-TW" ? "繁體中文" : "简体中文"}
    </a>
  );
}
