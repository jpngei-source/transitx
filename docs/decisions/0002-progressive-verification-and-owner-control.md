# 0002: Progressive verification per capability, and a single protected platform owner

Date: 2026-12-02. Status: accepted.

## Context

Sign-up must be quick, yet transport activities need licences, insurance and identity checks that differ by country. The owner must keep full control of the platform.

## Decision

- Sign-up creates a profile from the Auth account (name plus verified phone or email). Every user starts as a passenger.
- Verification is granted per capability (`share_private_journeys`, `carry_cargo_for_hire`, and so on) and per country. Required documents are rows in `verification_requirements`, editable by admins without code.
- Users move their own submission only from draft to pending (and only once every mandatory document is attached), or from rejected back to draft. Decisions are made only through `review_submission()`, by reviewers who cannot decide their own submissions. A rejection must carry a reason.
- An approval expires with the earliest expiring document. `has_capability()` is the server-side check for every restricted action.
- The trust badge (`basic`, `contact_verified`, `identity_verified`, `provider_pending`, `provider_verified`) is derived, never stored, so it cannot drift.
- Exactly one `platform_owner` exists. The owner row can only change through a deliberate owner transfer run by the service role. Only the owner grants or removes admin roles.
- `audit_log` is append-only, enforced by triggers that also block the database owner.

## Consequences

New countries and rule changes are configuration. Owner transfer is intentionally a manual, service-level operation.
