const { test } = require("node:test");
const assert = require("node:assert/strict");

test("release image names preserve stable, beta and fork preview versions", async () => {
    const { ver } = await import("../../extra/release/lib.mjs");
    assert.equal(ver("2.5.12", "slim-rootless"), "2.5.12-slim-rootless");
    assert.equal(ver("3.0.0-beta.2", "slim"), "3.0.0-beta.2-slim");
    assert.equal(ver("2.5.8-ub3dqy.preview.3", "rootless"), "2.5.8-ub3dqy.preview.3-rootless");
    assert.throws(() => ver("invalid-version", "slim"), /Invalid version/);
});
