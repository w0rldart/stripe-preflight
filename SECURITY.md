# Security

stripe-preflight handles Stripe secret and restricted keys, so a security problem in it matters.

## Reporting a problem

Report it privately through this repository's Security tab, under "Report a vulnerability". Please don't open a public issue for it.

## What it does with your key

- It sends the key only to api.stripe.com, over HTTPS.
- It never prints or logs the key. Reports show only its type, such as `rk_live`.
- It stores a key only when you paste one because its key file is missing: input is hidden, the file is readable only by you, and an existing file is never overwritten.
- It has no runtime dependencies, so no third-party code runs next to your key.
- `check`, `init` and `compare` only read. `apply` with a live key needs `--confirm-live`, and never deletes anything.
- When an environment stores a new webhook signing secret through a command, that command is yours and runs with your environment, like any command you start.
