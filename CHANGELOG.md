# Changelog

## 0.1.0

First release.

- `check` and `apply`: account details and readiness, webhooks, payment methods, products and prices, restricted-key permissions, failed deliveries, and Dashboard steps.
- Environments, picked with `--env`, and storage of a new webhook's signing secret in a file or through a command.
- A missing key file is created at the terminal: it says which key to create, then asks for it without showing it.
- Two keys per mode: the setup key, for check and apply, and the site key, for your server, marked `site: true` with its permissions from the config. `keys` says how to make each. The first run asks for both in order, checks the site key and says what the server needs. Only the site key can pass the permissions check and the site-key step.
- `init` writes a config from an existing account. `compare` shows where two environments differ.
- Dashboard settings Stripe's API doesn't provide show as CHECK and say so. At a terminal you can record that you checked them; the record keeps the date in `~/.config/stripe-preflight/confirmed.json` and shows for 90 days. Branding names its image files.
- A GitHub Action that runs `check` in CI.
