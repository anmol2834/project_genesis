import type { Metadata, Viewport } from "next";
import { Plus_Jakarta_Sans, Inter, JetBrains_Mono } from "next/font/google";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { SmoothScrollProvider } from "@/components/providers/SmoothScrollProvider";
import "./globals.css";

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-plus-jakarta",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

export const metadata: Metadata = {
  ...(siteUrl ? { metadataBase: new URL(siteUrl) } : {}),
  title: {
    default: "proxipilot — B2B AI Quotations, RFQ Pricing & Knowledge Workspace",
    template: "%s | proxipilot",
  },
  description:
    "Stop wasting hours checking rate sheets, PDFs, and approval rules by hand. proxipilot turns any B2B RFQ into a verified quotation PDF in seconds.",
  applicationName: "proxipilot",
  authors: [{ name: "proxipilot" }],
  creator: "proxipilot",
  publisher: "proxipilot",
  keywords: [
    "proxipilot",
    "B2B quotation software",
    "AI RFQ quoting",
    "automated B2B quote PDF",
    "rate sheet pricing AI",
    "company knowledge workspace",
    "sales operations copilot",
  ],
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-16x16.png", type: "image/png", sizes: "16x16" },
      { url: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
      { url: "/android-chrome-192x192.png", type: "image/png", sizes: "192x192" },
    ],
    shortcut: ["/favicon.ico"],
    apple: [
      { url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" },
    ],
  },
  manifest: "/site.webmanifest",
  openGraph: {
    type: "website",
    siteName: "proxipilot",
    title: "proxipilot — B2B AI Quotations, RFQ Pricing & Knowledge Workspace",
    description:
      "Stop wasting hours checking rate sheets, PDFs, and approval rules by hand. proxipilot turns any B2B RFQ into a verified quotation PDF in seconds.",
    images: [
      {
        url: "/proxipilot-logo.png",
        width: 512,
        height: 512,
        alt: "proxipilot logo",
      },
    ],
  },
  twitter: {
    card: "summary",
    title: "proxipilot — B2B AI Quotations, RFQ Pricing & Knowledge Workspace",
    description:
      "proxipilot turns incoming B2B RFQs into contract-verified quotation PDFs with full price provenance.",
    images: ["/proxipilot-logo.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fdf1f1" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0b14" },
  ],
};

const STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      name: "proxipilot",
      logo: {
        "@type": "ImageObject",
        url: "/proxipilot-logo.png",
        width: 512,
        height: 512,
      },
      image: "/proxipilot-logo.png",
    },
    {
      "@type": "WebSite",
      name: "proxipilot",
    },
    {
      "@type": "SoftwareApplication",
      name: "proxipilot",
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web",
      image: "/proxipilot-logo.png",
      description:
        "AI B2B quotation, RFQ pricing, and company knowledge workspace.",
    },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${plusJakarta.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <body>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(STRUCTURED_DATA),
          }}
        />
        <ThemeProvider>
          <SmoothScrollProvider>{children}</SmoothScrollProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
