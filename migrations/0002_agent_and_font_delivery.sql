ALTER TABLE products ADD COLUMN file_key TEXT;
ALTER TABLE products ADD COLUMN download_limit INTEGER NOT NULL DEFAULT 5;

CREATE TABLE IF NOT EXISTS agent_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_agent_applications_status ON agent_applications(status,created_at);

INSERT OR IGNORE INTO email_templates (id,event_key,subject,body) VALUES
('tpl-slip-uploaded','slip_uploaded','มีสลิปใหม่รอตรวจสอบ','มีคำสั่งซื้อ {{order_no}} ส่งหลักฐานการชำระเงินแล้ว กรุณาเปิดหลังบ้านเพื่อตรวจสอบ');
