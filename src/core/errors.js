export class AppError extends Error {
  constructor(message, status = 500, code = 'INTERNAL_ERROR', details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = status < 500;
  }
}

export function asyncHandler(handler) {
  return function wrappedHandler(request, response, next) {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}

// Validation failures carry a JSON list of issues as their message. Show a
// person the first issue's sentence instead.
export function userMessage(error) {
  if (error?.name === 'ZodError' && Array.isArray(error.issues)) return error.issues[0]?.message || 'Check the information and try again.';
  return error?.message || 'Something went wrong. Try again.';
}
