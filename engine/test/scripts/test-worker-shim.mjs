/* test helper (not part of the module): runs scripts/sim-worker.mjs inside a Node worker_thread with the browser's `self` API, so test-app.mjs exercises the real worker code */
import { parentPort } from "node:worker_threads";
globalThis.self = { postMessage: (m) => parentPort.postMessage(m) };
await import("../../../scripts/sim-worker.mjs");
parentPort.on("message", (data) => globalThis.self.onmessage({ data }));
