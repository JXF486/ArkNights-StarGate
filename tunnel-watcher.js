// ArkNights StarGate - tunnel watcher + automatic rollback orchestrator (127.0.0.1:8889)
//
//  - Pure TCP CONNECT tunnel: relays encrypted bytes only, never decrypts anything
//    (zero token exposure).
//  - Auto-rollback triggers (either one, and only if injected.flag exists):
//      1) A CONNECT to the target host is observed (legacy trigger; in compose mode
//         the target page is served locally so this rarely fires).
//      2) The game process (cfg.gameProcess) exits - the real trigger in compose
//         mode, because the page never navigates away from the whitelisted URL.
//  - Rollback: t0 remove PAC + stop injection proxy; t0+15s stop PAC server, uninstall
//    the temporary CA, delete the flag. Everything is logged to watcher.log.
//  - WATCHER_TEST=1 disables auto-rollback (tunnel only, for testing).
const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const cfg = require('./config.json');

const PORT = Number(cfg.tunnelPort) || 8889;
let TRIGGER_HOST = '';
try { TRIGGER_HOST = new URL(String(cfg.targetOrigin || 'https://endfield.hypergryph.com')).hostname.toLowerCase(); } catch (e) {}
const GAME_PROCESS = String(cfg.gameProcess || 'arknights.exe').toLowerCase();
const AUTO_CLEANUP = process.env.WATCHER_TEST !== '1';
const FLAG_FILE = path.join(__dirname, 'injected.flag');
const LOG_FILE = path.join(__dirname, 'watcher.log');
const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const CA_NAME = 'NodeMITMProxyCA';
let landed = false;
let cleanupStarted = false;
let gameSeen = false;

function log(msg) {
  const line = new Date().toISOString() + ' ' + msg;
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch (e) {}
  console.log(msg);
}

function stopByPidFile(file) {
  try {
    const pid = parseInt(fs.readFileSync(path.join(__dirname, file), 'utf8').trim(), 10);
    if (!pid) return;
    // Verify the PID is really node.exe before killing (avoid PID-reuse accidents).
    execFile('tasklist.exe', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], (err, out) => {
      if (err || !out || out.toLowerCase().indexOf('"node.exe"') === -1) {
        log('stop ' + file + ': pid ' + pid + ' is not a running node.exe, skip');
        return;
      }
      try { process.kill(pid); log('stopped ' + file + ' (pid=' + pid + ')'); }
      catch (e) { log('kill ' + pid + ' failed: ' + e.message); }
    });
  } catch (e) {
    log('read ' + file + ' failed: ' + e.message);
  }
}

function autoCleanup() {
  if (cleanupStarted) return;
  if (!fs.existsSync(FLAG_FILE)) { log('cleanup skipped: no injected.flag'); return; }
  cleanupStarted = true;
  log('=== auto-cleanup started ===');
  execFile('reg.exe', ['delete', REG_KEY, '/v', 'AutoConfigURL', '/f'], (err, out, stderr) => {
    log('remove AutoConfigURL: ' + (err ? ((stderr || err.message) + '').trim() : 'ok'));
  });
  stopByPidFile('proxy.pid');
  setTimeout(() => {
    stopByPidFile('pac.pid');
    try { fs.unlinkSync(FLAG_FILE); log('injected.flag removed'); } catch (e) { log('flag: ' + e.message); }
    // Uninstall the CA and wait for certutil to finish before exiting
    let exiting = false;
    const exitSoon = (why) => {
      if (exiting) return;
      exiting = true;
      log('auto-cleanup finished (' + why + '), watcher exiting');
      setTimeout(() => process.exit(0), 300);
    };
    const safety = setTimeout(() => exitSoon('certutil timeout'), 10000);
    execFile('certutil.exe', ['-user', '-f', '-delstore', 'Root', CA_NAME], (err, out, stderr) => {
      clearTimeout(safety);
      log('uninstall CA: ' + (err ? ((stderr || err.message) + '').trim() : 'ok'));
      exitSoon('certutil done');
    });
  }, 15000);
}

function onLanded() {
  if (landed) return;
  if (!fs.existsSync(FLAG_FILE)) {
    log('target connection seen, but the channel page was never injected - not auto-cleaning');
    return;
  }
  landed = true;
  if (AUTO_CLEANUP) autoCleanup();
  else log('landed (WATCHER_TEST=1, cleanup disabled)');
}

// Poll: has the game process exited (after having been seen running)?
function checkGameExit() {
  try {
    if (!AUTO_CLEANUP || !fs.existsSync(FLAG_FILE)) return;
    execFile('tasklist.exe', ['/FI', 'IMAGENAME eq ' + GAME_PROCESS, '/FO', 'CSV', '/NH'], (err, out) => {
      const running = !err && out && out.toLowerCase().indexOf(GAME_PROCESS) !== -1;
      if (running) { gameSeen = true; return; }
      if (gameSeen) {
        gameSeen = false;
        log('game process exited');
        autoCleanup();
      }
    });
  } catch (e) {}
}
setInterval(checkGameExit, 5000);

const server = net.createServer((client) => {
  let buf = Buffer.alloc(0);
  let upstream = null;

  const teardown = () => {
    try { client.destroy(); } catch (e) {}
    try { if (upstream) upstream.destroy(); } catch (e) {}
  };
  client.on('error', teardown);
  client.on('close', () => { try { if (upstream) upstream.destroy(); } catch (e) {} });

  client.on('data', function onData(chunk) {
    buf = Buffer.concat([buf, chunk]);
    const idx = buf.indexOf('\r\n\r\n');
    if (idx === -1) return;
    client.removeListener('data', onData);
    const head = buf.slice(0, idx).toString('latin1');
    const m = head.match(/^CONNECT\s+([A-Za-z0-9.\-]+):(\d+)/);
    if (!m) {
      client.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      client.destroy();
      return;
    }
    const host = m[1].toLowerCase();
    const port = Number(m[2] || 443);
    const rest = buf.slice(idx + 4);
    buf = null;
    upstream = net.connect(port, host);
    upstream.on('error', teardown);
    upstream.on('close', () => { try { client.destroy(); } catch (e) {} });
    if (rest.length) upstream.write(rest); // buffered by the socket until connected
    upstream.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (host === TRIGGER_HOST) onLanded();
    });
    client.pipe(upstream);
    upstream.pipe(client);
  });
});

process.on('uncaughtException', () => {});
process.on('unhandledRejection', () => {});

try { fs.writeFileSync(path.join(__dirname, 'watcher.pid'), String(process.pid)); } catch (e) {}

server.listen(PORT, '127.0.0.1', () => {
  log(
    'tunnel-watcher on 127.0.0.1:' + PORT +
    ' | trigger: ' + (TRIGGER_HOST || 'n/a') + ' or game exit (' + GAME_PROCESS + ')' +
    ' | auto-cleanup: ' + AUTO_CLEANUP
  );
});