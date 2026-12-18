const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setup, model, run, guard, code, password } = require("../fixtures/code-recovery-workspace.cjs");
const assistant = require("../../server/projects/incident-assistant");
const automation = require("../../server/projects/ai-automation");
const site = require("../../server/projects/site-recovery");
const siteFixture = require("../fixtures/site-recovery-workspace.cjs");

/**
 * @param {object} fixture Isolated project and check
 * @param {string} msg Recorded failure reason
 * @returns {Promise<object>} Scoped request for the card
 */
async function failure(fixture, msg = "Request failed with status code 500") {
    const time = (stamp) => new Date(stamp).toISOString().replace("T", " ").replace("Z", "");
    const now = Date.now();
    const monitor = { monitor_id: fixture.monitorID };
    await fixture.db("heartbeat").where(monitor).update({ time: time(now - 41000) });
    await fixture.db("heartbeat").insert([now - 21000, now - 1000].map((stamp) => ({
        ...monitor, status: 0, msg, time: time(stamp), check_interval: 20, check_session: "code-session",
    })));
    return { projectID: fixture.projectID, monitorID: fixture.monitorID };
}

/**
 * @param {object} fixture Project fixture
 * @param {number} id Job ID
 * @returns {Promise<object>} Updated repair after one worker iteration
 */
async function advance(fixture, id) {
    const row = () => fixture.db("project_code_recovery").where({ id }).first();
    await code.worker.run(await row());
    return row();
}

/**
 * @param {object} fixture Owned project with an authorized repair
 * @param {number} id Job ID
 * @returns {Promise<object>} State after selection, qualification and review
 */
async function prepare(fixture, id) {
    assert.equal((await advance(fixture, id)).status, "selecting");
    await model();
    assert.equal((await advance(fixture, id)).status, "generating");
    await model();
    assert.equal((await advance(fixture, id)).status, "reviewing");
    await model();
    return advance(fixture, id);
}

test("the owner authorizes one incident once and staged, reviewed code installs without a second approval", async (t) => {
    const fixture = await setup(t);
    const request = await failure(fixture);
    assert.equal((await code.incidentProgress(fixture.ids.admin, request)).repair, null);
    const { repair } = await code.incidentProgress(1, request);
    const input = { ...request, incidentKey: repair.incidentKey };
    await assert.rejects(code.startIncident(fixture.ids.admin, input, guard), /OwnerOnly/);
    await assert.rejects(code.startIncident(1, { ...input, incidentKey: "9".repeat(64) }, guard), /Stale/);
    const [first, repeated] = await Promise.all([code.startIncident(1, input, guard), code.startIncident(1, input, guard)]);
    assert.equal(first.job.id, repeated.job.id);
    assert.equal(first.job.status, "collecting");
    assert.equal(fixture.requests.length, 0);
    assert.equal((await code.incidentProgress(1, request)).repair.incidentKey, null);

    const authorized = await prepare(fixture, first.job.id);
    assert.equal(authorized.status, "queued");
    assert.equal(authorized.approved_by, 1);
    assert.equal(fixture.requests.length, 3);
    assert.ok(fixture.requests[0].input[0].content.includes("lib/format.cjs"));
    assert.ok(!fixture.requests[0].input[0].content.includes("module.exports"));
    assert.ok(fixture.requests.every((call) => call.store === false && call.tools.length === 0));
    assert.deepEqual(fixture.host.calls.map((call) => call.operation), ["code_index", "code_source", "code_stage"]);
    const result = await run(fixture, first.job);
    assert.equal(result.status, "succeeded");
    assert.deepEqual(fixture.host.calls.slice(3).map((call) => call.operation), ["code_backup", "code_apply", "code_status"]);
    assert.equal((await code.incidentProgress(1, request)).repair.job.status, "succeeded");
    assert.equal((await code.startIncident(1, input, guard)).job.id, first.job.id);
    assert.equal((await fixture.db("project_ai_job").count({ n: "id" }).first()).n, 3);
    await failure(fixture, "timeout of 20000ms exceeded");
    assert.equal((await code.incidentProgress(1, request)).repair.job, null);
});

test("a failed live check restores the previous version and reads back a lost rollback receipt", async (t) => {
    const fixture = await setup(t, { host: { dropAfterRollback: true } });
    const request = await failure(fixture);
    const { repair } = await code.incidentProgress(1, request);
    const { job } = await code.startIncident(1, { ...request, incidentKey: repair.incidentKey }, guard);
    assert.equal((await prepare(fixture, job.id)).status, "queued");
    const result = await run(fixture, job, "failed");
    assert.equal(result.status, "rollback_unhealthy");
    assert.equal(fixture.host.calls.filter((call) => call.operation === "code_rollback").length, 1);
    assert.equal(JSON.parse(result.rollback_json).receipt.currentHash, "d".repeat(64));
});

test("transport failures and an exhausted budget stop before files are read or a request is sent", async (t) => {
    const fixture = await setup(t, { limit: 2 });
    const request = await failure(fixture, "timeout of 20000ms exceeded");
    const { repair: unreachable } = await code.incidentProgress(1, request);
    assert.equal(unreachable.incidentKey, null);
    assert.equal(unreachable.reason, "projectCodeRecoveryExternal");
    await assert.rejects(code.startIncident(1, { ...request, incidentKey: "8".repeat(64) }, guard), /External/);
    await fixture.db("heartbeat").where({ monitor_id: fixture.monitorID, status: 0 })
        .update({ msg: "Request failed with status code 500" });
    const { repair: confirmed } = await code.incidentProgress(1, request);
    await assert.rejects(code.startIncident(1, { ...request, incidentKey: confirmed.incidentKey }, guard), /IncidentBudget/);
    assert.equal(fixture.host.calls.length, 0);
    assert.equal(fixture.requests.length, 0);
});

test("a model cannot read any path outside the approved candidates", async (t) => {
    const fixture = await setup(t, { selection: ["lib/unknown.cjs"] });
    const request = await failure(fixture);
    const { repair } = await code.incidentProgress(1, request);
    const { job } = await code.startIncident(1, { ...request, incidentKey: repair.incidentKey }, guard);
    assert.equal((await advance(fixture, job.id)).status, "selecting");
    await model();
    assert.equal((await advance(fixture, job.id)).status, "failed");
    assert.deepEqual(fixture.host.calls.map((call) => call.operation), ["code_index"]);
});

test("an already recovered incident cancels pending AI work and never installs a patch", async (t) => {
    const fixture = await setup(t);
    const request = await failure(fixture);
    const { repair } = await code.incidentProgress(1, request);
    const { job } = await code.startIncident(1, { ...request, incidentKey: repair.incidentKey }, guard);
    assert.equal((await advance(fixture, job.id)).status, "selecting");
    await fixture.db("heartbeat").insert({
        monitor_id: fixture.monitorID,
        status: 1,
        time: new Date().toISOString().replace("T", " ").replace("Z", ""),
        check_interval: 20,
        check_session: "code-session",
    });
    await model();
    assert.equal((await advance(fixture, job.id)).status, "failed");
    assert.equal(fixture.requests.length, 0);
    assert.deepEqual(fixture.host.calls.map((call) => call.operation), ["code_index"]);
});

/**
 * @param {object} fixture Isolated project
 * @param {string} mode Desired owner setting
 * @param {string} currentPassword Fresh owner authentication
 * @returns {Promise<object>} Saved mode and revision
 */
async function setMode(fixture, mode, currentPassword = password) {
    const saved = await automation.settings(1, fixture.projectID);
    return automation.save(1, {
        projectID: fixture.projectID, revision: saved.revision, mode, currentPassword, consent: mode === "automatic", dailyLimit: 5,
    }, guard);
}

test("manual mode handles a confirmed timeout in one click and keeps external failures read-only", async (t) => {
    const value = await setup(t);
    const request = await failure(value, "timeout of 20000ms exceeded");
    const worker = new automation.AutomationWorker();
    worker.stopped = false;
    await worker.scan();
    assert.equal((await value.db("project_ai_job")).length, 0);
    assert.equal((await assistant.progress(value.ids.admin, request)).assistant, null);
    const current = (await assistant.progress(1, request)).assistant;
    assert.equal(current.automatic, false);
    assert.ok(current.incidentKey);
    const input = { ...request, incidentKey: current.incidentKey };
    await assert.rejects(assistant.start(value.ids.admin, input, guard), /OwnerOnly/);
    assert.equal((await assistant.start(1, input, guard)).assistant.analysis.status, "queued");
    await model();
    const result = (await assistant.start(1, input, guard)).assistant.analysis;
    assert.equal(result.status, "completed");
    assert.equal(result.kind, "diagnosis");
    assert.equal(value.requests.length, 1);
    assert.deepEqual(value.host.calls.map((call) => call.operation), ["inspect"]);
});

test("full automatic mode starts a confirmed application repair and never schedules it twice", async (t) => {
    const value = await setup(t);
    const request = await failure(value);
    await assert.rejects(setMode(value, "automatic", "incorrect"), /Password/);
    const settings = await setMode(value, "automatic");
    assert.equal(settings.active, true);
    const worker = new automation.AutomationWorker();
    worker.stopped = false;
    await worker.scan();
    const current = (await assistant.progress(1, request)).assistant;
    assert.equal(current.automatic, true);
    assert.equal(current.code.status, "collecting");
    await worker.scan();
    assert.equal((await value.db("project_code_recovery")).length, 1);
    assert.equal((await prepare(value, current.code.id)).status, "queued");
    assert.equal((await run(value, current.code)).status, "succeeded");
});

test("changing back to manual prevents a queued automatic repair from applying", async (t) => {
    const value = await setup(t);
    const request = await failure(value);
    await setMode(value, "automatic");
    const worker = new automation.AutomationWorker();
    worker.stopped = false;
    await worker.scan();
    const { code: job } = (await assistant.progress(1, request)).assistant;
    assert.equal((await prepare(value, job.id)).status, "queued");
    assert.equal((await setMode(value, "manual", "")).mode, "manual");
    assert.equal((await run(value, job)).status, "failed");
    assert.ok(!value.host.calls.some((item) => item.operation === "code_apply"));
});

test("a local service fault can be restored by a fixed approved action even when the public check times out", async (t) => {
    const value = await siteFixture.setup(t, { incidentAssistant: true });
    await value.db("heartbeat").where({ monitor_id: value.monitorID }).update({ msg: "timeout of 20000ms exceeded" });
    const request = { projectID: value.projectID, monitorID: value.monitorID };
    const current = (await assistant.progress(1, request)).assistant;
    await assistant.start(1, { ...request, incidentKey: current.incidentKey }, guard);
    await model();
    await assistant.advance(() => false);
    clearInterval(site.worker.timer);
    site.worker.timer = null;
    const result = (await assistant.progress(1, request)).assistant;
    assert.ok(result.action, JSON.stringify(result.analysis));
    assert.equal(result.action.status, "queued");
    await assistant.advance(() => false);
    assert.equal((await value.db("project_site_recovery")).length, 1);
    assert.equal((await siteFixture.run(value, result.action)).status, "succeeded");
    assert.equal(site.publicJob(await value.db("project_site_recovery").first()).canRollback, true);
    assert.deepEqual(value.host.calls.map((item) => item.operation).filter((operation) => operation !== "inspect"), ["backup", "apply"]);
});
