-- New wallet movement kind for invite rewards. Kept in its own migration because a new enum value
-- can only be used after the transaction that adds it has committed.
alter type public.wallet_entry_kind add value if not exists 'referral';
