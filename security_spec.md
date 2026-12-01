# Firestore Security Specification — Kota Nation POS

## Data Invariants
1. **Default Deny & Verified Auth**: Every Firestore read/write requires `request.auth != null && request.auth.token.email_verified == true`. Unauthenticated requests are unconditionally denied.
2. **No Self-Assigned Roles**: Non-admin users creating `/users/{userId}` can only set `role == "PENDING"` and cannot escalate to `ADMIN` or `SUPER_ADMIN`. Only the bootstrapped admin (`kotanationzw@gmail.com`) or an existing admin in `/admins/{uid}` can manage `/admins/{uid}` or `/staff_accounts/{staffId}`.
3. **Immutable Audit & Terminal State**: `pos_transactions` in `VOIDED` status cannot be modified by non-admins; `createdAt` fields are immutable after creation and validated against `request.time`.
4. **PII & Financial Isolation**: `customer_feedback` (containing `customerPhone`), `expenses`, `balance_sheet_entries`, `activity_logs`, and `cloud_backups` are restricted to authorized store operators (`isAdmin()` / `ownerEmail` checks), with no blanket `isSignedIn()` reads.
5. **Path ID & Size Hardening**: Every document ID path variable is validated via `isValidId()`, and every string field has an explicit `.size()` bound.

## Dirty Dozen Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read**: `GET /inventory_items/1` with `auth == null`.
2. **Unverified Email Write**: `CREATE /pos_transactions/1` with `email_verified == false`.
3. **Privilege Escalation on Signup**: `CREATE /users/attackerUid` with `{ role: "SUPER_ADMIN" }`.
4. **Shadow Field Injection**: `CREATE /inventory_items/1` with extra ghost field `{ isVerified: true }`.
5. **ID Poisoning**: `CREATE /inventory_items/bad!id$with*invalid#chars` or 1.5KB ID string.
6. **Negative / Non-String Stock Poisoning**: `UPDATE /inventory_items/1` with `{ currentStock: -500 }` (invalid type).
7. **Timestamp Forgery**: `CREATE /pos_transactions/1` with backdated `createdAt` (`!= request.time`).
8. **Voided Transaction Re-open**: `UPDATE /pos_transactions/1` by non-admin when `existing().status == "VOIDED"`.
9. **Unauthorized Expense Read**: `LIST /expenses` by a non-admin Google user (`email != "kotanationzw@gmail.com"`).
10. **PII Feedback Scraping**: `GET /customer_feedback/1` by an unapproved user.
11. **Oversized Comment Denial-of-Wallet**: `CREATE /customer_feedback/1` with 10,000-char `comment`.
12. **Admin Marker Spoofing**: `CREATE /admins/attackerUid` by non-admin user.
