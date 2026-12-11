-- Top-ups up to KSh 250,000 (James, 11 Dec 2026). That is M-Pesa's own limit for one transaction,
-- so the ceiling that admin can set rises from KSh 150,000 to KSh 250,000, and the limit is set to it.
-- The minimum stays KSh 10. The app, the M-Pesa function and the admin page read these values live.

alter table public.fee_settings drop constraint fee_settings_topup_max_minor_check;
alter table public.fee_settings
  add constraint fee_settings_topup_max_minor_check check (topup_max_minor <= 25000000); -- KSh 250,000

update public.fee_settings set topup_max_minor = 25000000, updated_at = now() where id = 1;
