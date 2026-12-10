import { localeBootstrap } from "@/lib/locale-bootstrap";
import type { ReactNode } from "react";
import { LocaleProvider } from "@/components/locale-provider";
import { dictionaries, type Locale } from "@/i18n/config";
import { themeBootstrap } from "@/lib/theme";

export function SiteDocument({ locale, children }: { locale: Locale; children: ReactNode }) {
  const { Navigation, Scanner, ScanMessage } = dictionaries[locale];

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: localeBootstrap }} />
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body>
        <LocaleProvider locale={locale} timeZone="UTC" messages={{ Navigation, Scanner, ScanMessage }}>
          {children}
        </LocaleProvider>
      </body>
    </html>
  );
}
