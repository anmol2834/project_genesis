"use client";

import * as React from "react";
import { HowItWorksSection } from "@/components/how-it-works/HowItWorksSection";
import { type HowItWorksScenarioId } from "@/components/how-it-works/how-it-works-data";
import { UseCasesSection } from "./UseCasesSection";
import { DemoVideoSection } from "./DemoVideoSection";
import { SampleWorkspacesSection } from "./SampleWorkspacesSection";
import { CustomerReviewsSection } from "./CustomerReviewsSection";
import { PricingSection } from "./PricingSection";
import { FaqSection } from "./FaqSection";
import { FinalCtaSection } from "./FinalCtaSection";
import { CLIENT_STORIES } from "./reviews-config";

export function PostHeroWorkspace() {
  const [activeScenarioId, setActiveScenarioId] =
    React.useState<HowItWorksScenarioId>("salesQuote");

  const handleSelectScenario = (scenarioId: HowItWorksScenarioId) => {
    setActiveScenarioId(scenarioId);
  };

  const handleExploreDraft = () => {
    // Anchor #features inside UseCasesSection navigates smoothly below
  };

  return (
    <>
      <HowItWorksSection
        activeScenarioId={activeScenarioId}
        onSelectScenario={handleSelectScenario}
      />
      <UseCasesSection onExploreDraft={handleExploreDraft} />
      <DemoVideoSection />
      <SampleWorkspacesSection />
      <CustomerReviewsSection stories={CLIENT_STORIES} />
      <PricingSection />
      <FaqSection />
      <FinalCtaSection />
    </>
  );
}
