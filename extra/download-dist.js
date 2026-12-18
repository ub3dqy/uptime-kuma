const fs = require("node:fs/promises");
const path = require("node:path");
const tar = require("tar");
const { version } = require("../package.json");

const url = "https://github.com/louislam/uptime-kuma/releases/download/" + version + "/dist.tar.gz";

/**
 * A release contains only ordinary files and directories below dist.
 * Reject the entire candidate if the archive also contains links or unexpected entries.
 * @param {AsyncIterable<Uint8Array>} input Compressed release
 * @param {string} cwd Empty private staging directory
 * @returns {Promise<void>}
 * @throws {Error} Invalid release
 */
async function extractRelease(input, cwd) {
    let rejected = false;
    await tar.extract({
        input,
        cwd,
        strict: true,
        preservePaths: false,
        filter(name, entry) {
            const parts = name.replace(/\/$/, "").split("/");
            const allowed =
                (entry.type === "File" || entry.type === "Directory") &&
                !entry.linkpath &&
                parts[0] === "dist" &&
                parts.every((part) => part && part !== "." && part !== ".." && !/[\\:]/.test(part));
            if (!allowed) {
                rejected = true;
            }
            return allowed;
        },
    });
    if (rejected) {
        throw new Error("Unexpected entry in frontend release");
    }
}

/**
 * Downloads and checks the new build before replacing the current one.
 * @returns {Promise<void>}
 */
async function download() {
    console.log("Downloading dist");
    const response = await fetch(url);
    if (!response.ok || !response.body) {
        throw new Error("Unable to download dist (HTTP " + response.status + ")");
    }

    const project = process.cwd();
    const temporary = await fs.mkdtemp(path.join(project, ".kuma-dist-"));
    const unpacked = path.join(temporary, "unpacked");
    const destination = path.join(project, "dist");
    const backup = path.join(temporary, "previous-dist");
    let preserveBackup = false;
    try {
        await fs.mkdir(unpacked);
        await extractRelease(response.body, unpacked);

        const candidate = path.join(unpacked, "dist");
        if (!(await fs.lstat(candidate)).isDirectory() || !(await fs.lstat(path.join(candidate, "index.html"))).isFile()) {
            throw new Error("The release does not contain a valid dist/index.html");
        }

        let backedUp = false;
        try {
            await fs.rename(destination, backup);
            backedUp = true;
        } catch (error) {
            if (error.code !== "ENOENT") {
                throw error;
            }
        }

        try {
            await fs.rename(candidate, destination);
        } catch (error) {
            if (backedUp) {
                try {
                    await fs.rename(backup, destination);
                } catch (restoreError) {
                    preserveBackup = true;
                    throw new Error("Could not restore the previous build. Its backup is at " + backup, {
                        cause: restoreError,
                    });
                }
            }
            throw error;
        }
    } finally {
        if (!preserveBackup) {
            await fs.rm(temporary, { recursive: true, force: true });
        }
    }

    console.log("Done");
}

if (require.main === module) {
    download().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { extractRelease };
