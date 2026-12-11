'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { useToast } from '@/components/Toast';
import LastWorkingDay, { leaverBadge, type LeaverRow, type LeaverSaved } from '@/components/LastWorkingDay';

/* ---------- Types ---------- */
type StaffBrief = {
  display_name: string | null;
  email: string;
  salary_basic: number | null;
  position: string | null;
  start_date: string | null;
  year_join: number | null;
};

type StaffFull = {
  email: string;
  full_name: string | null;
  name: string | null;

  nationality: string | null;
  nric: string | null;
  dob: string | null;

  gender: 'Male' | 'Female' | null;
  race: 'Malay' | 'Chinese' | 'Indian' | 'Other' | null;
  ability_status: 'Non-disabled' | 'Disabled' | null;
  marital_status: 'Single' | 'Married' | 'Divorced/Widowed' | null;

  phone: string | null;
  address: string | null;

  emergency_name: string | null;
  emergency_phone: string | null;
  emergency_relationship: string | null;

  salary_payment_method: 'Cheque' | 'Bank Transfer' | 'Cash' | null;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_no: string | null;

  position: string | null;
  start_date: string | null;
  employment_end_date?: string | null;
  employment_end_reason?: string | null;

  epf_no: string | null;
  socso_no: string | null;
  eis_no: string | null;

  basic_salary: number | null;

  is_admin?: boolean | null;

  // payroll flags
  archived_at?: string | null;
  login_locked_at?: string | null;
  include_in_payroll?: boolean | null;
  skip_payroll?: boolean | null; // DB trigger keeps this in sync
  salary_based_on_attendance?: boolean | null;

  epf_enabled?: boolean | null;
  socso_enabled?: boolean | null;
  eis_enabled?: boolean | null;

  track_attendance?: boolean | null;
};

type NewEmployee = {
  email: string;
  full_name: string;
  position: string;
  start_date: string;
  basic_salary: string;
  is_admin: boolean;

  // new toggles
  include_in_payroll: boolean;
  salary_based_on_attendance: boolean;
  epf_enabled: boolean;
  socso_enabled: boolean;
  eis_enabled: boolean;
};

const POSITION_OPTIONS = ['Owner', 'Manager', 'Office', 'Supervisor', 'Mechanic', 'Mechanic 2', 'Mechanic 3', 'Part-time', 'Temporary', 'Trainer', 'Other branch'];

function rm(n?: number | null) {
  const v = Number(n ?? 0);
  return `RM ${v.toFixed(2)}`;
}

type OffbSummary = {
  name: string; basic_salary: number; employment_end_date: string | null; already_archived: boolean;
  proration: { worked_days: number; month_days: number; suggested_base: number } | null;
  unpaid_commission: { invoices: number; sales: number };
  advances_to_settle: { count: number; amount: number };
  error?: string;
};

export default function EmployeesPage() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean>(false); // can open Employees (position grants 'employees')
  const [isOwner, setIsOwner] = useState<boolean>(false); // full owner — gates the destructive Delete

  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<StaffBrief[]>([]);
  const [leaveDirty, setLeaveDirty] = useState(false); // a last working day was typed but not saved
  const [board, setBoard] = useState<Record<string, LeaverRow>>({}); // people with a last working day, by email
  const [q, setQ] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);

  // editor
  const [openEmail, setOpenEmail] = useState<string | null>(null);
  const [model, setModel] = useState<StaffFull | null>(null);
  const [saving, setSaving] = useState(false);
  // Snapshot of the ORIGINAL pay-relevant fields when the editor opens, so a position/contact-only
  // save can skip the expensive payroll rebuild (that heavy rebuild is what froze the Save button).
  const origPayrollRef = useRef<{ basic: number; inc: boolean; sba: boolean; epf: boolean; socso: boolean; eis: boolean; trk: boolean } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const [editIsAdmin, setEditIsAdmin] = useState<boolean>(false);

  // NEW editor toggles
  const [editIncludeInPayroll, setEditIncludeInPayroll] = useState<boolean>(true);
  const [editSalaryBasedOnAttendance, setEditSalaryBasedOnAttendance] = useState<boolean>(true);
  const [editEpfEnabled, setEditEpfEnabled] = useState<boolean>(true);
  const [editSocsoEnabled, setEditSocsoEnabled] = useState<boolean>(true);
  const [editEisEnabled, setEditEisEnabled] = useState<boolean>(true);
  const [editTrackAttendance, setEditTrackAttendance] = useState<boolean>(true);

  // offboarding: final-pay / settlement summary (loaded on demand for an existing staff)
  const [offb, setOffb] = useState<OffbSummary | null>(null);
  const [offbBusy, setOffbBusy] = useState(false);
  const loadOffb = async (email: string) => {
    setOffbBusy(true);
    const { data } = await supabase.rpc('offboard_summary', { p_email: email });
    setOffb((data ?? null) as OffbSummary);
    setOffbBusy(false);
  };

  // add employee drawer
  const [addOpen, setAddOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addMsg, setAddMsg] = useState<string | null>(null);
  const toast = useToast();

  const today = new Date().toISOString().slice(0, 10);
  const [newEmp, setNewEmp] = useState<NewEmployee>({
    email: '',
    full_name: '',
    position: '',
    start_date: today,
    basic_salary: '0.00',
    is_admin: false,

    include_in_payroll: true,
    salary_based_on_attendance: true,
    epf_enabled: true,
    socso_enabled: true,
    eis_enabled: true,
  });

  // Auth + admin gate
  useEffect(() => {
    let cleanup: (() => void) | undefined;

    (async () => {
      const { data } = await supabase.auth.getSession();
      const ok = !!data.session;
      setAuthed(ok);

      if (ok) {
        const { data: a } = await supabase.rpc('my_access');
        const acc = (a ?? {}) as Record<string, boolean>;
        const canEmp = !!acc.employees;
        setIsAdmin(canEmp);
        setIsOwner(!!acc.owner);
        if (!canEmp) {
          window.location.href = '/';
          return;
        }
      }

      const sub = supabase.auth.onAuthStateChange(async () => {
        const { data } = await supabase.auth.getSession();
        const ok2 = !!data.session;
        setAuthed(ok2);

        if (ok2) {
          const { data: a } = await supabase.rpc('my_access');
          const acc = (a ?? {}) as Record<string, boolean>;
          const canEmp = !!acc.employees;
          setIsAdmin(canEmp);
          setIsOwner(!!acc.owner);
          if (!canEmp) {
            window.location.href = '/';
            return;
          }
        } else {
          setIsAdmin(false);
          setIsOwner(false);
        }
      });

      cleanup = () => sub.data.subscription.unsubscribe();
    })();

    return () => cleanup && cleanup();
  }, []);

  const load = async () => {
    setLoading(true);
    setMsg(null);

    // Admin list via RPC
    const { data, error } = await supabase.rpc('get_staff_brief_active');

    if (error) {
      setMsg(`Load failed: ${error.message}`);
      setRows([]);
      setLoading(false);
      return;
    }

    const list = ((data ?? []) as StaffBrief[]).slice().sort((a, b) => {
      const an = (a.display_name ?? a.email).toLowerCase();
      const bn = (b.display_name ?? b.email).toLowerCase();
      return an.localeCompare(bn);
    });

    setRows(list);
    setLoading(false);
  };

  const loadArchived = async () => {
    setLoading(true);
    setMsg(null);
    const { data, error } = await supabase
      .from('staff')
      .select('email, full_name, name, position, basic_salary, start_date')
      .not('archived_at', 'is', null)
      .order('full_name');
    if (error) {
      setMsg(`Load failed: ${error.message}`);
      setRows([]);
      setLoading(false);
      return;
    }
    const list = ((data ?? []) as Array<{ email: string; full_name: string | null; name: string | null; position: string | null; basic_salary: number | null; start_date: string | null }>)
      .map((r) => ({
        display_name: r.full_name ?? r.name,
        email: r.email,
        salary_basic: r.basic_salary,
        position: r.position,
        start_date: r.start_date,
        year_join: r.start_date ? Number(r.start_date.slice(0, 4)) : null,
      })) as StaffBrief[];
    setRows(list);
    setLoading(false);
  };

  const loadBoard = async () => {
    const { data } = await supabase.rpc('leaver_board');
    const next: Record<string, LeaverRow> = {};
    ((data ?? []) as LeaverRow[]).forEach((r) => { next[r.email.toLowerCase()] = r; });
    setBoard(next);
  };

  const reloadList = async () => {
    await Promise.all([showArchived ? loadArchived() : load(), loadBoard()]);
  };

  useEffect(() => {
    if (authed && isAdmin) reloadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed, isAdmin, showArchived]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter(
      (r) =>
        (r.display_name ?? '').toLowerCase().includes(term) ||
        r.email.toLowerCase().includes(term) ||
        (r.position ?? '').toLowerCase().includes(term)
    );
  }, [rows, q]);

  const openEditor = async (email: string) => {
    if (!isAdmin) return;
    setMsg(null);
    setOpenEmail(email);

    const { data, error } = await supabase.from('staff').select('*').eq('email', email).maybeSingle();

    if (error) {
      setMsg(`Load employee failed: ${error.message}`);
      setModel(null);
      return;
    }

    const row = (data ?? null) as StaffFull | null;
    setModel(row);
    setOffb(null); // clear any prior staff's offboarding summary

    // Sync local toggles with DB row (coalesce for safety)
    setEditIsAdmin(!!row?.is_admin);

    setEditIncludeInPayroll(row?.include_in_payroll ?? true);
    setEditSalaryBasedOnAttendance(row?.salary_based_on_attendance ?? true);

    setEditEpfEnabled(row?.epf_enabled ?? true);
    setEditSocsoEnabled(row?.socso_enabled ?? true);
    setEditEisEnabled(row?.eis_enabled ?? true);
    setEditTrackAttendance(row?.track_attendance ?? true);

    origPayrollRef.current = {
      basic: Number(row?.basic_salary ?? 0),
      inc: row?.include_in_payroll ?? true,
      sba: row?.salary_based_on_attendance ?? true,
      epf: row?.epf_enabled ?? true,
      socso: row?.socso_enabled ?? true,
      eis: row?.eis_enabled ?? true,
      trk: row?.track_attendance ?? true,
    };
  };

  const save = async () => {
    if (!model) return;
    if (!isAdmin) {
      setMsg('Not allowed.');
      return;
    }
    if (leaveDirty) {
      toast.error('You changed the last working day but didn\'t save it. Press "Save last day", or change it back.');
      return;
    }

    setSaving(true);
    setMsg(null);

    try {
      const payload: Partial<StaffFull> = {
        ...model,
        full_name: emptyToNull(model.full_name) ?? emptyToNull(model.name),
        nationality: emptyToNull(model.nationality),
        nric: emptyToNull(model.nric),
        dob: emptyToNull(model.dob),
        phone: emptyToNull(model.phone),
        address: emptyToNull(model.address),
        emergency_name: emptyToNull(model.emergency_name),
        emergency_phone: emptyToNull(model.emergency_phone),
        emergency_relationship: emptyToNull(model.emergency_relationship),
        salary_payment_method: emptyToNull(model.salary_payment_method),
        bank_name: emptyToNull(model.bank_name),
        bank_account_name: emptyToNull(model.bank_account_name),
        bank_account_no: emptyToNull(model.bank_account_no),
        position: emptyToNull(model.position),
        start_date: emptyToNull(model.start_date),
        epf_no: emptyToNull(model.epf_no),
        socso_no: emptyToNull(model.socso_no),
        eis_no: emptyToNull(model.eis_no),

        is_admin: editIsAdmin,

        // NEW toggles
        include_in_payroll: !!editIncludeInPayroll,
        salary_based_on_attendance: !!editSalaryBasedOnAttendance,
        epf_enabled: !!editEpfEnabled,
        socso_enabled: !!editSocsoEnabled,
        eis_enabled: !!editEisEnabled,
        track_attendance: !!editTrackAttendance,
      };
      // Leaving is saved only by the "Leaving the company" block. Never send these from here: an old
      // open screen would undo a last working day, a lock-out or an automatic archive.
      delete payload.employment_end_date;
      delete payload.employment_end_reason;
      delete payload.archived_at;
      delete payload.login_locked_at;

      const { error: upErr } = await supabase.from('staff').update(payload).eq('email', model.email);
      if (upErr) throw upErr;

      // Only run the expensive attendance/payroll side-effects when a PAY-relevant field actually
      // changed — a position/contact-only edit now saves instantly (the payroll rebuild is what froze
      // the Save button when several employees were saved quickly).
      const o = origPayrollRef.current;
      const trkChanged  = !o || (!!editTrackAttendance !== o.trk);
      const payrollChanged = !o
        || Number(model.basic_salary ?? 0) !== o.basic
        || (!!editIncludeInPayroll !== o.inc)
        || (!!editSalaryBasedOnAttendance !== o.sba)
        || (!!editEpfEnabled !== o.epf)
        || (!!editSocsoEnabled !== o.socso)
        || (!!editEisEnabled !== o.eis)
        || trkChanged;

      // Refresh attendance for this month only if the track-attendance toggle changed
      if (trkChanged) {
        try {
          const fom = today.slice(0, 8) + '01';
          await supabase.rpc('attendance_v2_recompute', { p_from: fom, p_to: today });
        } catch { /* non-fatal */ }
      }

      // Rebuild the open payroll period only when a pay field changed (this is the heavy step)
      if (payrollChanged) {
        const { data: period, error: perErr } = await supabase
          .schema('pay_v2')
          .from('periods')
          .select('year, month, status')
          .eq('status', 'OPEN')
          .order('year', { ascending: false })
          .order('month', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (perErr) throw perErr;

        // Never an old month left open by accident: only last month, this month or later.
        const nowKL = new Date(Date.now() + 8 * 3600e3);
        const recent = !!period && period.year * 12 + period.month >= nowKL.getUTCFullYear() * 12 + nowKL.getUTCMonth();
        if (recent && period?.year && period?.month) {
          const b = await supabase.schema('pay_v2').rpc('build_period', { p_year: period.year, p_month: period.month });
          // If build_period is admin-only, this should work because page is admin gated.
          if (b.error) {
            // fallback: at least sync base + stat
            const s1 = await supabase.schema('pay_v2').rpc('sync_base_items_respect_archive', {
              p_year: period.year,
              p_month: period.month,
            });
            if (s1.error) throw s1.error;

            const s2 = await supabase.schema('pay_v2').rpc('recalc_statutories_respect_temp', {
              p_year: period.year,
              p_month: period.month,
            });
            if (s2.error) throw s2.error;
          }
        }
      }

      setMsg('Saved.');
      toast.success('Saved.');
      await reloadList();
    } catch (e: any) {
      setMsg(`Save failed: ${e.message ?? e}`);
      toast.error(`Couldn't save: ${e.message ?? e}`);
    } finally {
      setSaving(false);
    }
  };

  const openAdd = () => {
    if (!isAdmin) return;
    setAddMsg(null);
    setNewEmp({
      email: '',
      full_name: '',
      position: '',
      start_date: today,
      basic_salary: '0.00',
      is_admin: false,

      include_in_payroll: true,
      salary_based_on_attendance: true,
      epf_enabled: true,
      socso_enabled: true,
      eis_enabled: true,
    });
    setAddOpen(true);
  };

  const createEmployee = async () => {
    if (!isAdmin) {
      setAddMsg('Not allowed.');
      return;
    }

    setAddMsg(null);
    const email = newEmp.email.trim().toLowerCase();
    const name = newEmp.full_name.trim();
    const pos = newEmp.position || null;
    const start = newEmp.start_date || null;
    const salaryNum = Number(newEmp.basic_salary || 0);

    if (!email || !email.includes('@')) {
      setAddMsg('Please enter a valid email.');
      return;
    }
    if (!name) {
      setAddMsg('Please enter full name.');
      return;
    }
    if (!pos) {
      setAddMsg('Please choose a position.');
      return;
    }

    setAdding(true);
    try {
      // Guard: never silently overwrite an existing staff row. "Add" used to upsert on email,
      // so re-adding an existing (or archived) person would clobber their record.
      const { data: existing, error: exErr } = await supabase
        .from('staff').select('email, full_name, name, archived_at').eq('email', email).maybeSingle();
      if (exErr) throw exErr;
      if (existing) {
        const who = (existing.full_name || existing.name || email) as string;
        const m = existing.archived_at
          ? `${who} already uses this email but has left. Press “Show past staff”, open their name, then “Bring back”.`
          : `${who} already uses this email — edit them from the list instead of adding a new one.`;
        setAddMsg(m);
        toast.error(m);
        return; // finally{} clears the adding spinner
      }

      const payload: any = {
        email,
        full_name: name,
        position: pos,
        start_date: start,
        basic_salary: Number.isFinite(salaryNum) ? salaryNum : 0,

        archived_at: null,
        employment_end_date: null,

        include_in_payroll: !!newEmp.include_in_payroll,
        salary_based_on_attendance: !!newEmp.salary_based_on_attendance,

        epf_enabled: !!newEmp.epf_enabled,
        socso_enabled: !!newEmp.socso_enabled,
        eis_enabled: !!newEmp.eis_enabled,

        is_admin: !!newEmp.is_admin,
      };

      const res = await supabase.from('staff').insert(payload).select('email').maybeSingle();
      if (res.error) {
        // Unique-violation race (someone added the same email between the check and here).
        if ((res.error as { code?: string }).code === '23505') {
          const m = 'An employee with this email already exists — edit them instead of adding a new one.';
          setAddMsg(m); toast.error(m); return;
        }
        throw res.error;
      }

      setAddMsg('Employee added.');
      toast.success('Employee added.');
      setAddOpen(false);
      await load();
    } catch (e: any) {
      setAddMsg(`Add failed: ${e.message ?? e}`);
      toast.error(`Couldn't add: ${e.message ?? e}`);
    } finally {
      setAdding(false);
    }
  };

  const deleteEmployee = async (email: string, name: string) => {
    const typed = window.prompt(
      `This permanently deletes ${name} and ALL their data (attendance history, payroll, MC certificates, and login). This CANNOT be undone.\n\nType the email to confirm:\n${email}`
    );
    if (typed === null) return; // cancelled
    if (typed.trim().toLowerCase() !== email.toLowerCase()) {
      toast.error('Email did not match — nothing was deleted.');
      return;
    }
    setDeleting(email);
    setMsg(null);
    try {
      const tok = (await supabase.auth.getSession()).data.session?.access_token;
      const res = await fetch('/api/admin/delete-employee', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
        body: JSON.stringify({ email }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Delete failed');
      setMsg(`Permanently deleted ${name}.`);
      toast.success(`Permanently deleted ${name}.`);
      await reloadList();
    } catch (e: any) {
      setMsg(`Delete failed: ${e.message ?? e}`);
      toast.error(`Couldn't delete: ${e.message ?? e}`);
    } finally {
      setDeleting(null);
    }
  };

  function closeEditor() {
    if (saving) return;
    setOpenEmail(null);
    setModel(null);
    setMsg(null);
  }

  if (authed === false) return <main className="mx-auto max-w-6xl px-4 py-6 text-sm text-ink-2">Please sign in.</main>;
  if (authed === null || (authed && !isAdmin)) return <main className="mx-auto max-w-6xl px-4 py-6 text-sm text-ink-3">Loading…</main>;

  return (
    <main className="mx-auto max-w-7xl px-4 py-6">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Employees</h1>
        {showArchived && <span className="rounded-full bg-ink/10 px-2 py-0.5 text-xs font-medium text-ink-2">Past staff</span>}
        <div className="ml-auto flex items-center gap-2">
          <input
            className="rounded-lg border border-line px-2 py-1 text-sm w-72"
            placeholder="Search name / email / position"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button
            className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5"
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? 'Show current staff' : 'Show past staff'}
          </button>
          {!showArchived && (
            <button className="rounded-lg bg-good px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90" onClick={openAdd}>
              + Add employee
            </button>
          )}
        </div>
      </header>

      {msg && <div className="mb-3 rounded border border-accent/40 bg-accent-weak p-2 text-sm text-accent">{msg}</div>}

      <section className="overflow-x-auto">
        {loading ? (
          <div className="text-sm text-ink-2">Loading…</div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="bg-ink/5 text-left">
                <th className="border-b px-3 py-2">Name</th>
                <th className="border-b px-3 py-2">Email</th>
                <th className="border-b px-3 py-2 text-right">Basic Salary</th>
                <th className="border-b px-3 py-2">Position</th>
                <th className="border-b px-3 py-2">Year Join</th>
                <th className="border-b px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={r.email} className="hover:bg-ink/5">
                  <td className="border-b px-3 py-2">
                    <button className="text-accent hover:underline" onClick={() => openEditor(r.email)}>
                      {r.display_name ?? r.email}
                    </button>
                    {(() => {
                      const b = leaverBadge(board[r.email.toLowerCase()]);
                      return b && (
                        <span className={`ml-2 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${b.tone === 'warn' ? 'bg-warn-soft text-warn' : 'bg-ink/10 text-ink-2'}`}>{b.text}</span>
                      );
                    })()}
                  </td>
                  <td className="border-b px-3 py-2">{r.email}</td>
                  <td className="border-b px-3 py-2 text-right">{rm(r.salary_basic)}</td>
                  <td className="border-b px-3 py-2">{r.position ?? '—'}</td>
                  <td className="border-b px-3 py-2">{r.year_join ?? (r.start_date?.slice(0, 4) ?? '—')}</td>
                  <td className="border-b px-3 py-2 text-right">
                    <div className="flex justify-end gap-2">
                      <button className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2 hover:bg-ink/5" onClick={() => openEditor(r.email)}>
                        Edit
                      </button>
                      {showArchived && isOwner && (
                        <button
                          className="rounded-lg border border-rose-300 px-3 py-1.5 text-sm text-bad hover:bg-bad-soft disabled:opacity-50"
                          disabled={deleting === r.email}
                          onClick={() => deleteEmployee(r.email, r.display_name ?? r.email)}
                        >
                          {deleting === r.email ? 'Deleting…' : 'Delete'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td className="px-3 py-4 text-ink-2" colSpan={6}>
                    No employees.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </section>

      {/* ---------- EDIT DRAWER ---------- */}
      {openEmail && model && (
        <div className="fixed inset-0 z-40 bg-black/40" onClick={(e) => e.target === e.currentTarget && closeEditor()}>
          <div className="absolute right-0 top-0 h-full w-[min(720px,92vw)] overflow-y-auto bg-card shadow-xl">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <div className="min-w-0">
                <div className="truncate font-semibold">{model.full_name || model.name || model.email}</div>
                <div className="truncate text-xs text-ink-3">{model.email}</div>
              </div>
              <button className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2" onClick={closeEditor}>
                Close
              </button>
            </div>

            <div className="grid gap-6 p-4">
              {/* Access */}
              <Section title="Access">
                <p className="text-sm text-ink-2">
                  Access is set by this person&apos;s <span className="font-medium">Position</span> (below). Manage what each
                  position can open in <span className="font-medium">Settings → Access</span>.
                </p>
              </Section>

              {/* Leaving */}
              <Section title="Leaving the company">
                <div className="flex flex-col gap-3">
                  <LastWorkingDay
                    email={model.email}
                    name={model.full_name || model.name || model.email}
                    endDate={model.employment_end_date ?? null}
                    reason={model.employment_end_reason ?? null}
                    archived={!!model.archived_at}
                    lockedOut={!!model.login_locked_at}
                    board={board[model.email.toLowerCase()]}
                    onDirty={setLeaveDirty}
                    onSaved={(r: LeaverSaved) => {
                      setModel((m) => (m && {
                        ...m, employment_end_date: r.employment_end_date, employment_end_reason: r.employment_end_reason,
                        archived_at: r.archived_at, login_locked_at: r.login_locked_at, start_date: r.start_date,
                      }));
                      setOffb(null);
                      reloadList();
                    }}
                  />

                  {model.email && (
                    <div>
                      <button type="button" onClick={() => loadOffb(model.email)} className="rounded-lg border border-line px-2.5 py-1 text-xs font-medium text-ink-2 hover:bg-ink/5">
                        {offbBusy ? 'Loading…' : 'Show final-pay / settlement summary'}
                      </button>
                      {offb && !offb.error && (
                        <div className="mt-2 rounded-lg border border-line bg-ink/[0.02] p-3 text-xs text-ink-2">
                          <ul className="space-y-1">
                            {offb.proration && (
                              <li>Part-month base (if last day is mid-month): {offb.proration.worked_days}/{offb.proration.month_days} days → suggested <b>RM {Number(offb.proration.suggested_base).toFixed(2)}</b> <span className="text-ink-3">(from RM {Number(offb.basic_salary).toFixed(2)}; verify vs your divisor)</span></li>
                            )}
                            <li>Advances not yet taken from pay: <b>{offb.advances_to_settle.count}</b> (RM {Number(offb.advances_to_settle.amount).toFixed(2)}).</li>
                            <li>Commission earned, not yet paid: <b>{offb.unpaid_commission.invoices}</b> invoice(s), RM {Number(offb.unpaid_commission.sales).toFixed(2)} of their sales still unpaid — decide whether to pay out.</li>
                            <li>Also check: unused annual leave (pay out or forfeit); company property returned.</li>
                          </ul>
                        </div>
                      )}
                      {offb?.error && <div className="mt-2 text-xs text-bad">{offb.error}</div>}
                    </div>
                  )}
                </div>
              </Section>

              {/* Attendance */}
              <Section title="Attendance">
                <div className="flex items-center gap-2">
                  <input id="track-att" type="checkbox" checked={model?.position === 'Other branch' ? false : editTrackAttendance} disabled={model?.position === 'Other branch'} onChange={(e) => setEditTrackAttendance(e.target.checked)} />
                  <label htmlFor="track-att" className="text-sm">
                    Track attendance (show in Today / Report, expected to check in)
                  </label>
                </div>
                <div className="mt-1 text-xs text-ink-2">
                  {model?.position === 'Other branch'
                    ? '“Other branch” staff work off-site and don’t clock in here, so attendance tracking is always off for them — they never appear on the board or in reports.'
                    : 'Turn this OFF for the owner / managers who don’t clock in — they won’t appear on the attendance board or in reports.'}
                </div>
              </Section>

              {/* Payroll & deductions */}
              <Section title="Payroll & deductions">
                <div className="grid gap-3">
                  <div className="flex items-center gap-2">
                    <input
                      id="include-payroll"
                      type="checkbox"
                      checked={editIncludeInPayroll}
                      onChange={(e) => setEditIncludeInPayroll(e.target.checked)}
                    />
                    <label htmlFor="include-payroll" className="text-sm">
                      Include in Payroll page (and payslip)
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      id="salary-att"
                      type="checkbox"
                      checked={model?.position === 'Other branch' ? false : editSalaryBasedOnAttendance}
                      disabled={model?.position === 'Other branch'}
                      onChange={(e) => setEditSalaryBasedOnAttendance(e.target.checked)}
                    />
                    <label htmlFor="salary-att" className="text-sm">
                      Salary based on attendance (generate UNPAID deductions for absences)
                    </label>
                  </div>

                  <div className="grid gap-2 md:grid-cols-3">
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={editEpfEnabled} onChange={(e) => setEditEpfEnabled(e.target.checked)} />
                      EPF enabled
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={editSocsoEnabled} onChange={(e) => setEditSocsoEnabled(e.target.checked)} />
                      SOCSO enabled
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={editEisEnabled} onChange={(e) => setEditEisEnabled(e.target.checked)} />
                      EIS enabled
                    </label>
                  </div>

                  <div className="text-xs text-ink-2">
                    These flags must be respected by your payroll functions (statutory recalc + absent deductions).
                  </div>
                </div>
              </Section>

              {/* Personal */}
              <Section title="Personal information">
                <Grid2>
                  <Text label="Full name" value={model.full_name ?? model.name ?? ''} onChange={(v) => setModel((m) => ({ ...m!, full_name: v }))} />
                  <Text label="Nationality" value={model.nationality ?? ''} onChange={(v) => setModel((m) => ({ ...m!, nationality: v }))} />
                  <Text label="NRIC" value={model.nric ?? ''} onChange={(v) => setModel((m) => ({ ...m!, nric: v }))} />
                  <DateInput label="Date of birth" value={model.dob ?? ''} onChange={(v) => setModel((m) => ({ ...m!, dob: v }))} />
                  <Select label="Gender" value={model.gender ?? ''} onChange={(v) => setModel((m) => ({ ...m!, gender: (v || null) as any }))} options={['Male', 'Female']} />
                  <Select label="Race" value={model.race ?? ''} onChange={(v) => setModel((m) => ({ ...m!, race: (v || null) as any }))} options={['Malay', 'Chinese', 'Indian', 'Other']} />
                  <Select label="Ability status" value={model.ability_status ?? ''} onChange={(v) => setModel((m) => ({ ...m!, ability_status: (v || null) as any }))} options={['Non-disabled', 'Disabled']} />
                  <Select label="Marital status" value={model.marital_status ?? ''} onChange={(v) => setModel((m) => ({ ...m!, marital_status: (v || null) as any }))} options={['Single', 'Married', 'Divorced/Widowed']} />
                </Grid2>
              </Section>

              <Section title="Contact">
                <Grid2>
                  <Text label="Phone" value={model.phone ?? ''} onChange={(v) => setModel((m) => ({ ...m!, phone: v }))} />
                  <Text label="Address" value={model.address ?? ''} onChange={(v) => setModel((m) => ({ ...m!, address: v }))} />
                </Grid2>
              </Section>

              <Section title="Emergency contact">
                <Grid3>
                  <Text label="Name" value={model.emergency_name ?? ''} onChange={(v) => setModel((m) => ({ ...m!, emergency_name: v }))} />
                  <Text label="Phone" value={model.emergency_phone ?? ''} onChange={(v) => setModel((m) => ({ ...m!, emergency_phone: v }))} />
                  <Text label="Relationship" value={model.emergency_relationship ?? ''} onChange={(v) => setModel((m) => ({ ...m!, emergency_relationship: v }))} />
                </Grid3>
              </Section>

              <Section title="Salary payment">
                <Grid3>
                  <Select label="Method" value={model.salary_payment_method ?? ''} onChange={(v) => setModel((m) => ({ ...m!, salary_payment_method: (v || null) as any }))} options={['Cheque', 'Bank Transfer', 'Cash']} />
                  <Text label="Bank name" value={model.bank_name ?? ''} onChange={(v) => setModel((m) => ({ ...m!, bank_name: v }))} />
                  <Text label="Account holder" value={model.bank_account_name ?? ''} onChange={(v) => setModel((m) => ({ ...m!, bank_account_name: v }))} />
                  <Text label="Account no." value={model.bank_account_no ?? ''} onChange={(v) => setModel((m) => ({ ...m!, bank_account_no: v }))} />
                </Grid3>
              </Section>

              <Section title="Employment">
                <Grid3>
                  <Select label="Position" value={model.position ?? ''} onChange={(v) => setModel((m) => ({ ...m!, position: v }))} options={POSITION_OPTIONS} />
                  <DateInput label="Start date" value={model.start_date ?? ''} onChange={(v) => setModel((m) => ({ ...m!, start_date: v }))} />
                  <Money label="Basic salary" value={num(model.basic_salary)} onChange={(v) => setModel((m) => ({ ...m!, basic_salary: v }))} />
                </Grid3>
              </Section>

              <Section title="Statutory IDs">
                <Grid3>
                  <Text label="EPF No" value={model.epf_no ?? ''} onChange={(v) => setModel((m) => ({ ...m!, epf_no: v }))} />
                  <Text label="SOCSO No" value={model.socso_no ?? ''} onChange={(v) => setModel((m) => ({ ...m!, socso_no: v }))} />
                  <Text label="EIS No" value={model.eis_no ?? ''} onChange={(v) => setModel((m) => ({ ...m!, eis_no: v }))} />
                </Grid3>
              </Section>

              <div className="flex justify-end gap-2">
                <button className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2" onClick={closeEditor} disabled={saving}>
                  Cancel
                </button>
                <button
                  className="rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  onClick={save}
                  disabled={saving}
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------- ADD DRAWER ---------- */}
      {addOpen && (
        <div className="fixed inset-0 z-40 bg-black/40" onClick={(e) => e.target === e.currentTarget && setAddOpen(false)}>
          <div className="absolute right-0 top-0 h-full w-[min(560px,92vw)] overflow-y-auto bg-card shadow-xl">
            <div className="flex items-center justify-between border-b px-4 py-3">
              <div className="font-semibold">Add employee</div>
              <button className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2" onClick={() => setAddOpen(false)}>
                Close
              </button>
            </div>

            <div className="grid gap-6 p-4">
              {addMsg && <div className="rounded border border-amber-200 bg-warn-soft p-2 text-sm text-warn">{addMsg}</div>}

              <Section title="Basic details">
                <Grid2>
                  <Text label="Email" value={newEmp.email} onChange={(v) => setNewEmp((e) => ({ ...e, email: v.toLowerCase() }))} />
                  <Text label="Full name" value={newEmp.full_name} onChange={(v) => setNewEmp((e) => ({ ...e, full_name: v }))} />
                  <Select label="Position" value={newEmp.position} onChange={(v) => setNewEmp((e) => ({ ...e, position: v, ...(v === 'Other branch' ? { salary_based_on_attendance: false, include_in_payroll: false, epf_enabled: false, socso_enabled: false, eis_enabled: false } : {}) }))} options={POSITION_OPTIONS} />
                  <DateInput label="Start date" value={newEmp.start_date} onChange={(v) => setNewEmp((e) => ({ ...e, start_date: v }))} />
                  <Money label="Basic salary" value={Number(newEmp.basic_salary)} onChange={(v) => setNewEmp((e) => ({ ...e, basic_salary: String(v) }))} />

                  <div className="flex items-center gap-2">
                    <input
                      id="new-include-payroll"
                      type="checkbox"
                      checked={newEmp.include_in_payroll}
                      onChange={(e) => setNewEmp((s) => ({ ...s, include_in_payroll: e.target.checked }))}
                    />
                    <label htmlFor="new-include-payroll" className="text-sm">
                      Include in payroll page
                    </label>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      id="new-salary-att"
                      type="checkbox"
                      checked={newEmp.position === 'Other branch' ? false : newEmp.salary_based_on_attendance}
                      disabled={newEmp.position === 'Other branch'}
                      onChange={(e) => setNewEmp((s) => ({ ...s, salary_based_on_attendance: e.target.checked }))}
                    />
                    <label htmlFor="new-salary-att" className="text-sm">
                      Salary based on attendance
                    </label>
                  </div>

                  <div className="md:col-span-2 grid gap-2 md:grid-cols-3">
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={newEmp.epf_enabled}
                        onChange={(e) => setNewEmp((s) => ({ ...s, epf_enabled: e.target.checked }))}
                      />
                      EPF enabled
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={newEmp.socso_enabled}
                        onChange={(e) => setNewEmp((s) => ({ ...s, socso_enabled: e.target.checked }))}
                      />
                      SOCSO enabled
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={newEmp.eis_enabled}
                        onChange={(e) => setNewEmp((s) => ({ ...s, eis_enabled: e.target.checked }))}
                      />
                      EIS enabled
                    </label>
                  </div>

                  {newEmp.position === 'Other branch' && (
                    <div className="md:col-span-2 rounded-lg border border-line p-2 text-xs text-ink-2">
                      <b>Other branch</b> staff work off-site — they don&apos;t clock in here, so they&apos;re automatically left out of attendance tracking and absence-based salary. Payroll &amp; statutory are switched off by default; turn them back on only if you pay this person from this branch.
                    </div>
                  )}
                </Grid2>
              </Section>

              <div className="flex justify-end gap-2">
                <button className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink-2" onClick={() => setAddOpen(false)} disabled={adding}>
                  Cancel
                </button>
                <button
                  className="rounded-lg bg-good px-3.5 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
                  onClick={createEmployee}
                  disabled={adding}
                >
                  {adding ? 'Adding…' : 'Add employee'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

/* ---------- tiny UI helpers ---------- */
function emptyToNull(v: any) {
  return v === '' ? null : v;
}
function num(v: any): number {
  return typeof v === 'number' ? v : v ? Number(v) : 0;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-card bg-card shadow-card">
      <div className="border-b px-4 py-2 text-sm font-semibold">{title}</div>
      <div className="p-4">{children}</div>
    </div>
  );
}
function Grid2({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-3 md:grid-cols-2">{children}</div>;
}
function Grid3({ children }: { children: React.ReactNode }) {
  return <div className="grid gap-3 md:grid-cols-3">{children}</div>;
}
function Text({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-ink-2">{label}</label>
      <input className="w-full rounded-lg border border-line px-2 py-1 text-sm" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
function DateInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-ink-2">{label}</label>
      <input type="date" className="w-full rounded-lg border border-line px-2 py-1 text-sm" value={value || ''} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
function Select({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-ink-2">{label}</label>
      <select className="w-full rounded-lg border border-line px-2 py-1 text-sm" value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">—</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </div>
  );
}
function Money({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <div>
      <label className="mb-1 block text-xs text-ink-2">{label}</label>
      <input
        inputMode="decimal"
        className="w-full rounded-lg border border-line px-2 py-1 text-right text-sm"
        value={Number.isFinite(value) ? String(value) : ''}
        onChange={(e) => onChange(Number(e.target.value || 0))}
        placeholder="0.00"
      />
    </div>
  );
}