import type { Hono } from 'hono';
import type { AppEnv } from '../env';
import { projectRoutes } from './projects';
import { directoryRoutes } from './directory';

/** Feature modules are registered here as each development phase is completed. */
export function registerModuleRoutes(api: Hono<AppEnv>) {
  api.route('/projects', projectRoutes);
  api.route('/directory', directoryRoutes);
}
