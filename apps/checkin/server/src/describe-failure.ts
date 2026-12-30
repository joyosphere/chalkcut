import { ConfigError } from './config.js';

const safeName = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const safeCode = /^[A-Za-z0-9_.-]{1,64}$/;

export interface FailureDescription {
  name: string;
  code?: string;
  message?: string;
  cause?: FailureDescription;
}

// pg, network and provider messages can carry hosts, connection strings or tokens; only fixed-shape fields are kept.
// Wrappers such as Drizzle's query error keep the driver's code on `cause`, so a short cause chain is described too.
export function describeFailure(error: unknown, depth = 0): FailureDescription {
  if (!(error instanceof Error)) return { name: 'NonError' };
  const { code } = error as { code?: unknown };
  return {
    name: safeName.test(error.name) ? error.name : 'Error',
    ...(typeof code === 'string' && safeCode.test(code) ? { code } : {}),
    ...(error instanceof ConfigError ? { message: error.message } : {}),
    ...(error.cause instanceof Error && depth < 3 ? { cause: describeFailure(error.cause, depth + 1) } : {}),
  };
}
