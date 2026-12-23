import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { persistedTurnToMessages } from "@/components/workspace/turn-presentation";
import type { PersistedTurn, TurnOwnedArtifactView } from "@/lib/conversations/api";

function makeTurn(overrides: Partial<PersistedTurn>): PersistedTurn {
  return {
    id: "turn-default",
    threadId: "thread-1",
    parentTurnId: null,
    turnOrdinal: 1,
    requestId: "req-1",
    channel: "workspace_chat",
    requestedAudience: "buyer",
    effectiveAudience: "buyer",
    messageText: "hello",
    attachmentIds: [],
    status: "completed",
    revision: 1,
    answerText: "ok",
    answerLanguage: "en",
    displayedEntityIds: [],
    result: null,
    errorCode: null,
    errorMessage: null,
    createdAt: "2026-12-23T09:00:00.000Z",
    completedAt: "2026-12-23T09:00:01.000Z",
    ...overrides,
  };
}

describe("Per-Turn Artifact Ownership & Lookup Isolation (Section 8)", () => {
  it("attaches Quote A PDF strictly to Turn A, Quote B PDF strictly to Turn B, and ZERO artifacts to a follow-up price lookup", () => {
    const artA: TurnOwnedArtifactView = {
      id: "art-a",
      ownerTurnId: "turn-a",
      reviewId: "rev-a",
      draftVersionId: "draft-a",
      draftCode: "QT-AAA001-V1",
      versionNumber: 1,
      fileName: "QT-AAA001-V1.pdf",
      buyerName: "Horizon Hotels",
      approvalStatus: "not_required",
      pdfStatus: "ready",
      createdAt: "2026-12-23T09:01:00.000Z",
    };

    const artB: TurnOwnedArtifactView = {
      id: "art-b",
      ownerTurnId: "turn-b",
      reviewId: "rev-b",
      draftVersionId: "draft-b",
      draftCode: "QT-BBB002-V1",
      versionNumber: 1,
      fileName: "QT-BBB002-V1.pdf",
      buyerName: "Rishi",
      approvalStatus: "not_required",
      pdfStatus: "ready",
      createdAt: "2026-12-23T09:05:00.000Z",
    };

    const turnA = makeTurn({
      id: "turn-a",
      turnOrdinal: 1,
      requestId: "req-a",
      messageText: "Client: Horizon Hotels, phone 9800005678",
      answerText: "**Quotation ready for Horizon Hotels**\n\n10 items · 100 units total\nSubtotal before tax — **₹18,10,550**",
      artifacts: [artA, artA],
    });

    const turnB = makeTurn({
      id: "turn-b",
      turnOrdinal: 2,
      requestId: "req-b",
      messageText: "create the quation of only DAHD0032 of 20 quantity and client name is rishi and his number is 9800001234.",
      answerText: "**Quotation ready for Rishi**\n\nHand Dryer · `DAHD0032`\n20 units × ₹10,900\nSubtotal before tax — **₹2,18,000**",
      artifacts: [artB],
    });

    const turnLookup = makeTurn({
      id: "turn-lookup",
      turnOrdinal: 3,
      requestId: "req-lookup",
      messageText: "What's the price of DAHD0032?",
      answerText: "Hand Dryer (`DAHD0032`) is priced at ₹10,900 per unit.",
      result: {
        revision: 1,
        status: "completed",
        task: "exact_lookup",
        answerText: "Hand Dryer (`DAHD0032`) is priced at ₹10,900 per unit.",
        answerLanguage: "en",
        presentation: {
          version: 1,
          task: "exact_lookup",
          language: "en",
          catalogMode: "none",
          blocks: [{ type: "paragraph", markdown: "Hand Dryer (`DAHD0032`) is priced at ₹10,900 per unit." }],
        },
        branchOutcomes: [],
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [],
        clarification: null,
        actions: [],
        coverage: { totalRequirements: 1, verifiedRequirements: 1, partialRequirements: 0, failedRequirements: 0, degraded: false },
        displayedEntityIds: [],
        rfqJobId: null,
        sourceVersions: [],
      },
    });

    const msgs = [turnA, turnB, turnLookup].flatMap(persistedTurnToMessages);
    const asstA = msgs.find((m) => m.id === "assistant-turn-a")!;
    const asstB = msgs.find((m) => m.id === "assistant-turn-b")!;
    const asstLookup = msgs.find((m) => m.id === "assistant-turn-lookup")!;

    assert.equal(asstA.artifacts?.length, 1);
    assert.equal(asstA.artifacts?.[0].draftVersionId, "draft-a");
    assert.equal(asstA.artifacts?.[0].fileName, "QT-AAA001-V1.pdf");

    assert.equal(asstB.artifacts?.length, 1);
    assert.equal(asstB.artifacts?.[0].draftVersionId, "draft-b");
    assert.equal(asstB.artifacts?.[0].fileName, "QT-BBB002-V1.pdf");

    assert.equal(asstLookup.artifacts, undefined);
    assert.equal(asstLookup.workflow, null);
    assert.equal(asstLookup.browseItems, undefined);
  });
});
