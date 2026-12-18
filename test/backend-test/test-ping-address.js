const assert = require("node:assert/strict");
const { test } = require("node:test");
const iconv = require("iconv-lite");
const api = require("../../server/modules/ping");
const builderFactory = require("../../server/modules/ping/lib/builder/factory");
const parserFactory = require("../../server/modules/ping/lib/parser/factory");
const { convertToUTF8 } = require("../../server/modules/ping/lib/encoding");

test("IPv6 literals select the IPv6 command even with the default IPv4 setting", async (t) => {
    const stop = new Error("command selection recorded");
    const executable = t.mock.method(builderFactory, "getExecutablePath", () => {
        throw stop;
    });

    await assert.rejects(api.promise.probe("::1", { v6: false }), stop);
    assert.equal(executable.mock.calls[0].arguments[1], true);
});

test("Windows IPv6 replies in the Russian OEM code page produce a latency", () => {
    const output = [
        "Обмен пакетами с ::1 с 56 байтами данных:",
        "Ответ от ::1: время<1мс",
        "",
        "Статистика Ping для ::1:",
        "    Пакетов: отправлено = 1, получено = 1, потеряно = 0 (0% потерь),",
    ].join("\r\n");
    const bytes = iconv.encode(output, "cp866");
    const parser = parserFactory.createParser("::1", "win32", { packetSize: 56 });
    for (const line of convertToUTF8(bytes, "win32", "cp866").split("\n")) {
        parser.eat(line);
    }
    const result = parser.getResult();
    assert.equal(result.alive, true);
    assert.equal(result.time, 1);
});
