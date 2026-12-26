import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main, type Io } from "../src/cli.ts";

const URL_ = "https://shop.example.com/api/stripe";
const EVENTS = ["checkout.session.completed"];

/** Answers like api.stripe.com for one shop: no webhook yet, account ready. */
const stripe = (async (input: string | URL | Request, init?: RequestInit) => {
  const key = `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`;
  const answers: Record<string, unknown> = {
    "GET /v1/account": {
      id: "acct_1",
      country: "ES",
      details_submitted: true,
      charges_enabled: true,
      payouts_enabled: true,
      business_profile: { name: "Example Shop" },
    },
    "GET /v1/webhook_endpoints": { data: [], has_more: false },
    "POST /v1/webhook_endpoints": { id: "we_new", secret: "whsec_new" },
  };
  const body = answers[key];
  return new Response(JSON.stringify(body ?? { error: { message: `no route for ${key}` } }), { status: body ? 200 : 404 });
}) as typeof fetch;

/** A folder with a config, and a CLI run inside it that records what it prints. */
function shop(config: object = { webhooks: [{ url: URL_, events: EVENTS }], deliveries: false }) {
  const cwd = mkdtempSync(join(tmpdir(), "spf-"));
  writeFileSync(join(cwd, "stripe-preflight.config.json"), JSON.stringify(config));
  const run = async (args: string[], io: Io = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(args, {
      cwd,
      env: {},
      fetch: stripe,
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      ...io,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  return { cwd, run };
}

test("prints help and version", async () => {
  const { run } = shop();
  assert.match((await run(["--help"])).out, /stripe-preflight apply/);
  assert.equal((await run(["-v"])).out, "0.1.0");
});

test("exits 2 with a plain message when it cannot start", async () => {
  const empty = mkdtempSync(join(tmpdir(), "spf-"));
  const { run, cwd } = shop();
  assert.match((await run([], { cwd: empty })).err, /No config found/);
  assert.match((await run(["--config", "missing.ts"])).err, /Config not found/);
  assert.match((await run(["deploy"])).err, /Unknown command "deploy"/);
  assert.match((await run(["--expect", "prod"])).err, /--expect takes test or live/);
  assert.match((await run(["--sandbox"], { env: { STRIPE_SECRET_KEY: "sk_live_x" } })).err, /A sandbox has test keys only/);

  const noKey = await run([]);
  assert.equal(noKey.code, 2);
  assert.match(noKey.err, /Set STRIPE_SECRET_KEY, or pass --key-file/);

  // The file wins over the shell, so this run is live and apply is refused.
  writeFileSync(join(cwd, ".dev.vars"), "STRIPE_SECRET_KEY=sk_live_abc\n");
  const live = await run(["apply", "--key-file", ".dev.vars"], { env: { STRIPE_SECRET_KEY: "sk_test_shell" } });
  assert.equal(live.code, 2);
  assert.match(live.err, /without --confirm-live/);
});

test("check reports a failure and exits 1", async () => {
  const { run } = shop();
  const res = await run([], { env: { STRIPE_SECRET_KEY: "sk_test_x" } });
  assert.equal(res.code, 1);
  assert.match(res.out, /^FAIL {3}webhook +https:\/\/shop\.example\.com\/api\/stripe: no endpoint$/m);
  assert.match(res.out, /^1 failed\.$/m);
});

test("apply creates the webhook and prints its secret once", async () => {
  const { run } = shop();
  const res = await run(["apply"], { env: { STRIPE_SECRET_KEY: "sk_test_x" } });
  assert.equal(res.code, 0);
  assert.match(res.out, /PASS {3}webhook +https:\/\/shop\.example\.com\/api\/stripe: created we_new/);
  assert.match(res.out, /Shown once\. Store it now:\n {2}Signing secret for https:\/\/shop\.example\.com\/api\/stripe: whsec_new/);
  assert.match(res.out, /All checks passed\.$/);
});

test("at a terminal, check offers to record the Dashboard steps Stripe's API doesn't provide", async () => {
  const { run, cwd } = shop({ dashboard: ["receipts", "refunds"], deliveries: false });
  const home = mkdtempSync(join(tmpdir(), "spf-home-"));
  const env = { STRIPE_SECRET_KEY: "sk_test_x", XDG_CONFIG_HOME: home };
  const asked: string[] = [];
  const confirm = async (question: string) => {
    asked.push(question);
    return question.includes("Successful payments");
  };
  const first = await run([], { env, confirm });
  assert.match(first.out, /^CHECK  dashboard  Customer emails: turn on Successful payments \(Stripe's API doesn't provide this\)$/m);
  assert.match(first.err, /Stripe's API doesn't provide these, so the tool can't detect them\. Record the ones you've checked\?\nOptional: y saves today's date on this machine as your record for 90 days, Enter skips\./);
  assert.deepEqual(asked, ["  Customer emails: turn on Successful payments (y/N) ", "  Customer emails: turn on Refunds (y/N) "]);
  const saved = JSON.parse(readFileSync(join(home, "stripe-preflight", "confirmed.json"), "utf8"));
  assert.deepEqual(Object.keys(saved[`${join(cwd, "stripe-preflight.config.json")} (test)`]), ["receipts"]);

  asked.length = 0;
  const second = await run([], { env, confirm });
  assert.match(second.out, /^PASS   dashboard  Customer emails: Successful payments on, confirmed by you on \d+ \w+ \d{4}\n {18}Stripe's API doesn't provide this: this is your record, not a check\.$/m);
  assert.deepEqual(asked, ["  Customer emails: turn on Refunds (y/N) "]);

  asked.length = 0;
  await run(["--json"], { env, confirm });
  assert.deepEqual(asked, [], "--json never asks");
});

test("--json prints the whole report", async () => {
  const { run } = shop();
  const res = await run(["apply", "--json"], { env: { STRIPE_SECRET_KEY: "sk_test_x" } });
  const report = JSON.parse(res.out);
  assert.equal(report.ok, true);
  assert.deepEqual(report.key, { type: "sk_test", mode: "test", restricted: false });
  assert.deepEqual(
    report.results.map((r: { area: string; status: string }) => `${r.area} ${r.status}`),
    ["account pass", "webhook pass"],
  );
  assert.equal(report.secrets[0].value, "whsec_new");
});

test("the installed command runs", () => {
  const bin = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
  const res = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), "0.1.0");
  // Node reads --env-file for itself even after the script name, which is why the flag is --key-file.
  const missing = spawnSync(process.execPath, [bin, "--key-file", "missing.env"], { encoding: "utf8", cwd: shop().cwd });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /^stripe-preflight: Key file not found: missing\.env/);
});

test("--env takes the key file and mode from the config, relative to the config's folder", async () => {
  const { cwd, run } = shop({
    environments: { live: { mode: "live", keyFile: "keys/live.env" }, local: { sandbox: true, keyFile: "keys/test.env", keyVar: "SK" } },
    webhooks: [{ url: URL_, events: EVENTS }],
    deliveries: false,
  });
  mkdirSync(join(cwd, "keys"));
  writeFileSync(join(cwd, "keys/live.env"), "STRIPE_SECRET_KEY=sk_test_wrong\n");
  writeFileSync(join(cwd, "keys/test.env"), "SK=sk_test_x\n");
  assert.match((await run(["--env", "live"])).err, /Expected a live key, but this is a sk_test key/);
  assert.match((await run(["--env", "staging"])).err, /No environment "staging"\. Known: live, local/);
  const local = await run(["--env", "local"]);
  assert.equal(local.code, 1);
  assert.match(local.out, /^stripe-preflight 0\.1\.0: sandbox, setup key \(sk_test\)$/m);
  // A flag still wins over the environment.
  assert.match((await run(["--env", "local", "--key-file", "missing.env"])).err, /Key file not found: missing\.env/);
});

test("apply stores a new signing secret in the environment's file and does not print it", async () => {
  const { cwd, run } = shop({
    environments: { local: { keyFile: ".dev.vars", webhookSecret: { file: ".dev.vars" } } },
    webhooks: [{ url: URL_, events: EVENTS }],
    deliveries: false,
  });
  writeFileSync(join(cwd, ".dev.vars"), "STRIPE_SECRET_KEY=sk_test_x\nSTRIPE_WEBHOOK_SECRET=whsec_old\nOTHER=1");
  const res = await run(["apply", "--env", "local"]);
  assert.equal(res.code, 0);
  assert.match(res.out, /created we_new, signing secret stored in \.dev\.vars as STRIPE_WEBHOOK_SECRET/);
  assert.doesNotMatch(res.out, /whsec_new/);
  assert.equal(readFileSync(join(cwd, ".dev.vars"), "utf8"), "STRIPE_SECRET_KEY=sk_test_x\nSTRIPE_WEBHOOK_SECRET=whsec_new\nOTHER=1");
});

test("apply pipes a new signing secret to the environment's command, and prints it if the command fails", async () => {
  const save = `node -e "process.stdin.pipe(require('fs').createWriteStream(process.env.STRIPE_PREFLIGHT_SECRET_NAME + '.txt'))"`;
  const config = (command: string) => ({
    environments: { live: { keyFile: "k.env", webhookSecret: { command } } },
    webhooks: [{ url: URL_, events: EVENTS, secretName: "HOOK" }],
    deliveries: false,
  });
  const ok = shop(config(save));
  writeFileSync(join(ok.cwd, "k.env"), "STRIPE_SECRET_KEY=sk_test_x\n");
  const stored = await ok.run(["apply", "--env", "live"]);
  assert.match(stored.out, /signing secret stored with node -e/);
  assert.equal(readFileSync(join(ok.cwd, "HOOK.txt"), "utf8"), "whsec_new");

  const bad = shop(config(`node -e "console.error('echo ' + process.env.STRIPE_PREFLIGHT_SECRET); process.exit(3)"`));
  writeFileSync(join(bad.cwd, "k.env"), "STRIPE_SECRET_KEY=sk_test_x\n");
  const failed = await bad.run(["apply", "--env", "live"]);
  assert.equal(failed.code, 0);
  assert.match(failed.out, /WARN {3}webhook +.*but the signing secret was not stored\n +node -e .* exited with 3: echo \[secret\]/);
  assert.match(failed.out, /Shown once\. Store it now:\n {2}Signing secret for .*: whsec_new/);
});

/** Two accounts behind one fake api.stripe.com, told apart by the key: a sandbox and a live account. */
const twoAccounts = (async (input: string | URL | Request, init?: RequestInit) => {
  const live = new Headers(init?.headers).get("authorization")!.includes("_live_");
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  const page = (data: unknown[]) => ({ data, has_more: false });
  const pm = (value: string) => ({ available: true, display_preference: { preference: value, value } });
  const answers: Record<string, unknown> = {
    "GET /v1/account": live
      ? { id: "acct_1", country: "ES", business_profile: { name: "Example Shop", support_email: "hola@shop.example" } }
      : { id: "acct_2", country: "ES", business_profile: { name: "Example Shop sandbox" } },
    "GET /v1/webhook_endpoints": page(
      live ? [{ id: "we_1", url: URL_, status: "enabled", enabled_events: EVENTS, api_version: "2026-10-28.endive" }] : [],
    ),
    "GET /v1/payment_method_configurations": page([
      { id: "pmc_1", is_default: true, name: "Default", card: pm("on"), apple_pay: pm("on"), bizum: pm(live ? "on" : "off") },
    ]),
    "GET /v1/products": page([
      { id: "prod_1", name: "Pro", description: null, metadata: { preflight_key: "pro" } },
      { id: "prod_2", name: "Old thing", metadata: {} },
    ]),
    "GET /v1/prices": page([
      { id: "price_1", currency: "eur", unit_amount: live ? 1900 : 1500, recurring: { interval: "month" }, lookup_key: null },
      { id: "price_tiered", currency: "eur", unit_amount: null, recurring: { interval: "month" }, lookup_key: null },
    ]),
  };
  const restricted = new Headers(init?.headers).get("authorization")!.includes("rk_");
  if (restricted && url.pathname === "/v1/account") {
    return new Response(JSON.stringify({ error: { message: "Having the 'rak_accounts_read' permission would allow this request to continue." } }), { status: 403 });
  }
  if (restricted && method === "POST") return new Response(JSON.stringify({ error: { message: "Received unknown parameter: preflight_probe" } }), { status: url.pathname === "/v1/refunds" ? 400 : 403 });
  const body = answers[`${method} ${url.pathname}`];
  return new Response(JSON.stringify(body ?? page([])), { status: 200 });
}) as typeof fetch;

test("init writes a config from the account, with the key file as its first environment", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "spf-"));
  writeFileSync(join(cwd, "live.env"), "STRIPE_SECRET_KEY=sk_live_x\n");
  const out: string[] = [];
  const io = { cwd, env: {}, fetch: twoAccounts, out: (t: string) => out.push(t), err: (t: string) => out.push(t) };
  assert.equal(await main(["init", "--key-file", "live.env"], io), 0);
  assert.match(out.join("\n"), /Wrote stripe-preflight\.config\.ts from Example Shop \(live mode\): 1 webhook, 3 payment methods, 1 product\./);
  assert.match(out.join("\n"), /catalog: left out 1 active product without preflight_key in metadata: Old thing \(prod_2\)/);
  assert.match(out.join("\n"), /catalog: left out 1 price without a fixed amount: price_tiered/);

  const text = readFileSync(join(cwd, "stripe-preflight.config.ts"), "utf8");
  assert.match(text, /^\/\/ Read from Example Shop \(live mode\) by stripe-preflight init on \d{4}-\d{2}-\d{2}\./);
  const config = (await import(pathToFileURL(join(cwd, "stripe-preflight.config.ts")).href)).default;
  assert.deepEqual(config.environments, { live: { mode: "live", keyFile: "live.env" } });
  assert.deepEqual(config.account, { country: "ES", businessName: "Example Shop", supportEmail: "hola@shop.example" });
  assert.deepEqual(config.webhooks, [{ url: URL_, events: EVENTS, apiVersion: "2026-10-28.endive" }]);
  assert.deepEqual(config.paymentMethods, ["card", "apple_pay", "bizum"]);
  assert.deepEqual(config.catalog.products, [
    { key: "pro", name: "Pro", prices: [{ name: "PRICE_PRO_EUR_MONTH", currency: "eur", unitAmount: 1900, interval: "month" }] },
  ]);

  // The written config passes its own check, and a second init refuses to overwrite it.
  out.length = 0;
  assert.equal(await main(["--env", "live", "--only", "webhooks,paymentMethods"], io), 0);
  assert.equal(await main(["init", "--key-file", "live.env"], io), 2);
  assert.match(out.join("\n"), /stripe-preflight\.config\.ts exists/);
});

test("init keeps a key file inside the project relative, and writes one elsewhere in the home folder with ~", async () => {
  const home = mkdtempSync(join(homedir(), ".spf-test-"));
  try {
    const project = join(home, "project");
    mkdirSync(project);
    writeFileSync(join(home, "live.env"), "STRIPE_SECRET_KEY=sk_live_x\n");
    const io = { cwd: project, env: {}, fetch: twoAccounts, out: () => {} };
    assert.equal(await main(["init", "--key-file", "../live.env", "--config", "a.json"], io), 0);
    const outside = JSON.parse(readFileSync(join(project, "a.json"), "utf8")).environments.live.keyFile;
    assert.equal(outside, `~/${relative(homedir(), join(home, "live.env"))}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("init with a restricted key records the permissions it has", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "spf-"));
  const out: string[] = [];
  const io = { cwd, env: { STRIPE_SECRET_KEY: "rk_test_x" }, fetch: twoAccounts, out: (t: string) => out.push(t) };
  assert.equal(await main(["init", "--sandbox", "--config", "spf.json"], io), 0);
  const config = JSON.parse(readFileSync(join(cwd, "spf.json"), "utf8"));
  assert.equal(config.environments, undefined);
  assert.equal(config.account, undefined);
  assert.equal(config.permissions.refunds, "write");
  assert.equal(config.permissions.products, "read");
  assert.match(out.join("\n"), /account: this key cannot read it/);
});

test("compare shows where two environments differ, and exits 1 when they do", async () => {
  const { cwd, run } = shop({ environments: { sandbox: { sandbox: true, keyFile: "t.env" }, live: { mode: "live", keyFile: "l.env" } } });
  writeFileSync(join(cwd, "t.env"), "STRIPE_SECRET_KEY=sk_test_x\n");
  writeFileSync(join(cwd, "l.env"), "STRIPE_SECRET_KEY=sk_live_x\n");
  const res = await run(["compare", "sandbox", "live"], { fetch: twoAccounts });
  assert.equal(res.code, 1);
  assert.equal(
    res.out,
    [
      "stripe-preflight 0.1.0: sandbox (sandbox, sk_test) against live (live mode, sk_live)",
      "",
      "SAME  account          country ES",
      `DIFF  webhook          only in live: ${URL_}`,
      "DIFF  payment methods  on only in live: bizum",
      "DIFF  catalog          pro",
      "                       prices only in sandbox: EUR 1500/month",
      "                       prices only in live: EUR 1900/month",
      "",
      "Notes:",
      "  sandbox: catalog: left out 1 price without a fixed amount: price_tiered",
      "  sandbox: catalog: left out 1 active product without preflight_key in metadata: Old thing (prod_2)",
      "  live: catalog: left out 1 price without a fixed amount: price_tiered",
      "  live: catalog: left out 1 active product without preflight_key in metadata: Old thing (prod_2)",
      "",
      "3 differences.",
    ].join("\n"),
  );
  assert.match((await run(["compare", "sandbox"], { fetch: twoAccounts })).err, /compare takes two environment names/);
  assert.equal((await run(["compare", "live", "live"], { fetch: twoAccounts })).code, 0);
});

test("a missing key file: at a terminal it asks for the key, checks it and saves it readable only by you", async () => {
  const config = { environments: { live: { mode: "live", keyFile: "keys/live.env" } }, webhooks: [{ url: URL_, events: EVENTS }], deliveries: false };
  const asked: string[] = [];
  const answer = (key: string) => async (question: string) => (asked.push(question), key);

  const wrong = shop(config);
  const refused = await wrong.run(["--env", "live"], { ask: answer("sk_test_x") });
  assert.equal(refused.code, 2);
  assert.match(refused.err, /Expected a live key, but this is a sk_test key/);
  assert.equal(existsSync(join(wrong.cwd, "keys/live.env")), false);
  assert.equal(asked[0], "Paste the live setup key (sk_live_... or rk_live_...), it won't show: ");
  // Before asking, it says which of the two keys this is, how to make it and where.
  assert.match(
    refused.err,
    /^The setup key: stripe-preflight uses it for check and apply, and your site never sees it\.\nkeys\/live\.env doesn't exist yet\. Make the setup key first:\n  In the Stripe Dashboard, live mode: https:\/\/dashboard\.stripe\.com\/apikeys\n  Click Create secret key, pick "Full access, except sensitive operations" and name it "stripe-preflight setup"\./,
  );
  assert.match(refused.err, /When setup is done, delete the key in the Dashboard/);

  const right = shop(config);
  const res = await right.run(["--env", "live", "--only", "webhooks"], { ask: answer("  sk_live_abc\n") });
  assert.match(res.err, /^Saved to keys\/live\.env, readable only by you\.$/m);
  assert.match(res.out, /^stripe-preflight 0\.1\.0: live mode, setup key \(sk_live\)$/m);
  assert.equal(readFileSync(join(right.cwd, "keys/live.env"), "utf8"), "STRIPE_SECRET_KEY=sk_live_abc\n");
  if (process.platform !== "win32") assert.equal(statSync(join(right.cwd, "keys/live.env")).mode & 0o777, 0o600);

  // The next run reads the file and asks nothing.
  asked.length = 0;
  await right.run(["--env", "live", "--only", "webhooks"], { ask: answer("never used") });
  assert.deepEqual(asked, []);

  // Not at a terminal (a script, CI): it stops and says how to fix it.
  const quiet = shop(config);
  assert.match((await quiet.run(["--env", "live"])).err, /Key file not found: keys\/live\.env\. Run this in a terminal to paste the key, or create the file with the line STRIPE_SECRET_KEY=\.\.\. stripe-preflight keys shows which key to create\./);
});

test("a setup run whose site key is missing asks for it after the report, and says what the server needs", async () => {
  const config = {
    environments: { live: { mode: "live", keyFile: "keys/live.env" }, site: { mode: "live", keyFile: "keys/site.env", site: true } },
    webhooks: [{ url: URL_, events: EVENTS }],
    deliveries: false,
  };
  const { run, cwd } = shop(config);
  mkdirSync(join(cwd, "keys"));
  writeFileSync(join(cwd, "keys/live.env"), "STRIPE_SECRET_KEY=sk_live_x\n");
  const asked: string[] = [];
  const res = await run(["--env", "live"], { ask: async (q) => (asked.push(q), "rk_live_site") });
  assert.deepEqual(asked, ["Paste the live site key (sk_live_... or rk_live_...), it won't show, Enter skips: "]);
  assert.match(res.err, /^Step 2 of 2, the site key: the one your server uses, with only the permissions it needs\.\nkeys\/site\.env doesn't exist yet\. Make the site key first:/m);
  assert.match(res.out, /\n\nstripe-preflight 0\.1\.0: live mode, site key \(rk_live\)\n/);
  assert.match(
    res.err,
    /Your server needs:\n  STRIPE_SECRET_KEY: the site key, in keys\/site\.env\n  STRIPE_WEBHOOK_SECRET: apply prints it once, when it creates the webhook\nWhen setup is done, delete the setup key in the Dashboard and keys\/live\.env\./,
  );
  assert.equal(readFileSync(join(cwd, "keys/site.env"), "utf8"), "STRIPE_SECRET_KEY=rk_live_site\n");

  // Once both keys exist, a setup run asks nothing. An empty answer skips the site key.
  asked.length = 0;
  await run(["--env", "live"], { ask: async (q) => (asked.push(q), "never used") });
  assert.deepEqual(asked, []);
  const fresh = shop(config);
  mkdirSync(join(fresh.cwd, "keys"));
  writeFileSync(join(fresh.cwd, "keys/live.env"), "STRIPE_SECRET_KEY=sk_live_x\n");
  const skipped = await fresh.run(["--env", "live"], { ask: async () => "" });
  assert.match(skipped.err, /Skipped\. When you have the site key: stripe-preflight --env site --only permissions/);
  assert.equal(existsSync(join(fresh.cwd, "keys/site.env")), false);
});

test("keys: says which key to create for each environment, with the site key's permissions", async () => {
  const config = {
    environments: {
      sandbox: { sandbox: true, keyFile: "keys/test.env" },
      live: { mode: "live", keyFile: "keys/live.env" },
      app: { mode: "live", keyFile: "keys/app.env", site: true },
    },
    permissions: { checkout_sessions: "write", refunds: "write", products: "read" },
    deliveries: false,
  };
  const { run, cwd } = shop(config);
  mkdirSync(join(cwd, "keys"));
  writeFileSync(join(cwd, "keys/test.env"), "STRIPE_SECRET_KEY=sk_test_x\n");
  const setup = 'Click Create secret key, pick "Full access, except sensitive operations" and name it "stripe-preflight setup".\n  It covers what check and apply need, and it cannot move money out.';
  const res = await run(["keys"], { fetch: undefined });
  assert.equal(res.code, 0);
  assert.equal(
    res.out,
    [
      "Each mode uses two keys. The setup key lets stripe-preflight check and set up the account; delete a live one when setup is done. The site key is the one your server uses, with only the permissions it needs. Stripe calls both secret keys.",
      "",
      "sandbox: the sandbox setup key, for check and apply, keys/test.env (saved)",
      "  Open the sandbox in the Stripe Dashboard, then Developers, API keys.",
      `  ${setup}`,
      "",
      "live: the live setup key, for check and apply, keys/live.env (not created yet)",
      "  In the Stripe Dashboard, live mode: https://dashboard.stripe.com/apikeys",
      `  ${setup}`,
      "  When setup is done, delete the key in the Dashboard. The next run asks for a new one.",
      "",
      "app: the live site key, for your server, keys/app.env (not created yet)",
      "  In the Stripe Dashboard, live mode: https://dashboard.stripe.com/apikeys",
      "  Click Create secret key (older accounts: Create restricted key), pick Custom permissions and set:",
      "    Checkout Sessions: Write",
      "    Charges and Refunds: Write",
      "    Products: Read",
      "  Leave everything else at None, and name it after your site.",
    ].join("\n"),
  );
  assert.match((await run(["keys", "--env", "app"])).out, /\n\napp: the live site key, for your server/);
  assert.match((await run(["keys", "--env", "nope"])).err, /No environment "nope"\. Known: sandbox, live, app/);

  // A key file missing at the terminal shows the same steps before asking.
  const asked: string[] = [];
  const res2 = await run(["--env", "app", "--only", "permissions"], { ask: async (q) => (asked.push(q), "nope") });
  assert.match(res2.err, /^The site key: the one your server uses, with only the permissions it needs\. check and apply use a separate setup key\.\nkeys\/app\.env doesn't exist yet\. Make the site key first:\n[\s\S]*    Checkout Sessions: Write\n    Charges and Refunds: Write\n    Products: Read/);

  // Without environments: both recipes.
  const bare = shop({ permissions: { refunds: "write" }, deliveries: false });
  const both = (await bare.run(["keys"])).out;
  assert.match(both, /^Each mode uses two keys\.[^\n]*\n\nThe setup key, for check and apply:\n  In the Stripe Dashboard: https:\/\/dashboard\.stripe\.com\/apikeys\n/);
  assert.match(both, /\n\nThe site key, for your server:\n[\s\S]*    Charges and Refunds: Write\n/);
});
