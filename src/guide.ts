import type { Config, Environment } from "./config.ts";
import type { Mode } from "./key.ts";

/** Each resource as the Dashboard lists it when you pick a key's permissions. */
const LABELS: Record<string, string> = {
  charges: "Charges",
  checkout_sessions: "Checkout Sessions",
  coupons: "Coupons",
  customers: "Customers",
  events: "Events",
  invoices: "Invoices",
  payment_intents: "PaymentIntents",
  payment_method_configurations: "Payment Method Configurations",
  prices: "Prices",
  products: "Products",
  promotion_codes: "Promotion Codes",
  refunds: "Refunds",
  subscriptions: "Subscriptions",
  webhook_endpoints: "Webhook Endpoints",
};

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
      return [where, "Click Create secret key and pick Custom permissions, with only what the app calls.", "List them under permissions in the config, and the permissions check tests the key."];
    }
    return [
      where,
      "Click Create secret key (older accounts: Create restricted key), pick Custom permissions and set:",
      ...wanted.map(([resource, access]) => `  ${LABELS[resource] ?? resource}: ${access === "write" ? "Write" : "Read"}`),
      "Leave everything else at None, and name it after the app.",
    ];
  }
  const lines = [
    where,
    "Click Create secret key and pick Full access, except sensitive operations. It covers what check and apply need, and it cannot move money out.",
  ];
  if (mode === "live" && !sandbox) lines.push("When setup is done, delete the key in the Dashboard. The next run asks for a new one.");
  return lines;
}
