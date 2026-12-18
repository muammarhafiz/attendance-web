'use client';

// Unified request inbox — off-day, half-day, MC, advance and emergency absences in one list.
// Replaces the five separate approver pages (/leave, /halfday-req, /mc, /advance, /emergency),
// which now redirect here. Off-day/half-day/MC/advance are approve-or-reject requests; emergency
// is a classify-and-record flow (the absence already happened — pick what it counts as).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { openSignedFile } from '@/lib/openSignedFile';
import { useToast } from '@/components/Toast';

type Kind = 'offday' | 'halfday' | 'mc' | 'advance' | 'emergency';

type Req = {
  kind: Kind;
  id: string;
  staff_email: string;
  status: string;                   // pending/approved/rejected — or new/handled for emergency
  ts: string;                       // sort key (created_at / requested_at)
  review_note: string | null;
  reason: string | null;
  informed_supervisor: string | null;
  date_from: string | null;
  date_to: string | null;
  half: string | null;
  file_path: string | null;
  amount: number | null;
  credit_by: string | null;
  proof_deadline: string | null;
  record_as: string | null;         // emergency + needs proof: what the day becomes once the proof is approved
};

// Raw row shapes per source table (only the columns we read).
type OffRow = { id: string; staff_email: string; status: string; created_at: string; review_note: string | null; reason: string | null; informed_supervisor: string | null; date_from: string; date_to: string; file_path: string | null; proof_deadline: string | null };
type HdRow = { id: string; staff_email: string; status: string; created_at: string; review_note: string | null; reason: string | null; informed_supervisor: string | null; date_from: string; date_to: string; half: string; proof_deadline: string | null };
type McRow = { id: string; staff_email: string; status: string; created_at: string; note: string | null; date_from: string; date_to: string; file_path: string | null; proof_deadline: string | null };
type AdvRow = { id: string; staff_email: string; status: string; requested_at: string; review_note: string | null; reason: string | null; amount: number; credit_by: string | null };
type EmRow = { id: string; staff_email: string; status: string; created_at: string; reason: string | null; informed_supervisor: string | null; absent_date: string; file_path: string | null; proof_deadline: string | null; record_as: string | null };

const KIND_META: Record<Kind, { icon: string; label: string }> = {
  offday: { icon: '🌴', label: 'Off-day' },
  halfday: { icon: '🕧', label: 'Half-day' },
  mc: { icon: '📄', label: 'MC' },
  advance: { icon: '💵', label: 'Advance' },
  emergency: { icon: '🚨', label: 'Emergency' },
};

// Full-day outcomes the office can record for an emergency absence (sets attendance + pay).
const CLASSIFY = [
  { value: 'OFFDAY', label: 'Off day (paid leave)' },
  { value: 'MC', label: 'MC (paid sick)' },
  { value: 'ABSENT', label: 'Absent (unpaid)' },
  { value: 'PH', label: 'Public holiday' },
];

const fmtD = (d: string | null) => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${dd}/${m}/${y}`; };
// When the staff submitted the request — date + time in KL (Asia/Kuala_Lumpur), e.g. "23 Oct 2026, 2:15 PM".
const fmtDT = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
};
const rm = (n: number | null) => `RM${Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const halfLabel = (h: string | null) => (h === 'PM' ? 'PM (1:30–6:00)' : 'AM (9:30–1:30)');
// "Needs action" — fresh requests (pending / new) plus anything waiting on proof.
const isFresh = (r: Req) => (r.kind === 'emergency' ? r.status === 'new' : r.status === 'pending');
const isPending = (r: Req) => isFresh(r) || r.status === 'awaiting_proof';

export default function RequestsPage() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [me, setMe] = useState('');
  const [reqs, setReqs] = useState<Req[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [over, setOver] = useState<Set<string>>(new Set()); // staff with no annual leave left this year
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [kindF, setKindF] = useState<'ALL' | Kind>('ALL');
  const [staffF, setStaffF] = useState('ALL');
  const [statusF, setStatusF] = useState('pending');
  const [picks, setPicks] = useState<Record<string, string>>({}); // emergency: chosen classification per row
  // off-day inline edit (change the dates the staff agreed to before approving)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [eFrom, setEFrom] = useState('');
  const [eTo, setETo] = useState('');
  const [eReason, setEReason] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  // "Approve · needs proof" — pick a deadline; the day stays unpaid until proof arrives.
  const [proofFor, setProofFor] = useState<string | null>(null);       // request id currently choosing a deadline
  const [proofOpt, setProofOpt] = useState<'3' | '7' | '25' | 'date'>('7');
  const [proofDate, setProofDate] = useState('');
  const [docReqs, setDocReqs] = useState<{ id: string; staff_email: string; day: string; label: string | null }[]>([]); // office-requested docs still unuploaded
  const [recAs, setRecAs] = useState<Record<string, string>>({}); // "Record as" target per off-day/MC request (change the type before approving)
  // Inline approve/reject drawer (replaces the browser prompt()/confirm() popups).
  const [actId, setActId] = useState<string | null>(null);     // request id whose approve/reject drawer is open
  const [actMode, setActMode] = useState<'approve' | 'reject' | null>(null);
  const [actNote, setActNote] = useState('');
  // record() is defined below confirmApprove; the drawer reaches it through this ref.
  const recordRef = useRef<((r: Req, alsoSetDay: boolean, asStatus?: string) => Promise<void>) | null>(null);

  useEffect(() => {
    (async () => {
      const { data } = await supabase.auth.getSession();
      setAuthed(!!data.session);
      setMe(data.session?.user?.email ?? '');
      if (data.session) { const { data: ok } = await supabase.rpc('can_access', { p_feature: 'attendance_manage' }); setIsAdmin(ok === true); }
      else setIsAdmin(false);
    })();
  }, []);

  // The old routes redirect here with ?type=… — pre-select that type filter.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const t = new URLSearchParams(window.location.search).get('type');
    if (t === 'offday' || t === 'halfday' || t === 'mc' || t === 'advance' || t === 'emergency') setKindF(t);
  }, []);

  const toast = useToast();

  const load = useCallback(async () => {
    setLoading(true);
    const yr = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
    const [off, hd, mcq, adv, em, s, bal, dq] = await Promise.all([
      supabase.from('offday_requests').select('*').order('created_at', { ascending: false }),
      supabase.from('halfday_requests').select('*').order('created_at', { ascending: false }),
      supabase.from('mc_requests').select('*').order('created_at', { ascending: false }),
      supabase.from('advance_requests').select('*').order('requested_at', { ascending: false }),
      supabase.from('emergency_absences').select('*').order('created_at', { ascending: false }),
      supabase.from('staff').select('email,name'),
      supabase.rpc('leave_balances', { p_year: yr }),
      supabase.from('attendance_doc_requests').select('id,staff_email,day,label').is('doc_path', null),
    ]);
    const rows: Req[] = [];
    ((off.data ?? []) as OffRow[]).forEach((r) => rows.push({ kind: 'offday', id: r.id, staff_email: r.staff_email, status: r.status, ts: r.created_at, review_note: r.review_note, reason: r.reason, informed_supervisor: r.informed_supervisor, date_from: r.date_from, date_to: r.date_to, half: null, file_path: r.file_path, amount: null, credit_by: null, proof_deadline: r.proof_deadline, record_as: null }));
    ((hd.data ?? []) as HdRow[]).forEach((r) => rows.push({ kind: 'halfday', id: r.id, staff_email: r.staff_email, status: r.status, ts: r.created_at, review_note: r.review_note, reason: r.reason, informed_supervisor: r.informed_supervisor, date_from: r.date_from, date_to: r.date_to, half: r.half, file_path: null, amount: null, credit_by: null, proof_deadline: r.proof_deadline, record_as: null }));
    ((mcq.data ?? []) as McRow[]).forEach((r) => rows.push({ kind: 'mc', id: r.id, staff_email: r.staff_email, status: r.status, ts: r.created_at, review_note: null, reason: r.note, informed_supervisor: null, date_from: r.date_from, date_to: r.date_to, half: null, file_path: r.file_path, amount: null, credit_by: null, proof_deadline: r.proof_deadline, record_as: null }));
    ((adv.data ?? []) as AdvRow[]).forEach((r) => rows.push({ kind: 'advance', id: r.id, staff_email: r.staff_email, status: r.status, ts: r.requested_at, review_note: r.review_note, reason: r.reason, informed_supervisor: null, date_from: null, date_to: null, half: null, file_path: null, amount: r.amount, credit_by: r.credit_by, proof_deadline: null, record_as: null }));
    ((em.data ?? []) as EmRow[]).forEach((r) => rows.push({ kind: 'emergency', id: r.id, staff_email: r.staff_email, status: r.status, ts: r.created_at, review_note: null, reason: r.reason, informed_supervisor: r.informed_supervisor, date_from: r.absent_date, date_to: r.absent_date, half: null, file_path: r.file_path, amount: null, credit_by: null, proof_deadline: r.proof_deadline, record_as: r.record_as }));
    setReqs(rows);
    const m = new Map<string, string>();
    ((s.data ?? []) as Array<{ email: string; name: string | null }>).forEach((x) => m.set(x.email.toLowerCase(), x.name ?? x.email));
    setNames(m);
    setDocReqs((dq.data ?? []) as { id: string; staff_email: string; day: string; label: string | null }[]);
    const ov = new Set<string>();
    ((bal.data ?? []) as Array<{ email: string; annual_left: number }>).forEach((b) => { if (Number(b.annual_left) <= 0) ov.add(String(b.email).toLowerCase()); });
    setOver(ov);
    setLoading(false);
  }, []);

  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);

  const staffList = useMemo(() => {
    const m = new Map<string, string>();
    reqs.forEach((r) => m.set(r.staff_email, names.get(r.staff_email.toLowerCase()) ?? r.staff_email));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [reqs, names]);

  const filtered = useMemo(() => {
    const statusMatch = (r: Req) => (statusF === 'all' ? true : statusF === 'pending' ? isPending(r) : r.status === statusF);
    return [...reqs]
      .sort((a, b) => (isPending(a) ? 0 : 1) - (isPending(b) ? 0 : 1) || b.ts.localeCompare(a.ts))
      .filter((r) => (kindF === 'ALL' || r.kind === kindF) && (staffF === 'ALL' || r.staff_email === staffF) && statusMatch(r));
  }, [reqs, kindF, staffF, statusF]);

  const pendingCount = useMemo(() => reqs.filter(isPending).length, [reqs]);

  // "Proof outstanding" — every staff+day still owing a cert/doc (MC cert missing, off-day proof, office doc request).
  const outstanding = useMemo(() => {
    const nm = (e: string) => names.get(e.toLowerCase()) ?? e;
    const dr = (a: string | null, b: string | null) => (a && b && a !== b ? `${fmtD(a)} – ${fmtD(b)}` : fmtD(a));
    const rows: { key: string; staff: string; kind: string; day: string; status: string; deadline: string | null }[] = [];
    reqs.forEach((r) => {
      if (r.kind === 'mc' && !r.file_path && r.status !== 'rejected') {
        rows.push({ key: `mc:${r.id}`, staff: nm(r.staff_email), kind: 'MC certificate', day: dr(r.date_from, r.date_to), status: r.status, deadline: r.proof_deadline });
      } else if (r.kind === 'offday' && r.status === 'awaiting_proof' && !r.file_path) {
        rows.push({ key: `off:${r.id}`, staff: nm(r.staff_email), kind: 'Off-day proof', day: dr(r.date_from, r.date_to), status: r.status, deadline: r.proof_deadline });
      } else if (r.kind === 'emergency' && r.status === 'awaiting_proof' && !r.file_path) {
        rows.push({ key: `em:${r.id}`, staff: nm(r.staff_email), kind: r.record_as === 'MC' ? 'MC certificate' : 'Emergency proof', day: dr(r.date_from, r.date_to), status: r.status, deadline: r.proof_deadline });
      }
    });
    docReqs.forEach((d) => rows.push({ key: `doc:${d.id}`, staff: nm(d.staff_email), kind: d.label ? `${d.label} document` : 'Document', day: fmtD(d.day), status: 'requested', deadline: null }));
    return rows.sort((a, b) => a.staff.localeCompare(b.staff));
  }, [reqs, docReqs, names]);

  const startEdit = useCallback((r: Req) => { setActId(null); setProofFor(null); setEditingId(r.id); setEFrom(r.date_from ?? ''); setETo(r.date_to ?? ''); setEReason(r.reason ?? ''); }, []);
  const cancelEdit = useCallback(() => setEditingId(null), []);
  const saveEdit = useCallback(async () => {
    if (!editingId) return;
    if (!eFrom || !eTo) { toast.error('Pick both dates.'); return; }
    if (eFrom > eTo) { toast.error('The From date is after the To date.'); return; }
    setSavingEdit(true);
    const { data: sess } = await supabase.auth.getSession();
    const token = sess.session?.access_token;
    const res = await fetch('/api/offday/edit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ id: editingId, date_from: eFrom, date_to: eTo, reason: eReason.trim() || null }),
    });
    const j = await res.json().catch(() => ({} as { error?: string }));
    if (!res.ok) toast.error(j.error || 'Could not save the change.');
    else { setEditingId(null); await load(); toast.success('Dates updated.'); }
    setSavingEdit(false);
  }, [editingId, eFrom, eTo, eReason, load, toast]);

  const viewAttachment = useCallback((path: string | null) => openSignedFile('mc', path), []);

  // Approve / reject (each type has its own approve_*/reject_* RPC). Called from the inline
  // action drawer below — no browser popups. The note + over-quota pay choice come from the drawer.
  const decide = useCallback(async (r: Req, approve: boolean, note: string | null, payAnyway = false) => {
    const n = (note ?? '').trim();
    // Note required to reject anything but an MC, and to approve a half-day/advance.
    const needNote = approve ? (r.kind === 'halfday' || r.kind === 'advance') : (r.kind !== 'mc');
    if (needNote && !n) { toast.error('Add a note first.'); return; }
    setBusy(r.id);
    let error: { message: string } | null = null;
    if (r.kind === 'offday') {
      const res = approve
        ? await supabase.rpc('approve_offday', { p_id: r.id, p_note: n || null, p_pay_anyway: payAnyway })
        : await supabase.rpc('reject_offday', { p_id: r.id, p_note: n });
      error = res.error;
    } else if (r.kind === 'halfday') {
      const res = await supabase.rpc(approve ? 'approve_halfday' : 'reject_halfday', { p_id: r.id, p_note: n });
      error = res.error;
    } else if (r.kind === 'mc') {
      const res = await supabase.rpc(approve ? 'approve_mc' : 'reject_mc', { p_id: r.id });
      error = res.error;
    } else if (r.kind === 'advance') {
      const res = await supabase.rpc(approve ? 'approve_advance' : 'reject_advance', { p_id: r.id, p_note: n });
      error = res.error;
    }
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    setActId(null); setActMode(null); setActNote('');
    await load();
    toast.success(approve ? 'Request approved.' : 'Request rejected.');
  }, [load, toast]);

  // Approve · needs proof: mark the request awaiting_proof with a deadline. The day is NOT paid
  // until the staff uploads and the office approves — so no clawback if the proof never comes.
  const needProof = useCallback(async (r: Req) => {
    const klNow = new Date(Date.now() + 8 * 3600e3);            // KL = UTC+8
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const plus = (days: number) => iso(new Date(klNow.getTime() + days * 86400e3));
    const by25 = () => {
      const y = klNow.getUTCFullYear(); const m = klNow.getUTCMonth();
      const target = klNow.getUTCDate() <= 25 ? new Date(Date.UTC(y, m, 25)) : new Date(Date.UTC(y, m + 1, 25));
      return iso(target);
    };
    const deadline = proofOpt === '3' ? plus(3) : proofOpt === '7' ? plus(7) : proofOpt === '25' ? by25() : proofDate;
    if (!deadline) { toast.error('Pick a deadline date.'); return; }
    setBusy(r.id);
    const { error } = r.kind === 'emergency'
      ? await supabase.rpc('emergency_need_proof', { p_id: r.id, p_as: picks[r.id] || 'OFFDAY', p_deadline: deadline })
      : await supabase.rpc('leave_need_proof', { p_type: r.kind, p_id: r.id, p_deadline: deadline });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    setProofFor(null);
    await load();
    toast.success('Marked — staff asked to upload proof.');
  }, [proofOpt, proofDate, picks, load, toast]);

  // Approve an off-day / MC request AS the chosen "Record as" kind. Called from the drawer;
  // the over-quota pay-anyway choice and optional note are passed in (no popups).
  const approveAs = useCallback(async (r: Req, payAnyway = false, note: string | null = null) => {
    const target = recAs[r.id] ?? (r.kind === 'offday' ? 'ANNUAL' : 'SICK');
    setBusy(r.id);
    const { error } = await supabase.rpc('approve_leave_as_kind', { p_type: r.kind, p_id: r.id, p_as: target, p_note: (note ?? '').trim() || null, p_pay_anyway: payAnyway });
    setBusy(null);
    if (error) { toast.error(error.message); return; }
    setActId(null); setActMode(null); setActNote('');
    await load();
    toast.success('Recorded.');
  }, [recAs, load, toast]);

  // Open/close the inline approve/reject drawer (replaces prompt()/confirm()).
  const openAct = useCallback((r: Req, mode: 'approve' | 'reject') => {
    setEditingId(null); setProofFor(null);
    setActNote(''); setActMode(mode); setActId(r.id);
  }, []);
  const closeAct = useCallback(() => { setActId(null); setActMode(null); setActNote(''); }, []);
  // Fresh off-day/MC approve goes through approve_leave_as_kind (honours the "Record as" kind);
  // half-day/advance approve and any awaiting-proof approve use the plain approve_* path.
  const confirmApprove = useCallback((r: Req, payAnyway: boolean) => {
    if (r.kind === 'emergency') { recordRef.current?.(r, true, r.record_as || 'OFFDAY'); return; }
    if (isFresh(r) && (r.kind === 'offday' || r.kind === 'mc')) approveAs(r, payAnyway, actNote);
    else decide(r, true, actNote, payAnyway);
  }, [approveAs, decide, actNote]);

  // Emergency absence: record what the day counts as (optionally set attendance + pay), then mark handled.
  const record = useCallback(async (r: Req, alsoSetDay: boolean, asStatus?: string) => {
    setBusy(r.id);
    try {
      if (alsoSetDay && r.date_from) {
        const status = asStatus || picks[r.id] || 'OFFDAY';
        const { error: e1 } = await supabase.rpc('set_day_status', { p_email: r.staff_email, p_day: r.date_from, p_status: status, p_note: r.reason });
        if (e1) throw e1;
        await supabase.rpc('attendance_v2_recompute', { p_from: r.date_from, p_to: r.date_from });
      }
      const { error: e2 } = await supabase.from('emergency_absences')
        .update({ status: 'handled', handled_by: me || null, handled_at: new Date().toISOString() })
        .eq('id', r.id);
      if (e2) throw e2;
      setActId(null); setActMode(null); setActNote('');
      await load();
      toast.success(asStatus === 'ABSENT' && r.status === 'awaiting_proof' ? 'Declined — the day stays absent.' : 'Emergency recorded.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [picks, me, load, toast]);
  recordRef.current = record;

  if (authed === null || isAdmin === null) return <div className="text-sm text-ink-3">Checking…</div>;
  if (!authed) return <div className="text-sm text-ink-2">Please sign in.</div>;
  if (!isAdmin) return <div className="text-sm text-ink-2">You don&apos;t have access to this page.</div>;

  return (
    <div>
      {outstanding.length > 0 && (
        <div className="mb-3 rounded-card bg-warn-soft p-4 shadow-card">
          <div className="mb-2 text-sm font-semibold text-warn">📎 Proof outstanding · {outstanding.length}</div>
          <ul className="max-h-60 space-y-1 overflow-y-auto">
            {outstanding.map((o) => (
              <li key={o.key} className="flex items-center justify-between gap-2 rounded-md bg-card px-2.5 py-1.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-ink">{o.staff}</div>
                  <div className="text-xs text-ink-3">{o.kind} · {o.day}{o.status === 'approved' ? ' · approved (already paid)' : o.status === 'requested' ? '' : ` · ${o.status === 'awaiting_proof' ? 'awaiting proof' : o.status}`}</div>
                </div>
                {o.deadline
                  ? <span className="shrink-0 rounded-full bg-bad-soft px-2 py-0.5 text-[11px] font-semibold text-bad">due {fmtD(o.deadline)}</span>
                  : <span className="shrink-0 text-[11px] text-ink-3">no deadline</span>}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-warn/80">Staff still owe these documents. Approved MCs are already paid — the cert is only for records; awaiting-proof days stay unpaid until the proof arrives.</p>
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink-2">{pendingCount} pending</span>
        <select value={kindF} onChange={(e) => setKindF(e.target.value as 'ALL' | Kind)} className="ml-2 rounded-lg border border-line px-2 py-1 text-sm">
          <option value="ALL">All types</option>
          <option value="offday">Off-day</option>
          <option value="halfday">Half-day</option>
          <option value="mc">MC</option>
          <option value="advance">Advance</option>
          <option value="emergency">Emergency</option>
        </select>
        <select value={staffF} onChange={(e) => setStaffF(e.target.value)} className="rounded-lg border border-line px-2 py-1 text-sm">
          <option value="ALL">All staff</option>
          {staffList.map(([email, name]) => <option key={email} value={email}>{name}</option>)}
        </select>
        <select value={statusF} onChange={(e) => setStatusF(e.target.value)} className="rounded-lg border border-line px-2 py-1 text-sm">
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </select>
        <button onClick={load} disabled={loading} className="ml-auto rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-line bg-ink/[0.03] p-4 text-center text-sm text-ink-3">
          {statusF === 'pending' ? 'No pending requests. Switch the status filter to see past ones.' : 'No requests.'}
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((r) => {
            const meta = KIND_META[r.kind];
            const name = names.get(r.staff_email.toLowerCase()) ?? r.staff_email;
            const hasDate = r.kind !== 'advance';
            const pending = isPending(r);
            const fresh = isFresh(r);
            const awaiting = r.status === 'awaiting_proof';
            return (
              <div key={`${r.kind}:${r.id}`} className={`rounded-card p-4 shadow-card ${pending ? 'bg-warn-soft' : 'bg-card'}`}>
                {editingId === r.id ? (
                  <div className="space-y-2">
                    <div className="text-sm font-medium text-ink">{name} <span className="text-xs font-normal text-ink-3">— editing request</span></div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-xs text-ink-2">From
                        <input type="date" value={eFrom} onChange={(e) => setEFrom(e.target.value)} className="mt-0.5 block w-full rounded-lg border border-line px-2 py-1 text-sm" />
                      </label>
                      <label className="text-xs text-ink-2">To
                        <input type="date" value={eTo} min={eFrom} onChange={(e) => setETo(e.target.value)} className="mt-0.5 block w-full rounded-lg border border-line px-2 py-1 text-sm" />
                      </label>
                    </div>
                    <label className="block text-xs text-ink-2">Reason
                      <input value={eReason} onChange={(e) => setEReason(e.target.value)} className="mt-0.5 block w-full rounded-lg border border-line px-2 py-1 text-sm" />
                    </label>
                    <div className="flex gap-2">
                      <button onClick={saveEdit} disabled={savingEdit} className="rounded-lg bg-good px-3 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{savingEdit ? 'Saving…' : 'Save changes'}</button>
                      <button onClick={cancelEdit} disabled={savingEdit} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Cancel</button>
                    </div>
                    <p className="text-[11px] text-ink-3">Change the dates if the staff agreed to a different day, then Approve.</p>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-ink">
                          <span className="mr-2 rounded-full bg-accent-weak px-2 py-0.5 text-[11px] font-medium text-accent">{meta.icon} {meta.label}</span>
                          {name}
                          {r.kind === 'offday' && pending && over.has(r.staff_email.toLowerCase()) && <span className="ml-2 rounded-full bg-bad-soft px-2 py-0.5 text-[10px] font-medium text-bad">no AL left</span>}
                          {r.kind === 'halfday' && <span className="ml-2 rounded-full bg-accent-weak px-2 py-0.5 text-xs font-medium text-accent">½ {halfLabel(r.half)}</span>}
                          {r.kind === 'advance' && <span className="ml-2 text-sm font-bold text-ink">{rm(r.amount)}</span>}
                          {hasDate && r.date_from && (
                            <span className="ml-2 text-xs font-normal text-ink-2">
                              {fmtD(r.date_from)}{r.date_to !== r.date_from ? ` – ${fmtD(r.date_to)}` : ''}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-ink-3">Requested {fmtDT(r.ts)}</div>
                        {r.reason && <div className="text-xs text-ink-2">{r.reason}</div>}
                        {r.informed_supervisor && <div className="text-xs text-ink-3">Informed: {r.informed_supervisor}</div>}
                        {r.review_note && <div className="mt-0.5 text-xs text-ink-3">{r.review_note}</div>}
                        {r.kind === 'advance' && r.status === 'approved' && r.credit_by && <div className="mt-0.5 text-xs font-medium text-good">Credit by {fmtD(r.credit_by)}</div>}
                        {r.kind === 'advance' && pending && <div className="mt-0.5 text-[11px] text-ink-3">Approving posts an advance deduction to this month&apos;s payslip (+2 working days).</div>}
                      </div>
                      <div className="flex items-center gap-2">
                        {r.file_path && (
                          <button onClick={() => viewAttachment(r.file_path)} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5">{r.kind === 'mc' ? 'View certificate' : 'View photo'}</button>
                        )}
                        {r.kind !== 'emergency' && fresh && (
                          <>
                            {r.kind === 'offday' && (
                              <button onClick={() => startEdit(r)} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Edit</button>
                            )}
                            {(r.kind === 'offday' || r.kind === 'mc') && (
                              <select value={recAs[r.id] ?? (r.kind === 'offday' ? 'ANNUAL' : 'SICK')} onChange={(e) => setRecAs((p) => ({ ...p, [r.id]: e.target.value }))} disabled={busy === r.id} title="Record this day as…" className="rounded-lg border border-line px-2 py-1 text-xs text-ink disabled:opacity-50">
                                <optgroup label="Annual-leave side">
                                  <option value="ANNUAL">Annual leave</option>
                                  <option value="UNPAID">Unpaid leave</option>
                                  <option value="PATERNITY">Paternity</option>
                                  <option value="MATERNITY">Maternity</option>
                                  <option value="HOLIDAY">Company holiday</option>
                                </optgroup>
                                <optgroup label="Sick-leave side">
                                  <option value="SICK">MC (sick)</option>
                                  <option value="HOSPITALISATION">Hospitalisation</option>
                                </optgroup>
                                <optgroup label="Other">
                                  <option value="ABSENT">Absent</option>
                                  <option value="PH">Public holiday</option>
                                </optgroup>
                              </select>
                            )}
                            <button onClick={() => (actId === r.id && actMode === 'approve' ? closeAct() : openAct(r, 'approve'))} disabled={busy === r.id} className="rounded-lg bg-good px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
                              {busy === r.id ? '…' : 'Approve'}
                            </button>
                            {(r.kind === 'offday' || r.kind === 'mc') && (
                              <button onClick={() => { setActId(null); setProofOpt('7'); setProofDate(''); setProofFor(proofFor === r.id ? null : r.id); }} disabled={busy === r.id} className="rounded-lg border border-accent/40 bg-accent-weak px-2.5 py-1 text-xs font-semibold text-accent hover:opacity-90 disabled:opacity-50">Needs proof</button>
                            )}
                            <button onClick={() => (actId === r.id && actMode === 'reject' ? closeAct() : openAct(r, 'reject'))} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Reject</button>
                          </>
                        )}
                        {awaiting && (
                          <>
                            <span className="rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn">
                              {r.file_path ? 'Proof uploaded' : 'Awaiting proof'}{r.proof_deadline ? ` · due ${fmtD(r.proof_deadline)}` : ''}{r.kind === 'emergency' && r.record_as ? ` · then ${r.record_as === 'MC' ? 'MC' : 'off day'}` : ''}
                            </span>
                            {r.file_path && (
                              <button onClick={() => (actId === r.id && actMode === 'approve' ? closeAct() : openAct(r, 'approve'))} disabled={busy === r.id} className="rounded-lg bg-good px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : 'Approve'}</button>
                            )}
                            <button onClick={() => (actId === r.id && actMode === 'reject' ? closeAct() : openAct(r, 'reject'))} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Decline</button>
                          </>
                        )}
                        {!fresh && !awaiting && r.kind !== 'emergency' && (
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.status === 'approved' ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>
                            {r.status === 'approved' ? 'Approved ✓' : 'Rejected'}
                          </span>
                        )}
                        {!fresh && !awaiting && r.kind === 'emergency' && (
                          <span className="rounded-full bg-good-soft px-2 py-0.5 text-xs font-medium text-good">Handled ✓</span>
                        )}
                      </div>
                    </div>
                    {r.kind === 'emergency' && fresh && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
                        <span className="text-xs text-ink-3">Record as:</span>
                        <select value={picks[r.id] || 'OFFDAY'} onChange={(e) => setPicks((p) => ({ ...p, [r.id]: e.target.value }))} className="rounded-lg border border-line px-2 py-1 text-sm">
                          {CLASSIFY.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </select>
                        <button onClick={() => record(r, true)} disabled={busy === r.id} className="rounded-lg bg-good px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : 'Record & handle'}</button>
                        {((picks[r.id] || 'OFFDAY') === 'OFFDAY' || picks[r.id] === 'MC') && (
                          <button onClick={() => { setActId(null); setProofOpt('7'); setProofDate(''); setProofFor(proofFor === r.id ? null : r.id); }} disabled={busy === r.id} className="rounded-lg border border-accent/40 bg-accent-weak px-2.5 py-1 text-xs font-semibold text-accent hover:opacity-90 disabled:opacity-50">Needs proof</button>
                        )}
                        <button onClick={() => record(r, false)} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Mark handled only</button>
                      </div>
                    )}
                    {proofFor === r.id && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
                        <span className="text-xs text-ink-3">Upload proof by:</span>
                        <select value={proofOpt} onChange={(e) => setProofOpt(e.target.value as '3' | '7' | '25' | 'date')} className="rounded-lg border border-line px-2 py-1 text-sm">
                          <option value="3">Within 3 days</option>
                          <option value="7">Within 7 days</option>
                          <option value="25">By the 25th</option>
                          <option value="date">Pick a date…</option>
                        </select>
                        {proofOpt === 'date' && (
                          <input type="date" value={proofDate} min={new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)} onChange={(e) => setProofDate(e.target.value)} className="rounded-lg border border-line px-2 py-1 text-sm" />
                        )}
                        <button onClick={() => needProof(r)} disabled={busy === r.id} className="rounded-lg bg-accent px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : 'Set deadline'}</button>
                        <button onClick={() => setProofFor(null)} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Cancel</button>
                        <span className="w-full text-[11px] text-ink-3">{r.kind === 'emergency' ? `Records as ${(picks[r.id] || 'OFFDAY') === 'MC' ? 'MC' : 'off day'} only after the staff uploads proof and you approve. Until then the day stays absent (unpaid).` : 'The day stays unpaid until the staff uploads proof and you approve. No upload by the deadline → it stays absent.'}</span>
                      </div>
                    )}
                    {actId === r.id && actMode && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
                        {r.kind === 'emergency' ? (
                          <span className="w-full text-xs text-ink-2">{actMode === 'approve' ? `Proof received — record ${fmtD(r.date_from)} as ${r.record_as === 'MC' ? 'MC (paid sick)' : 'off day (paid leave)'}?` : `Decline — ${fmtD(r.date_from)} stays absent (unpaid).`}</span>
                        ) : actMode === 'reject' && r.kind === 'mc' ? (
                          <span className="w-full text-xs text-ink-2">Reject this MC request?</span>
                        ) : (actMode === 'approve' && r.status === 'awaiting_proof' && r.kind === 'mc') ? (
                          // approve_mc takes no note on the awaiting-proof path — don't show a field that gets discarded.
                          <span className="w-full text-xs text-ink-2">Approve this MC (proof received)?</span>
                        ) : (
                          <label className="w-full text-xs text-ink-2">
                            {actMode === 'reject' ? 'Reason for rejecting' : 'Note for the staff'}
                            {(actMode === 'reject' || r.kind === 'halfday' || r.kind === 'advance') ? ' (required)' : ' (optional)'}
                            <input value={actNote} onChange={(e) => setActNote(e.target.value)} placeholder={actMode === 'reject' ? 'e.g. clashes with the roster' : 'e.g. OK, approved'} className="mt-0.5 block w-full rounded-lg border border-line px-2 py-1 text-sm" />
                          </label>
                        )}
                        {actMode === 'approve' && (recAs[r.id] === 'PATERNITY' || recAs[r.id] === 'MATERNITY') && (
                          <span className="w-full text-[11px] text-warn">
                            ⚠ Statutory {recAs[r.id] === 'PATERNITY' ? 'paternity is 7 days' : 'maternity is 98 days'} — extra days are fully-paid goodwill, not deducted from any balance.
                          </span>
                        )}
                        {actMode === 'approve' ? (
                          ((r.kind === 'offday' || r.kind === 'mc') && (recAs[r.id] ?? (r.kind === 'offday' ? 'ANNUAL' : 'SICK')) === 'ANNUAL' && over.has(r.staff_email.toLowerCase())) ? (
                            <>
                              <span className="w-full text-[11px] font-medium text-bad">No annual leave left — record this day as:</span>
                              <button onClick={() => confirmApprove(r, true)} disabled={busy === r.id} className="rounded-lg bg-good px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : 'Approve · pay anyway'}</button>
                              <button onClick={() => confirmApprove(r, false)} disabled={busy === r.id} className="rounded-lg border border-warn/40 bg-warn-soft px-2.5 py-1 text-xs font-semibold text-warn hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : 'Approve · unpaid'}</button>
                              <button onClick={closeAct} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Cancel</button>
                            </>
                          ) : (
                            <>
                              <button onClick={() => confirmApprove(r, false)} disabled={busy === r.id} className="rounded-lg bg-good px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : ((recAs[r.id] ?? '') === 'ABSENT' ? 'Record as Absent' : 'Confirm approve')}</button>
                              <button onClick={closeAct} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Cancel</button>
                            </>
                          )
                        ) : (
                          <>
                            <button onClick={() => (r.kind === 'emergency' ? record(r, true, 'ABSENT') : decide(r, false, actNote))} disabled={busy === r.id} className="rounded-lg border border-bad/40 bg-bad-soft px-2.5 py-1 text-xs font-semibold text-bad hover:opacity-90 disabled:opacity-50">{busy === r.id ? '…' : 'Confirm reject'}</button>
                            <button onClick={closeAct} disabled={busy === r.id} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5 disabled:opacity-50">Cancel</button>
                          </>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
