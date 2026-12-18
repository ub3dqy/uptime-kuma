<template>
    <section class="pm-assistant-mode" data-testid="ai-automation" aria-labelledby="assistant-mode-title">
        <h3 id="assistant-mode-title">{{ $t("assistantModeTitle") }}</h3>
        <p v-if="error" class="ws-form-error" role="alert">{{ $t(error) }}</p>
        <p v-if="notice" class="ws-channel-note" role="status">{{ $t(notice) }}</p>
        <p v-if="settings.mode === 'automatic' && !settings.active" class="ws-channel-note" role="status">
            {{ $t("assistantModePaused") }}
        </p>
        <form v-if="loaded" @submit.prevent="save">
            <fieldset class="pm-assistant-modes" :disabled="busy || !settings.canSetMode">
                <legend class="visually-hidden">{{ $t("assistantModeTitle") }}</legend>
                <label v-for="option in modes" :key="option" :class="{ selected: mode === option }">
                    <input
                        v-model="mode"
                        type="radio"
                        name="assistant-mode"
                        :value="option"
                        :disabled="option === 'automatic' && !connected"
                    />
                    <span>
                        <strong>{{ $t(`assistantMode_${option}`) }}</strong>
                        <small>
                            {{
                                $t(
                                    option === "automatic" && !connected
                                        ? "assistantModeNeedsConnection"
                                        : `assistantModeHelp_${option}`
                                )
                            }}
                        </small>
                    </span>
                </label>
            </fieldset>
            <details v-if="mode === 'automatic' && settings.canSetMode" class="pm-fold pm-assistant-limit">
                <summary>{{ $t("assistantModeLimit", { count: dailyLimit }) }}</summary>
                <label>
                    {{ $t("premiumAutoDailyLimit") }}
                    <input v-model.number="dailyLimit" class="form-control" type="number" min="1" max="50" required />
                </label>
            </details>
            <div v-if="changed && settings.canSetMode" class="pm-assistant-mode-actions">
                <label v-if="mode === 'automatic'">
                    {{ $t("Current Password") }}
                    <input
                        v-model="password"
                        class="form-control"
                        type="password"
                        autocomplete="current-password"
                        maxlength="1024"
                        required
                    />
                </label>
                <button
                    class="ws-button ws-button-primary"
                    type="submit"
                    :disabled="busy || (mode === 'automatic' && !password)"
                >
                    {{ $t(mode === "automatic" ? "assistantEnableAutomatic" : "assistantEnableManual") }}
                </button>
                <p v-if="mode === 'automatic'" class="ws-channel-note">{{ $t("assistantModeConsent") }}</p>
            </div>
        </form>
    </section>
</template>

<script>
import { projectRequest } from "../project-workflow";

export default {
    props: {
        projectId: { type: Number, required: true },
        connected: { type: Boolean, required: true },
    },
    data() {
        return {
            modes: ["manual", "automatic"],
            settings: {},
            loaded: false,
            mode: "manual",
            dailyLimit: 3,
            password: "",
            busy: false,
            error: "",
            notice: "",
            generation: 0,
        };
    },
    computed: {
        changed() {
            return (
                this.mode !== this.settings.mode ||
                (this.mode === "automatic" && (!this.settings.active || this.dailyLimit !== this.settings.dailyLimit))
            );
        },
    },
    watch: {
        projectId: "reload",
        "$root.username": "reload",
        "$root.loggedIn": "reload",
        "$root.socket.connected": "reload",
    },
    mounted() {
        this.reload();
    },
    beforeUnmount() {
        this.clear();
    },
    methods: {
        /** @returns {void} Clear scope-specific credentials and state. */
        clear() {
            this.generation++;
            this.loaded = false;
            this.settings = {};
            this.password = "";
            this.error = "";
            this.notice = "";
            this.busy = false;
        },
        /** @returns {Promise<void>} Load the current owner's run mode. */
        async reload() {
            this.clear();
            if (!this.$root.loggedIn || !this.$root.socket.connected) return;
            const generation = this.generation;
            try {
                const { settings } = await projectRequest(this.$root, "projectAIAutomationGet", {
                    projectID: this.projectId,
                });
                if (generation !== this.generation) return;
                this.settings = settings;
                this.mode = settings.mode;
                this.dailyLimit = settings.dailyLimit;
                this.loaded = true;
            } catch (error) {
                if (generation === this.generation) this.error = error.message;
            }
        },
        /** @returns {Promise<void>} Save the explicit one-time authorization for the selected mode. */
        async save() {
            if (this.busy || !this.changed) return;
            const generation = this.generation;
            const password = this.password;
            this.password = "";
            this.busy = true;
            this.error = "";
            this.notice = "";
            try {
                const { settings } = await projectRequest(this.$root, "projectAIAutomationSave", {
                    projectID: this.projectId,
                    revision: this.settings.revision,
                    mode: this.mode,
                    dailyLimit: this.dailyLimit,
                    consent: this.mode === "automatic",
                    currentPassword: password,
                });
                if (generation !== this.generation) return;
                this.settings = settings;
                this.notice = `assistantModeSaved_${settings.mode}`;
            } catch (error) {
                if (generation === this.generation) this.error = error.message;
            } finally {
                if (generation === this.generation) this.busy = false;
            }
        },
    },
};
</script>
