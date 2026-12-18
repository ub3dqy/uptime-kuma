const NotificationProvider = require("./notification-provider");
const axios = require("axios");

class Telegram extends NotificationProvider {
    name = "telegram";

    /**
     * Escapes special characters for Telegram MarkdownV2 format
     * @param {string} text Text to escape
     * @returns {string} Escaped text
     */
    escapeMarkdownV2(text) {
        if (!text) {
            return text;
        }

        // Characters that need to be escaped in MarkdownV2
        // https://core.telegram.org/bots/api#markdownv2-style
        return String(text).replace(/[_*[\]()~>#+\-=|{}.!\\]/g, "\\$&");
    }

    /**
     * Recursively escapes string properties of an object for Telegram MarkdownV2
     * @param {object|string} obj Object or string to escape
     * @returns {object|string} Escaped object or string
     */
    escapeObjectRecursive(obj) {
        if (typeof obj === "string") {
            return this.escapeMarkdownV2(obj);
        }
        if (typeof obj === "object" && obj !== null) {
            // Check if array
            if (Array.isArray(obj)) {
                return obj.map((item) => this.escapeObjectRecursive(item));
            }

            const newObj = {};
            for (const key in obj) {
                if (Object.prototype.hasOwnProperty.call(obj, key)) {
                    newObj[key] = this.escapeObjectRecursive(obj[key]);
                }
            }
            return newObj;
        }
        return obj;
    }

    /**
     * @inheritdoc
     */
    async send(notification, msg, monitorJSON = null, heartbeatJSON = null) {
        const okMsg = "Sent Successfully.";
        const url = notification.telegramServerUrl ?? "https://api.telegram.org";

        try {
            let params = {
                chat_id: notification.telegramChatID,
                text: msg,
                disable_notification: notification.telegramSendSilently ?? false,
                protect_content: notification.telegramProtectContent ?? false,
                link_preview_options: { is_disabled: true },
            };
            const markup = notification.managedDelivery && this.ackMarkup(notification);
            if (markup?.inline_keyboard?.length) {
                params.reply_markup = markup;
            }
            if (notification.telegramMessageThreadID) {
                params.message_thread_id = notification.telegramMessageThreadID;
            }

            if (notification.telegramUseTemplate) {
                let monitorJSONCopy = monitorJSON;
                let heartbeatJSONCopy = heartbeatJSON;

                if (notification.telegramTemplateParseMode === "MarkdownV2") {
                    msg = this.escapeMarkdownV2(msg);

                    if (monitorJSONCopy) {
                        monitorJSONCopy = this.escapeObjectRecursive(monitorJSONCopy);
                    } else {
                        // for testing monitorJSON is null, provide escaped defaults
                        monitorJSONCopy = {
                            name: this.escapeMarkdownV2("Monitor Name not available"),
                            hostname: this.escapeMarkdownV2("testing.hostname"),
                            url: this.escapeMarkdownV2("testing.hostname"),
                        };
                    }

                    if (heartbeatJSONCopy) {
                        heartbeatJSONCopy = this.escapeObjectRecursive(heartbeatJSONCopy);
                    }
                }

                params.text = await this.renderTemplate(
                    notification.telegramTemplate,
                    msg,
                    monitorJSONCopy,
                    heartbeatJSONCopy
                );

                if (notification.telegramTemplateParseMode !== "plain") {
                    params.parse_mode = notification.telegramTemplateParseMode;
                }
            }

            let config = this.getAxiosConfigWithProxy();
            if (notification.managedDelivery) {
                Object.assign(config, { timeout: 15000, maxRedirects: 0, maxContentLength: 65536 });
            }

            const response = await axios.post(`${url}/bot${notification.telegramBotToken}/sendMessage`, params, config);
            if (notification.managedDelivery && response.data?.ok !== true) {
                const error = new Error("Telegram submission was not confirmed");
                error.telegramRejected = response.data?.ok === false;
                throw error;
            }
            return okMsg;
        } catch (error) {
            if (notification.managedDelivery) {
                throw error;
            }
            this.throwGeneralAxiosError(error);
        }
    }

    /**
     * @param {object} notification Validated managed Telegram channel and optional acknowledgement
     * @returns {object} Inline acknowledgement markup
     */
    ackMarkup(notification) {
        return {
            inline_keyboard: /^[a-zA-Z0-9_-]{22}$/.test(notification.telegramAlertToken || "")
                ? [
                    [
                        {
                            text: notification.locale === "ru" ? "Принял" : "Acknowledge",
                            callback_data: "alert:" + notification.telegramAlertToken,
                        },
                    ],
                ]
                : [],
        };
    }

    /**
     * Submit or edit one managed plain-text incident alert using the saved official channel.
     * @param {object} notification Validated managed Telegram settings
     * @param {string} message Sanitized incident summary
     * @param {number|null} messageID Previously accepted Telegram ID, or null for the initial alert
     * @returns {Promise<{messageID: number|null}>} Transport result with the identity of the same message
     */
    async sharedIncident(notification, message, messageID = null) {
        const method = messageID === null ? "sendMessage" : "editMessageText";
        const params = {
            chat_id: notification.telegramChatID,
            text: message,
            link_preview_options: { is_disabled: true },
            reply_markup: this.ackMarkup(notification),
            ...(messageID === null ? {} : { message_id: messageID }),
        };
        const config = this.getAxiosConfigWithProxy({
            proxy: false,
            timeout: 15000,
            maxRedirects: 0,
            maxContentLength: 65536,
        });
        let data;
        try {
            ({ data } = await axios.post(`https://api.telegram.org/bot${notification.telegramBotToken}/${method}`, params, config));
        } catch (error) {
            const description = error?.response?.data?.description;
            if (
                messageID !== null &&
                error?.response?.status === 400 &&
                typeof description === "string" &&
                description.startsWith("Bad Request: message is not modified")
            ) {
                return { messageID };
            }
            throw error;
        }
        if (data?.ok !== true) {
            const error = new Error("Telegram submission was not confirmed");
            error.telegramRejected = data?.ok === false;
            throw error;
        }
        const accepted = messageID ?? data.result?.message_id;
        if (!Number.isSafeInteger(accepted) || accepted <= 0) {
            throw new Error("Telegram message identity unavailable");
        }
        return { messageID: accepted };
    }
}

module.exports = Telegram;
