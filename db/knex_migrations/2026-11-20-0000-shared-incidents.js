exports.up = async (knex) => {
    await knex.schema.createTable("project_incident", (table) => {
        table.increments("id");
        table.integer("project_id").unsigned().notNullable().references("id").inTable("project").onDelete("RESTRICT");
        // Preserve saved evidence when a monitor is removed.
        table.integer("root_monitor_id").unsigned().notNullable();
        table.string("root_name", 255).notNullable();
        table.string("opened_at", 23).notNullable();
        table.string("closed_at", 23).nullable();
        table.unique(["project_id", "root_monitor_id", "opened_at"], "project_incident_episode");
        table.index(["project_id", "closed_at", "opened_at"], "project_incident_history");
    });
    await knex.schema.createTable("project_incident_member", (table) => {
        table
            .integer("incident_id")
            .unsigned()
            .notNullable()
            .references("id")
            .inTable("project_incident")
            .onDelete("CASCADE");
        table.integer("monitor_id").unsigned().notNullable();
        table.string("monitor_name", 255).notNullable();
        table.string("down_at", 23).notNullable();
        table.string("recovered_at", 23).nullable();
        table.primary(["incident_id", "monitor_id"]);
        table.index(["monitor_id", "recovered_at"], "project_incident_monitor");
    });
};

exports.down = async () => {
    throw new Error("Restore the complete pre-update backup to preserve incident history.");
};
