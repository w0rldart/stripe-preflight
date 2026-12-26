// A subscription app with a monthly and a yearly plan. Its webhook keeps the app's records in sync,
// with a staging server on the sandbox and the real app on live.
export default {
  environments: {
    // Setup keys, for check and apply. Delete the live one when setup is done.
    sandbox: {
      sandbox: true,
      keyFile: "~/.config/stripe/app-test.env",
      // apply stores the staging endpoint's signing secret as a GitHub secret of the staging environment.
      webhookSecret: { command: "gh secret set STRIPE_WEBHOOK_SECRET --env staging" },
    },
    live: { mode: "live", keyFile: "~/.config/stripe/app-live.env", webhookSecret: { file: ".env.production.local" } },
    // The site key, the one the app's server uses: stripe-preflight --env app --only permissions
    app: { mode: "live", keyFile: "~/.config/stripe/app-restricted.env", site: true },
  },
  account: { country: "CH", businessName: "Example App", supportEmail: "support@app.example", url: "https://app.example" },
  webhooks: [
    {
      url: { test: "https://staging.app.example/api/stripe", live: "https://app.example/api/stripe" },
      events: [
        "checkout.session.completed",
        "customer.subscription.updated",
        "customer.subscription.deleted",
        "invoice.paid",
        "invoice.payment_failed",
      ],
      apiVersion: "2026-10-28.endive",
    },
  ],
  paymentMethods: ["card"],
  catalog: {
    products: [
      {
        key: "pro",
        name: "Example Pro",
        prices: [
          { name: "PRICE_PRO_MONTHLY", currency: "chf", unitAmount: 1900, interval: "month" },
          { name: "PRICE_PRO_YEARLY", currency: "chf", unitAmount: 19000, interval: "year" },
        ],
      },
    ],
  },
  permissions: {
    checkout_sessions: "write",
    customers: "write",
    subscriptions: "write",
    invoices: "read",
    products: "read",
    prices: "read",
  },
  deliveries: { days: 7 },
  dashboard: ["publicDetails", "receipts", "branding", "team", "restrictedKey"],
};
