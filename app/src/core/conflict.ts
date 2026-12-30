import type { WorkOrder } from './types';

/**
 * Field-level merge for a 409 (D3). The technician owns what they observed on site; the dispatcher owns
 * planning. The merged patch is re-sent with the server's version as the new base.
 */
export const TECHNICIAN_OWNED = ['status', 'notes'] as const;
export const DISPATCHER_OWNED = ['address', 'scheduled_for', 'priority'] as const;

export interface MergeResult {
  changes: Partial<Pick<WorkOrder, 'status' | 'notes'>>;
  baseVersion: number;
  dropped: string[]; // local changes we could not keep (shown to the technician)
  serverWins: string[]; // dispatcher fields that changed under us (shown as "updated by dispatch")
}

export function mergeConflict(
  base: WorkOrder, // what the device had when the edit was made
  local: Partial<WorkOrder>, // the technician's pending changes
  server: WorkOrder, // current record from the 409 body
  canTransition: (from: WorkOrder['status'], to: WorkOrder['status']) => boolean,
): MergeResult {
  const changes: MergeResult['changes'] = {};
  const dropped: string[] = [];
  for (const f of TECHNICIAN_OWNED) {
    if (!(f in local)) continue;
    if (f === 'status') {
      const to = local.status as WorkOrder['status'];
      if (to === server.status) continue; // already there
      if (canTransition(server.status, to)) changes.status = to;
      else dropped.push(`status ${to} (order is now ${server.status})`);
    } else if (f === 'notes') {
      // both edited notes: keep both, never silently lose text typed on site
      const mine = local.notes ?? '';
      changes.notes = server.notes !== base.notes && server.notes && !mine.includes(server.notes) ? `${server.notes}\n---\n${mine}` : mine;
    }
  }
  for (const f of Object.keys(local)) {
    if ((DISPATCHER_OWNED as readonly string[]).includes(f)) dropped.push(f);
  }
  const serverWins = DISPATCHER_OWNED.filter((f) => base[f] !== server[f]);
  return { changes, baseVersion: server.version, dropped, serverWins: [...serverWins] };
}

const TRANSITIONS: Record<WorkOrder['status'], WorkOrder['status'][]> = {
  assigned: ['en_route', 'on_site', 'unable_to_complete'],
  en_route: ['on_site', 'unable_to_complete'],
  on_site: ['completed', 'unable_to_complete'],
  completed: [],
  unable_to_complete: ['assigned'],
};

export const canTransition = (from: WorkOrder['status'], to: WorkOrder['status']) => TRANSITIONS[from].includes(to);
