import { GroupsSettings } from './Groups';
import { GoogleSignInButton, useGoogleReady, useGoogleResult } from './GoogleSignIn';
import { BackupSettings } from './Backup';
import { type ReactNode, useEffect, useState, type FormEvent } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, type TriageSettings } from '../api/client';
import { useAccounts, useMe, useSettings, useUpdateSettings } from '../api/hooks';
import type { Account, AccountInput, Category, Me, SwipeAction } from '../api/types';
import { SignatureEditor } from './SignatureEditor';
import { startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import type { Passkey } from '../api/types';
import { useSignatures, useFolders, useTemplates } from '../api/hooks';
import type { Signature, Template } from '../api/types';
import { Icon, type IconName } from '../icons';
import { useUI } from '../store';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../push';
import { pluralize } from '../util/format';

/** Account colors: four families (postal blue, warm, green, plum) of equal depth, so tags look like one set. */
export const COLOR_FAMILIES: Record<string, string[]> = { blue: ['#2B3D90', '#3F6FB0', '#56657E'], warm: ['#B4593C', '#A3821C', '#8C6A4A'], green: ['#2F7F78', '#5E7F45', '#3E8A6E'], plum: ['#8A4F7D', '#5A4FA0', '#9A5A6B'] };
export const COLORS = ['#2B3D90', '#3F6FB0', '#56657E', '#B4593C', '#A3821C', '#8C6A4A', '#2F7F78', '#5E7F45', '#3E8A6E', '#8A4F7D', '#5A4FA0', '#9A5A6B'];

/** Same domain, same family: info@ and admin@ of one company get shades of one color. */
export function suggestColor(email: string, accounts: { email: string; color: string }[]): string {
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  const used = new Set(accounts.map((a) => a.color.toUpperCase()));
  const sibling = accounts.find((a) => a.email.split('@')[1]?.toLowerCase() === domain);
  const family = sibling ? Object.values(COLOR_FAMILIES).find((f) => f.some((c) => c.toUpperCase() === sibling.color.toUpperCase())) : undefined;
  const pool = family ?? Object.values(COLOR_FAMILIES).find((f) => !f.some((c) => used.has(c.toUpperCase()))) ?? COLORS;
  return pool.find((c) => !used.has(c.toUpperCase())) ?? pool[0];
}

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/settings/accounts', label: 'Accounts', icon: 'people' },
  { to: '/settings/signatures', label: 'Signatures', icon: 'pen' },
  { to: '/settings/templates', label: 'Templates', icon: 'draft' },
  { to: '/settings/inbox', label: 'Inbox', icon: 'inbox' },
  { to: '/settings/reading', label: 'Reading', icon: 'mailOpen' },
  { to: '/settings/composing', label: 'Composing', icon: 'send' },
  { to: '/settings/notifications', label: 'Notifications', icon: 'bell' },
  { to: '/settings/google', label: 'Google', icon: 'folder' },
  { to: '/settings/claude', label: 'Claude', icon: 'sparkle' },
  { to: '/settings/whatsapp', label: 'WhatsApp', icon: 'phone' },
  { to: '/settings/calls', label: 'Calls', icon: 'phone' },
  { to: '/settings/preferences', label: 'Swipes & look', icon: 'filter' },
  { to: '/settings/backup', label: 'Backup', icon: 'download' },
  { to: '/settings/security', label: 'Security', icon: 'shield' },
];

export function SettingsPage({ me, onLogout }: { me?: Me; onLogout: () => void }) {
  const loc = useLocation();
  const toast = useUI((s) => s.toast);
  const logout = async () => {
    await api.auth.logout().catch(() => undefined);
    onLogout();
    toast({ text: 'Signed out' });
  };
  return (
    <section className="settings" aria-label="Settings">
      <div className="settings-top">
        <Link to="/inbox" className="ib back" aria-label="Back to inbox"><Icon name="back" /></Link>
        <h1>Settings</h1>
        <button className="btn btn-quiet btn-sm settings-signout" onClick={() => void logout()}>
          <Icon name="logout" size={18} />
          Sign out
        </button>
      </div>
      <nav className="settings-tabs" aria-label="Settings sections">
        {NAV.map((n) => {
          const on = loc.pathname === n.to || (loc.pathname === '/settings' && n.to === '/settings/accounts');
          return (
            <Link key={n.to} to={n.to} className={`tab${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined} ref={on ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) : undefined}>
              {n.label}
            </Link>
          );
        })}
      </nav>
      <div className="settings-main">
        <Routes>
          <Route index element={<AccountsSettings />} />
          <Route path="accounts" element={<AccountsSettings />} />
          <Route path="signatures" element={<SignaturesSettings />} />
          <Route path="templates" element={<TemplatesSettings />} />
          <Route path="notifications" element={<NotificationSettings me={me} />} />
          <Route path="google" element={<GoogleSettings />} />
          <Route path="claude" element={<ClaudeSettings />} />
          <Route path="whatsapp" element={<WhatsAppSettings />} />
          <Route path="calls" element={<CallsSettings />} />
          <Route path="inbox" element={<InboxSettings />} />
          <Route path="reading" element={<ReadingSettings />} />
          <Route path="composing" element={<ComposeSettings />} />
          <Route path="preferences" element={<PreferenceSettings />} />
          <Route path="backup" element={<BackupSettings />} />
          <Route path="security" element={<SecuritySettings me={me} />} />
        </Routes>
      </div>
    </section>
  );
}

// ---------- Accounts ----------

function AccountsSettings() {
  const { data: accounts, isLoading } = useAccounts();
  const loc = useLocation();
  const [adding, setAdding] = useState(() => new URLSearchParams(loc.search).get('add') === '1');
  const [editing, setEditing] = useState<string | null>(null);
  useGoogleResult();
  const googleReady = useGoogleReady();
  return (
    <>
      <div className="sec-head">
        <h2>Accounts</h2>
        <Link to="/welcome" className="btn btn-ghost btn-sm"><Icon name="sparkle" size={16} />Open the setup wizard</Link>
      </div>
      <p className="help">Every mailbox you add shows up in the unified inbox. Passwords are stored encrypted on your server and never leave it.</p>
      <div className="settings-section">
        <div className="card" style={{ gap: 0 }}>
          {isLoading && <div className="help">Loading</div>}
          {(accounts ?? []).map((a) =>
            editing === a.id ? (
              <EditAccount key={a.id} account={a} onDone={() => setEditing(null)} />
            ) : (
              <AccountRow key={a.id} account={a} onEdit={() => setEditing(a.id)} />
            ),
          )}
          {!isLoading && !accounts?.length && <div className="help">No accounts yet. Add your first mailbox below.</div>}
        </div>
        {!!accounts?.length && <MyPicture email={accounts[0].email} />}
        {adding ? (
          <AddAccount onDone={() => setAdding(false)} />
        ) : (
          <div className="google-row">
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              <Icon name="plus" size={16} />
              Add account
            </button>
            {googleReady && <GoogleSignInButton back="/settings/accounts" />}
          </div>
        )}
      </div>
    </>
  );
}

/** A square 256 px JPEG from any picture the browser can open, cropped to the middle. */
async function squarePicture(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file is not a picture.'));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx || !side) throw new Error('That file is not a picture.');
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    return canvas.toDataURL('image/jpeg', 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Your own picture: shown next to every address of yours instead of Gravatar. */
function MyPicture({ email }: { email: string }) {
  const qc = useQueryClient();
  const { data: me } = useMe();
  const toast = useUI((s) => s.toast);
  const picture = me?.picture ?? null;
  const save = useMutation({
    mutationFn: async (file: File) => api.auth.setPicture({ image: await squarePicture(file) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
    onError: (e) => toast({ text: (e as Error).message, kind: 'error' }),
  });
  const remove = useMutation({
    mutationFn: () => api.auth.clearPicture(),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  return (
    <div className="card">
      <Row title="Your picture" hint="Shown next to all your addresses, instead of Gravatar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {picture && <img src={`/api/avatar?email=${encodeURIComponent(email)}&v=${picture}`} alt="" width={40} height={40} style={{ borderRadius: '50%', objectFit: 'cover' }} />}
          <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
            {save.isPending ? 'Saving' : picture ? 'Change' : 'Choose picture'}
            <input type="file" accept="image/*" hidden disabled={save.isPending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) save.mutate(f); }} />
          </label>
          {picture && <button className="btn btn-ghost btn-sm" onClick={() => remove.mutate()} disabled={remove.isPending}>Remove</button>}
        </div>
      </Row>
    </div>
  );
}

function AccountRow({ account: a, onEdit }: { account: Account; onEdit: () => void }) {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const resync = useMutation({ mutationFn: () => api.accounts.resync(a.id), onSuccess: () => { toast({ text: `Re-syncing ${a.email}` }); qc.invalidateQueries({ queryKey: ['accounts'] }); } });
  const remove = useMutation({ mutationFn: () => api.accounts.remove(a.id), onSuccess: () => { toast({ text: `Removed ${a.email}` }); qc.invalidateQueries({ queryKey: ['accounts'] }); qc.invalidateQueries({ queryKey: ['threads'] }); qc.invalidateQueries({ queryKey: ['folders'] }); } });
  const [confirm, setConfirm] = useState(false);
  const pill = a.status === 'error' ? <span className="status-pill err">Needs attention</span> : a.status === 'syncing' ? <span className="status-pill sync">Syncing</span> : a.status === 'connected' ? <span className="status-pill ok">Connected</span> : <span className="status-pill">{a.status}</span>;
  const sync = a.initialSync;
  return (
    <div className="acct-row">
      <i className="dot" style={{ ['--c' as string]: a.color, width: 12, height: 12 }} />
      <div className="acct">
        <span style={{ fontWeight: 500 }}>{a.email}</span>
        <small>{a.name}{a.error ? ` · ${a.error}` : ''}</small>
        {sync && !sync.done && (
          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 4 }}>
            <small>Downloading mail: {sync.fetched} of {sync.total}</small>
            <div className="progress"><i style={{ width: `${sync.total ? Math.round((sync.fetched / sync.total) * 100) : 0}%` }} /></div>
          </div>
        )}
      </div>
      {pill}
      <button className="ib" aria-label="Re-sync" title="Re-sync all mail" onClick={() => resync.mutate()} disabled={resync.isPending}><Icon name="refresh" size={18} /></button>
      <button className="ib" aria-label="Edit account" title="Edit" onClick={onEdit}><Icon name="pen" size={18} /></button>
      {confirm ? (
        <span className="row-inline" style={{ gap: 4 }}>
          <button className="btn btn-danger btn-sm" onClick={() => remove.mutate()} disabled={remove.isPending}>Remove</button>
          <button className="btn btn-quiet btn-sm" onClick={() => setConfirm(false)}>Keep</button>
        </span>
      ) : (
        <button className="ib danger" aria-label="Remove account" title="Remove from Postino" onClick={() => setConfirm(true)}><Icon name="trash" size={18} /></button>
      )}
    </div>
  );
}

function EditAccount({ account: a, onDone }: { account: Account; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const [name, setName] = useState(a.name);
  const [color, setColor] = useState(a.color);
  const [password, setPassword] = useState('');
  const [aliases, setAliases] = useState((a.aliases ?? []).join(', '));
  const [notify, setNotify] = useState<string>(a.notify ?? 'default');
  const [folderMap, setFolderMap] = useState<Record<string, string>>(a.folders ?? {});
  const { data: folders } = useFolders();
  const myFolders = (folders ?? []).filter((f) => f.accountId === a.id);
  const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api.accounts.update(a.id, {
        name,
        color,
        aliases: aliases.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean),
        notify,
        folders: Object.fromEntries(Object.entries(folderMap).filter(([, v]) => v)),
        ...(password ? { password } : {}),
      }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['accounts'] }); toast({ text: 'Account updated' }); onDone(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <form className="card" style={{ margin: '8px 0' }} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <b>{a.email}</b>
        <button type="button" className="ib" aria-label="Cancel" onClick={onDone}><Icon name="x" size={16} /></button>
      </div>
      <div className="field">
        <label htmlFor={`n-${a.id}`}>Name shown to recipients</label>
        <input id={`n-${a.id}`} className="input" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <span className="label">Color</span>
        <ColorPicker value={color} onChange={setColor} />
      </div>
      <div className="field">
        <label htmlFor={`al-${a.id}`}>Other addresses delivered to this mailbox (aliases)</label>
        <input id={`al-${a.id}`} className="input" value={aliases} onChange={(e) => setAliases(e.target.value)} placeholder="press@example.com, hello@example.com" />
        <small className="help">Replies to mail sent to one of these go out from that address.</small>
      </div>
      <div className="field">
        <label htmlFor={`nt-${a.id}`}>Notifications for this address</label>
        <select id={`nt-${a.id}`} className="select" value={notify} onChange={(e) => setNotify(e.target.value)}>
          <option value="default">Same as the general setting</option>
          <option value="all">Every new email</option>
          <option value="people">Only people</option>
          <option value="none">None</option>
        </select>
      </div>
      <div className="field">
        <span className="label">Folders used for</span>
        <div className="grid-2">
          {(['archive', 'sent', 'drafts', 'junk', 'trash', 'blocked'] as const).map((role) => (
            <label key={role} className="field" style={{ gap: 4 }}>
              <small className="help" style={{ textTransform: 'capitalize' }}>{role === 'junk' ? 'Spam' : role}</small>
              <select className="select" value={folderMap[role] ?? ''} onChange={(e) => setFolderMap((f) => ({ ...f, [role]: e.target.value }))}>
                <option value="">Automatic</option>
                {myFolders.map((f) => <option key={f.id} value={f.path}>{f.path}</option>)}
              </select>
            </label>
          ))}
        </div>
      </div>
      <div className="field">
        <label htmlFor={`p-${a.id}`}>New password {a.status === 'error' ? '(the server rejected the current one)' : '(leave empty to keep)'}</label>
        <input id={`p-${a.id}`} className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="row-inline">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save changes'}</button>
        <button type="button" className="btn btn-quiet" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

export function ColorPicker({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="colors" role="radiogroup" aria-label="Account color">
      {COLORS.map((c) => (
        <button key={c} type="button" className={`color-swatch${value === c ? ' on' : ''}`} style={{ ['--c' as string]: c }} role="radio" aria-checked={value === c} aria-label={c} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}

function AddAccount({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const { data: accounts } = useAccounts();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [imap, setImap] = useState({ host: '', port: 993, secure: true });
  const [smtp, setSmtp] = useState({ host: '', port: 465, secure: true });
  const [color, setColor] = useState(() => suggestColor('', accounts ?? []));
  const [advanced, setAdvanced] = useState(false);
  const [presetNote, setPresetNote] = useState('');
  const [err, setErr] = useState('');
  const [tested, setTested] = useState(false);

  const lookup = async () => {
    if (!email.includes('@')) return;
    try {
      const p = await api.accounts.presets(email);
      if (p) {
        setImap(p.imap);
        setSmtp(p.smtp);
        setUsername(p.username);
        setPresetNote(`Server settings found for ${email.split('@')[1]}.`);
      } else {
        setPresetNote('No known settings for this domain. Fill in the servers below.');
        setAdvanced(true);
      }
    } catch {
      setAdvanced(true);
    }
  };

  const input = (): AccountInput => ({ email: email.trim(), name: name.trim() || email.trim(), password, imap, smtp, username: username.trim() || undefined, color });
  const test = useMutation({
    mutationFn: () => api.accounts.test(input()),
    onSuccess: () => { setTested(true); setErr(''); toast({ text: 'Connection works', kind: 'success' }); },
    onError: (e) => { setTested(false); setErr(describe(e)); setAdvanced(true); },
  });
  const create = useMutation({
    mutationFn: () => api.accounts.create(input()),
    onSuccess: (a) => { qc.invalidateQueries({ queryKey: ['accounts'] }); qc.invalidateQueries({ queryKey: ['folders'] }); toast({ text: `Added ${a.email}. Downloading mail in the background.` }); onDone(); },
    onError: (e) => { setErr(describe(e)); setAdvanced(true); },
  });
  const describe = (e: unknown) => {
    if (e instanceof ApiError) {
      if (e.code === 'imap_login_failed') return `Incoming mail server refused the login. ${e.message}`;
      if (e.code === 'smtp_login_failed') return `Outgoing mail server refused the login. ${e.message}`;
      return e.message;
    }
    return 'Could not reach the server.';
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!email.includes('@') || !password) return setErr('Email and password are required.');
    if (!imap.host || !smtp.host) return setErr('Server addresses are missing. Open Advanced and fill them in.');
    create.mutate();
  };

  return (
    <form className="card" onSubmit={submit}>
      <div className="row-inline" style={{ justifyContent: 'space-between' }}>
        <b>Add a mailbox</b>
        <button type="button" className="ib" aria-label="Cancel" onClick={onDone}><Icon name="x" size={16} /></button>
      </div>
      <div className="grid-2">
        <div className="field">
          <label htmlFor="add-email">Email address</label>
          <input id="add-email" className="input" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => void lookup()} placeholder="you@yourdomain.it" />
        </div>
        <div className="field">
          <label htmlFor="add-name">Name shown to recipients</label>
          <input id="add-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Emanuele Zamboni" />
        </div>
      </div>
      <div className="field">
        <label htmlFor="add-pw">Mailbox password</label>
        <input id="add-pw" className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <span className="help">For Gmail or iCloud use an app password, not your normal one.</span>
      </div>
      {presetNote && <p className="help">{presetNote}</p>}
      <button type="button" className="btn btn-quiet btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
        <Icon name={advanced ? 'chevronDown' : 'chevronRight'} size={14} />
        Server settings
      </button>
      {advanced && (
        <>
          <div className="field">
            <label htmlFor="add-user">Username (usually the full address)</label>
            <input id="add-user" className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder={email} />
          </div>
          <ServerFields label="Incoming (IMAP)" value={imap} onChange={setImap} idp="imap" />
          <ServerFields label="Outgoing (SMTP)" value={smtp} onChange={setSmtp} idp="smtp" />
        </>
      )}
      <div className="field">
        <span className="label">Color</span>
        <ColorPicker value={color} onChange={setColor} />
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="row-inline">
        <button type="button" className="btn btn-ghost" onClick={() => test.mutate()} disabled={test.isPending || !email || !password}>
          {test.isPending ? 'Testing' : tested ? 'Works' : 'Test connection'}
        </button>
        <button type="submit" className="btn btn-primary" disabled={create.isPending}>{create.isPending ? 'Adding' : 'Add account'}</button>
      </div>
    </form>
  );
}

export function ServerFields({ label, value, onChange, idp }: { label: string; value: { host: string; port: number; secure: boolean }; onChange: (v: { host: string; port: number; secure: boolean }) => void; idp: string }) {
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="row-inline" style={{ flexWrap: 'nowrap' }}>
        <input className="input" aria-label={`${label} host`} id={`${idp}-host`} value={value.host} onChange={(e) => onChange({ ...value, host: e.target.value })} placeholder="mail.example.com" />
        <input className="input" aria-label={`${label} port`} id={`${idp}-port`} type="number" style={{ width: 90, flex: 'none' }} value={value.port} onChange={(e) => onChange({ ...value, port: Number(e.target.value) })} />
        <label className="row-inline" style={{ flex: 'none', gap: 6, fontSize: 13 }}>
          <input type="checkbox" checked={value.secure} onChange={(e) => onChange({ ...value, secure: e.target.checked })} />
          TLS
        </label>
      </div>
    </div>
  );
}

// ---------- Notifications ----------

function Row({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="toggle-row">
      <div className="t">
        <span>{title}</span>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button className="switch" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} />;
}

function Select<T extends string>({ value, onChange, options, label, width = 200 }: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[]; label: string; width?: number }) {
  return (
    <select className="select" style={{ width }} aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  );
}

function InboxSettings() {
  const { data: s } = useSettings();
  const update = useUpdateSettings();
  const setSmart = useUI((u) => u.setSmart);
  if (!s) return <h2>Inbox</h2>;
  const inbox = s.inbox;
  const set = (patch: Partial<typeof inbox>) => update.mutate({ inbox: patch });
  return (
    <>
      <h2>Inbox</h2>
      <p className="help">How the list is organised. These apply on every device.</p>
      <div className="settings-section">
        <div className="card">
          <Row title="Smart inbox" hint="People first, with notifications and newsletters grouped"><Switch on={inbox.smart} label="Smart inbox" onChange={(v) => { setSmart(v); set({ smart: v }); }} /></Row>
          <Row title="Group notifications" hint="Receipts, shares, alerts in one card"><Switch on={inbox.groupNotifications} label="Group notifications" onChange={(v) => set({ groupNotifications: v })} /></Row>
          <Row title="Group newsletters" hint="Bulk mail with an unsubscribe link in one card"><Switch on={inbox.groupNewsletters} label="Group newsletters" onChange={(v) => set({ groupNewsletters: v })} /></Row>
          <Row title="Starred on top" hint="Show starred conversations in their own section"><Switch on={inbox.pinnedOnTop} label="Starred on top" onChange={(v) => set({ pinnedOnTop: v })} /></Row>
        </div>
        <div className="card">
          <Row title="Preview lines" hint="Lines of the message shown under the subject"><Select value={String(inbox.previewLines) as '0' | '1' | '2'} label="Preview lines" width={140} options={[{ id: '0', label: 'None' }, { id: '1', label: 'One line' }, { id: '2', label: 'Two lines' }]} onChange={(v) => set({ previewLines: Number(v) as 0 | 1 | 2 })} /></Row>
          <Row title="Sender pictures" hint="Gravatar or company logo, initials otherwise (yours: Accounts → Your picture)"><Switch on={inbox.showAvatars} label="Sender pictures" onChange={(v) => set({ showAvatars: v })} /></Row>
          <Row title="Show which address" hint="A small tag with the account on each row"><Switch on={inbox.showAccountTag} label="Show account tag" onChange={(v) => set({ showAccountTag: v })} /></Row>
        </div>
      </div>
      <GroupsSettings />
    </>
  );
}

function ReadingSettings() {
  const { data: s } = useSettings();
  const update = useUpdateSettings();
  if (!s) return <h2>Reading</h2>;
  const r = s.reading;
  const set = (patch: Partial<typeof r>) => update.mutate({ reading: patch });
  return (
    <>
      <h2>Reading</h2>
      <div className="settings-section">
        <div className="card">
          <Row title="Mark as read" hint="When a conversation counts as read"><Select value={r.markRead} label="Mark as read" options={[{ id: 'open', label: 'When opened' }, { id: 'delay', label: 'After a few seconds' }, { id: 'manual', label: 'Only by hand' }]} onChange={(v) => set({ markRead: v })} /></Row>
          {r.markRead === 'delay' && <Row title="Delay" hint="Seconds the conversation stays open before it is marked read"><Select value={String(r.markReadDelay) as '1' | '2' | '5' | '10'} label="Delay" width={120} options={[{ id: '1', label: '1 s' }, { id: '2', label: '2 s' }, { id: '5', label: '5 s' }, { id: '10', label: '10 s' }]} onChange={(v) => set({ markReadDelay: Number(v) })} /></Row>}
          <Row title="After archiving or deleting" hint="What to show next on a computer (the phone always goes back to the list)"><Select value={r.afterAction} label="After an action" options={[{ id: 'next', label: 'Next conversation' }, { id: 'previous', label: 'Previous conversation' }, { id: 'list', label: 'Back to the list' }]} onChange={(v) => set({ afterAction: v })} /></Row>
          <Row title="Ask before deleting"><Switch on={r.confirmDelete} label="Confirm delete" onChange={(v) => set({ confirmDelete: v })} /></Row>
        </div>
        <div className="card">
          <Row title="Images from senders" hint="Images load through your own server, like Gmail, so senders never see your IP or device. Never automatic in Spam."><Select value={r.remoteImages} label="Remote images" width={230} options={[{ id: 'always', label: 'Always load' }, { id: 'contacts', label: 'Load for people I wrote to' }, { id: 'ask', label: 'Ask every time' }]} onChange={(v) => set({ remoteImages: v })} /></Row>
          <Row title="Show quoted text" hint="Expand the earlier messages quoted inside a reply"><Switch on={r.showQuoted} label="Show quoted text" onChange={(v) => set({ showQuoted: v })} /></Row>
        </div>
      </div>
    </>
  );
}

function ComposeSettings() {
  const { data: s } = useSettings();
  const { data: accounts } = useAccounts();
  const update = useUpdateSettings();
  if (!s) return <h2>Composing</h2>;
  const c = s.compose;
  const set = (patch: Partial<typeof c>) => update.mutate({ compose: patch });
  return (
    <>
      <h2>Composing</h2>
      <div className="settings-section">
        <div className="card">
          <Row title="New emails are sent from" hint="Which address a new email starts with"><Select value={c.defaultAccount} label="Default account" width={260} options={[{ id: 'lastUsed', label: 'The last one I used' }, ...(accounts ?? []).map((a) => ({ id: a.id, label: a.email }))]} onChange={(v) => set({ defaultAccount: v })} /></Row>
          <Row title="Reply from the address they wrote to" hint="If a mail came to info@…, the reply goes out from info@…, including aliases you listed on the account"><Switch on={c.replyFromRecipient} label="Reply from recipient address" onChange={(v) => set({ replyFromRecipient: v })} /></Row>
          <Row title="Default reply" hint="Automatic replies to everyone when other people are on the email (To or Cc), otherwise just to the sender"><Select value={c.defaultReply} label="Default reply" width={200} options={[{ id: 'auto', label: 'Automatic' }, { id: 'reply', label: 'Always Reply' }, { id: 'replyAll', label: 'Always Reply all' }]} onChange={(v) => set({ defaultReply: v })} /></Row>
          <Row title="Quote the original" hint="Include the message you are answering under your reply"><Switch on={c.includeQuote} label="Include quoted text" onChange={(v) => set({ includeQuote: v })} /></Row>
        </div>
        <div className="card">
          <Row title="Undo send" hint="Hold the email for a moment so you can take it back"><Select value={String(c.undoSendSec) as '0' | '5' | '10' | '20' | '30'} label="Undo send" width={140} options={[{ id: '0', label: 'Off' }, { id: '5', label: '5 seconds' }, { id: '10', label: '10 seconds' }, { id: '20', label: '20 seconds' }, { id: '30', label: '30 seconds' }]} onChange={(v) => set({ undoSendSec: Number(v) as 0 | 5 | 10 | 20 | 30 })} /></Row>
          <Row title="Send a copy to myself (Bcc)"><Switch on={c.bccMyself} label="Bcc myself" onChange={(v) => set({ bccMyself: v })} /></Row>
          <Row title="Warn when the subject is empty"><Switch on={c.confirmNoSubject} label="Warn on empty subject" onChange={(v) => set({ confirmNoSubject: v })} /></Row>
        </div>
      </div>
    </>
  );
}

function NotificationSettings({ me }: { me?: Me }) {
  const { data: s } = useSettings();
  const update = useUpdateSettings();
  const toast = useUI((s) => s.toast);
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void currentSubscription().then((sub) => setSubscribed(!!sub));
  }, []);
  const supported = pushSupported();
  const toggle = async () => {
    if (!me) return;
    setBusy(true);
    try {
      if (subscribed) {
        // Only this device stops; other phones/computers keep their notifications.
        await disablePush();
        setSubscribed(false);
      } else {
        const r = await enablePush(me.vapidPublicKey);
        if (r === 'denied') toast({ text: 'Notifications are blocked for this site in your browser settings.', kind: 'error' });
        else if (r === 'unsupported') toast({ text: 'This browser cannot show push notifications. On iPhone, add Postino to the Home Screen first.', kind: 'error' });
        else {
          setSubscribed(true);
          await update.mutateAsync({ notifications: { enabled: true, categories: s?.notifications.categories ?? ['person'] } });
          toast({ text: 'Notifications on for this device', kind: 'success' });
        }
      }
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  // The test checks this very device step by step and says where it breaks.
  const [testInfo, setTestInfo] = useState('');
  const runTest = async () => {
    if (!me) return;
    setBusy(true);
    setTestInfo('Checking…');
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
        setTestInfo('Notifications are blocked for postino in this browser. Chrome: ⋮ → Settings → Site settings → Notifications → allow postino.emazamboni.com, then try again.');
        return;
      }
      let sub = await currentSubscription();
      if (!sub) {
        const r = await enablePush(me.vapidPublicKey);
        if (r !== 'ok') {
          setTestInfo(r === 'denied' ? 'Permission was not given, so this device cannot be notified.' : 'This browser cannot receive push notifications.');
          return;
        }
        sub = await currentSubscription();
        setSubscribed(true);
      } else {
        await api.push.subscribe(sub.toJSON()); // make sure the server knows this device
      }
      const r = await api.push.test(sub?.endpoint);
      if (!r.registered) setTestInfo('The server did not know this device; it has been registered again. Press the test once more.');
      else if (r.sent) setTestInfo(`Sent: Google's push service accepted it (${r.devices} device${r.devices === 1 ? '' : 's'} registered). If nothing appears within a few seconds, notifications for Chrome are off on the phone (Android Settings → Apps → Chrome → Notifications) or battery saving is holding them back.`);
      else setTestInfo(`The push service refused it: ${r.failed.map((f) => `${f.status ?? ''} ${f.message}`).join('; ') || 'no answer'}. Send this message to Claude.`);
    } catch (e) {
      setTestInfo(`Error: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const cats: { id: Category; label: string; hint: string }[] = [
    { id: 'person', label: 'People', hint: 'Mail written by a person to you' },
    { id: 'notification', label: 'Notifications', hint: 'Receipts, shares, alerts from services' },
    { id: 'newsletter', label: 'Newsletters and pitches', hint: 'Bulk mail and sponsorship offers' },
  ];
  const setCat = (id: Category, on: boolean) => {
    const cur = new Set(s?.notifications.categories ?? []);
    if (on) cur.add(id);
    else cur.delete(id);
    update.mutate({ notifications: { enabled: s?.notifications.enabled ?? false, categories: [...cur] } });
  };
  return (
    <>
      <h2>Notifications</h2>
      {s && (
        <div className="card" style={{ marginBottom: 12 }}>
          <Row title="Sound" hint="Play a sound with each notification"><Switch on={s.notifications.sound} label="Notification sound" onChange={(v) => update.mutate({ notifications: { sound: v } })} /></Row>
          <Row title="Per address" hint="Set a different level for one address under Accounts → Edit" />
        </div>
      )}
      <p className="help">Push notifications are sent by your server the moment mail arrives, so they work even when Postino is closed.</p>
      <div className="settings-section">
        <div className="card">
          <div className="toggle-row">
            <div className="t">
              <span>Notify on this device</span>
              <small>{supported ? (subscribed ? 'On for this browser' : 'Off') : 'Not supported in this browser. On Android, use Chrome; on iPhone, add Postino to the Home Screen.'}</small>
            </div>
            <button className="switch" role="switch" aria-checked={!!subscribed} aria-label="Notify on this device" onClick={() => void toggle()} disabled={busy || !supported || !me} />
          </div>
          {cats.map((c) => (
            <div className="toggle-row" key={c.id}>
              <div className="t">
                <span>{c.label}</span>
                <small>{c.hint}</small>
              </div>
              <button className="switch" role="switch" aria-checked={s?.notifications.categories.includes(c.id) ?? false} aria-label={c.label} onClick={() => setCat(c.id, !s?.notifications.categories.includes(c.id))} disabled={!s} />
            </div>
          ))}
        </div>
        <button className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} disabled={busy || !supported || !me} onClick={() => void runTest()}>
          Send a test notification
        </button>
        {testInfo && <p className="help push-test">{testInfo}</p>}
      </div>
    </>
  );
}

// ---------- Preferences ----------

const SWIPES: { id: SwipeAction; label: string }[] = [
  { id: 'archive', label: 'Archive' },
  { id: 'pin', label: 'Star' },
  { id: 'trash', label: 'Delete' },
  { id: 'read', label: 'Mark as read' },
  { id: 'junk', label: 'Mark as spam' },
];

function PreferenceSettings() {
  const { data: s } = useSettings();
  const update = useUpdateSettings();
  if (!s) return <h2>Swipes & look</h2>;
  return (
    <>
      <h2>Swipes & look</h2>
      <p className="help">What swiping does on the phone, and how dense the lists are.</p>
      <div className="settings-section">
        <div className="card">
          <Row title="Swipe left" hint="Drag a conversation to the left"><Select value={s.swipe.left} label="Swipe left action" width={170} options={SWIPES} onChange={(v) => update.mutate({ swipe: { left: v } })} /></Row>
          <Row title="Swipe right" hint="Drag a conversation to the right"><Select value={s.swipe.right} label="Swipe right action" width={170} options={SWIPES} onChange={(v) => update.mutate({ swipe: { right: v } })} /></Row>
        </div>
        <div className="card">
          <Row title="Theme" hint="Dark follows your phone or computer when set to Automatic"><Select value={s.appearance.theme ?? 'system'} label="Theme" width={200} options={[{ id: 'system', label: 'Automatic' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} onChange={(v) => update.mutate({ appearance: { theme: v } })} /></Row>
          <Row title="Reading" hint="How an email opens on a computer"><Select value={s.appearance.readingPane} label="Reading pane" width={200} options={[{ id: 'full', label: 'Full window (like Gmail)' }, { id: 'side', label: 'Next to the list (like Spark)' }]} onChange={(v) => update.mutate({ appearance: { readingPane: v } })} /></Row>
          <Row title="Density" hint="Space between conversations"><Select value={s.appearance.density} label="Density" width={170} options={[{ id: 'comfortable', label: 'Comfortable' }, { id: 'compact', label: 'Compact' }]} onChange={(v) => update.mutate({ appearance: { density: v } })} /></Row>
          <Row title="Text size"><Select value={s.appearance.textSize} label="Text size" width={170} options={[{ id: 'normal', label: 'Normal' }, { id: 'large', label: 'Large' }]} onChange={(v) => update.mutate({ appearance: { textSize: v } })} /></Row>
        </div>
      </div>
    </>
  );
}

function SecuritySettings({ me }: { me?: Me }) {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [next2, setNext2] = useState('');
  const [err, setErr] = useState('');
  const change = useMutation({
    mutationFn: () => api.auth.changePassword(cur, next),
    onSuccess: () => { toast({ text: 'Password changed', kind: 'success' }); setCur(''); setNext(''); setNext2(''); setErr(''); },
    onError: (e) => setErr((e as Error).message),
  });
  const [totp, setTotp] = useState<{ secret: string; otpauthUrl: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [terr, setTerr] = useState('');
  const start = useMutation({ mutationFn: () => api.auth.totpStart(), onSuccess: setTotp, onError: (e) => setTerr((e as Error).message) });
  const enable = useMutation({ mutationFn: () => api.auth.totpEnable(code), onSuccess: () => { setTotp(null); setCode(''); qc.invalidateQueries({ queryKey: ['me'] }); toast({ text: 'Two-step verification is on', kind: 'success' }); }, onError: (e) => setTerr((e as Error).message) });
  const disable = useMutation({ mutationFn: () => api.auth.totpDisable(pw), onSuccess: () => { setPw(''); qc.invalidateQueries({ queryKey: ['me'] }); toast({ text: 'Two-step verification is off' }); }, onError: (e) => setTerr((e as Error).message) });

  return (
    <>
      <h2>Security</h2>
      <p className="help">One password protects {pluralize(7, 'mailbox', 'mailboxes').replace('7 ', 'all your ')}. Add two-step verification for a second lock.</p>
      <div className="settings-section">
        <form className="card" onSubmit={(e) => { e.preventDefault(); if (next.length < 10) return setErr('Use at least 10 characters.'); if (next !== next2) return setErr('The new passwords do not match.'); change.mutate(); }}>
          <b>Change password</b>
          <div className="field"><label htmlFor="sec-cur">Current password</label><input id="sec-cur" className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></div>
          <div className="grid-2">
            <div className="field"><label htmlFor="sec-next">New password</label><input id="sec-next" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></div>
            <div className="field"><label htmlFor="sec-next2">Repeat it</label><input id="sec-next2" className="input" type="password" autoComplete="new-password" value={next2} onChange={(e) => setNext2(e.target.value)} /></div>
          </div>
          {err && <p className="error-text" role="alert">{err}</p>}
          <button type="submit" className="btn btn-primary" style={{ alignSelf: 'flex-start' }} disabled={change.isPending || !cur || !next}>Change password</button>
        </form>
        <div className="card">
          <div className="toggle-row" style={{ borderBottom: 0, padding: 0 }}>
            <div className="t">
              <b>Two-step verification</b>
              <small>{me?.totpEnabled ? 'On. You need a code from your authenticator app to sign in.' : 'Off. Turn it on to require a code from an authenticator app.'}</small>
            </div>
            {!me?.totpEnabled && !totp && <button className="btn btn-ghost" onClick={() => start.mutate()} disabled={start.isPending}>Turn on</button>}
          </div>
          {totp && (
            <div className="field" style={{ gap: 12 }}>
              <p className="help">Scan this with Google Authenticator, Aegis or 1Password, then enter the 6-digit code it shows.</p>
              <img src={totp.qrDataUrl} alt="QR code for your authenticator app" width={160} height={160} style={{ borderRadius: 8, border: '1px solid var(--line)' }} />
              <small className="help">Can’t scan? Key: <code style={{ userSelect: 'all' }}>{totp.secret}</code></small>
              <div className="row-inline">
                <input className="input" style={{ width: 140 }} inputMode="numeric" maxLength={6} placeholder="123456" aria-label="Verification code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                <button className="btn btn-primary" onClick={() => enable.mutate()} disabled={code.length !== 6 || enable.isPending}>Verify and turn on</button>
                <button className="btn btn-quiet" onClick={() => setTotp(null)}>Cancel</button>
              </div>
            </div>
          )}
          {me?.totpEnabled && (
            <div className="row-inline">
              <input className="input" style={{ width: 220 }} type="password" placeholder="Your password" aria-label="Password to turn off" value={pw} onChange={(e) => setPw(e.target.value)} />
              <button className="btn btn-ghost" onClick={() => disable.mutate()} disabled={!pw || disable.isPending}>Turn off</button>
            </div>
          )}
          {terr && <p className="error-text" role="alert">{terr}</p>}
        </div>
        <PasskeysCard />
      </div>
    </>
  );
}

function PasskeysCard() {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const { data } = useQuery({ queryKey: ['passkeys'], queryFn: api.passkeys.list });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState('');
  const [needPw, setNeedPw] = useState(false);
  const supported = typeof window !== 'undefined' && browserSupportsWebAuthn();
  const add = async () => {
    setErr('');
    setBusy(true);
    try {
      let options;
      try {
        options = await api.passkeys.registerOptions(pw || undefined);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'reauth_required') {
          setNeedPw(true);
          if (pw) setErr('Wrong password.');
          return;
        }
        throw e;
      }
      setNeedPw(false);
      setPw('');
      const response = await startRegistration({ optionsJSON: options });
      const name = /Android/i.test(navigator.userAgent) ? 'Android phone' : /iPhone|iPad/i.test(navigator.userAgent) ? 'iPhone' : /Mac/i.test(navigator.userAgent) ? 'Mac' : /Windows/i.test(navigator.userAgent) ? 'Windows PC' : 'This device';
      await api.passkeys.registerVerify(response, name);
      try {
        localStorage.setItem('postino.passkey', '1');
      } catch {
        /* ignore */
      }
      qc.invalidateQueries({ queryKey: ['passkeys'] });
      qc.invalidateQueries({ queryKey: ['me'] });
      toast({ text: 'Fingerprint sign-in added for this device', kind: 'success' });
    } catch (e) {
      if ((e as Error).name === 'NotAllowedError') setErr('Cancelled, or this device already has a passkey here.');
      else if ((e as Error).name === 'InvalidStateError') setErr('This device is already registered.');
      else setErr((e as Error).message || 'Could not add the passkey.');
    } finally {
      setBusy(false);
    }
  };
  const remove = useMutation({
    mutationFn: (id: string) => api.passkeys.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['passkeys'] }); qc.invalidateQueries({ queryKey: ['me'] }); toast({ text: 'Passkey removed' }); },
  });
  const list: Passkey[] = data?.passkeys ?? [];
  return (
    <div className="card">
      <div className="toggle-row" style={{ borderBottom: 0, padding: 0 }}>
        <div className="t">
          <b>Fingerprint / face sign-in</b>
          <small>{supported ? 'Sign in with your fingerprint, face or device PIN instead of the password (a passkey). Add each phone or computer once.' : 'This browser does not support passkeys.'}</small>
        </div>
        {supported && <button className="btn btn-ghost" onClick={() => void add()} disabled={busy}>{busy ? 'Waiting…' : 'Add this device'}</button>}
      </div>
      {needPw && (
        <form className="row-inline" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input className="input" type="password" autoComplete="current-password" placeholder="Postino password" aria-label="Postino password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
          <button type="submit" className="btn btn-primary" disabled={busy || !pw}>Confirm</button>
        </form>
      )}
      {list.length > 0 && (
        <ul className="plain-list">
          {list.map((p) => (
            <li key={p.id} className="row-inline" style={{ justifyContent: 'space-between' }}>
              <span>
                <b>{p.name}</b>
                <small className="help" style={{ display: 'block' }}>
                  Added {new Date(p.createdAt).toLocaleDateString()}{p.lastUsedAt ? ` · last used ${new Date(p.lastUsedAt).toLocaleDateString()}` : ''}{p.syncedToCloud ? ' · synced by your password manager' : ''}
                </small>
              </span>
              <button className="btn btn-quiet btn-sm" onClick={() => remove.mutate(p.id)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="error-text" role="alert">{err}</p>}
    </div>
  );
}


// ---------- Templates ----------

function TemplatesSettings() {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const { data: templates } = useTemplates();
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', subject: '', text: '' });
  const start = (t?: Template) => {
    setEditing(t?.id ?? 'new');
    setForm({ name: t?.name ?? '', subject: t?.subject ?? '', text: t?.text ?? '' });
  };
  const save = useMutation({
    mutationFn: () => (editing && editing !== 'new' ? api.templates.update(editing, form) : api.templates.create(form)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['templates'] }); setEditing(null); toast({ text: 'Template saved', kind: 'success' }); },
    onError: (e) => toast({ text: (e as Error).message, kind: 'error' }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.templates.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['templates'] }); toast({ text: 'Template deleted' }); },
  });
  return (
    <div className="settings-section">
      <h2>Templates</h2>
      <p className="help">Ready-made emails for things you write often. Insert one with the template button while writing. <code>{'{nome}'}</code> becomes the recipient's first name.</p>
      {(templates ?? []).map((t) =>
        editing === t.id ? null : (
          <div className="card tpl-card" key={t.id}>
            <div className="row-inline" style={{ justifyContent: 'space-between' }}>
              <div><b>{t.name}</b>{t.subject && <small className="help"> · {t.subject}</small>}</div>
              <div className="row-inline">
                <button className="btn btn-ghost btn-sm" onClick={() => start(t)}>Edit</button>
                <button className="ib" aria-label={`Delete ${t.name}`} onClick={() => { if (window.confirm(`Delete the template "${t.name}"?`)) remove.mutate(t.id); }}><Icon name="trash" size={16} /></button>
              </div>
            </div>
            <p className="tpl-preview">{t.text}</p>
          </div>
        ),
      )}
      {editing ? (
        <form className="card" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <div className="field"><label htmlFor="tpl-name">Name</label><input id="tpl-name" className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Preventivo" autoFocus /></div>
          <div className="field"><label htmlFor="tpl-subject">Subject (optional)</label><input id="tpl-subject" className="input" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></div>
          <div className="field"><label htmlFor="tpl-text">Text</label><textarea id="tpl-text" className="input" rows={8} value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} placeholder={'Ciao {nome},\n\n…'} /></div>
          <div className="row-inline">
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={!form.name.trim() || save.isPending}>Save template</button>
          </div>
        </form>
      ) : (
        <button className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => start()}><Icon name="plus" size={15} />New template</button>
      )}
    </div>
  );
}

// ---------- Signatures ----------

function SignaturesSettings() {
  const { data: accounts } = useAccounts();
  const { data: signatures, isLoading } = useSignatures();
  const [editing, setEditing] = useState<Signature | 'new' | null>(null);
  const [newFor, setNewFor] = useState<string>('');
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const remove = useMutation({
    mutationFn: (id: string) => api.signatures.remove(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['signatures'] }); toast({ text: 'Signature removed' }); },
  });
  const makeDefault = useMutation({
    mutationFn: (id: string) => api.signatures.update(id, { isDefault: true }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['signatures'] }); toast({ text: 'Default signature set' }); },
  });
  return (
    <>
      <h2>Signatures</h2>
      <p className="help">Each account can have several signatures with formatting and images. The default one is added to new emails and replies; you can switch or remove it while writing.</p>
      {(accounts ?? []).map((a) => {
        const mine = (signatures ?? []).filter((s) => s.accountId === a.id);
        return (
          <div className="settings-section" key={a.id}>
            <div className="row-inline" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="row-inline" style={{ gap: 8 }}><i className="dot" style={{ ['--c' as string]: a.color }} /><b>{a.email}</b></span>
              <button className="btn btn-ghost btn-sm" onClick={() => { setNewFor(a.id); setEditing('new'); }}><Icon name="plus" size={14} />Add signature</button>
            </div>
            {editing === 'new' && newFor === a.id && (
              <SignatureForm accountId={a.id} onDone={() => setEditing(null)} />
            )}
            {!isLoading && mine.length === 0 && editing !== 'new' && <p className="help">No signature yet for this address.</p>}
            {mine.map((s) =>
              editing !== 'new' && editing?.id === s.id ? (
                <SignatureForm key={s.id} accountId={a.id} signature={s} onDone={() => setEditing(null)} />
              ) : (
                <div className="sig-card" key={s.id}>
                  <div className="row-inline" style={{ justifyContent: 'space-between' }}>
                    <span className="row-inline" style={{ gap: 8 }}><b>{s.name}</b>{s.isDefault && <span className="sig-default">Default</span>}</span>
                    <span className="row-inline" style={{ gap: 4 }}>
                      {!s.isDefault && <button className="btn btn-quiet btn-sm" onClick={() => makeDefault.mutate(s.id)}>Make default</button>}
                      <button className="btn btn-quiet btn-sm" onClick={() => setEditing(s)}>Edit</button>
                      <button className="ib danger" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => remove.mutate(s.id)}><Icon name="trash" size={16} /></button>
                    </span>
                  </div>
                  <div className="sig-render" dangerouslySetInnerHTML={{ __html: s.html }} />
                </div>
              ),
            )}
          </div>
        );
      })}
    </>
  );
}

function SignatureForm({ accountId, signature, onDone }: { accountId: string; signature?: Signature; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const [name, setName] = useState(signature?.name ?? 'Signature');
  const [html, setHtml] = useState(signature?.html ?? '');
  const [isDefault, setIsDefault] = useState(signature?.isDefault ?? false);
  const [err, setErr] = useState('');
  const save = useMutation({
    mutationFn: () => (signature ? api.signatures.update(signature.id, { name, html, isDefault }) : api.signatures.create({ accountId, name, html, isDefault })),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['signatures'] }); toast({ text: signature ? 'Signature saved' : 'Signature added' }); onDone(); },
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <form className="card" style={{ margin: '8px 0' }} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="field">
        <label htmlFor={`sig-name-${signature?.id ?? 'new'}`}>Name</label>
        <input id={`sig-name-${signature?.id ?? 'new'}`} className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Work, Short, Italian…" />
      </div>
      <div className="field">
        <span className="label">Signature</span>
        <SignatureEditor value={html} onChange={setHtml} />
      </div>
      <label className="row-inline" style={{ gap: 8 }}>
        <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
        Use as the default for this address
      </label>
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="row-inline">
        <button type="submit" className="btn btn-primary" disabled={save.isPending}>{save.isPending ? 'Saving' : signature ? 'Save changes' : 'Add signature'}</button>
        <button type="button" className="btn btn-quiet" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}


// ---------- Google Drive ----------

function GoogleFeatures({ features, onReconnect }: { features?: { drive: boolean; calendar: boolean; contacts: boolean; tasks: boolean }; onReconnect: () => void }) {
  const toast = useUI((s) => s.toast);
  const { data: cs, refetch } = useQuery({ queryKey: ['contacts-sync'], queryFn: api.google.contactsStatus });
  const [busy, setBusy] = useState(false);
  const f = features ?? { drive: true, calendar: false, contacts: false, tasks: false };
  const missing = !f.calendar || !f.contacts || !f.tasks;
  const items: [string, boolean][] = [['Drive', f.drive], ['Calendar', f.calendar], ['Contacts', f.contacts], ['Tasks', f.tasks]];
  const sync = async () => {
    setBusy(true);
    try {
      const r = await api.google.contactsSync();
      toast({ text: `${r.count} contacts from Google`, kind: 'success' });
      void refetch();
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="g-features">
      <div className="g-feat-list">
        {items.map(([name, on]) => (
          <span key={name} className={`g-feat${on ? ' on' : ''}`}><Icon name={on ? 'check' : 'x'} size={16} />{name}</span>
        ))}
      </div>
      {missing && (
        <div className="row-inline">
          <span className="help" style={{ margin: 0 }}>Connect again to allow the missing ones.</span>
          <button className="btn btn-primary btn-sm" onClick={onReconnect}>Connect again</button>
        </div>
      )}
      {f.contacts && (
        <div className="row-inline">
          <span className="help" style={{ margin: 0 }}>{cs ? `${cs.count} contacts, updated ${new Date(cs.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. Updated daily.` : 'Contacts are read once a day.'}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => void sync()} disabled={busy}>{busy ? 'Reading…' : 'Update now'}</button>
        </div>
      )}
    </div>
  );
}

export function GoogleSettings({ back, embedded }: { back?: string; embedded?: boolean } = {}) {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const loc = useLocation();
  const { data } = useQuery({ queryKey: ['google'], queryFn: api.google.status, retry: false });
  const { data: redirect } = useQuery({ queryKey: ['google-redirect'], queryFn: api.google.redirectUri });
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [err, setErr] = useState('');
  const result = new URLSearchParams(loc.search).get('result');
  useEffect(() => {
    if (!result) return;
    qc.invalidateQueries({ queryKey: ['google'] });
    toast({ text: result === 'connected' ? 'Google connected' : result, kind: result === 'connected' ? 'success' : 'error' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
  const saveCreds = useMutation({
    mutationFn: () => api.google.credentials(clientId || data?.clientId || '', secret),
    onSuccess: () => { setSecret(''); qc.invalidateQueries({ queryKey: ['google'] }); toast({ text: 'Saved. Now connect your Google account.', kind: 'success' }); },
    onError: (e) => setErr((e as Error).message),
  });
  const connect = async () => {
    try {
      const r = await api.google.connect(back);
      window.location.href = r.url;
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const disconnect = useMutation({ mutationFn: () => api.google.disconnect(), onSuccess: () => { qc.invalidateQueries({ queryKey: ['google'] }); toast({ text: 'Google Drive disconnected' }); } });
  return (
    <>
      {!embedded && <h2>Google</h2>}
      <p className="help">One Google connection for Drive (save attachments, open them in Docs/Sheets/Slides), Calendar (answer invitations), Contacts (names and photos when writing) and Tasks. In Drive, Postino only sees the files it saves itself.</p>
      <div className="settings-section">
        {data?.connected ? (
          <div className="card">
            <div className="toggle-row" style={{ borderBottom: 0, padding: 0 }}>
              <div className="t">
                <b>Connected{data.email ? ` as ${data.email}` : ''}</b>
                <small>Attachments now show "Save to Drive" and "Open in Google Docs/Sheets/Slides".</small>
              </div>
              <button className="btn btn-ghost" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>Disconnect</button>
            </div>
            <GoogleFeatures features={data.features} onReconnect={() => void connect()} />
          </div>
        ) : data?.managed ? (
          <div className="card">
            <b>Connect your Google account</b>
            <p className="help" style={{ margin: 0 }}>Opens Google's sign-in. Postino only gets access to the files it saves, never to the rest of your Drive.</p>
            <div className="row-inline">
              <button type="button" className="btn btn-primary" onClick={() => void connect()}>Connect Google Drive</button>
            </div>
          </div>
        ) : (
          <>
            <div className="card">
              <b>1. Create a Google OAuth client (once, about 5 minutes). It is also used for "Sign in with Google" on Gmail mailboxes.</b>
              <ol className="help" style={{ margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.7 }}>
                <li>Open <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">console.cloud.google.com/apis/credentials</a> (any project; the one from your YouTube scripts is fine).</li>
                <li>Under "APIs & Services → Library" enable <b>Google Drive API</b>, <b>Google Calendar API</b>, <b>People API</b> and <b>Google Tasks API</b>.</li>
                <li>"Create credentials → OAuth client ID", type <b>Web application</b>.</li>
                <li>Under "Authorized redirect URIs" add exactly: <code style={{ userSelect: 'all' }}>{redirect?.redirectUri ?? '…'}</code></li>
                <li>On the <b>OAuth consent screen</b> (Audience), press <b>Publish app</b> so it is "In production". In "Testing", Google signs Gmail out every 7 days.</li>
                <li>When you then sign in, Google says <i>"Google hasn't verified this app"</i>: that is normal for your own private app. Click <b>Advanced → Go to Postino</b>.</li>
                <li>Copy the client ID and client secret below.</li>
              </ol>
            </div>
            <form className="card" onSubmit={(e) => { e.preventDefault(); setErr(''); saveCreds.mutate(); }}>
              <b>2. Paste the client</b>
              <div className="field"><label htmlFor="g-id">Client ID</label><input id="g-id" className="input" value={clientId || data?.clientId || ''} onChange={(e) => setClientId(e.target.value)} placeholder="1234-abcd.apps.googleusercontent.com" autoComplete="off" /></div>
              <div className="field"><label htmlFor="g-secret">Client secret</label><input id="g-secret" className="input" type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={data?.configured ? '(saved)' : 'GOCSPX-…'} autoComplete="off" /></div>
              {err && <p className="error-text" role="alert">{err}</p>}
              <div className="row-inline">
                <button type="submit" className="btn btn-ghost" disabled={saveCreds.isPending || !secret}>Save</button>
                <button type="button" className="btn btn-primary" onClick={() => void connect()} disabled={!data?.configured}>3. Connect Google account</button>
              </div>
            </form>
          </>
        )}
      </div>
    </>
  );
}

/** Settings → Claude: how to connect the Claude app, and who is connected. */
function ClaudeSettings() {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const { data } = useQuery({ queryKey: ['mcp-connections'], queryFn: api.mcp.connections });
  const url = `${window.location.origin}/mcp`;
  const list = data?.connections ?? [];
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast({ text: 'Link copied', kind: 'success' });
    } catch {
      /* the link is on screen anyway */
    }
  };
  const disconnect = async () => {
    if (!window.confirm('Disconnect Claude from Postino? You can connect it again any time.')) return;
    await api.mcp.disconnect();
    qc.invalidateQueries({ queryKey: ['mcp-connections'] });
    toast({ text: 'Claude disconnected', kind: 'success' });
  };
  return (
    <>
      <h2>Claude</h2>
      <AiSettings />
      <div className="settings-section">
        <h3 className="sec-title">Claude app connector</h3>
        <p className="help">Let Claude (claude.ai and the Claude apps, with your own subscription) read, search, tidy and group your mail, and write drafts. Claude asks you before sending anything.</p>
        <div className="card claude-steps">
          <ol>
            <li>In Claude open <b>Settings → Connectors → Add custom connector</b>.</li>
            <li>
              Name it <b>Postino</b> and paste this link:
              <div className="row-inline claude-url">
                <code>{url}</code>
                <button className="btn btn-ghost btn-sm" onClick={() => void copy()}>Copy</button>
              </div>
            </li>
            <li>Press <b>Connect</b>, then <b>Allow</b> on the Postino page that opens.</li>
          </ol>
        </div>
        <KeepConnector />
        <div className="card">
          {list.length ? (
            list.map((c, i) => (
              <Row key={i} title={c.name} hint={`Connected ${new Date(c.since).toLocaleDateString()}${c.lastUsed ? `, last used ${new Date(c.lastUsed).toLocaleString()}` : ''}`} />
            ))
          ) : (
            <Row title="Not connected" hint="Follow the steps above." />
          )}
          {list.length > 0 && (
            <div className="sheet-actions">
              <button className="btn btn-quiet" onClick={() => void disconnect()}>Disconnect Claude</button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** Claude inside Postino: the "Spam?" button and AI search, paid from the Max plan's monthly API credits. */
function AiSettings() {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const { data: st } = useQuery({ queryKey: ['aiStatus'], queryFn: api.ai.status, staleTime: 30_000 });
  const [key, setKey] = useState('');
  const [cap, setCap] = useState<string>('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (st) setCap(String(st.capUsd));
  }, [st]);
  const run = async (p: Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      const r = await p;
      qc.setQueryData(['aiStatus'], r);
      toast({ text: ok, kind: 'success' });
      return true;
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const saveKey = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(api.ai.setKey(key.trim()), 'Claude is on.')) setKey('');
  };
  return (
    <div className="settings-section">
      <h3 className="sec-title">Claude inside Postino</h3>
      <p className="help">
        The <b>Spam?</b> button in an email and <b>AI</b> search. They run on your own Claude API key: with the Max plan
        that uses the monthly API credits included in it, and nothing is charged to a card unless you add one in the Claude Console.
      </p>
      {st?.configured ? (
        <div className="card">
          <Row title="Claude is on" hint={`Spam? and AI search use ${st.model.replace('claude-', '').replace(/-(\d)-(\d)$/, ' $1.$2').replace(/^./, (c) => c.toUpperCase())}. This month: $${st.spentUsd.toFixed(2)} of your $${st.capUsd} limit, ${pluralize(st.calls, 'call')}.`} />
          <form className="ai-cap" onSubmit={(e) => { e.preventDefault(); void run(api.ai.setCap(Number(cap)), 'Limit saved.'); }}>
            <label>
              Monthly limit in Postino ($)
              <input className="input" type="number" min={0} max={100} step={1} value={cap} onChange={(e) => setCap(e.target.value)} />
            </label>
            <button className="btn btn-ghost btn-sm" disabled={busy}>Save</button>
          </form>
          <p className="help">When the limit is reached Postino stops asking Claude until next month. The Claude Console shows the exact figure.</p>
          <TriageSettingsRow />
          <div className="sheet-actions">
            <button className="btn btn-quiet" disabled={busy} onClick={() => void run(api.ai.removeKey(), 'API key removed.')}>Remove API key</button>
          </div>
        </div>
      ) : (
        <div className="card claude-steps">
          <ol>
            <li>On <b>claude.ai</b> open <b>Settings, Billing, API credits</b> and link a Claude Console organization (once).</li>
            <li>In the <b>Claude Console</b> (platform.claude.com) open <b>API keys, Create key</b> and copy it.</li>
            <li>
              Paste it here. It is checked, then stored encrypted on your server.
              <form className="ai-key" onSubmit={(e) => void saveKey(e)}>
                <input className="input" type="password" autoComplete="off" spellCheck={false} placeholder="sk-ant-..." value={key} onChange={(e) => setKey(e.target.value)} aria-label="Claude API key" />
                <button className="btn btn-primary btn-sm" disabled={busy || !key.trim()}>{busy ? 'Checking' : 'Save'}</button>
              </form>
            </li>
          </ol>
        </div>
      )}
    </div>
  );
}

/** Claude reads new mail from people: marks what is important, groups brand deals. */
function TriageSettingsRow() {
  const qc = useQueryClient();
  const toast = useUI((s) => s.toast);
  const { data: t } = useQuery({ queryKey: ['aiTriage'], queryFn: api.ai.triage, staleTime: 30_000 });
  if (!t) return null;
  const save = async (patch: Partial<Pick<TriageSettings, 'enabled' | 'model'>>) => {
    try {
      qc.setQueryData(['aiTriage'], await api.ai.setTriage(patch));
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    }
  };
  return (
    <>
      <Row title="Mark important mail" hint={`Claude reads new emails from people (not groups, newsletters or notifications), marks the ones that need you, and puts brand deals in their own group. ${t.today ?? 0} checked today, at most ${t.dailyLimit ?? 150}.`}>
        <Switch on={t.enabled} label="Mark important mail" onChange={(v) => void save({ enabled: v })} />
      </Row>
      {t.enabled && (
        <Row title="Model" hint="Haiku costs about $0.0003 an email, Sonnet $0.006, Opus $0.012.">
          <select className="input" value={t.model} onChange={(e) => void save({ model: e.target.value as TriageSettings['model'] })} style={{ width: 'auto' }}>
            <option value="claude-haiku-5-5">Haiku (cheapest)</option>
            <option value="claude-sonnet-5-5">Sonnet</option>
            <option value="claude-opus-5-5">Opus (best)</option>
          </select>
        </Row>
      )}
    </>
  );
}

/** Google Keep connector (keep-mcp on the same server): one Google sign-in, then the URL for claude.ai. */
function KeepConnector() {
  const toast = useUI((s) => s.toast);
  const qc = useQueryClient();
  const [cookie, setCookie] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const { data: st } = useQuery({
    queryKey: ['ops-keep'],
    queryFn: api.ops.keep,
    refetchInterval: (q) => (['submitted', 'exchanging'].includes(q.state.data?.stage ?? '') ? 2000 : 30_000),
  });
  const send = async () => {
    setBusy(true);
    try {
      await api.ops.keepCookie(cookie.trim());
      setCookie('');
      qc.invalidateQueries({ queryKey: ['ops-keep'] });
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const show = async () => {
    try {
      setUrl((await api.ops.keepUrl()).url);
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast({ text: 'Link copied', kind: 'success' });
    } catch {
      /* it is on screen */
    }
  };
  const done = async () => {
    await api.ops.forgetKeepUrl();
    setUrl('');
    qc.invalidateQueries({ queryKey: ['ops-keep'] });
  };
  const stage = st?.stage;
  return (
    <div className="card claude-steps">
      <h3 className="keep-title">Google Keep</h3>
      {!st?.installed ? (
        <p className="help">Being installed on your server. This takes a few minutes; you will get an email with the report.</p>
      ) : stage === 'connected' ? (
        st.urlReady || url ? (
          <>
            <p className="help">Keep is connected. Add it to Claude: <b>Settings → Connectors → Add custom connector</b>, name <b>Google Keep</b>, and paste this link. It is the password of the connector: paste it only there.</p>
            {url ? (
              <div className="row-inline claude-url">
                <code>{url}</code>
                <button className="btn btn-ghost btn-sm" onClick={() => void copy()}>Copy</button>
              </div>
            ) : (
              <button className="btn btn-primary btn-sm" onClick={() => void show()}>Show the link</button>
            )}
            <div className="sheet-actions">
              <button className="btn btn-quiet btn-sm" onClick={() => void done()}>Added it, remove the link from the server</button>
            </div>
          </>
        ) : (
          <p className="help">Keep is connected and the link has been removed from the server, as it should. If you need it again, sign in again below.</p>
        )
      ) : stage === 'submitted' || stage === 'exchanging' ? (
        <p className="help">Connecting to Google Keep…</p>
      ) : (
        <>
          {stage === 'error' && <p className="help keep-error">{st.detail}</p>}
          <p className="help">One sign-in, on a computer (it needs the browser&apos;s developer tools):</p>
          <ol>
            <li>Open a <b>private window</b> and go to <code>accounts.google.com/EmbeddedSetup</code>. Sign in as <b>{st.email || 'your Gmail address'}</b>. At the end it keeps spinning: that is normal.</li>
            <li>Press <b>F12</b> (Mac: ⌥⌘I) → <b>Application</b> → <b>Cookies</b> → <b>accounts.google.com</b>. Copy the value of <b>oauth_token</b> (it starts with <code>oauth2_4/</code>).</li>
            <li>Paste it here right away (it expires in a few minutes):</li>
          </ol>
          <form className="row-inline claude-url" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <input className="input" type="password" autoComplete="off" value={cookie} onChange={(e) => setCookie(e.target.value)} placeholder="oauth2_4/…" aria-label="oauth_token value" />
            <button className="btn btn-primary btn-sm" disabled={busy || !cookie.trim()}>Connect Keep</button>
          </form>
          <small className="help">The code is used once on your server to create Keep&apos;s key, then deleted. It never leaves your server.</small>
        </>
      )}
    </div>
  );
}

/** Settings > WhatsApp: link it as a "linked device" (off until the owner does it). */
function WhatsAppSettings() {
  const toast = useUI((s) => s.toast);
  const [phone, setPhone] = useState('');
  const [mode, setMode] = useState<'qr' | 'phone' | null>(null);
  const [busy, setBusy] = useState(false);
  const { data: st, refetch } = useQuery({
    queryKey: ['whatsapp'],
    queryFn: api.whatsapp.status,
    refetchInterval: (q) => (['qr', 'connecting'].includes(q.state.data?.state ?? '') ? 2000 : 15_000),
  });
  const link = async (withPhone: boolean) => {
    setBusy(true);
    try {
      await api.whatsapp.link(withPhone ? phone : undefined);
      setMode(withPhone ? 'phone' : 'qr');
      void refetch();
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const unlink = async (forget: boolean) => {
    if (!window.confirm(forget ? 'Unlink WhatsApp and delete the messages stored on your server?' : 'Unlink WhatsApp? The stored messages stay, Claude can still read them.')) return;
    await api.whatsapp.unlink(forget);
    setMode(null);
    void refetch();
  };
  const state = st?.state ?? 'off';
  return (
    <>
      <h2>WhatsApp</h2>
      <div className="settings-section">
        <p className="help">Link your WhatsApp to Postino like WhatsApp Web, so Claude can read and search your chats and send messages you approve one by one.</p>
        {state === 'open' ? (
          <div className="card">
            <Row title={`Linked${st?.me ? ` as +${st.me.split('@')[0]}` : ''}`} hint={`${st?.chats ?? 0} chats, ${st?.messages ?? 0} messages kept on your server (text only).`} />
            <div className="sheet-actions">
              <button className="btn btn-quiet btn-sm" onClick={() => void unlink(false)}>Unlink</button>
              <button className="btn btn-quiet btn-sm" onClick={() => void unlink(true)}>Unlink and delete messages</button>
            </div>
          </div>
        ) : state === 'qr' ? (
          <div className="card claude-steps wa-link">
            {mode === 'phone' ? (
              <>
                <p className="help">On your phone: <b>WhatsApp → Settings → Linked devices → Link a device → Link with phone number instead</b>, then type this code:</p>
                <div className="wa-code">{st?.code ? st.code.replace(/(.{4})(?=.)/g, '$1-') : 'Getting the code…'}</div>
              </>
            ) : (
              <>
                <p className="help">On your phone: <b>WhatsApp → Settings → Linked devices → Link a device</b>, and scan this code.</p>
                {st?.qr ? <img className="wa-qr" src={st.qr} alt="WhatsApp link QR code" width={280} height={280} /> : <p className="help">Preparing the code…</p>}
              </>
            )}
          </div>
        ) : state === 'connecting' ? (
          <div className="card"><Row title="Connecting to WhatsApp…" /></div>
        ) : (
          <div className="card claude-steps">
            {state === 'logged_out' && <p className="help keep-error">WhatsApp was unlinked from the phone. Link it again to keep it updated.</p>}
            <p className="help">
              <b>Before you link:</b> WhatsApp has no official way to connect a personal account, so this uses the same method as WhatsApp Web through an unofficial library. It works well, but WhatsApp could, rarely, limit or ban numbers it thinks are automated. Postino only reads, and sends only what you approve, which keeps the risk low but not zero.
            </p>
            <p className="help">Only the text of your messages is kept, on your own server (photos show as [photo]; voice notes as [voice message], or as text if you turn on transcription below). Unlink any time here or from the phone.</p>
            <div className="sheet-actions wa-actions">
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void link(false)}>Link with QR code</button>
            </div>
            <p className="help">On this same phone? Link with your number instead:</p>
            <form className="row-inline claude-url" onSubmit={(e) => { e.preventDefault(); void link(true); }}>
              <input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="39 333 123 4567" aria-label="Your WhatsApp number with country code" />
              <button className="btn btn-ghost btn-sm" disabled={busy || phone.replace(/[^0-9]/g, '').length < 8}>Get a code</button>
            </form>
          </div>
        )}
        <VoiceNotesCard />
      </div>
    </>
  );
}

/** Voice notes to text: optional, needs a free Groq key; new voice notes become "[voice message] <text>". */
function VoiceNotesCard() {
  const toast = useUI((s) => s.toast);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const { data: tr, refetch } = useQuery({ queryKey: ['whatsapp-transcription'], queryFn: api.whatsapp.transcription, refetchInterval: 30_000 });
  const save = async (value: string) => {
    setBusy(true);
    try {
      await api.whatsapp.setTranscriptionKey(value);
      setKey('');
      toast({ text: value ? 'Voice notes will be transcribed from now on.' : 'Transcription turned off.', kind: 'success' });
      void refetch();
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card claude-steps">
      <Row
        title="Voice notes to text"
        hint={tr?.enabled ? `On${tr.source === 'env' ? ' (key from the server environment)' : ''}: ${tr.done} transcribed, ${tr.failed} failed${tr.lastError ? ` (last error: ${tr.lastError})` : ''}.` : 'Off. New voice notes stay "[voice message]".'}
      />
      <p className="help">
        Paste a Groq API key (free at console.groq.com &gt; API Keys) and every new voice note is turned into text with Whisper, so Claude can read and search it. The audio is sent to Groq and not kept. Old voice notes are not transcribed.
      </p>
      <form className="row-inline claude-url" onSubmit={(e) => { e.preventDefault(); void save(key.trim()); }}>
        <input className="input" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="gsk_…" aria-label="Groq API key" />
        <button className="btn btn-primary btn-sm" disabled={busy || !key.trim()}>Save</button>
        {tr?.source === 'settings' && <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => void save('')}>Turn off</button>}
      </form>
    </div>
  );
}

/** Settings > Calls: phone call log for Claude (history from a file, new calls from MacroDroid). */
function CallsSettings() {
  const toast = useUI((s) => s.toast);
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { data: setup } = useQuery({ queryKey: ['calls-setup'], queryFn: api.calls.setup, refetchInterval: 15_000 });
  const { data: recent } = useQuery({ queryKey: ['calls'], queryFn: () => api.calls.list(), refetchInterval: 15_000 });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['calls'] });
    qc.invalidateQueries({ queryKey: ['calls-setup'] });
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const r = await api.calls.import(file);
      toast({ text: `${r.added} ${r.kind === 'sms' ? 'texts' : 'calls'} added${r.skipped ? `, ${r.skipped} already there or unreadable` : ''}`, kind: 'success' });
      refresh();
    } catch (e) {
      toast({ text: (e as Error).message, kind: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ text: 'Copied', kind: 'success' });
    } catch {
      /* on screen */
    }
  };
  const url = setup?.hookUrl ?? '';
  const lines = [
    { label: 'Incoming call ended', type: 'in', extra: '&number=[call_number]&name=[call_name]' },
    { label: 'Outgoing call ended', type: 'out', extra: '&number=[call_number]&name=[call_name]' },
    { label: 'Missed call', type: 'missed', extra: '&number=[call_number]&name=[call_name]' },
    { label: 'SMS received', type: 'sms_in', extra: '&number=[sms_number]&name=[sms_name]&text=[sms_message]' },
    { label: 'SMS sent', type: 'sms_out', extra: '&number=[sms_number]&name=[sms_name]&text=[sms_message]' },
  ];
  return (
    <>
      <h2>Calls and texts</h2>
      <div className="settings-section">
        <p className="help">Your phone&apos;s call log (who, when, which way, how long; never what was said) and text messages, so Claude can answer things like “when did I last call Marco?”. {setup ? `${setup.count} calls and ${setup.sms?.count ?? 0} texts stored.` : ''}</p>
        <div className="card claude-steps">
          <h3 className="keep-title">1. Past calls and texts, from a file</h3>
          <ol>
            <li>On the phone install <b>SMS Backup &amp; Restore</b> (Play Store, free).</li>
            <li>Open it → <b>Back up</b> → keep <b>Phone calls</b> and <b>Messages</b> → save the backup to your phone or Google Drive.</li>
            <li>Upload the <code>calls-….xml</code> file here, then the <code>sms-….xml</code> file (from the phone, or from a computer):</li>
          </ol>
          <label className="btn btn-primary btn-sm calls-upload">
            {busy ? 'Importing…' : 'Choose a backup file'}
            <input type="file" accept=".xml,text/xml,application/xml" hidden onChange={(e) => void upload(e.target.files?.[0])} disabled={busy} />
          </label>
          <small className="help">You can upload a newer backup any time: calls and texts already here are skipped.</small>
        </div>
        <div className="card claude-steps">
          <h3 className="keep-title">2. New calls and texts, automatically</h3>
          <p className="help">Install <b>MacroDroid</b> (Play Store, free) and make 5 macros. In each: <b>Trigger</b> as below, <b>Action → Connectivity → HTTP Request</b>, method GET, and this URL. The words in square brackets are MacroDroid&apos;s “magic text” (number, contact name, SMS text): if your version names them differently, pick them from the <b>[…]</b> button. For the SMS macros turn on <b>URL encode</b> if it is offered.</p>
          {lines.map((l) => {
            const full = `${url}?type=${l.type}${l.extra}`;
            return (
              <div key={l.type} className="calls-macro">
                <b>{l.label}</b>
                <div className="row-inline claude-url">
                  <code>{full}</code>
                  <button className="btn btn-ghost btn-sm" onClick={() => void copy(full)} disabled={!url}>Copy</button>
                </div>
              </div>
            );
          })}
          <small className="help">This link is a password for adding calls: keep it in MacroDroid only. <button className="linkish" onClick={() => void api.calls.newLink().then(refresh)}>Make a new link</button> if it leaks (then update the macros).</small>
          {setup?.lastHook && (
            <p className="help">Last call received from the phone: {new Date(setup.lastHook.at).toLocaleString()} with {Object.entries(setup.lastHook.fields).filter(([k]) => k !== 'name').map(([k, v]) => `${k}=${v}`).join(', ')}{Object.values(setup.lastHook.fields).some((v) => /[[\]%]/.test(v)) ? '. Some fields were not filled in: check the magic text in the macro.' : '.'}</p>
          )}
        </div>
        <div className="card">
          {(recent?.calls ?? []).length ? (
            (recent?.calls ?? []).slice(0, 15).map((c, i) => (
              <Row key={i} title={`${c.type === 'incoming' ? '↙' : c.type === 'outgoing' ? '↗' : '✕'} ${c.name || c.number}`} hint={`${new Date(c.at).toLocaleString()} · ${c.type}${c.duration !== '0:00' ? ` · ${c.duration}` : ''}`} />
            ))
          ) : (
            <Row title="No calls yet" hint="Import the file or set up the macros above." />
          )}
          {(setup?.count ?? 0) > 0 && (
            <div className="sheet-actions">
              <button className="btn btn-quiet btn-sm" onClick={() => { if (window.confirm('Delete every stored call?')) void api.calls.clear().then(refresh); }}>Delete all calls</button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
