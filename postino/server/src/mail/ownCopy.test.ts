import { describe, it, expect, beforeAll } from 'vitest';
import { db } from '../db.js';
import { upsertHeader, rememberSent, adoptOwnCopies, type FolderRow } from './store.js';
import type { ParsedHeaders } from './parse.js';

// Two of my mailboxes (made-up addresses): mail sent from one to the other must not look received.
const A = 71;
const B = 72;
const folder = (id: number): FolderRow => db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as FolderRow;

beforeAll(() => {
  const acc = db.prepare("INSERT OR IGNORE INTO accounts(id, email, name, color, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc) VALUES (?, ?, 'Me', '#000', 'h', 993, 1, 'h', 465, 1, 'u', 'x')");
  acc.run(A, 'me@one.test');
  acc.run(B, 'me@two.test');
  const f = db.prepare('INSERT OR IGNORE INTO folders(id, account_id, path, name, role) VALUES (?, ?, ?, ?, ?)');
  f.run(711, A, 'INBOX', 'INBOX', 'inbox');
  f.run(712, A, 'Sent', 'Sent', 'sent');
  f.run(721, B, 'INBOX', 'INBOX', 'inbox');
  f.run(722, B, 'Sent', 'Sent', 'sent');
  // The test database outlives a run: start clean.
  db.exec('DELETE FROM fts WHERE rowid IN (SELECT id FROM messages WHERE account_id IN (71, 72))');
  db.exec('DELETE FROM message_refs WHERE account_id IN (71, 72)');
  db.exec('DELETE FROM messages WHERE account_id IN (71, 72)');
  db.exec('DELETE FROM threads WHERE account_id IN (71, 72)');
  db.exec("DELETE FROM sent_ids WHERE message_id LIKE 'x%.test'");
});

const headers = (messageId: string, from: string, to: string): ParsedHeaders => ({
  messageId,
  inReplyTo: '',
  references: [],
  subject: `Files ${messageId}`,
  from: { name: 'Me', email: from },
  to: [{ name: '', email: to }],
  cc: [],
  bcc: [],
  replyTo: [],
  date: new Date('2026-12-01T10:00:00Z'),
  listUnsubscribe: null,
  isBulk: false,
  autoSubmitted: false,
});

let uid = 1;
const ingest = (folderId: number, account: number, h: ParsedHeaders, flags: string[] = []) =>
  upsertHeader({ accountId: account, folder: folder(folderId), uid: uid++, headers: h, flags: new Set(flags), internalDate: null, size: 10, hasAttachments: false, structureJson: null });
const row = (id: number) => db.prepare('SELECT m.mine, m.seen, t.unread_count FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.id = ?').get(id) as { mine: number; seen: number; unread_count: number };

describe('mail I sent to another of my mailboxes', () => {
  it('is mine and read when Postino sent it, even before the Sent copy is synced', () => {
    rememberSent('x1@postino.test');
    const r = ingest(721, B, headers('x1@postino.test', 'me@one.test', 'me@two.test'));
    expect(r.ownCopy).toBe(true);
    expect(row(r.id)).toEqual({ mine: 1, seen: 1, unread_count: 0 });
  });

  it('is mine when the Sent copy of the other mailbox is already there', () => {
    ingest(712, A, headers('x2@other.test', 'me@one.test', 'me@two.test'), ['\\Seen']);
    const r = ingest(721, B, headers('x2@other.test', 'me@one.test', 'me@two.test'));
    expect(row(r.id)).toEqual({ mine: 1, seen: 1, unread_count: 0 });
  });

  it('is fixed when the Sent copy arrives after the inbox copy', () => {
    const r = ingest(721, B, headers('x3@other.test', 'me@one.test', 'me@two.test'));
    expect(row(r.id).unread_count).toBe(1);
    ingest(712, A, headers('x3@other.test', 'me@one.test', 'me@two.test'), ['\\Seen']);
    expect(row(r.id)).toEqual({ mine: 1, seen: 1, unread_count: 0 });
  });

  it('stays received mail when only the From says it is me', () => {
    const r = ingest(721, B, headers('x4@spoof.test', 'me@one.test', 'me@two.test'));
    expect(r.ownCopy).toBe(false);
    expect(row(r.id)).toEqual({ mine: 0, seen: 0, unread_count: 1 });
  });

  it('repairs copies stored before the fix', () => {
    const r = ingest(711, A, headers('x5@old.test', 'me@two.test', 'me@one.test'));
    ingest(722, B, headers('x5@old.test', 'me@two.test', 'me@one.test'), ['\\Seen']);
    db.prepare('UPDATE messages SET mine = 0, seen = 0 WHERE id = ?').run(r.id); // as the old code left it
    expect(adoptOwnCopies()).toBeGreaterThanOrEqual(1);
    expect(row(r.id)).toEqual({ mine: 1, seen: 1, unread_count: 0 });
  });
});
