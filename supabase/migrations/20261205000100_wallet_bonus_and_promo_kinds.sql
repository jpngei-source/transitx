-- New kinds of wallet credit for the boda boda pilot: the welcome bonus and promo codes.
-- On its own because Postgres can't use a new enum value in the same transaction that adds it.

alter type public.wallet_entry_kind add value if not exists 'bonus';
alter type public.wallet_entry_kind add value if not exists 'promo';
