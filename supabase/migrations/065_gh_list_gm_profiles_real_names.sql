-- Migration 065 : gh_list_gm_profiles uses the same Prénom Nom as the Lovable GM profile
-- (profiles.first_name/last_name, then game_masters, then auth full_name, then email).
-- Idempotent. Does not change RLS. The Pages client also enriches names if this
-- function has not been applied yet.

CREATE OR REPLACE FUNCTION public.gh_list_gm_profiles()
RETURNS TABLE (gm_id uuid, display_name text, email text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.has_formateur_role() THEN
    RAISE EXCEPTION 'Réservé aux administrateurs et formateurs' USING errcode = '42501';
  END IF;
  RETURN QUERY
  SELECT
    u.id,
    COALESCE(
      NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(p.first_name), ''), NULLIF(TRIM(p.last_name), ''))), ''),
      NULLIF(TRIM(CONCAT_WS(' ', NULLIF(TRIM(gm.first_name), ''), NULLIF(TRIM(gm.last_name), ''))), ''),
      NULLIF(TRIM(gm.name), ''),
      NULLIF(TRIM(u.raw_user_meta_data ->> 'full_name'), ''),
      u.email::text,
      u.id::text
    ),
    u.email::text
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.user_id = u.id
  LEFT JOIN public.game_masters gm ON gm.id = p.gm_id
  ORDER BY 2;
END;
$$;

GRANT EXECUTE ON FUNCTION public.gh_list_gm_profiles() TO authenticated;

COMMENT ON FUNCTION public.gh_list_gm_profiles IS
  'Liste les profils (auth.users) avec display_name (Prénom Nom du profil / game_masters, sinon e-mail)
   et e-mail. Réservé aux admins et formateurs (has_formateur_role).';
