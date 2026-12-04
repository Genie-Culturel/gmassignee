-- 066_bar_card_prices_2026_12_04
-- Aligner les prix de vente sur la carte officielle Self Service Bar (2026-12-04).
-- gh_sales_products.unit_price (catalogue Pages « Ventes & encaissement »)
-- et products.price (Prix de vente du module Stock Lovable).
-- Correspondance stock via gh_sales_stock_map (noms différents, ids stables).
-- Ne renomme, ne crée et ne supprime aucun produit.
-- Ne touche pas purchase_price, gh_session_sales, ni stock_movements (historique inchangé).
-- Coca-Cola Zéro / Coca Zero, Eau, Café (déjà 3.60), Pop Corn (déjà 4.00)
-- et les autres articles hors carte ne sont pas modifiés.
--
-- ROLLBACK : voir rollback_066_bar_card_prices_2026_12_04.sql

-- 1) Catalogue ventes Pages
UPDATE public.gh_sales_products AS p
SET unit_price = t.new_price,
    updated_at = now()
FROM (VALUES
  ('35f294df-8660-4961-8120-c562f282dc49'::uuid, 'Coca-Cola',             3.60),
  ('95a9c0b5-d9f4-4370-9a66-efb227b26df2'::uuid, 'Neastea Citron',        3.60),
  ('456ceaf0-660a-4019-800e-2cdc3de459f7'::uuid, 'Neastea Pêche',         3.60),
  ('318ef6b0-b5f1-41dd-9e6f-3675c3fd7bda'::uuid, 'Red Bull',              4.50),
  ('0f740c36-298a-4523-8140-419e0882d367'::uuid, 'Fendant 75 cl',        25.00),
  ('15cf7c0a-2cf0-4cd1-b060-036e15aabe4e'::uuid, 'Fendant 50 cl',        18.00),
  ('346fb8c5-01fe-478d-af95-e3ed58019f29'::uuid, 'Assemblage Rouge 75cl', 26.00),
  ('526f9f73-3c02-4f19-9a80-0496a9ba1fb4'::uuid, 'Bière Valaisanne',      4.00)
) AS t(id, name, new_price)
WHERE p.id = t.id
  AND p.name = t.name;

-- 2) Prix de vente du stock Lovable (products.price uniquement, pas purchase_price)
UPDATE public.products AS p
SET price = t.new_price,
    updated_at = now()
FROM (VALUES
  ('398708e3-c840-4f1d-8d06-511e42636f83'::uuid, 'Coca Cola',              3.60),
  ('fb6458eb-a61d-4689-82f7-ddef20ce109c'::uuid, 'Neastea Lemon',          3.60),
  ('07372dd9-0a65-46db-8c81-8a3899c5f0dd'::uuid, 'Neastea Peche',          3.60),
  ('dbf0a9c4-0959-4c66-a201-754260af78ba'::uuid, 'RedBull',                4.50),
  ('6f43d10c-1998-4781-a670-9dcddcba48bf'::uuid, 'Fendant 75cl',          25.00),
  ('9be67bcf-418f-48fa-99f6-25de8d3f6c78'::uuid, 'Fendant 50cl',          18.00),
  ('686d1d32-fac4-438d-b236-41eba7abbb90'::uuid, 'Assemblage Rouge 75cl',  26.00),
  ('9055d7d0-6313-41ab-967f-0754dab01c02'::uuid, 'Biere valaisanne',       4.00)
) AS t(id, name, new_price)
WHERE p.id = t.id
  AND p.name = t.name;
