import { FicheCategory, FicheValidation, ProcedureFiche } from './database.types';
import { FORMATION_PAGE_CATEGORIES } from './constants';
import { filterFichesByCompetences } from './competenceFilter';
import { VenueCatalog } from './venues';

export interface GmTrainingRow {
  gm_id: string;
  display_name: string;
  email: string;
  done: number;
  total: number;
  missing: string[];
  revalidate: string[];
  /** True when the GM has 0 RH compétence (progression 0/0). */
  no_competences: boolean;
}

function gameIdsForProfile(
  gmId: string,
  authorizedGameIdsByGm?: Map<string, string[] | null> | Record<string, string[] | null>
): string[] | null | undefined {
  if (!authorizedGameIdsByGm) return undefined;
  if (authorizedGameIdsByGm instanceof Map) {
    return authorizedGameIdsByGm.has(gmId) ? authorizedGameIdsByGm.get(gmId) : [];
  }
  return Object.prototype.hasOwnProperty.call(authorizedGameIdsByGm, gmId)
    ? authorizedGameIdsByGm[gmId]
    : [];
}

export function buildTrackingRows(
  profiles: { gm_id: string; display_name: string; email: string }[],
  fiches: ProcedureFiche[],
  validations: FicheValidation[],
  opts?: {
    catalog?: VenueCatalog;
    authorizedGameIdsByGm?: Map<string, string[] | null> | Record<string, string[] | null>;
  }
): GmTrainingRow[] {
  const catalog = opts?.catalog;
  const byGm = opts?.authorizedGameIdsByGm;
  return profiles.map((profile) => {
    const gameIds = gameIdsForProfile(profile.gm_id, byGm);
    const noCompetences = gameIds !== undefined && gameIds !== null && gameIds.length === 0;
    const required =
      catalog && gameIds !== undefined
        ? requiredFichesForGm(fiches, gameIds, catalog)
        : requiredTrainingFiches(fiches);
    const mine = validations.filter((row) => row.gm_id === profile.gm_id);
    const byFiche = new Map(mine.map((row) => [row.fiche_id, row]));
    const missing: string[] = [];
    const revalidate: string[] = [];
    let done = 0;
    for (const fiche of required) {
      const row = byFiche.get(fiche.id);
      if (!row) missing.push(fiche.title);
      else if (row.version < (fiche.version ?? 1)) revalidate.push(fiche.title);
      else done += 1;
    }
    return {
      gm_id: profile.gm_id,
      display_name: profile.display_name,
      email: profile.email,
      done,
      total: required.length,
      missing,
      revalidate,
      no_competences: noCompetences,
    };
  });
}

export type TrainingStatus = 'todo' | 'done' | 'revalidate';

export const TRAINING_STATUS_LABELS: Record<TrainingStatus, string> = {
  todo: 'À faire',
  done: 'Validée',
  revalidate: 'À revalider',
};

export function ficheVersion(fiche: ProcedureFiche): number {
  return fiche.version ?? 1;
}

export function ficheIsRequired(fiche: ProcedureFiche): boolean {
  return fiche.is_required !== false;
}

export function isFicheDeleted(fiche: Pick<ProcedureFiche, 'deleted_at'>): boolean {
  return Boolean(fiche.deleted_at);
}

export function sortFichesByOrder(fiches: ProcedureFiche[]): ProcedureFiche[] {
  return [...fiches].sort((a, b) => {
    const order = (a.sort_order ?? 0) - (b.sort_order ?? 0);
    if (order !== 0) return order;
    const title = a.title.localeCompare(b.title, 'fr');
    if (title !== 0) return title;
    return a.id.localeCompare(b.id);
  });
}

/**
 * Renumber one display group after drag-and-drop.
 *
 * Always writes unique 10, 20, 30… in the new visual order so a later
 * sort by `sort_order` (then title) cannot reshuffle the group. Reusing the
 * group's existing slots failed when several fiches shared 0 / the same
 * value: nothing changed on persist, then title-sort mixed the cards.
 *
 * `orderedIds` may be a filtered subset: members of `group` not listed keep
 * their relative places (spliced back into the full group). Other groups
 * are not in `group` and are left untouched.
 */
export function sortOrderUpdatesForVisibleReorder(
  group: ProcedureFiche[],
  orderedIds: string[]
): { id: string; sort_order: number }[] {
  const members = sortFichesByOrder(group);
  const memberIds = new Set(members.map((fiche) => fiche.id));
  const nextVisible = orderedIds.filter((id) => memberIds.has(id));
  const visibleSet = new Set(nextVisible);
  const queue = [...nextVisible];
  const nextIds = members.map((fiche) =>
    visibleSet.has(fiche.id) ? (queue.shift() as string) : fiche.id
  );
  return nextIds.map((id, index) => ({ id, sort_order: (index + 1) * 10 }));
}

export function assertFicheReorderWriteResult(
  data: { id: string; sort_order?: number }[] | null | undefined,
  expected: { id: string; sort_order: number }
) {
  if (!data?.length) {
    throw new Error('Ordre non enregistré (droits insuffisants ou fiche introuvable).');
  }
  const row = data[0];
  if (row.id !== expected.id) {
    throw new Error('Ordre non enregistré.');
  }
  if (typeof row.sort_order === 'number' && row.sort_order !== expected.sort_order) {
    throw new Error('Ordre non enregistré.');
  }
}

export function requiredTrainingFiches(fiches: ProcedureFiche[]): ProcedureFiche[] {
  return fiches.filter(
    (fiche) =>
      !isFicheDeleted(fiche) &&
      fiche.is_active &&
      ficheIsRequired(fiche) &&
      FORMATION_PAGE_CATEGORIES.includes(fiche.category)
  );
}

/**
 * Fiches requises pour UN GM : même filtre circuit que sa vue Formations
 * (`filterFichesByCompetences` + fiches actives/requises).
 * `authorizedGameIds === null` → pas de filtre (formateur). `[]` → 0 fiche.
 */
export function requiredFichesForGm(
  fiches: ProcedureFiche[],
  authorizedGameIds: string[] | null,
  catalog: VenueCatalog
): ProcedureFiche[] {
  return requiredTrainingFiches(filterFichesByCompetences(fiches, authorizedGameIds, catalog));
}

export function ficheStatus(
  fiche: ProcedureFiche,
  validation: FicheValidation | undefined
): TrainingStatus {
  if (!validation) return 'todo';
  if (validation.version < ficheVersion(fiche)) return 'revalidate';
  return 'done';
}

export function validationMap(rows: FicheValidation[]): Map<string, FicheValidation> {
  const map = new Map<string, FicheValidation>();
  for (const row of rows) map.set(row.fiche_id, row);
  return map;
}

export function progressFor(
  fiches: ProcedureFiche[],
  validations: FicheValidation[],
  category?: FicheCategory
) {
  const required = requiredTrainingFiches(fiches).filter((fiche) =>
    category ? fiche.category === category : true
  );
  const byFiche = validationMap(validations);
  let done = 0;
  let revalidate = 0;
  let todo = 0;
  for (const fiche of required) {
    const status = ficheStatus(fiche, byFiche.get(fiche.id));
    if (status === 'done') done += 1;
    else if (status === 'revalidate') revalidate += 1;
    else todo += 1;
  }
  return {
    total: required.length,
    done,
    revalidate,
    todo,
    percent: required.length ? Math.round((done / required.length) * 100) : 0,
  };
}

/** Keep only quiz rows that belong to the fiche currently being edited. */
export function quizzesBelongingToFiche<T extends { fiche_id: string }>(
  rows: T[],
  ficheId: string
): T[] {
  return rows.filter((row) => row.fiche_id === ficheId);
}

/** Refuse to persist quizzes that belong to another fiche (stale UI after a switch). */
export function assertQuizzesBelongToFiche<T extends { fiche_id: string }>(
  rows: T[],
  ficheId: string
): void {
  if (!ficheId || rows.some((row) => row.fiche_id !== ficheId)) {
    throw new Error('Les questions ne correspondent pas à cette fiche. Réessayez.');
  }
}

/** "Prénom Nom", ignoring empty parts. */
export function joinPersonName(first?: string | null, last?: string | null): string {
  return [first, last].map((part) => (part ?? '').trim()).filter(Boolean).join(' ');
}

/**
 * Visible name for the Suivi des validations list.
 * Prefer profile / game_masters Prénom Nom, then a distinct display_name.
 * Returns null when the only available value is the email (or the user id),
 * so the UI can show the email alone.
 */
export function resolveGmDisplayName(opts: {
  first_name?: string | null;
  last_name?: string | null;
  name?: string | null;
  display_name?: string | null;
  email?: string | null;
  gm_id?: string | null;
}): string | null {
  const email = (opts.email ?? '').trim();
  const gmId = (opts.gm_id ?? '').trim();
  const candidates = [
    joinPersonName(opts.first_name, opts.last_name),
    (opts.name ?? '').trim(),
    (opts.display_name ?? '').trim(),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (email && candidate.toLowerCase() === email.toLowerCase()) continue;
    if (gmId && candidate === gmId) continue;
    return candidate;
  }
  return null;
}

export function compareGmTrackingLabel(
  a: { display_name: string; email: string; gm_id: string },
  b: { display_name: string; email: string; gm_id: string }
): number {
  const label = (row: { display_name: string; email: string; gm_id: string }) =>
    resolveGmDisplayName(row) || row.email || row.gm_id;
  return label(a).localeCompare(label(b), 'fr', { sensitivity: 'base' });
}

export function progressionComplete(done: number, total: number): boolean {
  return total > 0 && done === total;
}

