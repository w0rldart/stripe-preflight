import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validate } from "../src/config.ts";

const dir = fileURLToPath(new URL("../examples/", import.meta.url));

for (const name of readdirSync(dir).filter((f) => f.endsWith(".config.ts"))) {
  test(`examples/${name} is a valid config`, async () => {
    const config = (await import(pathToFileURL(dir + name).href)).default;
    assert.doesNotThrow(() => validate(config));
  });
}
