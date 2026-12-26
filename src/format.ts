import type { Status } from "./checks.ts";
import type { Report } from "./index.ts";
import type { KeyInfo } from "./key.ts";
import type { Difference } from "./snapshot.ts";

/** todo prints as CHECK: a step for you to check by hand, which may well be done already. */
const LABEL: Record<Status, string> = { pass: "PASS ", fail: "FAIL ", warn: "WARN ", skip: "SKIP ", todo: "CHECK" };

/** The report as plain text for a terminal. */
export function formatText(report: Report): string {
  const { key } = report;
  const lines = [
    `stripe-preflight ${report.version}: ${report.sandbox ? "sandbox" : `${key.mode} mode`}, ${report.role ? `${report.role} key (${key.type})` : `${key.restricted ? "restricted" : "secret"} key`}${report.applied ? ", applying" : ""}`,
    "",
  ];
  const width = Math.max(8, ...report.results.map((r) => r.area.length)) + 2;
  const indent = " ".repeat(7 + width);
  for (const r of report.results) {
    lines.push(`${LABEL[r.status]}  ${r.area.padEnd(width)}${r.message}`);
    for (const detail of r.details ?? []) lines.push(indent + detail);
    for (const line of r.fix?.split("\n") ?? []) lines.push(indent + line);
  }
  const prices = Object.entries(report.ids.prices);
  if (prices.length) {
    lines.push("", "Price IDs:");
    for (const [name, id] of prices) lines.push(`  ${name}=${id}`);
  }
  if (report.secrets.length) {
    lines.push("", "Shown once. Store it now:");
    for (const s of report.secrets) lines.push(`  ${s.label}: ${s.value}`);
  }
  const count = (status: Status) => report.results.filter((r) => r.status === status).length;
  const summary = (
    [
      [count("fail"), "failed"],
      [count("warn"), "with warnings"],
      [count("skip"), "skipped"],
      [count("todo"), "to check in the Dashboard"],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${n} ${what}`);
  lines.push("", summary.length ? `${summary.join(", ")}.` : "All checks passed.");
  return lines.join("\n");
}

export type Side = { name: string; key: KeyInfo; sandbox: boolean; notes: string[] };

const SAME: Record<Difference["status"], string> = { same: "SAME", diff: "DIFF", skip: "SKIP" };

/** Two accounts side by side, as plain text. */
export function formatCompare(version: string, sides: [Side, Side], diffs: Difference[]): string {
  const about = (s: Side) => `${s.name} (${s.sandbox ? "sandbox" : `${s.key.mode} mode`}, ${s.key.type})`;
  const lines = [`stripe-preflight ${version}: ${about(sides[0])} against ${about(sides[1])}`, ""];
  const width = Math.max(8, ...diffs.map((d) => d.area.length)) + 2;
  for (const d of diffs) {
    lines.push(`${SAME[d.status]}  ${d.area.padEnd(width)}${d.message}`);
    for (const detail of d.details ?? []) lines.push(" ".repeat(6 + width) + detail);
  }
  const notes = sides.flatMap((s) => s.notes.map((n) => `${s.name}: ${n}`));
  if (notes.length) lines.push("", "Notes:", ...notes.map((n) => `  ${n}`));
  const n = diffs.filter((d) => d.status === "diff").length;
  lines.push("", n ? `${n} difference${n === 1 ? "" : "s"}.` : "No differences.");
  return lines.join("\n");
}
