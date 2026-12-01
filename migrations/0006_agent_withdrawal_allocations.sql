ALTER TABLE agent_commissions ADD COLUMN paid_amount REAL NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS withdrawal_allocations (
  id TEXT PRIMARY KEY,
  withdrawal_id TEXT NOT NULL REFERENCES withdrawals(id) ON DELETE CASCADE,
  commission_id TEXT NOT NULL REFERENCES agent_commissions(id),
  amount REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(withdrawal_id,commission_id)
);
CREATE INDEX IF NOT EXISTS idx_withdrawal_allocations_commission ON withdrawal_allocations(commission_id);
