import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { persistedTurnToMessages } from "@/components/workspace/turn-presentation";
import { extractLegacyScheduleItems, isKnownLegacySeed } from "@/lib/schedules/legacy-import";
import type { PersistedTurn } from "@/lib/conversations/api";

describe("Schedule turn presentation & legacy local import safety", () => {
  it("maps schedule_receipt blocks and guarantees ZERO catalog browseItems on schedule_action turns", () => {
    const turn: PersistedTurn = {
      id: "turn-sched-1",
      threadId: "thread-sched-1",
      parentTurnId: null,
      turnOrdinal: 1,
      requestId: "req-sched-1",
      channel: "workspace_chat",
      requestedAudience: "buyer",
      status: "completed",
      revision: 1,
      messageText: "Remind me to call accounts in 30 minutes.",
      attachmentIds: [],
      answerText: "Reminder set for 20 Dec, 10:30 AM IST.",
      answerLanguage: "en",
      displayedEntityIds: [],
      effectiveAudience: "buyer",
      errorCode: null,
      errorMessage: null,
      createdAt: "2026-12-20T04:30:00.000Z",
      completedAt: "2026-12-20T04:30:00.200Z",
      result: {
        revision: 1,
        status: "completed",
        answerText: "Reminder set for 20 Dec, 10:30 AM IST.",
        answerLanguage: "en",
        supportedClaims: [],
        conditionalClaims: [],
        gaps: [],
        actions: [],
        displayedEntityIds: [],
        branchOutcomes: [],
        sourceVersions: [],
        clarification: null,
        coverage: {
          totalRequirements: 1,
          verifiedRequirements: 1,
          partialRequirements: 0,
          failedRequirements: 0,
          degraded: false,
        },
        rfqJobId: null,
        browseItems: [
          {
            entityId: "11111111-1111-4111-8111-111111111111",
            code: "HD-100",
            title: "Should Not Render",
            entityKind: "product_variant",
            unitPriceDisplay: "₹1,000",
            unitPriceNumeric: 1000,
            currency: "INR",
            unit: "unit",
            basis: "per unit",
            evidenceId: null,
            verdict: "supported",
          },
        ],
        presentation: {
          version: 1,
          task: "schedule_action",
          language: "en",
          catalogMode: "none",
          blocks: [
            {
              type: "paragraph",
              markdown: "Reminder set for 20 Dec, 10:30 AM IST.",
            },
            {
              type: "schedule_receipt",
              action: "created",
              entryId: "22222222-2222-4222-8222-222222222222",
              occurrenceKey: "2026-12-20",
              version: 1,
              title: "Call accounts",
              eventKind: "reminder",
              categoryKey: "client-meeting",
              platformKey: "reminder",
              localStartDate: "2026-12-20",
              localStartTime: "10:30",
              durationMinutes: 0,
              timezone: "Asia/Kolkata",
              readableTime: "20 Dec, 10:30 AM IST",
              reminderText: "At 10:30 AM",
              sourceLocator: null,
              canUndo: true,
            },
          ],
        },
      },
    };

    const [, assistant] = persistedTurnToMessages(turn);
    assert.equal(assistant.browseItems, undefined);
    assert.equal(assistant.scheduleBlocks?.length, 1);
    assert.equal(assistant.scheduleBlocks?.[0]?.type, "schedule_receipt");
  });

  it("filters out hardcoded demo/seed events while preserving genuine user-created local entries", () => {
    assert.equal(
      isKnownLegacySeed({ id: "ev-live-now", title: "Live Hub Operations & Alert Desk" }),
      true
    );
    assert.equal(
      isKnownLegacySeed({ id: "ev-custom-99", title: "Dispatch Follow-up with Acme" }),
      false
    );

    const detected = extractLegacyScheduleItems([
      {
        storageKey: "proxipilot.schedule.v4.u1.w1",
        sourceKey: "schedule_v4",
        rawJson: JSON.stringify([
          {
            id: "ev-live-prev",
            title: "Midnight EDI Inventory Batch",
            dateKey: "2026-12-20",
            startHour: 9,
            startMinute: 0,
            durationMinutes: 45,
          },
          {
            id: "ev-1760001234567",
            title: "Call Accounts Dept",
            categoryKey: "client-meeting",
            platform: "phone",
            dateKey: "2026-12-22",
            startHour: 15,
            startMinute: 30,
            durationMinutes: 30,
            reminderSet: true,
            notes: "Verify PO payment",
          },
        ]),
      },
    ]);

    assert.equal(detected.skippedSeeds, 1);
    assert.equal(detected.importable.length, 1);
    assert.equal(detected.importable[0].title, "Call Accounts Dept");
    assert.equal(detected.importable[0].startHour, 15);
    assert.equal(detected.importable[0].startMinute, 30);
  });
});
