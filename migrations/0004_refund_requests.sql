CREATE TABLE IF NOT EXISTS refund_requests (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  amount REAL NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','processing','rejected','paid')),
  admin_note TEXT,
  proof_key TEXT,
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_refunds_status ON refund_requests(status,created_at);
INSERT OR IGNORE INTO email_templates (id,event_key,subject,body) VALUES
('tpl-refund-paid','refund_paid','ดำเนินการคืนเงินแล้ว','สวัสดี {{name}} ร้านบันทึกการคืนเงินของคำสั่งซื้อ {{order_no}} เป็นจำนวน {{amount}} บาทเรียบร้อยแล้ว'),
('tpl-refund-rejected','refund_rejected','คำขอคืนเงินมีการอัปเดต','สวัสดี {{name}} คำขอคืนเงินของคำสั่งซื้อ {{order_no}} มีการอัปเดต: {{reason}}');
