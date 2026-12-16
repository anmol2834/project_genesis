import { HttpException, HttpStatus } from '@nestjs/common';

/** HttpException carrying a stable `code` that the error envelope exposes. */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super({ message, code, error: HttpStatus[status] ?? 'Error', ...(details ? { details } : {}) }, status);
  }
}

export const apiError = (
  status: HttpStatus,
  code: string,
  message: string,
  details?: Record<string, unknown>,
) => new ApiError(status, code, message, details);
