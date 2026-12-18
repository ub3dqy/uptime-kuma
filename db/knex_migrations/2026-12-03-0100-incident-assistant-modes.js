exports.up = async function (knex) {
    await knex.schema.alterTable("project_ai_automation", (table) => {
        table.string("assistant_mode", 16).nullable();
    });
    await knex.schema.alterTable("project_ai_job", (table) => {
        table.string("incident_key", 64).nullable();
        table.bigInteger("incident_finished_at").nullable();
        table.string("incident_error", 80).nullable();
        table.unique(["project_id", "monitor_id", "incident_key"], "assistant_incident_job_unique");
    });
    await knex.schema.alterTable("project_code_recovery", (table) => {
        table.integer("automation_revision").nullable();
    });
    // Consent to the older read-only scheduler does not authorize unattended changes.
    await knex("project_ai_automation").whereNull("assistant_mode").update({
        assistant_mode: "manual", enabled: 0, authorized_at: null, revision: knex.raw("revision + 1"),
    });
    await knex("project_ai_job").where({ trigger: "automatic", status: "queued" }).update({
        status: "cancelled", error_code: "changed", updated_at: Date.now(),
    });
};

exports.down = async function () {
    throw new Error("Restore the pre-update backup to preserve incident assistant authorizations and results.");
};
