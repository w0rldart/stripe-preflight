# stripe-preflight

[![CI](https://github.com/w0rldart/stripe-preflight/actions/workflows/ci.yml/badge.svg)](https://github.com/w0rldart/stripe-preflight/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/stripe-preflight)](https://www.npmjs.com/package/stripe-preflight)

Checks that a Stripe account is ready for your app, and sets up the parts Stripe's API allows.

Most Stripe setup happens by hand in the Dashboard, and small mistakes stay hidden until a real order goes wrong: a webhook missing one event, a restricted key without one permission, a payment method left off, a price that still has last year's amount. stripe-preflight compares the account with a short config file and reports each gap with the fix.

```
stripe-preflight 0.1.0: test mode, secret key

PASS   account          Example Shop, ES, ready for live payments
FAIL   webhook          https://shop.example.com/api/stripe: no endpoint
                        Run apply to create it.
FAIL   payment methods  off: bizum
                        Run apply, or see Settings, Payment methods: https://dashboard.stripe.com/test/settings/payment_methods
SKIP   permissions      a secret key has every permission
                        Run check with the site key to test what it can do.
PASS   deliveries       no failed deliveries in the last 3 days
CHECK  dashboard        Customer emails: turn on Refunds (Stripe's API doesn't provide this)
                        https://dashboard.stripe.com/settings/emails

2 failed, 1 skipped, 1 to check in the Dashboard.
```

It needs Node 22.18 or later. It has no dependencies, talks only to api.stripe.com, and never prints your key.

## Quick start

Put a secret key in a file outside your project, as the line `STRIPE_SECRET_KEY=sk_live_...`. Then:

```sh
npx stripe-preflight init --key-file ~/.config/stripe/live.env
npx stripe-preflight --env live
```

`init` reads the account and writes `stripe-preflight.config.ts`. Add what your app needs that the account lacks, such as a webhook event or a payment method, and `npx stripe-preflight apply --env live --confirm-live` sets it up. [examples](examples) has configs for a shop and a subscription app.

## What it checks

| Area | Check | `apply` |
| --- | --- | --- |
| account | Country, business name, support email and website. In live mode, that the account can take payments and receive payouts. With `--sandbox`, only the country. | Reports only |
| webhook | Each endpoint exists, is enabled, receives exactly your events and uses your API version. | Creates the endpoint, or fixes its events, description and metadata |
| payment methods | Each listed method is on, and Stripe has activated it. | Turns them on |
| catalog | Each product exists with its name, description and metadata, and has an active price for each amount. | Creates or updates products and prices |
| permissions | The site key, the one your server uses, has every permission it needs. | Reports only |
| deliveries | Events Stripe failed to deliver in the last few days. | Reports only |
| dashboard | Steps done in the Dashboard, each with a link. Branding passes when the account has a logo or icon and a colour, and names each image file so an old one shows. The site-key step passes when the run uses the site key. Stripe's API doesn't provide the rest, so they show as CHECK, and you can record that you checked them. | You check them |

## Use

```sh
npx stripe-preflight                      # check: reports, changes nothing
npx stripe-preflight apply                # also creates or fixes webhooks, payment methods, products and prices
npx stripe-preflight init                 # writes a config from what the account has now
npx stripe-preflight compare sandbox live # shows where two environments differ
npx stripe-preflight keys                 # shows which Stripe key to create for each environment
```

The key comes from `STRIPE_SECRET_KEY`. To read it from a file instead:

```sh
npx stripe-preflight --key-file .dev.vars
```

The file is read directly, so a key exported in your shell cannot take its place. If the file doesn't exist yet and you run this in a terminal, it says which key to create and where, asks for the key without showing it, checks that it is of the right mode, and saves the file so only you can read it. In a script or CI it stops instead.

Stripe's API doesn't provide the customer email settings, the team's two-step authentication or the terms of service URL, so no tool working from an API key can detect them. The report says so next to each and links to the Dashboard page. Recording them is optional: in a terminal, after the report, the run offers to record the ones you've checked. A record holds the date, for that config and mode, and stays on your machine in `~/.config/stripe-preflight/confirmed.json` (or under `$XDG_CONFIG_HOME`). For 90 days the report shows the step as confirmed by you on that date, marked as your record rather than a check. Enter skips, and `--json`, scripts and CI never ask.

| Option | |
| --- | --- |
| `--config <file>` | Config file. By default `stripe-preflight.config.ts`, `.mts`, `.mjs`, `.js` or `.json` in the current folder. With `init`, the file to write. |
| `--env <name>` | Use an environment from the config: its key file, mode and secret storage. See [Environments](#environments). |
| `--key-file <file>` | Read the key from this file. It isn't called `--env-file` because Node takes that flag for itself. |
| `--key-var <name>` | The variable that holds the key. Default `STRIPE_SECRET_KEY`. |
| `--expect <mode>` | `test` or `live`. Stops if the key is of the other mode. |
| `--sandbox` | The key is from a Stripe sandbox. A sandbox keeps its own public details, under a name like "Example Shop sandbox", so the account check compares only the country. |
| `--confirm-live` | Required for `apply` with a live key. |
| `--replace-prices` | With `apply`: archive a price whose amount changed and create the new one. |
| `--only <checks>` | Run only these, comma-separated: `account`, `webhooks`, `paymentMethods`, `catalog`, `permissions`, `deliveries`, `dashboard`. |
| `--strict` | Count warnings as failures. |
| `--json` | Print the report as JSON. |

Exit codes: `0` when every check passed, `1` when one failed, `2` when the run could not start. For `compare`, `1` means the two differ.

## Config

```ts
// stripe-preflight.config.ts
export default {
  account: { country: "ES", businessName: "Example Shop", supportEmail: "hello@example.com" },
  webhooks: [
    {
      url: "https://shop.example.com/api/stripe",
      events: ["checkout.session.completed", "checkout.session.async_payment_succeeded"],
      apiVersion: "2026-10-28.endive",
    },
  ],
  paymentMethods: ["card", "bizum", "apple_pay", "google_pay"],
  catalog: {
    products: [
      {
        key: "pro",
        name: "Example Pro",
        prices: [
          { name: "PRICE_PRO_MONTHLY", currency: "eur", unitAmount: 1900, interval: "month" },
          { name: "PRICE_PRO_ANNUAL", currency: "eur", unitAmount: 19000, interval: "year" },
        ],
      },
    ],
  },
  permissions: {
    checkout_sessions: "write",
    refunds: "write",
    products: "read",
  },
  dashboard: ["receipts", "refunds", "publicDetails", "branding", "team", "restrictedKey"],
};
```

Every field is optional.

- `environments` names the accounts and modes you run against. See [Environments](#environments).
- `webhooks[].url` takes one URL, or `{ test, live }` when the modes use different ones.
- `webhooks[].apiVersion` should match the version your Stripe library pins. Stripe sets it when the endpoint is created and cannot change it later, so `apply` never touches it. If it is wrong, delete the endpoint in the Dashboard and run `apply` again.
- `webhooks[].description` and `webhooks[].metadata` are optional. When set, a difference is a warning and `apply` updates it. A new endpoint also gets `stripe_preflight: "1"` in its metadata.
- `webhooks[].secretName` is the variable your app reads the endpoint's signing secret from. Default `STRIPE_WEBHOOK_SECRET`. It matters when an environment stores new secrets, and two endpoints then need different names.
- `paymentMethods` uses Stripe's API names, such as `card`, `bizum`, `apple_pay`, `google_pay`, `twint`, `ideal`.
- `catalog.products[].key` finds the product through a metadata field, `preflight_key` unless you set `catalog.keyField`. A price matches when currency, amount and interval match. Amounts are in the smallest unit, so `1900` is 19.00 EUR. Leave out `interval` for a one-time price. `name` is yours, such as the variable that will hold the price's ID; the report lists every ID under that name.
- `permissions` takes `read` or `write` for: `charges`, `checkout_sessions`, `coupons`, `customers`, `events`, `invoices`, `payment_intents`, `payment_method_configurations`, `prices`, `products`, `promotion_codes`, `refunds`, `subscriptions`, `webhook_endpoints`.
- `deliveries` is on by default over 3 days. Set `{ days: 7 }`, or `false` to turn it off.
- `dashboard` takes `receipts`, `refunds`, `publicDetails`, `branding`, `team`, `restrictedKey`, or your own `{ label, url }`. `publicDetails` names only what the account check does not cover, and always the terms of service URL, which Checkout needs before it can ask buyers to accept your terms.

For types in your editor, install the package and wrap the object in `defineConfig` from `stripe-preflight`.

## Environments

Each mode uses two keys, and Stripe calls both secret keys:

- The **setup key** lets stripe-preflight check and set up the account. It can create webhooks and change settings, so it stays on your machine, and you delete a live one when setup is done.
- The **site key** is the one your server uses. It has only the permissions your site calls, so a leak can do little.

Name them once in the config, and pick one with `--env`:

```ts
export default {
  environments: {
    sandbox: { sandbox: true, keyFile: "~/.config/stripe/shop-test.env" },
    live: { mode: "live", keyFile: "~/.config/stripe/shop-live.env", webhookSecret: { command: "npx wrangler secret put STRIPE_WEBHOOK_SECRET" } },
    site: { mode: "live", keyFile: "~/.config/stripe/shop-site.env", site: true },
  },
  // the rest of the config
};
```

```sh
npx stripe-preflight --env sandbox
npx stripe-preflight apply --env live --confirm-live
npx stripe-preflight --env site --only permissions
```

The first run with a setup environment asks for each missing key in order: the setup key, then, after the report, the site key of the same mode. It checks the site key's permissions and says what your server needs.

Each environment can set:

- `mode`: `test` or `live`. The run stops if the key is of the other mode, as with `--expect`.
- `sandbox`: `true` for a Stripe sandbox, as with `--sandbox`.
- `keyFile`: the file that holds the key. `~` is your home folder. A relative path starts at the config file.
- `keyVar`: the variable in that file. Default `STRIPE_SECRET_KEY`.
- `site`: `true` for the site key. When its key file is missing, and in `keys`, the tool lists the permissions from `permissions` to give it. Stripe's newer keys are all restricted, so only an environment with `site: true` can pass the permissions check and the site-key step; with the setup key they are skipped.
- `webhookSecret`: where `apply` stores the signing secret of a webhook it creates, instead of printing it. `{ file: ".dev.vars" }` sets the line `STRIPE_WEBHOOK_SECRET=...` in that file and keeps every other line. `{ command: "..." }` runs the command with the secret on its input, the way `wrangler secret put` and `gh secret set` read it. The secret and its name are also in `STRIPE_PREFLIGHT_SECRET` and `STRIPE_PREFLIGHT_SECRET_NAME`, for tools that take the value as an argument.

A flag on the command line wins over the environment. `apply` with a live key still needs `--confirm-live`.

If storing fails, the report says why and prints the secret, so it is never lost. A secret that was stored is not printed.

### Which key to create

`npx stripe-preflight keys` lists each environment, whether its key file exists, and which key to create in the Dashboard under Developers, API keys:

- The setup key: **Full access, except sensitive operations**, named "stripe-preflight setup". It reaches everything the checks and `apply` touch and cannot move money out. Delete a live one once setup is done; the next run asks for a new one.
- The site key, for an environment with `site: true`: **Custom permissions**, exactly the ones under `permissions` and everything else at None, named after your site. `--only permissions` then confirms it.

Both are made with **Create secret key**; older accounts show **Create restricted key** for the site key.

## Start from an existing account

```sh
npx stripe-preflight init --key-file ~/.config/stripe/shop-live.env
```

`init` reads the account and writes `stripe-preflight.config.ts`: the public details, every webhook endpoint with its events and API version, the payment methods that are on, the Dashboard steps, and the products that carry a `preflight_key` in their metadata, with their active prices. It lists the products and prices it left out, such as a tiered price, which has no fixed amount. With a restricted key, it also records the permissions the key has. The key file becomes the config's first environment.

It never overwrites a config. Pass `--config <file>` to write somewhere else, or a `.json` name for JSON. It changes nothing in Stripe. Review the file before you run `apply`, since `apply` changes the account to match it.

## Compare two environments

```sh
npx stripe-preflight compare sandbox live
```

```
stripe-preflight 0.1.0: sandbox (sandbox, sk_test) against live (live mode, sk_live)

SAME  account          country ES
DIFF  webhook          only in live: https://shop.example.com/api/stripe
DIFF  payment methods  on only in live: bizum
SAME  catalog          pro, EUR 1900/month

2 differences.
```

`compare` reads both accounts the way `init` does and lists where they differ: webhook events and API versions, payment methods, products and prices, and, when both sides use a restricted key, permissions. With an environment for each restricted key, such as `sandbox-app` and `app`, it confirms the live key got the same permissions as the sandbox one. Public details count only when neither side is a sandbox. One endpoint on each side at different URLs, such as a tunnel and the live site, is compared as a pair. It changes nothing in Stripe. An area either key cannot read shows as SKIP, since a site key usually sees only its own permissions.

## In CI

The repository is also a GitHub Action. It runs `check` only, since `apply` would print new secrets into the job log.

```yaml
- uses: actions/checkout@v7
- uses: w0rldart/stripe-preflight@v0.1.0
  with:
    key: ${{ secrets.STRIPE_PREFLIGHT_KEY }}
    args: --expect live --only webhooks,paymentMethods,catalog,deliveries
```

Give it a restricted key that can only read, and leave out the permissions check, which tests the site key. Key files don't exist on a CI runner, so pass `--expect` or `--sandbox` rather than `--env`. Pin a version tag. [examples/github-workflow.yml](examples/github-workflow.yml) is a complete workflow that also runs every Monday.

## Prices

A Stripe price cannot change its amount. When the config has a new amount, `check` shows the old price and the expected one. `apply` leaves it alone unless you add `--replace-prices`: then it archives the old price and creates the new one. Subscriptions already on the old price keep it. A price that another entry in the config uses is never archived.

## Two keys

Run `apply` with the setup key. It can read and change everything this tool touches, so keep it on your machine; your server never needs it.

Then run `check` with the site key. That run tests its permissions and skips the areas it cannot read, such as the account, which the setup key covers.

## Safety

- `check` changes nothing.
- `apply` with a live key needs `--confirm-live`.
- `--expect live` stops a run that was handed a test key by mistake, and the other way round.
- The key is never printed. Reports show only its type, such as `rk_live`.
- `apply` never deletes anything.
- A new webhook's signing secret is printed once, because Stripe shows it only when the endpoint is created. Store it straight away, or let an environment store it for you.
- A printed secret is part of the output, `--json` included. Don't run `apply` where the output ends up in logs, such as CI.
- `init` and `compare` only read.
- Each request times out after 30 seconds. Network errors, 429 and 5xx answers are retried twice, and a retried change carries the same idempotency key, so it can't happen twice.

## How permissions are checked

A read probe lists one item. A write probe sends a create request with a parameter Stripe does not know, so Stripe rejects it and nothing is created. A `400` means the key got past the permission check; a `403` means the permission is missing, and Stripe's message names it, for example `rak_event_read`.

This relies on Stripe checking permissions before parameters. The real-Stripe test below confirms it on your own account.

## From code

```ts
import { preflight, formatText } from "stripe-preflight";

const report = await preflight(config, { key: process.env.STRIPE_SECRET_KEY! });
console.log(formatText(report));
```

`report.ok` is false when any check failed. `report.results` holds one entry per check with `area`, `status`, `message`, and optional `details` and `fix`. `report.ids` has the IDs found or created: `products` by key, `prices` by name, `webhooks` by URL.

The options match the CLI flags: `apply`, `confirmLive`, `expect`, `sandbox`, `replacePrices`, `only` and `strict`. `storeSecret` takes a function that stores a new webhook signing secret and returns where it went; without it, the secret is in `report.secrets`. `confirmed` takes the Dashboard steps you have confirmed, such as `{ refunds: "2026-12-26" }`: each passes for 90 days. A step still to check carries `confirm` in its result.

## How it compares

- **The Stripe CLI** runs things for you: it forwards webhooks to your machine, triggers test events, tails logs and makes raw API calls. It has no list of what your app needs to check against. The two work well together.
- **Stripe's Terraform provider** manages products, prices and other Stripe resources as infrastructure as code, with Terraform and its state. Choose it if you already run Terraform. stripe-preflight needs no state, and also tests things that are not resources, such as your app key's permissions, failed deliveries and whether the account can take payments.
- **Alchemy** manages Stripe products, prices and webhooks as code inside its own infrastructure-as-code tool (`@alchemy.run/stripe`). The same trade applies.

## What it does not do

Stripe's API doesn't provide customer email settings, team access or the terms of service URL, and can't create API keys. The report lists those steps with links, and keeps your optional record of when you checked them.

## Tests

```sh
npm test
```

CI runs them on every push. The tests use recorded Stripe answers. To also run against a real test account, set `STRIPE_TEST_KEY` to a test-mode secret key, and `STRIPE_TEST_LIMITED_KEY` to a test-mode restricted key that has Products: Read and nothing else. Those runs only read.

## License

MIT
