const { createHash } = require("node:crypto");
const { R } = require("redbean-node");
const { permit, id, problem } = require("./access");
const { currentServiceState, isBuiltInDemo } = require("../../src/overview-state.ts");
const { parentIsInactive } = require("./store");

const fixedUnavailable = new Set([
    "projectSiteRecoveryUnsupported", "projectSiteRecoveryNotApplicable", "projectSiteRecoveryUnavailable",
    "projectSiteRecoveryMaintenance", "projectSiteRecoveryPolicy", "projectSiteRecoveryNotConfigured",
    "projectRecoveryNotConfigured", "projectRecoveryFailureRequired", "projectAIEvidenceChanged",
]);

/**
 * @param {object} value Current failed check
 * @param {object} db Database connection
 * @returns {Promise<string>} Stable key for the continuous failure
 */
async function incidentKey(value, db) {
    const beats = () => db("heartbeat").where({ monitor_id: value.monitor.id }).where("id", "<=", value.current.latest.id);
    const boundary = await beats().whereNot({ status: 0 }).orderBy("id", "desc").select("id").first();
    const first = await beats().where({ status: 0 }).where("id", ">", boundary?.id || 0).orderBy("id").select("id").first();
    if (!first) throw problem("projectRecoveryStale");
    return createHash("sha256").update(`${value.monitor.id}:${first.id}`).digest("hex");
}

/**
 * @param {object} scope Authorized project
 * @param {number} monitorID Selected monitor
 * @param {object} db Database connection
 * @returns {Promise<object>} Current incident, including non-HTTP checks
 */
async function read(scope, monitorID, db = R.knex) {
    const monitor = await db("monitor").where({ id: monitorID, user_id: scope.data_user_id }).first();
    if (!monitor || monitor.type === "group") throw problem("projectAccessDenied");
    const parents = monitor.parent ? await db("monitor").where({ user_id: scope.data_user_id }).select("id", "parent", "active") : [];
    const ancestors = new Map(parents.map((entry) => [entry.id, entry]));
    monitor.forceInactive = parentIsInactive(monitor, ancestors);
    const beats = await db("heartbeat").where({ monitor_id: monitorID }).orderBy("id", "desc").limit(8);
    const current = currentServiceState(monitor, beats);
    const value = { monitor, beats, current, key: null };
    if (current.state === "down" && current.latest?.check_session && !(await require("./ai-automation").underMaintenance(db, monitor, ancestors))) {
        value.key = await incidentKey(value, db);
    }
    return value;
}

/**
 * @param {object} scope Authorized project
 * @param {number} monitorID Selected monitor
 * @param {object} incident Bound request, with a policy revision for unattended work
 * @param {object} db Database connection
 * @returns {Promise<object|null>} Current unattended policy when applicable
 */
async function confirm(scope, monitorID, incident, db = R.knex) {
    if (scope.owner_id !== scope.actor_id || scope.role !== "admin") throw problem("projectRecoveryOwnerOnly");
    const policy = incident.policyRevision == null ? null : await require("./ai-automation").assistantPolicy(scope, incident.policyRevision, db);
    const value = await read(scope, monitorID, db);
    if (!value.key || value.key !== incident.key || (policy && isBuiltInDemo(value.monitor))) throw problem("projectRecoveryStale");
    return policy;
}

/**
 * @param {object} scope Authorized project
 * @param {number} monitorID Selected monitor
 * @param {string|null} key Current incident, or latest result when recovered
 * @returns {Promise<object>} Retained states for this incident
 */
async function history(scope, monitorID, key) {
    const query = (table) => {
        const rows = R.knex(table).where({ project_id: scope.id, monitor_id: monitorID });
        return key ? rows.where({ incident_key: key }) : rows.whereNotNull("incident_key");
    };
    const [code, analysis] = await Promise.all([
        query("project_code_recovery").orderBy("id", "desc").first(),
        query("project_ai_job").orderBy("id", "desc").first(),
    ]);
    return { code, analysis };
}

/**
 * @param {object} scope Authorized project
 * @param {number} monitorID Confirmed incident monitor
 * @returns {object|null} Installed recovery capability, if its policy is readable
 */
function installedTarget(scope, monitorID) {
    try {
        return require("./code-recovery").incidentTarget(scope, monitorID) || null;
    } catch {
        return null;
    }
}

/**
 * @param {number} userID Signed-in reader
 * @param {object} request Current card
 * @returns {Promise<object>} Current mode, one start action, and a retained result
 */
async function progress(userID, request) {
    const scope = await permit(userID, id(request.projectID));
    if (scope.role !== "admin" || scope.owner_id !== userID) return { assistant: null };
    const value = await read(scope, id(request.monitorID));
    const automation = require("./ai-automation");
    const automatic = Boolean(await automation.activeAssistantPolicy(scope));
    const { code, analysis } = await history(scope, value.monitor.id, value.key);
    const action = analysis?.kind === "recovery" && await R.knex("project_site_recovery").where({ ai_job_id: analysis.id }).first();
    const fromCode = code && (!analysis || Number(code.created_at) >= Number(analysis.created_at));
    return { assistant: {
        automatic,
        incidentKey: code || analysis ? null : value.key,
        code: fromCode ? require("./code-recovery").publicJob(code) : null,
        analysis: !fromCode && analysis ? require("./ai-service").publicJob(analysis) : null,
        action: !fromCode && action ? require("./site-recovery").publicJob(action) : null,
    } };
}

/**
 * @param {number} userID Owner of the watched service
 * @param {object} request Exact displayed failure
 * @param {Function} guard Live authorization check
 * @param {number|null} policyRevision Trusted scheduler input, never taken from the browser
 * @returns {Promise<object>} Started or previously retained work
 */
async function start(userID, request, guard, policyRevision = null) {
    const scope = await require("./recovery").owner(userID, id(request.projectID));
    const monitorID = id(request.monitorID);
    const incident = { key: request.incidentKey, policyRevision };
    if (typeof incident.key !== "string" || !/^[a-f0-9]{64}$/.test(incident.key)) throw problem("projectRecoveryStale");
    const previous = await history(scope, monitorID, incident.key);
    if (previous.code || previous.analysis) return progress(userID, request);
    await confirm(scope, monitorID, incident);
    const value = await read(scope, monitorID);
    const target = installedTarget(scope, monitorID);
    const code = require("./code-recovery");
    const waitForRepeat = code.awaitsRepeatedApplicationError(value);
    if (target && (waitForRepeat || code.repairableIncident(value))) {
        try {
            await code.startIncident(userID, request, guard, policyRevision, waitForRepeat);
            return progress(userID, request);
        } catch (error) {
            if (!["projectCodeRecoveryIncidentBudget", "projectAIDailyLimit", "projectRecoveryBlocked", "projectRecoveryExecutor",
                "projectRecoveryNotConfigured", "projectRecoveryFailureRequired", "projectCodeRecoveryExternal"].includes(error.message)) throw error;
        }
    }

    const ai = require("./ai-service");
    const input = { projectID: scope.id, monitorID, kind: "diagnosis" };
    if (target) {
        try {
            await ai.enqueue(userID, { ...input, kind: "recovery", recoveryDriver: "site", targetID: target.id }, guard, null, incident);
            return progress(userID, request);
        } catch (error) {
            if (!fixedUnavailable.has(error.message)) throw error;
        }
    }
    await ai.enqueue(userID, input, guard, null, incident);
    return progress(userID, request);
}

/**
 * @param {object} scope Authorized project
 * @param {object} policy Current full automatic mode
 * @param {Function} stopped Whether the scanner is shutting down
 * @returns {Promise<void>} Start a repair or diagnosis for the next new real incident
 */
async function scan(scope, policy, stopped) {
    const monitors = await R.knex("monitor").where({ user_id: scope.data_user_id, active: 1 }).whereNot({ type: "group" });
    const automation = require("./ai-automation");
    for (const monitor of monitors) {
        if (stopped()) break;
        if (isBuiltInDemo(monitor)) continue;
        const value = await read(scope, monitor.id);
        if (!value.key) continue;
        const previous = await history(scope, monitor.id, value.key);
        if (previous.code || previous.analysis) continue;
        try {
            await start(scope.owner_id, { projectID: scope.id, monitorID: monitor.id, incidentKey: value.key },
                async (db) => {
                    const owner = await require("./recovery").owner(scope.owner_id, scope.id, db);
                    await automation.assistantPolicy(owner, policy.revision, db);
                }, policy.revision);
            break;
        } catch (error) {
            if (["projectAIBusy", "projectAIDailyLimit"].includes(error.message)) break;
            if (!["projectRecoveryStale", "projectRecoveryBlocked", "projectRecoveryFailureRequired", "projectAIEvidenceChanged"].includes(error.message)) throw error;
        }
    }
}

/**
 * @param {Function} stopped Whether the scanner is shutting down
 * @returns {Promise<void>} Queue the exact fixed action after the model recommends it
 */
async function advance(stopped) {
    const rows = await R.knex("project_ai_job").where({ kind: "recovery", status: "completed" })
        .whereNotNull("incident_key").whereNull("incident_finished_at").orderBy("id").limit(5);
    for (const row of rows) {
        if (stopped()) break;
        let errorCode = null;
        try {
            if (!(await R.knex("project_site_recovery").where({ ai_job_id: row.id }).first())) {
                const guard = async (db) => {
                    const scope = await require("./recovery").owner(row.user_id, row.project_id, db);
                    await confirm(scope, row.monitor_id, { key: row.incident_key, policyRevision: row.automation_revision }, db);
                };
                await guard(R.knex);
                await require("./site-recovery").createPlan(row.user_id, { projectID: row.project_id, aiJobID: row.id }, guard, true);
            }
        } catch (error) {
            if (error.message === "projectAIBusy") continue;
            errorCode = /^project[A-Z][A-Za-z]+$/.test(error.message) ? error.message : "projectSiteRecoveryUnavailable";
        }
        await R.knex("project_ai_job").where({ id: row.id }).whereNull("incident_finished_at")
            .update({ incident_finished_at: Date.now(), incident_error: errorCode });
    }
}

module.exports = { incidentKey, confirm, progress, start, scan, advance };
