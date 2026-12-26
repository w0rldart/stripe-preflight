export type Mode = "test" | "live";

export type KeyInfo = {
  /** sk_test, sk_live, rk_test or rk_live. Never the key itself. */
  type: string;
  mode: Mode;
  restricted: boolean;
};

export function inspectKey(key: string): KeyInfo {
  const match = /^(sk|rk)_(test|live)_/.exec(key.trim());
  if (!match) {
    throw new Error(
      key.startsWith("pk_")
        ? "That is a publishable key. Use a secret key (sk_) or a restricted key (rk_)."
        : "The key does not look like a Stripe secret key (sk_) or restricted key (rk_).",
    );
  }
  return { type: `${match[1]}_${match[2]}`, mode: match[2] as Mode, restricted: match[1] === "rk" };
}

/** The key's type, or an error when it does not fit the run: another mode, or a live key for a sandbox. */
export function checkKey(key: string, run: { expect?: Mode; sandbox?: boolean }): KeyInfo {
  const info = inspectKey(key);
  if (run.expect && run.expect !== info.mode) throw new Error(`Expected a ${run.expect} key, but this is a ${info.type} key.`);
  if (run.sandbox && info.mode === "live") throw new Error(`A sandbox has test keys only, but this is a ${info.type} key.`);
  return info;
}
