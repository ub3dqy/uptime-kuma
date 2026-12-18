const { R } = require("redbean-node");
const { DOWN, UP } = require("../../src/util");
const { currentServiceState, observationTime } = require("../../src/overview-state.ts");
const { id, permit } = require("./access");
const { parentIsInactive } = require("./store");

const correlationWindow = 60000;
const historyLimit = 50;

/**
 * @param {string} value Saved heartbeat time
 * @returns {string|null} Consistent UTC timestamp on both supported databases
 */
function timestamp(value) {
    const milliseconds = observationTime(value);
    return milliseconds === null ? null : new Date(milliseconds).toISOString().slice(0, 23).replace("T", " ");
}

/**
 * @param {object} db Connection or transaction
 * @param {number} ownerID Project data owner
 * @returns {Promise<Map>} Current scoped monitor/ancestor metadata
 */
async function monitorsFor(db, ownerID) {
    const rows = await db("monitor")
        .where({ user_id: ownerID })
        .select("id", "name", "type", "active", "parent", "interval", "timeout");
    return new Map(rows.map((monitor) => [monitor.id, monitor]));
}

/**
 * @param {object} db Connection or transaction
 * @param {Map} monitors Current monitors and ancestors from the same scope
 * @param {number[]} monitorIDs Monitor checks relevant to this operation
 * @param {number} now UTC milliseconds
 * @returns {Promise<Map>} Current saved observations and their displayed states
 */
async function checkStates(db, monitors, monitorIDs, now) {
    const relevant = [...new Set(monitorIDs)].filter((monitorID) => {
        const monitor = monitors.get(monitorID);
        return monitor?.active && monitor.type !== "group" && !parentIsInactive(monitor, monitors);
    });
    const states = new Map();
    // Match the workspace's retained-observation query. Keep each indexed
    // range bounded before combining them and stay below SQLite's UNION limit.
    for (let offset = 0; offset < relevant.length; offset += 200) {
        const ranges = relevant
            .slice(offset, offset + 200)
            .map((monitorID) =>
                db
                    .select("*")
                    .from(
                        db("heartbeat")
                            .where({ monitor_id: monitorID })
                            .select("id", "monitor_id", "time", "status", "check_session")
                            .orderBy("time", "desc")
                            .orderBy("id", "desc")
                            .limit(1)
                            .as("incident_latest")
                    )
            );
        for (const latest of await db.unionAll(ranges)) {
            if (latest.check_session) {
                const monitor = monitors.get(latest.monitor_id);
                states.set(monitor.id, currentServiceState(monitor, [latest], now));
            }
        }
    }
    return states;
}

/**
 * @param {object} db Connection or transaction
 * @param {object} latest Latest observation in a current check session
 * @param {string} since Earliest relevant UTC timestamp
 * @returns {Promise<object|undefined>} Most recent definitive transition in this session
 */
function lastTransition(db, latest, since) {
    if (!latest?.check_session) return undefined;
    return db("heartbeat")
        .where({ monitor_id: latest.monitor_id, check_session: latest.check_session, important: true })
        .whereIn("status", [DOWN, UP])
        .where("time", ">=", since)
        .orderBy("time", "desc")
        .orderBy("id", "desc")
        .first("id", "time", "status");
}

/**
 * @param {object} db Project-locked transaction
 * @param {number} projectID Current project
 * @param {number} rootID Source with a confirmed current failure
 * @returns {Promise<object|undefined>} Source incident still eligible for new members
 */
function openRoot(db, projectID, rootID) {
    return db("project_incident as incident")
        .join("project_incident_member as source", function () {
            this.on("source.incident_id", "=", "incident.id").andOn(
                "source.monitor_id",
                "=",
                "incident.root_monitor_id"
            );
        })
        .where({ "incident.project_id": projectID, "incident.root_monitor_id": rootID })
        .whereNull("incident.closed_at")
        .whereNull("source.recovered_at")
        .orderBy("incident.id", "desc")
        .first("incident.*");
}

/**
 * @param {object} db Project-locked transaction
 * @param {object} incident Eligible source incident
 * @param {object} monitor Confirmed dependent check
 * @param {string} downAt Timestamp of its observed failure
 * @returns {Promise<boolean>} The incident gained a newly affected member
 */
async function attach(db, incident, monitor, downAt) {
    const affected = await db("project_incident_member as member")
        .join("project_incident as incident", "incident.id", "member.incident_id")
        .where({ "incident.project_id": incident.project_id, "member.monitor_id": monitor.id })
        .whereNot("incident.root_monitor_id", monitor.id)
        .whereNull("member.recovered_at")
        .first("member.incident_id");
    if (affected) return false;

    const key = { incident_id: incident.id, monitor_id: monitor.id };
    const saved = await db("project_incident_member").where(key).first("recovered_at");
    if (saved && (!saved.recovered_at || downAt <= saved.recovered_at)) return false;
    const values = { monitor_name: monitor.name, down_at: downAt, recovered_at: null };
    if (saved) {
        await db("project_incident_member").where(key).update(values);
    } else {
        await db("project_incident_member").insert({ ...key, ...values });
    }
    return true;
}

/**
 * @param {object} db Project-locked transaction
 * @param {number} projectID Current project
 * @param {number} monitorID Confirmed dependent failure
 * @param {Map} states Current observations
 * @param {object[]} links Direct source links for this dependent
 * @returns {Promise<object|undefined>} The one failed direct source, provided its incident is tracked
 */
async function unmatchedSource(db, projectID, monitorID, states, links) {
    const down = links.filter((link) => link.monitor_id === monitorID && states.get(link.depends_on)?.state === "down");
    // Several sources can be genuinely broken. Do not assign a cause arbitrarily.
    if (down.length !== 1) return undefined;
    return openRoot(db, projectID, down[0].depends_on);
}

/**
 * @param {object} db Project-locked transaction
 * @param {object} incident Active source incident
 * @param {object[]} dependencies Direct dependent links
 * @param {object[]} links Direct links that could explain the dependents
 * @param {Map} monitors Current scoped monitors
 * @param {Map} states Current observations
 * @returns {Promise<void>} Recover the grouping order when a dependent reported first
 */
async function attachRecent(db, incident, dependencies, links, monitors, states) {
    const threshold = observationTime(incident.opened_at) - correlationWindow;
    const since = timestamp(new Date(threshold).toISOString());
    for (const { monitor_id: monitorID } of dependencies) {
        const state = states.get(monitorID);
        if (state?.state !== "down") continue;
        const source = await unmatchedSource(db, incident.project_id, monitorID, states, links);
        if (source?.id !== incident.id) continue;
        const failure = await lastTransition(db, state.latest, since);
        const downAt = timestamp(failure?.time);
        if (failure?.status === DOWN && downAt && observationTime(downAt) >= threshold) {
            await attach(db, incident, monitors.get(monitorID), downAt);
        }
    }
}

/**
 * @param {object} db Project-locked transaction
 * @param {number} projectID Current project
 * @param {number} monitorID A check with a new positive observation
 * @param {string} recoveredAt Confirmed UTC success
 * @returns {Promise<number[]>} Incidents with at least one confirmed recovery
 */
async function recover(db, projectID, monitorID, recoveredAt) {
    const members = await db("project_incident_member as member")
        .join("project_incident as incident", "incident.id", "member.incident_id")
        .where({ "incident.project_id": projectID, "member.monitor_id": monitorID })
        .whereNull("incident.closed_at")
        .whereNull("member.recovered_at")
        .where("member.down_at", "<", recoveredAt)
        .select("member.incident_id");
    for (const { incident_id: incidentID } of members) {
        await db("project_incident_member").where({ incident_id: incidentID, monitor_id: monitorID }).update({
            recovered_at: recoveredAt,
        });
        const unresolved = await db("project_incident_member")
            .where({ incident_id: incidentID })
            .whereNull("recovered_at")
            .first("monitor_id");
        if (!unresolved) {
            const last = await db("project_incident_member")
                .where({ incident_id: incidentID })
                .max({ time: "recovered_at" })
                .first();
            await db("project_incident").where({ id: incidentID }).update({ closed_at: last.time });
        }
    }
    return members.map((member) => member.incident_id);
}

/**
 * @param {object} monitor Check whose heartbeat was successfully written
 * @param {object} beat The saved transition
 * @returns {Promise<number[]>} IDs that gained a member or recorded a real recovery
 */
async function record(monitor, beat) {
    if (
        !Number.isSafeInteger(beat.id) ||
        beat.id < 1 ||
        !beat.check_session ||
        ![DOWN, UP].includes(beat.status) ||
        (beat.status === DOWN && !beat.important) ||
        monitor.type === "group"
    )
        return [];
    const observedAt = timestamp(beat.time);
    const now = Date.now();
    if (!observedAt || observationTime(observedAt) > now) return [];
    if (beat.status === UP && !beat.important) {
        // Retrying a missed recovery is uncommon. Ordinary successful checks
        // need only an indexed existence lookup when no incident is unresolved.
        const unresolved = await R.knex("project_incident_member")
            .where({ monitor_id: monitor.id })
            .whereNull("recovered_at")
            .first("incident_id");
        if (!unresolved) return [];
    }
    return R.knex.transaction(async (db) => {
        const project = await db("project").where({ data_user_id: monitor.user_id }).forUpdate().first("id");
        if (!project) return [];
        const dependencies = db("project_dependency").where({ project_id: project.id });
        const related =
            beat.status === DOWN
                ? await dependencies
                      .clone()
                      .where((query) => query.where({ monitor_id: monitor.id }).orWhere({ depends_on: monitor.id }))
                      .select("monitor_id", "depends_on")
                : [];
        if (beat.status === DOWN && !related.length) return [];
        const dependents = related.filter((link) => link.depends_on === monitor.id);
        const links = dependents.length
            ? await dependencies
                  .clone()
                  .whereIn("monitor_id", [monitor.id, ...dependents.map((link) => link.monitor_id)])
                  .select("monitor_id", "depends_on")
            : related;
        const monitors = await monitorsFor(db, monitor.user_id);
        const tracked = monitors.get(monitor.id);
        const states = await checkStates(
            db,
            monitors,
            [monitor.id, ...links.flatMap((link) => [link.monitor_id, link.depends_on])],
            now
        );
        const state = states.get(monitor.id);
        if (
            state?.state !== (beat.status === DOWN ? "down" : "up") ||
            state.latest?.check_session !== beat.check_session
        ) {
            return [];
        }
        if (beat.status === UP) {
            if (state.latest.id !== beat.id || timestamp(state.latest.time) !== observedAt) return [];
            return recover(db, project.id, monitor.id, observedAt);
        }
        const transition = await lastTransition(db, state.latest, observedAt);
        if (transition?.id !== beat.id) return [];

        const changed = [];
        const source = await unmatchedSource(db, project.id, monitor.id, states, links);
        if (
            source &&
            observationTime(source.opened_at) - observationTime(observedAt) <= correlationWindow &&
            (await attach(db, source, tracked, observedAt))
        ) {
            changed.push(source.id);
        }

        const current = dependents.length ? await openRoot(db, project.id, monitor.id) : null;
        if (dependents.length && !current) {
            const incident = {
                project_id: project.id,
                root_monitor_id: monitor.id,
                root_name: tracked.name,
                opened_at: observedAt,
            };
            const [incidentID] = await db("project_incident").insert(incident);
            incident.id = incidentID;
            await db("project_incident_member").insert({
                incident_id: incidentID,
                monitor_id: monitor.id,
                monitor_name: tracked.name,
                down_at: observedAt,
            });
            await attachRecent(db, incident, dependents, links, monitors, states);
            changed.push(incidentID);
        }
        return changed;
    });
}

/**
 * @param {object} db Connection or transaction
 * @param {object[]} incidents Scoped saved rows
 * @param {number} ownerID Project data owner
 * @returns {Promise<object[]>} Safe status summaries without URLs, payloads or error messages
 */
async function view(db, incidents, ownerID) {
    if (!incidents.length) return [];
    const members = await db("project_incident_member")
        .whereIn(
            "incident_id",
            incidents.map((incident) => incident.id)
        )
        .orderBy("down_at")
        .orderBy("monitor_id");
    const unresolved = members.filter((member) => !member.recovered_at);
    const current = unresolved.length ? await monitorsFor(db, ownerID) : new Map();
    const states = await checkStates(
        db,
        current,
        unresolved.map((member) => member.monitor_id),
        Date.now()
    );
    const byIncident = new Map();
    for (const member of members) {
        const summaries = byIncident.get(member.incident_id) || [];
        const stillDown = states.get(member.monitor_id)?.state === "down";
        const status = member.recovered_at ? "recovered" : (stillDown && "down") || "unknown";
        summaries.push({
            monitorID: member.monitor_id,
            name: member.monitor_name,
            status,
            downAt: member.down_at,
            recoveredAt: member.recovered_at,
        });
        byIncident.set(member.incident_id, summaries);
    }
    return incidents.map((incident) => ({
        id: incident.id,
        projectID: incident.project_id,
        ownerID,
        rootMonitorID: incident.root_monitor_id,
        name: incident.root_name,
        openedAt: incident.opened_at,
        closedAt: incident.closed_at,
        members: (byIncident.get(incident.id) || []).sort(
            (a, b) =>
                Number(b.monitorID === incident.root_monitor_id) - Number(a.monitorID === incident.root_monitor_id)
        ),
    }));
}

/**
 * @param {object} db Internal connection or transaction
 * @param {number} incidentID Saved incident identifier
 * @returns {Promise<object|null>} Grouped record for an internal notification
 */
async function read(db, incidentID) {
    const incident = await db("project_incident as incident")
        .join("project", "project.id", "incident.project_id")
        .where("incident.id", incidentID)
        .first("incident.*", "project.data_user_id");
    return incident ? (await view(db, [incident], incident.data_user_id))[0] : null;
}

/**
 * @param {number} userID Current viewer
 * @param {number} projectID Project requested by the viewer
 * @returns {Promise<object[]>} Bounded incidents with at least one dependent failure
 */
async function list(userID, projectID) {
    const scope = await permit(userID, id(projectID));
    const incidents = await R.knex("project_incident as incident")
        .where({ "incident.project_id": scope.id })
        .whereExists(function () {
            this.select("member.monitor_id")
                .from("project_incident_member as member")
                .whereColumn("member.incident_id", "incident.id")
                .whereColumn("member.monitor_id", "!=", "incident.root_monitor_id");
        })
        .orderByRaw("CASE WHEN incident.closed_at IS NULL THEN 0 ELSE 1 END")
        .orderBy("incident.opened_at", "desc")
        .orderBy("incident.id", "desc")
        .limit(historyLimit);
    const data = await view(R.knex, incidents, scope.data_user_id);
    await permit(userID, scope.id);
    return data.map(({ projectID: _projectID, ownerID: _ownerID, ...incident }) => incident);
}

module.exports = { record, read, list, correlationWindow };
