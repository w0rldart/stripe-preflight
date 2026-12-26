import type { Config, Environment } from "./config.ts";
import type { Mode } from "./key.ts";

/** Each resource as the Dashboard lists it when you pick a key's permissions. Charges and refunds share one. */
const LABELS: Record<string, string> = {
  charges: "Charges and Refunds",
  checkout_sessions: "Checkout Sessions",
  coupons: "Coupons",
  customers: "Customers",
  events: "Events",
  invoices: "Invoices",
  payment_intents: "Payment Intents",
  payment_method_configurations: "Payment Method Configurations",
  prices: "Prices",
  products: "Products",
  promotion_codes: "Promotion Codes",
  refunds: "Charges and Refunds",
  subscriptions: "Subscriptions",
  webhook_endpoints: "Webhook Endpoints",
};

/** Said once wherever both keys come up, so nobody has to work out why there are two. */
export const TWO_KEYS =
  "Each mode uses two keys. The setup key lets stripe-preflight check and set up the account; delete a live one when setup is done. The site key is the one your server uses, with only the permissions it needs. Stripe calls both secret keys.";

/** One line per Dashboard permission. Where two resources share one, Write wins over Read. */
function dashboardLines(wanted: [string, string][]): string[] {
  const byLabel = new Map<string, string>();
  for (const [resource, access] of wanted) {
    const label = LABELS[resource] ?? resource;
    if (byLabel.get(label) !== "write") byLabel.set(label, access);
  }
  return [...byLabel].map(([label, access]) => `  ${label}: ${access === "write" ? "Write" : "Read"}`);
}

/** Where to make a key and which kind, as lines to print before asking for it or with the keys command. */
export function keyGuide(config: Config, env: Environment | undefined, mode?: Mode, sandbox = false): string[] {
  const where = sandbox
    ? "Open the sandbox in the Stripe Dashboard, then Developers, API keys."
    : mode === "test"
      ? "In the Stripe Dashboard, test mode: https://dashboard.stripe.com/test/apikeys"
      : mode === "live"
        ? "In the Stripe Dashboard, live mode: https://dashboard.stripe.com/apikeys"
        : "In the Stripe Dashboard: https://dashboard.stripe.com/apikeys";
  if (env?.site) {
    const wanted = Object.entries(config.permissions ?? {});
    if (!wanted.length) {
      return [where, "Click Create secret key and pick Custom permissions, with only what your site calls.", "List them under permissions in the config, and the permissions check tests the key."];
    }
    return [
      where,
      "Click Create secret key (older accounts: Create restricted key), pick Custom permissions and set:",
      ...dashboardLines(wanted),
      "Leave everything else at None, and name it after your site.",
    ];
  }
  const lines = [
    where,
    'Click Create secret key, pick "Full access, except sensitive operations" and name it "stripe-preflight setup".',
    "It covers what check and apply need, and it cannot move money out.",
  ];
  if (mode === "live" && !sandbox) lines.push("When setup is done, delete the key in the Dashboard. The next run asks for a new one.");
  return lines;
}
