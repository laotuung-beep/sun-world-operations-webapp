import { useEffect, useState } from 'react';
import {
  collection,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase';
import type { MangId, SlotId } from '../config';
import { linesTotals, normalizeHHMM, type Entry, type EntryLines, type PauseRecord } from './model';
import type { MangSchedule } from '../report/compute';

const entriesCol = (date: string) => collection(db, 'days', date, 'entries');

/** Lý do Cloud từ chối một lần ghi, bằng tiếng Việt. */
export function writeErrorMessage(e: unknown): string {
  const code = (e as { code?: string })?.code;
  if (code === 'permission-denied') return 'không có quyền (tài khoản bị khoá / đổi máng, hoặc ngày đã chốt).';
  if (code === 'unavailable') return 'mất kết nối tới Cloud.';
  return (e as { message?: string })?.message ?? 'lỗi không rõ.';
}

function toEntry(snap: DocumentSnapshot): Entry {
  const d = snap.data({ serverTimestamps: 'none' }) ?? {};
  return {
    id: snap.id,
    date: d.date,
    slotId: d.slotId,
    mang: d.mang,
    lines: d.lines ?? {},
    status: d.status,
    createdBy: d.createdBy,
    createdByName: d.createdByName ?? '',
    createdByEmail: d.createdByEmail,
    createdAt: d.createdAt?.toDate?.() ?? null,
    clientCreatedAt: d.clientCreatedAt ?? 0,
    rejectReason: d.rejectReason,
    reviewedByName: d.reviewedByName,
    reviewedAt: d.reviewedAt?.toDate?.() ?? null,
    pendingSync: snap.metadata.hasPendingWrites,
  };
}

export interface NewEntry {
  date: string;
  slotId: SlotId;
  mang: MangId;
  lines: EntryLines;
  uid: string;
  name: string;
  email: string;
}

/**
 * Gửi một phiếu. Trả về ngay (phiếu đã nằm trong bộ nhớ trên máy); `synced` xong khi Cloud nhận,
 * bị từ chối nếu rules không cho. Mất mạng thì `synced` chờ tới khi có mạng lại.
 */
export function sendEntry(e: NewEntry): { id: string; synced: Promise<void> } {
  const ref = doc(entriesCol(e.date));
  const synced = setDoc(ref, {
    date: e.date,
    slotId: e.slotId,
    mang: e.mang,
    lines: e.lines,
    status: 'approved',
    createdBy: e.uid,
    createdByName: e.name.slice(0, 100),
    createdByEmail: e.email,
    createdAt: serverTimestamp(),
    clientCreatedAt: Date.now(),
  });
  return { id: ref.id, synced };
}

export function cancelEntry(date: string, id: string): Promise<void> {
  return updateDoc(doc(entriesCol(date), id), { status: 'cancelled', cancelledAt: serverTimestamp() });
}

export interface SaveSlotEntryParams {
  date: string;
  slotId: SlotId;
  mang: MangId;
  lines: EntryLines;
  uid: string;
  name: string;
  email: string;
  activeEntries: Entry[];
}

/**
 * Lưu hoặc cập nhật số liệu cho một khung giờ & máng:
 * - Nếu lines có tổng số chuyến > 0 và đã có phiếu: cập nhật lines trên phiếu đầu tiên, huỷ các phiếu trùng lặp.
 * - Nếu lines có tổng số chuyến > 0 và chưa có phiếu: tạo phiếu mới (approved).
 * - Nếu lines có tổng số chuyến = 0 và đã có phiếu: huỷ các phiếu active của khung giờ đó để trở về 0.
 */
export async function saveOrUpdateSlotEntry(
  params: SaveSlotEntryParams,
): Promise<{ action: 'created' | 'updated' | 'cleared'; id?: string }> {
  const { date, slotId, mang, lines, uid, name, email, activeEntries } = params;
  const isZero = linesTotals(lines).rides === 0;

  if (isZero) {
    for (const e of activeEntries) {
      await updateDoc(doc(entriesCol(date), e.id), {
        status: 'cancelled',
        cancelledAt: serverTimestamp(),
        cancelledBy: uid,
        cancelledByName: name.slice(0, 100),
      });
    }
    return { action: 'cleared' };
  }

  if (activeEntries.length > 0) {
    const target = activeEntries[0];
    await updateDoc(doc(entriesCol(date), target.id), {
      lines,
      updatedBy: uid,
      updatedByName: name.slice(0, 100),
      updatedAt: serverTimestamp(),
    });

    for (let i = 1; i < activeEntries.length; i++) {
      await updateDoc(doc(entriesCol(date), activeEntries[i].id), {
        status: 'cancelled',
        cancelledAt: serverTimestamp(),
        cancelledBy: uid,
        cancelledByName: name.slice(0, 100),
      });
    }

    return { action: 'updated', id: target.id };
  }

  const { id, synced } = sendEntry({ date, slotId, mang, lines, uid, name, email });
  await synced;
  return { action: 'created', id };
}

/** Mọi phiếu của một ngày (màn Chờ duyệt / Báo cáo). */
export function useDayEntries(date: string): { entries: Entry[] | null; error: boolean } {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setEntries(null);
    setError(false);
    return onSnapshot(
      entriesCol(date),
      { includeMetadataChanges: true },
      (snap) => setEntries(snap.docs.map(toEntry)),
      (e) => {
        console.warn('Không đọc được phiếu:', e);
        setError(true);
        setEntries([]);
      },
    );
  }, [date]);

  return { entries, error };
}

export interface Reviewer {
  uid: string;
  name: string;
}

/** Duyệt nhiều phiếu một lần (duyệt cả khung giờ). Tối đa 450 phiếu mỗi lần ghi. */
export async function approveEntries(date: string, ids: string[], by: Reviewer): Promise<void> {
  for (let i = 0; i < ids.length; i += 450) {
    const batch = writeBatch(db);
    for (const id of ids.slice(i, i + 450)) {
      batch.update(doc(entriesCol(date), id), {
        status: 'approved',
        reviewedBy: by.uid,
        reviewedByName: by.name.slice(0, 100),
        reviewedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  }
}

export function rejectEntry(date: string, id: string, reason: string, by: Reviewer): Promise<void> {
  return updateDoc(doc(entriesCol(date), id), {
    status: 'rejected',
    rejectReason: reason.slice(0, 200),
    reviewedBy: by.uid,
    reviewedByName: by.name.slice(0, 100),
    reviewedAt: serverTimestamp(),
  });
}

/** null khi chưa biết. */
export function useDayClosed(date: string): boolean | null {
  const [closed, setClosed] = useState<boolean | null>(null);
  useEffect(() => {
    setClosed(null);
    return onSnapshot(
      doc(db, 'days', date),
      (snap) => setClosed(snap.data()?.closed === true),
      () => setClosed(false),
    );
  }, [date]);
  return closed;
}

export interface Schedule extends MangSchedule {
  pauseLogs?: PauseRecord[];
  updatedByName?: string;
  updatedAt?: Date | null;
}

export const EMPTY_SCHEDULE: Schedule = { openTime: '', closeTime: '', pausedMinutes: 0, pauseLogs: [] };

function localPauseKey(date: string, mang: MangId): string {
  return `pauseLogs:${date}:${mang}`;
}

function readLocalPauseLogs(date: string, mang: MangId): PauseRecord[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(localPauseKey(date, mang)) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalPauseLogs(date: string, mang: MangId, logs: PauseRecord[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(localPauseKey(date, mang), JSON.stringify(logs));
    }
  } catch {
    // Bỏ qua nếu trình duyệt chặn localStorage
  }
}

function sanitizePauseRecord(r: PauseRecord): PauseRecord {
  const clean: PauseRecord = {
    id: String(r.id),
    category: r.category,
    startTime: String(r.startTime ?? ''),
    endTime: String(r.endTime ?? ''),
    durationMinutes: Math.max(0, Math.round(Number(r.durationMinutes) || 0)),
    note: String(r.note ?? ''),
  };
  if (r.lineScope !== undefined) clean.lineScope = r.lineScope;
  if (r.createdAt !== undefined && Number.isFinite(r.createdAt)) clean.createdAt = r.createdAt;
  if (r.createdByName !== undefined) clean.createdByName = String(r.createdByName);
  return clean;
}

export function useSchedule(date: string, mang: MangId): Schedule | null {
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  useEffect(() => {
    setSchedule(null);
    return onSnapshot(
      doc(db, 'days', date, 'schedules', String(mang)),
      (snap) => {
        const d = snap.data({ serverTimestamps: 'estimate' });
        const fromCache = snap.metadata?.fromCache ?? false;
        const cloudLogs = Array.isArray(d?.pauseLogs) ? (d.pauseLogs as PauseRecord[]) : null;
        if (cloudLogs) {
          writeLocalPauseLogs(date, mang, cloudLogs);
        } else if (d && !fromCache && (d.pausedMinutes ?? 0) === 0) {
          writeLocalPauseLogs(date, mang, []);
        }

        let logs: PauseRecord[] | undefined;
        if (cloudLogs !== null) {
          logs = cloudLogs;
        } else if (d) {
          if (fromCache) {
            const local = readLocalPauseLogs(date, mang);
            logs = local.length > 0 ? local : (d.pausedMinutes ?? 0) > 0 ? undefined : [];
          } else {
            logs = (d.pausedMinutes ?? 0) > 0 ? undefined : [];
          }
        } else {
          logs = fromCache ? readLocalPauseLogs(date, mang) : [];
        }

        setSchedule(
          d
            ? {
                openTime: d.openTime ?? '',
                closeTime: d.closeTime ?? '',
                pausedMinutes: d.pausedMinutes ?? 0,
                pauseLogs: logs,
                updatedByName: d.updatedByName,
                updatedAt: d.updatedAt?.toDate?.() ?? null,
              }
            : { ...EMPTY_SCHEDULE, pauseLogs: logs ?? [] },
        );
      },
      (e) => {
        console.warn('Không đọc được giờ chạy:', e);
        setSchedule({ ...EMPTY_SCHEDULE, pauseLogs: readLocalPauseLogs(date, mang) });
      },
    );
  }, [date, mang]);
  return schedule;
}

export async function saveSchedule(date: string, mang: MangId, s: Schedule, uid: string, name: string): Promise<void> {
  const openTime = s.openTime?.trim() ? (normalizeHHMM(s.openTime) ?? '') : '';
  const closeTime = s.closeTime?.trim() ? (normalizeHHMM(s.closeTime) ?? '') : '';
  const pausedMinutes = Math.min(720, Math.max(0, Math.round(Number(s.pausedMinutes) || 0)));
  const logs = s.pauseLogs !== undefined ? s.pauseLogs.slice(0, 100).map(sanitizePauseRecord) : undefined;

  const ref = doc(db, 'days', date, 'schedules', String(mang));
  const payload = {
    mang,
    openTime,
    closeTime,
    pausedMinutes,
    ...(logs !== undefined ? { pauseLogs: logs } : {}),
    updatedBy: uid,
    updatedByName: name.slice(0, 100),
    updatedAt: serverTimestamp(),
  };

  await setDoc(ref, payload);
  if (logs !== undefined) {
    writeLocalPauseLogs(date, mang, logs);
  }
}
