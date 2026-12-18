const { describe, test, mock } = require("node:test");
const assert = require("node:assert");
const StatusPage = require("../../server/model/status_page");
const dayjs = require("dayjs");
const utc = require("dayjs/plugin/utc");
const {
    STATUS_PAGE_ALL_UP,
    STATUS_PAGE_ALL_DOWN,
    STATUS_PAGE_PARTIAL_DOWN,
    STATUS_PAGE_MAINTENANCE,
} = require("../../src/util");

dayjs.extend(utc);

describe("StatusPage", () => {
    describe("getStatusDescription()", () => {
        test("returns 'No Services' when status is -1", () => {
            const description = StatusPage.getStatusDescription(-1);
            assert.strictEqual(description, "No Services");
        });

        test("returns 'All Systems Operational' when all services are up", () => {
            const description = StatusPage.getStatusDescription(STATUS_PAGE_ALL_UP);
            assert.strictEqual(description, "All Systems Operational");
        });

        test("returns 'Partially Degraded Service' when some services are down", () => {
            const description = StatusPage.getStatusDescription(STATUS_PAGE_PARTIAL_DOWN);
            assert.strictEqual(description, "Partially Degraded Service");
        });

        test("returns 'Degraded Service' when all services are down", () => {
            const description = StatusPage.getStatusDescription(STATUS_PAGE_ALL_DOWN);
            assert.strictEqual(description, "Degraded Service");
        });

        test("returns 'Under maintenance' when status page is in maintenance", () => {
            const description = StatusPage.getStatusDescription(STATUS_PAGE_MAINTENANCE);
            assert.strictEqual(description, "Under maintenance");
        });

        test("returns '?' for unknown status values", () => {
            const description = StatusPage.getStatusDescription(999);
            assert.strictEqual(description, "?");
        });
    });

    test("renderHTML updates the public page metadata, icons and manifest", async (context) => {
        const status = {
            title: "Сервис & сайт",
            description: "**Все системы работают**",
            slug: "service",
            icon: "/service.png",
        };
        context.mock.method(StatusPage, "getStatusPageData", async () => ({ config: { slug: status.slug } }));
        const template = `<!doctype html><html><head>
            <title>Default</title><meta name="description" content="Default">
            <link rel="icon" type="image/svg+xml" href="/default.svg">
            <link rel="apple-touch-icon" href="/touch.png"><link rel="manifest" href="/manifest.json">
        </head><body></body></html>`;
        const html = await StatusPage.renderHTML(template, status);
        assert.match(html, /<title>Сервис &amp; сайт<\/title>/);
        assert.match(html, /<meta name="description" content="Все системы работают">/);
        assert.match(html, /<meta property="og:title" content="Сервис &amp; сайт">/);
        assert.match(html, /<meta property="og:description" content="Все системы работают">/);
        assert.match(html, /<link rel="icon" href="\/service\.png">/);
        assert.ok(!html.includes("apple-touch-icon"));
        assert.ok(html.includes('href="/api/status-page/service/manifest.json"'));
        assert.strictEqual(html.match(/<script id="preload-data"/g)?.length, 1);
        const preload = html.indexOf("window.preloadData =");
        assert.ok(preload > html.indexOf("<head>") && preload < html.indexOf("</head>"));
    });

    test("renderHTML keeps text, analytics and preload data in their original contexts", async (context) => {
        const status = {
            title: 'R&D "Тест" <статус>',
            slug: "demo",
            analyticsType: "umami",
            analyticsId: "demo-id",
            analyticsScriptUrl: "https://example.invalid/stats.js",
        };
        context.mock.method(StatusPage, "getStatusPageData", async () => ({ text: "</script> & привет" }));
        const template = '<head><title>Old</title><link rel="apple-touch-icon" href="/touch.png"></head>' +
            '<body><svg><title>Logo</title></svg><div id="app"></div></body>';
        const html = await StatusPage.renderHTML(template, status);
        assert.ok(html.includes('<title>R&amp;D "Тест" &lt;статус&gt;</title>'));
        assert.ok(html.includes('content="R&amp;D &quot;Тест&quot; &lt;статус&gt;"'));
        assert.ok(html.includes('<svg><title>Logo</title></svg>'));
        assert.ok(html.includes('rel="apple-touch-icon"'));
        assert.ok(html.includes('data-website-id="demo-id"'));
        assert.ok(html.includes('src="https://example.invalid/stats.js"'));
        assert.strictEqual(html.match(/<\/script>/g)?.length, 2);
        assert.ok(html.includes("<\\/script>"));
    });

    describe("renderRSS()", () => {
        const MOCK_FEED_URL = "http://localhost:3001/status/test";

        test("pubDate uses UTC timezone for heartbeat.time without timezone info", async () => {
            const mockStatusPage = {
                title: "Test Status Page",
            };

            const mockIncidents = [
                {
                    title: "Test Monitor",
                    content: "Test content",
                    id: 1,
                    createdDate: "2026-05-21 15:07:35.600",
                },
            ];

            const mockHeartbeats = [
                {
                    name: "Test Monitor",
                    monitorID: 1,
                    time: "2026-01-24 13:16:25.400",
                },
            ];

            mock.method(StatusPage, "getRSSPageData", async () => ({
                incidents: mockIncidents,
                heartbeats: mockHeartbeats,
                statusDescription: "All Systems Operational",
            }));

            try {
                const rss = await StatusPage.renderRSS(mockStatusPage, MOCK_FEED_URL);

                assert.ok(rss.includes("<pubDate>Sat, 24 Jan 2026 13:16:25 GMT</pubDate>"));
            } finally {
                mock.restoreAll();
            }
        });
    });
});
