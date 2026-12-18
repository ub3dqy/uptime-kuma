exports.up = async function (knex) {
    await knex.schema.alterTable("project_code_recovery", (table) => {
        table.string("incident_key", 64).nullable();
        table.integer("selection_id").unsigned().nullable().references("id").inTable("project_ai_job").onDelete("RESTRICT");
        table.unique(["project_id", "monitor_id", "incident_key"], "code_recovery_incident_unique");
    });
};

exports.down = async function () {
    throw new Error("Restore the pre-update backup to preserve incident repair authorizations and history.");
};
