import type { Metadata, Viewport } from "next";
import { QueryProvider } from "@/lib/providers/query-provider";
import { AuthProvider } from "@/lib/providers/auth-provider";
import { ToastProvider } from "@/lib/providers/toast-provider";
import { LanguageProvider } from "@/lib/i18n";
import { CloudSyncInitializer } from "@/components/CloudSyncInitializer";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import "./globals.css";

export const metadata: Metadata = {
  title: "MAZOR — EXCELLENCE IN EVERY DETAIL | Mahesh Enterprises",
  description: "MAZOR mobile-first workforce operations, attendance, tasks, orders, and payroll platform",
  manifest: "/manifest.json?v=mazor2",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "MAZOR",
  },
  icons: {
    icon: "/icon-192.png?v=mazor2",
    apple: "/apple-touch-icon.png?v=mazor2",
  },
};

export const viewport: Viewport = {
  themeColor: "#0f172a",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="grain-overlay min-h-screen bg-background text-foreground antialiased">
        <QueryProvider>
          <AuthProvider>
            <LanguageProvider>
              <ToastProvider>
                <CloudSyncInitializer />
                <PWAInstallPrompt />
                {children}
              </ToastProvider>
            </LanguageProvider>
          </AuthProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
