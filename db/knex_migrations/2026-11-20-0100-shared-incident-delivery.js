exports.up = async (knex) => {
    await knex.schema.createTable("project_incident_delivery", (table) => {
        table
            .integer("incident_id")
            .unsigned()
            .notNullable()
            .references("id")
            .inTable("project_incident")
            .onDelete("CASCADE");
        table
            .integer("notification_id")
            .unsigned()
            .notNullable()
            .references("id")
            .inTable("notification")
            .onDelete("CASCADE");
        table
            .integer("delivery_id")
            .unsigned()
            .notNullable()
            .unique()
            .references("id")
            .inTable("notification_delivery")
            .onDelete("CASCADE");
        table.primary(["incident_id", "notification_id"]);
        table.bigInteger("message_id").nullable();
        table.string("payload_hash", 64).nullable();
        table.bigInteger("next_check_at").nullable();
        table.boolean("edit_failed").notNullable().defaultTo(false);
        table.index(["next_check_at"]);
    });
};

exports.down = async (knex) => {
    await knex.schema.dropTable("project_incident_delivery");
};
