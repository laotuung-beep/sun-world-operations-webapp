import { useEffect, useMemo, useState } from 'react';
import { FileSpreadsheet, FileText, LoaderCircle, Smartphone, TableProperties, Users } from 'lucide-react';
import { toast } from 'sonner';
import { useActor, useAuth } from './auth/AuthProvider';
import { canManageUsers, type Access } from './auth/access';
import { isMangId, type MangId, type SlotId } from './config';
import { dateKeyVN, isMondayVN, mondayExportRemindKey } from './time';
import { AppShell, type MenuItem, type Tab } from './components/AppShell';
import { ReportActionsMenu } from './components/ReportActionsMenu';
import { LoginScreen } from './screens/LoginScreen';
import { PendingScreen } from './screens/PendingScreen';
import { UsersScreen } from './screens/UsersScreen';
import { StaffEntryScreen } from './screens/staff/StaffEntryScreen';
import { MatrixScreen } from './screens/review/MatrixScreen';
import { ReportScreen } from './screens/report/ReportScreen';
import { saveSheetsWebhook, useRealtimeDriveSync, useSheetsWebhook } from './report/api';
import { DRIVE_FOLDER_URL } from './report/driveWorkbook';
import { writeErrorMessage } from './entries/api';

type TabId = 'entry' | 'matrix' | 'report' | 'users';

const BASE_TABS: Tab<TabId>[] = [
  { id: 'entry', label: 'Nhập liệu', icon: Smartphone },
  { id: 'matrix', label: 'Ma Trận Giờ', icon: TableProperties },
  { id: 'report', label: 'Báo Cáo Ca', icon: FileText },
];

export default function App() {
  const { loading, user, access } = useAuth();

  if (loading) {
    return (
      <div className="min-h-dvh grid place-items-center text-slate-500">
        <LoaderCircle className="w-7 h-7 animate-spin" />
      </div>
    );
  }
  if (!user || !access) return <LoginScreen />;
  if (access.kind === 'pending') return <PendingScreen />;
  return <Workspace access={access} />;
}

const TAB_KEY = 'mt_tab';
const MANG_KEY = 'mt_mang';

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* chế độ ẩn danh: bỏ qua */
  }
}

function Workspace({ access }: { access: Access }) {
  const { profile } = useAuth();
  const actor = useActor();
  const webhook = useSheetsWebhook();
  const admin = canManageUsers(access);
  const [current, setCurrent] = useState<TabId>(() => {
    const saved = readLocal(TAB_KEY) as TabId | null;
    return saved && (BASE_TABS.some((t) => t.id === saved) || (saved === 'users' && admin)) ? saved : 'entry';
  });
  const [date, setDate] = useState(() => dateKeyVN());
  const [selectedSlot, setSelectedSlot] = useState<SlotId | null>(null);
  const [mang, setMang] = useState<MangId>(() => {
    const saved = Number(readLocal(MANG_KEY));
    return isMangId(saved) ? saved : isMangId(profile?.mang) ? profile.mang : 1;
  });

  // Đồng bộ tự động theo thời gian thực lên file Bao_Cao_van_hanh_Mang_Truot.xlsx trong Folder Web App VHMT
  useRealtimeDriveSync(date, actor);

  const today = dateKeyVN();
  const isMonday = isMondayVN() || isMondayVN(new Date(`${date}T12:00:00+07:00`));
  const [mondayExportDone, setMondayExportDone] = useState<boolean>(() => readLocal(mondayExportRemindKey(today)) === '1');

  useEffect(() => writeLocal(TAB_KEY, current), [current]);
  useEffect(() => writeLocal(MANG_KEY, String(mang)), [mang]);

  // Thông báo định kỳ vào Thứ 2 hàng tuần cho Admin để tải dữ liệu từ nút "Xuất Báo cáo" tại tab Báo Cáo Ca
  useEffect(() => {
    if (!admin || !isMonday || mondayExportDone) return;
    const toastId = toast.info('📅 Nhắc lịch Thứ 2 hàng tuần (Admin): Tải dữ liệu báo cáo về máy', {
      description: 'Vào tab Báo Cáo Ca và nhấn nút "Xuất Báo cáo" để tải file Bao_Cao_van_hanh_Mang_Truot.xlsx về máy.',
      duration: 12000,
      action: {
        label: 'Đến Báo Cáo Ca',
        onClick: () => setCurrent('report'),
      },
    });
    return () => {
      toast.dismiss(toastId);
    };
  }, [admin, isMonday, mondayExportDone]);

  const tabs = useMemo<Tab<TabId>[]>(
    () =>
      BASE_TABS.map((t) =>
        t.id === 'report' && admin && isMonday && !mondayExportDone
          ? { ...t, badge: true }
          : t,
      ),
    [admin, isMonday, mondayExportDone],
  );

  const menu: MenuItem[] = admin
    ? [
        { label: 'Tài khoản (duyệt Gmail)', icon: Users, onClick: () => setCurrent('users') },
        {
          label: 'Folder Google Drive (Web App VHMT)',
          icon: FileSpreadsheet,
          onClick: () => {
            window.open(DRIVE_FOLDER_URL, '_blank', 'noopener,noreferrer');
          },
        },
        {
          label: 'Webhook đồng bộ Drive / Sheets',
          icon: FileSpreadsheet,
          onClick: () => {
            const url = window.prompt(
              'URL Web App của Google Apps Script đồng bộ vào Folder Web App VHMT (1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3):',
              webhook ?? '',
            );
            if (url === null) return;
            if (url && !/^https:\/\/script\.google\.com\//.test(url.trim())) {
              toast.error('URL phải bắt đầu bằng https://script.google.com/');
              return;
            }
            saveSheetsWebhook(url, actor).then(
              () => toast.success('Đã lưu cấu hình đồng bộ Google Drive cho mọi máy.'),
              (e) => toast.error(`Không lưu được: ${writeErrorMessage(e)}`),
            );
          },
        },
      ]
    : [];

  return (
    <AppShell
      tabs={tabs}
      current={current}
      onChange={setCurrent}
      date={date}
      onDateChange={setDate}
      menu={menu}
      leading={current === 'report' ? <ReportActionsMenu /> : undefined}
    >
      <div key={current} className="animate-tab-fade">
        {current === 'entry' && (
          <StaffEntryScreen
            key={`${mang}:${date}`}
            date={date}
            mang={mang}
            onChangeMang={setMang}
            selectedSlotId={selectedSlot}
            onSelectSlotId={setSelectedSlot}
          />
        )}
        {current === 'matrix' && (
          <MatrixScreen
            date={date}
            onSelectSlot={(slotId, mangId) => {
              if (mangId) setMang(mangId);
              setSelectedSlot(slotId);
              setCurrent('entry');
            }}
          />
        )}
        {current === 'report' && (
          <ReportScreen
            date={date}
            onGoMatrix={() => setCurrent('matrix')}
            showMondayExportAlert={admin && isMonday && !mondayExportDone}
            onMondayExportCompleted={() => {
              writeLocal(mondayExportRemindKey(today), '1');
              setMondayExportDone(true);
            }}
          />
        )}
        {current === 'users' && admin && <UsersScreen />}
      </div>
    </AppShell>
  );
}
