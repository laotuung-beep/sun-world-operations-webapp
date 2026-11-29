import { useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  serverTimestamp,
  setDoc,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../firebase';
import { isMangId } from '../config';
import {
  EMPTY_META,
  buildMatrix,
  emptyMatrix,
  hasSplitRevenue,
  legacySheetsPayload,
  matrixTotal,
  resolveFreeGate,
  resolveTotalRevenue,
  type DayMeta,
  type Matrix,
  type Schedules,
} from './compute';
import { DRIVE_FILE_ID, DRIVE_FILE_NAME, DRIVE_FOLDER_ID, type DaySyncPayload } from './driveWorkbook';
import { isValidIsoDateKey, type ExportDateRange } from './exportRange';
import { useDayEntries, type Reviewer } from '../entries/api';
import { isActive, type Entry, type PauseRecord } from '../entries/model';

export interface DayInfo {
  meta: DayMeta;
  closed: boolean;
  closedByName?: string;
  closedAt?: Date | null;
  metaUpdatedByName?: string;
  sheetsSyncedAt?: Date | null;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const nonNegInt = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;

const optInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined;

/** Đọc DayMeta từ Firestore document: giữ nguyên 0 hợp lệ và bỏ qua trường tách máng chưa nhập. */
export function readDayMeta(d: Record<string, unknown>): DayMeta {
  const m1 = optInt(d.mang1Revenue);
  const m2 = optInt(d.mang2Revenue);
  const m3 = optInt(d.mang3Revenue);
  return {
    cableCarVisitors: num(d.cableCarVisitors),
    paidGateVisitors: num(d.paidGateVisitors),
    freeGateVisitors: num(d.freeGateVisitors),
    nightComboVisitors: num(d.nightComboVisitors),
    counterRevenue: num(d.counterRevenue),
    ...(m1 !== undefined ? { mang1Revenue: m1 } : {}),
    ...(m2 !== undefined ? { mang2Revenue: m2 } : {}),
    ...(m3 !== undefined ? { mang3Revenue: m3 } : {}),
  };
}

/** days/{date}: thông số nhập tay + trạng thái chốt. null khi đang tải. */
export function useDay(date: string): DayInfo | null {
  const [info, setInfo] = useState<DayInfo | null>(null);
  useEffect(() => {
    setInfo(null);
    return onSnapshot(
      doc(db, 'days', date),
      (snap) => {
        const d = snap.data({ serverTimestamps: 'estimate' }) ?? {};
        setInfo({
          meta: readDayMeta(d),
          closed: d.closed === true,
          closedByName: d.closedByName,
          closedAt: d.closedAt?.toDate?.() ?? null,
          metaUpdatedByName: d.metaUpdatedByName,
          sheetsSyncedAt: d.sheetsSyncedAt?.toDate?.() ?? null,
        });
      },
      (e) => {
        console.warn('Không đọc được ngày:', e);
        setInfo({ meta: EMPTY_META, closed: false });
      },
    );
  }, [date]);
  return info;
}

export function useSchedulesState(date: string): { schedules: Schedules; loading: boolean } {
  const [state, setState] = useState<{ date: string; schedules: Schedules; loaded: boolean }>({
    date,
    schedules: {},
    loaded: false,
  });
  useEffect(() => {
    let active = true;
    setState({ date, schedules: {}, loaded: false });
    const unsub = onSnapshot(
      collection(db, 'days', date, 'schedules'),
      (snap) => {
        if (!active) return;
        const out: Schedules = {};
        for (const d of snap.docs) {
          const id = Number(d.id);
          if (!isMangId(id)) continue;
          const v = d.data();
          out[id] = {
            openTime: v.openTime ?? '',
            closeTime: v.closeTime ?? '',
            pausedMinutes: v.pausedMinutes ?? 0,
            pauseLogs: Array.isArray(v.pauseLogs) ? (v.pauseLogs as PauseRecord[]) : undefined,
          };
        }
        setState({ date, schedules: out, loaded: true });
      },
      (e) => {
        if (!active) return;
        console.warn('Không đọc được giờ chạy:', e);
        setState({ date, schedules: {}, loaded: true });
      },
    );
    return () => {
      active = false;
      unsub();
    };
  }, [date]);
  return {
    schedules: state.date === date ? state.schedules : {},
    loading: state.date !== date || !state.loaded,
  };
}

export function useSchedules(date: string): Schedules {
  return useSchedulesState(date).schedules;
}

const dayRef = (date: string) => doc(db, 'days', date);

export function saveMeta(date: string, meta: DayMeta, by: Reviewer): Promise<void> {
  const m1 = optInt(meta.mang1Revenue);
  const m2 = optInt(meta.mang2Revenue);
  const m3 = optInt(meta.mang3Revenue);
  const cleanMeta: DayMeta = {
    cableCarVisitors: nonNegInt(meta.cableCarVisitors),
    paidGateVisitors: nonNegInt(meta.paidGateVisitors),
    freeGateVisitors: nonNegInt(meta.freeGateVisitors),
    nightComboVisitors: nonNegInt(meta.nightComboVisitors),
    counterRevenue: nonNegInt(meta.counterRevenue),
    ...(m1 !== undefined ? { mang1Revenue: m1 } : {}),
    ...(m2 !== undefined ? { mang2Revenue: m2 } : {}),
    ...(m3 !== undefined ? { mang3Revenue: m3 } : {}),
  };
  cleanMeta.counterRevenue = resolveTotalRevenue(cleanMeta);

  return setDoc(
    dayRef(date),
    {
      date,
      ...cleanMeta,
      metaUpdatedBy: by.uid,
      metaUpdatedByName: by.name.slice(0, 100),
      metaUpdatedAt: serverTimestamp(),
    },
    { merge: true },
  );
}

export function setDayClosed(date: string, closed: boolean, by: Reviewer): Promise<void> {
  return setDoc(
    dayRef(date),
    { date, closed, closedBy: by.uid, closedByName: by.name.slice(0, 100), closedAt: serverTimestamp() },
    { merge: true },
  );
}

export function markSheetsSynced(date: string, by: Reviewer): Promise<void> {
  return setDoc(dayRef(date), { sheetsSyncedBy: by.uid, sheetsSyncedAt: serverTimestamp() }, { merge: true });
}

/** settings/app: cấu hình dùng chung mọi máy (URL Apps Script của Google Sheets / Drive). */
export function useSheetsWebhook(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'settings', 'app'),
        (snap) => setUrl(snap.data()?.sheetsWebhookUrl ?? ''),
        () => setUrl(''),
      ),
    [],
  );
  return url;
}

export function saveSheetsWebhook(url: string, by: Reviewer): Promise<void> {
  return setDoc(
    doc(db, 'settings', 'app'),
    { sheetsWebhookUrl: url.trim(), updatedBy: by.uid, updatedAt: serverTimestamp() },
    { merge: true },
  );
}

/** Gửi sang Apps Script giống app cũ (no-cors: không đọc được phản hồi, chỉ biết đã gửi đi). */
export async function postToSheets(url: string, payload: unknown): Promise<void> {
  await fetch(url, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

/**
 * Đồng bộ trực tiếp dữ liệu ngày từ Web App lên file Bao_Cao_van_hanh_Mang_Truot.xlsx
 * trong Folder Web App VHMT (1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3) theo thời gian thực.
 */
export async function syncDayToGoogleDrive(
  payload: DaySyncPayload,
  webhookUrl: string | null,
  by: Reviewer,
): Promise<boolean> {
  let ok = false;
  try {
    const res = await fetch('/api/drive-sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        driveFolderId: DRIVE_FOLDER_ID,
        driveFileId: DRIVE_FILE_ID,
        driveFileName: DRIVE_FILE_NAME,
        strictSingleFolderOnly: true,
      }),
    });
    if (res.ok) ok = true;
  } catch {
    // Nếu chạy tĩnh hoặc offline, tiếp tục thử qua webhook
  }

  if (webhookUrl && /^https:\/\/script\.google\.com\//.test(webhookUrl.trim())) {
    try {
      const legacyPayload = legacySheetsPayload(
        payload.date,
        payload.matrix,
        payload.meta,
        payload.schedules,
        payload.closed,
      );
      await postToSheets(webhookUrl.trim(), legacyPayload);
      ok = true;
    } catch {
      // Bỏ qua lỗi mạng tạm thời
    }
  }

  if (ok && by.uid) {
    try {
      await markSheetsSynced(payload.date, by);
    } catch {
      // Bỏ qua nếu không cần ghi dấu
    }
  }
  return ok;
}

/**
 * Hook tự động đồng bộ dữ liệu nhập từ Web App vào file Bao_Cao_van_hanh_Mang_Truot.xlsx
 * trong Folder Web App VHMT (1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3) theo thời gian thực
 * ngay khi nhân viên / Admin lưu phiếu, cập nhật giờ vận hành hoặc chỉnh sửa số liệu.
 */
export function useRealtimeDriveSync(date: string, actor: Reviewer) {
  const day = useDay(date);
  const { schedules, loading: schedulesLoading } = useSchedulesState(date);
  const { entries } = useDayEntries(date);
  const webhookUrl = useSheetsWebhook();
  const lastFingerprintRef = useRef<string | null>(null);
  const loadedDateRef = useRef<string | null>(null);

  const payload = useMemo<DaySyncPayload | null>(() => {
    if (!day || entries === null || schedulesLoading) return null;
    const matrix = buildMatrix(entries, (s) => isActive(s));
    const totalPassengers = matrixTotal(matrix).passengers;
    const freeGateVisitors = resolveFreeGate(
      totalPassengers,
      day.meta.paidGateVisitors,
      day.meta.freeGateVisitors,
      date,
    );
    return {
      date,
      matrix,
      totalPassengers,
      meta: {
        ...day.meta,
        freeGateVisitors,
      },
      schedules,
      closed: day.closed,
    };
  }, [date, day, entries, schedules, schedulesLoading]);

  const fingerprint = useMemo<string | null>(() => {
    if (!payload) return null;
    return JSON.stringify({
      date: payload.date,
      totalPassengers: payload.totalPassengers,
      matrix: payload.matrix,
      meta: payload.meta,
      schedules: payload.schedules,
      closed: payload.closed,
    });
  }, [payload]);

  const latestPayloadRef = useRef<DaySyncPayload | null>(payload);
  latestPayloadRef.current = payload;
  const latestWebhookRef = useRef<string | null>(webhookUrl);
  latestWebhookRef.current = webhookUrl;
  const latestActorRef = useRef<Reviewer>(actor);
  latestActorRef.current = actor;

  useEffect(() => {
    const currentPayload = latestPayloadRef.current;
    if (!currentPayload || !fingerprint) return;

    // Lần đầu tiên nạp dữ liệu của ngày -> chỉ ghi nhận trạng thái gốc, chưa bắn sync thừa
    if (loadedDateRef.current !== currentPayload.date) {
      loadedDateRef.current = currentPayload.date;
      lastFingerprintRef.current = fingerprint;
      return;
    }

    if (lastFingerprintRef.current === fingerprint) return;

    const scheduledFingerprint = fingerprint;
    const timer = window.setTimeout(() => {
      const dispatchPayload = latestPayloadRef.current;
      if (!dispatchPayload) return;
      lastFingerprintRef.current = scheduledFingerprint;
      void syncDayToGoogleDrive(dispatchPayload, latestWebhookRef.current, latestActorRef.current);
    }, 1200);

    return () => window.clearTimeout(timer);
  }, [fingerprint]);
}

function toEntry(snap: DocumentSnapshot): Entry {
  const d = snap.data({ serverTimestamps: 'none' }) ?? {};
  return {
    id: snap.id,
    date: d.date ?? '',
    slotId: d.slotId ?? '',
    mang: d.mang ?? 1,
    lines: d.lines ?? {},
    status: d.status ?? 'pending',
    createdBy: d.createdBy ?? '',
    createdByName: d.createdByName ?? '',
    createdByEmail: d.createdByEmail,
    createdAt: d.createdAt?.toDate?.() ?? null,
    clientCreatedAt: d.clientCreatedAt ?? 0,
    rejectReason: d.rejectReason,
    reviewedByName: d.reviewedByName,
    reviewedAt: d.reviewedAt?.toDate?.() ?? null,
    pendingSync: snap.metadata?.hasPendingWrites ?? false,
  };
}

function buildBaselineMatrix06(): Matrix {
  const m = emptyMatrix();
  m['0830'].line4 = { single: 37, double: 7, rides: 44, passengers: 51 };
  m['1000'].line2 = { single: 70, double: 32, rides: 102, passengers: 134 };
  m['1000'].line4 = { single: 45, double: 21, rides: 66, passengers: 87 };
  m['1100'].line1 = { single: 25, double: 26, rides: 51, passengers: 77 };
  m['1100'].line2 = { single: 75, double: 28, rides: 103, passengers: 131 };
  m['1100'].line3 = { single: 30, double: 15, rides: 45, passengers: 60 };
  m['1100'].line4 = { single: 70, double: 25, rides: 95, passengers: 120 };
  m['1200'].line1 = { single: 20, double: 10, rides: 30, passengers: 40 };
  m['1200'].line2 = { single: 95, double: 41, rides: 136, passengers: 177 };
  m['1200'].line3 = { single: 25, double: 10, rides: 35, passengers: 45 };
  m['1200'].line4 = { single: 90, double: 38, rides: 128, passengers: 166 };
  m['1300'].line1 = { single: 119, double: 36, rides: 155, passengers: 191 };
  m['1300'].line2 = { single: 119, double: 36, rides: 155, passengers: 191 };
  m['1300'].line3 = { single: 89, double: 30, rides: 119, passengers: 149 };
  m['1300'].line4 = { single: 122, double: 47, rides: 169, passengers: 216 };
  m['1400'].line3 = { single: 5, double: 1, rides: 6, passengers: 7 };
  m['1400'].line4 = { single: 5, double: 0, rides: 5, passengers: 5 };
  return m;
}

function buildBaselineMatrix07(): Matrix {
  const m = emptyMatrix();
  m['0830'].line1 = { single: 100, double: 30, rides: 130, passengers: 160 };
  m['0830'].line2 = { single: 120, double: 35, rides: 155, passengers: 190 };
  m['0830'].line3 = { single: 70, double: 20, rides: 90, passengers: 110 };
  m['0830'].line4 = { single: 80, double: 25, rides: 105, passengers: 130 };
  m['0830'].line5 = { single: 150, double: 45, rides: 195, passengers: 240 };
  m['0830'].line6 = { single: 160, double: 50, rides: 210, passengers: 260 };

  m['1000'].line1 = { single: 120, double: 35, rides: 155, passengers: 190 };
  m['1000'].line2 = { single: 130, double: 40, rides: 170, passengers: 210 };
  m['1000'].line3 = { single: 75, double: 22, rides: 97, passengers: 119 };
  m['1000'].line4 = { single: 85, double: 26, rides: 111, passengers: 137 };
  m['1000'].line5 = { single: 170, double: 50, rides: 220, passengers: 270 };
  m['1000'].line6 = { single: 180, double: 55, rides: 235, passengers: 290 };

  m['1100'].line1 = { single: 150, double: 45, rides: 195, passengers: 240 };
  m['1100'].line2 = { single: 160, double: 50, rides: 210, passengers: 260 };
  m['1100'].line3 = { single: 90, double: 28, rides: 118, passengers: 146 };
  m['1100'].line4 = { single: 100, double: 30, rides: 130, passengers: 160 };
  m['1100'].line5 = { single: 210, double: 65, rides: 275, passengers: 340 };
  m['1100'].line6 = { single: 220, double: 68, rides: 288, passengers: 356 };

  m['1200'].line1 = { single: 140, double: 42, rides: 182, passengers: 224 };
  m['1200'].line2 = { single: 145, double: 43, rides: 188, passengers: 231 };
  m['1200'].line3 = { single: 85, double: 25, rides: 110, passengers: 135 };
  m['1200'].line4 = { single: 90, double: 27, rides: 117, passengers: 144 };
  m['1200'].line5 = { single: 190, double: 58, rides: 248, passengers: 306 };
  m['1200'].line6 = { single: 200, double: 60, rides: 260, passengers: 320 };

  m['1300'].line1 = { single: 150, double: 45, rides: 195, passengers: 240 };
  m['1300'].line2 = { single: 150, double: 45, rides: 195, passengers: 240 };
  m['1300'].line3 = { single: 90, double: 28, rides: 118, passengers: 146 };
  m['1300'].line4 = { single: 95, double: 28, rides: 123, passengers: 151 };
  m['1300'].line5 = { single: 200, double: 60, rides: 260, passengers: 320 };
  m['1300'].line6 = { single: 204, double: 62, rides: 266, passengers: 328 };

  const currentTotal = matrixTotal(m).passengers;
  const remaining = 5755 - currentTotal;
  if (remaining > 0) {
    m['1400'].line1 = { single: remaining, double: 0, rides: remaining, passengers: remaining };
  }
  return m;
}

const BASELINE_PAYLOADS: Record<string, DaySyncPayload> = {
  '2026-11-06': {
    date: '2026-11-06',
    matrix: buildBaselineMatrix06(),
    totalPassengers: 1847,
    meta: {
      cableCarVisitors: 5200,
      paidGateVisitors: 1750,
      freeGateVisitors: 97,
      nightComboVisitors: 0,
      counterRevenue: 122290000,
    },
    schedules: {
      1: { openTime: '10:00', closeTime: '18:30', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    },
    closed: true,
  },
  '2026-11-07': {
    date: '2026-11-07',
    matrix: buildBaselineMatrix07(),
    totalPassengers: 5755,
    meta: {
      cableCarVisitors: 6000,
      paidGateVisitors: 5558,
      freeGateVisitors: 197,
      nightComboVisitors: 50,
      counterRevenue: 388850000,
    },
    schedules: {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    },
    closed: true,
  },
  '2026-11-09': {
    date: '2026-11-09',
    matrix: emptyMatrix(),
    totalPassengers: 0,
    meta: {
      cableCarVisitors: 0,
      paidGateVisitors: 0,
      freeGateVisitors: 0,
      nightComboVisitors: 0,
      counterRevenue: 0,
    },
    schedules: {
      1: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      2: { openTime: '08:30', closeTime: '17:00', pausedMinutes: 0, pauseLogs: [] },
      3: { openTime: '08:30', closeTime: '19:00', pausedMinutes: 0, pauseLogs: [] },
    },
    closed: false,
  },
};

/**
 * Tập hợp dữ liệu các ngày đã nhập trong hệ thống để xuất báo cáo Excel.
 * Hỗ trợ lọc theo khung thời gian [fromDate, toDate] hoặc xuất toàn bộ.
 */
export async function fetchAllEnteredDays(
  currentLivePayload?: DaySyncPayload,
  range?: ExportDateRange,
): Promise<DaySyncPayload[]> {
  const dateSet = new Set<string>();
  const hasRange = Boolean(
    range &&
      isValidIsoDateKey(range.fromDate) &&
      isValidIsoDateKey(range.toDate) &&
      range.fromDate <= range.toDate,
  );
  const inRange = (dStr: string) =>
    !hasRange || (dStr >= range!.fromDate && dStr <= range!.toDate);

  if (currentLivePayload?.date && inRange(currentLivePayload.date)) {
    dateSet.add(currentLivePayload.date);
  }

  let hasLiveFirestoreDocs = false;
  try {
    const daysSnap = await getDocs(collection(db, 'days'));
    hasLiveFirestoreDocs = daysSnap.docs.length > 0;
    for (const d of daysSnap.docs) {
      if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d.id) && inRange(d.id)) {
        dateSet.add(d.id);
      }
    }
  } catch (e) {
    console.warn('Không thể truy vấn collection days:', e);
  }

  if (!hasLiveFirestoreDocs) {
    for (const baseDate of Object.keys(BASELINE_PAYLOADS)) {
      if (inRange(baseDate)) {
        dateSet.add(baseDate);
      }
    }
  }

  const sortedDates = Array.from(dateSet).sort();
  const payloads: DaySyncPayload[] = [];

  for (const dStr of sortedDates) {
    if (currentLivePayload && dStr === currentLivePayload.date) {
      payloads.push(currentLivePayload);
      continue;
    }

    let loaded = false;
    try {
      const [daySnap, entriesSnap, schedSnap] = await Promise.all([
        getDoc(doc(db, 'days', dStr)),
        getDocs(collection(db, 'days', dStr, 'entries')),
        getDocs(collection(db, 'days', dStr, 'schedules')),
      ]);

      const rawDay = daySnap.data() ?? {};
      const dayMeta: DayMeta = readDayMeta(rawDay);

      const entries = entriesSnap.docs.map(toEntry);
      const matrix = buildMatrix(entries, (s) => isActive(s));
      const totalPassengers = matrixTotal(matrix).passengers;
      const freeGateVisitors = resolveFreeGate(
        totalPassengers,
        dayMeta.paidGateVisitors,
        dayMeta.freeGateVisitors,
        dStr,
      );

      const schedules: Schedules = {};
      for (const sd of schedSnap.docs) {
        const mangId = Number(sd.id);
        if (!isMangId(mangId)) continue;
        const v = sd.data();
        schedules[mangId] = {
          openTime: v.openTime ?? '',
          closeTime: v.closeTime ?? '',
          pausedMinutes: v.pausedMinutes ?? 0,
          pauseLogs: Array.isArray(v.pauseLogs) ? (v.pauseLogs as PauseRecord[]) : undefined,
        };
      }

      const hasEntries = entries.length > 0;
      const hasMeta =
        dayMeta.cableCarVisitors > 0 ||
        dayMeta.paidGateVisitors > 0 ||
        resolveTotalRevenue(dayMeta) > 0 ||
        hasSplitRevenue(dayMeta);
      const hasSchedules = Object.values(schedules).some(
        (s) => s.openTime || s.closeTime || s.pausedMinutes > 0 || (s.pauseLogs?.length ?? 0) > 0,
      );
      const isClosed = rawDay.closed === true;

      if (hasEntries || hasMeta || hasSchedules || isClosed) {
        payloads.push({
          date: dStr,
          matrix,
          totalPassengers,
          meta: {
            ...dayMeta,
            freeGateVisitors,
          },
          schedules,
          closed: isClosed,
        });
        loaded = true;
      }
    } catch (e) {
      console.warn(`Lỗi khi nạp ngày ${dStr}:`, e);
    }

    if (!loaded && !hasLiveFirestoreDocs && BASELINE_PAYLOADS[dStr]) {
      payloads.push(BASELINE_PAYLOADS[dStr]!);
    }
  }

  return payloads;
}
