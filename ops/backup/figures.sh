# shellcheck shell=sh
# The figures a restored copy must reproduce exactly. Sourced, not run.
#
# Counts and sums across every table that holds the books, so a restore that
# silently lost rows cannot pass. The credit ledger, closed periods and the
# audit trail are included deliberately: a restore that dropped every debt,
# reopened every closed month or lost the history of who changed what would
# otherwise have passed.
#
# Shared by restore-test.sh (the weekly Backblaze restore) and snapshot.sh (the
# backup drive), so the two checks cannot drift into proving different things.

# shellcheck disable=SC2034 # used by the scripts that source this file
FIGURES="
  (SELECT count(*) FROM daily_revenue) || ':' ||
  (SELECT coalesce(sum(amount_cents),0) FROM daily_revenue) || '|' ||
  (SELECT count(*) FROM expenses) || ':' ||
  (SELECT coalesce(sum(amount_cents),0) FROM expenses) || '|' ||
  (SELECT count(*) FROM bulk_sales) || ':' ||
  (SELECT coalesce(sum(line_total_cents),0) FROM bulk_sales) || '|' ||
  (SELECT count(*) FROM products) || '|' ||
  (SELECT count(*) FROM stock_movements) || ':' ||
  (SELECT coalesce(sum(amount),0) FROM stock_movements) || '|' ||
  (SELECT count(*) FROM pack_receipts) || ':' ||
  (SELECT coalesce(sum(actual_quantity),0) FROM pack_receipts) || '|' ||
  (SELECT count(*) FROM deferred_sales) || ':' ||
  (SELECT coalesce(sum(total_cents),0) FROM deferred_sales) || '|' ||
  (SELECT count(*) FROM deferred_payments) || ':' ||
  (SELECT coalesce(sum(amount_cents),0) FROM deferred_payments) || '|' ||
  (SELECT count(*) FROM closed_periods) || '|' ||
  (SELECT count(*) FROM revenue_audit) || '|' ||
  (SELECT count(*) FROM app_users)
"
