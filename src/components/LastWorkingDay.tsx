'use client';

// "Leaving the company" block on the Employees page. The owner enters ONE date, the last working day.
// The database does the rest: sign-in stops after that day, and the person moves to Past staff by
// itself once the payroll of their final month is locked (public.set_last_working_day + apply_leavers).
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { useToast } from '@/components/Toast';

export type LeaverRow = {
  email: string; end_date: string; archived: boolean; locked: boolean;
  pay_year: number | null; pay_month: number | null; pay_status: string | null; needs_pay: boolean | null;
};

export type LeaverSaved = {
  employment_end_date: string | null; employment_end_reason: string | null; start_date: string | null;
  archived_at: string | null; login_locked_at: string | null; payroll_refreshed: string[];
};

type Preview = {
  refuse: string | null; name: string; today: string;
  pay_year: number | null; pay_month: number | null; pay_status: string | null; needs_pay: boolean;
  clocked_in_after: string | null; open_requests: number; lost_items: number;
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Today in Malaysia, as YYYY-MM-DD. */
export const todayKL = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
export const dmy = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');
const asDate = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
const longDay = (iso: string) => `${asDate(iso).toLocaleDateString('en-GB', { weekday: 'long' })}, ${dmy(iso)}`;
const daysBetween = (a: string, b: string) => Math.round((asDate(b).getTime() - asDate(a).getTime()) / 86400e3);
const monthName = (y: number | null, m: number | null) => (y && m ? `${MONTHS[m - 1]} ${y}` : 'their final month');

/** Short status for the staff list, or null if the person isn't leaving. */
export function leaverBadge(r: LeaverRow | undefined): { text: string; tone: 'warn' | 'muted' } | null {
  if (!r) return null;
  if (r.archived) return { text: `Left ${dmy(r.end_date)}`, tone: 'muted' };
  if (r.end_date >= todayKL() && !r.locked) return { text: `Last day ${dmy(r.end_date)}`, tone: 'warn' };
  const waiting = r.needs_pay && r.pay_status !== 'LOCKED' ? `, waiting for ${monthName(r.pay_year, r.pay_month)} payroll` : '';
  return { text: `Left ${dmy(r.end_date)}${waiting}`, tone: 'muted' };
}

type Props = {
  email: string; name: string;
  endDate: string | null; reason: string | null; archived: boolean; lockedOut: boolean;
  board: LeaverRow | undefined;
  onSaved: (r: LeaverSaved) => void;
  onDirty?: (dirty: boolean) => void;   // a date was typed here but not saved yet
};

export default function LastWorkingDay({ email, name, endDate, reason, archived, lockedOut, board, onSaved, onDirty }: Props) {
  const toast = useToast();
  const [date, setDate] = useState(endDate ?? '');
  const [why, setWhy] = useState(reason ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);          // "save" confirm box
  const [todayChoice, setTodayChoice] = useState<'end' | 'now' | null>(null);
  const [removing, setRemoving] = useState(false);                        // "remove / bring back" box
  const [backChoice, setBackChoice] = useState<'mistake' | 'rehire' | null>(null);
  const [newStart, setNewStart] = useState('');

  useEffect(() => { setDate(endDate ?? ''); setWhy(reason ?? ''); setErr(null); }, [email, endDate, reason]);

  const today = todayKL();
  const gone = archived || lockedOut || (!!endDate && endDate < today);
  const dirty = date !== (endDate ?? '') || why.trim() !== (reason ?? '').trim();
  // On the last day itself the button stays live, so the owner can still choose "Now".
  const changed = !!date && (dirty || (date === today && !lockedOut));
  useEffect(() => { onDirty?.(!archived && dirty); }, [dirty, archived]); // eslint-disable-line react-hooks/exhaustive-deps

  const askSave = async () => {
    setErr(null); setBusy(true); setTodayChoice(null);
    const { data, error } = await supabase.rpc('leaver_preview', { p_email: email, p_date: date });
    setBusy(false);
    if (error) { setErr(error.message); return; }
    const p = data as Preview;
    if (p.refuse) { setErr(p.refuse); return; }
    setPreview(p);
  };

  const save = async (args: { p_date: string | null; p_lock_now?: boolean; p_new_start?: string | null }) => {
    setErr(null); setBusy(true);
    const { data, error } = await supabase.rpc('set_last_working_day', {
      p_email: email, p_date: args.p_date, p_reason: args.p_date ? why.trim() || null : null,
      p_lock_now: !!args.p_lock_now, p_new_start: args.p_new_start ?? null,
    });
    setBusy(false);
    setPreview(null); setRemoving(false); setBackChoice(null); setNewStart('');
    if (error) { setErr(error.message); toast.error(`Couldn't save: ${error.message}`); return; }
    const r = data as LeaverSaved;
    const refreshed = r.payroll_refreshed?.length ? ` ${r.payroll_refreshed.join(' and ')} payroll was updated.` : '';
    toast.success(`Last working day updated.${refreshed}`);
    onSaved(r);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* where things stand now */}
      {archived ? (
        <p className="text-sm text-ink-2">Past staff{endDate ? `. Last day was ${longDay(endDate)}` : ''}. They can&apos;t sign in.</p>
      ) : endDate && gone ? (
        <p className="text-sm text-ink-2">
          Left on {longDay(endDate)}. They can&apos;t sign in.{' '}
          {board?.needs_pay && board.pay_status !== 'LOCKED'
            ? `They move to Past staff after you lock ${monthName(board.pay_year, board.pay_month)} payroll.`
            : 'They will move to Past staff automatically.'}
        </p>
      ) : endDate ? (
        <p className="text-sm text-ink-2">Last day is {longDay(endDate)}. They can sign in until the end of that day.</p>
      ) : lockedOut ? (
        <p className="text-sm text-ink-2">They can&apos;t sign in. Press Bring back to let them in.</p>
      ) : (
        <p className="text-sm text-ink-2">If they&apos;re leaving, enter their last working day. They can sign in until the end of that day, then the system locks them out.</p>
      )}

      {!archived && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs text-ink-2">Last working day
            <input type="date" className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1 text-sm text-ink" value={date} onChange={(e) => { setDate(e.target.value); setErr(null); }} />
          </label>
          <label className="block text-xs text-ink-2">Reason (optional)
            <input className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1 text-sm text-ink" value={why} onChange={(e) => setWhy(e.target.value)} />
          </label>
        </div>
      )}

      {err && <div className="rounded-lg border border-rose-200 bg-bad-soft px-3 py-2 text-sm text-bad">{err}</div>}

      <div className="flex flex-wrap gap-2">
        {!archived && (
          <button type="button" onClick={askSave} disabled={busy || !changed} className="rounded-lg bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40">
            {busy && !removing ? 'Checking…' : 'Save last day'}
          </button>
        )}
        {(endDate || archived || lockedOut) && (
          <button type="button" onClick={() => { setErr(null); setBackChoice(gone ? null : 'mistake'); setRemoving(true); }} disabled={busy} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5">
            {gone ? 'Bring back' : 'Remove last day'}
          </button>
        )}
      </div>

      {/* ---- confirm: save the date ---- */}
      {preview && (
        <Box onClose={() => !busy && setPreview(null)}>
          <div className="text-base font-semibold text-ink">{preview.name}</div>
          <div className="mt-1 text-sm text-ink">Last working day: <b>{longDay(date)}</b></div>

          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink-2">
            {date > preview.today && <li>They can sign in as normal until the end of that day.</li>}
            {date < preview.today && <li><b className="text-bad">They will be locked out now.</b></li>}
            {preview.needs_pay && preview.pay_status === 'LOCKED' && <li>They move to Past staff {date < preview.today ? 'now' : 'after that day'}.</li>}
            {preview.needs_pay && preview.pay_status !== 'LOCKED' && <li>They move to Past staff after you lock {monthName(preview.pay_year, preview.pay_month)} payroll.</li>}
            {!preview.needs_pay && <li>They move to Past staff after that day.</li>}
          </ul>

          {date === preview.today && (
            <div className="mt-3 space-y-2 rounded-lg border border-line p-3 text-sm text-ink">
              <div className="font-medium">When should they be locked out?</div>
              <label className="flex items-center gap-2"><input type="radio" name="lwd-today" checked={todayChoice === 'end'} onChange={() => setTodayChoice('end')} /> At the end of today</label>
              <label className="flex items-center gap-2"><input type="radio" name="lwd-today" checked={todayChoice === 'now'} onChange={() => setTodayChoice('now')} /> Now, they&apos;ve already gone</label>
            </div>
          )}

          {(preview.clocked_in_after || preview.open_requests > 0 || preview.lost_items > 0 || daysBetween(date, preview.today) > 30
            || (preview.needs_pay && preview.pay_status === 'LOCKED')) && (
            <ul className="mt-3 list-disc space-y-1 rounded-lg border border-amber-200 bg-warn-soft py-2 pl-7 pr-3 text-sm text-warn">
              {daysBetween(date, preview.today) > 30 && <li>That date is {daysBetween(date, preview.today)} days ago. Is it right?</li>}
              {preview.clocked_in_after && <li>They clocked in after that date (on {dmy(preview.clocked_in_after)}).</li>}
              {preview.needs_pay && preview.pay_status === 'LOCKED' && <li>{monthName(preview.pay_year, preview.pay_month)} payroll is already locked, so their pay for it won&apos;t change.</li>}
              {preview.lost_items > 0 && <li>This also deletes {preview.lost_items} pay item{preview.lost_items === 1 ? '' : 's'}, such as an advance, from later payroll. They won&apos;t come back.</li>}
              {preview.open_requests > 0 && <li>They have {preview.open_requests} unfinished request{preview.open_requests === 1 ? '' : 's'}, such as leave or MC proof. Check these on the Requests page.</li>}
            </ul>
          )}

          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2" onClick={() => setPreview(null)} disabled={busy}>Cancel</button>
            <button
              type="button"
              className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
              disabled={busy || (date === preview.today && !todayChoice)}
              onClick={() => save({ p_date: date, p_lock_now: date === preview.today && todayChoice === 'now' })}
            >
              {busy ? 'Saving…' : 'Yes, save'}
            </button>
          </div>
        </Box>
      )}

      {/* ---- confirm: remove the date / bring back ---- */}
      {removing && (
        <Box onClose={() => !busy && setRemoving(false)}>
          <div className="text-base font-semibold text-ink">{name}</div>
          {!gone ? (
            <p className="mt-1 text-sm text-ink-2">Remove the last working day? They stay as normal staff.</p>
          ) : (
            <div className="mt-2 space-y-2 text-sm text-ink">
              <p className="text-ink-2">They&apos;ll be able to sign in again.</p>
              <label className="flex items-start gap-2"><input type="radio" name="lwd-back" className="mt-1" checked={backChoice === 'mistake'} onChange={() => setBackChoice('mistake')} /> <span>It was a mistake, they never left<span className="block text-xs text-ink-3">Days they didn&apos;t come in will count as absent.</span></span></label>
              <label className="flex items-start gap-2"><input type="radio" name="lwd-back" className="mt-1" checked={backChoice === 'rehire'} onChange={() => setBackChoice('rehire')} /> <span>They&apos;re being hired again<span className="block text-xs text-ink-3">They&apos;re paid from the new start date.</span></span></label>
              {backChoice === 'rehire' && (
                <>
                  <label className="block text-xs text-ink-2">New start date
                    <input type="date" className="mt-1 w-full rounded-lg border border-line bg-card px-2 py-1 text-sm text-ink" value={newStart} onChange={(e) => setNewStart(e.target.value)} />
                  </label>
                  {newStart && newStart < today && <p className="text-xs text-warn">Days since then with no clock-in will count as absent. Fix them in Attendance.</p>}
                </>
              )}
            </div>
          )}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2" onClick={() => setRemoving(false)} disabled={busy}>Cancel</button>
            <button
              type="button"
              className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-40"
              disabled={busy || !backChoice || (backChoice === 'rehire' && !newStart)}
              onClick={() => save({ p_date: null, p_new_start: backChoice === 'rehire' ? newStart : null })}
            >
              {busy ? 'Saving…' : gone ? 'Yes, bring back' : 'Yes, remove'}
            </button>
          </div>
        </Box>
      )}
    </div>
  );
}

function Box({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-card bg-card p-5 shadow-xl">{children}</div>
    </div>
  );
}
