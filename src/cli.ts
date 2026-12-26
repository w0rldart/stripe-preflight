import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { parseArgs, parseEnv } from "node:util";
import { CONFIRM_DAYS } from "./checks.ts";
import { validate, type Environment } from "./config.ts";
import { confirmedFile, readConfirmed, saveConfirmed } from "./confirmed.ts";
import { formatCompare, type Side } from "./format.ts";
import { TWO_KEYS, keyGuide } from "./guide.ts";
import { formatText, preflight, version, type Config, type Mode } from "./index.ts";
import { checkKey } from "./key.ts";
import { resolvePath, secretStore } from "./secrets.ts";
import { CANNOT_READ, compare, snapshot } from "./snapshot.ts";
import { createClient } from "./stripe.ts";

const HELP = `stripe-preflight ${version}

Checks that a Stripe account is ready for your app, and sets up what the API allows.

Usage
  stripe-preflight [check]          report only, changes nothing
  stripe-preflight apply            also create or fix webhook endpoints, payment methods, products and prices
  stripe-preflight init             write a config from what the account has now
  stripe-preflight compare <a> <b>  show where two environments in the config differ, such as sandbox and live
  stripe-preflight keys             show which Stripe key to create for each environment, and where

Each mode uses two keys: a setup key for check and apply, and a site key for your server.
The first run with a setup environment asks for both, in order, and says what your server needs.

Stripe's API doesn't provide some Dashboard settings, such as customer emails and team access.
The report lists them with a link. At a terminal you can also record that you checked them: optional,
kept on this machine with the date, and shown for ${CONFIRM_DAYS} days.

Options
  --config <file>     config file (default: stripe-preflight.config.ts, .mts, .mjs, .js or .json);
                      with init, the file to write
  --env <name>        use an environment from the config: its key file, mode and secret storage
  --key-file <file>   read the key from this file instead of the environment
  --key-var <name>    variable that holds the key (default: STRIPE_SECRET_KEY)
  --expect <mode>     test or live: stop if the key is of the other mode
  --sandbox           the key is from a Stripe sandbox, which keeps its own public details:
                      the account check compares only the country
  --confirm-live      allow apply with a live key
  --replace-prices    with apply: archive a price whose amount changed and create the new one
  --only <checks>     run only these, comma-separated: account, webhooks, paymentMethods,
                      catalog, permissions, deliveries, dashboard
  --strict            count warnings as failures
  --json              print the report as JSON
  -h, --help          show this help
  -v, --version       show the version

Exit codes: 0 all passed (compare: no differences), 1 a check failed (compare: they differ),
2 the run could not start.`;

const CONFIG_FILES = ["ts", "mts", "mjs", "js", "json"].map((ext) => `stripe-preflight.config.${ext}`);

async function loadConfig(path: string | undefined, cwd: string): Promise<{ config: Config; dir: string; file: string }> {
  const file = path ? resolve(cwd, path) : CONFIG_FILES.map((name) => resolve(cwd, name)).find((f) => existsSync(f));
  if (!file) throw new Error("No config found. Create stripe-preflight.config.ts, run init, or pass --config.");
  if (!existsSync(file)) throw new Error(`Config not found: ${file}`);
  const config = file.endsWith(".json") ? JSON.parse(readFileSync(file, "utf8")) : (await import(pathToFileURL(file).href)).default;
  return { config: validate(config), dir: dirname(file), file };
}

function pickEnv(config: Config, name: string): Environment {
  const env = config.environments?.[name];
  if (env) return env;
  const known = Object.keys(config.environments ?? {});
  throw new Error(known.length ? `No environment "${name}". Known: ${known.join(", ")}` : `No environment "${name}": the config has no environments.`);
}

type Flags = { "key-file"?: string; "key-var"?: string; expect?: string; sandbox?: boolean };

/**
 * Where a run gets its key: the flags, the environment, the shell, and a way to ask for one. step numbers the
 * question when the run asks for both keys; with step 2, an empty answer skips it and keyFor returns undefined.
 */
type KeySource = { flags: Flags; env?: Environment; config?: Config; dir: string; cwd: string; vars: NodeJS.ProcessEnv; ask?: Ask; err: (text: string) => void; hasEnvs?: boolean; step?: 1 | 2 };

type Key = { key: string; file?: string; expect?: Mode; sandbox: boolean };

/** The key and mode for a run: flags first, then the environment, then STRIPE_SECRET_KEY. */
async function keyFor(source: KeySource & { step?: 1 }): Promise<Key>;
async function keyFor(source: KeySource): Promise<Key | undefined>;
async function keyFor({ flags, env, config, dir, cwd, vars, ask, err, hasEnvs = false, step }: KeySource): Promise<Key | undefined> {
  const name = flags["key-var"] ?? env?.keyVar ?? "STRIPE_SECRET_KEY";
  const shown = flags["key-file"] ?? env?.keyFile;
  const file = flags["key-file"] ? resolvePath(flags["key-file"], cwd) : env?.keyFile ? resolvePath(env.keyFile, dir) : undefined;
  const expect = (flags.expect ?? env?.mode) as Mode | undefined;
  const sandbox = Boolean(flags.sandbox || env?.sandbox);
  let key: string | undefined;
  if (file && !existsSync(file)) {
    if (!ask) {
      throw new Error(`Key file not found: ${shown}. Run this in a terminal to paste the key, or create the file with the line ${name}=... stripe-preflight keys shows which key to create.`);
    }
    // At a terminal, say which key this is and how to make it, then ask for it and save it, so nobody makes the file by hand.
    const role = env ? (env.site ? "site" : "setup") : undefined;
    const intro =
      role === "setup"
        ? `${step === 1 ? "Step 1 of 2, the setup key" : "The setup key"}: stripe-preflight uses it for check and apply, and your site never sees it.${step === 1 ? " The site key comes after the report." : ""}`
        : role === "site"
          ? `${step === 2 ? "Step 2 of 2, the site key" : "The site key"}: the one your server uses, with only the permissions it needs.${step === 2 ? "" : " check and apply use a separate setup key."}`
          : undefined;
    const guide = keyGuide(config ?? {}, env, expect, sandbox).map((line) => `  ${line}`);
    err([...(intro ? [intro] : []), `${shown} doesn't exist yet. Make the ${role ?? "key"}${role ? " key" : ""} first:`, ...guide].join("\n"));
    const kind = [sandbox ? "sandbox" : expect, role].filter(Boolean).join(" ") || "secret";
    const prefix = expect === "live" ? "live_" : expect === "test" || sandbox ? "test_" : "";
    key = (await ask(`Paste the ${kind} key (sk_${prefix}... or rk_${prefix}...), it won't show${step === 2 ? ", Enter skips" : ""}: `)).trim();
    if (!key && step === 2) return undefined;
    checkKey(key, { expect, sandbox });
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // wx: never overwrite a file that appeared meanwhile. 0600: readable only by you.
    writeFileSync(file, `${name}=${key}\n`, { mode: 0o600, flag: "wx" });
    err(`Saved to ${shown}, readable only by you.`);
  } else if (file) {
    // Read the file directly, so a key exported in the shell cannot override it.
    key = parseEnv(readFileSync(file, "utf8"))[name];
    if (!key) throw new Error(`${shown} has no ${name}.`);
  } else {
    key = vars[name];
    if (!key) throw new Error(`Set ${name}, or pass --key-file${hasEnvs ? " or --env" : ""}.`);
  }
  return { key, file, expect, sandbox };
}

/** Asks a question at the terminal and returns the answer without showing it. */
export type Ask = (question: string) => Promise<string>;

/** Reads a hidden answer from the terminal: nothing is echoed, Ctrl+C cancels. */
const askHidden: Ask = (question) =>
  new Promise((done, failed) => {
    const { stdin, stderr } = process;
    let value = "";
    const finish = (error?: Error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write("\n");
      if (error) failed(error);
      else done(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\u0003" || ch === "\u0004") return finish(new Error("Cancelled."));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    stderr.write(question);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });

/** What the CLI reads and writes. Tests pass their own; the command uses the process. */
export type Io = {
  fetch?: typeof fetch;
  /** Asks for a hidden answer. The command asks only when it runs at a terminal. */
  ask?: Ask;
  /** Asks a yes-or-no question, answered in view. The command asks only when it runs at a terminal. */
  confirm?: (question: string) => Promise<boolean>;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  out?: (text: string) => void;
  err?: (text: string) => void;
};

/** How this run can ask for a key: the caller's way, or the terminal when there is one. */
const askOf = (io: Io): Ask | undefined => io.ask ?? (process.stdin.isTTY && process.stderr.isTTY ? askHidden : undefined);
const errOf = (io: Io) => io.err ?? console.error;

/** Asks a yes-or-no question at the terminal. Only y or yes counts; Enter means no. */
async function askYes(question: string): Promise<boolean> {
  const line = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await line.question(question)).trim());
  } finally {
    line.close();
  }
}

/** The site environment that goes with a setup environment: the same mode, or both sandboxes. */
function siteFor(config: Config, env: Environment | undefined): [string, Environment] | undefined {
  if (!env || env.site) return undefined;
  return Object.entries(config.environments ?? {}).find(([, e]) => e.site && Boolean(e.sandbox) === Boolean(env.sandbox) && (env.sandbox || e.mode === env.mode));
}

/** After both keys: what the server needs and where each value is, never the values themselves. */
function serverNeeds(config: Config, site: Environment, setup: Environment, dir: string): string {
  const file = site.keyFile ? resolvePath(site.keyFile, dir) : undefined;
  const saved = file && existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  const lines = ["Your server needs:", `  ${site.keyVar ?? "STRIPE_SECRET_KEY"}: the site key, in ${site.keyFile}`];
  for (const name of new Set((config.webhooks ?? []).map((hook) => hook.secretName ?? "STRIPE_WEBHOOK_SECRET"))) {
    const target = setup.webhookSecret;
    const later = !target ? "apply prints it once, when it creates the webhook" : "file" in target ? `apply adds it to ${target.file} when it creates the webhook` : "apply sends it to your command when it creates the webhook";
    lines.push(`  ${name}: ${saved[name] ? `in ${site.keyFile}` : later}`);
  }
  if (setup.mode === "live" && !setup.sandbox) lines.push(`When setup is done, delete the setup key in the Dashboard and ${setup.keyFile}.`);
  return lines.join("\n");
}

const confirmOf = (io: Io) => io.confirm ?? (process.stdin.isTTY && process.stderr.isTTY ? askYes : undefined);

/** A path under your home folder written with ~, as people type it. */
const tilde = (path: string) => (path.startsWith(homedir() + sep) ? `~/${path.slice(homedir().length + 1)}` : path);

/** Runs the CLI and returns its exit code. */
export async function main(args: string[], io: Io = {}): Promise<number> {
  try {
    return await run(args, io);
  } catch (err) {
    (io.err ?? console.error)(`stripe-preflight: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
}

async function run(args: string[], io: Io): Promise<number> {
  const out = io.out ?? console.log;
  const cwd = io.cwd ?? process.cwd();
  const vars = io.env ?? process.env;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      config: { type: "string" },
      env: { type: "string" },
      "key-file": { type: "string" },
      "key-var": { type: "string" },
      expect: { type: "string" },
      sandbox: { type: "boolean", default: false },
      "confirm-live": { type: "boolean", default: false },
      "replace-prices": { type: "boolean", default: false },
      only: { type: "string" },
      strict: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  if (values.help || values.version) {
    out(values.help ? HELP : version);
    return 0;
  }
  if (values.expect !== undefined && values.expect !== "test" && values.expect !== "live") {
    throw new Error("--expect takes test or live.");
  }
  if (values["key-var"] !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(values["key-var"])) {
    throw new Error("--key-var takes a variable name.");
  }

  const command = positionals[0] ?? "check";
  if (command === "init") return init(values, positionals, cwd, vars, io);
  if (command === "compare") return compareEnvs(values, positionals, cwd, vars, io);
  if (command === "keys") return keys(values, positionals, cwd, io);
  if (positionals.length > 1 || (command !== "check" && command !== "apply")) {
    throw new Error(`Unknown command "${positionals.join(" ")}". Use check, apply, init, compare or keys.`);
  }

  const { config, dir, file: configFile } = await loadConfig(values.config, cwd);
  const env = values.env === undefined ? undefined : pickEnv(config, values.env);
  const ask = askOf(io);
  // A setup environment whose site key file is missing: at a terminal the run asks for that key too, after the report.
  const site = values.json || values["key-file"] || !ask ? undefined : siteFor(config, env);
  const siteMissing = Boolean(site?.[1].keyFile && !existsSync(resolvePath(site[1].keyFile, dir)));
  const { key, expect, sandbox } = await keyFor({ flags: values, env, config, dir, cwd, vars, ask, err: errOf(io), hasEnvs: Boolean(config.environments) && !env, ...(siteMissing && { step: 1 as const }) });
  let storeSecret;
  if (command === "apply" && env?.webhookSecret) {
    const names = (config.webhooks ?? []).map((hook) => hook.secretName ?? "STRIPE_WEBHOOK_SECRET");
    if (new Set(names).size < names.length) {
      throw new Error("Each webhook needs its own secretName when an environment stores signing secrets.");
    }
    storeSecret = secretStore(env.webhookSecret, dir);
  }
  // Steps you confirmed by hand count per config and mode: live and test settings are kept apart, and a sandbox is its own account.
  const store = confirmedFile(vars);
  const scope = `${configFile} (${sandbox ? "sandbox" : checkKey(key, { expect, sandbox }).mode})`;
  const report = await preflight(config, {
    key,
    apply: command === "apply",
    confirmLive: values["confirm-live"],
    expect,
    sandbox,
    replacePrices: values["replace-prices"],
    only: values.only?.split(",").map((name) => name.trim()).filter(Boolean),
    strict: values.strict,
    storeSecret,
    // Only an environment says which key this is. Without one, a restricted key counts as the site key, as before.
    site: env ? Boolean(env.site) : undefined,
    confirmed: readConfirmed(store, scope),
    fetch: io.fetch,
  });
  out(values.json ? JSON.stringify(report, null, 2) : formatText(report));
  const confirm = values.json ? undefined : confirmOf(io);
  const open = report.results.flatMap((r) => (r.status === "todo" && r.confirm ? [r.confirm] : []));
  if (confirm && open.length) {
    const err = errOf(io);
    err(`\nStripe's API doesn't provide these, so the tool can't detect them. Record the ones you've checked?`);
    err(`Optional: y saves today's date on this machine as your record for ${CONFIRM_DAYS} days, Enter skips.`);
    const done: string[] = [];
    for (const { step, label } of open) if (await confirm(`  ${label} (y/N) `)) done.push(step);
    if (done.length) {
      saveConfirmed(store, scope, done, new Date().toISOString().slice(0, 10));
      err(`Recorded in ${tilde(store)}.`);
    }
  }
  if (site && siteMissing && env) {
    const [name, siteEnv] = site;
    const err = errOf(io);
    err("");
    const siteKey = await keyFor({ flags: { "key-var": values["key-var"] }, env: siteEnv, config, dir, cwd, vars, ask, err, step: 2 });
    if (!siteKey) {
      err(`Skipped. When you have the site key: stripe-preflight --env ${name} --only permissions`);
      return report.ok ? 0 : 1;
    }
    const siteReport = await preflight(config, { key: siteKey.key, expect: siteKey.expect, sandbox: siteKey.sandbox, only: ["permissions"], site: true, fetch: io.fetch });
    out(`\n${formatText(siteReport)}`);
    err(`\n${serverNeeds(config, siteEnv, env, dir)}`);
    return report.ok && siteReport.ok ? 0 : 1;
  }
  return report.ok ? 0 : 1;
}

type Values = Flags & { config?: string; env?: string; json?: boolean };

/** The default list of Dashboard steps, for a new config to trim. */
const DASHBOARD_STEPS = ["receipts", "refunds", "publicDetails", "branding", "team", "restrictedKey"] as const;

/** Writes a config from what the account has now. Changes nothing in Stripe. */
async function init(values: Values, positionals: string[], cwd: string, vars: NodeJS.ProcessEnv, io: Io): Promise<number> {
  if (positionals.length > 1) throw new Error("init takes no other arguments.");
  if (values.env !== undefined) throw new Error("init writes the config, so it has no environments yet. Pass --key-file.");
  const file = resolve(cwd, values.config ?? CONFIG_FILES[0]!);
  const existing = values.config ? (existsSync(file) ? file : undefined) : CONFIG_FILES.map((name) => resolve(cwd, name)).find((f) => existsSync(f));
  if (existing) throw new Error(`${relative(cwd, existing)} exists. init writes a new config; pass --config <file> to write it elsewhere.`);

  const { key, file: keyFile, expect, sandbox } = await keyFor({ flags: values, dir: cwd, cwd, vars, ask: askOf(io), err: errOf(io) });
  const info = checkKey(key, { expect, sandbox });
  const snap = await snapshot(createClient(key.trim(), { fetch: io.fetch }), info, sandbox);

  const config: Config = {};
  if (keyFile) {
    // The key file the run used becomes the first environment, so the next run needs only --env.
    // Inside the project it stays relative; elsewhere in your home folder it starts with ~.
    const inProject = relative(dirname(file), keyFile);
    const short = !inProject.startsWith("..") && !isAbsolute(inProject) ? inProject : tilde(keyFile);
    const env: Environment = sandbox ? { sandbox: true } : { mode: info.mode };
    env.keyFile = short;
    if (values["key-var"]) env.keyVar = values["key-var"];
    config.environments = { [sandbox ? "sandbox" : info.mode]: env };
  }
  Object.assign(config, snap.config, { dashboard: [...DASHBOARD_STEPS] });

  const mode = sandbox ? "sandbox" : `${info.mode} mode`;
  const json = JSON.stringify(config, null, 2);
  const text = file.endsWith(".json")
    ? `${json}\n`
    : [
        `// Read from ${snap.name} (${mode}) by stripe-preflight init on ${new Date().toISOString().slice(0, 10)}.`,
        "// Review it before you run apply: apply changes the account to match this file.",
        ...(snap.notes.length ? ["//", ...snap.notes.map((n) => `// ${n}`)] : []),
        `export default ${json.replace(/^(\s*)"([A-Za-z_$][\w$]*)":/gm, "$1$2:")};`,
        "",
      ].join("\n");
  writeFileSync(file, text);

  const count = (n: number | undefined, what: string) => (n ? `${n} ${what}${n === 1 ? "" : "s"}` : undefined);
  const parts = [
    count(config.webhooks?.length, "webhook"),
    count(config.paymentMethods?.length, "payment method"),
    count(config.catalog?.products.length, "product"),
    count(Object.keys(config.permissions ?? {}).length, "permission"),
  ].filter(Boolean);
  const lines = [`Wrote ${relative(cwd, file)} from ${snap.name} (${mode})${parts.length ? `: ${parts.join(", ")}` : ""}.`];
  if (snap.notes.length) lines.push("", ...snap.notes);
  lines.push("", `Review it, then run: stripe-preflight${config.environments ? ` --env ${Object.keys(config.environments)[0]}` : ""}`);
  (io.out ?? console.log)(values.json ? JSON.stringify({ file, config, notes: snap.notes }, null, 2) : lines.join("\n"));
  return 0;
}

/** Reads two environments and reports where they differ. Changes nothing in Stripe. */
async function compareEnvs(values: Values, positionals: string[], cwd: string, vars: NodeJS.ProcessEnv, io: Io): Promise<number> {
  const names = positionals.slice(1);
  if (names.length !== 2) throw new Error("compare takes two environment names, such as: stripe-preflight compare sandbox live");
  if (values.env !== undefined || values["key-file"] !== undefined) {
    throw new Error("compare reads each environment's own key file, so it takes no --env or --key-file.");
  }
  const { config, dir } = await loadConfig(values.config, cwd);
  // Keys one at a time, so two questions never share the terminal; then both accounts at once.
  const keys = [];
  for (const name of names) {
    keys.push({ name, ...(await keyFor({ flags: { "key-var": values["key-var"] }, env: pickEnv(config, name), config, dir, cwd, vars, ask: askOf(io), err: errOf(io) })) });
  }
  const sides = await Promise.all(
    keys.map(async ({ name, key, expect, sandbox }) => {
      const info = checkKey(key, { expect, sandbox });
      return { name, key: info, sandbox, snap: await snapshot(createClient(key.trim(), { fetch: io.fetch }), info, sandbox) };
    }),
  );
  const [a, b] = sides as [(typeof sides)[0], (typeof sides)[0]];
  const diffs = compare(a.snap.config, b.snap.config, [a.name, b.name], [a.snap.unreadable, b.snap.unreadable]);
  // An area a key cannot read is already a SKIP line, so its note would say it twice.
  const side = (s: typeof a): Side => ({ name: s.name, key: s.key, sandbox: s.sandbox, notes: s.snap.notes.filter((n) => !s.snap.unreadable.some((w) => n === `${w}: ${CANNOT_READ}`)) });
  (io.out ?? console.log)(
    values.json
      ? JSON.stringify({ version, sides: [side(a), side(b)], differences: diffs }, null, 2)
      : formatCompare(version, [side(a), side(b)], diffs),
  );
  return diffs.some((d) => d.status === "diff") ? 1 : 0;
}

/** Says which key to create for each environment, or the setup and site key when the config names none. Needs no key. */
async function keys(values: Values, positionals: string[], cwd: string, io: Io): Promise<number> {
  if (positionals.length > 1) throw new Error("keys takes no other arguments. Pick one environment with --env.");
  const { config, dir } = await loadConfig(values.config, cwd);
  const envs = values.env === undefined ? (config.environments ?? {}) : { [values.env]: pickEnv(config, values.env) };
  const indent = (lines: string[]) => lines.map((line) => `  ${line}`);
  const blocks = Object.entries(envs).map(([name, env]) => {
    const kind = env.sandbox ? "sandbox " : env.mode ? `${env.mode} ` : "";
    const what = env.site ? `the ${kind}site key, for your server` : `the ${kind}setup key, for check and apply`;
    const where = !env.keyFile ? "read from the shell" : `${env.keyFile} (${existsSync(resolvePath(env.keyFile, dir)) ? "saved" : "not created yet"})`;
    return [`${name}: ${what}, ${where}`, ...indent(keyGuide(config, env, env.mode, env.sandbox))].join("\n");
  });
  if (!blocks.length) {
    blocks.push(["The setup key, for check and apply:", ...indent(keyGuide(config, undefined))].join("\n"));
    if (config.permissions) blocks.push(["The site key, for your server:", ...indent(keyGuide(config, { site: true }))].join("\n"));
  }
  (io.out ?? console.log)([TWO_KEYS, ...blocks].join("\n\n"));
  return 0;
}
