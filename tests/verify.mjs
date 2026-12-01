import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const main = readFileSync(new URL("../Main.qml", import.meta.url), "utf8");
const panel = readFileSync(new URL("../Panel.qml", import.meta.url), "utf8");

// Run the actual QML JavaScript functions with small stand-ins for QML objects.
function method(source, name, dependencies = {}) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} exists`);
  const body = source.indexOf("{", start);
  let depth = 0;
  let end = body;
  for (; end < source.length; end++) {
    if (source[end] === "{") depth++;
    if (source[end] === "}" && --depth === 0) break;
  }
  const names = Object.keys(dependencies);
  return Function(...names, `return (${source.slice(start, end + 1)});`)(...Object.values(dependencies));
}

test("actions wait for the CLI and take priority over reads", () => {
  const actionProc = { running: false };
  const statusProc = { running: false };
  const locationsProc = { running: false };
  const drainTimer = { running: true };
  const root = {
    cliBusy: true,
    queuedActions: [{ command: ["connect"], intent: "connected" }],
    statusPending: true,
    locationsPending: true,
    lastError: "old error",
    actionError: true,
  };
  const drain = method(main, "drainPending", { root, drainTimer, actionProc, statusProc, locationsProc });
  drain();
  assert.equal(actionProc.running, false);
  root.cliBusy = false;
  drain();
  assert.equal(actionProc.running, false, "the CLI lock gap still applies");
  drainTimer.running = false;
  drain();
  assert.deepEqual(actionProc.command, ["connect"]);
  assert.equal(root.lastError, "");
  assert.equal(root.actionError, false);
  assert.equal(statusProc.running, false);
  drain();
  assert.equal(statusProc.running, true);
  drain();
  assert.equal(locationsProc.running, true);
});

test("rapid actions are queued in the order requested", () => {
  const root = { desired: "", queuedActions: [], drainPending() {} };
  const runAction = method(main, "runAction", { root });
  runAction(["windscribe-cli", "connect"], "connected");
  runAction(["windscribe-cli", "disconnect"], "disconnected");
  runAction(["windscribe-cli", "firewall", "on"], "");
  assert.deepEqual(root.queuedActions.map(action => action.command[1]),
                   ["connect", "disconnect", "firewall"]);
  assert.equal(root.desired, "disconnected");
});

test("a healthy status does not erase an action failure", () => {
  const root = {
    connState: "disconnected", desired: "", actionError: true,
    lastError: "Connection failed", showPublicIp: false,
    sampleThroughput() {},
  };
  const parse = method(main, "parseStatus", { root, statusRetry: { restart() {} }, publicIpProc: {} });
  const status = "Login state: Logged in\nConnect state: Disconnected\nFirewall state: Off";
  parse(status);
  assert.equal(root.lastError, "Connection failed");
  root.actionError = false;
  parse(status);
  assert.equal(root.lastError, "");
});

test("failed location refresh keeps the last usable list and cache age", () => {
  const root = {
    locationGroups: [{ region: "Previous", items: [] }],
    locationsFetchedMs: 123,
  };
  root.parseLocationLine = method(main, "parseLocationLine", { root });
  root.parseLocationSection = method(main, "parseLocationSection", { root });
  const parse = method(main, "parseLocations", { root, locationsRetry: { restart() {} } });
  parse("Windscribe CLI is already running");
  assert.equal(root.locationGroups[0].region, "Previous");
  assert.equal(root.locationsFetchedMs, 123);
  parse("Unexpected CLI response");
  assert.equal(root.locationGroups[0].region, "Previous");
  assert.match(root.locationError, /no locations/i);
  parse("Europe - Copenhagen - LEGO (10 Gbps)\n---FAV---\n---STATIC---");
  assert.equal(root.locationGroups[0].region, "Europe");
  assert.equal(root.locationGroups[0].items[0].target, "LEGO");
  assert.equal(root.locationError, "");
  assert.ok(root.locationsFetchedMs > 123);
});

test("keyboard selection skips unavailable locations", () => {
  const root = {
    rows: [{ disabled: true }, { disabled: false }, { disabled: true }, { disabled: false }],
    selectedIndex: 0,
    cursorActive: false,
    revealSelected() {},
  };
  root.clamp = method(panel, "clamp", { root });
  root.enabledIndex = method(panel, "enabledIndex", { root });
  root.moveCursor = method(panel, "moveCursor", { root });
  root.jumpCursor = method(panel, "jumpCursor", { root });
  root.selectedEntry = method(panel, "selectedEntry", { root });
  let connected = false;
  const activate = method(panel, "activateCursor", { root, windscribe: { connectToEntry() { connected = true; } } });
  root.moveCursor(1);
  assert.equal(root.selectedIndex, 1);
  root.moveCursor(1);
  assert.equal(root.selectedIndex, 3);
  root.jumpCursor(0);
  assert.equal(root.selectedIndex, 1);
  root.selectedIndex = 0;
  activate();
  assert.equal(connected, false);
  root.selectedIndex = 1;
  activate();
  assert.equal(connected, true);
});

test("fixedFlick.height clamps list reserve to listTargetHeight and onQueryChanged resets scroll", () => {
  assert.match(panel, /Math\.min\(Style\.space\(120\),\s*root\.listTargetHeight\)/);
  assert.match(panel, /onQueryChanged:\s*\{[\s\S]*?if\s*\(panelFlick\)\s*panelFlick\.contentY\s*=\s*0[\s\S]*?\}/);
});
