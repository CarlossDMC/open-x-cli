import { z } from "zod";

export const errorCodes = [
  "DAEMON_DOWN",
  "BROWSER_NOT_RUNNING",
  "NOT_LOGGED_IN",
  "SELECTOR_NOT_FOUND",
  "MEDIA_REJECTED",
  "RATE_LIMITED_LOCAL",
  "X_ERROR",
  "TIMEOUT",
  "INVALID_INPUT",
  "DISCORD_ERROR"
] as const;

export const ErrorCodeSchema = z.enum(errorCodes);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const EXIT_CODES: Readonly<Record<ErrorCode, number>> = {
  DAEMON_DOWN: 10,
  BROWSER_NOT_RUNNING: 11,
  NOT_LOGGED_IN: 12,
  SELECTOR_NOT_FOUND: 13,
  MEDIA_REJECTED: 14,
  RATE_LIMITED_LOCAL: 15,
  X_ERROR: 16,
  TIMEOUT: 17,
  INVALID_INPUT: 2,
  DISCORD_ERROR: 18
};

export const ErrorInfoSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  details: z.record(z.unknown()).optional()
}).strict();

export type ErrorInfo = z.infer<typeof ErrorInfoSchema>;
