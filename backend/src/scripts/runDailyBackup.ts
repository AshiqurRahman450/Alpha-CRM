import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';

// Load backend/.env reliably regardless of current working directory
const envCandidates = [
  path.resolve(__dirname, '../../.env'),
  path.resolve(__dirname, '../../../.env'),
  path.resolve(process.cwd(), 'backend/.env'),
  path.resolve(process.cwd(), '.env'),
];
for (const envPath of envCandidates) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
    break;
  }
}

import { config } from '../config';
import { buildFullCrmBackupWorkbookBuffer } from '../services/export/backupExcelService';

async function main() {
  const outDirArg = process.argv[2];
  const backupDir = outDirArg
    ? path.resolve(outDirArg)
    : path.resolve(__dirname, '../../data/backups');

  fs.mkdirSync(backupDir, { recursive: true });

  await mongoose.connect(config.mongoUri);
  try {
    const result = await buildFullCrmBackupWorkbookBuffer(new Date());
    const filePath = path.join(backupDir, result.fileName);
    fs.writeFileSync(filePath, result.buffer);

    const summary = {
      success: true,
      dateIST: result.dateIST,
      generatedAtIso: result.generatedAtIso,
      fileName: result.fileName,
      filePath,
      sizeBytes: result.buffer.length,
      counts: result.counts,
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('[AlphaCRM Daily Backup] Failed:', err?.message || err);
  process.exit(1);
});
