-- Notification preferences are only reachable through the indexer
-- (POST /notificaciones), which verifies the wallet's signature.
--
-- REQUIRES the indexer to use the service_role key in SUPABASE_KEY.

drop policy if exists "owner can upsert own preferences" on user_notifications;
alter table user_notifications enable row level security;
revoke all on user_notifications from anon, authenticated;
grant all on user_notifications to service_role;
