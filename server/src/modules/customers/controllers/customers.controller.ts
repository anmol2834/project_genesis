import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { RequireWorkspace } from '../../../common/decorators/auth-policy.decorator.js';
import { CurrentUser, CurrentWorkspace } from '../../../common/decorators/current.decorator.js';
import type { AuthContext } from '../../identity/auth.types.js';
import type { WorkspaceAccess } from '../../workspaces/workspace.types.js';
import {
  createCustomerSchema,
  resolveCustomerSchema,
  updateCustomerSchema,
} from '../dto/customers.contracts.js';
import { CustomersService } from '../services/customers.service.js';

const uuid = z.string().uuid();

@ApiTags('customers')
@Controller({ path: 'workspaces/:workspaceId/customers', version: '1' })
export class CustomersController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}

  @RequireWorkspace('quotes.review')
  @Get()
  list(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Query({ schema: z.object({ q: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }) })
    query: { q?: string; limit?: number },
  ) {
    return this.customers.list(access.workspaceId, query.q, query.limit ?? 50);
  }

  @RequireWorkspace('quotes.review')
  @Post('resolve')
  @HttpCode(200)
  resolve(
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: resolveCustomerSchema }) body: z.infer<typeof resolveCustomerSchema>,
  ) {
    return this.customers.resolve(access.workspaceId, body);
  }

  @RequireWorkspace('quotes.review')
  @Post()
  @HttpCode(201)
  create(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Body({ schema: createCustomerSchema }) body: z.infer<typeof createCustomerSchema>,
  ) {
    const canAssignRestrictedScope =
      access.capabilities.includes('quotes.approve') || access.capabilities.includes('workspace.update');
    return this.customers.create(access.workspaceId, user.userId, body, { canAssignRestrictedScope });
  }

  @RequireWorkspace('quotes.review')
  @Get(':customerId')
  get(@CurrentWorkspace() access: WorkspaceAccess, @Param('customerId', { schema: uuid }) customerId: string) {
    return this.customers.getById(access.workspaceId, customerId);
  }

  @RequireWorkspace('quotes.review')
  @Patch(':customerId')
  update(
    @CurrentUser() user: AuthContext,
    @CurrentWorkspace() access: WorkspaceAccess,
    @Param('customerId', { schema: uuid }) customerId: string,
    @Body({ schema: updateCustomerSchema }) body: z.infer<typeof updateCustomerSchema>,
  ) {
    const canAssignRestrictedScope =
      access.capabilities.includes('quotes.approve') || access.capabilities.includes('workspace.update');
    return this.customers.update(access.workspaceId, user.userId, customerId, body, { canAssignRestrictedScope });
  }
}
