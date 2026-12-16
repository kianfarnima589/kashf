/**
 * Channel role, based only on post classes.
 *
 * A load board ("تخته بار") channel posts cargo requests and has no truck or
 * driver offers. Main channels have driver offers. We label load boards and
 * sort them after main channels.
 */
export type ChannelRole = 'main' | 'mixed' | 'load_board' | 'unknown';

export const CHANNEL_ROLE_FA: Record<ChannelRole, string> = {
  main: 'اصلی (راننده)',
  mixed: 'ترکیبی',
  load_board: 'تخته بار (فقط بار)',
  unknown: 'نامشخص',
};

const ROLE_RANK: Record<ChannelRole, number> = {
  main: 0,
  mixed: 1,
  unknown: 2,
  load_board: 3,
};

export function classifyChannelRole(klassList: Array<string | null | undefined>): ChannelRole {
  let demand = 0;
  let supply = 0;
  for (const k of klassList) {
    const kk = String(k || '');
    if (kk.startsWith('DEMAND')) demand++;
    else if (kk === 'SUPPLY_OR_OTHER') supply++;
  }
  if (demand >= 3 && supply === 0) return 'load_board';
  if (demand > 0 && supply > 0) return 'mixed';
  if (supply > 0) return 'main';
  return 'unknown';
}

export function roleRank(role: ChannelRole): number {
  return ROLE_RANK[role];
}
