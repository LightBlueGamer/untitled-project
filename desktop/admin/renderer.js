"use strict";
const $ = id => document.getElementById(id);
let connected = false;
let busy = false;
let tableState = null;
let logOffset = 0;
let logFilter = null;
let logTimer = null;
let logGeneration = 0;
let logPending = 0;
let statusTimer = null;
let statusGeneration = 0;
let statusPending = false;
const jsonEditors = new Map();

function parseJsonTree(source) {
    JSON.parse(source);
    let position = 0;
    const whitespace = () => { while (/\s/.test(source[position] || "") && position < source.length) position++; };
    const string = () => {
        const token = source.slice(position).match(/^"(?:[^"\\]|\\.)*"/)[0];
        position += token.length;
        return JSON.parse(token);
    };
    function parse() {
        whitespace();
        const char = source[position];
        if (char === "{" || char === "[") {
            position++;
            const object = char === "{";
            const entries = [];
            whitespace();
            while (source[position] !== (object ? "}" : "]")) {
                const key = object ? string() : null;
                if (object) { whitespace(); position++; }
                entries.push({ key, value: parse() });
                whitespace();
                if (source[position] !== ",") break;
                position++;
                whitespace();
            }
            position++;
            return { type: object ? "object" : "array", entries };
        }
        if (char === '"') return { type: "string", value: string() };
        const token = source.slice(position).match(/^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/)[0];
        position += token.length;
        return { type: token === "null" ? "null" : token === "true" || token === "false" ? "boolean" : "number", value: token };
    }
    return parse();
}

function serializeJsonTree(node) {
    if (node.type === "object") return `{${node.entries.map(entry => `${JSON.stringify(entry.key)}:${serializeJsonTree(entry.value)}`).join(",")}}`;
    if (node.type === "array") return `[${node.entries.map(entry => serializeJsonTree(entry.value)).join(",")}]`;
    if (node.type === "string") return JSON.stringify(node.value);
    return node.type === "null" ? "null" : node.value;
}

function validJsonNumbers(node) {
    if (node.type === "object" || node.type === "array") return node.entries.every(entry => validJsonNumbers(entry.value));
    return node.type !== "number" || /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(node.value);
}

function uniqueJsonKeys(node) {
    if (node.type !== "object" && node.type !== "array") return true;
    if (node.type === "object" && new Set(node.entries.map(entry => entry.key)).size !== node.entries.length) return false;
    return node.entries.every(entry => uniqueJsonKeys(entry.value));
}

function newJsonNode(type) {
    if (type === "object" || type === "array") return { type, entries: [] };
    return { type, value: type === "number" ? "0" : type === "boolean" ? "false" : "" };
}

function createJsonEditor(source, editable, markChanged) {
    let root = parseJsonTree(source);
    const container = document.createElement("div");
    container.className = "json-tree";
    function renderNode(node, replace, remove, key, index, depth) {
        const wrapper = document.createElement("div");
        wrapper.className = "json-node";
        const row = document.createElement("div");
        row.className = "json-row";
        if (key !== null) {
            const keyInput = document.createElement("input");
            keyInput.value = key.value;
            keyInput.setAttribute("aria-label", "Object key");
            keyInput.disabled = !editable;
            keyInput.addEventListener("input", () => { key.value = keyInput.value; markChanged(); });
            row.append(keyInput);
        } else if (index !== null) {
            const indexLabel = document.createElement("span");
            indexLabel.className = "json-index";
            indexLabel.textContent = `[${index}]`;
            row.append(indexLabel);
        }
        const type = document.createElement("select");
        type.setAttribute("aria-label", "JSON value type");
        for (const name of ["object", "array", "string", "number", "boolean", "null"]) type.add(new Option(name, name));
        type.value = node.type;
        type.disabled = !editable;
        type.addEventListener("change", () => {
            if ((node.type === "object" || node.type === "array") && node.entries.length &&
                !window.confirm("Changing this type will discard its contents. Continue?")) {
                type.value = node.type;
                return;
            }
            const replacement = newJsonNode(type.value);
            replace(replacement);
            markChanged();
            wrapper.replaceWith(renderNode(replacement, replace, remove, key, index, depth));
        });
        row.append(type);
        if (node.type === "string" || node.type === "number") {
            const input = document.createElement("input");
            input.className = "json-value";
            input.value = node.value;
            input.setAttribute("aria-label", `${node.type} value`);
            input.disabled = !editable;
            input.addEventListener("input", () => { node.value = input.value; markChanged(); });
            row.append(input);
        } else if (node.type === "boolean") {
            const input = document.createElement("select");
            input.setAttribute("aria-label", "boolean value");
            for (const value of ["true", "false"]) input.add(new Option(value, value));
            input.value = node.value;
            input.disabled = !editable;
            input.addEventListener("change", () => { node.value = input.value; markChanged(); });
            row.append(input);
        }
        if (remove) {
            const button = document.createElement("button");
            button.className = "secondary json-remove";
            button.textContent = "Remove";
            button.disabled = !editable;
            button.addEventListener("click", () => {
                if ((node.type === "object" || node.type === "array") && node.entries.length &&
                    !window.confirm("Remove this value and all its contents?")) return;
                remove();
                markChanged();
            });
            row.append(button);
        }
        if (node.type !== "object" && node.type !== "array") {
            wrapper.append(row);
            return wrapper;
        }
        const details = document.createElement("details");
        details.open = node.open ?? depth === 0;
        details.addEventListener("toggle", () => { node.open = details.open; });
        const summary = document.createElement("summary");
        summary.textContent = `${node.type} (${node.entries.length})`;
        details.append(row);
        details.prepend(summary);
        const children = document.createElement("div");
        children.className = "json-children";
        function renderChildren() {
            children.replaceChildren();
            summary.textContent = `${node.type} (${node.entries.length})`;
            node.entries.forEach((entry, i) => {
                const keyRef = node.type === "object" ? {
                    get value() { return entry.key; },
                    set value(value) { entry.key = value; },
                } : null;
                children.append(renderNode(entry.value, value => { entry.value = value; },
                    () => { node.entries.splice(i, 1); renderChildren(); }, keyRef, node.type === "array" ? i : null, depth + 1));
            });
        }
        renderChildren();
        details.append(children);
        if (editable) {
            const add = document.createElement("button");
            add.className = "secondary json-add";
            add.textContent = node.type === "object" ? "Add property" : "Add item";
            add.addEventListener("click", () => {
                node.entries.push({ key: node.type === "object" ? "" : null, value: newJsonNode("string") });
                renderChildren();
                markChanged();
            });
            details.append(add);
        }
        wrapper.append(details);
        return wrapper;
    }
    container.append(renderNode(root, value => { root = value; }, null, null, null, 0));
    return {
        container,
        value: () => serializeJsonTree(root),
        validNumbers: () => validJsonNumbers(root),
        uniqueKeys: () => uniqueJsonKeys(root),
    };
}

function formatLogLine(line) {
    const match = line.match(/^(\[([^\]]+)\] \[[^\]]+\] \[[^\]]+\] \[debug:([^\]]+)\]) (.*)$/);
    if (!match) return line;
    try {
        const entry = JSON.parse(match[4]);
        if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.message !== "string") return line;
        const metadata = Object.entries(entry)
            .filter(([key, value]) => key !== "message" && !(key === "timestamp" && value === match[2]) && !(key === "topic" && value === match[3]))
            .map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
        return `${match[1]} ${entry.message}${metadata.length ? `\n    ${metadata.join(" | ")}` : ""}`;
    } catch {
        return line;
    }
}

const saved = localStorage.getItem("connection");
if (saved) {
    try {
        const value = JSON.parse(saved);
        for (const field of ["host", "user", "port", "directory"]) {
            if (value[field] != null) $(field).value = value[field];
        }
    } catch (error) {
        $("status").textContent = `Could not read saved connection: ${error.message}`;
    }
}
function connection() {
    return { host: $("host").value.trim(), user: $("user").value.trim(), port: Number($("port").value), directory: $("directory").value.trim() };
}
async function request(payload) {
    if (busy) throw new Error("Another request is still running.");
    busy = true;
    const controls = [...document.querySelectorAll("button, input, select, textarea")];
    const disabled = controls.map(control => control.disabled);
    controls.forEach(control => { control.disabled = true; });
    try { return await window.admin.request(connection(), payload); }
    finally {
        controls.forEach((control, index) => { control.disabled = disabled[index]; });
        busy = false;
    }
}
function requireConnection() {
    if (!connected) throw new Error("Connect first.");
}
function setConnectionStatus(active, message) {
    connected = active;
    if (!active) {
        stopLiveLogs();
        stopStatus();
        clearStatus();
        $("monitor-message").textContent = "Connect to view bot and container status.";
    }
    $("connection-label").textContent = active ? "Connected" : "Not connected";
    $("connection-dot").classList.toggle("offline", !active);
    $("status").textContent = message;
}
function editedValues() {
    return [...$("fields").querySelectorAll(".field")].map(field => {
        const toggle = field.querySelector(".null-checkbox");
        if (toggle && toggle.checked) return null;
        const editor = jsonEditors.get(field);
        return editor ? editor.value() : field.querySelector("textarea").value;
    });
}
function isDirty() {
    if (!tableState || tableState.selected === null) return false;
    const values = editedValues();
    return values.some((value, i) => value !== tableState.rows[tableState.selected][i]);
}
function discardChanges() {
    return !isDirty() || window.confirm("Discard your unsaved changes?");
}
window.addEventListener("beforeunload", event => {
    if (isDirty()) {
        event.preventDefault();
        event.returnValue = "";
    }
});
async function connect() {
    if (!discardChanges()) return;
    setConnectionStatus(false, "Connecting...");
    const attempted = JSON.stringify(connection());
    try {
        await request({ action: "status" });
        if (JSON.stringify(connection()) !== attempted) throw new Error("Connection changed; reconnect.");
        localStorage.setItem("connection", attempted);
        tableState = null;
        resetTable();
        $("tables").replaceChildren(new Option("Select a table", ""));
        logFilter = null;
        logOffset = 0;
        $("log-output").textContent = "";
        $("more").disabled = true;
        setConnectionStatus(true, "Connected over SSH. Connection details are saved on this computer.");
    } catch (error) {
        setConnectionStatus(false, `Connection failed: ${error.message}`);
        return;
    }
    try {
        const tables = await request({ action: "tables" });
        if (JSON.stringify(connection()) !== attempted) return;
        for (const table of tables) $("tables").add(new Option(`${table.schema}.${table.name}`, JSON.stringify(table)));
        $("table-status").textContent = "Select a table to browse its rows.";
    } catch (error) {
        if (connected) $("table-status").textContent = `Database unavailable: ${error.message}. Logs are still accessible.`;
    }
    if (connected && !$("logs").hidden) void loadLogs(true, $("live").checked);
    if (connected && !$("monitor").hidden) void loadStatus();
}
function resetTable() {
    $("row-table").querySelector("thead").replaceChildren();
    $("row-table").querySelector("tbody").replaceChildren();
    $("editor-card").hidden = true;
    $("fields").replaceChildren();
    jsonEditors.clear();
    $("page-info").textContent = "No table selected";
    $("refresh-table").disabled = true;
    $("filter-rows").disabled = true;
    $("previous-page").disabled = true;
    $("next-page").disabled = true;
}
async function loadTable(table, offset, selectedRow = null) {
    try {
        requireConnection();
        $("table-status").textContent = "Loading rows...";
        const result = await request({ action: "browse", ...table, offset });
        tableState = { ...table, offset, columns: result.columns, rows: result.rows, more: result.more, selected: null };
        $("refresh-table").disabled = false;
        $("filter-rows").disabled = false;
        $("previous-page").disabled = offset === 0;
        $("next-page").disabled = !result.more;
        $("page-info").textContent = result.rows.length ? `Rows ${offset + 1}-${offset + result.rows.length}` : "No rows";
        $("table-status").textContent = result.columns.some(column => column.primary)
            ? "Select a row to edit it. Primary and generated fields are read-only."
            : "This table has no primary key and is read-only.";
        renderRows();
        if (selectedRow) {
            const keys = result.columns.map((column, i) => column.primary ? i : -1).filter(i => i >= 0);
            const index = keys.length ? result.rows.findIndex(row => keys.every(i => row[i] === selectedRow[i])) : -1;
            if (index >= 0) selectRow(index);
        }
        return true;
    } catch (error) {
        $("table-status").textContent = `Could not load table: ${error.message}`;
        $("tables").value = tableState ? JSON.stringify({ schema: tableState.schema, name: tableState.table }) : "";
        return false;
    }
}
function renderRows() {
    const head = $("row-table").querySelector("thead");
    const body = $("row-table").querySelector("tbody");
    head.replaceChildren();
    body.replaceChildren();
    const header = document.createElement("tr");
    for (const column of tableState.columns) {
        const th = document.createElement("th");
        th.textContent = column.name;
        header.append(th);
    }
    head.append(header);
    tableState.rows.forEach((row, index) => {
        const tr = document.createElement("tr");
        tr.classList.toggle("selected", index === tableState.selected);
        tr.tabIndex = 0;
        for (const value of row) {
            const td = document.createElement("td");
            td.textContent = value === null ? "NULL" : value.length > 180 ? `${value.slice(0, 180)}...` : value;
            tr.append(td);
        }
        tr.addEventListener("click", () => { if (index === tableState.selected || discardChanges()) selectRow(index); });
        tr.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                if (index === tableState.selected || discardChanges()) selectRow(index);
            }
        });
        body.append(tr);
    });
    $("editor-card").hidden = true;
}
function selectRow(index) {
    tableState.selected = index;
    renderRows();
    const canEdit = tableState.columns.some(column => column.primary);
    const values = tableState.rows[index];
    const fields = $("fields");
    fields.replaceChildren();
    jsonEditors.clear();
    tableState.columns.forEach((column, i) => {
        const editable = canEdit && !column.primary && !column.generated;
        const field = document.createElement("div");
        field.className = "field";
        const head = document.createElement("div");
        head.className = "field-head";
        const label = document.createElement("label");
        label.textContent = column.name;
        const type = document.createElement("span");
        type.className = "field-type";
        type.textContent = `${column.type}${!editable ? " · read-only" : ""}`;
        head.append(label, type);
        let content;
        if (column.type === "json" || column.type === "jsonb") {
            try {
                let changed = values[i] === null;
                const tree = createJsonEditor(values[i] === null ? "null" : values[i], editable, () => { changed = true; });
                content = tree.container;
                jsonEditors.set(field, { value: () => changed ? tree.value() : values[i], validNumbers: tree.validNumbers, uniqueKeys: tree.uniqueKeys });
                label.id = `field-label-${i}`;
                content.setAttribute("aria-labelledby", label.id);
            } catch (error) {
                const warning = document.createElement("p");
                warning.className = "message";
                warning.textContent = `Could not display JSON as a tree: ${error.message}. Edit the raw value below.`;
                field.append(warning);
            }
        }
        if (!content) {
            content = document.createElement("textarea");
            content.id = `field-${i}`;
            label.htmlFor = content.id;
            content.value = values[i] === null ? "" : values[i];
            content.readOnly = !editable;
            content.spellcheck = false;
            if (column.type === "json" || column.type === "jsonb" || content.value.length > 160) content.className = "large";
        }
        if (column.nullable || values[i] === null) {
            const nullLabel = document.createElement("label");
            nullLabel.className = "null-toggle";
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.className = "null-checkbox";
            checkbox.checked = values[i] === null;
            checkbox.disabled = !editable;
            const updateDisabled = () => {
                if (content.matches("textarea")) content.disabled = checkbox.checked;
                else content.querySelectorAll("input, select, button").forEach(control => { control.disabled = checkbox.checked || !editable; });
            };
            updateDisabled();
            checkbox.addEventListener("change", updateDisabled);
            nullLabel.append(checkbox, document.createTextNode("NULL"));
            head.append(nullLabel);
        }
        field.prepend(head);
        field.append(content);
        fields.append(field);
    });
    $("save-row").disabled = !canEdit;
    $("editor-status").textContent = "";
    $("editor-card").hidden = false;
}
async function saveRow() {
    if (!tableState || tableState.selected === null) return;
    try {
        requireConnection();
        const original = tableState.rows[tableState.selected];
        const values = editedValues();
        if (!values.some((value, i) => value !== original[i])) throw new Error("No changes to save.");
        [...$("fields").querySelectorAll(".field")].forEach((field, i) => {
            const editor = jsonEditors.get(field);
            if (editor && values[i] !== null && !editor.validNumbers()) throw new Error(`${tableState.columns[i].name} contains an invalid JSON number.`);
            if (editor && values[i] !== null && values[i] !== original[i] && tableState.columns[i].type === "jsonb" && !editor.uniqueKeys()) {
                throw new Error(`${tableState.columns[i].name} contains duplicate object keys; JSONB would discard values.`);
            }
        });
        tableState.columns.forEach((column, i) => {
            if ((column.type === "json" || column.type === "jsonb") && values[i] !== null && values[i] !== original[i]) {
                try { JSON.parse(values[i]); }
                catch { throw new Error(`${column.name} must contain valid JSON (check number values).`); }
            }
        });
        if (!window.confirm("Save these changes to the live database? Application rules and caches are not automatically updated.")) return;
        $("editor-status").textContent = "Saving...";
        const { schema, table, filter, offset, columns } = tableState;
        await request({ action: "update", schema, table, original, values, columns: columns.map(column => column.name) });
        if (await loadTable({ schema, table, filter }, offset, original)) {
            $("table-status").textContent = "Saved. Reload if the application has changed this row.";
            if (tableState.selected !== null) $("editor-status").textContent = "Saved.";
        } else {
            $("save-row").disabled = true;
            $("editor-status").textContent = "Saved, but the row could not be reloaded. Refresh before editing again.";
        }
    } catch (error) { $("editor-status").textContent = `Could not save: ${error.message}`; }
}
function stopLiveLogs() {
    logGeneration++;
    if (logTimer !== null) window.clearTimeout(logTimer);
    logTimer = null;
}
function scheduleLiveLogs() {
    if (logTimer !== null || !connected || $("logs").hidden || document.hidden || !$("live").checked || logFilter === null) return;
    logTimer = window.setTimeout(() => {
        logTimer = null;
        if (busy || logPending) scheduleLiveLogs();
        else void loadLogs(false, false, true);
    }, 5000);
}
async function loadLogs(reset, tail = false, background = false) {
    if (!background) stopLiveLogs();
    const generation = logGeneration;
    let started = false;
    try {
        requireConnection();
        const filter = reset ? $("filter").value : logFilter;
        if (filter === null) return;
        const payload = { action: "logs", filter, offset: reset ? 0 : logOffset, ...(tail ? { tail: true } : {}) };
        if (!background) $("log-status").textContent = "Loading...";
        started = true;
        logPending++;
        const result = background ? await window.admin.request(connection(), payload) : await request(payload);
        if (generation !== logGeneration) return;
        if (tail && result.tail !== true) throw new Error("The server does not support live log viewing. Update and rebuild the server.");
        logFilter = filter;
        logOffset = result.offset;
        const output = $("log-output");
        const follow = reset || output.scrollHeight - output.scrollTop - output.clientHeight < 30;
        if (reset) output.textContent = "";
        if (result.lines.length) output.append(document.createTextNode(result.lines.map(formatLogLine).join("\n") + "\n"));
        if (follow) output.scrollTop = output.scrollHeight;
        $("more").disabled = false;
        $("log-status").textContent = result.more ? "More entries are available." :
            $("live").checked ? "Live updates active." : "At the end. Use refresh to check for new entries.";
        scheduleLiveLogs();
    } catch (error) {
        if (generation !== logGeneration) return;
        $("live").checked = false;
        $("log-status").textContent = `Could not load logs: ${error.message} Live updates stopped.`;
    } finally {
        if (started) logPending--;
    }
}
function stopStatus() {
    statusGeneration++;
    if (statusTimer !== null) window.clearTimeout(statusTimer);
    statusTimer = null;
}
function clearStatus() {
    for (const id of ["bot-uptime", "bot-ready", "bot-guilds", "bot-humans"]) $(id).textContent = "Unavailable";
    $("member-status").textContent = "";
    $("container-rows").replaceChildren();
}
function formatUptime(seconds) {
    const minutes = Math.floor(seconds / 60);
    return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h ${minutes % 60}m ${Math.floor(seconds) % 60}s`;
}
function formatBytes(bytes) {
    if (bytes === null) return "Unavailable";
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index++; }
    return `${bytes.toFixed(index ? 1 : 0)} ${units[index]}`;
}
function renderStatus(result) {
    clearStatus();
    const summary = result.summary.value;
    if (summary) {
        $("bot-uptime").textContent = formatUptime(summary.bot.uptimeSeconds);
        $("bot-ready").textContent = summary.bot.ready ? "Online" : "Reconnecting";
        $("bot-guilds").textContent = String(summary.bot.guildCount);
        $("bot-humans").textContent = summary.members.value === null ? "Unavailable" : String(summary.members.value);
        $("member-status").textContent = summary.members.error ||
            `Human members deduplicated across servers; counts updated ${new Date(summary.members.updatedAt).toLocaleString()}.`;
    }
    for (const container of result.containers) {
        const row = document.createElement("tr");
        const disk = [
            `Layer: ${formatBytes(container.writableBytes)}`,
            ...container.mounts.map(mount => `${mount.destination}: ${mount.error ? `Unavailable (${mount.error})` : formatBytes(mount.bytes)}`),
        ].join("\n");
        for (const value of [
            `${container.service}\n${container.name}`, container.state,
            container.error ?? container.cpu ?? "Unavailable",
            container.memory ? `${container.memory} (${container.memoryPercent})` : "Unavailable",
            "Unavailable", disk, container.diskIO ?? "Unavailable",
        ]) {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.append(cell);
        }
        if (container.error) row.title = container.error;
        $("container-rows").append(row);
    }
    $("monitor-message").textContent = `${result.summary.error ? `Bot statistics unavailable: ${result.summary.error} ` : ""}Container snapshot: ${new Date(result.sampledAt).toLocaleString()}.`;
}
function scheduleStatus() {
    if (statusTimer !== null || !connected || $("monitor").hidden || document.hidden) return;
    statusTimer = window.setTimeout(() => {
        statusTimer = null;
        if (busy || statusPending) scheduleStatus();
        else void loadStatus();
    }, 15_000);
}
async function loadStatus() {
    if (statusPending || busy) { scheduleStatus(); return; }
    if (statusTimer !== null) window.clearTimeout(statusTimer);
    statusTimer = null;
    const generation = statusGeneration;
    statusPending = true;
    try {
        requireConnection();
        $("monitor-message").textContent = "Loading status...";
        const result = await window.admin.request(connection(), { action: "bot-status" });
        if (generation !== statusGeneration) return;
        renderStatus(result);
        scheduleStatus();
    } catch (error) {
        if (generation !== statusGeneration) return;
        clearStatus();
        $("monitor-message").textContent = `Could not load status: ${error.message}. Automatic updates stopped; use Refresh to retry.`;
    } finally {
        statusPending = false;
    }
}
$("refresh-status").addEventListener("click", () => void loadStatus());
$("connect").addEventListener("click", connect);
$("tables").addEventListener("change", () => {
    if (!discardChanges()) {
        $("tables").value = tableState ? JSON.stringify({ schema: tableState.schema, name: tableState.table }) : "";
        return;
    }
    const selected = $("tables").value;
    if (!selected) { tableState = null; resetTable(); return; }
    const table = JSON.parse(selected);
    $("row-filter").value = "";
    void loadTable({ schema: table.schema, table: table.name, filter: "" }, 0);
});
$("refresh-table").addEventListener("click", () => {
    if (tableState && discardChanges()) void loadTable({ schema: tableState.schema, table: tableState.table, filter: tableState.filter }, tableState.offset);
});
$("filter-rows").addEventListener("click", () => {
    if (tableState && discardChanges()) void loadTable({ schema: tableState.schema, table: tableState.table, filter: $("row-filter").value }, 0);
});
$("previous-page").addEventListener("click", () => {
    if (tableState && discardChanges()) void loadTable({ schema: tableState.schema, table: tableState.table, filter: tableState.filter }, Math.max(0, tableState.offset - 50));
});
$("next-page").addEventListener("click", () => {
    if (tableState && discardChanges()) void loadTable({ schema: tableState.schema, table: tableState.table, filter: tableState.filter }, tableState.offset + 50);
});
$("save-row").addEventListener("click", () => void saveRow());
$("load").addEventListener("click", () => void loadLogs(true, $("live").checked));
$("history").addEventListener("click", () => {
    $("live").checked = false;
    void loadLogs(true);
});
$("more").addEventListener("click", () => void loadLogs(false));
$("live").addEventListener("change", () => {
    if ($("live").checked && connected) void loadLogs(true, true);
    else {
        stopLiveLogs();
        $("log-status").textContent = "Live updates paused.";
    }
});
for (const tab of ["database", "logs", "monitor"]) {
    $(`${tab}-tab`).addEventListener("click", () => {
        for (const name of ["database", "logs", "monitor"]) {
            $(name).hidden = name !== tab;
            $(`${name}-tab`).setAttribute("aria-pressed", String(name === tab));
        }
        const titles = { database: ["Database", "Database explorer", "Browse and safely edit your stored data."], logs: ["Logs", "Log viewer", "Explore output from all services in one place."], monitor: ["Status", "Bot and container status", "Monitor Discord activity and Docker resource usage."] };
        [$("current-view").textContent, $("page-title").textContent, $("page-description").textContent] = titles[tab];
        if (tab !== "logs") stopLiveLogs();
        else if (connected && logFilter === null) void loadLogs(true, $("live").checked);
        else scheduleLiveLogs();
        stopStatus();
        if (tab === "monitor" && connected) void loadStatus();
    });
}
document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopLiveLogs();
    else if (connected && !$("logs").hidden && logFilter === null) void loadLogs(true, $("live").checked);
    else scheduleLiveLogs();
    if (document.hidden) stopStatus();
    else if (connected && !$("monitor").hidden) void loadStatus();
});
for (const field of ["host", "user", "port", "directory"]) {
    $(field).addEventListener("input", () => setConnectionStatus(false, "Connection changed; reconnect."));
}
