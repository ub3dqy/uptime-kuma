const nodemailer = require("nodemailer");
const { mailboxes } = require("../utils/mailbox");
const NotificationProvider = require("./notification-provider");
const { log } = require("../../src/util");

class SMTP extends NotificationProvider {
    name = "smtp";

    /**
     * @inheritdoc
     */
    async send(notification, msg, monitorJSON = null, heartbeatJSON = null) {
        const okMsg = "Sent Successfully.";

        const from = mailboxes(notification.smtpFrom, "From");
        const to = mailboxes(notification.smtpTo, "To");
        const cc = mailboxes(notification.smtpCC, "Cc");
        const bcc = mailboxes(notification.smtpBCC, "Bcc");
        if (from.length !== 1 || !(to.length || cc.length || bcc.length)) {
            throw new Error("SMTP requires one sender and at least one recipient");
        }

        const config = {
            disableFileAccess: true,
            disableUrlAccess: true,
            host: notification.smtpHost,
            port: notification.smtpPort,
            secure: notification.smtpSecure,
            headers: {},
        };
        if (notification.managedDelivery) {
            Object.assign(config, {
                connectionTimeout: 10000,
                greetingTimeout: 10000,
                socketTimeout: 15000,
                requireTLS: true,
            });
        }

        // Handle TLS/STARTTLS options
        if (!notification.smtpSecure && notification.smtpIgnoreSTARTTLS) {
            // Disable STARTTLS completely for servers that don't support it
            // Connection will remain unencrypted
            log.warn(
                "notification",
                `SMTP notification using unencrypted connection (STARTTLS disabled) to ${notification.smtpHost}:${notification.smtpPort}`
            );
            config.ignoreTLS = true;
        } else {
            // SMTPS (implicit TLS on port 465)
            // or STARTTLS (default behavior for ports 25, 587)
            config.tls = {
                rejectUnauthorized: !notification.smtpIgnoreTLSError || false,
                ...(notification.smtpServerName ? { servername: notification.smtpServerName } : {}),
            };
        }

        // Fix #1129
        if (notification.smtpDkimDomain) {
            config.dkim = {
                domainName: notification.smtpDkimDomain,
                keySelector: notification.smtpDkimKeySelector,
                privateKey: notification.smtpDkimPrivateKey,
                hashAlgo: notification.smtpDkimHashAlgo,
                headerFieldNames: notification.smtpDkimheaderFieldNames,
                skipFields: notification.smtpDkimskipFields,
            };
        }

        // Should fix the issue in https://github.com/louislam/uptime-kuma/issues/26#issuecomment-896373904
        if (notification.smtpUsername || notification.smtpPassword) {
            config.auth = {
                user: notification.smtpUsername,
                pass: notification.smtpPassword,
            };
        }

        // Handle additional headers
        if (notification.smtpAdditionalHeaders) {
            try {
                config.headers = JSON.parse(notification.smtpAdditionalHeaders);
            } catch {
                throw new Error("Invalid JSON in additional SMTP headers");
            }
            if (!config.headers || typeof config.headers !== "object" || Array.isArray(config.headers)) {
                throw new Error("Invalid SMTP headers");
            }
            for (const [name, value] of Object.entries(config.headers)) {
                const values = Array.isArray(value) ? value : [value];
                if (
                    !/^[A-Za-z0-9-]+$/.test(name) ||
                    /^(?:(?:resent-)?(?:from|to|cc|bcc|sender)|return-path)$/i.test(name) ||
                    values.some((item) => typeof item !== "string" || /[\r\n\0]/.test(item))
                ) {
                    throw new Error("Invalid SMTP headers");
                }
            }
        }

        // default values in case the user does not want to template
        let subject = msg;
        let body = msg;
        let useHTMLBody = false;
        if (heartbeatJSON) {
            body = `${msg}\nTime (${heartbeatJSON["timezone"]}): ${heartbeatJSON["localDateTime"]}`;
        }
        // subject and body are templated
        if ((monitorJSON && heartbeatJSON) || msg.endsWith("Testing")) {
            // cannot end with whitespace as this often raises spam scores
            const customSubject = notification.customSubject?.trim() || "";
            const customBody = notification.customBody?.trim() || "";
            if (customSubject !== "") {
                subject = await this.renderTemplate(customSubject, msg, monitorJSON, heartbeatJSON);
            }
            if (customBody !== "") {
                useHTMLBody = notification.htmlBody || false;
                body = await this.renderTemplate(customBody, msg, monitorJSON, heartbeatJSON);
            }
        }

        // send mail with defined transport object
        let transporter = nodemailer.createTransport(config);
        await transporter.sendMail({
            from: from[0],
            cc,
            bcc,
            to,
            subject: subject,
            headers: config.headers,
            // If the email body is custom, and the user wants it, set the email body as HTML
            [useHTMLBody ? "html" : "text"]: body,
        });

        return okMsg;
    }
}

module.exports = SMTP;
