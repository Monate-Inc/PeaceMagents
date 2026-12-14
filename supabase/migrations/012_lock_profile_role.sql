-- ============================================================
-- Migration 012: stop customers promoting themselves to admin
--
-- 001 let signed-in users update every column of their own profile,
-- including role. Anyone who signed up could set role = 'admin'.
-- They may now change only their name; roles are set by the owner in
-- the SQL Editor (or by server code using the service role).
-- Safe to re-run.
-- ============================================================

revoke insert, update, delete on table public.profiles from anon, authenticated;
grant update (full_name) on table public.profiles to authenticated;
