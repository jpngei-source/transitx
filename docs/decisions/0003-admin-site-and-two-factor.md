# 0003: Admin site, and two-factor sign-in for every administrator

Date: 2026-12-04. Status: accepted.

## Context

Reviewers decide who may carry passengers and goods, and the platform owner controls who the
administrators are. If an administrator's password leaked, an attacker could approve fake documents,
read other users' identity documents or, with the owner's password, appoint themselves. The owner has
asked that nobody be able to take control of the platform.

## Decision

1. **Two-factor sign-in is enforced in the database, not only in the website.** Supabase Auth marks
   a session that has passed an authenticator-app code with `aal2`. `admin_role_of()` and
   `is_admin()` now ignore the current user's admin role unless the session is `aal2`. Every policy
   and function built on them (the review queue, documents, profiles, the audit log, administrator
   management) is therefore covered at once. An administrator without the second factor is treated
   exactly like an ordinary user.
2. **The admin site is a static Next.js site using only the public key.** All permission checks
   live in row-level security and the `review_submission`, `set_admin_role` and `remove_admin`
   functions, so the site holds no secrets and can be hosted anywhere.
3. **Administrators sign in with email and password, then an authenticator code.** On first sign-in
   the site walks them through setting up the authenticator app.
4. **The platform owner is set once, from the Supabase dashboard,** with
   `supabase/scripts/set-platform-owner.sql`. Neither the app nor the admin site can create or change
   the owner (enforced by the trigger from decision 0002).

## Consequences

- If the owner loses their authenticator device, they recover through the Supabase dashboard
  (Authentication, the user, remove the MFA factor), which itself requires the owner's Supabase
  account. The Supabase account should also have two-factor sign-in turned on.
- Documents are shown through 10-minute signed links. They are never public.
