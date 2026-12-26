import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Secret } from "./checks.ts";
import type { Environment } from "./config.ts";

/** ~ is the home folder; any other relative path starts at base. */
export function resolvePath(path: string, base: string): string {
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(2)) : resolve(base, path);
}

/** Stores secrets where an environment says, relative to the config's folder. Returns where each went. */
export function secretStore(target: NonNullable<Environment["webhookSecret"]>, dir: string): (secret: Secret) => Promise<string> {
  return "file" in target
    ? async (secret) => {
        writeVar(resolvePath(target.file, dir), secret.name, secret.value);
        return `in ${target.file} as ${secret.name}`;
      }
    : async (secret) => {
        await pipeTo(target.command, secret, dir);
        return `with ${target.command}`;
      };
}

/** Sets NAME=value in a dotenv file, replacing the line if NAME is there and keeping every other line. */
function writeVar(file: string, name: string, value: string): void {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const line = new RegExp(`^(export\\s+)?${name}\\s*=.*$`, "m");
  const next = line.test(text) ? text.replace(line, `${name}=${value}`) : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${name}=${value}\n`;
  // Only you can read a file this creates. An existing file keeps its permissions.
  writeFileSync(file, next, { mode: 0o600 });
}

/**
 * Runs the command in a shell with the secret on its input, the way `wrangler secret put` and
 * `gh secret set` read it. The secret and its name are also in STRIPE_PREFLIGHT_SECRET and
 * STRIPE_PREFLIGHT_SECRET_NAME, for tools that take the value as an argument.
 */
function pipeTo(command: string, secret: Secret, cwd: string): Promise<void> {
  return new Promise((done, failed) => {
    const child = spawn(command, {
      shell: true,
      cwd,
      env: { ...process.env, STRIPE_PREFLIGHT_SECRET: secret.value, STRIPE_PREFLIGHT_SECRET_NAME: secret.name },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 120_000,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.stdin.on("error", () => {}); // A command that does not read its input closes it early.
    child.stdin.end(secret.value);
    child.on("error", failed);
    child.on("close", (code, signal) => {
      if (code === 0) return done();
      // Never repeat the secret, in case the command echoed it.
      const last = output.replaceAll(secret.value, "[secret]").trim().split("\n").pop();
      failed(new Error(`${command} ${signal ? `stopped (${signal})` : `exited with ${code}`}${last ? `: ${last}` : ""}`));
    });
  });
}
