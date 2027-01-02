import fs from 'fs';
import path from 'path';
import { config } from '../../config';
import { buildFullCrmBackupWorkbookBuffer, FullBackupCounts } from './backupExcelService';

export interface DailyBackupRunResult {
  success: boolean;
  triggerSource: 'SCHEDULER' | 'MANUAL' | 'CLI';
  startedAtIso: string;
  finishedAtIso: string;
  dateIST: string;
  fileName: string;
  localFilePath: string;
  sizeBytes: number;
  counts: FullBackupCounts;
  driveConfigured: boolean;
  driveUploaded: boolean;
  driveFileId?: string;
  driveWebViewLink?: string;
  driveAction?: string;
  error?: string;
}

let isBackupRunning = false;
let lastBackupResult: DailyBackupRunResult | null = null;

function resolveLocalBackupDir(): string {
  const candidate = path.resolve(__dirname, '../../../data/backups');
  fs.mkdirSync(candidate, { recursive: true });
  return candidate;
}

function pruneOldLocalBackups(backupDir: string, retentionDays: number): void {
  if (!retentionDays || retentionDays <= 0) return;
  try {
    const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const files = fs.readdirSync(backupDir);
    for (const file of files) {
      if (!/^Alpha_CRM_Backup_\d{4}-\d{2}-\d{2}\.xlsx$/i.test(file)) continue;
      const fullPath = path.join(backupDir, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch (err: any) {
    console.warn('[DailyBackup] Local backup cleanup warning:', err?.message || err);
  }
}

async function postBackupToGoogleAppsScript(payload: {
  secret: string;
  folderId: string;
  fileName: string;
  mimeType: string;
  fileBase64: string;
}): Promise<{ ok: boolean; fileId?: string; webViewLink?: string; action?: string; error?: string }> {
  const webhookUrl = config.backup.driveWebhookUrl;
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 90_000);
      try {
        const response = await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8',
          },
          body: JSON.stringify(payload),
          redirect: 'follow',
          signal: controller.signal,
        });

        const rawText = await response.text();
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${rawText.slice(0, 300)}`);
        }

        let parsed: any;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          throw new Error(
            `Google Apps Script returned non-JSON response (check Web App deployment access = "Anyone"): ${rawText.slice(0, 220)}`
          );
        }

        if (!parsed || parsed.ok !== true) {
          throw new Error(parsed?.error || 'Google Apps Script rejected the backup upload');
        }

        return {
          ok: true,
          fileId: parsed.fileId,
          webViewLink: parsed.webViewLink,
          action: parsed.action || 'uploaded',
        };
      } finally {
        clearTimeout(timeout);
      }
    } catch (err: any) {
      const message = err?.name === 'AbortError' ? 'Upload timed out after 90s' : err?.message || String(err);
      if (attempt < maxAttempts) {
        console.warn(`[DailyBackup] Drive upload attempt ${attempt} failed (${message}). Retrying in 10s...`);
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      } else {
        return { ok: false, error: message };
      }
    }
  }

  return { ok: false, error: 'Upload failed after retries' };
}

export function getDailyBackupStatus() {
  return {
    enabled: config.backup.enabled,
    cronSchedule: config.backup.cronSchedule,
    timezone: config.timezone || 'Asia/Kolkata',
    driveFolderId: config.backup.driveFolderId,
    driveWebhookConfigured: Boolean(config.backup.driveWebhookUrl),
    isRunning: isBackupRunning,
    lastRun: lastBackupResult,
  };
}

/**
 * Generates the full lossless CRM Excel backup workbook, saves a local rolling copy on the server,
 * and uploads it to the configured Google Drive folder via the Google Apps Script Web App webhook.
 * Runs 24/7 on the VPS even when user laptops are powered off.
 */
export async function runAndUploadDailyCrmBackup(
  triggerSource: 'SCHEDULER' | 'MANUAL' | 'CLI' = 'SCHEDULER'
): Promise<DailyBackupRunResult> {
  if (isBackupRunning) {
    throw new Error('A CRM backup is already in progress. Please wait a few seconds and try again.');
  }

  isBackupRunning = true;
  const startedAtIso = new Date().toISOString();

  try {
    console.log(`[DailyBackup] Starting full CRM backup (trigger=${triggerSource})...`);
    const backup = await buildFullCrmBackupWorkbookBuffer(new Date());

    // 1. Always save local server archive copy (rolling 30 days)
    const backupDir = resolveLocalBackupDir();
    const localFilePath = path.join(backupDir, backup.fileName);
    fs.writeFileSync(localFilePath, backup.buffer);
    pruneOldLocalBackups(backupDir, config.backup.localRetentionDays);

    const driveConfigured = Boolean(config.backup.driveWebhookUrl);
    let driveUploaded = false;
    let driveFileId: string | undefined;
    let driveWebViewLink: string | undefined;
    let driveAction: string | undefined;
    let error: string | undefined;

    // 2. Upload date-wise workbook to Google Drive folder if webhook URL is configured
    if (driveConfigured) {
      const uploadRes = await postBackupToGoogleAppsScript({
        secret: config.backup.driveWebhookSecret,
        folderId: config.backup.driveFolderId,
        fileName: backup.fileName,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileBase64: backup.buffer.toString('base64'),
      });

      if (uploadRes.ok) {
        driveUploaded = true;
        driveFileId = uploadRes.fileId;
        driveWebViewLink = uploadRes.webViewLink;
        driveAction = uploadRes.action;
        console.log(
          `[DailyBackup] ✅ Uploaded ${backup.fileName} (${backup.buffer.length} bytes) to Google Drive folder ${config.backup.driveFolderId} (ID: ${driveFileId}, action: ${driveAction}). Counts: customers=${backup.counts.customers}, projects=${backup.counts.projects}, payments=${backup.counts.payments}, quotations=${backup.counts.quotations}, problems=${backup.counts.siteProblems}, qc=${backup.counts.qcReports}`
        );
      } else {
        error = uploadRes.error;
        console.error(`[DailyBackup] ❌ Local backup saved at ${localFilePath}, but Google Drive upload failed: ${error}`);
      }
    } else {
      console.log(
        `[DailyBackup] Local server backup saved at ${localFilePath} (${backup.buffer.length} bytes). Set GOOGLE_DRIVE_BACKUP_WEBHOOK_URL in backend/.env to enable automatic Google Drive upload.`
      );
    }

    const result: DailyBackupRunResult = {
      success: driveConfigured ? driveUploaded : true,
      triggerSource,
      startedAtIso,
      finishedAtIso: new Date().toISOString(),
      dateIST: backup.dateIST,
      fileName: backup.fileName,
      localFilePath,
      sizeBytes: backup.buffer.length,
      counts: backup.counts,
      driveConfigured,
      driveUploaded,
      driveFileId,
      driveWebViewLink,
      driveAction,
      error,
    };

    lastBackupResult = result;
    return result;
  } catch (err: any) {
    const message = err?.message || String(err);
    console.error('[DailyBackup] ❌ Fatal error running daily CRM backup:', message);
    const failedResult: DailyBackupRunResult = {
      success: false,
      triggerSource,
      startedAtIso,
      finishedAtIso: new Date().toISOString(),
      dateIST: new Date().toISOString().slice(0, 10),
      fileName: '',
      localFilePath: '',
      sizeBytes: 0,
      counts: {
        customers: 0,
        projects: 0,
        customerOnlyRows: 0,
        payments: 0,
        quotations: 0,
        siteProblems: 0,
        qcReports: 0,
        users: 0,
      },
      driveConfigured: Boolean(config.backup.driveWebhookUrl),
      driveUploaded: false,
      error: message,
    };
    lastBackupResult = failedResult;
    return failedResult;
  } finally {
    isBackupRunning = false;
  }
}
