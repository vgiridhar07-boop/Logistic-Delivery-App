-- Migration 001 (DOWN): Reverses marketplace payment & ledger tables cleanly while leaving existing users/orders intact.

DROP TABLE IF EXISTS driver_payout_ledger;
DROP TABLE IF EXISTS marketplace_payment_events;
DROP TABLE IF EXISTS marketplace_payments;
DELETE FROM schema_migrations WHERE version = '001';
