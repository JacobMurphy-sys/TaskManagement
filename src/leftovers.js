'use strict';
// Leftover SITHUB copies (Windows): node.exe processes running SITHUB's src/server.js that no longer answer on any
// port and have been around for a while. A copy stopped while Node runs with a debugger (NODE_OPTIONS with --inspect
// or an editor's auto attach) prints "Waiting for the debugger to disconnect..." and stays alive, holding the
// database's lock file and the log: the next start then fails with "EBUSY ... taskmgr.db.lock" until the PC is
// restarted. A copy that's really running (the app, the planner) answers on its port and is never touched; one
// started in the last minute isn't either (it may not have opened its port yet).

const { execFileSync } = require('child_process');

const MIN_AGE_S = 60;

// → [{ pid, ports: '3000,…' or '', age: seconds, cmd }] (not this process); [] elsewhere or when it can't tell
function list() {
  if (process.platform !== 'win32') return [];
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.CommandLine -match 'server\\.js' } | ForEach-Object { $p = $_.ProcessId; `
      + `$ports = (Get-NetTCPConnection -State Listen -OwningProcess $p -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique) -join ','; `
      + `$age = [int]((Get-Date) - $_.CreationDate).TotalSeconds; "$p|$ports|$age|$($_.CommandLine)" }`],
    { encoding: 'utf8', timeout: 30000, windowsHide: true });
    return out.split(/\r?\n/).filter(Boolean).map((l) => { const [pid, ports, age, ...cmd] = l.split('|'); return { pid: Number(pid), ports: ports || '', age: Number(age) || 0, cmd: cmd.join('|').trim() }; });
  } catch { return []; }
}

// ends the leftovers (no port, older than a minute) → the ones ended
function endLeftovers() {
  const ended = [];
  for (const p of list().filter((x) => !x.ports && x.age >= MIN_AGE_S)) {
    try { execFileSync('taskkill', ['/pid', String(p.pid), '/f'], { stdio: 'ignore', windowsHide: true }); ended.push(p); } catch { /* gone already, or not ours to end */ }
  }
  return ended;
}

// started with a debugger? (then a stopped copy waits for it and keeps its files busy) → what says so, or null
function debuggerOn() {
  const all = `${process.execArgv.join(' ')} ${process.env.NODE_OPTIONS || ''}`;
  return /--inspect|js-debug|bootloader/i.test(all) ? all.trim() : null;
}

module.exports = { list, endLeftovers, debuggerOn, MIN_AGE_S };
