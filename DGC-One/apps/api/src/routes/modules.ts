import type { Hono } from 'hono';
import type { AppEnv } from '../env';
import { projectRoutes } from './projects';
import { directoryRoutes } from './directory';
import { documentRoutes } from './documents';
import { employeeRoutes } from './employees';
import { fileRoutes } from './files';
import { collabRoutes, registerRoom } from './collab';
import { authorizeSheetRoom, drawingRoutes } from './drawings';
import { authorizeDroneRoom, droneRoutes } from './drone';
import { equipmentRoutes } from './equipment';
import { workforceRoutes } from './workforce';
import { dailyReportRoutes } from './dailyReports';
import { safetyRoutes } from './safety';
import { authorizeChatRoom, messageRoutes } from './messages';
import { aiRoutes } from './ai';

/** Feature modules are registered here as each development phase is completed. */
export function registerModuleRoutes(api: Hono<AppEnv>) {
  api.route('/projects', projectRoutes);
  api.route('/directory', directoryRoutes);
  api.route('/files', fileRoutes);
  api.route('/documents', documentRoutes);
  api.route('/employees', employeeRoutes);
  api.route('/drawings', drawingRoutes);
  registerRoom('sheet', authorizeSheetRoom);
  api.route('/drone', droneRoutes);
  registerRoom('drone', authorizeDroneRoom);
  api.route('/equipment', equipmentRoutes);
  api.route('/workforce', workforceRoutes);
  api.route('/daily-reports', dailyReportRoutes);
  api.route('/safety', safetyRoutes);
  api.route('/messages', messageRoutes);
  registerRoom('chat', authorizeChatRoom);
  api.route('/ai', aiRoutes);
  api.route('/collab', collabRoutes);
}
