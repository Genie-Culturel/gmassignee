-- 068_sales_sync_planning — 2026-12-04
-- Ventes Pages (« Ventes & encaissement », gh_session_sales) <-> « Résumé des Ventes » du planning Lovable
-- (stock_movements de type 'sale' avec event_id = activities.id).
--
-- Principe : une vente réelle = UN SEUL mouvement de stock.
--  A) Vente saisie dans Pages : le mouvement 'GHS-<id ligne>' existant (trigger du 12.11) reçoit maintenant
--     event_id = activité planning de la session -> visible dans « Résumé des Ventes ».
--     Modifier / supprimer ce mouvement dans Lovable -> la ligne Pages suit.
--  B) Vente saisie dans le planning Lovable : son mouvement reste la seule déduction de stock. Une ligne
--     « miroir » est créée dans la session Pages liée (gh_session_sales.planning_movement_id = id du mouvement),
--     sans mouvement GHS. Modifier / supprimer d'un côté -> l'autre suit.
--  Session Pages créée après la vente planning : les ventes de l'événement sont reprises à la création.
--  Session annulée : les lignes miroir sont retirées de la session (les ventes restent dans le planning).
--  Exclus : ventes Auto Vinum / produits DV Vinum (comme avant), lignes Pages sans produit stock (Autre, forfaits).
--  Anti-boucle : réglage de transaction gh.sales_sync = 'on' pendant toute propagation interne.
-- ROLLBACK : voir /workspace/gm-sales-sync/rollback_068_sales_sync_planning.sql

-- 1) Lien miroir
ALTER TABLE public.gh_session_sales ADD COLUMN IF NOT EXISTS planning_movement_id uuid;
COMMENT ON COLUMN public.gh_session_sales.planning_movement_id IS
  'Vente saisie dans le planning Lovable : id du mouvement stock_movements correspondant (ligne miroir, aucun mouvement GHS).';
CREATE UNIQUE INDEX IF NOT EXISTS gh_session_sales_planning_movement_uniq
  ON public.gh_session_sales (planning_movement_id) WHERE planning_movement_id IS NOT NULL;

-- 2) Petits utilitaires
CREATE OR REPLACE FUNCTION public.gh_sales_sync_active()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT COALESCE(current_setting('gh.sales_sync', true), '') = 'on'
$$;

-- Activité planning (activities.id) d'une session Pages, ou NULL
CREATE OR REPLACE FUNCTION public.gh_session_planning_event(p_session_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_pa text; v_as text; v_id text;
  re constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  SELECT planning_activity_id, assignment_id INTO v_pa, v_as FROM public.gh_vr_sessions WHERE id = p_session_id;
  IF COALESCE(v_pa, '') ~ re THEN v_id := v_pa;
  ELSIF split_part(COALESCE(v_as, ''), ':', 1) ~ re THEN v_id := split_part(v_as, ':', 1);
  END IF;
  IF v_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.activities a WHERE a.id = v_id::uuid) THEN
    RETURN NULL;
  END IF;
  RETURN v_id::uuid;
END;
$$;

-- Session Pages active liée à une activité planning (la plus récente, ouverte d'abord)
CREATE OR REPLACE FUNCTION public.gh_planning_event_session(p_event_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT s.id FROM public.gh_vr_sessions s
  WHERE p_event_id IS NOT NULL AND s.cancelled_at IS NULL
    AND (s.planning_activity_id = p_event_id::text
         OR s.assignment_id = p_event_id::text
         OR s.assignment_id LIKE p_event_id::text || ':%')
  ORDER BY (s.ended_at IS NULL) DESC, s.started_at DESC
  LIMIT 1
$$;

-- Libellé « Mode de paiement » côté planning pour une ligne Pages
CREATE OR REPLACE FUNCTION public.gh_pages_payment_label(p_method text, p_offered boolean)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_offered THEN 'Offert'
    WHEN p_method = 'twint' THEN 'Twint'
    WHEN p_method = 'carte' THEN 'CB - Stripe'
    WHEN p_method = 'especes' THEN 'Espèces'
    WHEN p_method = 'facture' THEN 'Par facture (prévenir le secrétariat)'
    ELSE COALESCE(p_method, 'Twint') END
$$;

-- Mode de paiement Pages à partir des notes d'une vente planning
CREATE OR REPLACE FUNCTION public.gh_planning_payment(p_notes text, OUT method public.gh_payment_method, OUT offered boolean)
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v text := lower(btrim(COALESCE(substring(p_notes from 'Mode de paiement: (.*)$'), '')));
BEGIN
  offered := false; method := 'twint';
  IF v = '' OR v LIKE 'twint%' THEN method := 'twint';
  ELSIF v LIKE '%offert%' OR v LIKE '%vinum%' THEN offered := true;   -- Offert / Option Vinum : rien à encaisser
  ELSIF v LIKE '%factur%' THEN method := 'facture';
  ELSIF v LIKE '%stripe%' OR v LIKE 'cb%' OR v LIKE '%carte%' THEN method := 'carte';
  ELSIF v LIKE 'esp%' THEN method := 'especes';
  END IF;
END;
$$;

-- Vente planning concernée par la synchro ?
CREATE OR REPLACE FUNCTION public.gh_is_planning_sale(m public.stock_movements)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT m.movement_type = 'sale' AND m.event_id IS NOT NULL AND COALESCE(m.quantity, 0) < 0
     AND COALESCE(m.reference, '') NOT LIKE 'GHS-%'
     AND COALESCE(m.notes, '') NOT ILIKE 'Auto Vinum%'
     AND m.product_id NOT IN ('3baeb92d-bce0-470e-99c1-518228639237','c99836ce-cc8f-4703-a0d7-cde4ca0d0c45',
                              '971ba8f1-3095-4b43-a71d-cc0636ec9116','9d81ea06-0503-4c0c-8749-ef02e547ab30')
$$;

-- Totaux de session (mêmes règles que Pages : offert hors totaux, facture à part)
CREATE OR REPLACE FUNCTION public.gh_recompute_session_sales_totals(p_session_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.gh_vr_sessions s
     SET total_collected = COALESCE((SELECT sum(ss.quantity * ss.unit_price) FROM public.gh_session_sales ss
                                     WHERE ss.session_id = s.id AND NOT ss.is_offered AND ss.payment_method <> 'facture'), 0),
         total_to_invoice = COALESCE((SELECT sum(ss.quantity * ss.unit_price) FROM public.gh_session_sales ss
                                      WHERE ss.session_id = s.id AND NOT ss.is_offered AND ss.payment_method = 'facture'), 0)
   WHERE s.id = p_session_id
$$;

-- 3) Créer / mettre à jour la ligne miroir d'une vente planning (appelé sous gh.sales_sync = on)
CREATE OR REPLACE FUNCTION public.gh_upsert_planning_mirror(p_movement_id uuid, p_session_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m public.stock_movements%ROWTYPE;
  v_row public.gh_session_sales%ROWTYPE;
  v_session uuid; v_sp uuid; v_units integer; v_name text; v_catalog numeric; v_unit numeric;
  v_qty integer; v_method public.gh_payment_method; v_offered boolean;
  v_prev text := current_setting('gh.sales_sync', true);
BEGIN
  PERFORM set_config('gh.sales_sync', 'on', true);
  SELECT * INTO m FROM public.stock_movements WHERE id = p_movement_id;
  SELECT * INTO v_row FROM public.gh_session_sales WHERE planning_movement_id = p_movement_id;

  IF NOT FOUND THEN
    v_row.id := NULL;
  END IF;

  IF m.id IS NULL OR NOT COALESCE(public.gh_is_planning_sale(m), false) THEN
    IF v_row.id IS NOT NULL THEN
      DELETE FROM public.gh_session_sales WHERE id = v_row.id;
      PERFORM public.gh_recompute_session_sales_totals(v_row.session_id);
    END IF;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
    RETURN NULL;
  END IF;

  v_session := COALESCE(v_row.session_id, p_session_id, public.gh_planning_event_session(m.event_id));
  IF v_session IS NULL THEN
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
    RETURN NULL;
  END IF;

  SELECT sales_product_id, units_per_sale INTO v_sp, v_units
    FROM public.gh_sales_stock_map WHERE stock_product_id = m.product_id AND is_active
    ORDER BY created_at LIMIT 1;
  v_units := COALESCE(v_units, 1);
  IF v_sp IS NOT NULL THEN
    SELECT name INTO v_name FROM public.gh_sales_products WHERE id = v_sp;
  END IF;
  IF v_name IS NULL THEN
    v_sp := NULL; v_units := 1;
    SELECT name INTO v_name FROM public.products WHERE id = m.product_id;
  END IF;
  v_catalog := round(COALESCE(NULLIF(m.unit_price, 0), (SELECT price FROM public.products WHERE id = m.product_id), 0) * v_units, 2);
  v_qty := CASE WHEN (-m.quantity) % v_units = 0 THEN (-m.quantity) / v_units ELSE -m.quantity END;
  SELECT pp.method, pp.offered INTO v_method, v_offered FROM public.gh_planning_payment(m.notes) pp;
  -- Ligne déjà offerte côté Pages et prix 0 côté planning : rester offerte
  IF v_row.id IS NOT NULL AND v_row.is_offered AND COALESCE(m.unit_price, 0) = 0 THEN v_offered := true; END IF;
  v_unit := CASE WHEN v_offered THEN 0 ELSE v_catalog END;

  IF v_row.id IS NULL THEN
    INSERT INTO public.gh_session_sales
      (session_id, product_id, product_name, quantity, unit_price, payment_method, is_invoiced, is_offered,
       catalog_unit_price, notes, planning_movement_id)
    VALUES
      (v_session, v_sp, v_name, v_qty, v_unit, v_method, (NOT v_offered AND v_method = 'facture'), v_offered,
       v_catalog, left('Saisie dans le planning' || COALESCE(' - ' || m.notes, ''), 250), m.id)
    RETURNING id INTO v_row.id;
  ELSE
    UPDATE public.gh_session_sales
       SET product_id = v_sp, product_name = v_name, quantity = v_qty, unit_price = v_unit,
           payment_method = v_method, is_invoiced = (NOT v_offered AND v_method = 'facture'),
           is_offered = v_offered, catalog_unit_price = v_catalog
     WHERE id = v_row.id
       AND (product_name IS DISTINCT FROM v_name OR quantity IS DISTINCT FROM v_qty
            OR unit_price IS DISTINCT FROM v_unit OR payment_method IS DISTINCT FROM v_method
            OR is_offered IS DISTINCT FROM v_offered OR catalog_unit_price IS DISTINCT FROM v_catalog);
  END IF;
  PERFORM public.gh_recompute_session_sales_totals(v_session);
  PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
  RETURN v_row.id;
END;
$$;

-- 4) Pages -> stock : mouvement GHS (même logique qu'avant) + event_id du planning + mode de paiement.
--    Les lignes miroir n'ont jamais de mouvement GHS.
CREATE OR REPLACE FUNCTION public.gh_sync_session_sale_stock(p_sale_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ref text := 'GHS-' || p_sale_id::text;
  s public.gh_session_sales%ROWTYPE;
  v_sess record;
  v_sales_product uuid;
  v_stock_product uuid;
  v_units integer;
  v_qty integer;
  v_gm uuid;
  v_notes text;
  v_event uuid;
  v_prev text := current_setting('gh.sales_sync', true);
BEGIN
  PERFORM set_config('gh.sales_sync', 'on', true);

  SELECT * INTO s FROM public.gh_session_sales WHERE id = p_sale_id;
  IF NOT FOUND OR s.planning_movement_id IS NOT NULL THEN
    DELETE FROM public.stock_movements WHERE reference = v_ref;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
    RETURN;
  END IF;

  SELECT id, gm_id, cancelled_at, game, group_name, session_date
    INTO v_sess FROM public.gh_vr_sessions WHERE id = s.session_id;
  IF NOT FOUND OR v_sess.cancelled_at IS NOT NULL THEN
    DELETE FROM public.stock_movements WHERE reference = v_ref;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
    RETURN;
  END IF;

  v_sales_product := s.product_id;
  IF v_sales_product IS NULL THEN
    SELECT id INTO v_sales_product FROM public.gh_sales_products
     WHERE lower(btrim(name)) = lower(btrim(s.product_name))
     ORDER BY is_active DESC LIMIT 1;
  END IF;

  SELECT m.stock_product_id, m.units_per_sale INTO v_stock_product, v_units
    FROM public.gh_sales_stock_map m
   WHERE m.sales_product_id = v_sales_product AND m.is_active;

  IF v_stock_product IS NULL
     OR COALESCE(s.quantity, 0) <= 0
     OR v_stock_product IN ('3baeb92d-bce0-470e-99c1-518228639237','c99836ce-cc8f-4703-a0d7-cde4ca0d0c45',
                            '971ba8f1-3095-4b43-a71d-cc0636ec9116','9d81ea06-0503-4c0c-8749-ef02e547ab30') THEN
    DELETE FROM public.stock_movements WHERE reference = v_ref;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
    RETURN;
  END IF;

  v_qty := s.quantity * v_units;
  v_event := public.gh_session_planning_event(s.session_id);
  SELECT p.gm_id INTO v_gm FROM public.profiles p WHERE p.user_id = v_sess.gm_id LIMIT 1;
  -- Même texte qu'avant (1re ligne du groupe), + « Mode de paiement: … » en fin (lu par le planning)
  v_notes := left(
    'Vente Pages VR' || CASE WHEN s.is_offered THEN ' (Offert)' ELSE '' END
    || ' - ' || COALESCE(v_sess.game, 'Session')
    || COALESCE(' - ' || NULLIF(btrim(split_part(COALESCE(v_sess.group_name, ''), E'\n', 1)), ''), '')
    || ' - ' || to_char(COALESCE(v_sess.session_date, (now() AT TIME ZONE 'Europe/Zurich')::date), 'DD/MM/YYYY')
    || ' - ' || s.product_name, 190)
    || ' - Mode de paiement: ' || public.gh_pages_payment_label(s.payment_method::text, s.is_offered);

  INSERT INTO public.stock_movements
    (product_id, movement_type, quantity, unit_price, reference, notes, event_id, gm_id, created_by)
  VALUES
    (v_stock_product, 'sale', -v_qty,
     CASE WHEN s.is_offered THEN 0 ELSE round(COALESCE(s.unit_price, 0) / v_units, 2) END,
     v_ref, v_notes, v_event, v_gm, v_sess.gm_id)
  ON CONFLICT (reference) WHERE reference LIKE 'GHS-%'
  DO UPDATE SET product_id = EXCLUDED.product_id,
                quantity   = EXCLUDED.quantity,
                unit_price = EXCLUDED.unit_price,
                notes      = EXCLUDED.notes,
                event_id   = EXCLUDED.event_id,
                gm_id      = EXCLUDED.gm_id
  WHERE stock_movements.product_id IS DISTINCT FROM EXCLUDED.product_id
     OR stock_movements.quantity   IS DISTINCT FROM EXCLUDED.quantity
     OR stock_movements.unit_price IS DISTINCT FROM EXCLUDED.unit_price
     OR stock_movements.notes      IS DISTINCT FROM EXCLUDED.notes
     OR stock_movements.event_id   IS DISTINCT FROM EXCLUDED.event_id
     OR stock_movements.gm_id      IS DISTINCT FROM EXCLUDED.gm_id;

  PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
END;
$$;
REVOKE ALL ON FUNCTION public.gh_sync_session_sale_stock(uuid) FROM public, anon, authenticated;

-- 5) Trigger existant gh_session_sales -> stock : même comportement, sous gh.sales_sync = on
CREATE OR REPLACE FUNCTION public.gh_session_sales_stock_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_prev text := current_setting('gh.sales_sync', true);
BEGIN
  BEGIN
    PERFORM set_config('gh.sales_sync', 'on', true);
    IF TG_OP = 'DELETE' THEN
      DELETE FROM public.stock_movements WHERE reference = 'GHS-' || OLD.id::text;
    ELSE
      IF TG_OP = 'UPDATE' AND OLD.id <> NEW.id THEN
        DELETE FROM public.stock_movements WHERE reference = 'GHS-' || OLD.id::text;
      END IF;
      PERFORM public.gh_sync_session_sale_stock(NEW.id);
    END IF;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gh_session_sales -> stock: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

-- 6) Garde : un client ne peut ni poser ni changer le lien miroir
CREATE OR REPLACE FUNCTION public.gh_session_sales_mirror_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT public.gh_sales_sync_active() THEN
    IF TG_OP = 'INSERT' THEN
      NEW.planning_movement_id := NULL;
    ELSE
      NEW.planning_movement_id := OLD.planning_movement_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_gh_session_sales_mirror_guard ON public.gh_session_sales;
CREATE TRIGGER trg_gh_session_sales_mirror_guard
  BEFORE INSERT OR UPDATE ON public.gh_session_sales
  FOR EACH ROW EXECUTE FUNCTION public.gh_session_sales_mirror_guard();

-- 7) Pages modifie / supprime une ligne miroir -> le mouvement planning suit
CREATE OR REPLACE FUNCTION public.gh_session_sales_planning_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prev text := current_setting('gh.sales_sync', true);
  v_stock uuid; v_units integer; v_sp uuid; v_label text; v_notes text; v_sess_ok boolean;
BEGIN
  IF public.gh_sales_sync_active() THEN RETURN NULL; END IF;
  BEGIN
    PERFORM set_config('gh.sales_sync', 'on', true);
    IF TG_OP = 'DELETE' THEN
      IF OLD.planning_movement_id IS NOT NULL THEN
        -- Session supprimée (cascade) ou annulée : la vente reste dans le planning
        SELECT (s.cancelled_at IS NULL) INTO v_sess_ok FROM public.gh_vr_sessions s WHERE s.id = OLD.session_id;
        IF COALESCE(v_sess_ok, false) THEN
          DELETE FROM public.stock_movements WHERE id = OLD.planning_movement_id;
        END IF;
      END IF;
    ELSIF TG_OP = 'UPDATE' AND NEW.planning_movement_id IS NOT NULL
          AND (OLD.product_name IS DISTINCT FROM NEW.product_name OR OLD.quantity IS DISTINCT FROM NEW.quantity
               OR OLD.unit_price IS DISTINCT FROM NEW.unit_price OR OLD.payment_method IS DISTINCT FROM NEW.payment_method
               OR OLD.is_offered IS DISTINCT FROM NEW.is_offered) THEN
      IF OLD.product_name IS DISTINCT FROM NEW.product_name THEN
        v_sp := NEW.product_id;
        IF v_sp IS NULL THEN
          SELECT id INTO v_sp FROM public.gh_sales_products
           WHERE lower(btrim(name)) = lower(btrim(NEW.product_name)) ORDER BY is_active DESC LIMIT 1;
        END IF;
        SELECT stock_product_id, units_per_sale INTO v_stock, v_units
          FROM public.gh_sales_stock_map WHERE sales_product_id = v_sp AND is_active;
        IF v_stock IS NULL OR NEW.quantity <= 0 THEN
          -- Nouveau produit sans stock : la vente planning est retirée, la ligne devient une ligne Pages
          DELETE FROM public.stock_movements WHERE id = NEW.planning_movement_id;
          UPDATE public.gh_session_sales SET planning_movement_id = NULL WHERE id = NEW.id;
          PERFORM public.gh_sync_session_sale_stock(NEW.id);
          PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
          RETURN NULL;
        END IF;
      ELSE
        SELECT sm.product_id INTO v_stock FROM public.stock_movements sm WHERE sm.id = NEW.planning_movement_id;
        SELECT units_per_sale INTO v_units FROM public.gh_sales_stock_map WHERE stock_product_id = v_stock AND is_active LIMIT 1;
      END IF;
      v_units := COALESCE(v_units, 1);
      v_label := public.gh_pages_payment_label(NEW.payment_method::text, NEW.is_offered);
      UPDATE public.stock_movements sm
         SET product_id = COALESCE(v_stock, sm.product_id),
             quantity = -(GREATEST(NEW.quantity, 1) * v_units),
             unit_price = CASE WHEN NEW.is_offered THEN 0 ELSE round(NEW.unit_price / v_units, 2) END,
             notes = CASE WHEN COALESCE(sm.notes, '') ~ 'Mode de paiement: '
                          THEN regexp_replace(sm.notes, 'Mode de paiement: .*$', 'Mode de paiement: ' || v_label)
                          ELSE left(COALESCE(sm.notes || ' - ', '') || 'Mode de paiement: ' || v_label, 250) END
       WHERE sm.id = NEW.planning_movement_id;
    END IF;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gh_session_sales -> planning: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_gh_session_sales_planning ON public.gh_session_sales;
CREATE TRIGGER trg_gh_session_sales_planning
  AFTER UPDATE OR DELETE ON public.gh_session_sales
  FOR EACH ROW EXECUTE FUNCTION public.gh_session_sales_planning_trigger();

-- 8) Lovable (planning / stock) -> Pages
CREATE OR REPLACE FUNCTION public.gh_stock_movements_pages_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prev text := current_setting('gh.sales_sync', true);
  v_sale_id uuid; v_row public.gh_session_sales%ROWTYPE; v_units integer;
BEGIN
  IF public.gh_sales_sync_active() THEN RETURN NULL; END IF;
  BEGIN
    PERFORM set_config('gh.sales_sync', 'on', true);
    IF TG_OP = 'DELETE' THEN
      IF COALESCE(OLD.reference, '') LIKE 'GHS-%' THEN
        BEGIN v_sale_id := substring(OLD.reference from 5)::uuid; EXCEPTION WHEN OTHERS THEN v_sale_id := NULL; END;
        SELECT * INTO v_row FROM public.gh_session_sales WHERE id = v_sale_id;
      ELSE
        SELECT * INTO v_row FROM public.gh_session_sales WHERE planning_movement_id = OLD.id;
      END IF;
      IF v_row.id IS NOT NULL THEN
        DELETE FROM public.gh_session_sales WHERE id = v_row.id;
        PERFORM public.gh_recompute_session_sales_totals(v_row.session_id);
      END IF;
    ELSIF COALESCE(NEW.reference, '') LIKE 'GHS-%' THEN
      -- Vente Pages modifiée dans Lovable (quantité / prix) -> ligne Pages
      IF TG_OP = 'UPDATE' AND NEW.movement_type = 'sale' AND NEW.quantity < 0
         AND (OLD.quantity IS DISTINCT FROM NEW.quantity OR OLD.unit_price IS DISTINCT FROM NEW.unit_price) THEN
        BEGIN v_sale_id := substring(NEW.reference from 5)::uuid; EXCEPTION WHEN OTHERS THEN v_sale_id := NULL; END;
        SELECT * INTO v_row FROM public.gh_session_sales WHERE id = v_sale_id;
        IF v_row.id IS NOT NULL THEN
          SELECT m.units_per_sale INTO v_units FROM public.gh_sales_stock_map m
           WHERE m.stock_product_id = NEW.product_id AND m.is_active LIMIT 1;
          v_units := COALESCE(v_units, 1);
          UPDATE public.gh_session_sales
             SET quantity = CASE WHEN (-NEW.quantity) % v_units = 0 THEN (-NEW.quantity) / v_units ELSE -NEW.quantity END,
                 unit_price = CASE WHEN is_offered OR NEW.unit_price IS NULL OR OLD.unit_price IS NOT DISTINCT FROM NEW.unit_price
                                   THEN unit_price ELSE round(NEW.unit_price * v_units, 2) END
           WHERE id = v_row.id;
          -- Le trigger existant réaligne le mouvement GHS (ex. prix offert = 0)
          PERFORM public.gh_sync_session_sale_stock(v_row.id);
          PERFORM public.gh_recompute_session_sales_totals(v_row.session_id);
        END IF;
      END IF;
    ELSE
      -- Vente saisie dans le planning : créer / mettre à jour / retirer la ligne miroir
      IF COALESCE(public.gh_is_planning_sale(NEW), false)
         OR EXISTS (SELECT 1 FROM public.gh_session_sales WHERE planning_movement_id = NEW.id) THEN
        PERFORM public.gh_upsert_planning_mirror(NEW.id);
      END IF;
    END IF;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
  EXCEPTION WHEN OTHERS THEN
    -- Ne jamais bloquer une vente / un mouvement Lovable à cause de Pages
    RAISE WARNING 'stock_movements -> Pages: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_stock_movements_pages_sync ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_pages_sync
  AFTER INSERT OR UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.gh_stock_movements_pages_trigger();

-- 9) Session Pages créée / liée / annulée -> reprendre ou retirer les ventes planning de l'événement
CREATE OR REPLACE FUNCTION public.gh_vr_sessions_planning_sales_trigger()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_prev text := current_setting('gh.sales_sync', true);
  v_event uuid; r record;
BEGIN
  IF public.gh_sales_sync_active() THEN RETURN NULL; END IF;
  BEGIN
    PERFORM set_config('gh.sales_sync', 'on', true);
    IF NEW.cancelled_at IS NOT NULL THEN
      IF TG_OP = 'UPDATE' AND OLD.cancelled_at IS NULL THEN
        DELETE FROM public.gh_session_sales WHERE session_id = NEW.id AND planning_movement_id IS NOT NULL;
        PERFORM public.gh_recompute_session_sales_totals(NEW.id);
      END IF;
    ELSE
      v_event := public.gh_session_planning_event(NEW.id);
      IF v_event IS NOT NULL AND public.gh_planning_event_session(v_event) = NEW.id THEN
        FOR r IN
          SELECT sm.id FROM public.stock_movements sm
           WHERE sm.event_id = v_event AND COALESCE(public.gh_is_planning_sale(sm), false)
             AND NOT EXISTS (SELECT 1 FROM public.gh_session_sales x WHERE x.planning_movement_id = sm.id)
           ORDER BY sm.created_at
        LOOP
          PERFORM public.gh_upsert_planning_mirror(r.id, NEW.id);
        END LOOP;
      END IF;
    END IF;
    PERFORM set_config('gh.sales_sync', COALESCE(v_prev, ''), true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gh_vr_sessions -> ventes planning: % (%)', SQLERRM, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS trg_gh_vr_sessions_planning_sales ON public.gh_vr_sessions;
CREATE TRIGGER trg_gh_vr_sessions_planning_sales
  AFTER INSERT OR UPDATE OF planning_activity_id, assignment_id, cancelled_at ON public.gh_vr_sessions
  FOR EACH ROW EXECUTE FUNCTION public.gh_vr_sessions_planning_sales_trigger();

-- 10) Suppression d'une session par un formateur : les ventes planning restent dans le planning
CREATE OR REPLACE FUNCTION public.gh_admin_delete_session(p_session_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_steps int; v_sales int; v_media int;
BEGIN
  IF NOT public.has_formateur_role() THEN
    RAISE EXCEPTION 'Réservé aux administrateurs et formateurs' USING errcode = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.gh_vr_sessions WHERE id = p_session_id) THEN
    RAISE EXCEPTION 'Session introuvable' USING errcode = 'P0002';
  END IF;
  SELECT count(*) INTO v_steps FROM public.gh_session_steps WHERE session_id = p_session_id;
  SELECT count(*) INTO v_sales FROM public.gh_session_sales WHERE session_id = p_session_id;
  SELECT count(*) INTO v_media FROM public.gh_session_media WHERE session_id = p_session_id;
  DELETE FROM public.gh_session_steps WHERE session_id = p_session_id;
  -- Lignes miroir : retirées de Pages sans toucher la vente du planning
  PERFORM set_config('gh.sales_sync', 'on', true);
  DELETE FROM public.gh_session_sales WHERE session_id = p_session_id AND planning_movement_id IS NOT NULL;
  PERFORM set_config('gh.sales_sync', '', true);
  DELETE FROM public.gh_session_sales WHERE session_id = p_session_id;
  DELETE FROM public.gh_session_media WHERE session_id = p_session_id;
  UPDATE public.gh_bug_sessions SET vr_session_id = null WHERE vr_session_id = p_session_id;
  DELETE FROM public.gh_vr_sessions WHERE id = p_session_id;
  RETURN jsonb_build_object('steps', v_steps, 'sales', v_sales, 'media', v_media);
END;
$function$;

REVOKE ALL ON FUNCTION public.gh_session_planning_event(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.gh_planning_event_session(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.gh_recompute_session_sales_totals(uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.gh_upsert_planning_mirror(uuid, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.gh_session_sales_planning_trigger() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.gh_stock_movements_pages_trigger() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.gh_vr_sessions_planning_sales_trigger() FROM public, anon, authenticated;
