import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { pbkdf2Sync } from "node:crypto";

const helper = "scripts/hash-admin-password.mjs";
const password = "Fictional-Regression-Password-2026";

function generate() {
  const output = execFileSync(
    process.execPath,
    [helper, password],
    { encoding: "utf8" }
  );

  return Object.fromEntries(
    output.split(/\r?\n/)
      .filter(line => /^NORVANA_[A-Z_]+=/.test(line))
      .map(line => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      })
  );
}

test("helper uses decoded hexadecimal salt", () => {
  const env = generate();
  const salt = env.NORVANA_ADMIN_PASSWORD_SALT;
  const hash = env.NORVANA_ADMIN_PASSWORD_HASH;

  assert.match(salt, /^[0-9a-f]{48}$/);
  assert.match(hash, /^pbkdf2:310000:sha256:[0-9a-f]{128}$/);

  const expected = pbkdf2Sync(
    password,
    Buffer.from(salt, "hex"),
    310000,
    64,
    "sha256"
  ).toString("hex");

  assert.equal(hash, `pbkdf2:310000:sha256:${expected}`);
});

test("incorrect password produces a different digest", () => {
  const env = generate();

  const wrong = pbkdf2Sync(
    "Incorrect-Fictional-Password",
    Buffer.from(env.NORVANA_ADMIN_PASSWORD_SALT, "hex"),
    310000,
    64,
    "sha256"
  ).toString("hex");

  assert.notEqual(
    env.NORVANA_ADMIN_PASSWORD_HASH,
    `pbkdf2:310000:sha256:${wrong}`
  );
});

test("credential generation uses fresh random salts", () => {
  const first = generate();
  const second = generate();

  assert.notEqual(
    first.NORVANA_ADMIN_PASSWORD_SALT,
    second.NORVANA_ADMIN_PASSWORD_SALT
  );

  assert.notEqual(
    first.NORVANA_ADMIN_PASSWORD_HASH,
    second.NORVANA_ADMIN_PASSWORD_HASH
  );
});

test("automation remains disabled by default", () => {
  const env = generate();

  assert.equal(env.NORVANA_ADMIN_RECOVERY_ENABLED, "false");
  assert.equal(env.NORVANA_WATCHTOWER_QUEUE_ENABLED, "false");
  assert.equal(env.NORVANA_WATCHTOWER_EXECUTOR_ENABLED, "false");
});

test("short passwords are rejected", () => {
  const result = spawnSync(
    process.execPath,
    [helper, "short"],
    { encoding: "utf8" }
  );

  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /NORVANA_ADMIN_PASSWORD_HASH=/);
});
