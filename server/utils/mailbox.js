const isEmail = require("validator/lib/isEmail");

/**
 * Accept only an unambiguous single address. Display names are handled separately.
 * @param {string} address Mailbox without a display name
 * @param {boolean} requireTLD Require a fully qualified domain for managed channels
 * @returns {boolean} Whether the mailbox can be used as-is
 */
function isMailbox(address, requireTLD = true) {
    return (
        typeof address === "string" &&
        !/[\s"(),;<>\\\u0000-\u001f\u007f]/u.test(address) &&
        isEmail(address, { require_tld: requireTLD })
    );
}

/**
 * Parse a notification field once. Never let a mail library reinterpret the original string.
 * @param {string} value Address list, optionally with quoted names
 * @param {string} field Field label safe to show in errors
 * @returns {Array<{name: string, address: string}>} Structured mailboxes
 * @throws {Error} Ambiguous or invalid addresses
 */
function mailboxes(value, field) {
    if (value === null || value === undefined || value === "") {
        return [];
    }
    const error = new Error("Invalid SMTP " + field + " address");
    if (typeof value !== "string" || /[\u0000-\u001f\u007f]/.test(value)) {
        throw error;
    }

    const result = [];
    let start = 0;
    let quoted = false;
    for (let i = 0; i <= value.length; i++) {
        if (value[i] === '"') {
            quoted = !quoted;
        }
        if (i !== value.length && (quoted || (value[i] !== "," && value[i] !== ";"))) {
            continue;
        }
        const item = value.slice(start, i).trim();
        start = i + 1;
        if (!item) {
            continue;
        }
        const bracket = item.indexOf("<");
        let name = "";
        let address = item;
        if (bracket !== -1) {
            name = item.slice(0, bracket).trim();
            if (name.startsWith('"') && name.endsWith('"') && name.length >= 2) {
                name = name.slice(1, -1);
            }
            if (!item.endsWith(">") || /["@<>]/.test(name)) {
                throw error;
            }
            address = item.slice(bracket + 1, -1).trim();
        }
        if (quoted || !isMailbox(address, false)) {
            throw error;
        }
        result.push({ name, address });
    }
    return result;
}

module.exports = { isMailbox, mailboxes };
