// Run in the dependency build stage only, before copying any dependency into the public image.
const { createHash } = require("node:crypto");
const { readFileSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const modules = path.resolve("node_modules");
const constants = path.join(modules, "ssh2/lib/protocol/constants.js");
const source = readFileSync(constants, "utf8");

// The pinned ssh2 runs an Ed25519 capability probe. Replace its fixed sample with an
// in-memory pair. Keep the original sign/verify check and fallback for unsupported hosts.
if (createHash("sha256").update(source).digest("hex") !== "a3894fdd8e294109b55f06fbda69e467741f15a250801b744b6b0487bbf32529") {
    throw new Error("Review the ssh2 capability probe before packaging the new version");
}
const start = source.indexOf("    const key =", source.indexOf("const eddsaSupported ="));
const end = source.indexOf("    const data =", start);
const probe = source.slice(0, start) + source.slice(end);
const updated = probe
    .replace("      sig = crypto.sign(null, data, key);",
        "      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');\n" +
        "      sig = crypto.sign(null, data, privateKey);")
    .replace("crypto.verify(null, data, key, sig)", "crypto.verify(null, data, publicKey, sig)");
if (start < 0 || end <= start || !updated.includes("data, privateKey);") || !updated.includes("data, publicKey, sig)")) {
    throw new Error("Failed to prepare the ssh2 capability probe");
}
writeFileSync(constants, updated);

// Both directories contain upstream examples and test fixtures, including static key pairs.
for (const fixture of ["ssh2/test", "xmlrpc/tmp"]) {
    rmSync(path.join(modules, fixture), { recursive: true, force: true });
}
