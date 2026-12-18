const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createReadStream } = require("node:fs");
const tar = require("tar");
const protobuf = require("protobufjs");
const NotificationProvider = require("../../server/notification-providers/notification-provider");
const http = require("node:http");
const net = require("node:net");
const { createRequire } = require("node:module");

describe("Security dependency regressions", () => {
    test("Nostr preserves private wrapped notifications and rejects a different recipient key", () => {
        const { generateSecretKey, getPublicKey, nip59, verifyEvent } = require("nostr-tools");
        const sender = generateSecretKey();
        const recipient = generateSecretKey();
        const content = "Локальная проверка личного уведомления";
        const event = {
            kind: 14,
            created_at: 1700000000,
            tags: [["p", getPublicKey(recipient)]],
            content,
        };
        const wrapped = nip59.wrapEvent(event, sender, getPublicKey(recipient));
        assert.equal(verifyEvent(wrapped), true);
        assert.notEqual(wrapped.pubkey, getPublicKey(sender));
        const decoded = nip59.unwrapEvent(wrapped, recipient);
        assert.equal(decoded.content, content);
        assert.equal(decoded.pubkey, getPublicKey(sender));
        assert.throws(() => nip59.unwrapEvent(wrapped, generateSecretKey()));
    });

    test("GameDig preserves Farming Simulator XML responses with the patched parser", async () => {
        const location = require.resolve("gamedig");
        const protocolUrl = require("node:url").pathToFileURL(
            path.join(path.dirname(location), "../protocols/farmingsimulator.js")
        ).href;
        const { default: FarmingSimulator } = await import(protocolUrl);
        const protocol = new FarmingSimulator();
        protocol.options = { host: "127.0.0.1", port: 8080, token: "local-fixture" };
        protocol.request = async () => `
            <Server name="Local test" mapName="Test map" version="25">
                <Slots numUsed="1" capacity="4">
                    <Player isUsed="true" isAdmin="false" uptime="42" x="1" y="2" z="3">Player One</Player>
                    <Player isUsed="false" isAdmin="false">Unused</Player>
                </Slots>
                <Mods>
                    <Mod name="fixture" author="Local" version="1" hash="fixture-hash">Fixture mod</Mod>
                    <Mod name="second" author="Local" version="2" hash="other-hash">Second mod</Mod>
                </Mods>
            </Server>`;
        const state = { players: [] };
        await protocol.run(state);
        assert.equal(state.name, "Local test");
        assert.equal(state.numplayers, 1);
        assert.equal(state.maxplayers, 4);
        assert.equal(state.players[0].name, "Player One");
        assert.equal(state.players[0].uptime, 42);
        assert.equal(state.raw.mods.length, 2);
        assert.equal(state.raw.mods[0].short_name, "fixture");
    });

    test("release HTTP client preserves requests through an authenticated proxy", async (context) => {
        const consumer = createRequire(path.join(__dirname, "../../node_modules/@actions/github/package.json"));
        const { fetch, ProxyAgent } = consumer("undici");
        const sockets = new Set();
        const track = (socket) => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
            socket.on("error", () => {});
        };
        const upstream = http.createServer((_request, response) => response.end("local upstream"));
        const proxy = http.createServer();
        for (const server of [upstream, proxy]) {
            server.on("connection", track);
            await new Promise((resolve, reject) => {
                server.once("error", reject);
                server.listen(0, "127.0.0.1", resolve);
            });
        }
        let authorization;
        proxy.on("connect", (request, client, head) => {
            authorization = request.headers["proxy-authorization"];
            const target = net.connect(upstream.address().port, "127.0.0.1", () => {
                client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                if (head.length) {
                    target.write(head);
                }
                client.pipe(target).pipe(client);
            });
            track(target);
            client.on("close", () => target.destroy());
        });
        const agent = new ProxyAgent({
            uri: `http://127.0.0.1:${proxy.address().port}`,
            pipelining: 1,
            token: "Basic dGVzdDp0ZXN0",
        });
        context.after(async () => {
            await agent.close();
            for (const socket of sockets) {
                socket.destroy();
            }
            await Promise.all([upstream, proxy].map((server) => new Promise((resolve) => server.close(resolve))));
        });
        const response = await fetch(`http://127.0.0.1:${upstream.address().port}/`, { dispatcher: agent });
        assert.equal(await response.text(), "local upstream");
        assert.equal(authorization, "Basic dGVzdDp0ZXN0");
        assert.equal(typeof (await import("@actions/github")).getOctokit, "function");
    });

    test("notification templates finish on incomplete HTML and preserve ordinary text", async () => {
        // A subprocess bounds a synchronous parser regression that would otherwise hang the test runner.
        const script = `
            const Provider = require(process.argv[1]);
            new Provider().renderTemplate("{{ msg | strip_html }}", process.argv[2], null, null)
                .then(value => process.stdout.write(JSON.stringify(value)));
        `;
        for (const input of ["a<", "text<!--"]) {
            const { stdout } = await promisify(execFile)(
                process.execPath,
                ["-e", script, require.resolve("../../server/notification-providers/notification-provider"), input],
                { timeout: 5000, maxBuffer: 8192 }
            );
            assert.equal(JSON.parse(stdout), input);
        }
        assert.equal(
            await new NotificationProvider().renderTemplate("{{ msg | strip_html }}", "<b>Норма</b>", null, null),
            "Норма"
        );
    });

    test("protobuf normalizes schema-derived identifiers and preserves valid message conversion", () => {
        for (const name of ["Bad-name", 'Bad"name', "Bad[name]"]) {
            const type = new protobuf.Type(name);
            assert.match(type.name, /^[A-Za-z_$][\w$]*$/);
            type.setup();
        }
        const { root } = protobuf.parse('syntax = "proto3"; message Check { string value = 1; }');
        const type = root.lookupType("Check");
        const encoded = type.encode({ value: "Норма" }).finish();
        assert.deepEqual(type.toObject(type.decode(encoded)), { value: "Норма" });
    });

    test("frontend release unpacking accepts the built tree only", async (context) => {
        const { extractRelease } = require("../../extra/download-dist");
        const parent = path.resolve(__dirname, "../../private");
        await fs.mkdir(parent, { recursive: true });
        const folder = await fs.mkdtemp(path.join(parent, "release-check-"));
        context.after(async () => {
            assert.equal(path.dirname(folder), parent);
            assert.ok(path.basename(folder).startsWith("release-check-"));
            await fs.rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
        });
        const target = path.join(folder, "target");
        await fs.mkdir(target);
        await fs.mkdir(path.join(folder, "dist"));
        await fs.writeFile(path.join(folder, "dist/index.html"), "fixture");
        await fs.writeFile(path.join(folder, "other.txt"), "not part of the build");
        await extractRelease(tar.create({ cwd: folder, gzip: true }, ["dist"]), target);
        assert.equal(await fs.readFile(path.join(target, "dist/index.html"), "utf8"), "fixture");
        await assert.rejects(
            extractRelease(tar.create({ cwd: folder, gzip: true }, ["dist", "other.txt"]), target),
            /Unexpected entry/
        );
        await assert.rejects(fs.stat(path.join(target, "other.txt")), { code: "ENOENT" });
    });

    test("tar preserves file and stream extraction and refuses explosive decompression", async (context) => {
        const parent = path.resolve(__dirname, "../../private");
        await fs.mkdir(parent, { recursive: true });
        const directory = await fs.mkdtemp(path.join(parent, "dependency-tar-"));
        context.after(async () => {
            assert.equal(path.dirname(directory), parent);
            assert.ok(path.basename(directory).startsWith("dependency-tar-"));
            await fs.rm(directory, { recursive: true, force: true });
        });
        const source = path.join(directory, "source");
        const target = path.join(directory, "target");
        await fs.mkdir(source);
        await fs.mkdir(target);
        await fs.writeFile(path.join(source, "check.txt"), "Обычный архив");
        const archive = path.join(directory, "normal.tar.gz");
        await tar.create({ cwd: source, gzip: true, file: archive }, ["check.txt"]);
        tar.extractSync({ file: archive, cwd: target });
        assert.equal(await fs.readFile(path.join(target, "check.txt"), "utf8"), "Обычный архив");
        await fs.unlink(path.join(target, "check.txt"));
        await tar.extract({ input: createReadStream(archive), cwd: target });
        assert.equal(await fs.readFile(path.join(target, "check.txt"), "utf8"), "Обычный архив");

        // The fixture is capped at 4 MiB even if the guard regresses.
        await fs.writeFile(path.join(source, "zeros"), Buffer.alloc(4 * 1024 * 1024));
        const compressed = [];
        for await (const chunk of tar.create({ cwd: source, gzip: true }, ["zeros"])) {
            compressed.push(chunk);
        }
        await assert.rejects(
            tar.extract({ input: compressed, cwd: target }),
            /decompression ratio exceeded/
        );
    });
});
