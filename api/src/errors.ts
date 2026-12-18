export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function badRequest(message: string, fieldErrors?: Record<string, string>): HttpError {
  return new HttpError(400, "VALIDATION_FAILED", message, fieldErrors);
}

export function unauthorised(): HttpError {
  return new HttpError(401, "UNAUTHENTICATED", "Sign in to continue.");
}

export function forbidden(message = "You do not have permission to perform this action."): HttpError {
  return new HttpError(403, "FORBIDDEN", message);
}

export function forbiddenUnverified(): HttpError {
  return new HttpError(403, "EMAIL_UNVERIFIED", "Verify your email address before continuing.");
}

export function notFound(): HttpError {
  return new HttpError(404, "NOT_FOUND", "The requested resource is unavailable.");
}

export function conflict(code = "CONFLICT", message = "The request conflicts with the current state."): HttpError {
  return new HttpError(409, code, message);
}

export function payloadTooLarge(): HttpError {
  return new HttpError(413, "UPLOAD_TOO_LARGE", "The file exceeds the maximum permitted size.");
}

export function unsupportedMediaType(): HttpError {
  return new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "This file type is not supported.");
}

export function gone(code = "INVITATION_UNAVAILABLE", message = "This invitation is no longer available."): HttpError {
  return new HttpError(410, code, message);
}

export function serviceUnavailable(
  code = "SERVICE_UNAVAILABLE",
  message = "The service is temporarily unavailable. Please try again.",
): HttpError {
  return new HttpError(503, code, message);
}
