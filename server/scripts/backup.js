import { initDatabase } from '../db.js';
import { createBackup } from '../services/backup.js';

initDatabase();
console.log('Backup ban gaya:', createBackup().folder);
process.exit(0);
