// System stats read straight from /proc and /sys (cheap, synchronous, no subprocesses).
import GLib from 'gi://GLib';

const decoder = new TextDecoder();

function readText(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes) : null;
    } catch {
        return null;
    }
}

function readInt(path) {
    const t = readText(path);
    const n = t === null ? NaN : parseInt(t.trim(), 10);
    return Number.isFinite(n) ? n : null;
}

// Find a hwmon temperature input: by hwmon name, preferring a sensor label.
function findHwmonInput(name, preferLabels) {
    const base = '/sys/class/hwmon';
    let dir;
    try {
        dir = GLib.Dir.open(base, 0);
    } catch {
        return null;
    }
    let found = null;
    for (let e = dir.read_name(); e !== null && !found; e = dir.read_name()) {
        const p = `${base}/${e}`;
        if (readText(`${p}/name`)?.trim() !== name)
            continue;
        for (const label of preferLabels) {
            for (let i = 1; i <= 64 && !found; i++) {
                if (readText(`${p}/temp${i}_label`)?.trim() === label)
                    found = `${p}/temp${i}_input`;
            }
        }
        if (!found && GLib.file_test(`${p}/temp1_input`, GLib.FileTest.EXISTS))
            found = `${p}/temp1_input`;
    }
    dir.close();
    return found;
}

export class Stats {
    constructor() {
        this._cpuTempPath = findHwmonInput('coretemp', ['Package id 0']) ??
            findHwmonInput('k10temp', ['Tctl', 'Tdie']);
        this._diskTempPath = findHwmonInput('nvme', ['Composite']);
        this._prevCpu = null;
    }

    _cpuPercent() {
        const line = readText('/proc/stat')?.split('\n', 1)[0];
        if (!line?.startsWith('cpu '))
            return null;
        const v = line.trim().split(/\s+/).slice(1).map(Number);
        const idle = v[3] + (v[4] ?? 0);
        const total = v.reduce((a, b) => a + b, 0);
        const prev = this._prevCpu;
        this._prevCpu = {idle, total};
        if (!prev || total === prev.total)
            return null;
        return Math.round(100 * (1 - (idle - prev.idle) / (total - prev.total)));
    }

    _mem() {
        const t = readText('/proc/meminfo');
        if (!t)
            return null;
        const get = k => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(t)?.[1] ?? NaN);
        const total = get('MemTotal'), avail = get('MemAvailable');
        if (!Number.isFinite(total) || !Number.isFinite(avail))
            return null;
        return {usedGiB: (total - avail) / 1048576, totalGiB: total / 1048576};
    }

    _temp(path) {
        const m = path ? readInt(path) : null;
        return m === null ? null : Math.round(m / 1000);
    }

    _uptimeSec() {
        const t = readText('/proc/uptime');
        return t ? Math.floor(parseFloat(t)) : null;
    }

    sample() {
        return {
            cpu: this._cpuPercent(),
            cpuTemp: this._temp(this._cpuTempPath),
            mem: this._mem(),
            diskTemp: this._temp(this._diskTempPath),
            uptime: this._uptimeSec(),
            load: readText('/proc/loadavg')?.split(' ', 1)[0] ?? null,
        };
    }
}

export function formatUptime(sec) {
    if (sec === null)
        return null;
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    if (d > 0)
        return `${d}d ${h}h`;
    if (h > 0)
        return `${h}h ${m}m`;
    return `${m}m`;
}
