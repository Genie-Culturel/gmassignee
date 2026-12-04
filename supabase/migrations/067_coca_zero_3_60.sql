-- 067_coca_zero_3_60
-- Coca-Cola Zéro / Coca Zero : prix de vente 3.50 → 3.60 (complément carte 2026-12-04).
-- gh_sales_products.unit_price et products.price uniquement.
-- Mise à jour par id + nom exact. Pas de renommage, création, suppression.
-- Ne touche pas purchase_price, gh_session_sales, ni stock_movements.
-- ROLLBACK : voir rollback_066_bar_card_prices_2026_12_04.sql (lignes Coca Zéro ajoutées).

UPDATE public.gh_sales_products AS p
SET unit_price = 3.60,
    updated_at = now()
WHERE p.id = '896aa1a9-2219-4e14-972d-0eeaf97bf55d'::uuid
  AND p.name = 'Coca-Cola Zéro';

UPDATE public.products AS p
SET price = 3.60,
    updated_at = now()
WHERE p.id = '5d432235-552e-49a0-9f44-d10219aa69cd'::uuid
  AND p.name = 'Coca Zero';
