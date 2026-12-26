import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Dashboard steps you confirmed by hand, kept on this machine and never in Stripe.
 * The file holds one entry per config and mode, each step with the day you confirmed it.
 */
export type ConfirmedStore = Record<string, Record<string, string>>;

/** confirmed.json in your config folder: $XDG_CONFIG_HOME/stripe-preflight, or ~/.config/stripe-preflight. */
export function confirmedFile(vars: NodeJS.ProcessEnv): string {
  return join(vars.XDG_CONFIG_HOME || join(homedir(), ".config"), "stripe-preflight", "confirmed.json");
}

function read(file: string): ConfirmedStore {
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    // A broken file only costs the confirmations: the next yes writes a good one.
    return {};
  }
}

/** The steps confirmed for one config and mode, by step, as YYYY-MM-DD. */
export function readConfirmed(file: string, scope: string): Record<string, string> {
  return read(file)[scope] ?? {};
}

/** Saves the steps as confirmed on this day, next to what the file already holds. */
export function saveConfirmed(file: string, scope: string, steps: string[], day: string): void {
  const store = read(file);
  store[scope] = { ...store[scope], ...Object.fromEntries(steps.map((step) => [step, day])) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`);
}
