// Started by in-own-temp.mjs as the leader of a new process group. It runs the command in that
// group, reports how it ended, and stays until its parent is done. While the leader lives, the
// number of the group cannot belong to anybody else, so the parent can signal it safely.
import { spawn } from 'node:child_process';

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => {}); // meant for the command
// The parent is gone without a goodbye (KILL): nobody is left who could stop the command.
process.on('disconnect', () => process.kill(-process.pid, 'SIGKILL'));

const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit' });
child.on('error', (err) => process.send({ error: err.message }));
child.on('exit', (code, signal) => process.send({ code, signal }));
