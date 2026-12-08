import SiteHeader from "@/components/city-signal/site-header";
import SiteFooter from "@/components/city-signal/site-footer";
import PublicNotFound, { metadata } from "./(public)/not-found";
import "./globals.css";
import "./city-signal.css";

export { metadata };

export default function NotFound() {
  return (
    <>
      <div className="min-h-screen flex flex-col">
        <SiteHeader />
        <main id="main-content" className="flex-1"><PublicNotFound /></main>
        <SiteFooter />
      </div>
    </>
  );
}
