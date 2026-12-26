// Reads an account into the shape of a config: init writes it, compare holds two side by side.
import { probe } from "./checks.ts";
import { RESOURCES, type Access, type Config, type PriceSpec, type ProductSpec, type WebhookSpec } from "./config.ts";
import type { KeyInfo } from "./key.ts";
import { StripeApiError, type Client } from "./stripe.ts";

export type Snapshot = {
  /** The account's name, or its ID when it has none. */
  name: string;
  config: Config;
  /** What could not be read, or was left out, one line each. */
  notes: string[];
  /** The areas this key may not read, such as "webhooks". compare skips them rather than call them different. */
  unreadable: string[];
};

const KEY_FIELD = "preflight_key";
export const CANNOT_READ = "this key cannot read it";

/** Reads, or returns undefined with a note when this key may not read it. */
async function readable<T>(what: string, notes: string[], read: () => Promise<T>, unreadable?: string[]): Promise<T | undefined> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof StripeApiError && err.status === 403) {
      notes.push(`${what}: ${CANNOT_READ}`);
      unreadable?.push(what);
      return undefined;
    }
    throw err;
  }
}

/** Leaves out empty fields, so the config holds only what the account has. */
function compact<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== "")) as T;
}

export async function snapshot(client: Client, key: KeyInfo, sandbox: boolean): Promise<Snapshot> {
  const notes: string[] = [];
  const unreadable: string[] = [];
  const config: Config = {};

  const account = await readable("account", notes, () => client.get("/v1/account"), unreadable);
  if (account) {
    const profile = account.business_profile ?? {};
    // A sandbox keeps its own public details, so only its country says anything about the live account.
    config.account = compact(
      sandbox
        ? { country: account.country }
        : { country: account.country, businessName: profile.name, supportEmail: profile.support_email, url: profile.url },
    );
  }

  const endpoints = await readable("webhooks", notes, () => client.list("/v1/webhook_endpoints"), unreadable);
  if (endpoints?.length) {
    config.webhooks = endpoints.map((e): WebhookSpec =>
      compact({ url: e.url, events: e.enabled_events ?? [], apiVersion: e.api_version, description: e.description }),
    );
    const disabled = endpoints.filter((e) => e.status !== "enabled").map((e) => e.url);
    if (disabled.length) notes.push(`webhooks: disabled in Stripe, ${disabled.join(", ")}`);
  }

  const configs = await readable("payment methods", notes, () => client.list("/v1/payment_method_configurations"), unreadable);
  const pmc = configs?.find((c) => c.is_default);
  if (pmc) {
    // Each payment method is an object with a display preference; the other fields are not.
    config.paymentMethods = Object.keys(pmc).filter((m) => pmc[m]?.display_preference?.value === "on");
  }

  const products = await readable("catalog", notes, () => client.list("/v1/products", { active: true }), unreadable);
  if (products) {
    const keyed = products.filter((p) => p.metadata?.[KEY_FIELD]);
    const others = products.filter((p) => !p.metadata?.[KEY_FIELD]);
    if (keyed.length) {
      const taken = new Set<string>();
      const specs: ProductSpec[] = [];
      const unfixed: string[] = [];
      for (const p of keyed) {
        const all = await client.list("/v1/prices", { product: p.id, active: true });
        // A tiered or customer-chosen price has no fixed amount, which a config cannot hold.
        const prices = all.filter((x) => Number.isInteger(x.unit_amount));
        unfixed.push(...all.filter((x) => !prices.includes(x)).map((x) => x.id));
        if (!prices.length) continue;
        specs.push(
          compact({
            key: p.metadata[KEY_FIELD],
            name: p.name,
            description: p.description,
            prices: prices.map((x): PriceSpec => compact({ name: priceName(p.metadata[KEY_FIELD], x, taken), currency: x.currency, unitAmount: x.unit_amount, interval: x.recurring?.interval })),
          }),
        );
      }
      if (specs.length) config.catalog = { products: specs };
      if (unfixed.length) notes.push(`catalog: left out ${unfixed.length} price${unfixed.length === 1 ? "" : "s"} without a fixed amount: ${unfixed.join(", ")}`);
    }
    if (others.length) {
      const shown = others.slice(0, 10).map((p) => `${p.name} (${p.id})`);
      notes.push(
        `catalog: left out ${others.length} active product${others.length === 1 ? "" : "s"} without ${KEY_FIELD} in metadata: ${shown.join(", ")}${others.length > 10 ? ", ..." : ""}`,
      );
    }
  }

  if (key.restricted) config.permissions = await permissionsOf(client, notes);

  return { name: account?.business_profile?.name || account?.settings?.dashboard?.display_name || account?.id || "this account", config, notes, unreadable };
}

/** The price's lookup key, or one made from the product key, currency and interval, unique in the catalog. */
function priceName(productKey: string, price: any, taken: Set<string>): string {
  const base = (price.lookup_key || `PRICE_${productKey}_${price.currency}${price.recurring ? `_${price.recurring.interval}` : ""}`)
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_");
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
  taken.add(name);
  return name;
}

/** What a restricted key may do, by the same probes the permissions check uses. */
async function permissionsOf(client: Client, notes: string[]): Promise<Record<string, Access>> {
  const found: Record<string, Access> = {};
  const unsure: string[] = [];
  for (const resource of Object.keys(RESOURCES)) {
    const write = resource === "events" ? 403 : (await probe(client, resource, "write")).status;
    const read = write === 403 ? (await probe(client, resource, "read")).status : undefined;
    if (write === 429 || write >= 500 || read === 429 || (read ?? 0) >= 500) unsure.push(resource);
    else if (write !== 403) found[resource] = "write";
    else if (read! < 300) found[resource] = "read";
  }
  if (unsure.length) notes.push(`permissions: Stripe did not answer for ${unsure.join(", ")}; run it again`);
  return found;
}

export type Difference = { area: string; status: "same" | "diff" | "skip"; message: string; details?: string[] };

const list = (items: string[]) => items.join(", ") || "none";

/**
 * Where two snapshots differ, area by area. Public details count only when neither side is a sandbox.
 * An area either key may not read is skipped: a site key sees no webhooks, which says nothing about the account.
 */
export function compare(a: Config, b: Config, names: [string, string], unreadable: [string[], string[]] = [[], []]): Difference[] {
  const [an, bn] = names;
  const out: Difference[] = [];
  const blind = (what: string, area: string) => {
    const who = names.filter((_, i) => unreadable[i]?.includes(what));
    if (who.length) out.push({ area, status: "skip", message: `${who.join(" and ")}: ${CANNOT_READ}` });
    return who.length > 0;
  };
  const only = (what: string, inA: string[], inB: string[]) =>
    strings([inA.length > 0 && `${what} only in ${an}: ${inA.join(", ")}`, inB.length > 0 && `${what} only in ${bn}: ${inB.join(", ")}`]);

  if (!blind("account", "account") && a.account && b.account) {
    const fields = ["country", "businessName", "supportEmail", "url"] as const;
    const wrong = fields
      .filter((f) => f in a.account! && f in b.account! && a.account![f] !== b.account![f])
      .map((f) => `${f}: "${a.account![f]}" in ${an}, "${b.account![f]}" in ${bn}`);
    out.push(wrong.length ? { area: "account", status: "diff", message: wrong.join("; ") } : { area: "account", status: "same", message: `country ${a.account.country}` });
  }

  const ha = a.webhooks ?? [];
  const hb = b.webhooks ?? [];
  if (!blind("webhooks", "webhook") && (ha.length || hb.length)) {
    const url = (h: WebhookSpec) => String(h.url); // A snapshot holds one URL per endpoint.
    const pairs: [WebhookSpec, WebhookSpec][] = ha.flatMap((h) => hb.filter((g) => url(g) === url(h)).map((g) => [h, g] as [WebhookSpec, WebhookSpec]));
    let loneA = ha.filter((h) => !pairs.some(([x]) => x === h));
    let loneB = hb.filter((g) => !pairs.some(([, y]) => y === g));
    // One endpoint on each side at different URLs, such as a tunnel and the live site: compare them anyway.
    if (loneA.length === 1 && loneB.length === 1) {
      pairs.push([loneA[0]!, loneB[0]!]);
      loneA = loneB = [];
    }
    for (const [h, g] of pairs) {
      const label = url(h) === url(g) ? url(h) : `${url(h)} and ${url(g)}`;
      const problems = [
        ...only("events", h.events.filter((e) => !g.events.includes(e)), g.events.filter((e) => !h.events.includes(e))),
        ...strings([h.apiVersion !== g.apiVersion && `API version ${h.apiVersion ?? "account default"} in ${an}, ${g.apiVersion ?? "account default"} in ${bn}`]),
      ];
      out.push(problems.length ? { area: "webhook", status: "diff", message: label, details: problems } : { area: "webhook", status: "same", message: `${label}, ${h.events.length} events` });
    }
    for (const h of loneA) out.push({ area: "webhook", status: "diff", message: `only in ${an}: ${url(h)}` });
    for (const g of loneB) out.push({ area: "webhook", status: "diff", message: `only in ${bn}: ${url(g)}` });
  }

  if (!blind("payment methods", "payment methods") && (a.paymentMethods || b.paymentMethods)) {
    const pa = a.paymentMethods ?? [];
    const pb = b.paymentMethods ?? [];
    const problems = only("on", pa.filter((m) => !pb.includes(m)), pb.filter((m) => !pa.includes(m)));
    out.push(problems.length ? { area: "payment methods", status: "diff", message: problems.join("; ") } : { area: "payment methods", status: "same", message: `${list(pa)} on` });
  }

  const ca = a.catalog?.products ?? [];
  const cb = b.catalog?.products ?? [];
  if (!blind("catalog", "catalog") && (ca.length || cb.length)) {
    const price = (p: PriceSpec) => `${p.currency.toUpperCase()} ${p.unitAmount}${p.interval ? `/${p.interval}` : ""}`;
    for (const p of ca) {
      const q = cb.find((x) => x.key === p.key);
      if (!q) {
        out.push({ area: "catalog", status: "diff", message: `only in ${an}: ${p.key}` });
        continue;
      }
      const pricesA = p.prices.map(price);
      const pricesB = q.prices.map(price);
      const problems = [
        ...strings([p.name !== q.name && `name "${p.name}" in ${an}, "${q.name}" in ${bn}`]),
        ...only("prices", pricesA.filter((x) => !pricesB.includes(x)), pricesB.filter((x) => !pricesA.includes(x))),
      ];
      out.push(problems.length ? { area: "catalog", status: "diff", message: p.key, details: problems } : { area: "catalog", status: "same", message: `${p.key}, ${pricesA.join(", ")}` });
    }
    for (const q of cb.filter((x) => !ca.some((p) => p.key === x.key))) out.push({ area: "catalog", status: "diff", message: `only in ${bn}: ${q.key}` });
  }

  if (a.permissions && b.permissions) {
    const pa = a.permissions;
    const pb = b.permissions;
    const show = (perms: Record<string, Access>, keys: string[]) => keys.map((r) => `${r} ${perms[r]}`);
    const both = Object.keys(pa).filter((r) => r in pb);
    // One line per resource: what only one side has, and the same resource at a different level.
    const problems = [
      ...only("permissions", show(pa, Object.keys(pa).filter((r) => !(r in pb))), show(pb, Object.keys(pb).filter((r) => !(r in pa)))),
      ...both.filter((r) => pa[r] !== pb[r]).map((r) => `${r}: ${pa[r]} in ${an}, ${pb[r]} in ${bn}`),
    ];
    out.push(problems.length ? { area: "permissions", status: "diff", message: problems.join("; ") } : { area: "permissions", status: "same", message: list(show(pa, Object.keys(pa))) });
  } else if (a.permissions || b.permissions) {
    out.push({ area: "permissions", status: "skip", message: "compared only when both sides use a restricted key" });
  }
  return out;
}

const strings = (items: unknown[]): string[] => items.filter((x): x is string => typeof x === "string");
