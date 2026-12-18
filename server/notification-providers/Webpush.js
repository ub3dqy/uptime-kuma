const NotificationProvider = require("./notification-provider");
const { generateVAPIDKeys, sendNotification } = require("web-push");
const { R } = require("redbean-node");
const { Settings } = require("../settings");

const publicKeySetting = "webpushPublicVapidKey";
const privateKeySetting = "webpushPrivateVapidKey";

class Webpush extends NotificationProvider {
    name = "Webpush";

    static #pendingPublicKey;

    /**
     * Load the public key used by existing subscriptions or create the initial key pair.
     * @returns {Promise<string>} Public VAPID key
     */
    static getPublicKey() {
        if (!Webpush.#pendingPublicKey) {
            Webpush.#pendingPublicKey = Webpush.#loadOrCreatePublicKey().finally(() => {
                Webpush.#pendingPublicKey = undefined;
            });
        }
        return Webpush.#pendingPublicKey;
    }

    /**
     * Store both settings in one statement so a failure cannot save half the pair.
     * @returns {Promise<string>} Public VAPID key
     */
    static async #loadOrCreatePublicKey() {
        const publicKey = await Settings.get(publicKeySetting);
        if (publicKey && await Settings.get(privateKeySetting)) {
            return publicKey;
        }

        const keys = generateVAPIDKeys();
        await R.knex("setting").insert([
            { key: publicKeySetting, value: JSON.stringify(keys.publicKey) },
            { key: privateKeySetting, value: JSON.stringify(keys.privateKey) },
        ]).onConflict("key").merge(["value"]);
        Settings.deleteCache([publicKeySetting, privateKeySetting]);
        return keys.publicKey;
    }

    /**
     * @inheritDoc
     */
    async send(notification, msg, monitorJSON = null, heartbeatJSON = null) {
        const okMsg = "Sent Successfully.";

        try {
            const publicKey = await Settings.get(publicKeySetting);
            const privateKey = await Settings.get(privateKeySetting);

            const data = JSON.stringify({
                title: "Uptime Kuma",
                body: msg,
            });

            await sendNotification(notification.subscription, data, {
                vapidDetails: {
                    subject: "https://github.com/louislam/uptime-kuma",
                    publicKey,
                    privateKey,
                },
                timeout: 10000,
            });

            return okMsg;
        } catch (error) {
            this.throwGeneralAxiosError(error);
        }
    }
}

module.exports = Webpush;
