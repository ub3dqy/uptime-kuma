<template>
    <section class="ws-project-panel" aria-labelledby="shared-incidents-title" data-testid="shared-incidents">
        <h2 id="shared-incidents-title">{{ $t("projectTab_incidents") }}</h2>
        <p v-if="error" class="ws-form-error" role="alert">{{ $t(error) }}</p>
        <p v-else-if="loading && incidents === null" class="ws-channel-note" role="status">
            {{ $t("projectLoading") }}
        </p>
        <template v-else-if="incidents">
            <template v-if="!cards.length">
                <p class="ws-channel-note">{{ $t("projectSharedIncidentEmpty") }}</p>
                <p v-if="canConfigure" class="ws-channel-note">{{ $t("projectSharedIncidentSetup") }}</p>
            </template>
            <div v-else class="shared-incidents-list">
                <article
                    v-for="incident in cards"
                    :key="incident.id"
                    :aria-labelledby="'shared-incident-' + incident.id"
                    class="ws-incident"
                    :class="incident.state.border"
                    data-testid="shared-incident"
                >
                    <div class="shared-incident-heading">
                        <div>
                            <h3 :id="'shared-incident-' + incident.id">{{ incident.name }}</h3>
                            <p v-if="incident.root" class="ws-channel-note">
                                {{ $t("projectSharedIncidentSource") }} ·
                                {{ $t(incident.root.label) }}
                                <time v-if="incident.root.when" :datetime="incident.root.when.iso">
                                    · {{ $t(incident.root.timeLabel, { time: incident.root.when.text }) }}
                                </time>
                            </p>
                        </div>
                        <span class="ws-state" :class="incident.state.color">
                            <span />
                            {{ $t(incident.state.label) }}
                        </span>
                    </div>
                    <dl class="ws-incident-facts">
                        <div v-if="incident.opened">
                            <dt>{{ $t("projectSharedIncidentStarted") }}</dt>
                            <dd>
                                <time :datetime="incident.opened.iso">{{ incident.opened.text }}</time>
                            </dd>
                        </div>
                        <div v-if="incident.closed">
                            <dt>{{ $t("projectSharedIncidentEnded") }}</dt>
                            <dd>
                                <time :datetime="incident.closed.iso">{{ incident.closed.text }}</time>
                            </dd>
                        </div>
                    </dl>
                    <h4>{{ $t("projectSharedIncidentAffected") }}</h4>
                    <ul class="shared-incident-members">
                        <li v-for="site in incident.sites" :key="site.monitorID" data-testid="shared-incident-site">
                            <strong>{{ site.name }}</strong>
                            <span class="ws-state" :class="site.color">
                                <span />
                                {{ $t(site.label) }}
                            </span>
                            <time v-if="site.when" class="ws-channel-note" :datetime="site.when.iso">
                                {{ $t(site.timeLabel, { time: site.when.text }) }}
                            </time>
                        </li>
                    </ul>
                </article>
            </div>
        </template>
    </section>
</template>

<script>
import { projectRequest } from "../project-workflow";

const statusOrder = ["down", "unknown", "recovered"];
const statusDisplay = {
    down: { color: "ws-state-down", timeLabel: "projectSharedIncidentDownSince" },
    unknown: { color: "ws-state-pending", timeLabel: "projectSharedIncidentLastFailure" },
    recovered: { color: "ws-state-up", timeLabel: "projectSharedIncidentRecoveredAt" },
};
const incidentStatus = {
    closed: { label: "projectSharedIncidentClosed", color: "ws-state-up" },
    open: { label: "projectSharedIncidentOpen", color: "ws-state-down", border: "ws-incident-down" },
    unknown: {
        label: "projectSharedIncidentStatus_unknown",
        color: "ws-state-pending",
        border: "ws-incident-pending",
    },
};

export default {
    props: {
        projectId: { type: Number, required: true },
        timeZone: { type: String, required: true },
        canConfigure: { type: Boolean, default: false },
    },
    data() {
        return {
            incidents: null,
            loading: false,
            error: "",
            generation: 0,
            clock: null,
        };
    },
    computed: {
        timeFormat() {
            return new Intl.DateTimeFormat(this.$i18n.locale, {
                dateStyle: "short",
                timeStyle: "short",
                timeZone: this.timeZone,
            });
        },
        cards() {
            return (this.incidents || []).map((incident) => {
                const members = incident.members.map(this.memberDisplay);
                const hasFailure = members.some((member) => member.status === "down");
                const state = incident.closedAt ? "closed" : hasFailure ? "open" : "unknown";
                return {
                    id: incident.id,
                    name: incident.name,
                    state: incidentStatus[state],
                    opened: this.displayTime(incident.openedAt),
                    closed: this.displayTime(incident.closedAt),
                    root: members.find((member) => member.monitorID === incident.rootMonitorID),
                    sites: members
                        .filter((member) => member.monitorID !== incident.rootMonitorID)
                        .sort((a, b) => statusOrder.indexOf(a.status) - statusOrder.indexOf(b.status)),
                };
            });
        },
    },
    watch: {
        projectId: "reload",
        "$root.socket.connected": "reload",
        "$root.socket.token": "reload",
        "$root.username": "reload",
        "$root.loggedIn": "reload",
    },
    mounted() {
        this.load();
        this.clock = setInterval(() => this.load(), 5000);
    },
    beforeUnmount() {
        clearInterval(this.clock);
        this.generation++;
    },
    methods: {
        /** @returns {void} Discard the previous project's data and invalidate its pending reply. */
        reload() {
            this.generation++;
            this.loading = false;
            this.incidents = null;
            this.error = "";
            this.load();
        },
        /** @returns {Promise<void>} Read only the currently authorized project's incidents. */
        async load() {
            if (!this.$root.loggedIn || !this.$root.socket.connected || this.loading) {
                return;
            }
            const generation = this.generation;
            this.loading = true;
            try {
                const result = await projectRequest(this.$root, "projectSharedIncidents", {
                    projectID: this.projectId,
                });
                if (generation === this.generation) {
                    this.incidents = result.incidents;
                    this.error = "";
                }
            } catch (error) {
                if (generation === this.generation) {
                    this.incidents = null;
                    this.error = error.message;
                }
            } finally {
                if (generation === this.generation) {
                    this.loading = false;
                }
            }
        },
        /**
         * @param {object} member Saved incident member
         * @returns {object} Readable incident status with its observed time
         */
        memberDisplay(member) {
            const { status } = member;
            return {
                ...member,
                ...statusDisplay[status],
                label: "projectSharedIncidentStatus_" + status,
                when: this.displayTime(status === "recovered" ? member.recoveredAt : member.downAt),
            };
        },
        /**
         * @param {string|number|null} value UTC database timestamp
         * @returns {object|null} Project-local display value and UTC machine-readable time
         */
        displayTime(value) {
            if (value == null) {
                return null;
            }
            const date = new Date(
                typeof value === "string" && value.includes(" ") ? value.replace(" ", "T") + "Z" : value
            );
            return Number.isNaN(date.valueOf())
                ? null
                : { iso: date.toISOString(), text: this.timeFormat.format(date) };
        },
    },
};
</script>

<style scoped>
.shared-incidents-list {
    display: grid;
    gap: 1rem;
}

.shared-incidents-list > article {
    margin: 0;
    box-shadow: none;
}

.shared-incident-heading {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    align-items: start;
    justify-content: space-between;
}

.shared-incident-heading > div {
    min-width: 0;
    overflow-wrap: anywhere;
}

.shared-incident-members {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0;
    list-style: none;
}

.shared-incident-members > li {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    align-items: center;
    min-width: 0;
    padding-block: 0.375rem;
    overflow-wrap: anywhere;
}

.shared-incident-members strong {
    flex-basis: min(100%, 14rem);
}

.shared-incident-members time {
    margin: 0;
}
</style>
