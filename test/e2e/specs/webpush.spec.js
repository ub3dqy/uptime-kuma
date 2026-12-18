import { expect, test } from "@playwright/test";
import { io } from "socket.io-client";
import { e2eOwnerPassword, restoreSqliteSnapshot } from "../util-test";

test("Web Push keys require login and concurrent requests reuse the same key", async ({ baseURL }) => {
    await restoreSqliteSnapshot();
    const socket = io(baseURL, { autoConnect: false, reconnection: false });

    try {
        await new Promise((resolve, reject) => {
            socket.once("connect", resolve);
            socket.once("connect_error", reject);
            socket.connect();
        });
        const getKey = () => socket.timeout(5000).emitWithAck("getWebpushVapidPublicKey");
        expect(await getKey()).toMatchObject({ ok: false });

        const login = await socket.timeout(5000).emitWithAck("login", {
            username: "admin",
            password: e2eOwnerPassword,
            token: "",
        });
        expect(login.ok).toBe(true);

        const replies = await Promise.all([getKey(), getKey(), getKey()]);
        const publicKey = replies[0].msg;
        expect(publicKey).toMatch(/^B[A-Za-z0-9_-]{86}$/);
        for (const response of replies) {
            expect(response).toEqual({ ok: true, msg: publicKey });
        }
        expect(await getKey()).toEqual({ ok: true, msg: publicKey });
    } finally {
        socket.disconnect();
    }
});
