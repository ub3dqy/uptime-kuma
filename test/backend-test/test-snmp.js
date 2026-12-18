const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { GenericContainer } = require("testcontainers");
const { SNMPMonitorType } = require("../../server/monitor-types/snmp");
const { UP } = require("../../src/util");
const snmp = require("net-snmp");

describe("SNMPMonitorType", () => {
    test(
        "check() sets heartbeat to UP when SNMP agent responds",
        {
            skip: !!process.env.CI && (process.platform !== "linux" || process.arch !== "x64"),
        },
        async () => {
            const container = await new GenericContainer("polinux/snmpd").withExposedPorts("161/udp").start();

            try {
                // Get the mapped UDP port
                const hostPort = container.getMappedPort("161/udp");
                const hostIp = container.getHost();

                // UDP service small wait to ensure snmpd is ready inside container
                await new Promise((r) => setTimeout(r, 2000));

                const monitor = {
                    type: "snmp",
                    hostname: hostIp,
                    port: hostPort,
                    snmpVersion: "2c",
                    radiusPassword: "public",
                    snmpOid: "1.3.6.1.2.1.1.1.0",
                    timeout: 5,
                    maxretries: 1,
                    jsonPath: "$",
                    jsonPathOperator: "!=",
                    expectedValue: "",
                };

                const snmpMonitor = new SNMPMonitorType();
                const heartbeat = {};

                await snmpMonitor.check(monitor, heartbeat);

                assert.strictEqual(heartbeat.status, UP);
                assert.match(heartbeat.msg, /JSON query passes/);
            } finally {
                await container.stop();
            }
        }
    );

    test(
        "check() throws when SNMP agent does not respond",
        {
            skip: !!process.env.CI && (process.platform !== "linux" || process.arch !== "x64"),
        },
        async () => {
            const monitor = {
                type: "snmp",
                hostname: "127.0.0.1",
                port: 65530, // Assuming no SNMP agent is running here
                snmpVersion: "2c",
                radiusPassword: "public",
                snmpOid: "1.3.6.1.2.1.1.1.0",
                timeout: 1,
                maxretries: 1,
            };

            const snmpMonitor = new SNMPMonitorType();
            const heartbeat = {};

            await assert.rejects(() => snmpMonitor.check(monitor, heartbeat), /timeout|RequestTimedOutError/i);
        }
    );

    test("check() uses SNMPv3 noAuthNoPriv and closes a session on error", async (context) => {
        const session = new EventEmitter();
        session.close = context.mock.fn();
        session.get = () => session.emit("error", new Error("local SNMP session error"));
        const createV3Session = context.mock.method(snmp, "createV3Session", () => session);
        const createSession = context.mock.method(snmp, "createSession", () => {
            throw new Error("SNMPv1/v2c should not be used for version 3");
        });

        const monitor = {
            type: "snmp",
            hostname: "127.0.0.1",
            port: 161,
            timeout: 5,
            maxretries: 1,
            snmpVersion: "3",
            snmp_v3_username: "testuser",
            snmpOid: "1.3.6.1.2.1.1.1.0",
        };

        const snmpMonitor = new SNMPMonitorType();
        const heartbeat = {};

        await assert.rejects(() => snmpMonitor.check(monitor, heartbeat), /local SNMP session error/);
        assert.equal(createV3Session.mock.callCount(), 1);
        assert.equal(createSession.mock.callCount(), 0);
        const [host, user, options] = createV3Session.mock.calls[0].arguments;
        assert.equal(host, monitor.hostname);
        assert.deepEqual(user, { name: "testuser", level: snmp.SecurityLevel.noAuthNoPriv });
        assert.equal(options.version, snmp.Version3);
        assert.equal(session.close.mock.callCount(), 1);
    });
});
