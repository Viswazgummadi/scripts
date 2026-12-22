// SPDX-License-Identifier: GPL-3.0-or-later
// The Goldengate repo: what is in it, what is not yet, and its own ./capture.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Emitter} from './stores.js';

// what ./capture writes; only this is ever committed from here, never other work in the repo
const SAVED = ['terminal', 'desktop'];

function findRepo() {
    const here = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));
    const said = [GLib.getenv('GOLDENGATE_REPO')];
    try {
        said.push(new TextDecoder().decode(GLib.file_get_contents(GLib.build_filenamev([here, 'repo']))[1]).trim());
    } catch {}
    said.push(GLib.path_get_dirname(here), GLib.build_filenamev([GLib.get_home_dir(), 'goldengate']));
    return said.find(d => d && ['capture', '.git'].every(f => GLib.file_test(GLib.build_filenamev([d, f]), GLib.FileTest.EXISTS))) ?? null;
}

export class Repo extends Emitter {
    constructor() {
        super();
        this.path = findRepo();
        this.busy = null; // what is running, in words
        this.log = [];
        this.status = null;
        this.error = null;
    }

    // Runs a program in the repo; each line of output goes to `line`. Never asks for a password.
    async run(argv, line = null) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE});
        launcher.set_cwd(this.path);
        launcher.setenv('GIT_TERMINAL_PROMPT', '0', true);
        launcher.setenv('GIT_SSH_COMMAND', 'ssh -o BatchMode=yes -o ConnectTimeout=10', true);
        launcher.setenv('LC_ALL', 'C.UTF-8', true);
        const process = launcher.spawnv(argv);
        const out = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
        const lines = [];
        for (;;) {
            const text = await new Promise((resolve, reject) => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, r) => {
                try {
                    const [bytes] = s.read_line_finish(r);
                    resolve(bytes === null ? null : new TextDecoder().decode(bytes));
                } catch (e) {
                    reject(e);
                }
            }));
            if (text === null)
                break;
            lines.push(text);
            line?.(text);
        }
        await new Promise((resolve, reject) => process.wait_async(null, (p, r) => {
            try {
                resolve(p.wait_finish(r));
            } catch (e) {
                reject(e);
            }
        }));
        const code = process.get_if_exited() ? process.get_exit_status() : 128;
        return {ok: code === 0, lines};
    }

    async _git(...args) {
        const r = await this.run(['git', ...args]);
        if (!r.ok)
            throw new Error(r.lines.filter(Boolean).slice(-3).join('\n') || `git ${args[0]} failed`);
        return r.lines;
    }

    async refresh() {
        if (!this.path || this.busy)
            return;
        try {
            const lines = await this._git('status', '--porcelain=v2', '--branch', '--untracked-files=all', '--', ...SAVED);
            const head = key => lines.find(l => l.startsWith(`# branch.${key} `))?.slice(key.length + 10) ?? null;
            const [ahead, behind] = (head('ab') ?? '+0 -0').split(' ').map(n => Math.abs(Number(n)));
            const last = await this._git('log', '-1', '--format=%ct%x09%s', '--', ...SAVED).catch(() => []);
            const [time, subject] = (last[0] ?? '').split('\t');
            this.status = {
                branch: head('head'), upstream: head('upstream'), ahead, behind,
                changes: lines.filter(l => !l.startsWith('#')).map(l => {
                    const kind = l[0] === '?' ? 'new' : l.split(' ')[1].includes('D') ? 'gone' : l.split(' ')[1].includes('A') ? 'new' : 'changed';
                    const path = l[0] === '?' ? l.slice(2) : l.split(' ').slice(l[0] === '2' ? 9 : 8).join(' ').split('\t')[0];
                    return {kind, path};
                }),
                saved: Number(time) || null, subject: subject ?? '',
            };
            this.error = null;
        } catch (e) {
            this.error = e.message;
        }
        this.emit();
    }

    async _job(words, job) {
        if (this.busy || !this.path)
            return false;
        this.busy = words;
        this.log = [];
        this.error = null;
        this.emit();
        let done = false;
        try {
            await job();
            done = true;
        } catch (e) {
            this.error = e.message;
        }
        this.busy = null;
        await this.refresh_after(this.error);
        return done;
    }

    async refresh_after(error) {
        await this.refresh();
        this.error = error ?? this.error;
        this.emit();
    }

    _say(text) {
        const plain = text.replace(/\x1b\[[0-9;]*m/g, '').trim();
        if (plain) {
            this.log.push(plain);
            this.emit();
        }
    }

    capture() {
        return this._job('Collecting your setup…', async () => {
            const r = await this.run(['./capture'], l => this._say(l));
            if (!r.ok)
                throw new Error(`capture stopped: ${this.log.at(-1) ?? 'no reason given'}`);
        });
    }

    commit(message) {
        return this._job('Saving…', async () => {
            await this._git('add', '-A', '--', ...SAVED);
            await this._git('commit', '-m', message, '--', ...SAVED);
        });
    }

    push() {
        return this._job('Sending to GitHub…', async () => {
            const r = await this.run(['git', 'push'], l => this._say(l));
            if (r.ok)
                return;
            const said = r.lines.join('\n');
            throw new Error(/rejected|non-fast-forward|fetch first/.test(said) ? 'GitHub has newer commits. Run git pull in the repo first, then send again.'
                : /resolve host|timed out|unreachable|Connection refused/i.test(said) ? 'GitHub cannot be reached. Everything is still saved here; send it later.'
                    : /Permission denied|publickey/i.test(said) ? 'GitHub did not accept this computer’s SSH key.'
                        : r.lines.filter(Boolean).slice(-3).join('\n') || 'git push failed');
        });
    }
}
