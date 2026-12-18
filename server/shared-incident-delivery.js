const { createHash } = require("node:crypto");
const { observationTime } = require("../src/overview-state.ts");
const { managedAlertConfig } = require("./managed-alert-config");
const { readNotificationConfig } = require("./notification-config");
const { read, correlationWindow } = require("./projects/shared-incidents");
const escalation = require("./notification-escalation");

const checkInterval = 10_000;
const claimInterval = 30_000;

/**
 * @param {object} job Queued notification
 * @returns {string|null} Canonical time of a real down/up job
 */
function eventTime(job) {
    const match = /^heartbeat:(\d+):(.+):([01])$/.exec(job.event_key);
    if (!match || Number(match[1]) !== job.monitor_id || (match[3] === "0" ? "down" : "up") !== job.kind) {
        return null;
    }
    const ms = observationTime(match[2]);
    return ms === null ? null : new Date(ms).toISOString().replace("T", " ").slice(0, -1);
}

/**
 * @param {object} db Enqueue transaction
 * @param {number|null} projectID Notification project
 * @param {object} job Scheduled event and channel
 * @param {number} now Clock in UTC milliseconds
 * @returns {Promise<number>} Send time allowing the source failure to be confirmed
 */
async function nextAttempt(db, projectID, job, now) {
    if (!projectID || job.kind !== "down" || !eventTime(job)) {
        return now;
    }
    const source = await db("project_dependency as dep")
        .join("monitor_notification as route", "route.monitor_id", "dep.depends_on")
        .join("monitor as m", "m.id", "dep.depends_on")
        .where({
            "dep.project_id": projectID,
            "dep.monitor_id": job.monitor_id,
            "route.notification_id": job.notification_id,
            "m.active": 1,
        })
        .first("dep.depends_on");
    return source ? now + correlationWindow : now;
}

/**
 * @param {object} db Current connection
 * @param {object} job Notification event
 * @param {number} projectID Notification project
 * @returns {Promise<object|null>} Durable shared incident associated with this observation
 */
async function incidentForJob(db, job, projectID) {
    const time = eventTime(job);
    if (!projectID || !time) {
        return null;
    }
    const rows = db("project_incident as i")
        .join("project_incident_member as m", "m.incident_id", "i.id")
        .where({ "i.project_id": projectID, "m.monitor_id": job.monitor_id });
    if (job.kind === "down") {
        rows.where("m.down_at", "<=", time).where((query) =>
            query.whereNull("m.recovered_at").orWhere("m.recovered_at", ">", time)
        );
    } else {
        rows.where("m.recovered_at", time);
    }
    const matches = await rows.select("i.id", "i.root_monitor_id", "i.opened_at").limit(10);
    const source = matches.find(
        (candidate) => candidate.root_monitor_id === job.monitor_id && candidate.opened_at === time
    );
    const selected = source || (matches.length === 1 ? matches[0] : null);
    return selected ? read(db, selected.id) : null;
}

/**
 * @param {object} db Current connection
 * @param {object} incident Shared incident
 * @param {number} notificationID Channel
 * @returns {Promise<boolean>} Whether the source and a linked site share this recipient
 */
async function sourceSharesRoute(db, incident, notificationID) {
    return Boolean(
        await db("project_dependency as dep")
            .join("monitor_notification as route", "route.monitor_id", "dep.monitor_id")
            .join("monitor as child", "child.id", "dep.monitor_id")
            .where({
                "dep.project_id": incident.projectID,
                "dep.depends_on": incident.rootMonitorID,
                "route.notification_id": notificationID,
                "child.user_id": incident.ownerID,
            })
            .first("dep.monitor_id")
    );
}

/**
 * @param {object} db Current connection
 * @param {object} incident Shared incident
 * @param {number} notificationID Channel
 * @returns {Promise<object[]>} Authorized incident members for this recipient
 */
async function visibleMembers(db, incident, notificationID) {
    const routes = await db("monitor_notification as route")
        .join("monitor as m", "m.id", "route.monitor_id")
        .where({ "route.notification_id": notificationID, "m.user_id": incident.ownerID })
        .whereIn(
            "m.id",
            incident.members.map((member) => member.monitorID)
        )
        .pluck("m.id");
    const visible = new Set(routes);
    return incident.members.filter((member) => visible.has(member.monitorID));
}

/**
 * @param {object} incident Shared incident
 * @param {object[]} members Members assigned to the current channel
 * @param {string} locale Channel language
 * @returns {string} Bounded plain text without raw responses or monitor URLs
 */
function message(incident, members, locale) {
    const ru = locale === "ru";
    const trimName = (value) =>
        String(value || "")
            .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ")
            .slice(0, 96);
    const root = members.find((member) => member.monitorID === incident.rootMonitorID);
    const states = ru
        ? { down: "Не работают", recovered: "Восстановились", unknown: "Нет подтверждения" }
        : { down: "Down", recovered: "Restored", unknown: "Unconfirmed" };
    const sourceState = ru ? { down: "недоступен", recovered: "работает", unknown: "нет подтверждения" } : states;
    const resolved = members.every((member) => member.status === "recovered");
    const heading = ru
        ? resolved
            ? "Работа восстановлена"
            : "Сбой общей зависимости"
        : resolved
          ? "Services restored"
          : "Shared dependency failure";
    const groups = Object.entries(states).flatMap(([state, label]) => {
        const sites = members.filter((member) => member.monitorID !== root?.monitorID && member.status === state);
        if (!sites.length) {
            return [];
        }
        const shown = sites.slice(0, 11).map((site) => "• " + trimName(site.name));
        if (sites.length > shown.length) {
            shown.push(ru ? `… и ещё ${sites.length - shown.length}` : `… and ${sites.length - shown.length} more`);
        }
        return ["", `${label} (${sites.length})`, ...shown];
    });
    return [
        heading,
        (ru ? "Источник: " : "Source: ") + trimName(incident.name) + " · " + sourceState[root?.status ?? "unknown"],
        `UTC: ${incident.openedAt}`,
        ...groups,
    ].join("\n");
}

/**
 * @param {object} db Current connection
 * @param {object} incident Shared incident
 * @param {object} job Current notification
 * @returns {Promise<object|null>} Root job and its delivery binding for the matching recipient
 */
async function findRoute(db, incident, job) {
    return db("project_incident_delivery as route")
        .join("notification_delivery as root", "root.id", "route.delivery_id")
        .where({
            "route.incident_id": incident.id,
            "route.notification_id": job.notification_id,
            "root.revision": job.revision,
        })
        .first("route.*", "root.status", "root.monitor_id", "root.user_id", "root.revision", "root.next_attempt_at");
}

/**
 * @param {object} db Current connection
 * @param {object} root Authorized original source route
 * @param {object} job Current notification
 * @param {object|null} ack Active acknowledgement on the current job
 * @returns {Promise<boolean>} Whether the source acknowledgement and backup cover this site
 */
async function equivalentBackup(db, root, job, ack) {
    if (!ack) {
        return true;
    }
    const rootAlert = await escalation.activeAlert(db, {
        ...root,
        id: root.delivery_id,
        notification_id: job.notification_id,
    });
    if (!rootAlert) {
        return false;
    }
    const rules = await db("monitor_alert_rule")
        .whereIn("monitor_id", [root.monitor_id, job.monitor_id])
        .whereIn("revision", [rootAlert.rule_revision, ack.rule_revision])
        .select("monitor_id", "revision", "email_id", "email_revision");
    const sourceRule = rules.find(
        (rule) => rule.monitor_id === root.monitor_id && rule.revision === rootAlert.rule_revision
    );
    const siteRule = rules.find((rule) => rule.monitor_id === job.monitor_id && rule.revision === ack.rule_revision);
    return Boolean(
        sourceRule &&
        siteRule &&
        sourceRule.email_id === siteRule.email_id &&
        sourceRule.email_revision === siteRule.email_revision
    );
}

/**
 * @param {object} db Current connection
 * @param {object} job Current notification
 * @param {number|null} projectID Notification project
 * @param {object|null} ack Active acknowledgement on the current job
 * @param {number} now Clock in UTC milliseconds
 * @returns {Promise<object|null>} Whether to send the source alert, wait or use the shared message
 */
async function decision(db, job, projectID, ack, now) {
    if (!projectID || !["up", "down"].includes(job.kind)) {
        return null;
    }
    const incident = await incidentForJob(db, job, projectID);
    if (!incident || incident.ownerID !== job.user_id) {
        return null;
    }
    const members = await visibleMembers(db, incident, job.notification_id);
    if (
        !members.some((member) => member.monitorID === incident.rootMonitorID) ||
        !members.some((member) => member.monitorID === job.monitor_id)
    ) {
        return null;
    }
    const root = await findRoute(db, incident, job);
    if (
        job.kind === "down" &&
        job.monitor_id === incident.rootMonitorID &&
        eventTime(job) === incident.openedAt &&
        (!root || root.delivery_id === job.id) &&
        (members.length > 1 || (await sourceSharesRoute(db, incident, job.notification_id)))
    ) {
        return { incident, members };
    }
    if (members.length > 1 && root?.message_id && !root.edit_failed && (await equivalentBackup(db, root, job, ack))) {
        return { covered: true };
    }
    if (members.length > 1) {
        const sourceJob =
            root ||
            (await db("notification_delivery")
                .where({
                    notification_id: job.notification_id,
                    revision: job.revision,
                    monitor_id: incident.rootMonitorID,
                    kind: "down",
                })
                .whereIn("event_key", [
                    `heartbeat:${incident.rootMonitorID}:${incident.openedAt}:0`,
                    `heartbeat:${incident.rootMonitorID}:${incident.openedAt.replace(/\.000$/, "")}:0`,
                ])
                .first("status", "next_attempt_at"));
        const canStillWait = now - Number(job.created_at) < correlationWindow + 15_000;
        if (
            (!sourceJob && canStillWait) ||
            sourceJob?.status === "sending" ||
            (sourceJob?.status === "queued" && (canStillWait || Number(sourceJob.next_attempt_at) <= now))
        ) {
            return { defer: true };
        }
    }
    return null;
}

/**
 * @param {object} db Current connection
 * @param {object} incident Shared incident
 * @param {object} job Original notification
 * @returns {Promise<boolean>} Whether this is the only initial send for this recipient
 */
async function reserve(db, incident, job) {
    const key = { incident_id: incident.id, notification_id: job.notification_id };
    await db("project_incident_delivery")
        .insert({ ...key, delivery_id: job.id })
        .onConflict(Object.keys(key))
        .ignore();
    return Boolean(
        await db("project_incident_delivery")
            .where({ ...key, delivery_id: job.id })
            .first("delivery_id")
    );
}

/**
 * @param {object} db Outbox update transaction
 * @param {object} job Original notification
 * @param {number} messageID Telegram message ID
 * @param {string} payload Accepted plain-text summary
 * @param {number} now Clock in UTC milliseconds
 * @returns {Promise<void>} Persist the accepted identity alongside the outbox status
 */
async function submitted(db, job, messageID, payload, now) {
    await db("project_incident_delivery")
        .where({ delivery_id: job.id })
        .update({
            message_id: messageID,
            payload_hash: digest(payload),
            next_check_at: now,
        });
}

/**
 * @param {string} text Plain-text snapshot
 * @returns {string} Snapshot identity
 */
function digest(text) {
    return createHash("sha256").update(text).digest("hex");
}

/**
 * @param {object} db Current connection
 * @param {object} event Original notification
 * @returns {Promise<object|null>} Current summary for the original fallback email
 */
async function fallback(db, event) {
    const route = await db("project_incident_delivery").where({ delivery_id: event.id }).first();
    if (!route) {
        return null;
    }
    const incident = await read(db, route.incident_id);
    if (!incident || incident.ownerID !== event.user_id) {
        return { irrelevant: true };
    }
    const members = await visibleMembers(db, incident, event.notification_id);
    if (members.length === 1 && members[0].monitorID === event.monitor_id) {
        // A source-only alert used the ordinary payload and retains ordinary fallback rules.
        return null;
    }
    return members.some((member) => member.monitorID === event.monitor_id) &&
        members.some((member) => member.status === "down")
        ? { incident, members }
        : { irrelevant: true };
}

/**
 * @param {object} db Current connection
 * @param {number} now Clock in UTC milliseconds
 * @param {Function} edit Telegram transport
 * @param {Function} failureFor Safe provider error classifier
 * @returns {Promise<void>} Reconcile at most one due edit without creating another notification
 */
async function editOne(db, now, edit, failureFor) {
    const route = await db("project_incident_delivery")
        .where("next_check_at", "<=", now)
        .orderBy("next_check_at")
        .orderBy("delivery_id")
        .first();
    if (!route) {
        return;
    }
    const owned = await db("project_incident_delivery")
        .where({ delivery_id: route.delivery_id, next_check_at: route.next_check_at })
        .update({ next_check_at: now + claimInterval });
    if (!owned) {
        return;
    }
    const update = (changes) =>
        db("project_incident_delivery")
            .where({ delivery_id: route.delivery_id, next_check_at: now + claimInterval })
            .update(changes);
    const job = await db("notification_delivery").where({ id: route.delivery_id, status: "submitted" }).first();
    const incident = await read(db, route.incident_id);
    const currentChannel = () =>
        db("notification")
            .where({ id: route.notification_id, user_id: job.user_id, delivery_revision: job.revision, active: 1 })
            .first();
    if (!job || !incident || incident.ownerID !== job.user_id) {
        await update({ next_check_at: null, edit_failed: true });
        return;
    }
    const row = await currentChannel();
    const members = await visibleMembers(db, incident, route.notification_id);
    if (
        !row ||
        JSON.parse(row.config).projectEncryption?.projectID !== incident.projectID ||
        !members.some((member) => member.monitorID === incident.rootMonitorID)
    ) {
        await update({ next_check_at: null, edit_failed: true });
        return;
    }
    const config = managedAlertConfig(readNotificationConfig(row));
    if (config.type !== "telegram") {
        await update({ next_check_at: null, edit_failed: true });
        return;
    }
    const payload =
        members.length === 1 && route.payload_hash === digest(job.payload)
            ? job.payload
            : message(incident, members, config.locale);
    const hash = digest(payload);
    if (hash !== route.payload_hash) {
        try {
            const ack = !job.confirmed_at && await escalation.activeAlert(db, job);
            if (!(await currentChannel())) {
                await update({ next_check_at: null, edit_failed: true });
                return;
            }
            await edit({ ...config, telegramAlertToken: ack?.token }, payload, Number(route.message_id));
        } catch (error) {
            const failure = failureFor(error);
            const retry = error?.telegramRejected !== true && (failure.retry || failure.uncertain);
            await update({ next_check_at: retry ? now + Math.max(30_000, failure.delay) : null, edit_failed: !retry });
            return;
        }
    }
    await update({ payload_hash: hash, next_check_at: incident.closedAt ? null : now + checkInterval });
}

module.exports = { decision, editOne, fallback, message, nextAttempt, reserve, submitted };
