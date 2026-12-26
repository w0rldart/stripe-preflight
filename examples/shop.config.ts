// A shop that takes one-off payments through Stripe Checkout and runs on Cloudflare Workers.
// Prices live in the shop's own code, so there is no catalog here.
export default {
  environments: {
    // Setup keys, for check and apply. Delete the live one when setup is done.
    sandbox: { sandbox: true, keyFile: "~/.config/stripe/shop-test.env" },
    live: {
      mode: "live",
      keyFile: "~/.config/stripe/shop-live.env",
      // apply sends a new webhook's signing secret straight to the Worker.
      webhookSecret: { command: "npx wrangler secret put STRIPE_WEBHOOK_SECRET" },
    },
    // The site key, the one the Worker uses: stripe-preflight --env site --only permissions
    site: { mode: "live", keyFile: "~/.config/stripe/shop-site.env", site: true },
  },
  account: { country: "ES", businessName: "Example Shop", supportEmail: "hello@shop.example" },
  webhooks: [
    {
      url: "https://shop.example/api/stripe",
      events: ["checkout.session.completed", "checkout.session.async_payment_succeeded"],
      apiVersion: "2026-10-28.endive",
    },
  ],
  paymentMethods: ["card", "apple_pay", "google_pay"],
  permissions: {
    checkout_sessions: "write",
    refunds: "write",
    payment_intents: "read",
  },
  dashboard: ["publicDetails", "receipts", "refunds", "branding", "team", "restrictedKey"],
};
