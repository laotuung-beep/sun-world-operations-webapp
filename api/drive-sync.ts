import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import {
  DRIVE_FILE_ID,
  DRIVE_FILE_NAME,
  DRIVE_FOLDER_ID,
  reconcileClosedDaysWithoutCounterRevenue,
  upsertDayIntoExcelWorkbook,
  type DaySyncPayload,
} from '../src/report/driveWorkbook';
import { isValidIsoDateKey } from '../src/report/exportRange';

const execFileAsync = promisify(execFile);

export interface DriveSyncRequestBody extends DaySyncPayload {
  driveFolderId?: string;
  driveFileId?: string;
  driveFileName?: string;
  strictSingleFolderOnly?: boolean;
  reconcileFromDate?: string;
  reconcileToDate?: string;
}

export interface DriveSyncDeps {
  accessToken?: string;
  readLocalBuffer?: (filePath: string) => Buffer | null;
  writeLocalBuffer?: (filePath: string, buf: Buffer) => void;
  fileExists?: (filePath: string) => boolean;
  downloadDriveBuffer?: (fileId: string, token?: string) => Promise<Buffer | null>;
  uploadDriveBuffer?: (fileId: string, buf: Buffer, token?: string) => Promise<boolean>;
  runGdriveCliUpdate?: (fileId: string, filePath: string) => Promise<void>;
}

export interface DriveSyncResult {
  synced: true;
  mode: 'drive-api' | 'gdrive-cli' | 'local-workbook';
  source: 'drive-live' | 'local-template' | 'new-workbook';
  fileId: string;
  folderId: string;
  reconciledDates: number;
}

async function execGdrive(args: string[], options: { timeout: number }): Promise<void> {
  try {
    await execFileAsync('gdrive', args, options);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (process.platform === 'win32' && code === 'ENOENT') {
      await execFileAsync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'gdrive', ...args], options);
      return;
    }
    throw err;
  }
}

export async function defaultDownloadDriveBuffer(fileId: string, token?: string): Promise<Buffer | null> {
  if (token) {
    try {
      const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        return Buffer.from(await res.arrayBuffer());
      }
    } catch {
      // Fallback sang gdrive CLI hoặc template cục bộ
    }
  }

  let tmpDir: string | null = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-drive-'));
    const tmpFile = path.join(tmpDir, DRIVE_FILE_NAME);
    await execGdrive(['readonly', 'download', fileId, '--out', tmpFile], {
      timeout: 25_000,
    });
    if (fs.existsSync(tmpFile)) {
      return fs.readFileSync(tmpFile);
    }
    const firstXlsx = fs.readdirSync(tmpDir).find((f) => f.endsWith('.xlsx'));
    if (firstXlsx) {
      return fs.readFileSync(path.join(tmpDir, firstXlsx));
    }
  } catch {
    // Môi trường không cài gdrive CLI hoặc offline
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Bỏ qua lỗi dọn dẹp thư mục tạm
      }
    }
  }
  return null;
}

async function defaultUploadDriveBuffer(fileId: string, buf: Buffer, token?: string): Promise<boolean> {
  if (!token) return false;
  try {
    const uploadRes = await fetch(
      `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        },
        body: new Uint8Array(buf),
      },
    );
    return uploadRes.ok;
  } catch {
    return false;
  }
}

export async function syncDriveWorkbook(
  body: DriveSyncRequestBody,
  deps: DriveSyncDeps = {},
): Promise<DriveSyncResult> {
  // Ràng buộc nghiêm ngặt: chỉ lưu tại Folder Web App VHMT (1ZJjwdvmZs9znHacv0z8zLz39KNy4MrZ3)
  if (body.driveFolderId && body.driveFolderId !== DRIVE_FOLDER_ID) {
    throw new Error(`Forbidden folder ID: chỉ được phép lưu tại Folder Web App VHMT (${DRIVE_FOLDER_ID}).`);
  }
  if (body.driveFileId && body.driveFileId !== DRIVE_FILE_ID) {
    throw new Error(`Forbidden file ID: chỉ được phép cập nhật file ${DRIVE_FILE_NAME} (${DRIVE_FILE_ID}).`);
  }
  if (!body.date || !isValidIsoDateKey(body.date)) {
    throw new Error('Invalid date: ngày đồng bộ phải có định dạng YYYY-MM-DD.');
  }

  const publicFile = path.resolve(process.cwd(), 'public', DRIVE_FILE_NAME);
  const token = deps.accessToken ?? process.env.GOOGLE_DRIVE_ACCESS_TOKEN;

  const readLocalBuffer =
    deps.readLocalBuffer ??
    ((p: string) => (fs.existsSync(p) ? fs.readFileSync(p) : null));
  const writeLocalBuffer =
    deps.writeLocalBuffer ??
    ((p: string, b: Buffer) => {
      fs.writeFileSync(p, b);
    });
  const fileExists = deps.fileExists ?? ((p: string) => fs.existsSync(p));
  const downloadDriveBuffer = deps.downloadDriveBuffer ?? defaultDownloadDriveBuffer;
  const uploadDriveBuffer = deps.uploadDriveBuffer ?? defaultUploadDriveBuffer;
  const runGdriveCliUpdate =
    deps.runGdriveCliUpdate ??
    (async (fileId: string, filePath: string) => {
      await execGdrive(['mutate', 'update', fileId, filePath, '--json'], { timeout: 25_000 });
    });

  // 1. Ưu tiên tải bản live mới nhất trên Google Drive để bảo toàn toàn bộ dữ liệu lịch sử
  const driveBuf = await downloadDriveBuffer(DRIVE_FILE_ID, token);
  const localBuf = driveBuf ? null : readLocalBuffer(publicFile);

  const wb = new ExcelJS.Workbook();
  let source: DriveSyncResult['source'] = 'new-workbook';
  if (driveBuf) {
    await wb.xlsx.load(new Uint8Array(driveBuf).buffer);
    source = 'drive-live';
  } else if (localBuf) {
    await wb.xlsx.load(new Uint8Array(localBuf).buffer);
    source = 'local-template';
  }

  // 2. Cập nhật ngày hiện tại (bảo toàn dữ liệu lịch sử H/I/J/K, B, C, dòng nối tiếp)
  //    và tự động chèn / đối chiếu toàn bộ ngày trống lịch & ngày không vận hành thành 'SLOSE' trên cả 3 sheet
  upsertDayIntoExcelWorkbook(wb, body, { preserveHistorical: true });
  const reconciledDates = reconcileClosedDaysWithoutCounterRevenue(wb, {
    fromDate: body.reconcileFromDate,
    toDate: body.reconcileToDate,
    fillMissingDates: true,
  });

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());

  let wroteLocal = false;
  try {
    writeLocalBuffer(publicFile, buffer);
    wroteLocal = true;
  } catch {
    // Môi trường serverless read-only filesystem (EROFS): bỏ qua ghi file nội bộ
  }

  // 3. Đẩy lên Google Drive (Drive API v3 hoặc gdrive CLI)
  if (token || deps.uploadDriveBuffer) {
    const uploaded = await uploadDriveBuffer(DRIVE_FILE_ID, buffer, token);
    if (uploaded) {
      return {
        synced: true,
        mode: 'drive-api',
        source,
        fileId: DRIVE_FILE_ID,
        folderId: DRIVE_FOLDER_ID,
        reconciledDates,
      };
    }
  }

  if (deps.runGdriveCliUpdate || (wroteLocal && fileExists(publicFile))) {
    try {
      await runGdriveCliUpdate(DRIVE_FILE_ID, publicFile);
      return {
        synced: true,
        mode: 'gdrive-cli',
        source,
        fileId: DRIVE_FILE_ID,
        folderId: DRIVE_FOLDER_ID,
        reconciledDates,
      };
    } catch {
      // Nếu chạy trên môi trường không có gdrive CLI
    }
  }

  if (!wroteLocal) {
    throw new Error('Không thể đồng bộ Google Drive (upload thất bại) và không thể ghi file cục bộ (read-only filesystem).');
  }

  return {
    synced: true,
    mode: 'local-workbook',
    source,
    fileId: DRIVE_FILE_ID,
    folderId: DRIVE_FOLDER_ID,
    reconciledDates,
  };
}

export async function handleDriveSyncPayload(body: DriveSyncRequestBody) {
  return syncDriveWorkbook(body);
}

export default async function handler(
  req: { method?: string; body?: unknown },
  res: { status: (code: number) => { json: (data: unknown) => void } },
) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  try {
    const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      res.status(400).json({ error: 'Invalid request body: expected JSON object.' });
      return;
    }
    const result = await handleDriveSyncPayload(parsed as DriveSyncRequestBody);
    res.status(200).json(result);
  } catch (e) {
    const msg = (e as Error).message;
    const isClientError = e instanceof SyntaxError || /^(Forbidden|Invalid date)/.test(msg);
    res.status(isClientError ? 400 : 500).json({ error: msg });
  }
}
