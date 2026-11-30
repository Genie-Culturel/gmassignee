import { isMockMode, supabase } from './supabase';
import {
  FicheCategory,
  FicheValidation,
  ProcedureFiche,
  QuizChoice,
  QuizQuestionAdmin,
  QuizQuestionPublic,
} from './database.types';
import { mockFiches } from './mockData';
import { DEMO_GM_ID } from './assignedSessions';
import {
  GmTrainingRow,
  assertFicheReorderWriteResult,
  buildTrackingRows,
  isFicheDeleted,
  requiredFichesForGm,
  joinPersonName,
  resolveGmDisplayName,
} from './training';
import { DEMO_CATALOG, DEMO_EXTRA_FICHES, FicheScopeKind } from './venues';
import { authorizedGameIdsFromRpc } from './competenceFilter';
import { DEMO_PARCOURS_FICHES } from './demoParcoursFiches';
import { DEMO_QUIZ } from './demoLiveData';

export const TRAINING_STORAGE_KEY = 'gmassignee_fiche_validations';

function seedDemoValidations(gmId: string): FicheValidation[] {
  const now = new Date().toISOString();
  return [
    { gm_id: gmId, fiche_id: '613c1366-39b9-4485-a3b0-6df30dcfd2df', version: 12, validated_at: now }, // Setup du lobby
    { gm_id: gmId, fiche_id: 'ac42e860-2671-4261-93d0-d9dd52944266', version: 14, validated_at: now }, // Accueil des clients
    { gm_id: gmId, fiche_id: 'f100aef2-dcb2-4ec2-af1c-90390cd63bee', version: 2, validated_at: now }, // Check-in QR
    { gm_id: gmId, fiche_id: '455b8c87-dc3f-4632-8e6f-b82c40390bf7', version: 15, validated_at: now }, // Setup Quest
    { gm_id: gmId, fiche_id: '57d0cfd8-9991-444d-a8c1-96a4d4386f30', version: 9, validated_at: now }, // Setup Game
  ];
}

function readLocalValidations(gmId: string): FicheValidation[] {
  try {
    const raw = window.localStorage.getItem(TRAINING_STORAGE_KEY);
    if (!raw) {
      const seed = seedDemoValidations(gmId);
      window.localStorage.setItem(TRAINING_STORAGE_KEY, JSON.stringify(seed));
      return seed;
    }
    const parsed = JSON.parse(raw) as FicheValidation[];
    return Array.isArray(parsed) ? parsed.filter((row) => row.gm_id === gmId) : seedDemoValidations(gmId);
  } catch {
    return seedDemoValidations(gmId);
  }
}

function writeLocalValidations(gmId: string, rows: FicheValidation[]) {
  try {
    const raw = window.localStorage.getItem(TRAINING_STORAGE_KEY);
    const all = raw ? (JSON.parse(raw) as FicheValidation[]) : [];
    const others = Array.isArray(all) ? all.filter((row) => row.gm_id !== gmId) : [];
    window.localStorage.setItem(TRAINING_STORAGE_KEY, JSON.stringify([...others, ...rows]));
  } catch {
    /* ignore */
  }
}

function defaultDemoScope(fiche: ProcedureFiche): {
  scope_kind: FicheScopeKind;
  scope_location_ids: string[];
  scope_game_ids: string[];
} {
  if (fiche.scope_kind) {
    return {
      scope_kind: fiche.scope_kind,
      scope_location_ids: fiche.scope_location_ids || [],
      scope_game_ids: fiche.scope_game_ids || [],
    };
  }
  const title = fiche.title || '';
  if (/Lancement du Serviteur/i.test(title)) {
    return { scope_kind: 'games', scope_location_ids: [], scope_game_ids: ['game-serviteur'] };
  }
  if (/Lancement de la Planta/i.test(title)) {
    return { scope_kind: 'games', scope_location_ids: [], scope_game_ids: ['game-planta'] };
  }
  if (/Lancement de la Saga/i.test(title)) {
    return { scope_kind: 'games', scope_location_ids: [], scope_game_ids: ['game-saga'] };
  }
  return { scope_kind: 'locations', scope_location_ids: ['loc-vr_center'], scope_game_ids: [] };
}

export function hydrateTrainingFiche(fiche: ProcedureFiche): ProcedureFiche {
  const scope = defaultDemoScope(fiche);
  return {
    ...fiche,
    version: fiche.version ?? 1,
    is_required: fiche.is_required ?? true,
    deleted_at: fiche.deleted_at ?? null,
    sort_order: fiche.sort_order,
    scope_kind: scope.scope_kind,
    scope_location_ids: scope.scope_location_ids,
    scope_game_ids: scope.scope_game_ids,
  };
}

export function toPublicQuestion(q: QuizQuestionAdmin): QuizQuestionPublic {
  return {
    id: q.id,
    fiche_id: q.fiche_id,
    prompt: q.prompt,
    choices: q.choices,
    order_index: q.order_index,
    is_example: q.is_example,
  };
}

export async function listMyValidations(gmId: string): Promise<FicheValidation[]> {
  if (isMockMode || !supabase) return readLocalValidations(gmId);
  const { data, error } = await supabase
    .from('gh_fiche_validations')
    .select('gm_id, fiche_id, version, validated_at')
    .eq('gm_id', gmId);
  if (error) throw new Error(error.message);
  return (data || []) as FicheValidation[];
}

export async function listQuizQuestions(ficheId: string): Promise<QuizQuestionPublic[]> {
  if (isMockMode || !supabase) {
    return loadDemoQuiz().filter((q) => q.fiche_id === ficheId).map(toPublicQuestion);
  }
  const { data, error } = await supabase.rpc('gh_get_quiz_questions', { p_fiche_id: ficheId });
  if (error) throw new Error(error.message);
  return (data || []).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    fiche_id: String(row.fiche_id),
    prompt: String(row.prompt),
    choices: (row.choices || []) as QuizChoice[],
    order_index: Number(row.order_index || 0),
    is_example: Boolean(row.is_example),
  }));
}

export async function listQuizQuestionsAdmin(ficheId: string): Promise<QuizQuestionAdmin[]> {
  if (isMockMode || !supabase) {
    return loadDemoQuiz().filter((q) => q.fiche_id === ficheId).map((q) => ({ ...q }));
  }
  const { data, error } = await supabase
    .from('gh_quiz_questions')
    .select('*')
    .eq('fiche_id', ficheId)
    .order('order_index');
  if (error) throw new Error(error.message);
  return (data || []) as QuizQuestionAdmin[];
}

function arraysEqual(a: string[], b: string[]): boolean {
  const left = [...a].sort();
  const right = [...b].sort();
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

export async function submitFicheValidation(params: {
  gmId: string;
  fiche: ProcedureFiche;
  confirmed: boolean;
  answers: { question_id: string; choice_ids: string[] }[];
}): Promise<{ ok: boolean; wrong_question_ids?: string[]; error?: string; version?: number }> {
  if (!params.confirmed) return { ok: false, error: 'confirm_required' };

  if (isMockMode || !supabase) {
    const questions = loadDemoQuiz().filter((q) => q.fiche_id === params.fiche.id);
    const wrong: string[] = [];
    for (const question of questions) {
      const given = params.answers.find((a) => a.question_id === question.id)?.choice_ids || [];
      if (!arraysEqual(given, question.correct_choice_ids)) wrong.push(question.id);
    }
    if (wrong.length) return { ok: false, wrong_question_ids: wrong };
    const version = params.fiche.version ?? 1;
    const rows = readLocalValidations(params.gmId);
    const next: FicheValidation = {
      gm_id: params.gmId,
      fiche_id: params.fiche.id,
      version,
      validated_at: new Date().toISOString(),
    };
    const idx = rows.findIndex((row) => row.fiche_id === params.fiche.id);
    if (idx >= 0) rows[idx] = next;
    else rows.push(next);
    writeLocalValidations(params.gmId, rows);
    return { ok: true, version };
  }

  const { data, error } = await supabase.rpc('gh_submit_fiche_validation', {
    p_fiche_id: params.fiche.id,
    p_confirmed: params.confirmed,
    p_answers: params.answers,
  });
  if (error) throw new Error(error.message);
  const result = (data || {}) as {
    ok?: boolean;
    wrong_question_ids?: string[];
    error?: string;
    version?: number;
  };
  return {
    ok: Boolean(result.ok),
    wrong_question_ids: result.wrong_question_ids,
    error: result.error,
    version: result.version,
  };
}

let demoFichesStore: ProcedureFiche[] | null = null;
let demoQuizStore: QuizQuestionAdmin[] | null = null;

function ensureDemoSortOrders(fiches: ProcedureFiche[]) {
  const next: Partial<Record<FicheCategory, number>> = {};
  for (const fiche of fiches) {
    if (typeof fiche.sort_order === 'number') {
      next[fiche.category] = Math.max(next[fiche.category] ?? 0, fiche.sort_order);
    }
  }
  for (const fiche of fiches) {
    if (typeof fiche.sort_order === 'number') continue;
    next[fiche.category] = (next[fiche.category] ?? 0) + 10;
    fiche.sort_order = next[fiche.category];
  }
}

export function loadDemoFiches(): ProcedureFiche[] {
  if (!demoFichesStore) {
    demoFichesStore = [...mockFiches, ...DEMO_EXTRA_FICHES, ...DEMO_PARCOURS_FICHES].map(hydrateTrainingFiche);
    ensureDemoSortOrders(demoFichesStore);
  }
  return demoFichesStore;
}

async function nextSortOrder(category: FicheCategory): Promise<number> {
  if (isMockMode || !supabase) {
    const max = loadDemoFiches()
      .filter((fiche) => fiche.category === category && !isFicheDeleted(fiche))
      .reduce((current, fiche) => Math.max(current, fiche.sort_order ?? 0), 0);
    return max + 10;
  }
  const { data, error } = await supabase
    .from('gh_procedure_fiches')
    .select('sort_order')
    .eq('category', category)
    .is('deleted_at', null)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return ((data as { sort_order?: number } | null)?.sort_order ?? 0) + 10;
}

export async function reorderFiches(
  updates: { id: string; sort_order: number }[]
): Promise<void> {
  const changed = updates.filter((row) => Number.isFinite(row.sort_order));
  if (!changed.length) return;
  if (isMockMode || !supabase) {
    const list = loadDemoFiches();
    for (const update of changed) {
      const row = list.find((fiche) => fiche.id === update.id);
      if (row) row.sort_order = update.sort_order;
    }
    return;
  }
  const results = await Promise.all(
    changed.map((update) =>
      supabase!
        .from('gh_procedure_fiches')
        .update({ sort_order: update.sort_order })
        .eq('id', update.id)
        .select('id, sort_order')
    )
  );
  const failed = results.find((result) => result.error);
  if (failed?.error) throw new Error(failed.error.message);
  for (let i = 0; i < changed.length; i += 1) {
    assertFicheReorderWriteResult(results[i].data, changed[i]);
  }
}

function loadDemoQuiz(): QuizQuestionAdmin[] {
  if (!demoQuizStore) demoQuizStore = DEMO_QUIZ.map((q) => ({ ...q }));
  return demoQuizStore;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertLiveIds(ids: string[], kind: 'lieu' | 'jeu') {
  const bad = ids.filter((id) => !UUID_RE.test(id));
  if (bad.length) {
    throw new Error(
      `Identifiants de ${kind} pas encore chargés (${bad.join(', ')}). Réessaie dans une seconde.`
    );
  }
}

async function replaceFicheScope(
  ficheId: string,
  scope: { kind: FicheScopeKind; locationIds: string[]; gameIds: string[] }
) {
  if (!supabase) return;
  const { error: deleteLocError } = await supabase.from('gh_fiche_scope_locations').delete().eq('fiche_id', ficheId);
  if (deleteLocError) throw new Error(deleteLocError.message);
  const { error: deleteGamesError } = await supabase.from('gh_fiche_scope_games').delete().eq('fiche_id', ficheId);
  if (deleteGamesError) throw new Error(deleteGamesError.message);
  if (scope.locationIds.length) {
    assertLiveIds(scope.locationIds, 'lieu');
    const { error } = await supabase
      .from('gh_fiche_scope_locations')
      .insert(scope.locationIds.map((location_id) => ({ fiche_id: ficheId, location_id })));
    if (error) throw new Error(error.message);
  }
  if (scope.gameIds.length) {
    assertLiveIds(scope.gameIds, 'jeu');
    const { error } = await supabase
      .from('gh_fiche_scope_games')
      .insert(scope.gameIds.map((game_id) => ({ fiche_id: ficheId, game_id })));
    if (error) throw new Error(error.message);
  }
}

function attachScopeFields(
  fiche: ProcedureFiche,
  scope?: { kind: FicheScopeKind; locationIds: string[]; gameIds: string[] }
): ProcedureFiche {
  if (!scope) return fiche;
  return {
    ...fiche,
    scope_kind: scope.kind,
    scope_location_ids: scope.locationIds,
    scope_game_ids: scope.gameIds,
  };
}

export async function saveFiche(params: {
  fiche: Partial<ProcedureFiche> & { title: string; category: FicheCategory };
  minorCorrection: boolean;
  scope?: { kind: FicheScopeKind; locationIds: string[]; gameIds: string[] };
}): Promise<ProcedureFiche> {
  const body: Record<string, unknown> = {
    title: params.fiche.title,
    category: params.fiche.category,
    summary: params.fiche.summary ?? null,
    content_steps: params.fiche.content_steps ?? [],
    is_placeholder: params.fiche.is_placeholder ?? false,
    tags: params.fiche.tags ?? [],
    is_active: params.fiche.is_active ?? true,
    is_required: params.fiche.is_required ?? true,
  };
  if (params.fiche.sub_group !== undefined) body.sub_group = params.fiche.sub_group;
  if (params.scope) body.scope_kind = params.scope.kind;
  // Always explicit so a stale flag from an earlier minor save never blocks a real version bump.
  body.skip_version_bump = params.minorCorrection;

  if (isMockMode || !supabase) {
    const list = loadDemoFiches();
    const now = new Date().toISOString();
    if (params.fiche.id) {
      const idx = list.findIndex((row) => row.id === params.fiche.id);
      const prev = idx >= 0 ? list[idx] : hydrateTrainingFiche(params.fiche as ProcedureFiche);
      const contentChanged =
        params.fiche.title !== prev.title ||
        (params.fiche.summary ?? null) !== (prev.summary ?? null) ||
        JSON.stringify(params.fiche.content_steps ?? []) !== JSON.stringify(prev.content_steps ?? []) ||
        params.fiche.category !== prev.category ||
        (params.fiche.is_required !== false) !== (prev.is_required !== false);
      const version =
        params.minorCorrection || !contentChanged ? (prev.version ?? 1) : (prev.version ?? 1) + 1;
      const sort_order =
        params.fiche.category !== prev.category
          ? await nextSortOrder(params.fiche.category)
          : prev.sort_order;
      const next: ProcedureFiche = attachScopeFields(
        {
          ...prev,
          ...params.fiche,
          id: prev.id,
          version,
          sort_order,
          updated_at: now,
          deleted_at: prev.deleted_at ?? null,
        },
        params.scope
      );
      if (idx >= 0) list[idx] = next;
      else list.push(next);
      return next;
    }
    const created: ProcedureFiche = attachScopeFields(
      {
        id: `demo-fiche-${Date.now()}`,
        category: params.fiche.category,
        title: params.fiche.title,
        summary: params.fiche.summary ?? null,
        content_steps: params.fiche.content_steps ?? [],
        is_placeholder: params.fiche.is_placeholder ?? false,
        tags: params.fiche.tags ?? [],
        is_active: params.fiche.is_active ?? true,
        is_required: params.fiche.is_required ?? true,
        version: 1,
        sort_order: await nextSortOrder(params.fiche.category),
        deleted_at: null,
        created_at: now,
        updated_at: now,
      },
      params.scope
    );
    list.push(created);
    return created;
  }

  if (params.fiche.id) {
    if (params.fiche.category) {
      const { data: current } = await supabase
        .from('gh_procedure_fiches')
        .select('category')
        .eq('id', params.fiche.id)
        .maybeSingle();
      if (current && (current as { category: FicheCategory }).category !== params.fiche.category) {
        body.sort_order = await nextSortOrder(params.fiche.category);
      }
    }
    const { data, error } = await supabase
      .from('gh_procedure_fiches')
      .update(body)
      .eq('id', params.fiche.id)
      .select('*')
      .single();
    if (error) throw new Error(error.message);
    if (params.scope) await replaceFicheScope(params.fiche.id, params.scope);
    return attachScopeFields(data as ProcedureFiche, params.scope);
  }
  body.sort_order = await nextSortOrder(params.fiche.category);
  const { data, error } = await supabase.from('gh_procedure_fiches').insert(body).select('*').single();
  if (error) throw new Error(error.message);
  if (params.scope) await replaceFicheScope(data.id, params.scope);
  return attachScopeFields(data as ProcedureFiche, params.scope);
}

export async function saveQuizQuestion(
  question: QuizQuestionAdmin,
  opts?: { skipBump?: boolean }
): Promise<void> {
  if (isMockMode || !supabase) {
    const list = loadDemoQuiz();
    const id = question.id && !question.id.startsWith('new-') ? question.id : `q-demo-${Date.now()}`;
    const next = { ...question, id };
    const idx = list.findIndex((row) => row.id === id);
    if (idx >= 0 && list[idx].fiche_id !== question.fiche_id) {
      throw new Error('Les questions ne correspondent pas à cette fiche. Réessayez.');
    }
    const unchanged =
      idx >= 0 &&
      list[idx].prompt === next.prompt &&
      JSON.stringify(list[idx].choices) === JSON.stringify(next.choices) &&
      JSON.stringify(list[idx].correct_choice_ids) === JSON.stringify(next.correct_choice_ids);
    if (idx >= 0) list[idx] = next;
    else list.push(next);
    if (!opts?.skipBump && !unchanged) {
      const fiches = loadDemoFiches();
      const fidx = fiches.findIndex((row) => row.id === question.fiche_id);
      if (fidx >= 0) fiches[fidx] = { ...fiches[fidx], version: (fiches[fidx].version ?? 1) + 1 };
    }
    return;
  }
  const body = {
    fiche_id: question.fiche_id,
    prompt: question.prompt,
    choices: question.choices,
    correct_choice_ids: question.correct_choice_ids,
    order_index: question.order_index,
    is_example: question.is_example,
  };
  if (opts?.skipBump) {
    const { error: skipError } = await supabase
      .from('gh_procedure_fiches')
      .update({ skip_version_bump: true })
      .eq('id', question.fiche_id);
    if (skipError) throw new Error(skipError.message);
  }
  if (question.id && !question.id.startsWith('new-')) {
    const { data, error } = await supabase
      .from('gh_quiz_questions')
      .update(body)
      .eq('id', question.id)
      .eq('fiche_id', question.fiche_id)
      .select('id');
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error('Question introuvable pour cette fiche.');
    return;
  }
  const { error } = await supabase.from('gh_quiz_questions').insert(body);
  if (error) throw new Error(error.message);
}

export async function clearSkipVersionBump(ficheId: string): Promise<void> {
  if (isMockMode || !supabase) return;
  const { error } = await supabase
    .from('gh_procedure_fiches')
    .update({ skip_version_bump: false })
    .eq('id', ficheId);
  if (error) throw new Error(error.message);
}

export async function deleteFiche(ficheId: string): Promise<void> {
  const now = new Date().toISOString();
  if (isMockMode || !supabase) {
    const list = loadDemoFiches();
    const idx = list.findIndex((row) => row.id === ficheId);
    if (idx >= 0) list[idx] = { ...list[idx], deleted_at: now, updated_at: now };
    return;
  }
  const { error } = await supabase
    .from('gh_procedure_fiches')
    .update({ deleted_at: now })
    .eq('id', ficheId)
    .is('deleted_at', null);
  if (error) throw new Error(error.message);
}

export async function deleteQuizQuestion(id: string): Promise<void> {
  if (isMockMode || !supabase) {
    const list = loadDemoQuiz();
    const idx = list.findIndex((row) => row.id === id);
    if (idx >= 0) list.splice(idx, 1);
    return;
  }
  const { error } = await supabase.from('gh_quiz_questions').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

/** Load RH → gh_games ids per auth user. `null` = formateur (pas de filtre). `[]` = 0 compétence. */
export async function listGmAuthorizedGameIds(
  userIds: string[]
): Promise<Map<string, string[] | null>> {
  const result = new Map<string, string[] | null>();
  if (!userIds.length || isMockMode || !supabase) return result;

  const { data, error } = await supabase.rpc('gh_list_gm_authorized_game_ids');
  if (!error && Array.isArray(data)) {
    for (const row of data as { user_id: string; game_ids: string[] | null }[]) {
      result.set(row.user_id, authorizedGameIdsFromRpc(row.game_ids));
    }
    for (const userId of userIds) {
      if (!result.has(userId)) result.set(userId, []);
    }
    return result;
  }

  const rows = await Promise.all(
    userIds.map(async (userId) => {
      const { data: ids, error: rpcError } = await supabase!.rpc('gh_get_authorized_game_ids', {
        p_user_id: userId,
      });
      if (rpcError) return [userId, [] as string[]] as const;
      return [userId, authorizedGameIdsFromRpc(ids)] as const;
    })
  );
  for (const [userId, ids] of rows) result.set(userId, ids);
  return result;
}

export async function listAdminValidations(): Promise<FicheValidation[]> {
  if (isMockMode || !supabase) return [];
  const { data, error } = await supabase
    .from('gh_fiche_validations')
    .select('gm_id, fiche_id, version, validated_at');
  if (error) throw new Error(error.message);
  return (data || []) as FicheValidation[];
}

type GmProfileRow = { gm_id: string; display_name: string; email: string };

const DEMO_GM_PROFILES: GmProfileRow[] = [
  { gm_id: DEMO_GM_ID, display_name: 'GM Demo', email: 'demo@local' },
  { gm_id: 'gm-julien', display_name: 'Julien Quinodoz', email: 'julien@genie-culturel.ch' },
  { gm_id: 'gm-aline', display_name: 'Aline', email: 'aline@genie-culturel.ch' },
];

async function enrichGmProfileNames(rows: GmProfileRow[]): Promise<GmProfileRow[]> {
  if (!supabase || !rows.length) return rows;
  const { data: profiles, error: profileError } = await supabase
    .from('profiles')
    .select('user_id, first_name, last_name, gm_id');
  if (profileError || !profiles?.length) return rows;

  const masterIds = [...new Set(profiles.map((row) => row.gm_id).filter((id): id is string => Boolean(id)))];
  const mastersById = new Map<string, { first_name: string | null; last_name: string | null; name: string | null }>();
  if (masterIds.length) {
    const { data: masters, error: masterError } = await supabase
      .from('game_masters')
      .select('id, first_name, last_name, name')
      .in('id', masterIds);
    if (!masterError) {
      for (const master of masters || []) {
        mastersById.set(master.id, {
          first_name: master.first_name,
          last_name: master.last_name,
          name: master.name,
        });
      }
    }
  }

  const profileByUser = new Map(profiles.map((row) => [row.user_id, row]));
  return rows.map((row) => {
    const profile = profileByUser.get(row.gm_id);
    const master = profile?.gm_id ? mastersById.get(profile.gm_id) : undefined;
    const display_name =
      resolveGmDisplayName({
        first_name: profile?.first_name,
        last_name: profile?.last_name,
        name: joinPersonName(master?.first_name, master?.last_name) || master?.name,
        display_name: row.display_name,
        email: row.email,
        gm_id: row.gm_id,
      }) ?? row.display_name;
    return { ...row, display_name };
  });
}

export async function listGmProfiles(): Promise<GmProfileRow[]> {
  if (isMockMode || !supabase) {
    return DEMO_GM_PROFILES;
  }
  const { data, error } = await supabase.rpc('gh_list_gm_profiles');
  if (error) throw new Error(error.message);
  const rows = (data || []) as GmProfileRow[];
  try {
    return await enrichGmProfileNames(rows);
  } catch {
    return rows;
  }
}

export function demoTrackingRows(
  currentGmId: string,
  fiches: ProcedureFiche[],
  myValidations: FicheValidation[]
): GmTrainingRow[] {
  const profiles = [
    { gm_id: currentGmId, display_name: 'GM Demo', email: 'demo@local' },
    { gm_id: 'gm-julien', display_name: 'Julien Quinodoz', email: 'julien@genie-culturel.ch' },
    { gm_id: 'gm-aline', display_name: 'Aline', email: 'aline@genie-culturel.ch' },
  ];
  const authorizedGameIdsByGm: Record<string, string[] | null> = {
    [currentGmId]: ['game-planta'],
    'gm-julien': ['game-planta', 'game-davinci'],
    'gm-aline': [],
  };
  const requiredByJulien = requiredFichesForGm(fiches, authorizedGameIdsByGm['gm-julien'], DEMO_CATALOG);
  const julien: FicheValidation[] = requiredByJulien.map((fiche) => ({
    gm_id: 'gm-julien',
    fiche_id: fiche.id,
    version: fiche.version ?? 1,
    validated_at: new Date().toISOString(),
  }));
  return buildTrackingRows(
    profiles,
    fiches,
    [...myValidations.map((row) => ({ ...row, gm_id: currentGmId })), ...julien],
    { catalog: DEMO_CATALOG, authorizedGameIdsByGm }
  );
}

export { buildTrackingRows, mockFiches, DEMO_QUIZ };
export type { GmTrainingRow } from './training';
