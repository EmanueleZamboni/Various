import { gmailAccessToken } from '../google.js';
import { ImapFlow, type FetchMessageObject, type ListResponse, type MessageStructureObject, type MailboxObject, type MessageEnvelopeObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { db, nowIso } from '../db.js';
import { config } from '../config.js';
import { decrypt } from '../crypto.js';
import { bus } from '../events.js';
import { log } from '../log.js';
import { noteMessage } from '../smart.js';
import type { AccountRow } from '../views.js';
import { accountView, folderView, syncProgress } from '../views.js';
import {
  upsertHeader, updateFlags, flagsFromSet, storeBody, markBodyError, recomputeThread, storeAttachment, registerAttachmentMeta, attachmentPath,
  deleteMessagesByIds, deleteFolderMessages, refreshFolderCounts, isBlocked, isSafeSender, ignoresUnsubscribe, folderByRole, type FolderRow, type FolderRole, type MessageRow,
} from './store.js';
import { bodyFromParsed, looksLikeHtml, normalizeMsgId, parseReferences, pickUnsubscribe, splitQuoted, makeSnippet, parserOptions, defaultFilename, type ParsedHeaders, type Address } from './parse.js';
import { sanitizeEmailHtml, htmlToText, textToHtml } from './sanitize.js';

const EXTRA_HEADERS = ['references', 'list-unsubscribe', 'list-id', 'precedence', 'auto-submitted', 'x-auto-response-suppress', 'feedback-id', 'x-mailgun-sid', 'x-campaign', 'x-mailchimp-id', 'x-sg-eid'];

type Listener = () => void;

const roleOrder: FolderRole[] = ['inbox', 'junk', 'blocked', 'sent', 'drafts', 'archive', 'trash', 'other'];

/** Folder role from the server's special-use flag or well-known names. */
export function detectRole(f: { path: string; name: string; specialUse?: string }): FolderRole {
  const su = (f.specialUse || '').toLowerCase();
  if (f.path.toUpperCase() === 'INBOX') return 'inbox';
  if (su === '\\sent') return 'sent';
  if (su === '\\drafts') return 'drafts';
  if (su === '\\junk') return 'junk';
  if (su === '\\trash') return 'trash';
  if (su === '\\archive' || su === '\\all') return 'archive'; // Gmail's "All Mail": moving there = archiving
  const n = f.name.toLowerCase();
  const p = f.path.toLowerCase();
  if (/^(blocked|bloccati|blocked senders)$/.test(n)) return 'blocked';
  if (/^(junk|spam|junk e-mail|bulk mail|posta indesiderata|indesiderata)$/.test(n) || /^inbox[./](spam|junk)$/.test(p)) return 'junk';
  if (/^(sent|sent items|sent messages|sent mail|posta inviata|inviati|inviata)$/.test(n)) return 'sent';
  if (/^(drafts|draft|bozze)$/.test(n)) return 'drafts';
  if (/^(trash|deleted|deleted items|deleted messages|cestino|eliminati)$/.test(n)) return 'trash';
  if (/^(archive|archives|archivio|all mail)$/.test(n)) return 'archive';
  return 'other';
}

function parseHeaderBlock(buf: Buffer | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!buf) return out;
  const text = buf.toString('utf8').replace(/\r\n[ \t]+/g, ' ').replace(/\n[ \t]+/g, ' ');
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    out.set(k, out.has(k) ? `${out.get(k)} ${v}` : v);
  }
  return out;
}

function envAddr(list?: { name?: string; address?: string }[]): Address[] {
  return (list || []).filter((a) => a.address).map((a) => ({ name: a.name || '', email: (a.address || '').toLowerCase() }));
}

function headersFromEnvelope(env: MessageEnvelopeObject | undefined, extra: Map<string, string>): ParsedHeaders {
  const e = env || {};
  const date = e.date ? new Date(e.date) : null;
  return {
    messageId: normalizeMsgId(e.messageId),
    inReplyTo: normalizeMsgId(e.inReplyTo),
    references: parseReferences(extra.get('references')),
    subject: e.subject || '',
    from: envAddr(e.from)[0] || envAddr(e.sender)[0] || { name: '', email: '' },
    to: envAddr(e.to),
    cc: envAddr(e.cc),
    bcc: envAddr(e.bcc),
    replyTo: envAddr(e.replyTo),
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    listUnsubscribe: pickUnsubscribe(extra.get('list-unsubscribe') || ''),
    isBulk: Boolean(extra.get('list-id') || /bulk|list|junk/i.test(extra.get('precedence') || '') || extra.get('feedback-id') || extra.get('x-mailgun-sid') || extra.get('x-campaign') || extra.get('x-mailchimp-id') || extra.get('x-sg-eid')),
    autoSubmitted: /^auto-/i.test(extra.get('auto-submitted') || '') || Boolean(extra.get('x-auto-response-suppress')),
  };
}

type PartInfo = { part: string; type: string; filename: string; size: number; contentId: string | null; disposition: string; inline: boolean; charset: string | null; encoding: string | null };

/** Flatten a BODYSTRUCTURE into leaf parts. */
export function flattenStructure(node: MessageStructureObject | undefined, acc: PartInfo[] = []): PartInfo[] {
  if (!node) return acc;
  const type = (node.type || '').toLowerCase();
  if (node.childNodes && node.childNodes.length) {
    for (const c of node.childNodes) flattenStructure(c, acc);
    return acc;
  }
  const filename = node.dispositionParameters?.filename || node.parameters?.name || '';
  const disposition = (node.disposition || '').toLowerCase();
  acc.push({
    part: node.part || '1',
    type,
    filename,
    size: node.size || 0,
    contentId: node.id ? normalizeMsgId(node.id) : null,
    disposition,
    inline: disposition === 'inline' && Boolean(node.id),
    charset: node.parameters?.charset || null,
    encoding: node.encoding || null,
  });
  return acc;
}

export function structureHasAttachments(node: MessageStructureObject | undefined): boolean {
  return flattenStructure(node).some((p) => isAttachmentPart(p));
}

function isAttachmentPart(p: PartInfo): boolean {
  if (p.disposition === 'attachment') return true;
  if (p.type.startsWith('text/') && !p.filename) return false;
  if (p.type.startsWith('multipart/')) return false;
  if (p.inline) return false; // inline image referenced by cid
  return true;
}

export class AccountSync {
  readonly id: number;
  private account: AccountRow;
  private client: ImapFlow | null = null;
  private stopped = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private backoffMs = 2000;
  private pendingOps = 0;
  private bodyLoopRunning = false;
  private bodyLoopWanted = false;
  private inboxSyncTimer: NodeJS.Timeout | null = null;
  private folderSyncQueued = new Set<string>();
  private syncingAll = false;
  private connectPromise: Promise<void> | null = null;
  private lastFullReconcile = new Map<number, number>();
  // The folder's mod-sequence when it was last fully reconciled (CONDSTORE servers).
  private reconciledAt = new Map<number, string>();
  // A second connection that does nothing but sit in IDLE on the inbox, so new mail is seen the
  // moment the server has it, even while the main connection is busy with bodies or other folders.
  private watcher: ImapFlow | null = null;
  private watcherTimer: NodeJS.Timeout | null = null;
  private watcherBackoffMs = 5000;
  private watchRunning = false;
  private watchAgain = false;
  // Messages whose body one of the two connections is downloading right now (never both).
  private bodyInFlight = new Set<number>();
  // Failed bodies get a few more tries (one a minute) before waiting for the next reconnect.
  private bodyRetries = new Map<number, number>();
  // Bodies asked for by someone opening the message: not more than once every 20 seconds each.
  private askedAt = new Map<number, number>();

  constructor(account: AccountRow) {
    this.id = account.id;
    this.account = account;
  }

  get email(): string {
    return this.account.email;
  }

  refreshAccount(): void {
    const a = db.prepare('SELECT * FROM accounts WHERE id = ?').get(this.id) as AccountRow | undefined;
    if (a) this.account = a;
  }

  // ---- lifecycle -------------------------------------------------------

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.inboxSyncTimer) clearTimeout(this.inboxSyncTimer);
    await this.connectPromise?.catch(() => undefined); // a connect in flight retires itself (see connect())
    if (this.watcherTimer) clearTimeout(this.watcherTimer);
    const w = this.watcher;
    this.watcher = null;
    if (w) await w.logout().catch(() => w.close());
    const c = this.client;
    this.client = null;
    if (c) {
      try {
        await c.logout();
      } catch {
        c.close();
      }
    }
  }

  private setStatus(status: string, error: string | null = null): void {
    db.prepare('UPDATE accounts SET status = ?, last_error = ? WHERE id = ?').run(status, error, this.id);
    this.refreshAccount();
    bus.publish({ type: 'account.updated', account: accountView(this.account) });
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.client) return;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = (async () => {
      this.refreshAccount();
      if (!this.account.enabled) return;
      const client = new ImapFlow(await this.imapOptions());
      client.on('error', (err) => {
        log.warn({ account: this.email, err: err.message }, 'imap error');
      });
      client.on('close', () => {
        if (this.client === client) this.client = null;
        if (this.pollTimer) clearInterval(this.pollTimer);
        this.pollTimer = null;
        if (!this.stopped) {
          this.setStatus('error', 'Connection closed, reconnecting…');
          this.scheduleReconnect();
        }
      });
      client.on('exists', (ev) => this.onExists(ev.path));
      client.on('expunge', (ev) => this.queueFolderSync(ev.path));
      client.on('flags', (ev) => this.onFlags(ev.path, ev.uid, ev.flags));
      try {
        this.setStatus('syncing');
        await client.connect();
        if (this.stopped) {
          // stop()/restart() happened while we were connecting: this instance is retired.
          await client.logout().catch(() => client.close());
          return;
        }
        this.client = client;
        this.backoffMs = 2000;
        log.info({ account: this.email }, 'imap connected');
        // Bodies that failed because the connection dropped (or a message moved mid-batch) get another go.
        db.prepare('UPDATE messages SET body_error = NULL WHERE account_id = ? AND body_error IS NOT NULL').run(this.id);
        await this.listFolders();
        await this.syncAll();
        this.setStatus('connected');
        this.pollTimer = setInterval(() => void this.poll(), config.inboxPollMs);
        await this.ensureInboxSelected();
        this.kickBodyLoop();
        void this.startWatcher();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn({ account: this.email, err: msg }, 'imap connect failed');
        this.setStatus('error', friendlyError(msg));
        try {
          client.close();
        } catch {
          // ignore
        }
        if (this.client === client) this.client = null;
        this.scheduleReconnect();
      }
    })().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async imapOptions(extra: Record<string, unknown> = {}): Promise<ConstructorParameters<typeof ImapFlow>[0]> {
    const auth = this.account.auth_type === 'google'
      ? { user: this.account.username, accessToken: await gmailAccessToken(this.account) }
      : { user: this.account.username, pass: decrypt(this.account.password_enc) };
    return {
      host: this.account.imap_host,
      port: this.account.imap_port,
      secure: Boolean(this.account.imap_secure),
      auth,
      logger: false,
      clientInfo: { name: 'Postino', version: '0.1' },
      socketTimeout: 5 * 60_000,
      connectionTimeout: 30_000,
      // On port 143 the password must still only travel inside TLS (no STARTTLS stripping).
      doSTARTTLS: !this.account.imap_secure && process.env.POSTINO_TLS_INSECURE !== '1',
      tls: { rejectUnauthorized: process.env.POSTINO_TLS_INSECURE !== '1' },
      ...extra,
    } as ConstructorParameters<typeof ImapFlow>[0];
  }

  // ---- inbox watcher -----------------------------------------------------

  /** Open the second connection on the inbox and leave it in IDLE. Reconnects on its own. */
  private async startWatcher(): Promise<void> {
    if (this.stopped || this.watcher || this.watcherTimer) return;
    const inbox = folderByRole(this.id, 'inbox');
    if (!inbox) return;
    let client: ImapFlow;
    try {
      // IDLE is renewed every few minutes so firewalls and NAT never see a silent connection.
      // It runs no other commands, so it can go back to IDLE half a second after each fetch.
      client = new ImapFlow(await this.imapOptions({ maxIdleTime: 4 * 60_000, autoIdleDelay: 500 }));
    } catch (err) {
      log.warn({ account: this.email, err: (err as Error).message }, 'inbox watcher: no credentials');
      return this.retryWatcher();
    }
    client.on('error', (err) => log.debug({ account: this.email, err: err.message }, 'inbox watcher error'));
    client.on('close', () => {
      if (this.watcher === client) this.watcher = null;
      if (!this.stopped) this.retryWatcher();
    });
    client.on('exists', (ev) => {
      if (ev.path === inbox.path) this.watchInbox();
    });
    try {
      await client.connect();
      await client.mailboxOpen(inbox.path);
      if (this.stopped) {
        await client.logout().catch(() => client.close());
        return;
      }
      this.watcher = client;
      this.watcherBackoffMs = 5000;
      log.info({ account: this.email }, 'inbox watcher idling');
      // Anything that arrived while it was connecting.
      this.watchInbox();
    } catch (err) {
      log.warn({ account: this.email, err: (err as Error).message }, 'inbox watcher connect failed');
      try {
        client.close();
      } catch {
        // ignore
      }
      this.retryWatcher();
    }
  }

  private retryWatcher(): void {
    if (this.stopped || this.watcherTimer) return;
    const wait = this.watcherBackoffMs;
    this.watcherBackoffMs = Math.min(this.watcherBackoffMs * 2, 5 * 60_000);
    this.watcherTimer = setTimeout(() => {
      this.watcherTimer = null;
      void this.startWatcher();
    }, wait);
  }

  /** New mail on the watched inbox: read the new headers on the watcher itself, right away. */
  private watchInbox(): void {
    if (this.watchRunning) {
      this.watchAgain = true;
      return;
    }
    this.watchRunning = true;
    void (async () => {
      try {
        do {
          this.watchAgain = false;
          const inbox = folderByRole(this.id, 'inbox');
          const w = this.watcher;
          if (!inbox || !w || this.stopped) break;
          try {
            await this.syncFolder(inbox.id, { reconcile: false, via: w });
            // The text too, so the notification and the list show the first lines at once.
            const fresh = (db
              .prepare('SELECT id, uid, size, structure_json, thread_id FROM messages WHERE folder_id = ? AND body_fetched = 0 AND body_error IS NULL ORDER BY uid DESC LIMIT 5')
              .all(inbox.id) as { id: number; uid: number; size: number; structure_json: string | null; thread_id: number }[]).filter((b) => !this.bodyInFlight.has(b.id));
            if (fresh.length) {
              for (const b of fresh) this.bodyInFlight.add(b.id);
              try {
                await this.fetchBodies(inbox, fresh, w);
              } finally {
                for (const b of fresh) this.bodyInFlight.delete(b.id);
                this.kickBodyLoop(); // whatever the watcher did not get, the main connection does
              }
              for (const b of fresh) bus.publish({ type: 'message.updated', messageId: String(b.id), threadId: String(b.thread_id) });
            }
          } catch (err) {
            log.warn({ account: this.email, err: (err as Error).message }, 'inbox watcher sync failed');
            this.queueFolderSync(inbox.path); // the main connection will catch it
          }
        } while (this.watchAgain);
      } finally {
        this.watchRunning = false;
      }
    })();
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const wait = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, 60_000); // a provider hiccup should not cost minutes of mail
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, wait);
  }

  private async requireClient(): Promise<ImapFlow> {
    if (!this.client) {
      await this.connect();
      if (!this.client) throw new Error(`Not connected to ${this.email}`);
    }
    return this.client;
  }

  /** Run `fn` with a mailbox selected and locked; re-select INBOX afterwards so IDLE resumes there. */
  private async withMailbox<T>(path: string, fn: (client: ImapFlow, mailbox: MailboxObject) => Promise<T>): Promise<T> {
    const client = await this.requireClient();
    this.pendingOps++;
    const lock = await client.getMailboxLock(path);
    try {
      const mailbox = client.mailbox;
      if (!mailbox) throw new Error(`Mailbox ${path} did not open`);
      return await fn(client, mailbox);
    } finally {
      lock.release();
      this.pendingOps--;
      if (this.pendingOps === 0) void this.ensureInboxSelected();
    }
  }

  /** Like withMailbox, on a given connection (the inbox watcher). */
  private async onConnection<T>(client: ImapFlow, path: string, fn: (client: ImapFlow, mailbox: MailboxObject) => Promise<T>): Promise<T> {
    const lock = await client.getMailboxLock(path);
    try {
      const mailbox = client.mailbox;
      if (!mailbox) throw new Error(`Mailbox ${path} did not open`);
      return await fn(client, mailbox);
    } finally {
      lock.release();
    }
  }

  private async ensureInboxSelected(): Promise<void> {
    const client = this.client;
    if (!client || this.pendingOps > 0) return;
    const inbox = folderByRole(this.id, 'inbox');
    if (!inbox) return;
    try {
      if (client.mailbox && client.mailbox.path === inbox.path) return;
      const lock = await client.getMailboxLock(inbox.path);
      lock.release();
    } catch (err) {
      log.debug({ account: this.email, err: (err as Error).message }, 'ensureInboxSelected');
    }
  }

  // ---- folders ---------------------------------------------------------

  async listFolders(): Promise<FolderRow[]> {
    const client = await this.requireClient();
    const list = await client.list();
    const seen = new Set<string>();
    const upsert = db.prepare(
      `INSERT INTO folders(account_id, path, name, delimiter, role, present) VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT(account_id, path) DO UPDATE SET name = excluded.name, delimiter = excluded.delimiter, role = excluded.role, present = 1`,
    );
    // The user can pin a folder to a role (e.g. use "INBOX.Archivio" as Archive).
    let overrides: Record<string, string> = {};
    try {
      overrides = JSON.parse(this.account.folder_overrides || '{}') as Record<string, string>;
    } catch {
      overrides = {};
    }
    const byPath = new Map<string, FolderRole>();
    for (const [role, pth] of Object.entries(overrides)) if (pth) byPath.set(pth, role as FolderRole);
    const before = new Map((db.prepare('SELECT path, role FROM folders WHERE account_id = ?').all(this.id) as { path: string; role: string }[]).map((r) => [r.path, r.role]));
    const tx = db.transaction((rows: ListResponse[]) => {
      for (const f of rows) {
        if (f.flags.has('\\Noselect') || f.flags.has('\\NonExistent')) continue;
        // Gmail's "Starred" and "Important" are views over mail that already lives in the
        // inbox / All Mail: syncing them would only download every message a second time.
        const su = (f.specialUse || '').toLowerCase();
        if (su === '\\flagged' || su === '\\important') continue;
        seen.add(f.path);
        let role = detectRole(f);
        const forced = byPath.get(f.path);
        if (forced) role = forced;
        else if ([...byPath.values()].includes(role) && role !== 'inbox') role = 'other'; // another folder holds this role now
        upsert.run(this.id, f.path, f.name, f.delimiter || '.', role);
      }
      const present = db.prepare('SELECT id, path FROM folders WHERE account_id = ?').all(this.id) as { id: number; path: string }[];
      for (const p of present) {
        if (!seen.has(p.path)) {
          deleteFolderMessages(p.id);
          db.prepare('UPDATE folders SET present = 0 WHERE id = ?').run(p.id);
        }
      }
    });
    tx(list);
    // A folder that changed role (user mapping, or a provider rename) must be reflected in the
    // per-thread role cache the views filter on.
    const changed = (db.prepare('SELECT id, path, role FROM folders WHERE account_id = ? AND present = 1').all(this.id) as { id: number; path: string; role: string }[]).filter((f) => before.has(f.path) && before.get(f.path) !== f.role);
    for (const f of changed) {
      const threads = db.prepare('SELECT DISTINCT thread_id FROM messages WHERE folder_id = ?').all(f.id) as { thread_id: number }[];
      log.info({ account: this.email, folder: f.path, role: f.role, threads: threads.length }, 'folder role changed');
      const batch = db.transaction(() => {
        for (const t of threads) recomputeThread(t.thread_id);
      });
      batch();
    }
    return this.folders();
  }

  folders(): FolderRow[] {
    const rows = db.prepare('SELECT * FROM folders WHERE account_id = ? AND present = 1').all(this.id) as FolderRow[];
    return rows.sort((a, b) => roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role) || a.path.localeCompare(b.path));
  }

  /** Prefix new folders need on this server ("" on most, "INBOX." on cPanel-style setups). */
  private namespacePrefix(client: ImapFlow): string {
    const ns = client.namespace as { prefix?: string; delimiter?: string | null } | undefined;
    if (ns?.prefix) return ns.delimiter && !ns.prefix.endsWith(ns.delimiter) ? ns.prefix + ns.delimiter : ns.prefix;
    // No NAMESPACE info: infer it when every folder but INBOX lives under INBOX.
    const rows = db.prepare("SELECT path, delimiter FROM folders WHERE account_id = ? AND present = 1 AND upper(path) <> 'INBOX'").all(this.id) as { path: string; delimiter: string }[];
    if (rows.length && rows.every((r) => r.path.toUpperCase().startsWith('INBOX' + (r.delimiter || '.')))) return 'INBOX' + (rows[0].delimiter || '.');
    return '';
  }

  /** Find a folder with the role, creating a standard one on the server when missing. */
  async ensureFolder(role: FolderRole): Promise<FolderRow> {
    const existing = folderByRole(this.id, role);
    if (existing) return existing;
    const names: Partial<Record<FolderRole, string>> = { archive: 'Archive', blocked: 'Blocked', junk: 'Junk', trash: 'Trash', sent: 'Sent', drafts: 'Drafts' };
    const base = names[role];
    if (!base) throw new Error(`No default folder for role ${role}`);
    const client = await this.requireClient();
    // Many hosting providers keep every folder under "INBOX." (the personal namespace
    // prefix); a root-level folder would be refused or hidden there.
    const name = this.namespacePrefix(client) + base;
    try {
      await client.mailboxCreate(name);
    } catch (err) {
      log.warn({ account: this.email, err: (err as Error).message }, 'mailboxCreate');
    }
    try {
      await client.mailboxSubscribe(name);
    } catch {
      // some servers reject SUBSCRIBE; harmless
    }
    await this.listFolders();
    const created = folderByRole(this.id, role) || (db.prepare('SELECT * FROM folders WHERE account_id = ? AND path = ?').get(this.id, name) as FolderRow | undefined);
    if (!created) throw new Error(`Could not create the ${name} folder`);
    if (created.role !== role) db.prepare('UPDATE folders SET role = ? WHERE id = ?').run(role, created.id);
    return { ...created, role };
  }

  // ---- sync ------------------------------------------------------------

  private async syncAll(): Promise<void> {
    if (this.syncingAll) return;
    this.syncingAll = true;
    try {
      for (const f of this.folders()) {
        if (this.stopped) return;
        await this.syncFolder(f.id, { reconcile: true });
      }
      if (!this.account.initial_sync_done) {
        const total = (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE account_id = ?').get(this.id) as { n: number }).n;
        const fetched = (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND body_fetched = 1').get(this.id) as { n: number }).n;
        syncProgress.set(this.id, { fetched, total, done: false });
        bus.publish({ type: 'sync.progress', accountId: String(this.id), fetched, total, done: false });
      }
    } finally {
      this.syncingAll = false;
    }
  }

  private async poll(): Promise<void> {
    if (!this.client || this.stopped) return;
    log.debug({ account: this.email, idling: this.client.idling, mailbox: this.client.mailbox ? this.client.mailbox.path : null }, 'poll');
    const now = Date.now();
    for (const f of this.folders()) {
      const last = this.lastFullReconcile.get(f.id) || 0;
      const interval = f.role === 'inbox' ? config.inboxPollMs : config.folderPollMs;
      if (now - last >= interval - 1000) {
        try {
          await this.syncFolder(f.id, { reconcile: true });
        } catch (err) {
          log.warn({ account: this.email, folder: f.path, err: (err as Error).message }, 'poll sync failed');
        }
      }
    }
    this.retryFailedBodies();
    this.kickBodyLoop();
  }

  /** Bodies that failed in the last week get up to three more tries, one per poll. */
  private retryFailedBodies(): void {
    const failed = db
      .prepare("SELECT id FROM messages WHERE account_id = ? AND body_fetched = 0 AND body_error IS NOT NULL AND date > ? LIMIT 50")
      .all(this.id, new Date(Date.now() - 7 * 86_400_000).toISOString()) as { id: number }[];
    for (const f of failed) {
      const n = this.bodyRetries.get(f.id) || 0;
      if (n >= 3) continue;
      this.bodyRetries.set(f.id, n + 1);
      db.prepare('UPDATE messages SET body_error = NULL WHERE id = ? AND body_fetched = 0').run(f.id);
    }
  }

  /**
   * Someone is looking at these messages and their text is missing: download them now on the
   * main connection, ahead of the background queue (and give failed ones another go).
   */
  fetchNow(messageIds: number[]): void {
    const now = Date.now();
    const ids = messageIds.filter((id) => !this.bodyInFlight.has(id) && now - (this.askedAt.get(id) || 0) > 20_000);
    if (!ids.length) {
      this.kickBodyLoop();
      return;
    }
    for (const id of ids) this.askedAt.set(id, now);
    if (this.askedAt.size > 500) for (const [k, t] of this.askedAt) if (now - t > 60_000) this.askedAt.delete(k);
    void (async () => {
      const rows = db
        .prepare(`SELECT m.id, m.uid, m.folder_id, m.size, m.thread_id, m.structure_json FROM messages m WHERE m.account_id = ? AND m.body_fetched = 0 AND m.id IN (${ids.map(() => '?').join(',')})`)
        .all(this.id, ...ids) as { id: number; uid: number; folder_id: number; size: number; thread_id: number; structure_json: string | null }[];
      const byFolder = new Map<number, typeof rows>();
      for (const r of rows) byFolder.set(r.folder_id, [...(byFolder.get(r.folder_id) || []), r]);
      for (const [folderId, group] of byFolder) {
        const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow | undefined;
        if (!folder || this.stopped || !this.client) continue;
        const mine = group.filter((g) => !this.bodyInFlight.has(g.id));
        if (!mine.length) continue;
        for (const g of mine) {
          this.bodyInFlight.add(g.id);
          db.prepare('UPDATE messages SET body_error = NULL WHERE id = ?').run(g.id);
        }
        try {
          await this.fetchBodies(folder, mine);
        } catch (err) {
          log.warn({ account: this.email, folder: folder.path, err: (err as Error).message }, 'body download on open failed');
          for (const g of mine) markBodyError(g.id, (err as Error).message, folder.id, g.uid);
        } finally {
          for (const g of mine) this.bodyInFlight.delete(g.id);
        }
        for (const g of mine) bus.publish({ type: 'message.updated', messageId: String(g.id), threadId: String(g.thread_id) });
      }
      this.kickBodyLoop();
    })();
  }

  /**
   * A download that never finishes means the connection is stuck (the server stopped answering
   * without closing it): close it, so it reconnects and everything waiting on it moves again.
   */
  private dropStuck(client: ImapFlow): void {
    log.warn({ account: this.email, watcher: client === this.watcher }, 'imap connection stuck on a download; reconnecting');
    try {
      client.close();
    } catch {
      // already closed
    }
  }

  private onExists(path: string): void {
    log.debug({ account: this.email, path }, 'exists event');
    this.queueFolderSync(path);
  }

  private onFlags(path: string, uid: number | undefined, flags: Set<string>): void {
    if (!uid) {
      this.queueFolderSync(path);
      return;
    }
    const folder = db.prepare('SELECT * FROM folders WHERE account_id = ? AND path = ?').get(this.id, path) as FolderRow | undefined;
    if (!folder) return;
    const r = updateFlags(folder.id, uid, flags);
    if (r.changed) {
      refreshFolderCounts(folder.id);
      this.emitFolder(folder.id);
      if (r.threadId) bus.publish({ type: 'thread.updated', threadId: String(r.threadId), accountId: String(this.id) });
    }
  }

  queueFolderSync(path: string): void {
    this.folderSyncQueued.add(path);
    if (this.inboxSyncTimer) return;
    this.inboxSyncTimer = setTimeout(() => {
      this.inboxSyncTimer = null;
      const paths = [...this.folderSyncQueued];
      this.folderSyncQueued.clear();
      void (async () => {
        for (const p of paths) {
          const f = db.prepare('SELECT * FROM folders WHERE account_id = ? AND path = ?').get(this.id, p) as FolderRow | undefined;
          if (!f) continue;
          try {
            await this.syncFolder(f.id, { reconcile: true });
          } catch (err) {
            log.warn({ account: this.email, folder: p, err: (err as Error).message }, 'folder sync failed');
          }
        }
        this.kickBodyLoop();
      })();
    }, 400);
  }

  async syncFolderByRole(role: FolderRole): Promise<void> {
    const f = folderByRole(this.id, role);
    if (f) await this.syncFolder(f.id, { reconcile: true });
  }

  /** Pull new messages for a folder and reconcile flags and deletions with the server. */
  async syncFolder(folderId: number, opts: { reconcile: boolean; via?: ImapFlow }): Promise<void> {
    const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow | undefined;
    if (!folder || !folder.present) return;
    const changedThreads = new Set<number>();
    const newInbox: { id: number; threadId: number; from: Address; subject: string; category: string; uid: number; blocked: boolean; ownCopy: boolean }[] = [];
    const rescued: typeof newInbox = [];

    const open = <T,>(fn: (client: ImapFlow, mailbox: MailboxObject) => Promise<T>): Promise<T> =>
      opts.via ? this.onConnection(opts.via, folder.path, fn) : this.withMailbox(folder.path, fn);
    await open(async (client, mailbox) => {
      const uidValidity = Number(mailbox.uidValidity);
      let uidNextLocal = folder.uidnext;
      if (folder.uidvalidity !== null && folder.uidvalidity !== uidValidity) {
        log.info({ account: this.email, folder: folder.path }, 'uidvalidity changed, resetting folder');
        deleteFolderMessages(folder.id);
        uidNextLocal = 1;
      }
      // `mailbox.uidNext` is only refreshed on SELECT, so after an EXISTS notification it is
      // stale. Always ask for `${uidNextLocal}:*`: when nothing is new the server answers with
      // at most the highest existing message, which the uid check below skips.
      log.debug({ account: this.email, folder: folder.path, exists: mailbox.exists, uidNextLocal }, 'syncFolder');
      // 1. New messages
      if (mailbox.exists > 0) {
        let maxUid = uidNextLocal - 1;
        const range = `${uidNextLocal}:*`;
        for await (const msg of client.fetch(range, { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, headers: EXTRA_HEADERS }, { uid: true })) {
          if (msg.uid < uidNextLocal) continue;
          maxUid = Math.max(maxUid, msg.uid);
          const r = this.ingestHeader(folder, msg);
          if (r) {
            changedThreads.add(r.threadId);
            if (r.isNew && folder.role === 'inbox') newInbox.push({ ...r, uid: msg.uid });
            if (r.isNew && folder.role === 'junk' && isSafeSender(r.from.email)) rescued.push({ ...r, uid: msg.uid });
          }
        }
        uidNextLocal = Math.max(uidNextLocal, maxUid + 1);
      }
      // 2. Reconcile flags + deletions. Skipped when the server says nothing changed since the
      // last reconcile (same CONDSTORE mod-sequence, same number of messages).
      const modseq = mailbox.highestModseq ? String(mailbox.highestModseq) : '';
      const unchanged =
        opts.reconcile &&
        !!modseq &&
        this.reconciledAt.get(folder.id) === modseq &&
        (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE folder_id = ?').get(folder.id) as { n: number }).n === mailbox.exists;
      if (unchanged) this.lastFullReconcile.set(folder.id, Date.now());
      if (opts.reconcile && !unchanged) {
        const serverFlags = new Map<number, Set<string>>();
        if (mailbox.exists > 0) {
          for await (const msg of client.fetch('1:*', { uid: true, flags: true }, { uid: true })) serverFlags.set(msg.uid, msg.flags || new Set());
        }
        // One read of the folder and one write for what actually changed: comparing message by
        // message (a query each) kept the whole server busy for seconds on a big folder, and
        // every request (a search, opening an email) waited behind it.
        const local = db.prepare('SELECT id, uid, thread_id, seen, flagged, answered, draft FROM messages WHERE folder_id = ?').all(folder.id) as {
          id: number;
          uid: number;
          thread_id: number;
          seen: number;
          flagged: number;
          answered: number;
          draft: number;
        }[];
        const gone: number[] = [];
        const changed: { id: number; f: ReturnType<typeof flagsFromSet> }[] = [];
        const flagThreads = new Set<number>();
        for (const m of local) {
          const flags = serverFlags.get(m.uid);
          if (!flags) {
            gone.push(m.id);
            changedThreads.add(m.thread_id);
            continue;
          }
          const f = flagsFromSet(flags);
          if (f.seen !== m.seen || f.flagged !== m.flagged || f.answered !== m.answered || f.draft !== m.draft) {
            changed.push({ id: m.id, f });
            flagThreads.add(m.thread_id);
          }
        }
        if (changed.length) {
          const upd = db.prepare('UPDATE messages SET seen = ?, flagged = ?, answered = ?, draft = ? WHERE id = ?');
          db.transaction(() => {
            for (const c of changed) upd.run(c.f.seen, c.f.flagged, c.f.answered, c.f.draft, c.id);
          })();
          let n = 0;
          for (const t of flagThreads) {
            recomputeThread(t);
            changedThreads.add(t);
            if (++n % 200 === 0) await new Promise((r) => setImmediate(r)); // let waiting requests through
          }
        }
        if (gone.length) deleteMessagesByIds(gone);
        this.lastFullReconcile.set(folder.id, Date.now());
        if (modseq) this.reconciledAt.set(folder.id, modseq);
      }
      const reset = folder.uidvalidity !== null && folder.uidvalidity !== uidValidity;
      db.prepare(`UPDATE folders SET uidvalidity = ?, uidnext = ${reset ? '?' : 'MAX(COALESCE(uidnext, 0), ?)'}, highestmodseq = ? WHERE id = ?`).run(
        uidValidity,
        uidNextLocal,
        mailbox.highestModseq ? Number(mailbox.highestModseq) : null,
        folder.id,
      );
      // 3. Blocked senders arriving in the inbox go straight to the Blocked folder.
      const blocked = newInbox.filter((m) => m.blocked);
      if (blocked.length) {
        try {
          const dest = await this.ensureFolder('blocked');
          await client.messageFlagsAdd(blocked.map((m) => m.uid), ['\\Seen'], { uid: true });
          const res = await client.messageMove(blocked.map((m) => m.uid), dest.path, { uid: true });
          this.applyMoveResult(folder, dest, blocked.map((m) => m.uid), res && res.uidMap ? res.uidMap : null);
          log.info({ account: this.email, n: blocked.length }, 'moved blocked senders');
        } catch (err) {
          log.warn({ account: this.email, err: (err as Error).message }, 'blocked move failed');
        }
      }
      // 3a. A copy of mail I sent (e.g. from one of my addresses to another) is not new mail:
      // read on the server too, and no notification.
      const own = newInbox.filter((m) => !m.blocked && m.ownCopy);
      if (own.length) {
        try {
          await client.messageFlagsAdd(own.map((m) => m.uid), ['\\Seen'], { uid: true });
        } catch (err) {
          log.warn({ account: this.email, err: (err as Error).message }, 'could not mark own copies read');
        }
        for (const m of own) m.blocked = true;
      }
      // 3b. Amazon Associates / Influencer program mail skips the inbox, except offers that only
      // count once you click to activate them (Ema's rule).
      // DMARC aggregate reports (machine reports about the domain's mail): straight to Trash.
      const reports = newInbox.filter((m) => !m.blocked && isDmarcReport(m.from.email, m.subject));
      if (reports.length) {
        try {
          const dest = await this.ensureFolder('trash');
          await client.messageFlagsAdd(reports.map((m) => m.uid), ['\\Seen'], { uid: true });
          const res = await client.messageMove(reports.map((m) => m.uid), dest.path, { uid: true });
          this.applyMoveResult(folder, dest, reports.map((m) => m.uid), res && res.uidMap ? res.uidMap : null);
          for (const m of reports) m.blocked = true; // no "new mail" notification either
        } catch (err) {
          log.warn({ account: this.email, err: (err as Error).message }, 'dmarc report trash failed');
        }
      }
      const quiet = newInbox.filter((m) => !m.blocked && isAmazonProgramNoise(m.from.email, m.subject));
      if (quiet.length) {
        try {
          const dest = await this.ensureFolder('archive');
          const res = await client.messageMove(quiet.map((m) => m.uid), dest.path, { uid: true });
          this.applyMoveResult(folder, dest, quiet.map((m) => m.uid), res && res.uidMap ? res.uidMap : null);
          for (const m of quiet) m.blocked = true; // no "new mail" notification either
        } catch (err) {
          log.warn({ account: this.email, err: (err as Error).message }, 'amazon program archive failed');
        }
      }
      // 4. Senders marked "Not spam" that landed in Spam go back to the inbox.
      const inbox = rescued.length ? folderByRole(this.id, 'inbox') : undefined;
      if (inbox) {
        try {
          const res = await client.messageMove(rescued.map((m) => m.uid), inbox.path, { uid: true });
          this.applyMoveResult(folder, inbox, rescued.map((m) => m.uid), res && res.uidMap ? res.uidMap : null);
          refreshFolderCounts(inbox.id);
          this.emitFolder(inbox.id);
          log.info({ account: this.email, n: rescued.length }, 'moved safe senders out of spam');
        } catch (err) {
          log.warn({ account: this.email, err: (err as Error).message }, 'safe sender move failed');
          rescued.length = 0;
        }
      }
    });

    refreshFolderCounts(folder.id);
    this.emitFolder(folder.id);
    for (const t of changedThreads) bus.publish({ type: 'thread.updated', threadId: String(t), accountId: String(this.id) });
    if (this.account.initial_sync_done) {
      for (const m of newInbox) {
        if (m.blocked) continue;
        bus.publish({ type: 'new.mail', threadId: String(m.threadId), accountId: String(this.id), from: m.from, subject: m.subject, category: m.category });
      }
      for (const m of rescued) bus.publish({ type: 'new.mail', threadId: String(m.threadId), accountId: String(this.id), from: m.from, subject: m.subject, category: m.category });
    }
    if (newInbox.length) this.kickBodyLoop();
  }

  private ingestHeader(folder: FolderRow, msg: FetchMessageObject): { id: number; isNew: boolean; threadId: number; from: Address; subject: string; category: string; blocked: boolean; ownCopy: boolean } | null {
    try {
      const extra = parseHeaderBlock(msg.headers);
      const headers = headersFromEnvelope(msg.envelope, extra);
      const flags = msg.flags || new Set<string>();
      const r = upsertHeader({
        accountId: this.id,
        folder,
        uid: msg.uid,
        headers,
        flags,
        internalDate: msg.internalDate ? new Date(msg.internalDate) : null,
        size: msg.size || 0,
        hasAttachments: structureHasAttachments(msg.bodyStructure),
        structureJson: msg.bodyStructure ? JSON.stringify(msg.bodyStructure) : null,
      });
      const row = db.prepare('SELECT category FROM messages WHERE id = ?').get(r.id) as { category: string } | undefined;
      const blocked = r.isNew && folder.role === 'inbox' && (isBlocked(headers.from.email) || ignoresUnsubscribe(headers.from.email));
      return { id: r.id, isNew: r.isNew, threadId: r.threadId, from: headers.from, subject: headers.subject, category: row?.category || 'person', blocked, ownCopy: !!r.ownCopy };
    } catch (err) {
      log.warn({ account: this.email, uid: msg.uid, err: (err as Error).message }, 'ingest header failed');
      return null;
    }
  }

  private emitFolder(folderId: number): void {
    const f = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow | undefined;
    if (f) bus.publish({ type: 'folder.updated', folder: folderView(f) });
    this.refreshAccount();
    bus.publish({ type: 'account.updated', account: accountView(this.account) });
  }

  // ---- bodies ----------------------------------------------------------

  kickBodyLoop(): void {
    this.bodyLoopWanted = true;
    if (this.bodyLoopRunning) return;
    void this.bodyLoop();
  }

  /** Download bodies for messages that only have headers, newest and inbox first. */
  private async bodyLoop(): Promise<void> {
    this.bodyLoopRunning = true;
    try {
      while (this.bodyLoopWanted && !this.stopped && this.client) {
        this.bodyLoopWanted = false;
        // Each pass takes one batch from the highest-priority folder; loop until nothing is left.
        let waits = 0;
        for (;;) {
          if (this.stopped || !this.client) break;
          const batch = db
            .prepare(
              `SELECT m.id, m.uid, m.folder_id, m.size, m.thread_id, m.structure_json FROM messages m JOIN folders f ON f.id = m.folder_id
               WHERE m.account_id = ? AND m.body_fetched = 0 AND m.body_error IS NULL AND f.present = 1
               ORDER BY CASE f.role WHEN 'inbox' THEN 0 WHEN 'sent' THEN 1 WHEN 'archive' THEN 2 WHEN 'drafts' THEN 3 WHEN 'other' THEN 4 WHEN 'junk' THEN 5 WHEN 'blocked' THEN 6 ELSE 7 END, m.date DESC
               LIMIT 12`,
            )
            .all(this.id) as { id: number; uid: number; folder_id: number; size: number; thread_id: number; structure_json: string | null }[];
          if (!batch.length) break;
          const free = batch.filter((b) => !this.bodyInFlight.has(b.id));
          if (!free.length) {
            // The inbox watcher has these; give it a moment, then leave them to it (it kicks
            // this loop again when it is done).
            if (++waits > 200) break;
            await new Promise((r) => setTimeout(r, 300));
            continue;
          }
          waits = 0;
          const folderId = free[0].folder_id;
          const group = free.filter((b) => b.folder_id === folderId);
          const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow;
          for (const b of group) this.bodyInFlight.add(b.id);
          try {
            await this.fetchBodies(folder, group);
          } catch (err) {
            log.warn({ account: this.email, folder: folder.path, err: (err as Error).message }, 'body fetch batch failed');
            // Mark the batch so a persistent failure does not loop forever; they are retried on resync.
            for (const b of group) markBodyError(b.id, (err as Error).message, folder.id, b.uid);
          } finally {
            for (const b of group) this.bodyInFlight.delete(b.id);
          }
          for (const b of group) bus.publish({ type: 'message.updated', messageId: String(b.id), threadId: String(b.thread_id) });
          this.publishProgress();
        }
        if (!this.account.initial_sync_done) {
          db.prepare('UPDATE accounts SET initial_sync_done = 1 WHERE id = ?').run(this.id);
          this.refreshAccount();
          syncProgress.delete(this.id);
          bus.publish({ type: 'sync.progress', accountId: String(this.id), fetched: 0, total: 0, done: true });
          bus.publish({ type: 'account.updated', account: accountView(this.account) });
        }
      }
    } finally {
      this.bodyLoopRunning = false;
    }
  }

  private publishProgress(): void {
    if (this.account.initial_sync_done) return;
    const total = (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE account_id = ?').get(this.id) as { n: number }).n;
    const fetched = (db.prepare('SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND body_fetched = 1').get(this.id) as { n: number }).n;
    syncProgress.set(this.id, { fetched, total, done: false });
    bus.publish({ type: 'sync.progress', accountId: String(this.id), fetched, total, done: false });
  }

  private async fetchBodies(folder: FolderRow, group: { id: number; uid: number; size: number; structure_json: string | null }[], via?: ImapFlow): Promise<void> {
    const small = group.filter((g) => g.size <= config.maxSourceFetchBytes);
    const large = group.filter((g) => g.size > config.maxSourceFetchBytes);
    const open = (fn: (client: ImapFlow) => Promise<void>) => (via ? this.onConnection(via, folder.path, fn) : this.withMailbox(folder.path, fn));
    // Timed from when the mailbox is ours (waiting for the lock is not a stuck server). A server
    // that stops answering mid-download would otherwise hold these messages, and the connection,
    // for good: close it, it reconnects and the messages are tried again.
    await open(async (client) => {
      try {
        await withTimeout(this.downloadBodies(client, folder, small, large), via ? 60_000 : 120_000 + 15_000 * large.length, 'body download');
      } catch (err) {
        if (err instanceof TimeoutError) this.dropStuck(client);
        throw err;
      }
    });
  }

  private async downloadBodies(
    client: ImapFlow,
    folder: FolderRow,
    small: { id: number; uid: number; size: number; structure_json: string | null }[],
    large: { id: number; uid: number; size: number; structure_json: string | null }[],
  ): Promise<void> {
    {
      if (small.length) {
        const byUid = new Map(small.map((s) => [s.uid, s]));
        const found = new Set<number>();
        for await (const msg of client.fetch(small.map((s) => s.uid), { uid: true, source: true }, { uid: true })) {
          const target = byUid.get(msg.uid);
          if (!target) continue;
          found.add(msg.uid);
          if (!msg.source) {
            markBodyError(target.id, 'no source', folder.id, target.uid);
            continue;
          }
          try {
            await this.storeFromSource(target.id, msg.source);
          } catch (err) {
            markBodyError(target.id, (err as Error).message, folder.id, target.uid);
          }
        }
        for (const s of small) if (!found.has(s.uid)) markBodyError(s.id, 'not on server', folder.id, s.uid);
      }
      for (const l of large) {
        try {
          await this.storeFromParts(client, l.id, l.uid, l.structure_json);
        } catch (err) {
          markBodyError(l.id, (err as Error).message, folder.id, l.uid);
        }
      }
    }
  }

  private async storeFromSource(messageRow: number, source: Buffer): Promise<void> {
    const mail = await simpleParser(source, parserOptions);
    // Attachments are stored first so cid: images can point at their ids.
    const pending = (mail.attachments || []).map((a) => ({
      filename: a.filename || `attachment.${(a.contentType || 'bin').split('/')[1] || 'bin'}`,
      contentType: a.contentType || 'application/octet-stream',
      size: a.size || a.content?.length || 0,
      contentId: a.contentId ? normalizeMsgId(a.contentId) : null,
      inline: a.contentDisposition === 'inline' && Boolean(a.contentId),
      content: a.content as Buffer,
    }));
    db.prepare('DELETE FROM attachments WHERE message_row = ?').run(messageRow);
    const ids = new Map<string, string>();
    for (const a of pending) {
      const id = storeAttachment(messageRow, a);
      if (a.contentId) ids.set(a.contentId, `/api/attachments/${id}?inline=1`);
    }
    const body = bodyFromParsed(mail, (cid) => ids.get(cid));
    storeBody(messageRow, body);
    noteMessage(messageRow, typeof mail.html === 'string' ? mail.html : null);
  }

  private async storeFromParts(client: ImapFlow, messageRow: number, uid: number, structureJson: string | null): Promise<void> {
    const structure = structureJson ? (JSON.parse(structureJson) as MessageStructureObject) : undefined;
    const parts = flattenStructure(structure);
    const textParts = parts.filter((p) => p.type === 'text/plain' && !p.filename);
    const htmlParts = parts.filter((p) => p.type === 'text/html' && !p.filename);
    const want = [...textParts, ...htmlParts].map((p) => p.part);
    db.prepare('DELETE FROM attachments WHERE message_row = ?').run(messageRow);
    const ids = new Map<string, string>();
    for (const p of parts) {
      if (!isAttachmentPart(p) && !p.inline) continue;
      // BODYSTRUCTURE reports the encoded size; base64 is a third bigger than the file.
      const size = /base64/i.test(p.encoding || '') ? Math.round((p.size * 3) / 4) : p.size;
      const id = registerAttachmentMeta(messageRow, { part: p.part, filename: p.filename || `attachment.${p.type.split('/')[1] || 'bin'}`, contentType: p.type, size, contentId: p.contentId, inline: p.inline });
      if (p.contentId) ids.set(p.contentId, `/api/attachments/${id}?inline=1`);
    }
    let text: string | null = null;
    let html: string | null = null;
    if (want.length) {
      const res = await client.downloadMany(String(uid), want, { uid: true, maxBytes: 4_000_000 });
      const first = (list: PartInfo[]): string | null => {
        for (const p of list) {
          const r = res[p.part];
          if (r && r.content) return r.content.toString('utf8');
        }
        return null;
      };
      text = first(textParts);
      html = first(htmlParts);
    }
    if (text && looksLikeHtml(text)) {
      // HTML code sent as the plain-text part (see bodyFromParsed).
      if (!html) html = text;
      text = null;
    }
    if (!text && html) text = htmlToText(html);
    let outHtml: string | null = null;
    let hasRemote = false;
    if (html) {
      const s = sanitizeEmailHtml(html, ids);
      outHtml = s.html;
      hasRemote = s.hasRemoteImages;
    }
    const split = text ? splitQuoted(text) : { visible: '', quoted: null };
    if (!html && text) outHtml = textToHtml(split.quoted ? split.visible : text);
    storeBody(messageRow, {
      text,
      html: outHtml,
      quoted: split.quoted,
      hasRemoteImages: hasRemote,
      snippet: makeSnippet(split.visible),
      attachments: parts.filter((p) => isAttachmentPart(p)).map((p) => ({ filename: p.filename, contentType: p.type, size: p.size, contentId: p.contentId, inline: p.inline, content: Buffer.alloc(0) })),
    });
    noteMessage(messageRow, html);
  }

  /** Download one attachment part from the server into the cache. */
  async cacheAttachment(attachmentId: number): Promise<string> {
    const a = db
      .prepare('SELECT a.id, a.part, a.cached, m.uid, m.folder_id FROM attachments a JOIN messages m ON m.id = a.message_row WHERE a.id = ?')
      .get(attachmentId) as { id: number; part: string; cached: number; uid: number; folder_id: number } | undefined;
    if (!a) throw new Error('Attachment not found');
    const file = attachmentPath(a.id);
    if (a.cached && fs.existsSync(file)) return file;
    const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(a.folder_id) as FolderRow;
    if (!a.part) {
      // Attachments parsed from the whole message have no IMAP part number: download the
      // message again and restore every attachment of it from the parsed result.
      await this.withMailbox(folder.path, async (client) => {
        const msg = await client.fetchOne(String(a.uid), { uid: true, source: true }, { uid: true });
        if (!msg || !msg.source) throw new Error('Message not found on the server');
        const mail = await simpleParser(msg.source, parserOptions);
        const rows = db.prepare('SELECT id, filename, content_id, size FROM attachments WHERE message_row = (SELECT message_row FROM attachments WHERE id = ?) ORDER BY id').all(a.id) as { id: number; filename: string; content_id: string | null; size: number }[];
        // Same naming as bodyFromParsed so rows stored at sync time match the re-parsed parts.
        const parsed = (mail.attachments || []).map((x) => ({ filename: x.filename || defaultFilename(x.contentType), contentId: x.contentId ? normalizeMsgId(x.contentId) : null, size: x.size || x.content?.length || 0, content: x.content as Buffer }));
        const used = new Set<number>();
        rows.forEach((row, i) => {
          const pick = (pred: (x: (typeof parsed)[number], idx: number) => boolean) => {
            const idx = parsed.findIndex((x, j) => !used.has(j) && pred(x, j));
            return idx;
          };
          let idx = pick((x) => Boolean(row.content_id) && x.contentId === row.content_id);
          if (idx < 0) idx = pick((x) => x.filename === row.filename && x.size === row.size);
          if (idx < 0) idx = pick((x) => x.filename === row.filename);
          if (idx < 0 && rows.length === parsed.length) idx = pick((_x, j) => j === i); // same order as when first stored
          const match = idx >= 0 ? parsed[idx] : null;
          if (match) used.add(idx);
          if (match) {
            fs.writeFileSync(attachmentPath(row.id), match.content);
            db.prepare('UPDATE attachments SET cached = 1 WHERE id = ?').run(row.id);
          }
        });
      });
      if (!fs.existsSync(file)) throw new Error('Attachment not found in the message');
      return file;
    }
    await this.withMailbox(folder.path, async (client) => {
      const dl = await client.download(String(a.uid), a.part, { uid: true });
      if (!dl.content) throw new Error('Attachment not found on the server');
      await pipeline(dl.content, fs.createWriteStream(file));
    });
    db.prepare('UPDATE attachments SET cached = 1 WHERE id = ?').run(a.id);
    return file;
  }

  /** The sender-authentication headers of one message (SPF/DKIM/DMARC verdicts added by the receiving server). */
  async authHeaders(messageRow: number): Promise<Map<string, string>> {
    const m = db.prepare('SELECT uid, folder_id FROM messages WHERE id = ?').get(messageRow) as { uid: number; folder_id: number } | undefined;
    if (!m) return new Map();
    const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(m.folder_id) as FolderRow;
    return this.withMailbox(folder.path, async (client) => {
      const msg = await client.fetchOne(String(m.uid), { uid: true, headers: ['authentication-results', 'received-spf', 'return-path', 'arc-authentication-results', 'x-spam-status', 'x-spam-score'] }, { uid: true });
      return parseHeaderBlock(msg ? msg.headers : undefined);
    });
  }

  // ---- actions ---------------------------------------------------------

  private applyMoveResult(src: FolderRow, dest: FolderRow, uids: number[], uidMap: Map<number, number> | null): void {
    const tx = db.transaction(() => {
      for (const uid of uids) {
        const row = db.prepare('SELECT id, thread_id FROM messages WHERE folder_id = ? AND uid = ?').get(src.id, uid) as { id: number; thread_id: number } | undefined;
        if (!row) continue;
        const newUid = uidMap?.get(uid);
        if (newUid && !db.prepare('SELECT 1 FROM messages WHERE folder_id = ? AND uid = ?').get(dest.id, newUid)) {
          db.prepare('UPDATE messages SET folder_id = ?, uid = ? WHERE id = ?').run(dest.id, newUid, row.id);
        } else {
          deleteMessagesByIds([row.id]);
        }
      }
    });
    tx();
    refreshFolderCounts(src.id);
    refreshFolderCounts(dest.id);
    this.emitFolder(src.id);
    this.emitFolder(dest.id);
    if (!uidMap) this.queueFolderSync(dest.path);
  }

  async moveMessages(srcFolderId: number, uids: number[], destRole: FolderRole | null, destFolderId: number | null): Promise<void> {
    if (!uids.length) return;
    const src = db.prepare('SELECT * FROM folders WHERE id = ?').get(srcFolderId) as FolderRow;
    const dest = destFolderId ? (db.prepare('SELECT * FROM folders WHERE id = ?').get(destFolderId) as FolderRow) : await this.ensureFolder(destRole as FolderRole);
    if (!dest) throw new Error('Destination folder not found');
    if (dest.account_id !== src.account_id) throw Object.assign(new Error('Mail can only be moved to a folder of the same account.'), { statusCode: 400 });
    if (dest.id === src.id) return;
    await this.withMailbox(src.path, async (client) => {
      const res = await client.messageMove(uids, dest.path, { uid: true });
      if (!res) throw new Error('Move failed');
      this.applyMoveResult(src, dest, uids, res.uidMap || null);
    });
  }

  async setFlags(folderId: number, uids: number[], add: string[], remove: string[]): Promise<void> {
    if (!uids.length) return;
    const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow;
    await this.withMailbox(folder.path, async (client) => {
      if (add.length) await client.messageFlagsAdd(uids, add, { uid: true });
      if (remove.length) await client.messageFlagsRemove(uids, remove, { uid: true });
    });
  }

  async deleteMessages(folderId: number, uids: number[]): Promise<void> {
    if (!uids.length) return;
    const folder = db.prepare('SELECT * FROM folders WHERE id = ?').get(folderId) as FolderRow;
    await this.withMailbox(folder.path, async (client) => {
      await client.messageDelete(uids, { uid: true });
    });
    const ids = (db.prepare(`SELECT id FROM messages WHERE folder_id = ? AND uid IN (${uids.map(() => '?').join(',')})`).all(folderId, ...uids) as { id: number }[]).map((r) => r.id);
    deleteMessagesByIds(ids);
    refreshFolderCounts(folderId);
    this.emitFolder(folderId);
  }

  async appendMessage(role: FolderRole, raw: Buffer, flags: string[]): Promise<void> {
    const folder = await this.ensureFolder(role);
    const client = await this.requireClient();
    this.pendingOps++;
    try {
      await client.append(folder.path, raw, flags, new Date());
    } finally {
      this.pendingOps--;
    }
    await this.syncFolder(folder.id, { reconcile: false });
    this.kickBodyLoop();
  }

  async markAnswered(messageRow: number): Promise<void> {
    const m = db.prepare('SELECT uid, folder_id FROM messages WHERE id = ?').get(messageRow) as { uid: number; folder_id: number } | undefined;
    if (!m) return;
    db.prepare('UPDATE messages SET answered = 1 WHERE id = ?').run(messageRow);
    await this.setFlags(m.folder_id, [m.uid], ['\\Answered'], []);
  }

  /** Re-download everything for this account. */
  async resync(): Promise<void> {
    const tx = db.transaction(() => {
      for (const f of this.folders()) deleteFolderMessages(f.id);
      db.prepare('UPDATE folders SET uidvalidity = NULL, uidnext = 1, highestmodseq = NULL, total = 0, unseen = 0 WHERE account_id = ?').run(this.id);
      db.prepare('UPDATE accounts SET initial_sync_done = 0 WHERE id = ?').run(this.id);
    });
    tx();
    this.refreshAccount();
    await this.listFolders();
    await this.syncAll();
    this.kickBodyLoop();
  }

  onChange(_l: Listener): void {
    // reserved for future per-account listeners
  }
}

export function friendlyError(msg: string): string {
  if (/auth|login|credentials|password|command failed|invalid credentials/i.test(msg)) return 'Login refused: check the user name and password.';
  if (/ENOTFOUND|getaddrinfo/i.test(msg)) return 'Server not found: check the IMAP host name.';
  if (/ECONNREFUSED/i.test(msg)) return 'Connection refused: check the port and whether SSL is on.';
  if (/certificate|self signed|CERT_/i.test(msg)) return 'Certificate problem: the server\'s SSL certificate is not trusted.';
  if (/timeout|in required time/i.test(msg)) return 'Connection timed out: check the host name, the port and your firewall.';
  return msg;
}

export { nowIso };
export type { MessageRow };

class TimeoutError extends Error {}

/** Reject after `ms` (the operation itself keeps going; callers close its connection if needed). */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`${what} took longer than ${Math.round(ms / 1000)} s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Amazon Associates / Influencer program senders (any country's Amazon). */
const AMAZON_PROGRAM = /^(store-news|promotion[\w-]*|annonce|novedades|associates[\w-]*|amazon-offers)@amazon\.[a-z.]+$/i;
/** Offers that only start once you click to activate them. */
const AMAZON_ACTIVATE = /creator rewards|opt[\s-]?in|action (needed|required)|activate|attiva|aktivier|activer|activa|incentive|bonus|enroll|iscriviti|register now|registrati/i;

/** Program news, reminders and promos: archived on arrival, unless they ask you to activate an offer. */
export function isAmazonProgramNoise(fromEmail: string, subject: string): boolean {
  return AMAZON_PROGRAM.test((fromEmail || '').trim()) && !AMAZON_ACTIVATE.test(subject || '');
}

/**
 * DMARC aggregate reports: daily XML/zip reports that mail providers send to the address in the
 * domain's DMARC record. Useful to a mail administrator only; delivery failures ("Undelivered
 * Mail Returned to Sender") are something else and are never matched.
 */
export function isDmarcReport(fromEmail: string, subject: string): boolean {
  const from = (fromEmail || '').toLowerCase();
  const subj = subject || '';
  if (/^(report domain:|\[preview\] report domain:|dmarc aggregate report)/i.test(subj.trim())) return true;
  return /dmarc/.test(from) && /report/i.test(subj);
}
