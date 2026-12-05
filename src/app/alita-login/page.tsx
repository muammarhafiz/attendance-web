'use client';
// Owner-only: renew Alita's Claude login from the phone (no PC needed).
// Flow: Renew -> Alita's NAS opens her sign-in screen and sends back a claude.ai link -> owner opens it,
// approves, copies the code -> pastes it here -> the NAS types it into Alita's sign-in box.
// Backed by the alita_login_* RPCs (owner-only) and the NAS login-relay.py (polls alita_relay_poll).
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { useVisibleInterval } from '@/lib/useVisibleInterval';

type Status = 'requested' | 'starting' | 'url_ready' | 'code_submitted' | 'done' | 'failed' | 'cancelled' | 'expired';
type Session = { id: number; status: Status; url: string | null; note: string | null; created_at: string; updated_at: string };
type Overview = {
  login_ok: boolean | null;
  reason: string | null;
  ends_first: string | null;
  ends_last: string | null;
  state_at: string | null;
  relay_alive: boolean;
  relay_seen_at: string | null;
  session: Session | null;
};

const ACTIVE: Status[] = ['requested', 'starting', 'url_ready', 'code_submitted'];
// Only ever show a real Claude sign-in link (same rule as the database).
const SAFE_URL = /^https:\/\/claude\.(ai|com)\/(?:[A-Za-z0-9_-]+\/)*oauth\/authorize\?[A-Za-z0-9_.~%=&-]{1,2000}$/;
const CODE_OK = /^[A-Za-z0-9_-]{10,500}#[A-Za-z0-9_-]{8,200}$/;

const fmtDate = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${Number(d)}/${Number(m)}/${y}`;
};
const daysUntil = (iso: string) => {
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  return Math.round((Date.parse(iso) - Date.parse(today)) / 86400e3);
};
const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};
const errText = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : 'Something went wrong.');

export default function AlitaLoginPage() {
  // null = checking, 'no-session' = not signed in to the app, 'no' = not the owner, 'yes' = owner
  const [allowed, setAllowed] = useState<null | 'no-session' | 'no' | 'yes'>(null);
  const [ov, setOv] = useState<Overview | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const seq = useRef(0); // bumps on every button action, so a slower poll reply can't overwrite a newer result

  const load = useCallback(async () => {
    const mine = seq.current;
    const { data, error } = await supabase.rpc('alita_login_overview');
    if (mine !== seq.current) return;
    if (error) {
      if (/not allowed/i.test(error.message)) setAllowed('no');
      else setLoadErr('Could not load (check your connection). Retrying…');
      return;
    }
    setLoadErr(null);
    setAllowed('yes');
    setOv(data as Overview);
  }, []);

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.getSession();
      if (!data.session) { setAllowed('no-session'); return; }
      await load();
    })();
  }, [load]);

  const s = ov?.session ?? null;
  const active = !!s && ACTIVE.includes(s.status);
  const justChanged = !!s && Date.now() - Date.parse(s.updated_at) < 60e3;
  // fast while a renewal is running (and for a minute after, so the status catches up); retry while not loaded yet
  useVisibleInterval(load, active || justChanged || (allowed === null && !!loadErr) ? 3000 : 20000, allowed === 'yes' || (allowed === null && !!loadErr));

  const call = async (fn: string, args?: Record<string, unknown>) => {
    seq.current += 1;
    const mine = seq.current;
    setBusy(true);
    setMsg(null);
    const { data, error } = await supabase.rpc(fn, args);
    setBusy(false);
    if (mine !== seq.current) return false;
    if (error) { setMsg(errText(error)); return false; }
    setOv(data as Overview);
    return true;
  };

  const renew = () => { setCode(''); void call('alita_login_start'); };
  const cancel = () => { if (s) void call('alita_login_cancel', { p_id: s.id }); };
  const submit = async () => {
    const c = code.replace(/\s+/g, '');
    if (!CODE_OK.test(c)) { setMsg('That does not look like the sign-in code. Copy the whole code (it has a # in the middle).'); return; }
    if (s && await call('alita_login_submit', { p_id: s.id, p_code: c })) setCode('');
  };

  if (allowed === null) return <div className="mx-auto max-w-2xl px-4 py-6 text-sm text-ink-3">{loadErr || 'Checking…'}</div>;
  if (allowed === 'no-session') return <div className="mx-auto max-w-2xl px-4 py-6 text-sm text-ink-3">Please sign in to the app first, then open this page again.</div>;
  if (allowed === 'no') return <div className="mx-auto max-w-2xl px-4 py-6 text-sm text-ink-3">Only the owner can use this page.</div>;

  const left = ov?.ends_first ? daysUntil(ov.ends_first) : null;
  const endsText = ov?.ends_first
    ? (ov.ends_last && ov.ends_last !== ov.ends_first ? `between ${fmtDate(ov.ends_first)} and ${fmtDate(ov.ends_last)}` : fmtDate(ov.ends_first))
    : null;
  const recent = s && !active && Date.now() - Date.parse(s.updated_at) < 3600e3;
  const safeUrl = s?.status === 'url_ready' && s.url && SAFE_URL.test(s.url) ? s.url : null;

  return (
    <div className="mx-auto max-w-2xl px-4 py-6 space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight text-ink">Alita&apos;s login</h1>

      {/* Where she stands */}
      <div className="rounded-card bg-card shadow-card p-4">
        {ov?.login_ok === true && (
          <>
            <p className="text-base font-semibold text-good">✓ Alita is signed in</p>
            {endsText && (
              <p className={`mt-1 text-sm ${left !== null && left <= 7 ? 'text-warn' : 'text-ink-2'}`}>
                Her login ends {endsText}{left !== null && left >= 0 ? ` (${left} day${left === 1 ? '' : 's'} left)` : ''}. Renew any time before then.
              </p>
            )}
          </>
        )}
        {ov?.login_ok === false && (
          <>
            <p className="text-base font-semibold text-bad">Alita is signed out</p>
            <p className="mt-1 text-sm text-ink-2">She can&apos;t answer you or run her jobs until you renew her login below.</p>
          </>
        )}
        {(ov?.login_ok === null || ov?.login_ok === undefined) && <p className="text-sm text-ink-3">Waiting for Alita&apos;s computer to report in…</p>}
        {ov && !ov.relay_alive && (
          <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
            Alita&apos;s computer last checked in {ago(ov.relay_seen_at)}. Renewing only works while it is online.
          </p>
        )}
      </div>

      {/* Renew */}
      <div className="rounded-card bg-card shadow-card p-4 space-y-3">
        {!active && (
          <>
            {recent && s?.status === 'done' && <p className="rounded-lg bg-good-soft px-3 py-2 text-sm text-good">{s.note || 'Done.'}</p>}
            {recent && (s?.status === 'failed' || s?.status === 'expired') && <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{s.note || 'That did not work.'}</p>}
            <p className="text-sm text-ink-2">Takes about a minute: open a link, tap Authorize, paste a code back here.</p>
            <button onClick={renew} disabled={busy} className="rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
              Renew Alita&apos;s login
            </button>
          </>
        )}

        {s && (s.status === 'requested' || s.status === 'starting') && (
          <>
            <p className="text-sm font-semibold text-ink">Getting a sign-in link from Alita…</p>
            <p className="text-sm text-ink-2">{s.note}</p>
          </>
        )}

        {s && s.status === 'url_ready' && (
          <>
            <div>
              <p className="text-sm font-semibold text-ink">Step 1 · Open the sign-in page</p>
              <p className="mt-0.5 text-sm text-ink-2">Sign in if it asks, tap <b>Authorize</b>, then copy the code it shows.</p>
              {safeUrl ? (
                <a href={safeUrl} target="_blank" rel="noopener noreferrer"
                   className="mt-2 inline-block rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90">
                  Open sign-in page
                </a>
              ) : (
                <p className="mt-2 text-sm text-bad">The sign-in link looks wrong, so it is hidden. Tap Cancel and try again.</p>
              )}
            </div>
            <div>
              <p className="text-sm font-semibold text-ink">Step 2 · Paste the code here</p>
              <div className="mt-2 flex gap-2">
                <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste the code"
                       autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                       className="min-w-0 flex-1 rounded-lg border border-line px-2 py-1 text-sm" />
                <button onClick={() => void submit()} disabled={busy || !code.trim()}
                        className="rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
                  Send
                </button>
              </div>
            </div>
          </>
        )}

        {s && s.status === 'code_submitted' && (
          <>
            <p className="text-sm font-semibold text-ink">Signing Alita in…</p>
            <p className="text-sm text-ink-2">{s.note}</p>
          </>
        )}

        {active && s?.status !== 'code_submitted' && (
          <button onClick={cancel} disabled={busy} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">
            Cancel
          </button>
        )}
        {msg && <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{msg}</p>}
        {loadErr && <p className="text-sm text-ink-3">{loadErr}</p>}
      </div>
    </div>
  );
}
