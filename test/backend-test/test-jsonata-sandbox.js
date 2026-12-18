const { describe, test } = require("node:test");
const assert = require("node:assert");

const { jsonataSandbox, evaluateJsonQuery } = require("../../server/jsonata-sandbox");
const jsonata = require("jsonata");

// Payloads from https://github.com/jsonata-js/jsonata/issues/859, they obtain the host Function constructor.
const CARRIER = `$record := $clone({"first":0,"constructor":0,"undefined":0}); $clone := function($item){$item}; $record ~> | $ | {"__proto__":/audit/} |;`;
const ESCAPE_EACH = `(${CARRIER} $each($record, function($value,$key){ $key="first" ? ($record ~> | $ | {}, "constructor" |; 0) : ($key="constructor" and $type($value)="function" ? $value("return 13 * 17")() : 0) })[1])`;
const ESCAPE_LOOKUP = `(${CARRIER} $undefined := "constructor"; $worker := function(){0}; {"ref":$worker} ~> | ref | {}, "_jsonata_lambda" |; $advance := /q/("q!").next; $key := {"toString":$advance,"valueOf":$worker.environment.lookup}; $raw := $spread([$lookup]).implementation; $record ~> | $ | {}, "constructor" |; $selected := $raw($record, $key); $type($selected)="function" ? $selected("return 19 * 23")() : 0)`;
const ESCAPE_CONSTRUCTOR = `($hasOwnProperty := $spread($string); $__proto__ := $constructor; $constructor("return 1 + 1")())`;

describe("jsonataSandbox", () => {
    test("evaluates data queries", async () => {
        assert.strictEqual(await jsonataSandbox("$.data.temp", { data: { temp: 21 } }), 21);
        assert.strictEqual(await jsonataSandbox("$count($.items)", { items: [1, 2, 3] }), 3);
        assert.strictEqual(await jsonataSandbox("$.items[0].name", { items: [{ name: "a" }] }), "a");
    });

    test("keeps functions, lambdas and transforms", async () => {
        assert.deepStrictEqual(
            await jsonataSandbox("$map($.items, function($v){ $v * 2 })", { items: [1, 2] }),
            [2, 4]
        );
        assert.deepStrictEqual(
            await jsonataSandbox('$.items ~> | $ | {"double": float * 2} |', {
                items: [{ float: 1.5 }],
            }),
            [{ float: 1.5, double: 3 }]
        );
    });

    // Control: without the sandbox, these payloads return values only reachable through code generation.
    test("payloads escape in plain jsonata", async (t) => {
        const settle = (expression) =>
            jsonata(expression)
                .evaluate({})
                .then((value) => ({ value }))
                .catch((error) => ({ error }));

        const each = await settle(ESCAPE_EACH);
        const lookup = await settle(ESCAPE_LOOKUP);
        if (each.error || lookup.error) {
            t.diagnostic("payloads no longer escape on this jsonata version; the sandbox assertions still apply");
            return;
        }
        assert.strictEqual(each.value, 221);
        assert.strictEqual(lookup.value, 437);
    });

    test("blocks the escapes", async () => {
        for (const expression of [ESCAPE_EACH, ESCAPE_LOOKUP, ESCAPE_CONSTRUCTOR]) {
            const result = await jsonataSandbox(expression, {}).then(
                (value) => ({ value }),
                (error) => ({ error })
            );
            assert.ok(result.error, `sandbox returned ${JSON.stringify(result.value)} instead of failing`);
        }
    });

    test("query errors keep response fields private and valid zero is still a valid result", async () => {
        const response = { value: 0, privateField: "sample-private-value" };
        assert.deepStrictEqual(await evaluateJsonQuery(response, "$.value", "==", "0"), {
            status: true,
            response: 0,
        });
        for (const query of ["$.missing", "$", "$.privateField + 1", "[$.privateField]"]) {
            await assert.rejects(evaluateJsonQuery(response, query, "==", "0"), (error) => {
                assert.match(error.message, /Error evaluating JSON query/);
                assert.doesNotMatch(error.message, /sample-private-value|privateField/);
                return true;
            });
        }
    });

    test("stops runaway expressions", async () => {
        await assert.rejects(jsonataSandbox("( $inf := function(){ $inf() }; $inf() )", {}), /timeout/);
    });

    test("evaluateJsonQuery uses the sandbox", async () => {
        const ok = await evaluateJsonQuery(JSON.stringify({ temp: 21 }), "$.temp", ">", "20");
        assert.deepStrictEqual(ok, { status: true, response: 21 });
        await assert.rejects(evaluateJsonQuery("{}", ESCAPE_EACH, "==", "0"), /Error evaluating JSON query/);
    });

    test("legacy utility callers also reject code generation", async () => {
        const legacy = require("../../src/util").evaluateJsonQuery;
        assert.deepStrictEqual(await legacy('{"temp":21}', "$.temp", ">", "20"), { status: true, response: 21 });
        await assert.rejects(legacy("{}", ESCAPE_LOOKUP, "==", "437"), /Error evaluating JSON query/);
    });

    test("MQTT and MongoDB expressions use the isolated evaluator", async () => {
        const { MqttMonitorType } = require("../../server/monitor-types/mqtt");
        const { MongodbMonitorType } = require("../../server/monitor-types/mongodb");
        const mqtt = new MqttMonitorType();
        const heartbeat = {};
        await mqtt.checkJsonQuery({ jsonPath: "$.temp", expectedValue: "21" }, heartbeat, '{"temp":21}');
        assert.strictEqual(heartbeat.status, 1);
        await assert.rejects(mqtt.checkJsonQuery({ jsonPath: ESCAPE_EACH, expectedValue: "221" }, {}, "{}"));
        const mongo = new MongodbMonitorType();
        mongo.runMongodbCommand = async () => ({ ok: 1, temp: 21 });
        const mongoHeartbeat = {};
        await mongo.check({ databaseConnectionString: "", databaseQuery: "{}", jsonPath: "$.temp" }, mongoHeartbeat);
        assert.strictEqual(mongoHeartbeat.status, 1);
        await assert.rejects(
            mongo.check({ databaseConnectionString: "", databaseQuery: "{}", jsonPath: ESCAPE_LOOKUP }, {})
        );
    });

    test("the emergency disable switch blocks direct and legacy evaluation", async () => {
        const { execFile } = require("node:child_process");
        const { promisify } = require("node:util");
        const script = `
            const assert = require("node:assert/strict");
            Promise.all([
                assert.rejects(require("./server/jsonata-sandbox").jsonataSandbox("$", {}), /disabled/),
                assert.rejects(require("./src/util").evaluateJsonQuery("{}", "$", "==", "0"), /disabled/)
            ]).catch(() => { process.exitCode = 1; });
        `;
        await promisify(execFile)(process.execPath, ["-e", script], {
            cwd: require("node:path").resolve(__dirname, "../.."),
            env: { ...process.env, UPTIME_KUMA_DISABLE_JSONATA: "1" },
            timeout: 5000,
        });
    });

    test(
        "MQTT receives a real local observation and evaluates JSON query conditions",
        { timeout: 10000 },
        async (t) => {
            const { Aedes } = await import("aedes");
            const mqtt = require("mqtt");
            const { MqttMonitorType } = require("../../server/monitor-types/mqtt");
            const broker = await Aedes.createBroker();
            const server = require("node:net").createServer(broker.handle);
            const publisher = mqtt.connect;
            let client;
            t.after(async () => {
                await client?.endAsync();
                await new Promise((resolve) => broker.close(resolve));
                await new Promise((resolve) => server.close(resolve));
            });
            await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
            const port = server.address().port;
            client = publisher(`mqtt://127.0.0.1:${port}`, { reconnectPeriod: 0 });
            await new Promise((resolve, reject) => {
                client.once("connect", resolve);
                client.once("error", reject);
            });
            await client.publishAsync("owned/json-query", '{"temp":21}', { retain: true, qos: 1 });
            const monitor = {
                hostname: "127.0.0.1",
                port,
                mqttTopic: "owned/json-query",
                interval: 5,
                mqttCheckType: "json-query",
                jsonPath: "$.temp",
                expectedValue: "21",
            };
            const type = new MqttMonitorType();
            const beat = {};
            await type.check(monitor, beat);
            assert.strictEqual(beat.status, 1);
            monitor.conditions = JSON.stringify([
                { type: "expression", variable: "json_value", operator: "equals", value: "21" },
            ]);
            await type.check(monitor, beat);
            assert.strictEqual(beat.status, 1);
            monitor.jsonPath = ESCAPE_EACH;
            monitor.conditions = JSON.stringify([
                { type: "expression", variable: "json_value", operator: "equals", value: "221" },
            ]);
            await assert.rejects(type.check(monitor, {}), /Conditions not met/);
        }
    );
});
