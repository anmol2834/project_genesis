import { HeroSection } from "@/components/hero/HeroSection";
import { PostHeroWorkspace } from "@/components/workflow/PostHeroWorkspace";
import { SiteFooter } from "@/components/workflow/SiteFooter";

export default function HomePage() {
  return (
    <>
      <main>
        <HeroSection />
        <PostHeroWorkspace />
      </main>
      <SiteFooter />
    </>
  );
}
