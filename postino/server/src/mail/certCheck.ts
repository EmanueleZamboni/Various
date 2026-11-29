import net from 'node:net';
import tls from 'node:tls';

/**
 * Read-only diagnosis of a mail server's certificate: which certificate it shows, until when it
 * is valid, who issued it, and whether this machine trusts it. Nothing is logged in and nothing
 * changes how Postino connects; it only answers "why does sending fail with a certificate error?".
 */

export type CertReport = {
  host: string;
  port: number;
  trusted: boolean;
  problem: string | null; // e.g. CERT_HAS_EXPIRED
  validFrom?: string;
  validTo?: string;
  subject?: string;
  issuer?: string;
  chain?: { subject: string; validTo: string }[];
  checkedAt: string;
  error?: string;
};

const name = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v.join(', ') : v);

type Mode = 'implicit' | 'smtp-starttls' | 'imap-starttls';

function waitFor(sock: net.Socket, done: RegExp, ms = 12_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => finish(new Error('no answer from the server')), ms);
    const onData = (d: Buffer) => {
      buf += d.toString('latin1');
      if (done.test(buf)) finish(null);
    };
    const finish = (err: Error | null) => {
      clearTimeout(timer);
      sock.off('data', onData);
      if (err) reject(err);
      else resolve(buf);
    };
    sock.on('data', onData);
  });
}

async function upgradeSocket(host: string, port: number, mode: Mode): Promise<net.Socket | undefined> {
  if (mode === 'implicit') return undefined;
  const sock = net.connect({ host, port });
  await new Promise<void>((res, rej) => {
    sock.once('connect', () => res());
    sock.once('error', rej);
  });
  if (mode === 'smtp-starttls') {
    await waitFor(sock, /^\d{3} .*\r?\n/m);
    sock.write('EHLO postino\r\n');
    await waitFor(sock, /^\d{3} .*\r?\n/m);
    sock.write('STARTTLS\r\n');
    if (!/^220/m.test(await waitFor(sock, /^\d{3} .*\r?\n/m))) throw new Error('STARTTLS refused');
  } else {
    await waitFor(sock, /\r?\n/);
    sock.write('a1 STARTTLS\r\n');
    if (!/^a1 OK/m.test(await waitFor(sock, /^a1 .*\r?\n/m))) throw new Error('STARTTLS refused');
  }
  return sock;
}

export async function checkCertificate(host: string, port: number, mode: Mode): Promise<CertReport> {
  const checkedAt = new Date().toISOString();
  try {
    const socket = await upgradeSocket(host, port, mode);
    return await new Promise<CertReport>((resolve, reject) => {
      // Only to look at the certificate: no login, no data is sent over this connection.
      const s = tls.connect({ host, port, socket, servername: host, rejectUnauthorized: false, timeout: 12_000 }, () => {
        const leaf = s.getPeerCertificate(true) as tls.DetailedPeerCertificate;
        const chain: { subject: string; validTo: string }[] = [];
        const seen = new Set<string>();
        let c: tls.DetailedPeerCertificate | undefined = leaf;
        while (c && c.fingerprint256 && !seen.has(c.fingerprint256)) {
          seen.add(c.fingerprint256);
          chain.push({ subject: name(c.subject?.CN) || JSON.stringify(c.subject), validTo: c.valid_to });
          c = c.issuerCertificate;
        }
        const err = s.authorizationError as (Error & { code?: string }) | null;
        s.end();
        resolve({
          host,
          port,
          trusted: s.authorized,
          problem: err ? String(err.code || err.message || err) : null,
          validFrom: leaf.valid_from,
          validTo: leaf.valid_to,
          subject: name(leaf.subject?.CN),
          issuer: name(leaf.issuer?.O) || name(leaf.issuer?.CN),
          chain,
          checkedAt,
        });
      });
      s.on('error', reject);
      s.on('timeout', () => {
        s.destroy();
        reject(new Error('timeout'));
      });
    });
  } catch (e) {
    return { host, port, trusted: false, problem: null, checkedAt, error: (e as Error).message };
  }
}

const cache = new Map<string, CertReport>();
const running = new Set<string>();

/** Cached for 10 minutes; a check that is not ready yet is started in the background. */
export function certStatus(host: string, port: number, secure: boolean, kind: 'imap' | 'smtp'): CertReport | { checking: true } {
  const key = `${kind}|${host}|${port}`;
  const hit = cache.get(key);
  if (hit && Date.now() - Date.parse(hit.checkedAt) < 10 * 60_000) return hit;
  if (!running.has(key)) {
    running.add(key);
    const mode: Mode = secure ? 'implicit' : kind === 'smtp' ? 'smtp-starttls' : 'imap-starttls';
    void checkCertificate(host, port, mode)
      .then((r) => cache.set(key, r))
      .finally(() => running.delete(key));
  }
  return hit ?? { checking: true };
}
