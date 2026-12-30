// Identity from a verified provider response, never from browser-supplied profile data.
export type VerifiedIdentity = { issuer: string; subject: string };

// A read-only capability provided by the active login module, absent when sign-in is disabled.
export abstract class SignInAvailability {
  abstract canStart(localAddress: string | undefined): boolean | Promise<boolean>;
}
