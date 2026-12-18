import { expect, test } from "@playwright/test";
import { login, restoreSqliteSnapshot, screenshot } from "../util-test";

/**
 * Selects the monitor type from the dropdown.
 * @param {import('@playwright/test').Page} page - The Playwright page instance.
 * @param {string} monitorType - The monitor type to select (default is "dns").
 * @returns {Promise<void>} - A promise that resolves when the monitor type is selected.
 */
async function selectMonitorType(page, monitorType = "dns") {
    const monitorTypeSelect = page.getByTestId("monitor-type-select");
    await expect(monitorTypeSelect).toBeVisible();
    await monitorTypeSelect.selectOption(monitorType);

    const selectedValue = await monitorTypeSelect.evaluate((select) => select.value);
    expect(selectedValue).toBe(monitorType);
}

test.describe("Monitor Form", () => {
    test.beforeEach(async ({ page }) => {
        await restoreSqliteSnapshot(page);
    });

    test("condition ui", async ({ page }, testInfo) => {
        await page.goto("./add");
        await login(page);
        await screenshot(testInfo, page);
        await selectMonitorType(page);

        await page.getByTestId("add-condition-button").click();
        expect(await page.getByTestId("condition").count()).toEqual(1); // 1 explicitly added

        await page.getByTestId("add-group-button").click();
        expect(await page.getByTestId("condition-group").count()).toEqual(1);
        expect(await page.getByTestId("condition").count()).toEqual(2); // 1 solo conditions + 1 condition in group

        await screenshot(testInfo, page);

        await page.getByTestId("remove-condition").first().click();
        expect(await page.getByTestId("condition").count()).toEqual(1); // 0 solo condition + 1 condition in group

        await page.getByTestId("remove-condition-group").first().click();
        expect(await page.getByTestId("condition-group").count()).toEqual(0);

        await screenshot(testInfo, page);
    });

    test("successful condition", async ({ page }, testInfo) => {
        await page.goto("./add");
        await login(page);
        await screenshot(testInfo, page);
        await selectMonitorType(page);

        const friendlyName = "Example DNS NS";
        await page.getByTestId("friendly-name-input").fill(friendlyName);
        await page.getByTestId("hostname-input").fill("kuma.pet");

        const resolveTypeSelect = page.getByTestId("resolve-type-select");
        await resolveTypeSelect.click();
        await resolveTypeSelect.getByRole("option", { name: "NS" }).click();

        await page.getByTestId("add-condition-button").click();
        expect(await page.getByTestId("condition").count()).toEqual(1); // 1 explicitly added

        await page.getByTestId("add-condition-button").click();
        expect(await page.getByTestId("condition").count()).toEqual(2); // 2 explicitly added

        await page.getByTestId("condition-value").nth(0).fill("carl.ns.cloudflare.com");
        await page.getByTestId("condition-and-or").nth(0).selectOption("or");
        await page.getByTestId("condition-value").nth(1).fill("jean.ns.cloudflare.com");

        await screenshot(testInfo, page);
        await page.getByTestId("save-button").click();
        await page.waitForURL("/dashboard/*");

        await expect(page.getByTestId("monitor-status")).toHaveText("up", { ignoreCase: true });

        await screenshot(testInfo, page);
    });

    test("failing condition", async ({ page }, testInfo) => {
        await page.goto("./add");
        await login(page);
        await screenshot(testInfo, page);
        await selectMonitorType(page);

        const friendlyName = "Example DNS NS";
        await page.getByTestId("friendly-name-input").fill(friendlyName);
        await page.getByTestId("hostname-input").fill("kuma.pet");

        const resolveTypeSelect = page.getByTestId("resolve-type-select");
        await resolveTypeSelect.click();
        await resolveTypeSelect.getByRole("option", { name: "NS" }).click();

        await page.getByTestId("add-condition-button").click();
        expect(await page.getByTestId("condition").count()).toEqual(1); // 1 explicitly added

        await page.getByTestId("condition-value").nth(0).fill("definitely-not.net");

        await screenshot(testInfo, page);
        await page.getByTestId("save-button").click();
        await page.waitForURL("/dashboard/*");

        await expect(page.getByTestId("monitor-status")).toHaveText("down", { ignoreCase: true });

        await screenshot(testInfo, page);
    });

    test("SNMPv3 username persists after adding and editing a monitor", async ({ page }) => {
        await page.goto("./add");
        await login(page);
        await selectMonitorType(page, "snmp");

        await page.getByTestId("friendly-name-input").fill("Local SNMP v3");
        await page.getByTestId("hostname-input").fill("127.0.0.1");
        await page.locator("#snmp_oid").fill("1.3.6.1.2.1.1.1.0");
        await page.locator("#snmp_version").selectOption("3");
        await expect(page.locator("#snmp_community_string")).toHaveCount(0);
        await page.locator("#jsonPath").fill("$");
        await page.locator("#json_path_operator").selectOption("contains");
        await page.locator("#expectedValue").fill("fixture");
        const username = page.locator("#snmp_v3_username");
        await username.fill("local-snmp-user");
        await page.getByTestId("save-button").click();
        await page.waitForURL("/dashboard/*");

        const settings = page.getByRole("link", { name: "Check settings", exact: true });
        await settings.click();
        await expect(username).toHaveValue("local-snmp-user");
        await username.fill("updated-snmp-user");
        await page.getByTestId("save-button").click();
        await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
        await page.reload();
        await expect(username).toHaveValue("updated-snmp-user");
    });

    test("save response settings persist", async ({ page }, testInfo) => {
        await page.goto("./add");
        await login(page);
        await selectMonitorType(page, "http");

        const friendlyName = "Example HTTP Save Response";
        await page.getByTestId("friendly-name-input").fill(friendlyName);
        await page.getByTestId("url-input").fill("https://www.example.com/");

        // Expect error response save enabled by default
        await expect(page.getByLabel("Save HTTP Error Response for Notifications")).toBeChecked();

        await page.getByLabel("Save HTTP Success Response for Notifications").check();
        await page.getByLabel("Save HTTP Error Response for Notifications").uncheck();
        await page.getByLabel("Response Max Length (bytes)").fill("2048");

        await screenshot(testInfo, page);
        await page.getByTestId("save-button").click();
        await page.waitForURL("/dashboard/*");

        await page.getByRole("link", { name: "Check settings", exact: true }).click();
        await page.waitForURL("/edit/*");

        await expect(page.getByLabel("Save HTTP Success Response for Notifications")).toBeHidden();
        await expect(page.getByLabel("Save HTTP Error Response for Notifications")).not.toBeChecked();
        await expect(page.getByLabel("Response Max Length (bytes)")).toHaveValue("2048");

        await screenshot(testInfo, page);
    });
});
