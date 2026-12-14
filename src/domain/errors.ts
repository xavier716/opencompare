/** Tagged application errors. Every failure crossing a layer boundary has a stable kind. */

export type AppError =
  | { readonly kind: 'InvalidPath'; readonly path: string; readonly message: string }
  | { readonly kind: 'Io'; readonly path: string; readonly message: string }
  | { readonly kind: 'Parse'; readonly message: string }
  | { readonly kind: 'Validation'; readonly field: string; readonly message: string }
  | {
      readonly kind: 'LimitExceeded';
      readonly limit: string;
      readonly value: number;
      readonly message: string;
    }
  | { readonly kind: 'Conflict'; readonly path: string; readonly message: string };

export function invalidPath(path: string, message: string): AppError {
  return { kind: 'InvalidPath', path, message };
}

export function ioError(path: string, message: string): AppError {
  return { kind: 'Io', path, message };
}

export function parseError(message: string): AppError {
  return { kind: 'Parse', message };
}

export function validationError(field: string, message: string): AppError {
  return { kind: 'Validation', field, message };
}

export function limitExceeded(limit: string, value: number, message: string): AppError {
  return { kind: 'LimitExceeded', limit, value, message };
}

export function conflictError(path: string, message: string): AppError {
  return { kind: 'Conflict', path, message };
}

export function formatError(error: AppError): string {
  switch (error.kind) {
    case 'InvalidPath':
      return `Invalid path ${error.path}: ${error.message}`;
    case 'Io':
      return `I/O error at ${error.path}: ${error.message}`;
    case 'Parse':
      return `Parse error: ${error.message}`;
    case 'Validation':
      return `Invalid ${error.field}: ${error.message}`;
    case 'LimitExceeded':
      return `Limit ${error.limit} exceeded (${error.value}): ${error.message}`;
    case 'Conflict':
      return `Conflict at ${error.path}: ${error.message}`;
  }
}
