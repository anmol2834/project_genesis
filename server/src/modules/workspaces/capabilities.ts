import type { WorkspaceRole } from '../../infrastructure/database/schema/core.schema.js';

export const WORKSPACE_CAPABILITIES = [
  'workspace.read',
  'workspace.update',
  'workspace.delete',
  'members.read',
  'members.manage',
  'invitations.read',
  'invitations.manage',
  'ownership.transfer',
  'audit.read',
  'diagnostics.read',
  'diagnostics.run',
  'knowledge.read',
  'knowledge.read_internal',
  'knowledge.manage',
  'knowledge.import',
  'knowledge.publish',
  'stock.verify',
  'quotes.review',
  'quotes.generate_draft',
  'quotes.approve',
  'tax.manage',
  'integrations.manage',
  'usage.read',
  'billing.read',
  'billing.manage',
  'conversations.view_all',
  'schedules.read',
  'schedules.manage_own',
  'schedules.manage_shared',
] as const;

export type WorkspaceCapability = (typeof WORKSPACE_CAPABILITIES)[number];

/**
 * Role → capability matrix. A role only ever applies inside the workspace of
 * the membership that carries it.
 */
export const ROLE_CAPABILITIES: Record<WorkspaceRole, readonly WorkspaceCapability[]> = {
  owner: WORKSPACE_CAPABILITIES,
  admin: [
    'workspace.read',
    'workspace.update',
    'members.read',
    'members.manage',
    'invitations.read',
    'invitations.manage',
    'audit.read',
    'diagnostics.read',
    'diagnostics.run',
    'knowledge.read',
    'knowledge.read_internal',
    'knowledge.manage',
    'knowledge.import',
    'knowledge.publish',
    'stock.verify',
    'quotes.review',
    'quotes.generate_draft',
    'quotes.approve',
    'tax.manage',
    'integrations.manage',
    'usage.read',
    'billing.read',
    'billing.manage',
    'conversations.view_all',
    'schedules.read',
    'schedules.manage_own',
    'schedules.manage_shared',
  ],
  // Members can converse using buyer-safe knowledge, manage their own personal security/2FA,
  // and prepare quotation drafts in their own isolated chat threads.
  // Admin & Owner exclusively manage Knowledge & Catalog, Integrations, Tax & GST, Usage, Billing,
  // and can inspect all members' conversation threads in read-only audit mode.
  member: [
    'workspace.read',
    'members.read',
    'diagnostics.read',
    'diagnostics.run',
    'knowledge.read',
    'quotes.review',
    'quotes.generate_draft',
    'schedules.read',
    'schedules.manage_own',
  ],
};

export function capabilitiesFor(role: WorkspaceRole): WorkspaceCapability[] {
  return [...ROLE_CAPABILITIES[role]];
}

export function hasCapability(role: WorkspaceRole, capability: WorkspaceCapability): boolean {
  return ROLE_CAPABILITIES[role].includes(capability);
}

export type MemberAction =
  | { kind: 'change_role'; to: WorkspaceRole }
  | { kind: 'remove' }
  | { kind: 'invite'; role: WorkspaceRole }
  | { kind: 'revoke_invitation'; role: WorkspaceRole }
  | { kind: 'transfer_ownership' };

/**
 * Pure decision for actions that target another person. Returns a stable
 * denial code, or null when allowed. Callers must evaluate it against roles
 * re-read inside the locked mutation transaction.
 */
export function denyReason(
  actor: { userId: string; role: WorkspaceRole },
  target: { userId?: string; role: WorkspaceRole } | null,
  action: MemberAction,
): string | null {
  const isSelf = target?.userId !== undefined && target.userId === actor.userId;
  switch (action.kind) {
    case 'change_role':
      if (isSelf) return 'self_role_change';
      // Only owners change roles (including promoting to admin or owner).
      return actor.role === 'owner' ? null : 'insufficient_role';
    case 'remove':
      if (isSelf) return null; // leaving; last-owner guarded by the database
      if (actor.role === 'owner') return null;
      if (actor.role === 'admin' && target?.role === 'member') return null;
      return 'insufficient_role';
    case 'invite':
      if (action.role === 'owner') return 'invalid_role';
      if (actor.role === 'owner') return null;
      if (actor.role === 'admin' && action.role === 'member') return null;
      return 'insufficient_role';
    case 'revoke_invitation':
      if (actor.role === 'owner') return null;
      if (actor.role === 'admin' && action.role === 'member') return null;
      return 'insufficient_role';
    case 'transfer_ownership':
      if (isSelf) return 'self_transfer';
      return actor.role === 'owner' ? null : 'insufficient_role';
  }
}
