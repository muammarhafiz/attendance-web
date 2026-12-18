'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { Icon, type IconName } from './icons';
import { LeaveLedgerList, type LedgerRow } from './LeaveLedger';

type Status = {
  status?: string;
  check_in_kl?: string | null;
  check_out_kl?: string | null;
  late_min?: number | null;
};

// 'HH:MM:SS.mmm' -> 'H:MM AM/PM'
function fmtTime(t: string | null | undefined): string {
  if (!t) return '—';
  const [hh, mm] = t.split(':');
  let h = Number(hh);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${mm} ${ampm}`;
}

type OffReq = { id: string; date_from: string; date_to: string; reason: string | null; status: string; review_note: string | null; created_at: string; file_path: string | null };
type EmReq = { id: string; absent_date: string; reason: string; status: string; file_path: string | null; created_at: string };
type DocNeed = { id: string; day: string; label: string | null; note: string | null; doc_path: string | null; created_at: string };
type HalfReq = { id: string; date_from: string; date_to: string; half: string; reason: string | null; status: string; review_note: string | null; created_at: string };

// 'YYYY-MM-DD' -> '15 Jun'
function fmtDate(d: string): string {
  const p = (d || '').split('-');
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(Number(p[1]) || 1) - 1];
  return `${Number(p[2]) || ''} ${mon}`.trim();
}
// KL today + N days as 'YYYY-MM-DD' (off-day requests need >= 2 days' lead time).
const klDatePlus = (days: number) => new Date(Date.now() + 8 * 3600e3 + days * 86400e3).toISOString().slice(0, 10);
// Proof-upload deadline badge: colour + wording by how many days are left (KL).
function proofDue(deadline: string | null): { cls: string; txt: string } | null {
  if (!deadline) return null;
  const n = Math.round((Date.parse(`${deadline}T00:00:00Z`) - Date.parse(`${klDatePlus(0)}T00:00:00Z`)) / 86400000);
  if (n < 0) return { cls: 'bg-bad-soft text-bad', txt: `Overdue since ${fmtDate(deadline)} — upload now or the day stays unpaid` };
  if (n === 0) return { cls: 'bg-warn-soft text-warn', txt: `Due today — ${fmtDate(deadline)}` };
  if (n <= 2) return { cls: 'bg-warn-soft text-warn', txt: `Upload by ${fmtDate(deadline)} · ${n} day${n === 1 ? '' : 's'} left` };
  return { cls: 'bg-accent-weak text-accent', txt: `Upload by ${fmtDate(deadline)} · ${n} days left` };
}
function offStatusLabel(s: string): string {
  const x = (s || '').toLowerCase();
  return x === 'approved' ? 'Approved' : x === 'rejected' ? 'Rejected' : 'Pending';
}
function offStatusChip(s: string): string {
  const x = (s || '').toLowerCase();
  return 'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ' + (x === 'approved' ? 'bg-good-soft text-good' : x === 'rejected' ? 'bg-bad-soft text-bad' : 'bg-warn-soft text-warn');
}
const rm = (n: number | null) => `RM${Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
type AdvReq = { id: string; amount: number; reason: string | null; status: string; review_note: string | null; credit_by: string | null; requested_at: string };
type AdvLimit = { cap: number; eligible_today: boolean; already_requested: boolean; day: number; absent_days: number; eligible_days: number };
type Perf = { year: number; month: number; late_days: number; late_minutes: number; offday: number; mc: number; absent: number };
type DayRow = { day: string; status: string; check_in_kl: string | null; check_out_kl: string | null; late_min: number | null; half: string | null };
type Payslip = { year: number; month: number; net_pay: number; locked_at: string | null };
type SalesInfo = { year: number; month: number; total: number; invoices: number };
type BoardRow = { staff_name: string; total: number; invoices: number; is_me: boolean };
type LeaveBal = { year: number; annual_ent: number; annual_used: number; emergency_used: number; annual_left: number; mc_ent: number; mc_used: number; mc_left: number; unpaid: number };
type Holi = { id: string; holiday_date: string; name: string; is_substitute: boolean; handling: string; swap_to_date: string | null };
const _DOWK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const _MONK = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// 'YYYY-MM-DD' -> 'Mon 31 Aug' (parsed local to avoid a UTC day-shift)
function fmtHolDay(iso: string): string { const [y, m, d] = iso.split('-').map(Number); return `${_DOWK[new Date(y, m - 1, d).getDay()]} ${d} ${_MONK[m - 1]}`; }

// Staff's own editable personal details (from my_profile / update_my_profile RPCs).
// All held as strings for the form; position/start_date are read-only (management-set).
type MyProfile = {
  full_name: string; name: string; nationality: string; nric: string; dob: string;
  gender: string; race: string; ability_status: string; marital_status: string;
  phone: string; address: string;
  emergency_name: string; emergency_phone: string; emergency_relationship: string;
  salary_payment_method: string; bank_name: string; bank_account_name: string; bank_account_no: string;
  epf_no: string; socso_no: string; eis_no: string;
  position: string; start_date: string;
};
const EMPTY_PROFILE: MyProfile = {
  full_name: '', name: '', nationality: '', nric: '', dob: '',
  gender: '', race: '', ability_status: '', marital_status: '',
  phone: '', address: '',
  emergency_name: '', emergency_phone: '', emergency_relationship: '',
  salary_payment_method: '', bank_name: '', bank_account_name: '', bank_account_no: '',
  epf_no: '', socso_no: '', eis_no: '',
  position: '', start_date: '',
};
// Normalise the my_profile() JSON (nullable keys) into a string-only form object.
function toProfileForm(data: Record<string, unknown> | null | undefined): MyProfile {
  const d = data ?? {};
  const s = (v: unknown) => (v == null ? '' : String(v));
  return {
    full_name: s(d.full_name), name: s(d.name), nationality: s(d.nationality), nric: s(d.nric),
    dob: s(d.dob).slice(0, 10),
    gender: s(d.gender), race: s(d.race), ability_status: s(d.ability_status), marital_status: s(d.marital_status),
    phone: s(d.phone), address: s(d.address),
    emergency_name: s(d.emergency_name), emergency_phone: s(d.emergency_phone), emergency_relationship: s(d.emergency_relationship),
    salary_payment_method: s(d.salary_payment_method), bank_name: s(d.bank_name), bank_account_name: s(d.bank_account_name), bank_account_no: s(d.bank_account_no),
    epf_no: s(d.epf_no), socso_no: s(d.socso_no), eis_no: s(d.eis_no),
    position: s(d.position), start_date: s(d.start_date).slice(0, 10),
  };
}

function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371000;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const la1 = (aLat * Math.PI) / 180;
  const la2 = (bLat * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s)));
}

export default function CheckinV2({ embedded = false, previewEmail }: { embedded?: boolean; previewEmail?: string } = {}) {
  const router = useRouter();
  const isPreview = previewEmail != null;   // owner viewing a staff member's page (read-only)
  const readOnly = isPreview;               // no writes / no check-in while previewing
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  const [tab, setTab] = useState<'record' | 'requests' | 'details' | 'holidays'>('record');
  const [cfg, setCfg] = useState<{ lat: number; lon: number; radius: number } | null>(null);
  const [geo, setGeo] = useState<{ lat: number; lon: number; acc: number } | null>(null);
  const [geoErr, setGeoErr] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<null | 'in' | 'out'>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [now, setNow] = useState<Date | null>(null);
  // Unified "Request time off" card — one form, pick the Type first (Off day / Emergency / Half day).
  const [showReq, setShowReq] = useState(false);
  const [reqType, setReqType] = useState<'off' | 'em' | 'half' | 'mc'>('off');
  const [reqSup, setReqSup] = useState('');            // supervisor the staff asked / informed (email)
  const [reqFrom, setReqFrom] = useState('');          // off-day / half-day start
  const [reqTo, setReqTo] = useState('');              // off-day / half-day end
  const [reqHalf, setReqHalf] = useState<'AM' | 'PM'>('PM');
  const [reqReason, setReqReason] = useState('');
  const [reqFile, setReqFile] = useState<File | null>(null);
  const [reqBusy, setReqBusy] = useState(false);
  const [reqMsg, setReqMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [supervisors, setSupervisors] = useState<{ email: string; name: string | null }[]>([]);
  const [myOff, setMyOff] = useState<OffReq[]>([]);
  const [myEm, setMyEm] = useState<EmReq[]>([]);
  const [myHalf, setMyHalf] = useState<HalfReq[]>([]);
  const [docNeeded, setDocNeeded] = useState<DocNeed[]>([]); // proof the office asked this staff to upload
  const [docBusy, setDocBusy] = useState<string | null>(null);
  const [mcPending, setMcPending] = useState<{ id: string; date_from: string; date_to: string; note: string | null; status: string; proof_deadline: string | null }[]>([]); // MC awaiting its certificate
  const [mcCertBusy, setMcCertBusy] = useState<string | null>(null);
  const [offProof, setOffProof] = useState<{ id: string; date_from: string; date_to: string; reason: string | null; proof_deadline: string | null }[]>([]); // off-day the office asked for proof on
  const [offProofBusy, setOffProofBusy] = useState<string | null>(null);
  const [emProof, setEmProof] = useState<{ id: string; absent_date: string; reason: string | null; proof_deadline: string | null; record_as: string | null }[]>([]); // emergency absence the office asked for proof on
  const [proofFile, setProofFile] = useState<Record<string, File>>({}); // chosen-but-not-yet-uploaded proof, by request id
  const [proofErr, setProofErr] = useState<Record<string, string>>({}); // last upload error, by request id
  const pickProof = (id: string, f: File | null) =>
    setProofFile((p) => { const n = { ...p }; if (f) n[id] = f; else delete n[id]; return n; }); // stage a chosen file; upload is a separate tap
  const [showAdv, setShowAdv] = useState(false);
  const [advAmount, setAdvAmount] = useState('');
  const [advReason, setAdvReason] = useState('');
  const [advBusy, setAdvBusy] = useState(false);
  const [advMsg, setAdvMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [advLimit, setAdvLimit] = useState<AdvLimit | null>(null);
  const [myAdv, setMyAdv] = useState<AdvReq[]>([]);
  const [perf, setPerf] = useState<Perf | null>(null);
  const [perfOffset, setPerfOffset] = useState(0); // 0 = this month, 1 = last month, …
  const [showDaily, setShowDaily] = useState(false);
  const [daily, setDaily] = useState<DayRow[]>([]);
  const [sales, setSales] = useState<SalesInfo | null>(null);
  const [payslips, setPayslips] = useState<Payslip[]>([]);
  const [slipBusy, setSlipBusy] = useState<string | null>(null);
  const [board, setBoard] = useState<BoardRow[]>([]); // team sales leaderboard (everyone can see)
  const [profile, setProfile] = useState<MyProfile | null>(null); // my saved personal details
  const [pf, setPf] = useState<MyProfile>(EMPTY_PROFILE);          // editable form buffer
  const [editProfile, setEditProfile] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [leave, setLeave] = useState<LeaveBal | null>(null); // my annual + sick balances
  const [holidays, setHolidays] = useState<Holi[]>([]);       // public holidays for the year (from Settings)
  const [showLedger, setShowLedger] = useState(false);        // "See my leave days" drill-down
  const [myLedger, setMyLedger] = useState<LedgerRow[] | null>(null);
  const [myLedgerBusy, setMyLedgerBusy] = useState(false);
  const [myLedgerErr, setMyLedgerErr] = useState(false);

  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (isPreview) { setEmail(previewEmail ?? null); return; }   // preview: act as the chosen staff
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setEmail(s?.user?.email ?? null));
    return () => data.subscription.unsubscribe();
  }, [isPreview, previewEmail]);

  useEffect(() => {
    supabase.from('config').select('workshop_lat,workshop_lon,radius_m').eq('id', 1).maybeSingle()
      .then(({ data }) => { if (data) setCfg({ lat: data.workshop_lat, lon: data.workshop_lon, radius: data.radius_m }); });
  }, []);

  // Supervisors a staff must have verbally asked before requesting an off day (staff.position = 'Supervisor').
  // Via an API route: regular staff can't SELECT the staff table directly under RLS.
  useEffect(() => {
    if (!email) return;
    (async () => {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      if (!token) return;
      const res = await fetch('/api/supervisors', { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) return;
      const j = await res.json();
      setSupervisors((j.supervisors ?? []) as { email: string; name: string | null }[]);
    })();
  }, [email]);

  const loadStatus = useCallback(async () => {
    const { data, error } = isPreview
      ? await supabase.rpc('admin_attendance_today', { p_email: previewEmail })
      : await supabase.rpc('my_attendance_today');
    if (!error) setStatus((data ?? {}) as Status);
  }, [isPreview, previewEmail]);

  useEffect(() => { if (email) loadStatus(); }, [email, loadStatus]);

  const loadOff = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('offday_requests')
      .select('id,date_from,date_to,reason,status,review_note,created_at,file_path')
      .eq('staff_email', email).order('created_at', { ascending: false }).limit(8);
    setMyOff((data ?? []) as OffReq[]);
  }, [email]);

  useEffect(() => { if (email) loadOff(); }, [email, loadOff]);

  const loadEm = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('emergency_absences')
      .select('id,absent_date,reason,status,file_path,created_at')
      .eq('staff_email', email).order('created_at', { ascending: false }).limit(6);
    setMyEm((data ?? []) as EmReq[]);
  }, [email]);

  useEffect(() => { if (email) loadEm(); }, [email, loadEm]);

  // Proof the office asked this staff to upload for a recorded day (attendance_doc_requests).
  const loadDocNeeded = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('attendance_doc_requests')
      .select('id,day,label,note,doc_path,created_at')
      .eq('staff_email', email).is('doc_path', null).order('day', { ascending: false });
    setDocNeeded((data ?? []) as DocNeed[]);
  }, [email]);
  useEffect(() => { if (email) loadDocNeeded(); }, [email, loadDocNeeded]);

  const uploadDoc = async (id: string) => {
    const file = proofFile[id];
    if (readOnly || !file || !email) return;
    setDocBusy(id); setProofErr((p) => ({ ...p, [id]: '' }));
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      const path = `${email}/doc_${id}_${crypto.randomUUID()}.${ext}`;
      const up = await supabase.storage.from('mc').upload(path, file, { upsert: false });
      if (up.error) throw up.error;
      const { error } = await supabase.from('attendance_doc_requests').update({ doc_path: path, uploaded_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
      pickProof(id, null);
      await loadDocNeeded();
    } catch (e: unknown) {
      setProofErr((p) => ({ ...p, [id]: e instanceof Error ? e.message : String(e) }));
    } finally {
      setDocBusy(null);
    }
  };

  // MC requests still missing a certificate — surfaced like "Documents needed" so staff upload it later.
  // status/proof_deadline let us show a hard "upload by …" date when the office asked for proof.
  const loadMcPending = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('mc_requests')
      .select('id,date_from,date_to,note,status,proof_deadline')
      .eq('staff_email', email).is('file_path', null).neq('status', 'rejected').order('created_at', { ascending: false });
    setMcPending((data ?? []) as { id: string; date_from: string; date_to: string; note: string | null; status: string; proof_deadline: string | null }[]);
  }, [email]);
  useEffect(() => { if (email) loadMcPending(); }, [email, loadMcPending]);

  // Off-day requests the office marked "needs proof" — staff uploads on the check-in page by the deadline.
  const loadOffProof = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('offday_requests')
      .select('id,date_from,date_to,reason,proof_deadline')
      .eq('staff_email', email).eq('status', 'awaiting_proof').is('file_path', null).order('proof_deadline', { ascending: true });
    setOffProof((data ?? []) as { id: string; date_from: string; date_to: string; reason: string | null; proof_deadline: string | null }[]);
  }, [email]);
  useEffect(() => { if (email) loadOffProof(); }, [email, loadOffProof]);

  // Emergency absences the office marked "needs proof" (e.g. sick → MC) — same upload, same deadline rules.
  const loadEmProof = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('emergency_absences')
      .select('id,absent_date,reason,proof_deadline,record_as')
      .eq('staff_email', email).eq('status', 'awaiting_proof').is('file_path', null).order('proof_deadline', { ascending: true });
    setEmProof((data ?? []) as { id: string; absent_date: string; reason: string | null; proof_deadline: string | null; record_as: string | null }[]);
  }, [email]);
  useEffect(() => { if (email) loadEmProof(); }, [email, loadEmProof]);

  const uploadMcCert = async (id: string) => {
    const file = proofFile[id];
    if (readOnly || !file || !email) return;
    setMcCertBusy(id); setProofErr((p) => ({ ...p, [id]: '' }));
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      const path = `${email}/mc_${id}_${crypto.randomUUID()}.${ext}`;
      const up = await supabase.storage.from('mc').upload(path, file, { upsert: false });
      if (up.error) throw up.error;
      const { error } = await supabase.rpc('attach_mc_cert', { p_id: id, p_path: path });
      if (error) throw error;
      pickProof(id, null);
      await loadMcPending();
    } catch (e: unknown) {
      setProofErr((p) => ({ ...p, [id]: e instanceof Error ? e.message : String(e) }));
    } finally {
      setMcCertBusy(null);
    }
  };

  const uploadOffProof = async (id: string, kind: 'offday' | 'emergency' = 'offday') => {
    const file = proofFile[id];
    if (readOnly || !file || !email) return;
    setOffProofBusy(id); setProofErr((p) => ({ ...p, [id]: '' }));
    try {
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
      const path = `${email}/${kind === 'emergency' ? 'emproof' : 'offproof'}_${id}_${crypto.randomUUID()}.${ext}`;
      const up = await supabase.storage.from('mc').upload(path, file, { upsert: false });
      if (up.error) throw up.error;
      const { error } = await supabase.rpc('attach_proof', { p_type: kind, p_id: id, p_path: path });
      if (error) throw error;
      pickProof(id, null);
      await (kind === 'emergency' ? loadEmProof() : loadOffProof());
    } catch (e: unknown) {
      setProofErr((p) => ({ ...p, [id]: e instanceof Error ? e.message : String(e) }));
    } finally {
      setOffProofBusy(null);
    }
  };

  const loadHalf = useCallback(async () => {
    if (!email) return;
    const { data } = await supabase.from('halfday_requests')
      .select('id,date_from,date_to,half,reason,status,review_note,created_at')
      .eq('staff_email', email).order('created_at', { ascending: false }).limit(8);
    setMyHalf((data ?? []) as HalfReq[]);
  }, [email]);

  useEffect(() => { if (email) loadHalf(); }, [email, loadHalf]);

  const loadAdv = useCallback(async () => {
    if (!email) return;
    const [{ data: lim }, { data: rows }] = await Promise.all([
      isPreview ? supabase.rpc('admin_advance_limit', { p_email: previewEmail }) : supabase.rpc('my_advance_limit'),
      supabase.from('advance_requests').select('id,amount,reason,status,review_note,credit_by,requested_at').ilike('staff_email', email).order('requested_at', { ascending: false }).limit(6),
    ]);
    if (lim) setAdvLimit(lim as AdvLimit);
    setMyAdv((rows ?? []) as AdvReq[]);
  }, [email, isPreview, previewEmail]);

  useEffect(() => { if (email) loadAdv(); }, [email, loadAdv]);

  const loadPerf = useCallback(async () => {
    if (!email) return;
    const kl = new Date(Date.now() + 8 * 3600e3);                 // KL "now"
    const t = new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth() - perfOffset, 1));
    const { data } = isPreview
      ? await supabase.rpc('admin_attendance_summary', { p_email: previewEmail, p_year: t.getUTCFullYear(), p_month: t.getUTCMonth() + 1 })
      : await supabase.rpc('my_attendance_summary', { p_year: t.getUTCFullYear(), p_month: t.getUTCMonth() + 1 });
    if (data) setPerf(data as Perf);
  }, [email, perfOffset, isPreview, previewEmail]);

  useEffect(() => { if (email) loadPerf(); }, [email, loadPerf]);

  // The month shown by the "My attendance" card (0 = this month, 1 = last month, …).
  const perfYM = useCallback(() => {
    const kl = new Date(Date.now() + 8 * 3600e3);
    const t = new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth() - perfOffset, 1));
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1 };
  }, [perfOffset]);

  // My sales for the same month — self-scoped server-side.
  const loadSales = useCallback(async () => {
    if (!email) return;
    const { y, m } = perfYM();
    const { data } = isPreview
      ? await supabase.rpc('admin_my_sales', { p_email: previewEmail, p_year: y, p_month: m })
      : await supabase.rpc('my_sales', { p_year: y, p_month: m });
    const row = (Array.isArray(data) ? data[0] : data) as SalesInfo | undefined;
    setSales(row ? { year: Number(row.year), month: Number(row.month), total: Number(row.total), invoices: Number(row.invoices) } : { year: y, month: m, total: 0, invoices: 0 });
  }, [email, perfYM, isPreview, previewEmail]);
  useEffect(() => { if (email) loadSales(); }, [email, loadSales]);

  // Team sales leaderboard — visible to all staff (sales are not private); same month as My sales.
  const loadBoard = useCallback(async () => {
    if (!email) return;
    const { y, m } = perfYM();
    const { data } = isPreview
      ? await supabase.rpc('admin_sales_board', { p_email: previewEmail, p_year: y, p_month: m })
      : await supabase.rpc('staff_sales_board', { p_year: y, p_month: m });
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      staff_name: String(r.staff_name), total: Number(r.total), invoices: Number(r.invoices), is_me: Boolean(r.is_me),
    }));
    rows.sort((a, b) => b.total - a.total);
    setBoard(rows);
  }, [email, perfYM, isPreview, previewEmail]);
  useEffect(() => { if (email) loadBoard(); }, [email, loadBoard]);

  // My day-by-day attendance for the same month — self-scoped; only fetched when expanded.
  const loadDaily = useCallback(async () => {
    if (!email) return;
    const { y, m } = perfYM();
    const { data } = isPreview
      ? await supabase.rpc('admin_attendance_month', { p_email: previewEmail, p_year: y, p_month: m })
      : await supabase.rpc('my_attendance_month', { p_year: y, p_month: m });
    setDaily(((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      day: String(r.day), status: String(r.status), check_in_kl: (r.check_in_kl as string) ?? null,
      check_out_kl: (r.check_out_kl as string) ?? null, late_min: (r.late_min as number) ?? null, half: (r.half as string) ?? null,
    })));
  }, [email, perfYM, isPreview, previewEmail]);
  useEffect(() => { if (email && showDaily) loadDaily(); }, [email, showDaily, loadDaily]);

  // My finalized payslip months — self-scoped.
  const loadPayslips = useCallback(async () => {
    if (!email) return;
    const { data } = isPreview
      ? await supabase.rpc('admin_payslips', { p_email: previewEmail })
      : await supabase.rpc('my_payslips');
    setPayslips(((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      year: Number(r.year), month: Number(r.month), net_pay: Number(r.net_pay), locked_at: (r.locked_at as string) ?? null,
    })));
  }, [email, isPreview, previewEmail]);
  useEffect(() => { if (email) loadPayslips(); }, [email, loadPayslips]);

  // My own personal details — self-scoped via the my_profile() RPC.
  const loadProfile = useCallback(async () => {
    if (!email) return;
    if (isPreview) {
      // Owner reads the target's staff row directly (staff RLS allows is_admin()).
      const { data } = await supabase.from('staff')
        .select('full_name,name,nationality,nric,dob,gender,race,ability_status,marital_status,phone,address,emergency_name,emergency_phone,emergency_relationship,salary_payment_method,bank_name,bank_account_name,bank_account_no,epf_no,socso_no,eis_no,position,start_date')
        .eq('email', previewEmail).maybeSingle();
      const form = toProfileForm(data as Record<string, unknown> | null);
      setProfile(form);
      setPf(form);
      return;
    }
    const { data } = await supabase.rpc('my_profile');
    const form = toProfileForm(data as Record<string, unknown> | null);
    setProfile(form);
    setPf(form);
  }, [email, isPreview, previewEmail]);
  useEffect(() => { if (email) loadProfile(); }, [email, loadProfile]);

  // My leave balances (annual + sick). In preview, read the chosen staff's row from leave_balances.
  const loadLeave = useCallback(async () => {
    if (!email) return;
    const yr = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
    if (isPreview) {
      const { data } = await supabase.rpc('leave_balances', { p_year: yr });
      const row = ((data ?? []) as Array<Record<string, unknown>>).find((r) => String(r.email).toLowerCase() === (previewEmail ?? '').toLowerCase());
      setLeave(row ? {
        year: yr, annual_ent: Number(row.annual_ent), annual_used: Number(row.annual_used), emergency_used: Number(row.emergency_used),
        annual_left: Number(row.annual_left), mc_ent: Number(row.mc_ent), mc_used: Number(row.mc_used), mc_left: Number(row.mc_left), unpaid: Number(row.unpaid),
      } : null);
    } else {
      const { data } = await supabase.rpc('my_leave_balance');
      setLeave((data ?? null) as LeaveBal | null);
    }
  }, [email, isPreview, previewEmail]);
  useEffect(() => { if (email) loadLeave(); }, [email, loadLeave]);

  // My dated leave ledger (the "See my leave days" drill-down). Reconciles to the balances above.
  // In preview the owner reads the chosen staff's ledger via the admin RPC.
  const loadMyLedger = useCallback(async () => {
    if (!email) return;
    setMyLedgerErr(false);
    setMyLedgerBusy(true);
    const yr = leave?.year ?? new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
    const { data, error } = isPreview
      ? await supabase.rpc('leave_ledger', { p_year: yr, p_email: previewEmail })
      : await supabase.rpc('my_leave_ledger', { p_year: yr });
    setMyLedgerBusy(false);
    if (error) { setMyLedgerErr(true); return; } // leave myLedger null so reopening retries
    const rows = ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      kind: r.kind as LedgerRow['kind'], day: String(r.day), paid: !!r.paid,
      over_quota: !!r.over_quota, is_emergency: !!r.is_emergency, note: (r.note ?? null) as string | null,
    }));
    setMyLedger(rows);
  }, [email, isPreview, previewEmail, leave?.year]);
  // Reset the drill-down when the viewed person changes (owner switching previews, or re-auth in place).
  useEffect(() => { setMyLedger(null); setShowLedger(false); setMyLedgerErr(false); }, [previewEmail, email]);

  // Public holidays for the current year — read live from the same table Settings manages.
  const loadHolidays = useCallback(async () => {
    const yr = new Date(Date.now() + 8 * 3600e3).getUTCFullYear();
    const { data } = await supabase.from('public_holidays')
      .select('id,holiday_date,name,is_substitute,handling,swap_to_date')
      .gte('holiday_date', `${yr}-01-01`).lte('holiday_date', `${yr}-12-31`)
      .order('holiday_date', { ascending: true });
    setHolidays((data ?? []) as Holi[]);
  }, []);
  useEffect(() => { if (email && tab === 'holidays') loadHolidays(); }, [email, tab, loadHolidays]);
  const holByDate = useMemo(() => {
    const eff = (h: Holi) => (h.handling === 'swap' && h.swap_to_date ? h.swap_to_date : h.holiday_date);
    return [...holidays].sort((a, b) => eff(a).localeCompare(eff(b)));
  }, [holidays]);

  const saveProfile = async () => {
    if (readOnly) return;
    setProfileBusy(true); setProfileMsg(null);
    const { data, error } = await supabase.rpc('update_my_profile', {
      p_full_name: pf.full_name,
      p_nationality: pf.nationality,
      p_nric: pf.nric,
      p_dob: pf.dob || null,
      p_gender: pf.gender,
      p_race: pf.race,
      p_ability_status: pf.ability_status,
      p_marital_status: pf.marital_status,
      p_phone: pf.phone,
      p_address: pf.address,
      p_emergency_name: pf.emergency_name,
      p_emergency_phone: pf.emergency_phone,
      p_emergency_relationship: pf.emergency_relationship,
      p_salary_payment_method: pf.salary_payment_method,
      p_bank_name: pf.bank_name,
      p_bank_account_name: pf.bank_account_name,
      p_bank_account_no: pf.bank_account_no,
      p_epf_no: pf.epf_no,
      p_socso_no: pf.socso_no,
      p_eis_no: pf.eis_no,
    });
    if (error) {
      setProfileMsg({ kind: 'err', text: error.message });
    } else {
      const form = toProfileForm(data as Record<string, unknown> | null);
      setProfile(form);
      setPf(form);
      setEditProfile(false);
      setProfileMsg({ kind: 'ok', text: 'Details saved ✓' });
    }
    setProfileBusy(false);
  };

  const downloadPayslip = useCallback(async (p: Payslip) => {
    if (readOnly) return;   // the payslip route is self-scoped; disabled in preview
    const key = `${p.year}-${p.month}`;
    setSlipBusy(key);
    try {
      const { data: sess } = await supabase.auth.getSession();
      const token = sess.session?.access_token;
      const res = await fetch(`/api/payroll/my-payslip?year=${p.year}&month=${p.month}`, { headers: { Authorization: `Bearer ${token}` } });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.url) throw new Error(j?.error || 'Could not get your payslip.');
      window.open(j.url, '_blank', 'noopener');
    } catch (e) { alert(e instanceof Error ? e.message : String(e)); } finally { setSlipBusy(null); }
  }, [readOnly]);

  // Not signed in → send to the branded login page. (Skipped while previewing.)
  useEffect(() => { if (!isPreview && email === null) router.replace('/login'); }, [email, router, isPreview]);

  const getLocation = useCallback(() => {
    if (!('geolocation' in navigator)) { setGeoErr('This device does not support GPS.'); return; }
    setLocating(true); setGeoErr(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setGeo({ lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy }); setLocating(false); },
      (err) => { setGeoErr(err.message || 'Could not get your location.'); setLocating(false); },
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 15000 }
    );
  }, []);

  useEffect(() => { if (!isPreview) getLocation(); }, [getLocation, isPreview]);

  const distance = useMemo(() => {
    if (!geo || !cfg) return null;
    return haversineM(geo.lat, geo.lon, cfg.lat, cfg.lon);
  }, [geo, cfg]);

  const inside = distance != null && cfg ? distance <= cfg.radius : null;
  const checkedIn = !!status?.check_in_kl;
  const checkedOut = !!status?.check_out_kl;

  const doCheck = useCallback(
    async (kind: 'in' | 'out') => {
      if (readOnly) return;
      if (!geo) { setMsg({ kind: 'err', text: 'Waiting for your GPS location — tap "Refresh location".' }); return; }
      setBusy(kind); setMsg(null);
      const fn = kind === 'in' ? 'checkin_v2' : 'checkout_v2';
      const { error } = await supabase.rpc(fn, { p_lat: geo.lat, p_lon: geo.lon, p_note: null });
      if (error) setMsg({ kind: 'err', text: error.message });
      else { setMsg({ kind: 'ok', text: kind === 'in' ? 'Checked in ✓' : 'Checked out ✓' }); await loadStatus(); }
      setBusy(null);
    },
    [geo, loadStatus, readOnly]
  );

  // One submit for the unified card — routes by the selected Type to the right table.
  const submitReq = async () => {
    if (readOnly || !email) return;
    if (reqType !== 'mc' && !reqSup) { setReqMsg({ kind: 'err', text: 'Select the supervisor you spoke to.' }); return; }
    const supName = supervisors.find((s) => s.email === reqSup)?.name || reqSup;
    const reason = reqReason.trim();
    setReqBusy(true); setReqMsg(null);
    try {
      // Supporting file: optional photo/PDF for off day + emergency; the MC cert is optional now (upload later).
      let filePath: string | null = null;
      if (reqFile && reqType !== 'half') {
        const ext = (reqFile.name.split('.').pop() || 'jpg').toLowerCase();
        const path = `${email}/${reqType === 'mc' ? 'mc' : 'req'}_${Date.now()}.${ext}`;
        const up = await supabase.storage.from('mc').upload(path, reqFile, { upsert: false });
        if (up.error) throw up.error;
        filePath = path;
      }
      if (reqType === 'off') {
        if (!reqFrom || !reqTo) throw new Error('Pick the start and end dates.');
        if (reqFrom > reqTo) throw new Error('The "From" date is after the "To" date.');
        if (reqFrom < klDatePlus(2)) throw new Error('An off day must be requested at least 2 days in advance.');
        const { error } = await supabase.from('offday_requests').insert({
          staff_email: email, date_from: reqFrom, date_to: reqTo, reason: reason || null, informed_supervisor: supName, file_path: filePath,
        });
        if (error) throw error;
        setReqMsg({ kind: 'ok', text: 'Off-day request sent ✓ — waiting for approval.' });
        loadOff();
      } else if (reqType === 'half') {
        if (!reqFrom || !reqTo) throw new Error('Pick the start and end dates.');
        if (reqFrom > reqTo) throw new Error('The "From" date is after the "To" date.');
        if (reqFrom < klDatePlus(0)) throw new Error('The date can’t be in the past.');
        const { error } = await supabase.from('halfday_requests').insert({
          staff_email: email, date_from: reqFrom, date_to: reqTo, half: reqHalf, reason: reason || null, informed_supervisor: supName,
        });
        if (error) throw error;
        setReqMsg({ kind: 'ok', text: 'Half-day request sent ✓ — waiting for approval.' });
        loadHalf();
      } else if (reqType === 'mc') {
        if (!reqFrom || !reqTo) throw new Error('Pick the MC start and end dates.');
        if (reqFrom > reqTo) throw new Error('The "From" date is after the "To" date.');
        const { error } = await supabase.from('mc_requests').insert({
          staff_email: email, date_from: reqFrom, date_to: reqTo, file_path: filePath, note: reason || null,
        });
        if (error) throw error;
        setReqMsg({ kind: 'ok', text: filePath ? 'MC submitted ✓ — waiting for approval.' : 'MC logged ✓ — upload your certificate below when you have it.' });
        loadMcPending();
      } else {
        // emergency — for today; no approval, the office records the day
        if (!reason) throw new Error('Tell the office the reason.');
        const { error } = await supabase.from('emergency_absences').insert({
          staff_email: email, absent_date: klDatePlus(0), reason, informed_supervisor: supName, file_path: filePath,
        });
        if (error) throw error;
        setReqMsg({ kind: 'ok', text: 'Reported ✓ — the office will record your absence.' });
        loadEm();
      }
      setReqFrom(''); setReqTo(''); setReqReason(''); setReqSup(''); setReqFile(null); setReqHalf('PM');
    } catch (e: unknown) {
      setReqMsg({ kind: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setReqBusy(false);
    }
  };

  const submitAdv = async () => {
    if (readOnly || !email) return;
    const amt = Number(advAmount);
    if (!amt || amt <= 0) { setAdvMsg({ kind: 'err', text: 'Enter an amount.' }); return; }
    setAdvBusy(true); setAdvMsg(null);
    const { error } = await supabase.rpc('request_advance', { p_amount: amt, p_reason: advReason || null });
    if (error) setAdvMsg({ kind: 'err', text: error.message });
    else { setAdvMsg({ kind: 'ok', text: 'Advance request sent ✓ — waiting for approval.' }); setAdvAmount(''); setAdvReason(''); loadAdv(); }
    setAdvBusy(false);
  };

  if (email === undefined || email === null)
    return <div className="mx-auto max-w-md p-6 text-center text-sm text-ink-2">Loading…</div>;

  const timeStr = now
    ? new Intl.DateTimeFormat('en-MY', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).format(now)
    : '—';
  const dateStr = now
    ? new Intl.DateTimeFormat('en-MY', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'long', day: '2-digit', month: 'short', year: 'numeric' }).format(now)
    : '';
  const monthLabel = sales ? new Date(sales.year, sales.month - 1, 1).toLocaleDateString('en-MY', { month: 'short', year: 'numeric' }) : '';

  const segClass = (k: 'record' | 'requests' | 'details' | 'holidays') =>
    `flex-1 rounded-lg px-3 py-1.5 text-sm font-semibold transition ${tab === k ? 'bg-card text-ink shadow-sm' : 'text-ink-2 hover:text-ink'}`;

  return (
    <div className="mx-auto max-w-5xl">
      {/* Header — left aligned, like the other pages. Hidden when embedded in the Attendance tabs. */}
      {!embedded && (
        <div className="mb-4 flex items-baseline justify-between gap-3">
          <h1 className="text-xl font-semibold tracking-tight text-ink">Check in</h1>
          <span className="text-sm text-ink-3">{dateStr}</span>
        </div>
      )}

      {isPreview && (
        <div className="mb-4 flex items-center gap-2 rounded-card bg-accent-weak px-4 py-2.5 text-sm font-medium text-accent">
          <Icon name="user" size={15} /> Preview — read only. This is exactly what this staff sees on their phone; nothing here can be submitted.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(300px,360px)_1fr] lg:items-start">
        {/* LEFT — the hero: clock, status, location, and the check-in action, all in one card */}
        <div>
          <div className="rounded-card bg-card p-5 shadow-card">
            <div className="text-4xl font-bold tracking-tight text-ink tabular-nums">{timeStr}</div>
            <div className="mt-1 text-sm text-ink-2">Kuala Lumpur</div>

            <div className="mt-4 border-t border-line pt-4">
              {!checkedIn ? (
                <div className="text-lg font-semibold text-ink">Not checked in yet</div>
              ) : (
                <div>
                  <div className="text-lg font-semibold text-good">
                    ✓ Checked in at {fmtTime(status?.check_in_kl)}
                    {(status?.late_min ?? 0) > 0 && (
                      <span className="ml-2 rounded bg-warn-soft px-1.5 py-0.5 text-xs font-medium text-warn">{status?.late_min} min late</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-sm text-ink-2">
                    {checkedOut ? `Checked out at ${fmtTime(status?.check_out_kl)}` : 'Still on the clock'}
                  </div>
                </div>
              )}

              <div className="mt-3">
                {isPreview ? (
                  <div className="text-xs text-ink-3">Preview — check-in is disabled here.</div>
                ) : geoErr ? (
                  <div className="text-sm text-bad">{geoErr}</div>
                ) : !geo ? (
                  <div className="text-sm text-ink-2">Getting your GPS…</div>
                ) : (
                  <>
                    {distance != null && (
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${inside ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>
                        <Icon name="mappin" size={13} /> {inside ? 'Inside the workshop area' : 'Outside the workshop area'} · ~{distance} m
                      </span>
                    )}
                    <div className="mt-1 text-xs text-ink-3">
                      GPS accuracy ±{Math.round(geo.acc)} m ·{' '}
                      <button onClick={getLocation} disabled={locating} className="font-medium text-accent hover:underline disabled:opacity-50">{locating ? 'locating…' : 'refresh'}</button>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <button onClick={() => doCheck('in')} disabled={readOnly || busy !== null || checkedIn || !geo}
                className="rounded-2xl bg-good py-4 text-base font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-40">
                {busy === 'in' ? 'Checking in…' : 'Check in'}
              </button>
              <button onClick={() => doCheck('out')} disabled={readOnly || busy !== null || !checkedIn || checkedOut || !geo}
                className="rounded-2xl bg-accent py-4 text-base font-semibold text-white shadow-sm transition hover:opacity-90 disabled:opacity-40">
                {busy === 'out' ? 'Checking out…' : 'Check out'}
              </button>
            </div>

            {msg && (
              <div className={`mt-3 rounded-lg border border-line p-2.5 text-sm ${msg.kind === 'ok' ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>
                {msg.text}
              </div>
            )}
          </div>
          {!isPreview && <p className="mt-2 px-1 text-xs text-ink-3">Your location is checked on the server when you tap the button.</p>}
        </div>

        {/* RIGHT — everything else behind a segmented control */}
        <div>
          <div className="mb-4 flex rounded-xl bg-ink/[0.06] p-1" role="tablist">
            <button role="tab" aria-selected={tab === 'record'} onClick={() => setTab('record')} className={segClass('record')}>My record</button>
            <button role="tab" aria-selected={tab === 'requests'} onClick={() => setTab('requests')} className={segClass('requests')}>Requests</button>
            <button role="tab" aria-selected={tab === 'details'} onClick={() => setTab('details')} className={segClass('details')}>My details</button>
            <button role="tab" aria-selected={tab === 'holidays'} onClick={() => setTab('holidays')} className={segClass('holidays')}>Holidays</button>
          </div>

          {/* MY RECORD */}
          {tab === 'record' && (
            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
              {/* My leave — annual + sick balances (Employment Act entitlement by tenure) */}
              {leave && (
                <div className="rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="calendar" title="My leave" meta={<span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-semibold text-ink-2">{leave.year}</span>} />
                  <div className="space-y-4">
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">Annual leave</div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-2xl font-semibold tabular-nums leading-none text-ink">{leave.annual_left}</span>
                        <span className="text-xs text-ink-2">of {leave.annual_ent} days left</span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink/10"><div className={`h-full rounded-full ${leave.annual_left === 0 ? 'bg-bad' : 'bg-good'}`} style={{ width: `${leave.annual_ent > 0 ? Math.min(100, Math.round((leave.annual_used / leave.annual_ent) * 100)) : 0}%` }} /></div>
                      <div className="mt-1 text-[11px] text-ink-3">{leave.annual_used} used{leave.emergency_used > 0 ? ` · incl. ${leave.emergency_used} emergency` : ''}</div>
                    </div>
                    <div>
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-3">Sick leave · MC</div>
                      <div className="mt-1 flex items-baseline gap-1.5">
                        <span className="text-2xl font-semibold tabular-nums leading-none text-ink">{leave.mc_left}</span>
                        <span className="text-xs text-ink-2">of {leave.mc_ent} days left</span>
                      </div>
                      <div className="mt-2 h-2 overflow-hidden rounded-full bg-ink/10"><div className={`h-full rounded-full ${leave.mc_left === 0 ? 'bg-bad' : 'bg-accent'}`} style={{ width: `${leave.mc_ent > 0 ? Math.min(100, Math.round((leave.mc_used / leave.mc_ent) * 100)) : 0}%` }} /></div>
                      <div className="mt-1 text-[11px] text-ink-3">{leave.mc_used} used of {leave.mc_ent}</div>
                    </div>
                  </div>
                  {leave.unpaid > 0 && <div className="mt-3 rounded-md bg-bad-soft px-2 py-1 text-xs text-bad">{leave.unpaid} day{leave.unpaid === 1 ? '' : 's'} this year may be unpaid — see the list below</div>}
                  <button onClick={() => { const n = !showLedger; setShowLedger(n); if (n && myLedger === null && !myLedgerBusy) loadMyLedger(); }}
                    className="mt-3 w-full rounded-lg border border-line py-1.5 text-xs font-medium text-ink-2 hover:bg-ink/5">
                    {showLedger ? 'Hide my leave days ▴' : 'See my leave days ▾'}
                  </button>
                  {showLedger && (
                    <div className="mt-2">
                      {myLedgerBusy ? <div className="py-2 text-center text-xs text-ink-3">Loading…</div>
                        : myLedgerErr ? <div className="py-2 text-center text-xs text-bad">Couldn&rsquo;t load — <button onClick={loadMyLedger} className="font-medium underline">tap to retry</button></div>
                        : <LeaveLedgerList rows={myLedger ?? []} />}
                    </div>
                  )}
                  <div className="mt-3 border-t border-line pt-2 text-[11px] text-ink-3">Emergency leave comes out of annual. Rest days &amp; public holidays don&rsquo;t count.</div>
                </div>
              )}
              {/* Attendance performance this month — late/absent highlighted */}
              {perf && (
                <div className="rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="calendar" title="My attendance" meta={
                    <div className="flex items-center gap-1">
                      <button onClick={() => setPerfOffset((o) => o + 1)} aria-label="Previous month" className="rounded px-1.5 py-0.5 text-base leading-none text-ink-2 hover:bg-ink/5">‹</button>
                      <span className="min-w-[64px] text-center text-xs font-medium text-ink-2">{new Date(perf.year, perf.month - 1, 1).toLocaleDateString('en-MY', { month: 'short', year: 'numeric' })}</span>
                      <button onClick={() => setPerfOffset((o) => Math.max(0, o - 1))} disabled={perfOffset === 0} aria-label="Next month" className="rounded px-1.5 py-0.5 text-base leading-none text-ink-2 hover:bg-ink/5 disabled:opacity-30">›</button>
                    </div>
                  } />
                  <div className="grid grid-cols-2 gap-2">
                    <PerfStat label="Late" value={perf.late_days === 0 ? 'None' : `${perf.late_days}× · ${perf.late_minutes} min`} bad={perf.late_days > 0} tone="amber" />
                    <PerfStat label="Absent" value={perf.absent === 0 ? 'None' : `${perf.absent} day${perf.absent === 1 ? '' : 's'}`} bad={perf.absent > 0} tone="rose" />
                    <PerfStat label="Off days" value={String(perf.offday)} />
                    <PerfStat label="MC" value={String(perf.mc)} />
                  </div>
                  <button onClick={() => setShowDaily((v) => !v)} className="mt-3 w-full rounded-lg border border-line py-1.5 text-xs font-medium text-ink-2 hover:bg-ink/5">
                    {showDaily ? 'Hide day-by-day ▴' : 'Show day-by-day record ▾'}
                  </button>
                  {showDaily && (
                    <div className="mt-2 overflow-hidden rounded-lg border border-line">
                      <div className="max-h-72 divide-y divide-line overflow-auto">
                        {daily.length === 0 ? (
                          <div className="p-3 text-center text-xs text-ink-3">No records for this month.</div>
                        ) : daily.map((d) => <DailyRow key={d.day} d={d} />)}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* My sales this month */}
              {sales && (
                <div className="rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="trending" title="My sales" meta={<span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-semibold text-ink-2">{monthLabel}</span>} />
                  <div className="text-3xl font-semibold tabular-nums tracking-tight text-ink">{rm(sales.total)}</div>
                  <div className="mt-1 text-xs text-ink-3">{sales.invoices} invoice{sales.invoices === 1 ? '' : 's'} this month</div>
                </div>
              )}

              {/* Team sales leaderboard — everyone can see (sales are not private) */}
              {board.length > 0 && (
                <div className="rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="award" title="Sales leaderboard" meta={sales ? <span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-semibold text-ink-2">{monthLabel}</span> : undefined} />
                  <div className="divide-y divide-line">
                    {board.map((r, i) => (
                      <div key={`${r.staff_name}-${i}`} className={`flex items-center justify-between gap-2 py-1.5 ${r.is_me ? 'rounded-lg bg-accent-weak px-2' : ''}`}>
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="w-5 shrink-0 text-center text-xs tabular-nums text-ink-3">{i + 1}</span>
                          <span className={`truncate text-sm ${r.is_me ? 'font-semibold text-accent' : 'text-ink-2'}`}>{r.staff_name}{r.is_me ? ' · you' : ''}</span>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className={`text-sm tabular-nums ${r.is_me ? 'font-semibold text-accent' : 'text-ink-2'}`}>{rm(r.total)}</div>
                          <div className="text-[10px] text-ink-3">{r.invoices} inv</div>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 text-xs text-ink-3">Everyone&rsquo;s sales this month · use ‹ › above to change month</div>
                </div>
              )}

              {/* Last month's payslip — download only, salary amount hidden */}
              {(() => {
                const kl = new Date(Date.now() + 8 * 3600e3);              // KL time
                const pm = new Date(Date.UTC(kl.getUTCFullYear(), kl.getUTCMonth() - 1, 1)); // previous month
                const py = pm.getUTCFullYear();
                const pmo = pm.getUTCMonth() + 1;
                const p = payslips.find((x) => x.year === py && x.month === pmo);
                if (!p) return null;                                        // hidden until last month is finalised
                const key = `${p.year}-${p.month}`;
                return (
                  <div className="rounded-card bg-card p-4 shadow-card">
                    <CardHead icon="receipt" title="Last month's payslip" />
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <div className="text-sm text-ink-2">{new Date(p.year, p.month - 1, 1).toLocaleDateString('en-MY', { month: 'long', year: 'numeric' })}</div>
                      <button onClick={() => downloadPayslip(p)} disabled={readOnly || slipBusy === key}
                        className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent-weak disabled:opacity-50">
                        {slipBusy === key ? '…' : 'Download'}
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* REQUESTS */}
          {tab === 'requests' && (
            <div>
              {/* Documents the office asked this staff to upload for a recorded day */}
              {docNeeded.length > 0 && (
                <div className="mb-3 rounded-card bg-warn-soft p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-warn"><span className="text-warn"><Icon name="file" size={16} /></span> Documents needed</div>
                  <div className="mt-2 space-y-2">
                    {docNeeded.map((d) => (
                      <div key={d.id} className="rounded-md bg-card p-3">
                        <div className="text-sm font-medium text-ink">Proof for {fmtDate(d.day)}{d.label ? ` (${d.label})` : ''}</div>
                        {d.note && <div className="text-xs text-ink-3">{d.note}</div>}
                        <input type="file" accept="image/*,application/pdf" disabled={readOnly || docBusy === d.id} onChange={(e) => { pickProof(d.id, e.target.files?.[0] ?? null); setProofErr((p) => ({ ...p, [d.id]: '' })); }} className="mt-1.5 block w-full text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white disabled:opacity-50" />
                        {proofFile[d.id] && (
                          <div className="mt-1.5 flex items-center gap-2">
                            <button onClick={() => uploadDoc(d.id)} disabled={docBusy === d.id} className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{docBusy === d.id ? 'Uploading…' : 'Upload'}</button>
                            <span className="min-w-0 truncate text-[11px] text-ink-3">{proofFile[d.id].name}</span>
                          </div>
                        )}
                        {proofErr[d.id] && <div className="mt-1 text-xs font-medium text-bad">Upload failed — {proofErr[d.id]}. Tap Upload to try again.</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Proof the office asked for — MC certificate or off-day proof — upload here by the deadline */}
              {(mcPending.length > 0 || offProof.length > 0 || emProof.length > 0) && (
                <div className="mb-3 rounded-card bg-warn-soft p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-warn"><span className="text-warn"><Icon name="file" size={16} /></span> Proof needed</div>
                  <div className="mt-2 space-y-2">
                    {mcPending.map((m) => {
                      const due = m.status === 'awaiting_proof' ? proofDue(m.proof_deadline) : null;
                      return (
                        <div key={m.id} className="rounded-md bg-card p-3">
                          <div className="text-sm font-medium text-ink">MC for {m.date_from === m.date_to ? fmtDate(m.date_from) : `${fmtDate(m.date_from)} – ${fmtDate(m.date_to)}`}</div>
                          {m.note && <div className="text-xs text-ink-3">{m.note}</div>}
                          {due && <div className={`mt-1 inline-block rounded-md px-2 py-0.5 text-xs font-semibold ${due.cls}`}>{due.txt}</div>}
                          {m.status === 'approved' && <div className="mt-1 text-[11px] font-medium text-good">Approved &amp; paid ✓ — the cert is just for our records.</div>}
                          {m.status === 'pending' && !due && <div className="mt-1 text-[11px] text-ink-3">Waiting for the office to review.</div>}
                          <input type="file" accept="image/*,application/pdf" disabled={readOnly || mcCertBusy === m.id} onChange={(e) => { pickProof(m.id, e.target.files?.[0] ?? null); setProofErr((p) => ({ ...p, [m.id]: '' })); }} className="mt-1.5 block w-full text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white disabled:opacity-50" />
                          {proofFile[m.id] && (
                            <div className="mt-1.5 flex items-center gap-2">
                              <button onClick={() => uploadMcCert(m.id)} disabled={mcCertBusy === m.id} className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{mcCertBusy === m.id ? 'Uploading…' : 'Upload'}</button>
                              <span className="min-w-0 truncate text-[11px] text-ink-3">{proofFile[m.id].name}</span>
                            </div>
                          )}
                          {proofErr[m.id] && <div className="mt-1 text-xs font-medium text-bad">Upload failed — {proofErr[m.id]}. Tap Upload to try again.</div>}
                        </div>
                      );
                    })}
                    {offProof.map((o) => {
                      const due = proofDue(o.proof_deadline);
                      return (
                        <div key={o.id} className="rounded-md bg-card p-3">
                          <div className="text-sm font-medium text-ink">Off day · {o.date_from === o.date_to ? fmtDate(o.date_from) : `${fmtDate(o.date_from)} – ${fmtDate(o.date_to)}`}</div>
                          {o.reason && <div className="text-xs text-ink-3">{o.reason}</div>}
                          {due && <div className={`mt-1 inline-block rounded-md px-2 py-0.5 text-xs font-semibold ${due.cls}`}>{due.txt}</div>}
                          <input type="file" accept="image/*,application/pdf" disabled={readOnly || offProofBusy === o.id} onChange={(e) => { pickProof(o.id, e.target.files?.[0] ?? null); setProofErr((p) => ({ ...p, [o.id]: '' })); }} className="mt-1.5 block w-full text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white disabled:opacity-50" />
                          {proofFile[o.id] && (
                            <div className="mt-1.5 flex items-center gap-2">
                              <button onClick={() => uploadOffProof(o.id)} disabled={offProofBusy === o.id} className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{offProofBusy === o.id ? 'Uploading…' : 'Upload'}</button>
                              <span className="min-w-0 truncate text-[11px] text-ink-3">{proofFile[o.id].name}</span>
                            </div>
                          )}
                          {proofErr[o.id] && <div className="mt-1 text-xs font-medium text-bad">Upload failed — {proofErr[o.id]}. Tap Upload to try again.</div>}
                        </div>
                      );
                    })}
                    {emProof.map((o) => {
                      const due = proofDue(o.proof_deadline);
                      return (
                        <div key={o.id} className="rounded-md bg-card p-3">
                          <div className="text-sm font-medium text-ink">{o.record_as === 'MC' ? 'MC' : 'Proof'} for {fmtDate(o.absent_date)}</div>
                          {o.reason && <div className="text-xs text-ink-3">{o.reason}</div>}
                          {o.record_as === 'MC' && <div className="text-[11px] text-ink-3">Upload a photo of your MC slip.</div>}
                          {due && <div className={`mt-1 inline-block rounded-md px-2 py-0.5 text-xs font-semibold ${due.cls}`}>{due.txt}</div>}
                          <input type="file" accept="image/*,application/pdf" disabled={readOnly || offProofBusy === o.id} onChange={(e) => { pickProof(o.id, e.target.files?.[0] ?? null); setProofErr((p) => ({ ...p, [o.id]: '' })); }} className="mt-1.5 block w-full text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white disabled:opacity-50" />
                          {proofFile[o.id] && (
                            <div className="mt-1.5 flex items-center gap-2">
                              <button onClick={() => uploadOffProof(o.id, 'emergency')} disabled={offProofBusy === o.id} className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">{offProofBusy === o.id ? 'Uploading…' : 'Upload'}</button>
                              <span className="min-w-0 truncate text-[11px] text-ink-3">{proofFile[o.id].name}</span>
                            </div>
                          )}
                          {proofErr[o.id] && <div className="mt-1 text-xs font-medium text-bad">Upload failed — {proofErr[o.id]}. Tap Upload to try again.</div>}
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-2 text-xs text-ink-3">{(mcPending.some((m) => m.status === 'awaiting_proof') || offProof.length > 0 || emProof.length > 0) ? 'Until you upload and the office approves, those days stay unpaid.' : 'Your pay isn’t affected — please still send these for our records.'}</div>
                </div>
              )}

              {/* Request time off — one card; pick the Type first (Off day / Emergency / Half day) */}
              <div className="mb-3 rounded-card bg-card p-4 shadow-card">
                <button onClick={() => setShowReq((v) => !v)} className="flex w-full items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] bg-accent-weak text-accent"><Icon name="sun" size={15} /></span><span className="text-[15px] font-semibold text-ink">Request time off</span><span className="ml-auto text-lg leading-none text-ink-3">{showReq ? '−' : '+'}</span>
                </button>
                {showReq && (
                  <div className="mt-3 space-y-2">
                    <label className="block text-xs text-ink-2">Type <span className="text-bad">*</span>
                      <select value={reqType} onChange={(e) => { setReqType(e.target.value as 'off' | 'em' | 'half' | 'mc'); setReqMsg(null); }} className="mt-0.5 block w-full rounded-md border border-accent bg-accent-weak px-2 py-1.5 text-sm font-semibold text-accent">
                        <option value="off">Off day (Annual Leave)</option>
                        <option value="em">Emergency leave (Annual Leave)</option>
                        <option value="half">Half day (Annual Leave)</option>
                        <option value="mc">MC (Sick Leave)</option>
                      </select>
                    </label>
                    <div className="rounded-md bg-warn-soft px-3 py-2 text-xs text-warn">
                      {reqType === 'off' ? 'Plan ahead — the date must be at least 2 days from today. Confirm with a supervisor first.'
                        : reqType === 'em' ? 'For a sudden absence today — inform your supervisor first; the office records the day.'
                        : reqType === 'mc' ? 'Log it now — you can upload the medical certificate later. Dates can be in the past. No supervisor needed.'
                        : 'Morning or afternoon off — the date can be today. Confirm with a supervisor first.'}
                    </div>
                    {leave && (reqType === 'mc'
                      ? (leave.mc_left <= 0
                          ? <div className="rounded-md bg-bad-soft px-3 py-2 text-xs text-bad">You&rsquo;ve used all {leave.mc_ent} paid MC days this year — extra sick days may be <b>unpaid</b>.</div>
                          : <div className="text-xs text-ink-3">Paid MC left: <b className="text-ink-2">{leave.mc_left}</b> of {leave.mc_ent}</div>)
                      : (leave.annual_left <= 0
                          ? <div className="rounded-md bg-bad-soft px-3 py-2 text-xs text-bad">You&rsquo;ve used all {leave.annual_ent} annual-leave days this year — this may be <b>unpaid</b> (the office decides).</div>
                          : <div className="text-xs text-ink-3">Annual leave left: <b className="text-ink-2">{leave.annual_left}</b> of {leave.annual_ent}</div>)
                    )}
                    {reqType !== 'mc' && (
                      <label className="block text-xs text-ink-2">Supervisor you informed <span className="text-bad">*</span>
                        <select value={reqSup} onChange={(e) => setReqSup(e.target.value)} className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm">
                          <option value="">Select a supervisor…</option>
                          {supervisors.map((s) => <option key={s.email} value={s.email}>{s.name ?? s.email}</option>)}
                        </select>
                        {supervisors.length === 0 && <span className="mt-1 block text-xs text-ink-3">No supervisors are set up yet — ask the office.</span>}
                      </label>
                    )}
                    {reqType === 'half' && (
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => setReqHalf('AM')} className={`rounded-md border px-2 py-1.5 text-xs font-medium ${reqHalf === 'AM' ? 'border-line bg-accent-weak text-accent' : 'border-line text-ink-2'}`}>Morning · 9:30–1:30</button>
                        <button onClick={() => setReqHalf('PM')} className={`rounded-md border px-2 py-1.5 text-xs font-medium ${reqHalf === 'PM' ? 'border-line bg-accent-weak text-accent' : 'border-line text-ink-2'}`}>Afternoon · 1:30–6:00</button>
                      </div>
                    )}
                    {reqType === 'em' ? (
                      <div className="rounded-md border border-line bg-ink/[0.03] px-3 py-2 text-xs text-ink-2">For today — {fmtDate(klDatePlus(0))}</div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-xs text-ink-2">From
                          <input type="date" value={reqFrom} min={reqType === 'off' ? klDatePlus(2) : reqType === 'half' ? klDatePlus(0) : undefined} onChange={(e) => setReqFrom(e.target.value)} className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm" />
                        </label>
                        <label className="text-xs text-ink-2">To
                          <input type="date" value={reqTo} min={reqFrom || (reqType === 'off' ? klDatePlus(2) : reqType === 'half' ? klDatePlus(0) : undefined)} onChange={(e) => setReqTo(e.target.value)} className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm" />
                        </label>
                      </div>
                    )}
                    <label className="block text-xs text-ink-2">{reqType === 'em' ? 'Reason ' : reqType === 'mc' ? 'Note (optional)' : 'Reason (optional)'}{reqType === 'em' && <span className="text-bad">*</span>}
                      <input value={reqReason} onChange={(e) => setReqReason(e.target.value)} placeholder={reqType === 'em' ? 'e.g. sick, family emergency, accident' : reqType === 'mc' ? 'e.g. clinic name' : 'e.g. family matters'} className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm" />
                    </label>
                    {reqType !== 'half' && (
                      <label className="block text-xs text-ink-2">{reqType === 'mc' ? <>MC certificate (photo / PDF) <span className="text-ink-3">— optional now, you can upload it later</span></> : 'Attach a photo / PDF (optional) — e.g. MC, funeral certificate'}
                        <input type="file" accept="image/*,application/pdf" onChange={(e) => setReqFile(e.target.files?.[0] ?? null)} className="mt-0.5 block w-full text-sm text-ink-2 file:mr-3 file:rounded-md file:border-0 file:bg-ink/5 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-ink-2" />
                      </label>
                    )}
                    {reqFile && reqType !== 'half' && <div className="text-xs text-good">Attached: {reqFile.name}</div>}
                    <button onClick={submitReq} disabled={readOnly || reqBusy || (reqType !== 'mc' && !reqSup)} className="w-full rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
                      {reqBusy ? 'Sending…' : reqType === 'off' ? 'Request off day' : reqType === 'em' ? 'Report absence' : reqType === 'mc' ? 'Submit MC' : 'Request half day'}
                    </button>
                    {reqMsg && (
                      <div className={`rounded-md border border-line p-2 text-sm ${reqMsg.kind === 'ok' ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>{reqMsg.text}</div>
                    )}
                  </div>
                )}
              </div>

              {/* My off-day requests — staff see their own request status (pending / approved / rejected) */}
              {myOff.length > 0 && (
                <div className="mb-3 rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="sun" title="My off-day requests" />
                  <div className="mt-2 space-y-1.5">
                    {myOff.map((r) => (
                      <div key={r.id} className="text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-ink-2">{r.date_from === r.date_to ? fmtDate(r.date_from) : `${fmtDate(r.date_from)} – ${fmtDate(r.date_to)}`}</div>
                            {r.reason && <div className="truncate text-xs text-ink-3">{r.reason}</div>}
                            {r.file_path && <div className="text-xs text-ink-3">Photo attached ✓</div>}
                          </div>
                          <span className={offStatusChip(r.status)}>{offStatusLabel(r.status)}</span>
                        </div>
                        {r.review_note && (
                          <div className={`mt-1 rounded-md px-2 py-1 text-xs ${(r.status || '').toLowerCase() === 'rejected' ? 'bg-bad-soft text-bad' : 'bg-good-soft text-good'}`}>
                            {(r.status || '').toLowerCase() === 'rejected' ? 'Reason: ' : 'Note: '}{r.review_note}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* My emergency reports */}
              {myEm.length > 0 && (
                <div className="mb-3 rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="bell" title="My emergency reports" />
                  <div className="mt-2 space-y-1.5">
                    {myEm.map((r) => (
                      <div key={r.id} className="flex items-center justify-between gap-2 text-sm">
                        <div className="min-w-0">
                          <div className="text-ink-2">{fmtDate(r.absent_date)}</div>
                          <div className="truncate text-xs text-ink-3">{r.reason}{r.file_path ? ' · photo ✓' : ''}</div>
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${r.status === 'handled' ? 'bg-good-soft text-good' : 'bg-warn-soft text-warn'}`}>{r.status === 'handled' ? 'Recorded' : r.status === 'awaiting_proof' ? 'Proof needed' : 'Sent'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* My half-day requests */}
              {myHalf.length > 0 && (
                <div className="mb-3 rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="clock" title="My half-day requests" />
                  <div className="mt-2 space-y-1.5">
                    {myHalf.map((r) => (
                      <div key={r.id} className="text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-ink-2">
                              <span className="mr-1 rounded bg-accent-weak px-1.5 py-0.5 text-xs font-medium text-accent">{r.half}</span>
                              {r.date_from === r.date_to ? fmtDate(r.date_from) : `${fmtDate(r.date_from)} – ${fmtDate(r.date_to)}`}
                            </div>
                            {r.reason && <div className="truncate text-xs text-ink-3">{r.reason}</div>}
                          </div>
                          <span className={offStatusChip(r.status)}>{offStatusLabel(r.status)}</span>
                        </div>
                        {r.review_note && (
                          <div className={`mt-1 rounded-md px-2 py-1 text-xs ${(r.status || '').toLowerCase() === 'rejected' ? 'bg-bad-soft text-bad' : 'bg-good-soft text-good'}`}>
                            {(r.status || '').toLowerCase() === 'rejected' ? 'Reason: ' : 'Note: '}{r.review_note}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Request salary advance */}
              <div className="mb-3 rounded-card bg-card p-4 shadow-card">
                <button onClick={() => setShowAdv((v) => !v)} className="flex w-full items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] bg-accent-weak text-accent"><Icon name="wallet" size={15} /></span><span className="text-[15px] font-semibold text-ink">Request salary advance</span><span className="ml-auto text-lg leading-none text-ink-3">{showAdv ? '−' : '+'}</span>
                </button>
                {showAdv && (
                  <div className="mt-3 space-y-2 text-sm">
                    {advLimit && (
                      <div className="rounded-md bg-ink/[0.03] px-3 py-2 text-xs text-ink-2">Max this month: <span className="font-semibold text-ink">{rm(advLimit.cap)}</span> · {advLimit.eligible_days} day{advLimit.eligible_days === 1 ? '' : 's'}{advLimit.absent_days > 0 ? ` (15 − ${advLimit.absent_days} absent)` : ''}</div>
                    )}
                    {advLimit && !advLimit.eligible_today ? (
                      <div className="rounded-md border border-line bg-warn-soft px-3 py-2 text-xs text-warn">Advances can be requested from the 15th of the month onward.</div>
                    ) : advLimit && advLimit.already_requested ? (
                      <div className="rounded-md border border-line bg-warn-soft px-3 py-2 text-xs text-warn">You already have an advance request this month.</div>
                    ) : (
                      <>
                        <label className="block text-xs text-ink-2">Amount (RM)
                          <input type="number" inputMode="decimal" value={advAmount} onChange={(e) => setAdvAmount(e.target.value)} placeholder="e.g. 500" className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm" />
                        </label>
                        <label className="block text-xs text-ink-2">Reason (optional)
                          <input value={advReason} onChange={(e) => setAdvReason(e.target.value)} placeholder="e.g. medical bill" className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm" />
                        </label>
                        <button onClick={submitAdv} disabled={readOnly || advBusy} className="w-full rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">{advBusy ? 'Sending…' : 'Request advance'}</button>
                      </>
                    )}
                    {advMsg && <div className={`rounded-md border border-line p-2 text-sm ${advMsg.kind === 'ok' ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>{advMsg.text}</div>}
                  </div>
                )}
              </div>

              {/* My advance requests */}
              {myAdv.length > 0 && (
                <div className="mb-3 rounded-card bg-card p-4 shadow-card">
                  <CardHead icon="wallet" title="My advance requests" />
                  <div className="mt-2 space-y-1.5">
                    {myAdv.map((r) => (
                      <div key={r.id} className="text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-ink-2">{rm(r.amount)}{r.reason ? ` · ${r.reason}` : ''}</div>
                            {r.status === 'approved' && r.credit_by && <div className="text-xs text-good">credited by {fmtDate(r.credit_by)}</div>}
                          </div>
                          <span className={offStatusChip(r.status)}>{offStatusLabel(r.status)}</span>
                        </div>
                        {r.review_note && (
                          <div className={`mt-1 rounded-md px-2 py-1 text-xs ${(r.status || '').toLowerCase() === 'rejected' ? 'bg-bad-soft text-bad' : 'bg-good-soft text-good'}`}>
                            {(r.status || '').toLowerCase() === 'rejected' ? 'Reason: ' : 'Note: '}{r.review_note}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

            </div>
          )}

          {/* MY DETAILS — staff view/edit their own personal info (position & start date are read-only) */}
          {tab === 'details' && profile && (
            <div className="rounded-card bg-card p-4 shadow-card">
              <CardHead icon="user" title="My details" meta={!editProfile ? (
                <button onClick={readOnly ? undefined : () => { setPf(profile); setProfileMsg(null); setEditProfile(true); }}
                  disabled={readOnly}
                  title={readOnly ? 'Staff edit this from their own login' : undefined}
                  className="shrink-0 rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent-weak disabled:opacity-40">
                  Edit
                </button>
              ) : undefined} />

              {/* Read-only — set by management */}
              <div className="mt-3 grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-line bg-ink/[0.03] px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wide text-ink-3">Position</div>
                  <div className="text-sm font-semibold text-ink-2">{profile.position || '—'}</div>
                </div>
                <div className="rounded-lg border border-line bg-ink/[0.03] px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wide text-ink-3">Start date</div>
                  <div className="text-sm font-semibold text-ink-2">{profile.start_date || '—'}</div>
                </div>
              </div>
              <div className="mt-1 text-[11px] text-ink-3">Position and start date are set by management.</div>

              {!editProfile ? (
                /* Compact summary */
                <div className="mt-3 space-y-1.5 text-sm">
                  <ProfileRow label="Name" value={profile.full_name} />
                  <ProfileRow label="Phone" value={profile.phone} />
                  <ProfileRow label="Bank account" value={profile.bank_account_no ? `${profile.bank_name ? profile.bank_name + ' · ' : ''}${profile.bank_account_no}` : ''} />
                  <ProfileRow label="Emergency contact" value={profile.emergency_phone ? `${profile.emergency_name ? profile.emergency_name + ' · ' : ''}${profile.emergency_phone}` : ''} />
                </div>
              ) : (
                /* Full editable form */
                <div className="mt-3 space-y-3">
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Personal</div>
                    <ProfileRow label="Full name" value={pf.full_name} />
                    <p className="text-xs text-ink-3">To change your name, ask the office.</p>
                    <div className="grid grid-cols-2 gap-2">
                      <ProfileField label="Nationality" value={pf.nationality} onChange={(v) => setPf((p) => ({ ...p, nationality: v }))} />
                      <ProfileField label="NRIC" value={pf.nric} onChange={(v) => setPf((p) => ({ ...p, nric: v }))} />
                      <ProfileField label="Date of birth" type="date" value={pf.dob} onChange={(v) => setPf((p) => ({ ...p, dob: v }))} />
                      <ProfileSelect label="Gender" value={pf.gender} onChange={(v) => setPf((p) => ({ ...p, gender: v }))} options={['Male', 'Female']} />
                      <ProfileSelect label="Race" value={pf.race} onChange={(v) => setPf((p) => ({ ...p, race: v }))} options={['Malay', 'Chinese', 'Indian', 'Other']} />
                      <ProfileSelect label="Ability status" value={pf.ability_status} onChange={(v) => setPf((p) => ({ ...p, ability_status: v }))} options={['Non-disabled', 'Disabled']} />
                      <ProfileSelect label="Marital status" value={pf.marital_status} onChange={(v) => setPf((p) => ({ ...p, marital_status: v }))} options={['Single', 'Married', 'Divorced/Widowed']} />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Contact</div>
                    <ProfileField label="Phone" value={pf.phone} onChange={(v) => setPf((p) => ({ ...p, phone: v }))} />
                    <ProfileField label="Address" value={pf.address} onChange={(v) => setPf((p) => ({ ...p, address: v }))} />
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Emergency contact</div>
                    <ProfileField label="Name" value={pf.emergency_name} onChange={(v) => setPf((p) => ({ ...p, emergency_name: v }))} />
                    <div className="grid grid-cols-2 gap-2">
                      <ProfileField label="Phone" value={pf.emergency_phone} onChange={(v) => setPf((p) => ({ ...p, emergency_phone: v }))} />
                      <ProfileField label="Relationship" value={pf.emergency_relationship} onChange={(v) => setPf((p) => ({ ...p, emergency_relationship: v }))} />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Bank</div>
                    <ProfileSelect label="Salary payment method" value={pf.salary_payment_method} onChange={(v) => setPf((p) => ({ ...p, salary_payment_method: v }))} options={['Cheque', 'Bank Transfer', 'Cash']} />
                    <ProfileField label="Bank name" value={pf.bank_name} onChange={(v) => setPf((p) => ({ ...p, bank_name: v }))} />
                    <ProfileField label="Account holder name" value={pf.bank_account_name} onChange={(v) => setPf((p) => ({ ...p, bank_account_name: v }))} />
                    <ProfileField label="Account no." value={pf.bank_account_no} onChange={(v) => setPf((p) => ({ ...p, bank_account_no: v }))} />
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Statutory IDs</div>
                    <div className="grid grid-cols-3 gap-2">
                      <ProfileField label="EPF No" value={pf.epf_no} onChange={(v) => setPf((p) => ({ ...p, epf_no: v }))} />
                      <ProfileField label="SOCSO No" value={pf.socso_no} onChange={(v) => setPf((p) => ({ ...p, socso_no: v }))} />
                      <ProfileField label="EIS No" value={pf.eis_no} onChange={(v) => setPf((p) => ({ ...p, eis_no: v }))} />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button onClick={() => { setPf(profile); setEditProfile(false); setProfileMsg(null); }} disabled={profileBusy}
                      className="rounded-lg border border-line py-2.5 text-sm font-semibold text-ink-2 hover:bg-ink/5 disabled:opacity-50">
                      Cancel
                    </button>
                    <button onClick={saveProfile} disabled={profileBusy}
                      className="rounded-lg bg-accent py-2.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50">
                      {profileBusy ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              )}

              {profileMsg && (
                <div className={`mt-3 rounded-md border border-line p-2 text-sm ${profileMsg.kind === 'ok' ? 'bg-good-soft text-good' : 'bg-bad-soft text-bad'}`}>{profileMsg.text}</div>
              )}
            </div>
          )}

          {/* HOLIDAYS — the year's public holidays; managed in Settings, read live here */}
          {tab === 'holidays' && (
            <div className="rounded-card bg-card p-4 shadow-card">
              <CardHead icon="calendar" title="Public holidays" meta={<span className="rounded-full bg-ink/5 px-2 py-0.5 text-[11px] font-semibold text-ink-2">{new Date(Date.now() + 8 * 3600e3).getUTCFullYear()}</span>} />
              <p className="mt-1 text-xs text-ink-3"><span className="font-medium text-good">Closed</span> = you&rsquo;re off, paid. <span className="font-medium text-warn">Open</span> = shop working that day.</p>
              {holByDate.length === 0 ? (
                <div className="mt-3 text-xs text-ink-3">No public holidays set yet.</div>
              ) : (
                <div className="mt-3 divide-y divide-line">
                  {holByDate.map((h) => {
                    const eff = h.handling === 'swap' && h.swap_to_date ? h.swap_to_date : h.holiday_date;
                    const past = eff < klDatePlus(0);
                    const chip = h.handling === 'open' ? 'bg-warn-soft text-warn' : h.handling === 'swap' ? 'bg-accent-weak text-accent' : 'bg-good-soft text-good';
                    const label = h.handling === 'open' ? 'Open' : h.handling === 'swap' ? 'Moved' : 'Closed';
                    return (
                      <div key={h.id} className={`flex items-center justify-between gap-2 py-2 ${past ? 'opacity-45' : ''}`}>
                        <div className="min-w-0">
                          <div className="text-sm text-ink"><span className="tabular-nums text-ink-2">{fmtHolDay(eff)}</span> · {h.name}</div>
                          {h.handling === 'swap' && h.swap_to_date && <div className="text-[11px] text-ink-3">moved from {fmtHolDay(h.holiday_date)}</div>}
                        </div>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${chip}`}>{label}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DailyRow({ d }: { d: DayRow }) {
  const label =
    d.status === 'PRESENT' ? (d.check_in_kl ? `${fmtTime(d.check_in_kl)}${d.check_out_kl ? ' – ' + fmtTime(d.check_out_kl) : ''}` : 'Present')
    : d.status === 'HOME' ? 'Home (WFH)'
    : d.status === 'ABSENT' ? 'Absent'
    : d.status === 'OFFDAY' ? 'Off day'
    : d.status === 'MC' ? 'MC'
    : d.status === 'PH' ? 'Public holiday'
    : d.status === 'OFF' ? 'Rest day'
    : d.status;
  const tone =
    d.status === 'ABSENT' ? 'text-bad'
    : d.status === 'PRESENT' ? 'text-ink-2'
    : d.status === 'HOME' ? 'text-good'
    : 'text-ink-2';
  const dd = new Date(d.day);
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-1.5">
      <span className="text-xs text-ink-2">{dd.toLocaleDateString('en-MY', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
      <span className={`text-right text-xs ${tone}`}>
        {label}
        {d.half && <span className="ml-1 rounded bg-accent-weak px-1 text-[10px] text-accent">½{d.half}</span>}
        {(d.late_min ?? 0) > 0 && <span className="ml-1 rounded bg-warn-soft px-1 text-[10px] font-medium text-warn">{d.late_min}m late</span>}
      </span>
    </div>
  );
}

function ProfileRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="shrink-0 text-ink-2">{label}</span>
      <span className={`min-w-0 truncate text-right ${value ? 'text-ink-2' : 'text-ink-3'}`}>{value || 'not set'}</span>
    </div>
  );
}

function ProfileField({ label, value, onChange, type = 'text' }: { label: string; value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <label className="block text-xs text-ink-2">{label}
      <input type={type} value={value} onChange={(e) => onChange(e.target.value)} className="mt-0.5 block w-full rounded-md border border-line px-2 py-1.5 text-sm" />
    </label>
  );
}

function ProfileSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: string[] }) {
  return (
    <label className="block text-xs text-ink-2">{label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="mt-0.5 block w-full rounded-md border border-line bg-card px-2 py-1.5 text-sm">
        <option value="">—</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );
}

// Section header used across the check-in cards: an accent icon chip + a clear title,
// with an optional right-aligned meta (year pill, month nav, download button). This is the
// single change that gives the page its typographic hierarchy — titles read as headings.
function CardHead({ icon, title, meta }: { icon: IconName; title: string; meta?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center gap-2.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[9px] bg-accent-weak text-accent"><Icon name={icon} size={15} /></span>
      <h2 className="text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
      {meta != null && <div className="ml-auto shrink-0">{meta}</div>}
    </div>
  );
}

function PerfStat({ label, value, bad, tone }: { label: string; value: string; bad?: boolean; tone?: 'amber' | 'rose' }) {
  const box = bad ? (tone === 'rose' ? 'bg-bad-soft' : 'bg-warn-soft') : 'bg-ink/[0.04]';
  const val = bad ? (tone === 'rose' ? 'text-bad' : 'text-warn') : 'text-ink';
  const lab = bad ? (tone === 'rose' ? 'text-bad' : 'text-warn') : 'text-ink-3';
  return (
    <div className={`rounded-xl px-3 py-2.5 ${box}`}>
      <div className={`text-[10.5px] font-semibold uppercase tracking-wide ${lab} ${bad ? 'opacity-80' : ''}`}>{label}</div>
      <div className={`mt-0.5 text-[17px] font-semibold ${val}`}>{value}</div>
    </div>
  );
}
