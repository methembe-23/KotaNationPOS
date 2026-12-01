import crypto from "crypto";

/**
 * Resolves the server-side HMAC / JWT signing secret.
 * Uses process.env.JWT_SECRET when configured; otherwise generates a
 * cryptographically strong 256-bit random secret in memory per process
 * so no hardcoded fallback secret ever exists in source code.
 */
const configuredSecret = process.env.JWT_SECRET?.trim();

if (!configuredSecret) {
  console.warn(
    "[Security] JWT_SECRET is not set in environment; generated an ephemeral in-memory 256-bit signing key for this server session. Set JWT_SECRET in Settings -> Secrets for persistent sessions across restarts.",
  );
}

export const JWT_SECRET: string =
  configuredSecret && configuredSecret.length >= 16
    ? configuredSecret
    : crypto.randomBytes(32).toString("hex");
