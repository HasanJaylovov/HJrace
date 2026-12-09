import type { Metadata } from "next";
import { HomeDownloads } from "@/components/home/HomeDownloads";
import { LEAD, SiteIntro, SitePage } from "@/components/home/SitePage";
import { SITE_NAME } from "@/lib/site";

const DESCRIPTION =
  "Download LibreCorsa for Windows, macOS, Linux, and Android. Play the free, open-source 500 Hz racing simulator offline with mod support on desktop, or full screen on Android.";

const SHARE_IMAGE = {
  url: "/opengraph-image.jpg",
  width: 1200,
  height: 630,
  alt: "A LibreCorsa open-wheeler on the start-finish straight of the Rwanda International Circuit",
};

export const metadata: Metadata = {
  title: "Download",
  description: DESCRIPTION,
  alternates: { canonical: "/download" },
  openGraph: {
    type: "website",
    url: "/download",
    siteName: SITE_NAME,
    title: `Download | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: `Download | ${SITE_NAME}`,
    description: DESCRIPTION,
    images: [SHARE_IMAGE],
  },
};

export default function DownloadPage() {
  return (
    <SitePage>
      <SiteIntro title="Download LibreCorsa">
        <p className={LEAD}>
          Get the desktop app for offline play and mod support, install the full-screen Android app, or play straight in
          your browser.
        </p>
      </SiteIntro>

      <HomeDownloads variant="page" />
    </SitePage>
  );
}
