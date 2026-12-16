import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { bumpVersion } from "./bump-version.mjs";

function writeFixture(root, rel, text) {
  const target = path.join(root, rel);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text, "utf8");
}

function makeFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "onepass-bump-"));
  writeFixture(root, "v1/package.json", `${JSON.stringify({ name: "onepass-v1", private: true, version: "1.0.0", type: "module" }, null, 2)}\n`);
  writeFixture(
    root,
    "v1/package-lock.json",
    `${JSON.stringify(
      {
        name: "onepass-v1",
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "onepass-v1", version: "1.0.0", dependencies: { foo: "1.0.0" } },
          "node_modules/foo": { version: "1.0.0" },
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFixture(root, "v1/src/lib/profile.ts", 'export const APP_VERSION = "1.0.0";\n');
  writeFixture(
    root,
    "v1/src/App.vue",
    '<template><span class="badge">v1.0.0</span><footer>OnePass V1 · v1.0.0 · 协议已冻结</footer></template>\n',
  );
  writeFixture(root, "site/index.html", '<h2>OnePass v1 <span class="pill">v1.0.0</span></h2>\n');
  writeFixture(root, "extension/package.json", `${JSON.stringify({ name: "onepass-extension", private: true, version: "1.0.0", type: "module" }, null, 2)}\n`);
  writeFixture(
    root,
    "extension/package-lock.json",
    `${JSON.stringify(
      {
        name: "onepass-extension",
        version: "1.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name: "onepass-extension", version: "1.0.0", dependencies: { foo: "1.0.0" } },
          "node_modules/foo": { version: "1.0.0" },
        },
      },
      null,
      2,
    )}\n`,
  );
  writeFixture(
    root,
    "extension/manifest.json",
    '{\n  "manifest_version": 3,\n  "name": "OnePass",\n  "version": "1.0.0",\n  "permissions": ["activeTab", "storage"],\n  "icons": { "16": "icons/icon-16.png" }\n}\n',
  );
  writeFixture(root, "scripts/extension/e2e/fixtures.mjs", 'export const APP_VERSION = "1.0.0";\n');
  return root;
}

test("bumpVersion 更新 V1 与扩展的全部版本字段，且不修改依赖包版本", () => {
  const root = makeFixture();
  try {
    const result = bumpVersion({ rootDir: root, nextVersion: "1.0.1" });
    assert.deepEqual(result, {
      from: "1.0.0",
      to: "1.0.1",
      dryRun: false,
      files: [
        "v1/package.json",
        "v1/package-lock.json",
        "v1/src/lib/profile.ts",
        "v1/src/App.vue",
        "site/index.html",
        "extension/package.json",
        "extension/package-lock.json",
        "extension/manifest.json",
        "scripts/extension/e2e/fixtures.mjs",
      ],
    });
    assert.equal(JSON.parse(readFileSync(path.join(root, "v1/package.json"), "utf8")).version, "1.0.1");
    const v1Lock = JSON.parse(readFileSync(path.join(root, "v1/package-lock.json"), "utf8"));
    assert.equal(v1Lock.version, "1.0.1");
    assert.equal(v1Lock.packages[""].version, "1.0.1");
    assert.equal(v1Lock.packages["node_modules/foo"].version, "1.0.0");
    assert.match(readFileSync(path.join(root, "v1/src/lib/profile.ts"), "utf8"), /APP_VERSION = "1\.0\.1"/);
    const appVue = readFileSync(path.join(root, "v1/src/App.vue"), "utf8");
    assert.equal(appVue.split("v1.0.1").length - 1, 2);
    assert.ok(!appVue.includes("v1.0.0"));
    assert.match(readFileSync(path.join(root, "site/index.html"), "utf8"), /<span class="pill">v1\.0\.1<\/span>/);
    assert.equal(JSON.parse(readFileSync(path.join(root, "extension/package.json"), "utf8")).version, "1.0.1");
    const extLock = JSON.parse(readFileSync(path.join(root, "extension/package-lock.json"), "utf8"));
    assert.equal(extLock.version, "1.0.1");
    assert.equal(extLock.packages[""].version, "1.0.1");
    assert.equal(extLock.packages["node_modules/foo"].version, "1.0.0");
    assert.match(readFileSync(path.join(root, "extension/manifest.json"), "utf8"), /"version": "1\.0\.1"/);
    assert.match(readFileSync(path.join(root, "scripts/extension/e2e/fixtures.mjs"), "utf8"), /APP_VERSION = "1\.0\.1"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bumpVersion 拒绝非 SemVer、同版本与字段不一致，且字段不一致时不修改任何文件", () => {
  const root = makeFixture();
  try {
    assert.throws(() => bumpVersion({ rootDir: root, nextVersion: "1.1" }), /MAJOR\.MINOR\.PATCH/);
    assert.throws(() => bumpVersion({ rootDir: root, nextVersion: "v1.0.1" }), /MAJOR\.MINOR\.PATCH/);
    assert.throws(() => bumpVersion({ rootDir: root, nextVersion: "1.0.0" }), /相同/);
    const before = readFileSync(path.join(root, "extension/manifest.json"), "utf8");
    writeFileSync(path.join(root, "extension/manifest.json"), before.replace('"1.0.0"', '"1.0.2"'), "utf8");
    assert.throws(() => bumpVersion({ rootDir: root, nextVersion: "1.0.1" }), /当前版本/);
    assert.equal(JSON.parse(readFileSync(path.join(root, "v1/package.json"), "utf8")).version, "1.0.0");
    assert.equal(JSON.parse(readFileSync(path.join(root, "extension/package.json"), "utf8")).version, "1.0.0");
    assert.match(readFileSync(path.join(root, "v1/src/lib/profile.ts"), "utf8"), /1\.0\.0/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("bumpVersion 的 dry-run 只返回计划文件，不写盘", () => {
  const root = makeFixture();
  try {
    const result = bumpVersion({ rootDir: root, nextVersion: "1.0.1", dryRun: true });
    assert.equal(result.dryRun, true);
    assert.equal(result.files.length, 9);
    assert.equal(JSON.parse(readFileSync(path.join(root, "v1/package.json"), "utf8")).version, "1.0.0");
    assert.match(readFileSync(path.join(root, "v1/src/lib/profile.ts"), "utf8"), /APP_VERSION = "1\.0\.0"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
