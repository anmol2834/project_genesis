import { HttpException, HttpStatus } from '@nestjs/common';

/** HttpException carrying a stable `code` that the error envelope exposes. */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: string,
    message: string,
  ) {
    super({ message, code, error: HttpStatus[status] ?? 'Error' }, status);
  }
}

export const apiError = (status: HttpStatus, code: string, message: string) =>
  new ApiError(status, code, message);
