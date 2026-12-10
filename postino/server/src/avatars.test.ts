import { describe, it, expect } from 'vitest';
import { db } from './db.js';
import { domainOf, getAvatar, setMyPicture, clearMyPicture, myPictureAt, sniffImage } from './avatars.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c00000000049454e44ae426082', 'hex');

describe('avatars', () => {
  it('extracts the domain', () => {
    expect(domainOf('Anna@NetStrategy.it')).toBe('netstrategy.it');
    expect(domainOf('nope')).toBe('');
  });

  it('tells pictures from other files by their first bytes', () => {
    expect(sniffImage(PNG)).toBe('image/png');
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('<svg onload="x"></svg>'))).toBeNull();
    expect(() => setMyPicture(Buffer.from('not a picture at all'))).toThrow('not_image');
  });

  it('never looks your own addresses up on Gravatar: your picture or nothing', async () => {
    db.exec("DELETE FROM accounts WHERE id = 601");
    db.prepare("INSERT INTO accounts(id, email, name, color, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc, aliases) VALUES (601, 'me@pic.test', 'Me', '#123456', 'imap.x.test', 993, 1, 'smtp.x.test', 465, 1, 'me@pic.test', 'x', ?)").run(JSON.stringify(['alias@pic.test']));
    clearMyPicture();
    expect(myPictureAt()).toBeNull();
    expect(await getAvatar('me@pic.test')).toBeNull(); // not 'pending': no lookup queued
    const at = setMyPicture(PNG);
    expect(myPictureAt()).toBe(at);
    for (const e of ['me@pic.test', 'Alias@Pic.test']) {
      const a = await getAvatar(e);
      expect(a && a !== 'pending' ? a.contentType : a).toBe('image/png');
    }
    clearMyPicture();
    expect(await getAvatar('me@pic.test')).toBeNull();
    db.exec("DELETE FROM accounts WHERE id = 601");
  });
});
