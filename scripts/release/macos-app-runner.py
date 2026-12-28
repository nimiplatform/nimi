#!/usr/bin/env python3
"""Session-scoped ephemeral Tart macOS runner for approved Nimi App builds."""
import argparse
from contextlib import contextmanager, suppress
import datetime as dt
import http.client
from ipaddress import ip_address, ip_network
import json
import os
from pathlib import Path
import re
import shutil
import signal
import socket
import struct
import subprocess as sp
import sys
import threading
import time
import uuid

ROOT = Path.home() / '.nimi-build'
TART = ROOT / 'tools/tart.app/Contents/MacOS/tart'
UPSTREAM_IMAGE = 'ghcr.io/cirruslabs/macos-tahoe-xcode@sha256:923c98d32e40ffadb6e6815a9722124b7a57bdf7d7763a708a2b28d1970831bd'
BASE_VM = 'nimi-mac-runner-base'
GROUP_ID = int(os.environ.get('NIMI_MAC_GROUP_ID', '3'))
GROUP_NAME = 'nimi-app-build'
RUNNER_LABEL = 'nimi-app-mac'
ORG_ACTIONS = 'orgs/nimiplatform/actions'
EGRESS_SCRIPT = Path(__file__).with_name('macos-app-egress.mjs')
VSOCK_PORT = 18888
VSOCK_EXEC_C = r"""
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/vsock.h>
#include <sys/wait.h>
#include <unistd.h>

static void relay(int rfd, int wfd) {
    char buf[65536];
    for (;;) {
        ssize_t n = read(rfd, buf, sizeof(buf));
        if (n <= 0) break;
        ssize_t off = 0;
        while (off < n) {
            ssize_t w = write(wfd, buf + off, (size_t)(n - off));
            if (w <= 0) return;
            off += w;
        }
    }
}

int main(int argc, char **argv) {
    if (argc < 3) return 64;
    signal(SIGPIPE, SIG_IGN);
    int fd = socket(AF_VSOCK, SOCK_STREAM, 0);
    if (fd < 0) { perror("socket"); return 1; }
    int one = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_vm addr;
    memset(&addr, 0, sizeof(addr));
    addr.svm_len = sizeof(addr);
    addr.svm_family = AF_VSOCK;
    addr.svm_port = (unsigned int)atoi(argv[1]);
    addr.svm_cid = VMADDR_CID_ANY;
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0) { perror("bind"); return 2; }
    if (listen(fd, 1) < 0) { perror("listen"); return 3; }
    struct sockaddr_vm peer;
    socklen_t plen = sizeof(peer);
    int c = accept(fd, (struct sockaddr *)&peer, &plen);
    if (c < 0) { perror("accept"); return 4; }
    close(fd);
    if (peer.svm_cid != VMADDR_CID_HOST) { close(c); return 5; }
    int to_child[2], from_child[2];
    if (pipe(to_child) < 0 || pipe(from_child) < 0) { perror("pipe"); return 6; }
    pid_t child = fork();
    if (child < 0) { perror("fork"); return 7; }
    if (child == 0) {
        dup2(to_child[0], 0);
        dup2(from_child[1], 1);
        close(to_child[0]); close(to_child[1]);
        close(from_child[0]); close(from_child[1]);
        close(c);
        execv(argv[2], argv + 2);
        perror("execv");
        _exit(127);
    }
    close(to_child[0]);
    close(from_child[1]);
    pid_t pump = fork();
    if (pump == 0) {
        close(to_child[1]);
        relay(from_child[0], c);
        shutdown(c, SHUT_WR);
        _exit(0);
    }
    close(from_child[0]);
    relay(c, to_child[1]);
    close(to_child[1]);
    waitpid(pump, NULL, 0);
    close(c);
    kill(child, SIGTERM);
    waitpid(child, NULL, 0);
    return 0;
}
"""

TART_ENV = {
    'HOME': str(ROOT / 'cache/home'),
    'PATH': '/usr/bin:/bin:/usr/sbin:/sbin',
    'TART_HOME': str(ROOT / 'base'),
    'TART_NO_AUTO_PRUNE': '1',
    'LC_ALL': 'en_US.UTF-8',
}
DRAIN = ROOT / 'run/drain'
STATE = ROOT / 'run/runner-state.json'
LOCK = ROOT / 'run/lock'
VM_RE = re.compile(r'^nimi-[a-f0-9]{16}$')
HOST_RE = re.compile(r'^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
BLOCKED_SUFFIXES = (
    '.localhost', '.local', '.localdomain', '.lan',
    '.home', '.home.arpa', '.internal', '.corp', '.intranet', '.arpa',
)
HEADER = struct.Struct('!BII')
READY, OPEN, DATA, CLOSE, CONNECTED = range(5)
MAX_STREAMS = 512


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')


def save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, indent=2) + '\n')
    tmp.replace(path)


def validate_authority(authority):
    """Allow only public DNS hostnames on port 443. Block IP literals and private/local suffixes."""
    host, sep, port = authority.strip().lower().partition(':')
    if sep != ':' or port != '443' or not host or len(host) > 253 or not host.isascii():
        raise ValueError('Disallowed CONNECT destination')
    bare = host[1:-1] if host.startswith('[') and host.endswith(']') else host
    try:
        ip_address(bare)
    except ValueError:
        pass
    else:
        raise ValueError('IP literal CONNECT disallowed')
    if host == 'localhost' or not HOST_RE.fullmatch(host) or any(host.endswith(s) for s in BLOCKED_SUFFIXES):
        raise ValueError('Private or invalid hostname disallowed')
    return host


def is_public_ip(addr, local_ips):
    if addr in local_ips or not addr.is_global or addr.is_multicast or addr.is_reserved:
        return False
    if addr.version == 4:
        return addr not in ip_network('192.0.0.0/24') and addr not in ip_network('192.88.99.0/24')
    return (addr in ip_network('2000::/3') and not addr.sixtofour
            and not addr.teredo and not addr.ipv4_mapped)


def system_https_proxy():
    raw = sp.check_output(['/usr/sbin/scutil', '--proxy'], text=True, timeout=5)
    settings = dict(re.findall(r'^\s*(HTTPS\w+) : (\S+)', raw, re.M))
    if settings.get('HTTPSEnable') != '1':
        return None
    if settings.get('HTTPSProxy') != '127.0.0.1' or not settings.get('HTTPSPort', '').isdigit():
        raise RuntimeError('Unsupported system HTTPS proxy configuration')
    return int(settings['HTTPSPort'])


def open_upstream(authority, proxy_port):
    host = validate_authority(authority)
    answers = socket.getaddrinfo(host + '.', 443, type=socket.SOCK_STREAM)
    raw = sp.check_output(['/sbin/ifconfig', '-a'], text=True, timeout=5,
                          stderr=sp.DEVNULL, env={'LC_ALL': 'C'})
    local_ips = {ip_address(ip) for ip in re.findall(r'^\s*inet6?\s+([.0-9a-fA-F:]+)', raw, re.M)}
    if not answers or any(not is_public_ip(ip_address(a[4][0]), local_ips) for a in answers):
        raise ValueError('Resolved to non-public address')
    family, kind, proto, _, addr = answers[0]
    if proxy_port is not None:
        # Tunnel to the checked address. The guest still negotiates TLS for host.
        conn = http.client.HTTPConnection('127.0.0.1', proxy_port, timeout=20)
        conn.set_tunnel(addr[0], 443)
        conn.connect()
        return conn.sock
    sock = socket.socket(family, kind, proto)
    sock.settimeout(20)
    sock.connect(addr)
    return sock


class EgressBridge:
    url = 'http://127.0.0.1:18888'

    def __init__(self, proc, proxy_port):
        self.proc = proc
        self.proxy_port = proxy_port
        self.ready = threading.Event()
        self.writer = threading.Lock()
        self.lock = threading.Lock()
        self.streams = {}
        self.active = set()
        self.reader = threading.Thread(target=self._read, daemon=True)
        self.reader.start()

    @property
    def alive(self):
        return self.ready.is_set() and self.reader.is_alive() and self.proc.poll() is None

    def _send(self, op, key, data=b''):
        frame = HEADER.pack(op, key, len(data)) + data
        with self.writer:
            self.proc.write_all(frame)

    def _upstream(self, key, target):
        sock = None
        try:
            sock = open_upstream(target.decode('ascii'), self.proxy_port)
            with self.lock:
                if key not in self.streams or self.proc.poll() is not None:
                    return
                self.streams[key] = sock
            sock.settimeout(300)
            self._send(CONNECTED, key)
            while chunk := sock.recv(65536):
                self._send(DATA, key, chunk)
        except (ValueError, OSError, sp.SubprocessError, http.client.HTTPException):
            pass
        finally:
            if sock:
                with suppress(OSError):
                    sock.close()
            with self.lock:
                self.streams.pop(key, None)
            with suppress(OSError, ValueError):
                self._send(CLOSE, key)
            with self.lock:
                self.active.discard(threading.current_thread())

    def _read(self):
        last = 0
        try:
            if self.proc.read_exact(HEADER.size) != HEADER.pack(READY, 0, 0):
                return
            self.ready.set()
            while frame := self.proc.read_exact(HEADER.size):
                if len(frame) != HEADER.size:
                    return
                op, key, size = HEADER.unpack(frame)
                if size > 65536 or not key:
                    return
                chunk = self.proc.read_exact(size) if size else b''
                if len(chunk) != size:
                    return
                if op == OPEN and key > last and 0 < size <= 257:
                    last = key
                    with self.lock:
                        if len(self.active) >= MAX_STREAMS:
                            self._send(CLOSE, key)
                            continue
                        t = threading.Thread(target=self._upstream, args=(key, chunk), daemon=True)
                        self.active.add(t)
                        self.streams[key] = None
                        t.start()
                    continue
                with self.lock:
                    sock = self.streams.pop(key, None) if op == CLOSE else self.streams.get(key)
                if op not in (DATA, CLOSE) or (op == CLOSE and size):
                    return
                if sock is None:
                    continue
                try:
                    if op == CLOSE:
                        sock.shutdown(socket.SHUT_RDWR)
                    else:
                        sock.sendall(chunk)
                except OSError:
                    sock.close()
        except (struct.error, OSError, ValueError) as exc:
            print(now(), 'egress read stopped:', type(exc).__name__, exc, flush=True)
        finally:
            self.ready.clear()
            if self.proc.poll() is None:
                self.proc.terminate()

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(5)
            except sp.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        with self.lock:
            workers = list(self.active)
            for sock in self.streams.values():
                if sock:
                    with suppress(OSError):
                        sock.shutdown(socket.SHUT_RDWR)
            self.streams.clear()
        self.reader.join(timeout=5)
        for worker in workers:
            worker.join(timeout=2)


class _VsockStream:
    def __init__(self, sock):
        self._sock = sock
        self._closed = False

    def write_all(self, data):
        self._sock.sendall(data)

    def read_exact(self, n):
        if n == 0:
            return b''
        buf = bytearray()
        while len(buf) < n:
            chunk = self._sock.recv(n - len(buf))
            if not chunk:
                return bytes(buf)
            buf.extend(chunk)
        return bytes(buf)

    def poll(self):
        return 0 if self._closed else None

    def terminate(self):
        self._closed = True
        with suppress(OSError):
            self._sock.shutdown(socket.SHUT_RDWR)
        with suppress(OSError):
            self._sock.close()

    def kill(self):
        self.terminate()

    def wait(self, timeout=None):
        return 0


@contextmanager
def start_egress(vm_name):
    proxy_port = system_https_proxy()
    sock_path = ROOT / 'base/vms' / vm_name / f'vsock-{VSOCK_PORT}.sock'
    cmd = [
        str(TART), 'exec', vm_name,
        '/opt/nimi-runner/vsock-exec', str(VSOCK_PORT),
        '/opt/nimi-runner/proxy-node/bin/node', '/opt/nimi-runner/egress.mjs',
    ]
    gproc = sp.Popen(cmd, env=TART_ENV, stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.PIPE)
    usock = None
    bridge = None
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if gproc.poll() is not None:
                err = (gproc.stderr.read() or b'').decode(errors='replace').strip()
                raise RuntimeError(f'Guest egress helper exited ({gproc.returncode}): {err}')
            if sock_path.exists():
                candidate = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                try:
                    candidate.connect(str(sock_path))
                    candidate.settimeout(12)
                    first = candidate.recv(1, socket.MSG_PEEK)
                    if first == b'\x00':
                        candidate.settimeout(None)
                        usock = candidate
                        break
                except OSError:
                    pass
                candidate.close()
            time.sleep(0.25)
        if usock is None:
            raise RuntimeError('Guest vsock egress bridge did not become ready')
        bridge = EgressBridge(_VsockStream(usock), proxy_port)
        if not bridge.ready.wait(10) or not bridge.alive:
            raise RuntimeError('Guest egress handshake failed')
        yield bridge
    finally:
        if bridge:
            bridge.stop()
        elif usock:
            with suppress(OSError):
                usock.close()
        if gproc.poll() is None:
            gproc.terminate()
            with suppress(sp.TimeoutExpired):
                gproc.wait(5)
            if gproc.poll() is None:
                gproc.kill()


def org_env():
    env_path = Path(os.environ.get('NIMI_MAC_ENV_FILE', Path(__file__).resolve().parents[2] / '.env'))
    key = os.environ.get('NIMI_MAC_TOKEN_KEY', 'NIMI_MAC_RUNNER_TOKEN')
    if not re.fullmatch(r'[A-Z_][A-Z0-9_]*', key):
        raise ValueError('Invalid token key name')
    if env_path.is_symlink() or not env_path.is_file() or env_path.stat().st_uid != os.getuid() or (env_path.stat().st_mode & 0o077):
        raise RuntimeError(f'Operator env file must be user-owned mode 0600: {env_path}')
    matches = re.findall(
        rf"""^[ \t]*(?:export[ \t]+)?{key}[ \t]*=[ \t]*["']?([A-Za-z0-9_]+)["']?[ \t]*(?:#[^\n]*)?$""",
        env_path.read_text(),
        re.M,
    )
    if len(matches) != 1:
        raise RuntimeError(f'Expected exactly one {key} entry in {env_path}')
    env = {k: os.environ[k] for k in ('PATH', 'HOME', 'LANG', 'LC_ALL') if k in os.environ}
    env['GH_TOKEN'] = matches[0]
    return env


def org_api(suffix, body=None, method='GET'):
    path = f'{ORG_ACTIONS}/{suffix}'
    cmd = ['gh', 'api', '--hostname', 'github.com', '--method', method, path]
    if body is not None:
        cmd += ['--input', '-']
    env = org_env()
    for attempt in range(3):
        try:
            res = sp.run(cmd, env=env, input=json.dumps(body).encode() if body is not None else None,
                         capture_output=True, timeout=40)
            if res.returncode == 0:
                return json.loads(res.stdout) if res.stdout else None
            m = re.search(rb'HTTP (\d+)', res.stderr)
            status = int(m[1]) if m else 0
        except sp.TimeoutExpired:
            status = 0
        if status == 404 and method in ('GET', 'DELETE') and suffix.startswith('runners/'):
            return None
        if 0 < status < 500 or method != 'GET' or attempt == 2:
            raise RuntimeError(f'GitHub org API {method} {suffix} failed (HTTP {status or "transport"})')
        time.sleep(2)


def validate_group(group=None):
    """GitHub Group 3 is the single source of truth for allowed repos and workflow SHA."""
    if group is None:
        group = org_api(f'runner-groups/{GROUP_ID}')
    if not (
        isinstance(group, dict)
        and group.get('id') == GROUP_ID
        and group.get('name') == GROUP_NAME
        and group.get('default') is False
        and group.get('visibility') in ('selected', 'all')
        and group.get('restricted_to_workflows') is True
        and isinstance(group.get('selected_workflows'), list)
        and len(group['selected_workflows']) == 1
        and re.fullmatch(
            r'nimiplatform/nimi/\.github/workflows/nimi-app-macos-build\.yml@[a-f0-9]{40}',
            group['selected_workflows'][0],
        )
    ):
        raise RuntimeError('Runner group 3 must remain non-default and restricted to one pinned workflow SHA')
    return group


def tart(*args, timeout=120, input_bytes=None):
    return sp.run([str(TART), *args], env=TART_ENV, cwd=ROOT, check=True,
                  timeout=timeout, capture_output=True, input=input_bytes).stdout


def local_vms():
    return tart('list', '--source', 'local', '--quiet').decode().splitlines()


def delete_vm(vm_name):
    if vm_name not in local_vms():
        return
    with suppress(sp.CalledProcessError, sp.TimeoutExpired):
        tart('stop', vm_name, '--timeout', '10', timeout=30)
    tart('delete', vm_name, timeout=60)


def drop_frames(sock):
    try:
        while sock.recv(65536):
            pass
    except OSError:
        return


def boot_vm(vm_name, log_path):
    sink, nic = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
    threading.Thread(target=drop_frames, args=(sink,), daemon=True).start()
    with nic, log_path.open('ab') as log:
        proc = sp.Popen(
            [str(TART), 'run', vm_name, '--no-graphics', '--no-clipboard',
             '--no-audio', '--no-usb-accessories', '--net-fd', str(nic.fileno()),
             '--vsock-socket', str(VSOCK_PORT)],
            env=TART_ENV, stdin=sp.DEVNULL, stdout=log, stderr=log, pass_fds=(nic.fileno(),),
        )
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            sink.close()
            raise RuntimeError(f'VM {vm_name} exited during boot')
        try:
            if tart('exec', vm_name, '/usr/bin/uname', '-m', timeout=6).strip() == b'arm64':
                # Sync guest clock if drifted > 30s (offline guest has no NTP).
                if abs(int(tart('exec', vm_name, '/bin/date', '+%s', timeout=10)) - time.time()) > 30:
                    when = dt.datetime.now(dt.timezone.utc).strftime('%m%d%H%M%Y.%S')
                    tart('exec', vm_name, '/usr/bin/sudo', '-n', '/bin/date', '-u', when, timeout=15)
                return proc, sink
        except (sp.CalledProcessError, sp.TimeoutExpired):
            time.sleep(2)
    proc.terminate()
    sink.close()
    raise TimeoutError(f'VM {vm_name} guest agent timed out')


def cleanup_stale():
    for vm in local_vms():
        if VM_RE.fullmatch(vm):
            print(now(), 'cleaning stale VM', vm, flush=True)
            delete_vm(vm)
    with suppress(RuntimeError):
        data = org_api(f'runner-groups/{GROUP_ID}/runners?per_page=100')
        for r in (data or {}).get('runners', []):
            if VM_RE.fullmatch(r.get('name', '')) and not r.get('busy'):
                print(now(), 'cleaning stale runner', r['id'], r['name'], flush=True)
                org_api(f"runners/{r['id']}", method='DELETE')


def install_base_toolchains(vm_name):
    """Install hosted macOS parity toolchains (Rust, llvm-objcopy, uv) through our egress proxy."""
    tart('exec', '-i', vm_name, '/bin/bash', '-ec', '/bin/cat > /opt/nimi-runner/egress.mjs',
         input_bytes=EGRESS_SCRIPT.read_bytes(), timeout=20)
    with start_egress(vm_name) as bridge:
        print(now(), 'installing Rust (rustup), llvm (llvm-objcopy), and uv into base image', flush=True)
        tart('exec', vm_name, '/bin/bash', '-ec',
             f'export PATH="$HOME/.cargo/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin" '
             f'http_proxy={bridge.url} https_proxy={bridge.url} HTTP_PROXY={bridge.url} HTTPS_PROXY={bridge.url} '
             f'HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1; '
             f'if ! command -v cargo >/dev/null 2>&1; then '
             f'curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path; '
             f'fi; '
             f'if ! command -v uv >/dev/null 2>&1; then brew install uv; fi; '
             f'if [ ! -x /opt/homebrew/opt/llvm/bin/llvm-objcopy ]; then brew install llvm; fi; '
             f'cargo --version && rustc --version && uv --version && /opt/homebrew/opt/llvm/bin/llvm-objcopy --version | head -n1',
             timeout=600)


def refresh_base():
    """Update existing nimi-mac-runner-base in place (via atomic clone/swap) with parity toolchains."""
    if BASE_VM not in local_vms():
        raise RuntimeError(f'Base VM {BASE_VM} does not exist; run setup-base first')
    tmp_vm = 'nimi-base-' + uuid.uuid4().hex[:8]
    log_path = ROOT / 'logs/refresh-base.log'
    log_path.parent.mkdir(parents=True, exist_ok=True)
    proc = sink = None
    try:
        print(now(), 'cloning existing base image into', tmp_vm, flush=True)
        tart('clone', BASE_VM, tmp_vm, '--prune-limit', '0', timeout=120)
        tart('set', tmp_vm, '--cpu', '8', '--memory', '28672')
        proc, sink = boot_vm(tmp_vm, log_path)
        install_base_toolchains(tmp_vm)
        tart('stop', tmp_vm, '--timeout', '15', timeout=45)
        proc.wait(timeout=30)
        proc = None
        tart('delete', BASE_VM, timeout=60)
        tart('rename', tmp_vm, BASE_VM, timeout=60)
        print(now(), 'refreshed local base VM:', BASE_VM, flush=True)
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            with suppress(sp.TimeoutExpired):
                proc.wait(15)
        if sink:
            sink.close()
        if tmp_vm in local_vms():
            delete_vm(tmp_vm)


def setup_base():
    """One-time preparation of nimi-mac-runner-base with Node proxy runtime + GitHub Actions runner."""
    node_tgz = ROOT / 'cache/tools/node.tar.gz'
    runner_tgz = ROOT / 'cache/runner/runner.tar.gz'
    for f in (node_tgz, runner_tgz, EGRESS_SCRIPT):
        if not f.is_file():
            raise RuntimeError(f'Missing required local file: {f}')
    tmp_vm = 'nimi-base-' + uuid.uuid4().hex[:8]
    log_path = ROOT / 'logs/setup-base.log'
    log_path.parent.mkdir(parents=True, exist_ok=True)
    proc = sink = None
    try:
        print(now(), 'cloning upstream image into', tmp_vm, flush=True)
        tart('clone', UPSTREAM_IMAGE, tmp_vm, '--prune-limit', '0', timeout=180)
        tart('set', tmp_vm, '--cpu', '8', '--memory', '28672')
        proc, sink = boot_vm(tmp_vm, log_path)
        tart('exec', tmp_vm, '/usr/bin/sudo', '-n', '/bin/mkdir', '-p', '/opt/nimi-runner/proxy-node', '/opt/nimi-runner/runner', timeout=20)
        tart('exec', tmp_vm, '/usr/bin/sudo', '-n', '/usr/sbin/chown', '-R', 'admin:staff', '/opt/nimi-runner', timeout=20)

        def push_file(local_path, remote_path):
            with local_path.open('rb') as src:
                parts = []
                for idx, chunk in enumerate(iter(lambda: src.read(4 * 1024 * 1024), b'')):
                    part = f'/private/tmp/part-{idx:05d}'
                    parts.append(part)
                    for attempt in range(3):
                        try:
                            tart('exec', '-i', tmp_vm, '/bin/bash', '-ec', f'/bin/cat > {part}', input_bytes=chunk, timeout=30)
                            break
                        except sp.CalledProcessError:
                            if attempt == 2:
                                raise
                            time.sleep(1)
            tart('exec', tmp_vm, '/bin/bash', '-ec', f'/bin/cat {" ".join(parts)} > {remote_path} && /bin/rm -f {" ".join(parts)}', timeout=60)

        print(now(), 'installing proxy-node and Actions runner into base image', flush=True)
        push_file(node_tgz, '/private/tmp/node.tar.gz')
        push_file(runner_tgz, '/private/tmp/runner.tar.gz')
        tart('exec', tmp_vm, '/bin/bash', '-ec',
             'tar -xzf /private/tmp/node.tar.gz -C /opt/nimi-runner/proxy-node --strip-components=1 '
             '&& tar -xzf /private/tmp/runner.tar.gz -C /opt/nimi-runner/runner '
             '&& rm -f /private/tmp/node.tar.gz /private/tmp/runner.tar.gz',
             timeout=120)
        tart('exec', '-i', tmp_vm, '/bin/bash', '-ec', '/bin/cat > /opt/nimi-runner/egress.mjs',
             input_bytes=EGRESS_SCRIPT.read_bytes(), timeout=20)
        tart('exec', '-i', tmp_vm, '/bin/bash', '-ec',
             '/bin/cat > /private/tmp/vsock-exec.c '
             '&& /usr/bin/clang -O2 /private/tmp/vsock-exec.c -o /opt/nimi-runner/vsock-exec '
             '&& /bin/rm -f /private/tmp/vsock-exec.c',
             input_bytes=VSOCK_EXEC_C.encode(), timeout=60)
        # Verify installed binaries cleanly, then bake hosted macOS parity toolchains (Rust, llvm-objcopy, uv).
        tart('exec', tmp_vm, '/opt/nimi-runner/proxy-node/bin/node', '-v', timeout=15)
        tart('exec', tmp_vm, '/bin/test', '-x', '/opt/nimi-runner/vsock-exec', timeout=15)
        tart('exec', tmp_vm, '/bin/test', '-x', '/opt/nimi-runner/runner/bin/Runner.Listener', timeout=15)
        install_base_toolchains(tmp_vm)
        tart('stop', tmp_vm, '--timeout', '15', timeout=45)
        proc.wait(timeout=30)
        proc = None
        if BASE_VM in local_vms():
            tart('delete', BASE_VM, timeout=60)
        tart('rename', tmp_vm, BASE_VM, timeout=60)
        print(now(), 'prepared local base VM:', BASE_VM, flush=True)
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
            with suppress(sp.TimeoutExpired):
                proc.wait(15)
        if sink:
            sink.close()
        if tmp_vm in local_vms():
            delete_vm(tmp_vm)


def run_one_ephemeral_vm(state_cb):
    if shutil.disk_usage(ROOT).free < 40 * 1024**3:
        raise RuntimeError('Low disk space (< 40 GiB free)')
    group = validate_group()
    vm_name = 'nimi-' + uuid.uuid4().hex[:16]
    log_path = ROOT / 'logs' / f'{vm_name}.log'
    log_path.parent.mkdir(parents=True, exist_ok=True)
    proc = sink = listener = None
    runner_id = None
    try:
        state_cb('starting-vm', vm=vm_name, workflow=group['selected_workflows'][0])
        tart('clone', BASE_VM, vm_name, '--prune-limit', '0', timeout=120)
        tart('set', vm_name, '--cpu', '8', '--memory', '28672', '--random-mac', '--random-serial')
        proc, sink = boot_vm(vm_name, log_path)
        # Keep egress.mjs current with the checkout without rebuilding base image.
        tart('exec', '-i', vm_name, '/bin/bash', '-ec', '/bin/cat > /opt/nimi-runner/egress.mjs',
             input_bytes=EGRESS_SCRIPT.read_bytes(), timeout=20)
        with start_egress(vm_name) as bridge:
            reg = org_api('runners/generate-jitconfig', {
                'name': vm_name,
                'runner_group_id': GROUP_ID,
                'labels': [RUNNER_LABEL],
                'work_folder': '_work',
            }, method='POST')
            runner_id = reg['runner']['id']
            jit_config = reg['encoded_jit_config']
            setup = f"""set -euo pipefail
export PATH="$HOME/.cargo/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
export http_proxy={bridge.url} https_proxy={bridge.url}
export HTTP_PROXY={bridge.url} HTTPS_PROXY={bridge.url}
export no_proxy=localhost,127.0.0.1,::1,[::1] NO_PROXY=localhost,127.0.0.1,::1,[::1]
export NODE_USE_ENV_PROXY=1
export TURBO_ENV_MODE=loose
export SSL_CERT_FILE=/etc/ssl/cert.pem REQUESTS_CA_BUNDLE=/etc/ssl/cert.pem
export RUNNER_TOOL_CACHE=/private/tmp/nimi-toolcache
mkdir -p "$RUNNER_TOOL_CACHE"
cd /opt/nimi-runner/runner
read -r ACTIONS_RUNNER_INPUT_JITCONFIG
export ACTIONS_RUNNER_INPUT_JITCONFIG
exec ./bin/Runner.Listener run"""
            listener = sp.Popen(
                [str(TART), 'exec', '-i', vm_name, '/bin/bash', '-c', setup],
                env=TART_ENV, stdin=sp.PIPE, stdout=sp.DEVNULL, stderr=sp.DEVNULL,
            )
            listener.stdin.write(jit_config.encode() + b'\n')
            listener.stdin.flush()
            state_cb('waiting', vm=vm_name, runner_id=runner_id, busy=False)
            last_poll = 0.0
            busy = False
            while listener.poll() is None:
                if not bridge.alive or proc.poll() is not None:
                    print(now(), vm_name, 'bridge or VM ended unexpectedly', flush=True)
                    break
                if time.monotonic() - last_poll >= 15.0:
                    last_poll = time.monotonic()
                    with suppress(RuntimeError):
                        info = org_api(f'runners/{runner_id}')
                        if info is None:
                            break
                        new_busy = bool(info.get('busy'))
                        if new_busy != busy:
                            busy = new_busy
                            state_cb('building' if busy else 'waiting', vm=vm_name, runner_id=runner_id, busy=busy)
                if DRAIN.exists() and not busy:
                    print(now(), 'drain requested while idle; releasing', vm_name, flush=True)
                    break
                time.sleep(1)
            if listener.poll() is not None:
                print(now(), vm_name, 'job completed (listener exit', listener.returncode, ')', flush=True)
    finally:
        state_cb('cleaning', vm=vm_name, runner_id=runner_id)
        if listener:
            with suppress(BrokenPipeError, OSError):
                listener.stdin.close()
            if listener.poll() is None:
                listener.terminate()
                with suppress(sp.TimeoutExpired):
                    listener.wait(10)
                if listener.poll() is None:
                    listener.kill()
        if runner_id is not None:
            with suppress(RuntimeError):
                org_api(f'runners/{runner_id}', method='DELETE')
        if proc and proc.poll() is None:
            with suppress(sp.CalledProcessError, sp.TimeoutExpired):
                tart('stop', vm_name, '--timeout', '10', timeout=25)
            with suppress(sp.TimeoutExpired):
                proc.wait(15)
            if proc.poll() is None:
                proc.terminate()
        if sink:
            sink.close()
        with suppress(sp.CalledProcessError, sp.TimeoutExpired):
            delete_vm(vm_name)


def serve():
    if BASE_VM not in local_vms():
        raise RuntimeError(f'Base VM {BASE_VM} missing. Run setup-base first.')
    cleanup_stale()
    DRAIN.unlink(missing_ok=True)
    signal.signal(signal.SIGTERM, lambda *_: DRAIN.touch())
    signal.signal(signal.SIGINT, lambda *_: DRAIN.touch())
    state = {'pid': os.getpid(), 'started': now(), 'group': GROUP_ID, 'label': RUNNER_LABEL}

    def update(status, **extra):
        state.update(state=status, updated=now(), **extra)
        save_json(STATE, state)
        print(now(), status, extra.get('vm', ''), extra.get('detail', ''), flush=True)

    with sp.Popen(['/usr/bin/caffeinate', '-i', '-w', str(os.getpid())]) as awake:
        try:
            while not DRAIN.exists():
                try:
                    run_one_ephemeral_vm(update)
                except Exception as exc:
                    update('backoff', detail=str(exc))
                    for _ in range(15):
                        if DRAIN.exists():
                            break
                        time.sleep(1)
        finally:
            awake.terminate()
            cleanup_stale()
            DRAIN.touch()
            update('stopped', vm=None, runner_id=None, busy=False)


def start_background():
    log = ROOT / 'logs/service.log'
    log.parent.mkdir(parents=True, exist_ok=True)
    env = {k: os.environ[k] for k in ('HOME', 'PATH', 'LANG', 'LC_ALL', 'GH_CONFIG_DIR',
                                      'NIMI_MAC_ENV_FILE', 'NIMI_MAC_TOKEN_KEY', 'NIMI_MAC_GROUP_ID') if k in os.environ}
    with log.open('ab') as out:
        proc = sp.Popen([sys.executable, '-E', '-s', '-B', str(Path(__file__).resolve()), 'serve'],
                        cwd=ROOT, env=env, stdin=sp.DEVNULL, stdout=out, stderr=out, start_new_session=True)
    for _ in range(60):
        if proc.poll() is not None:
            raise RuntimeError('Runner failed to start; inspect ~/.nimi-build/logs/service.log')
        if STATE.exists():
            data = json.loads(STATE.read_bytes())
            if data.get('pid') == proc.pid and data.get('state') in ('waiting', 'building', 'backoff'):
                print(json.dumps(data))
                return
        time.sleep(1)
    print('Startup still in progress; check status and ~/.nimi-build/logs/service.log')


def main():
    import fcntl

    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['setup-base', 'refresh-base', 'up', 'serve', 'status', 'drain'])
    args = parser.parse_args()
    if args.action == 'up':
        start_background()
        return
    if args.action == 'drain':
        DRAIN.parent.mkdir(parents=True, exist_ok=True)
        DRAIN.touch()
        print('Draining after current job (or immediately if idle)')
        return
    if args.action == 'status':
        data = json.loads(STATE.read_bytes()) if STATE.exists() else {'state': 'stopped'}
        if data.get('state') != 'stopped' and data.get('pid'):
            try:
                os.kill(data['pid'], 0)
            except ProcessLookupError:
                data['state'] = 'interrupted'
        print(json.dumps({
            'drain': DRAIN.exists(),
            'free_gib': round(shutil.disk_usage(ROOT).free / 1024**3, 1),
            'base_ready': BASE_VM in local_vms(),
            'local_ephemeral_vms': [v for v in local_vms() if VM_RE.fullmatch(v)],
            'service': data,
        }, indent=2))
        return
    LOCK.parent.mkdir(parents=True, exist_ok=True)
    with LOCK.open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('Another runner command is active; check status or drain first.') from None
        if args.action == 'setup-base':
            setup_base()
        elif args.action == 'refresh-base':
            refresh_base()
        elif args.action == 'serve':
            serve()


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError, OSError, sp.SubprocessError) as err:
        print(str(err), file=sys.stderr)
        sys.exit(1)
