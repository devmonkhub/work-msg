import { z } from 'zod';
import { loadConfig } from '../config.js';
import { openDatabase } from '../database/open-database.js';
import { UserRepository } from '../modules/users/user.repository.js';

const [action, userId] = z.tuple([z.enum(['disable', 'enable']), z.uuid()]).parse(process.argv.slice(2));
const database = openDatabase(loadConfig().databasePath, { fileMustExist: true });
try {
  const users = new UserRepository(database);
  users.setAccess(userId, action === 'enable');
  console.log(`Access updated: ${userId} ${action}`);
} finally {
  database.close();
}
