-- 068b : search_path fixe sur les 3 fonctions utilitaires (linter function_search_path_mutable)
ALTER FUNCTION public.gh_pages_payment_label(text, boolean) SET search_path = public;
ALTER FUNCTION public.gh_planning_payment(text) SET search_path = public;
ALTER FUNCTION public.gh_is_planning_sale(public.stock_movements) SET search_path = public;
