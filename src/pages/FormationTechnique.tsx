import { Button } from '@/components/ui/button';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetClose,
} from '@/components/ui/sheet';
import { Search } from 'lucide-react';
import { useProcedureFiches } from '@/hooks/useProcedureFiches';
import { useVenueCatalog } from '@/hooks/useVenueCatalog';
import { FicheViewer } from '@/components/FicheViewer';
import { FicheValidationPanel } from '@/components/FicheValidationPanel';
import { TrainingAdmin } from '@/components/TrainingAdmin';
import { FicheScopeBadges } from '@/components/FicheScopeEditor';
import { GameScopeSelect } from '@/components/GameScopeSelect';
import { FicheValidation, ProcedureFiche, FicheCategory } from '@/lib/database.types';
import { FICHE_CATEGORY_LABELS, FORMATION_PAGE_CATEGORIES } from '@/lib/constants';
import { groupFichesBySubGroup } from '@/lib/ficheSubGroups';
import { listMyValidations } from '@/lib/trainingRepository';
import { ficheStatus, progressFor, sortFichesByOrder, TRAINING_STATUS_LABELS } from '@/lib/training';
import { useAuth } from '@/hooks/useAuth';
import { useGmOptions } from '@/hooks/useGmOptions';
import { DEMO_GM_ID } from '@/lib/assignedSessions';
import { cn } from '@/lib/utils';
import { filterCatalogForCompetences } from '@/lib/competenceFilter';
import {
  ALL_GAMES_VALUE,
  filterFichesForGame,
  readStoredGameId,
  writeStoredGameId,
} from '@/lib/venues';
import { FORMATION_EDITOR_TAB, applyFormationEditorQuery, formationTabFromSearch } from '@/lib/formationNav';

const SHORT_CATEGORY_LABELS: Partial<Record<FicheCategory, string>> = {
  procedure_deroulement: 'Procédure',
  depannage_bugs: 'Dépannage',
};

function statusVariant(status: 'todo' | 'done' | 'revalidate') {
  if (status === 'done') return 'success' as const;
  if (status === 'revalidate') return 'warning' as const;
  return 'secondary' as const;
}

export function FormationTechnique() {
  const { user, isFormateur } = useAuth();
  const { options } = useGmOptions();
  const location = useLocation();
  const navigate = useNavigate();
  const categories: FicheCategory[] = FORMATION_PAGE_CATEGORIES;
  const tabFromUrl = formationTabFromSearch(location.search, isFormateur);
  const [activeTab, setActiveTab] = useState(tabFromUrl || categories[0]);
  const { fiches, isLoading, error, reload, authorizedGameIds } = useProcedureFiches({
    includeInactive: isFormateur,
  });
  const { catalog, isLoading: catalogLoading } = useVenueCatalog();
  const selectableCatalog = useMemo(
    () => filterCatalogForCompetences(catalog, isFormateur ? null : authorizedGameIds),
    [catalog, isFormateur, authorizedGameIds]
  );
  const hasNoCompetences = !isFormateur && Array.isArray(authorizedGameIds) && authorizedGameIds.length === 0;
  const gmId = user?.id || DEMO_GM_ID;
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFiche, setSelectedFiche] = useState<ProcedureFiche | null>(null);
  const [validations, setValidations] = useState<FicheValidation[]>([]);
  const [gameId, setGameId] = useState(ALL_GAMES_VALUE);

  useEffect(() => {
    const stored = readStoredGameId();
    if (stored === ALL_GAMES_VALUE || selectableCatalog.games.some((game) => game.id === stored)) {
      setGameId(stored);
    } else {
      setGameId(ALL_GAMES_VALUE);
    }
  }, [selectableCatalog]);

  const loadValidations = useCallback(() => {
    listMyValidations(gmId).then(setValidations).catch(() => setValidations([]));
  }, [gmId]);

  useEffect(() => {
    loadValidations();
  }, [loadValidations]);

  useEffect(() => {
    if (tabFromUrl) setActiveTab(tabFromUrl);
  }, [tabFromUrl]);

  const onTabChange = (next: string) => {
    setActiveTab(next);
    const search =
      next === FORMATION_EDITOR_TAB
        ? applyFormationEditorQuery(location.search, { tab: FORMATION_EDITOR_TAB })
        : applyFormationEditorQuery(location.search, { tab: null });
    navigate({ pathname: location.pathname, search }, { replace: true });
  };
  const scopedFiches = useMemo(
    () => filterFichesForGame(fiches, selectableCatalog, gameId),
    [fiches, selectableCatalog, gameId]
  );
  const global = progressFor(scopedFiches, validations);

  const onGameChange = (next: string) => {
    setGameId(next);
    writeStoredGameId(next);
  };

  const filteredFiches = scopedFiches.filter((fiche) => {
    if (!fiche.is_active || fiche.deleted_at) return false;
    const searchLower = searchTerm.toLowerCase();
    if (!searchLower) return true;
    return (
      fiche.title.toLowerCase().includes(searchLower) ||
      fiche.summary?.toLowerCase().includes(searchLower) ||
      fiche.tags?.some((tag) => tag.toLowerCase().includes(searchLower))
    );
  });

  if (isLoading || catalogLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-muted-foreground">Chargement...</div>
      </div>
    );
  }

  if (error && !isFormateur) {
    return (
      <div className="space-y-4 p-4">
        <h1 className="text-3xl font-bold tracking-tight">Formations & Procédures</h1>
        <div className="rounded-lg border border-red-200 bg-red-50 p-4">
          <h3 className="font-semibold text-red-900">Erreur de chargement</h3>
          <p className="mt-1 text-sm text-red-800">
            Impossible de charger les fiches de formation : {error.message}
          </p>
        </div>
      </div>
    );
  }

  const openFiche = (fiche: ProcedureFiche) => setSelectedFiche(fiche);
  const validationFor = (fiche: ProcedureFiche) => validations.find((row) => row.fiche_id === fiche.id);

  return (
    <div className="space-y-5 pb-8">
      <div>
        <h1 className="flex flex-wrap items-center gap-2 text-3xl font-bold tracking-tight">
          Formations & Procédures
          {isFormateur && <Badge variant="secondary">Éditeur</Badge>}
        </h1>
        {error && isFormateur && (
          <p className="mt-2 text-sm text-red-700">
            Impossible de charger les fiches : {error.message}. L&apos;éditeur reste disponible.
          </p>
        )}
        {hasNoCompetences ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Aucune compétence RH enregistrée : aucune fiche à remplir (progression 0/0).
          </p>
        ) : options.formationsObligatoires ? (
          <p className="mt-2 text-sm text-muted-foreground">
            Progression globale{' '}
            <span
              className={cn(
                'font-semibold',
                global.total > 0 && global.done === global.total ? 'text-emerald-700' : 'text-red-600'
              )}
            >
              {global.done}/{global.total}
            </span>
            {global.revalidate > 0 ? ` · ${global.revalidate} à revalider` : ''}
          </p>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            Validation des fiches requises désactivée (Options GM).
          </p>
        )}
      </div>

      <GameScopeSelect catalog={selectableCatalog} value={gameId} onChange={onGameChange} />

      <Tabs value={activeTab} onValueChange={onTabChange} className="w-full">
        <TabsList className="flex h-auto w-full flex-wrap gap-1">
          {categories.map((cat) => {
            const stats = progressFor(scopedFiches, validations, cat);
            const complete = stats.total > 0 && stats.done === stats.total;
            const short = SHORT_CATEGORY_LABELS[cat];
            return (
              <TabsTrigger
                key={cat}
                value={cat}
                aria-label={
                  stats.total > 0
                    ? `${FICHE_CATEGORY_LABELS[cat]} ${stats.done} sur ${stats.total}`
                    : FICHE_CATEGORY_LABELS[cat]
                }
                className="h-auto min-h-11 min-w-[calc(50%-0.25rem)] flex-1 flex-col gap-1 whitespace-normal px-1.5 py-2 text-[11px] leading-snug sm:min-w-0 sm:flex-row sm:text-sm"
              >
                <span>
                  {short ? (
                    <>
                      <span className="sm:hidden">{short}</span>
                      <span className="hidden sm:inline">{FICHE_CATEGORY_LABELS[cat]}</span>
                    </>
                  ) : (
                    FICHE_CATEGORY_LABELS[cat]
                  )}
                </span>
                {options.formationsObligatoires && stats.total > 0 && (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums sm:text-xs',
                      complete ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
                    )}
                  >
                    {stats.done}/{stats.total}
                  </span>
                )}
              </TabsTrigger>
            );
          })}
          {isFormateur && (
            <TabsTrigger
              value="admin"
              className="h-auto min-h-11 min-w-[calc(50%-0.25rem)] flex-1 whitespace-normal px-1.5 py-2 text-[11px] sm:min-w-0 sm:text-sm"
            >
              Éditeur
            </TabsTrigger>
          )}
        </TabsList>

        {categories.map((category) => {
          const categoryFiches = sortFichesByOrder(
            filteredFiches.filter((fiche) => fiche.category === category)
          );
          return (
            <TabsContent key={category} value={category} className="mt-4 space-y-4">
              <div className="relative">
                <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  type="search"
                  placeholder="Rechercher une fiche..."
                  className="pl-10"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>

              {categoryFiches.length === 0 ? (
                <Card>
                  <CardContent className="py-8 text-center text-muted-foreground">
                    {searchTerm
                      ? 'Aucune fiche ne correspond à votre recherche.'
                      : hasNoCompetences
                        ? 'Aucune compétence RH : aucune fiche à remplir.'
                        : 'Aucune fiche dans cette catégorie.'}
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-6">
                  {groupFichesBySubGroup(categoryFiches).map((group) => (
                    <section key={group.value ?? 'general'} className="space-y-2">
                      <h3 className="border-l-4 border-primary pl-2.5 text-base font-bold leading-tight text-foreground">
                        {group.label}
                      </h3>
                      <ul className="divide-y rounded-lg border bg-card">
                        {group.fiches.map((fiche) => {
                          const required = options.formationsObligatoires && fiche.is_required !== false;
                          const status = ficheStatus(fiche, validationFor(fiche));
                          return (
                            <li key={fiche.id}>
                              <button
                                type="button"
                                onClick={() => openFiche(fiche)}
                                className="flex w-full min-w-0 items-start justify-between gap-2 px-3 py-2 text-left hover:bg-muted/50 sm:gap-3 sm:py-3"
                              >
                                <span className="min-w-0 flex-1">
                                  <span className="block font-medium leading-snug">{fiche.title}</span>
                                  <FicheScopeBadges fiche={fiche} catalog={selectableCatalog} className="mt-1" />
                                  {fiche.summary && (
                                    <span
                                      className="mt-0.5 block min-w-0 truncate text-[11px] leading-tight text-muted-foreground sm:text-xs"
                                      title={fiche.summary}
                                    >
                                      {fiche.summary}
                                    </span>
                                  )}
                                  {required && status === 'revalidate' && (
                                    <span className="mt-0.5 block text-xs text-amber-700">
                                      Procédure mise à jour — à relire
                                    </span>
                                  )}
                                </span>
                                <span className="flex shrink-0 flex-col items-end gap-1">
                                  {required ? (
                                    <Badge variant={statusVariant(status)}>
                                      {TRAINING_STATUS_LABELS[status]}
                                    </Badge>
                                  ) : (
                                    <Badge variant="outline">Facultative</Badge>
                                  )}
                                  {fiche.is_placeholder && (
                                    <Badge variant="warning" className="text-[10px]">
                                      À compléter
                                    </Badge>
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </TabsContent>
          );
        })}

        {isFormateur && (
          <TabsContent value="admin" className="mt-4">
            <TrainingAdmin
              fiches={fiches}
              catalog={catalog}
              gmId={gmId}
              myValidations={validations}
              onFichesChanged={reload}
            />
          </TabsContent>
        )}
      </Tabs>

      <Sheet open={!!selectedFiche} onOpenChange={() => setSelectedFiche(null)}>
        <SheetContent
          side="right"
          className="w-full max-w-full bg-background sm:max-w-lg overflow-y-auto pb-0"
        >
          {selectedFiche && (
            <>
              <SheetHeader>
                <SheetTitle>{selectedFiche.title}</SheetTitle>
                {selectedFiche.summary && (
                  <SheetDescription>{selectedFiche.summary}</SheetDescription>
                )}
              </SheetHeader>
              <div className="mt-6 space-y-4">
                <FicheViewer fiche={selectedFiche} compact />
                {options.formationsObligatoires && selectedFiche.is_required !== false && (
                  <FicheValidationPanel
                    fiche={selectedFiche}
                    gmId={gmId}
                    validation={validationFor(selectedFiche)}
                    onValidated={() => {
                      loadValidations();
                    }}
                  />
                )}
              </div>
              <div className="sticky bottom-0 -mx-6 mt-6 border-t bg-background/95 px-6 py-3 backdrop-blur">
                <SheetClose asChild>
                  <Button variant="outline" className="w-full">
                    Fermer
                  </Button>
                </SheetClose>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
