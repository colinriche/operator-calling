import type { Metadata } from "next";
import { Inter, Sora } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";
import { Providers } from "@/components/shared/Providers";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const sora = Sora({
  variable: "--font-sora",
  subsets: ["latin"],
  display: "swap",
  weight: ["400", "500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: {
    default: "The Operator - Voice-first calling",
    template: "%s | The Operator",
  },
  description:
    "Real conversation, better timed. The Operator connects you when both of you are ready - no pressure, no missed timing.",
  openGraph: {
    title: "The Operator",
    description: "Voice-first calling. Only connects when both answer.",
    type: "website",
    // Relative: Vercel supplies the production origin as metadataBase.
    images: [
      {
        url: "/og-default.jpg",
        width: 1200,
        height: 630,
        type: "image/jpeg",
        alt: "A phone showing an incoming call from Operator Calling",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/og-default.jpg"],
  },
  // Added to a phone's Home Screen (app/manifest.ts): the icon and name it shows there.
  appleWebApp: { capable: true, title: "Operator", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // Browser extensions (dark-mode, colour pickers) add attributes to <html> and
    // <body> before React loads. suppressHydrationWarning ignores attribute
    // differences on these two elements only, not anything inside them.
    <html
      lang="en"
      className={`${inter.variable} ${sora.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body
        className="min-h-full flex flex-col bg-background text-foreground"
        suppressHydrationWarning
      >
        <Providers>
          {children}
          <Toaster />
        </Providers>
      </body>
    </html>
  );
}
