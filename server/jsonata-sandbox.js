const vm = require("node:vm");
const fs = require("node:fs");

// jsonata <= 2.2.2 can reach the host Function from an expression (jsonata#859), so run it in a vm context.
/** Compute, memory and run time limits for one expression: https://docs.jsonata.org/guardrails */
const JSONATA_GUARDRAILS = { timeout: 1000, stack: 500, sequence: 10000 };

/** Compiled sandbox scripts, built on first use. */
let sandboxScripts = null;

/**
 * Compile the scripts that load jsonata inside a vm context.
 * @returns {object} Compiled jsonata loader and evaluation wrapper
 */
function getSandboxScripts() {
    if (!sandboxScripts) {
        sandboxScripts = {
            // Runs inside the context, so expressions cannot reach host realm functions.
            source: new vm.Script(fs.readFileSync(require.resolve("jsonata"), "utf8"), { filename: "jsonata.js" }),
            // Drain the evaluation's microtasks inside the time-limited context.
            // Only a JSON string can leave it. Never return an exception containing monitored data.
            evaluate: new vm.Script(`
                (async function () {
                    try {
                        const compiled = jsonata(expression, ${JSON.stringify(JSONATA_GUARDRAILS)});
                        const pending = [compiled.ast()];
                        const visited = new WeakSet();
                        while (pending.length) {
                            const node = pending.pop();
                            if (!node || typeof node !== "object" || visited.has(node)) {
                                continue;
                            }
                            visited.add(node);
                            if ((node.type === "name" || node.type === "string") &&
                                ["constructor", "prototype", "__proto__"].includes(node.value)) {
                                globalThis.outcome = '{"error":"Reserved property in JSON query"}';
                                return;
                            }
                            for (const child of Object.values(node)) {
                                if (child && typeof child === "object") {
                                    pending.push(child);
                                }
                            }
                        }
                        const value = await compiled.evaluate(JSON.parse(dataJson));
                        globalThis.outcome = JSON.stringify({ value });
                    } catch (error) {
                        globalThis.outcome = JSON.stringify({
                            error: /timeout/i.test(error?.message) ? "JSON query timeout" : "Invalid JSON query"
                        });
                    }
                })();
                void 0;
            `),
        };
    }
    return sandboxScripts;
}

/** @returns {void} Enforce the optional deployment restriction before parsing or handling errors. */
function assertJsonataEnabled() {
    if (process.env.UPTIME_KUMA_DISABLE_JSONATA === "1") {
        throw new Error("JSONata expression checks are disabled in this build.");
    }
}

/**
 * Evaluate a JSONata expression in a sandboxed vm context.
 * @param {string} expression JSONata expression from a monitor's JSON query field
 * @param {any} data Data to evaluate against
 * @returns {Promise<any>} Result of the evaluation
 */
async function jsonataSandbox(expression, data) {
    assertJsonataEnabled();
    if (typeof expression !== "string") {
        throw new Error("Invalid JSON query");
    }
    const scripts = getSandboxScripts();
    const context = vm.createContext(Object.create(null), {
        codeGeneration: { strings: false, wasm: false },
        microtaskMode: "afterEvaluate",
    });
    vm.runInContext("const module = { exports: {} }; const exports = module.exports;", context);
    scripts.source.runInContext(context);
    vm.runInContext("const jsonata = module.exports;", context);

    context.expression = expression;
    context.dataJson = JSON.stringify(data === undefined ? null : data);
    try {
        scripts.evaluate.runInContext(context, { timeout: JSONATA_GUARDRAILS.timeout + 250 });
    } catch (error) {
        throw new Error(error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? "JSON query timeout" : "Invalid JSON query");
    }
    if (typeof context.outcome !== "string") {
        throw new Error("Incomplete JSON query");
    }
    const outcome = JSON.parse(context.outcome);
    if (outcome.error) {
        throw new Error(outcome.error);
    }
    return outcome.value;
}

/**
 * Evaluate a JSON query expression against the provided data.
 * @param {any} data The data to evaluate the JSON query against.
 * @param {string} jsonPath The JSON path or custom JSON query expression.
 * @param {string} jsonPathOperator The operator to use for comparison.
 * @param {any} expectedValue The expected value to compare against.
 * @returns {Promise<object>} An object containing the status and the evaluation result.
 * @throws Error if the evaluation returns undefined.
 */
async function evaluateJsonQuery(data, jsonPath, jsonPathOperator, expectedValue) {
    assertJsonataEnabled();
    // Attempt to parse data as JSON; if unsuccessful, handle based on data type.
    let response;
    try {
        response = JSON.parse(data);
    } catch {
        response =
            (typeof data === "object" || typeof data === "number") && !Buffer.isBuffer(data) ? data : data.toString();
    }

    try {
        // If a JSON path is provided, pre-evaluate the data using it.
        response = jsonPath ? await jsonataSandbox(jsonPath, response) : response;

        if (response === null || response === undefined) {
            throw new Error("Empty or undefined response. Check query syntax and response structure");
        }

        // Check for arrays: JSONata filter expressions like .[predicate] always return arrays
        if (Array.isArray(response)) {
            throw new Error(
                "JSON query returned an array, but a primitive value is required. " +
                    "Modify your query to return a single value via [0] to get the first element or use an aggregation like $count(), $sum() or $boolean()."
            );
        }

        if (typeof response === "object" || response instanceof Date || typeof response === "function") {
            throw new Error(
                `The post-JSON query evaluated response from the server is of type ${typeof response}, which cannot be directly compared to the expected value`
            );
        }

        // Perform the comparison logic using the chosen operator
        let jsonQueryExpression;
        switch (jsonPathOperator) {
            case ">":
            case ">=":
            case "<":
            case "<=":
                jsonQueryExpression = `$number($.value) ${jsonPathOperator} $number($.expected)`;
                break;
            case "!=":
                jsonQueryExpression = "$.value != $.expected";
                break;
            case "==":
                jsonQueryExpression = "$.value = $.expected";
                break;
            case "contains":
                jsonQueryExpression = "$contains($.value, $.expected)";
                break;
            default:
                throw new Error(`Invalid condition ${jsonPathOperator}`);
        }

        // Evaluate the JSON Query Expression
        const status = await jsonataSandbox(jsonQueryExpression, {
            value: response.toString(),
            expected: expectedValue.toString(),
        });

        if (status === undefined) {
            throw new Error(
                "Query evaluation returned undefined. Check query syntax and the structure of the response data"
            );
        }

        return {
            status, // The evaluation of the json query
            response, // The response from the server or result from initial json-query evaluation
        };
    } catch (err) {
        // Provider errors can contain credentials or response fragments. Only expose fixed messages.
        const reason = [
            "JSONata expression checks are disabled in this build.",
            "Reserved property in JSON query",
            "JSON query timeout",
            "Empty or undefined response. Check query syntax and response structure",
        ].includes(err?.message)
            ? err.message
            : "Check the query, comparison and response type.";
        throw new Error("Error evaluating JSON query: " + reason);
    }
}

module.exports = {
    assertJsonataEnabled,
    jsonataSandbox,
    evaluateJsonQuery,
};
