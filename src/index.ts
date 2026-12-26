import { readFileSync } from "node:fs";
import { catalog } from "./catalog.ts";
import {
  account,
  dashboard,
  deliveries,
  paymentMethods,
  permissions,
  webhooks,
  type Check,
  type Context,
  type Ids,
  type Result,
  type Secret,
} from "./checks.ts";
import { validate, type Config } from "./config.ts";
import { checkKey, type KeyInfo, type Mode } from "./key.ts";
import { NetworkError, StripeApiError, createClient, missingPermission } from "./stripe.ts";

export {
  defineConfig,
  type Access,
  type Config,
  type DashboardItem,
  type Environment,
  type PriceSpec,
  type ProductSpec,
  type WebhookSpec,
} from "./config.ts";
export type { Ids, Result, Secret, Status } from "./checks.ts";
export type { KeyInfo, Mode } from "./key.ts";
export { formatText } from "./format.ts";

export const version: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export type Options = {
  /** A secret (sk_) or restricted (rk_) key. Only its type is ever reported. */
  key: string;
  /** Create or update what the API allows. Without it nothing in Stripe changes. */
  apply?: boolean;
  /** Required with apply when the key is live. */
  confirmLive?: boolean;
  /** Stop unless the key is of this mode. */
  expect?: Mode;
  /** The key is from a Stripe sandbox: its public details are its own, so the account check compares only the country. */
  sandbox?: boolean;
  /** With apply: archive a price whose amount changed and create the new one. */
  replacePrices?: boolean;
  /** Run only these checks, by config field name, such as ["catalog"]. */
  only?: string[];
  /** Count warnings as failures. */
  strict?: boolean;
  /** Stores a new webhook's signing secret and says where it went. Without it, the report holds the secret. */
  storeSecret?: (secret: Secret) => Promise<string>;
  /**
   * true for the site key, the one your server uses; false for the setup key. Stripe's newer keys are all restricted,
   * so only the site key may pass the permissions check and the site-key step. Unknown when left out.
   */
  site?: boolean;
  /**
   * Dashboard steps you confirmed by hand, by step, as YYYY-MM-DD: a step from the dashboard list, or the label of
   * your own. A confirmation counts for 90 days. The CLI keeps them in ~/.config/stripe-preflight/confirmed.json.
   */
  confirmed?: Record<string, string>;
  fetch?: typeof fetch;
  now?: () => number;
};

export type Report = {
  version: string;
  key: KeyInfo;
  /** Which of the two keys this run used, when the options said. */
  role?: "setup" | "site";
  sandbox: boolean;
  applied: boolean;
  results: Result[];
  secrets: Secret[];
  ids: Ids;
  /** False when any result failed, or with strict, warned. */
  ok: boolean;
};

/** Each check: the config field that drives it, the area its results show, and the check. */
const CHECKS: [string, string, Check][] = [
  ["account", "account", account],
  ["webhooks", "webhook", webhooks],
  ["paymentMethods", "payment methods", paymentMethods],
  ["catalog", "catalog", catalog],
  ["permissions", "permissions", permissions],
  ["deliveries", "deliveries", deliveries],
  ["dashboard", "dashboard", dashboard],
];

export async function preflight(config: Config, options: Options): Promise<Report> {
  const checked = validate(config);
  const unknown = (options.only ?? []).filter((name) => !CHECKS.some(([field]) => field === name));
  if (unknown.length) {
    throw new Error(`Unknown check "${unknown.join(", ")}". Known: ${CHECKS.map(([field]) => field).join(", ")}`);
  }
  const key = checkKey(options.key, options);
  if (options.apply && key.mode === "live" && !options.confirmLive) {
    throw new Error("Refusing to change a live account without --confirm-live.");
  }
  const ctx: Context = {
    client: createClient(options.key.trim(), { fetch: options.fetch }),
    key,
    apply: Boolean(options.apply),
    sandbox: Boolean(options.sandbox),
    replacePrices: Boolean(options.replacePrices),
    now: options.now ?? Date.now,
    secrets: [],
    storeSecret: options.storeSecret,
    site: options.site,
    confirmed: options.confirmed ?? {},
    ids: { products: {}, prices: {}, webhooks: {} },
  };
  const results: Result[] = [];
  for (const [field, area, check] of CHECKS) {
    if (options.only && !options.only.includes(field)) continue;
    try {
      results.push(...(await check(checked, ctx)));
    } catch (err) {
      if (err instanceof NetworkError) throw err;
      if (err instanceof StripeApiError && err.status === 401) {
        throw new Error("Stripe rejected the key. Check that it is complete and has not been rolled.");
      }
      if (err instanceof StripeApiError && err.status === 403) {
        const rak = missingPermission(err.message);
        results.push({ area, status: "skip", message: `this key cannot check it${rak ? ` (needs ${rak})` : ""}` });
      } else {
        results.push({ area, status: "fail", message: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  return {
    version,
    key,
    ...(options.site !== undefined && { role: options.site ? ("site" as const) : ("setup" as const) }),
    sandbox: ctx.sandbox,
    applied: ctx.apply,
    results,
    secrets: ctx.secrets,
    ids: ctx.ids,
    ok: !results.some((r) => r.status === "fail" || (options.strict && r.status === "warn")),
  };
}
