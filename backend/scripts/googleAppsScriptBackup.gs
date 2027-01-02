/**
 * Alpha Elevators CRM — 24/7 Google Drive Daily Backup Receiver
 *
 * Deploy once under alphaelevator27@gmail.com at https://script.google.com:
 * 1. Create a new Apps Script project named "Alpha CRM Daily Backup"
 * 2. Paste this entire file into Code.gs
 * 3. Replace BACKUP_SECRET below with your own secret string (matching GOOGLE_DRIVE_BACKUP_SECRET in VPS backend/.env)
 * 4. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me (alphaelevator27@gmail.com)
 *      - Who has access: Anyone
 * 5. Authorize Drive access when prompted, copy the Web App URL (ends with /exec),
 *    and put it into GOOGLE_DRIVE_BACKUP_WEBHOOK_URL in /var/www/Alpha-CRM/backend/.env
 */

var DEFAULT_FOLDER_ID = '1pQkSxb2tWb5-HrJqtZmK0ufze98d-v7Q'; // Google Drive "backup crm" folder
var BACKUP_SECRET = 'CHANGE_ME_TO_MATCH_VPS_ENV_SECRET';

function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({
      ok: true,
      service: 'Alpha CRM Google Drive Backup Receiver',
      folderId: DEFAULT_FOLDER_ID
    }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: 'Missing POST body' });
    }

    var payload = JSON.parse(e.postData.contents);

    if (BACKUP_SECRET && payload.secret !== BACKUP_SECRET) {
      return jsonResponse({ ok: false, error: 'Unauthorized: invalid backup secret' });
    }

    var folderId = payload.folderId || DEFAULT_FOLDER_ID;
    var fileName = payload.fileName || ('Alpha_CRM_Backup_' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd') + '.xlsx');
    var mimeType = payload.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    var fileBase64 = payload.fileBase64;

    if (!fileBase64) {
      return jsonResponse({ ok: false, error: 'Missing fileBase64 payload' });
    }

    var folder = DriveApp.getFolderById(folderId);
    var bytes = Utilities.base64Decode(fileBase64);
    var blob = Utilities.newBlob(bytes, mimeType, fileName);

    // Replace existing same-date backup cleanly so date-wise backups never duplicate
    var replaced = false;
    var existingFiles = folder.getFilesByName(fileName);
    while (existingFiles.hasNext()) {
      existingFiles.next().setTrashed(true);
      replaced = true;
    }

    var createdFile = folder.createFile(blob);

    return jsonResponse({
      ok: true,
      action: replaced ? 'replaced' : 'created',
      fileId: createdFile.getId(),
      fileName: createdFile.getName(),
      sizeBytes: createdFile.getSize(),
      webViewLink: createdFile.getUrl()
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
