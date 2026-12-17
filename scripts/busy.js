// Is a SITHUB (or the planner) still running that would keep this folder's files busy during an update (git can't
// write .git, npm can't replace node_modules: "EBUSY", "Permission denied")? Lists the node.exe processes running
// src/server.js, with the ports they answer on: exit code 1 when there are some, 0 when there are none (or it
// couldn't tell). With --stop, ends them. Used by update.bat and CIManager-Setup.bat; Windows only (elsewhere: 0).
const { execFileSync } = require('child_process');

if (process.platform !== 'win32') process.exit(0);
// --leftovers: end the copies left behind (stopped, no port, waiting for a debugger) before anything else
if (process.argv.includes('--leftovers')) {
  const ended = require('../src/leftovers').endLeftovers();
  for (const p of ended) console.log(`      Ended a SITHUB left behind (PID ${p.pid}): stopped, but still holding its files.`);
  process.exit(0);
}
const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', timeout: 30000, windowsHide: true });
let list = [];
try {
  const out = ps(`Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.CommandLine -match 'server\\.js' } | ForEach-Object { $p = $_.ProcessId; $ports = (Get-NetTCPConnection -State Listen -OwningProcess $p -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique) -join ','; "$p|$ports|$($_.CommandLine)" }`);
  list = out.split(/\r?\n/).filter(Boolean).map((l) => { const [pid, ports, ...cmd] = l.split('|'); return { pid: Number(pid), ports, cmd: cmd.join('|').trim() }; });
} catch { process.exit(0); } // couldn't tell: carry on as before
if (!list.length) process.exit(0);

if (process.argv.includes('--stop')) {
  for (const p of list) {
    try { execFileSync('taskkill', ['/pid', String(p.pid), '/f'], { stdio: 'ignore', windowsHide: true }); console.log(`      Stopped PID ${p.pid}.`); } catch { console.log(`      Couldn't stop PID ${p.pid} (close it in Task Manager).`); }
  }
  process.exit(0);
}
console.log('      SITHUB is still running here, which keeps its files busy:');
for (const p of list) console.log(`        PID ${p.pid}${p.ports ? `, port ${p.ports}` : ''}: ${p.cmd}`);
process.exit(1);
