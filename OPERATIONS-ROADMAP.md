# GILNET GPM Operational Workflow Roadmap

**Reviewed:** 28 November 2026  
**Status:** Operational changes are implemented in the application code. The required Supabase migrations are still unapplied, so server-enforced controls and private guest-document storage are not active until deployment.

## Intended operating cycle

1. **Reservation and check-in — Front Desk:** Confirm a valid reservation and available room. In one operation, check in the guest, mark the room Occupied, and update Guest Memory.
2. **Stay and dining — Restaurant/Bar:** Record orders, verify the in-house guest before posting to their folio, and deduct the correct stock or recipe ingredients once.
3. **Checkout — Front Desk/Cashier:** Review the full folio, collect payment or record an approved balance exception, issue the receipt, check out the reservation, mark the room Vacant Dirty, and create Housekeeping work.
4. **Turnover — Housekeeping/Maintenance:** Complete the cleaning and minibar/damage checklist. Keep the room unavailable until it is inspected and Vacant Clean. Out-of-order rooms remain unavailable until repairs and inspection are approved.
5. **Night audit — Manager/Admin:** Reconcile date-specific room, folio, sales, payment, and stock figures; review and resolve variances; close the business date; preserve an audit record and backup.

## Existing coverage and gaps

| Area                                      | Already present in GILNET                                                                                                                                                                                                                                            | Main gaps to address                                                                                                                                                                                                    |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Front Office, Reception, and Reservations | Reservations, group bookings, check-in/out, Guest Memory, ID/NRC fields, deposits, balances, stay extensions, a 30-day room tape chart with conflict-checked drag/drop, Corporate/Group/Day Rest rates, company accommodation payments, and guest-payable extras.    | Require reasons/approval for discounts, historical edits, rate overrides, and voids. Guest documents now use private storage and expiring signed links, but the storage migration must be applied before upload works.  |
| Room Management                           | Room states include Available, Occupied, Dirty, Cleaning, Inspected, and Out of Order. New bookings select Available rooms; checkout marks rooms Dirty.                                                                                                              | Complete and verify the server-authoritative room transition flow, including occupied-clean/occupied-dirty semantics and hard server-side eligibility checks.                                                           |
| Restaurant, Bar, and POS                  | Restaurant/Bar sales, active table bills, payment methods, guest-name-confirmed occupied-room charges, recipe-based stock deductions, table transfer/settlement, and a date-selectable complimentary-breakfast kitchen list.                                         | Add split bills and meal planning. Minibar posting requires Front Desk room/name verification.                                                                                                                          |
| Stock Control and F&B reports             | Menu item stock and stock movements, plus sales and department reporting.                                                                                                                                                                                            | Ingredient-level inventory, waste/comp/void tracking, purchasing/par levels, recipe cost and margin analysis, and stock variance included in the close.                                                                 |
| Housekeeping                              | A room board, assigned tasks, shift reports, amenity quantities, missing/damaged-item capture, and minibar consumption reports. Front Desk verifies the active guest and room before posting minibar charges; the post is idempotent and deducts tracked stock once. | Task timing/workload, linen/amenity inventory integration, and server-side room inspection enforcement.                                                                                                                 |
| Maintenance                               | Maintenance tickets, priorities, preventive schedules, and Out of Order blocking for urgent issues. See the [Maintenance module](./src/components/gpm/PmsModules.tsx#L552).                                                                                          | Block inventory consistently for every qualifying fault; make ticket completion, manager approval, room inspection, and return to Available an explicit gated workflow.                                                 |
| Front Office Cashier                      | Payments, folio balances, receipts, and a basic manager cash handover exist. See [cash handover](./src/components/gpm/RoleDashboards.tsx#L413).                                                                                                                      | Per-shift expected-versus-actual Cash/Mobile/Card/Bank reconciliation, variance reasons and approval, cashier close, and a Z-report.                                                                                    |
| Night Audit and backups                   | Date-specific close, variance review, business-date locking, cash handovers, audit records, and scheduled/manual backups are implemented in the application.                                                                                                         | Apply and validate the controls migration against Supabase, then exercise the complete close-and-backup flow in a live staging property.                                                                                |
| Roles and security                        | Role-based navigation and action rules exist for Front Desk, Restaurant, Housekeeping, Maintenance, and management. See [role rules](./src/lib/auth.ts#L590).                                                                                                        | Enforce critical state changes and approvals at the server/database boundary, not only in the UI. Use immutable, attributable records for payments, folio adjustments, discounts, stock movements, and audit decisions. |

## Recommended implementation order

### Remaining implementation and rollout work

- Apply `supabase/migrations/20261127120000_operational_cycle_controls.sql` and `supabase/migrations/20261128120000_guest_documents.sql` in staging, review policy behavior, and only then promote them to production.
- Verify that private guest-document uploads, property-scoped policies, and 60-second signed links work for Front Desk and management accounts.
- Complete staging checks for check-in eligibility, checkout balance approval, minibar retry behavior, recipe stock deduction, and Night Audit date locking.
- Extend the reason-and-approval trail to discounts, historical edits, rate overrides, and voids.
- Strengthen server-side atomicity and append-only correction records for all financial and room-state operations. Offline writes remain local-first and must not be presented as server-confirmed until sync succeeds.

The application store remains offline-first with best-effort cloud sync. Database migrations have not been applied in this work session, so code changes alone do not enable the server-side controls or storage bucket in a live property.

## Suggested Admin command-center sections

1. **Operations & Rooms:** arrivals, departures, occupancy, room readiness, OOO rooms, and unresolved tasks.
2. **Bookings & Guest Service:** tape chart, reservations, guest profiles, rates, folios, and booking channels.
3. **F&B & Inventory:** Restaurant/Bar POS, recipes, meal planning, breakfast, stock, purchasing, and variances.
4. **Finance & Audit:** cashier shifts, payments, folio balances, department income, Night Audit, close status, and backups.
5. **People, Security & Integrations:** role access, activity/audit trail, staff, data recovery, and WhatsApp/Booking.com configuration.

The five areas are reflected in Admin navigation. Consolidated KPI cards and drill-down command-center widgets remain future work.

## Acceptance checks for rollout

- Confirm each migration applies cleanly and enforces the intended property/role boundaries.
- Confirm a minibar report posts once only to the matching active guest folio and tracked stock decreases once.
- Confirm the breakfast list includes the correct arrivals and in-house guests for the selected date.
- Confirm Admin/Manager navigation shows the five command-center areas without removing role-gated access.
- Confirm server-side room eligibility, checkout approval, audit locking, and backup behavior in a staging environment.
