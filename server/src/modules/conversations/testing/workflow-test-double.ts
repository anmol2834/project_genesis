import { vi } from 'vitest';
import type { ConversationWorkflowService } from '../services/conversation-workflow.service.js';
import type { WorkflowInteractionContract, WorkflowNextAction } from '../dto/conversation.contracts.js';

export type WorkflowTestDoubleSurface = Pick<
  ConversationWorkflowService,
  | 'computeContractForReview'
  | 'proposeAction'
  | 'retireOpenSelectionActions'
  | 'getThreadWorkflow'
  | 'newWorkflowId'
  | 'explainActiveWorkflowField'
>;

export function createWorkflowTestDouble(overrides?: Partial<WorkflowTestDoubleSurface>): WorkflowTestDoubleSurface {
  const defaultContract: WorkflowInteractionContract = {
    workflowId: 'wf-1',
    reviewId: 'rev-1',
    revision: 1,
    state: 'needs_quantities',
    actionState: 'proposed',
    nextAction: {
      id: 'act-1',
      kind: 'enter_quantities',
      reason: 'quantity_missing',
      lineIds: ['line-1'],
      allowedChoices: ['submit_quantities'],
      canSkip: false,
      dependencyVersion: 'r1:qty',
      payload: {},
    },
  };

  const base: WorkflowTestDoubleSurface = {
    computeContractForReview: vi.fn(async () => defaultContract),
    proposeAction: vi.fn(async (_ws, input) => ({
      id: 'act-proposed',
      kind: input.kind,
      reason: String(input.payload.reason ?? input.kind),
      lineIds: Array.isArray(input.payload.lineIds) ? (input.payload.lineIds as string[]) : [],
      allowedChoices: Array.isArray(input.payload.allowedChoices) ? (input.payload.allowedChoices as string[]) : [],
      canSkip: Boolean(input.payload.canSkip),
      dependencyVersion: input.dependencyVersion,
      payload: input.payload,
    } satisfies WorkflowNextAction)),
    retireOpenSelectionActions: vi.fn(async () => undefined),
    getThreadWorkflow: vi.fn(async () => ({
      workflow: null,
      settledReceipts: [],
      legacyRecoveryPreview: null,
      canWrite: true,
    })),
    newWorkflowId: () => 'wf-new',
    explainActiveWorkflowField: vi.fn(() => 'Enter confirmed units per line.'),
  };

  return { ...base, ...overrides };
}
