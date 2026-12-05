export class PlatformError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "PlatformError";
    this.code = code;
    this.status = status;
  }
}

export class NotFoundError extends PlatformError {
  constructor(message = "Record not found") {
    super("not_found", message, 404);
  }
}

export class ForbiddenError extends PlatformError {
  constructor(message = "Not authorized") {
    super("forbidden", message, 403);
  }
}

export class ConflictError extends PlatformError {
  constructor(message: string) {
    super("conflict", message, 409);
  }
}

export class UnavailableError extends PlatformError {
  constructor(message: string, code = "unavailable") {
    super(code, message, 503);
  }
}

export class LimitError extends PlatformError {
  constructor(message: string) {
    super("limit_exceeded", message, 429);
  }
}

export class ValidationError extends PlatformError {
  constructor(message: string) {
    super("invalid", message, 400);
  }
}
