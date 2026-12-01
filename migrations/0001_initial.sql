PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, google_sub TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL, avatar_url TEXT, phone TEXT,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','agent','staff','admin','super_admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','pending')),
  referral_code TEXT UNIQUE, referred_by TEXT REFERENCES users(id),
  permissions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS oauth_states (state_hash TEXT PRIMARY KEY, expires_at TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
  icon TEXT NOT NULL DEFAULT 'package', description TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, category_id TEXT REFERENCES categories(id),
  type TEXT NOT NULL CHECK (type IN ('app_premium','game_topup','font')),
  name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
  images_json TEXT NOT NULL DEFAULT '[]', variants_json TEXT NOT NULL DEFAULT '[]',
  fields_json TEXT NOT NULL DEFAULT '[]', price REAL NOT NULL DEFAULT 0,
  member_price REAL, agent_price REAL,
  commission_type TEXT NOT NULL DEFAULT 'none' CHECK (commission_type IN ('none','fixed','percent')),
  commission_value REAL NOT NULL DEFAULT 0, license_text TEXT, delivery_note TEXT,
  guarantee_days INTEGER NOT NULL DEFAULT 0, stock_quantity INTEGER,
  active INTEGER NOT NULL DEFAULT 0, featured INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_products_type ON products(type, active);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);

CREATE TABLE IF NOT EXISTS coupons (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('fixed','percent')),
  discount_value REAL NOT NULL, min_order REAL NOT NULL DEFAULT 0, max_discount REAL,
  usage_limit INTEGER, used_count INTEGER NOT NULL DEFAULT 0, per_user_limit INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT, ends_at TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, order_no TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
  coupon_id TEXT REFERENCES coupons(id), referral_code TEXT, subtotal REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL, currency TEXT NOT NULL DEFAULT 'THB',
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','awaiting_review','paid','rejected','expired','refunded')),
  status TEXT NOT NULL DEFAULT 'awaiting_payment', customer_note TEXT, assigned_to TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(payment_status, status, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT REFERENCES products(id), product_name TEXT NOT NULL, product_type TEXT NOT NULL,
  variant_name TEXT, quantity INTEGER NOT NULL DEFAULT 1, unit_price REAL NOT NULL, total_price REAL NOT NULL,
  customer_fields_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount REAL NOT NULL, method TEXT NOT NULL DEFAULT 'promptpay',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','awaiting_review','approved','rejected','refunded')),
  slip_key TEXT, slip_mime TEXT, reference_text TEXT, reviewed_by TEXT REFERENCES users(id),
  reviewed_at TEXT, rejection_reason TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, created_at);

CREATE TABLE IF NOT EXISTS service_tasks (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  order_item_id TEXT REFERENCES order_items(id) ON DELETE CASCADE, type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', assigned_to TEXT REFERENCES users(id),
  admin_note TEXT, customer_note TEXT, result_note TEXT,
  started_at TEXT, completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON service_tasks(status, assigned_to, created_at);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, body TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'info', link TEXT,
  read_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id TEXT PRIMARY KEY, coupon_id TEXT NOT NULL REFERENCES coupons(id),
  user_id TEXT NOT NULL REFERENCES users(id), order_id TEXT NOT NULL REFERENCES orders(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(coupon_id, order_id)
);
CREATE TABLE IF NOT EXISTS wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  balance REAL NOT NULL DEFAULT 0, pending_balance REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS agent_commissions (
  id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES users(id), order_id TEXT NOT NULL REFERENCES orders(id),
  order_item_id TEXT REFERENCES order_items(id), amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','available','paid','reversed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(agent_id, order_item_id)
);
CREATE INDEX IF NOT EXISTS idx_commissions_agent ON agent_commissions(agent_id, status);

CREATE TABLE IF NOT EXISTS withdrawals (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), amount REAL NOT NULL,
  bank_name TEXT, account_name TEXT NOT NULL, account_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid')),
  admin_note TEXT, proof_key TEXT, processed_by TEXT REFERENCES users(id), processed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY, ticket_no TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT REFERENCES orders(id), subject TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_customer','closed')),
  assigned_to TEXT REFERENCES users(id), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id), message TEXT NOT NULL, attachment_key TEXT,
  internal INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
  starts_at TEXT, ends_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS faqs (
  id TEXT PRIMARY KEY, question TEXT NOT NULL, answer TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS email_templates (
  id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, subject TEXT NOT NULL, body TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS email_logs (
  id TEXT PRIMARY KEY, recipient TEXT NOT NULL, subject TEXT NOT NULL, event_key TEXT,
  status TEXT NOT NULL, error_message TEXT, sent_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY, actor_id TEXT REFERENCES users(id), action TEXT NOT NULL,
  entity_type TEXT NOT NULL, entity_id TEXT, detail_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS font_downloads (
  id TEXT PRIMARY KEY, order_item_id TEXT NOT NULL REFERENCES order_items(id),
  user_id TEXT NOT NULL REFERENCES users(id), file_key TEXT NOT NULL,
  downloads INTEGER NOT NULL DEFAULT 0, max_downloads INTEGER NOT NULL DEFAULT 5,
  expires_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(order_item_id)
);

INSERT OR IGNORE INTO categories (id,name,slug,icon,description,sort_order) VALUES
('cat-app','แอปพรีเมียม','apps','app-window','บริการและแพ็กเกจแอปพรีเมียม',1),
('cat-game','เติมเกม','games','gamepad-2','แพ็กเกจเติมเกมโดยเจ้าหน้าที่',2),
('cat-font','ฟอนต์','fonts','type','ฟอนต์ดิจิทัลพร้อมสิทธิ์ดาวน์โหลด',3);

INSERT OR IGNORE INTO site_settings (key,value) VALUES
('store_name','s.member'),('store_tagline','บริการดิจิทัลที่ใส่ใจทุกรายละเอียด'),
('contact_email',''),('contact_phone',''),('contact_line',''),('payment_expiry_minutes','30'),
('agent_min_withdrawal','100'),('agent_commission_mode','fixed'),('maintenance_mode','false'),
('privacy_policy',''),('terms_of_service',''),('refund_policy','');

INSERT OR IGNORE INTO email_templates (id,event_key,subject,body) VALUES
('tpl-order-created','order_created','ได้รับคำสั่งซื้อแล้ว','สวัสดี {{name}} ร้านได้รับคำสั่งซื้อ {{order_no}} แล้ว ยอดชำระ {{total}} บาท'),
('tpl-payment-approved','payment_approved','ยืนยันการชำระเงินแล้ว','สวัสดี {{name}} ตรวจสอบการชำระเงินของคำสั่งซื้อ {{order_no}} เรียบร้อยแล้ว'),
('tpl-work-started','work_started','เริ่มดำเนินการแล้ว','สวัสดี {{name}} ร้านเริ่มดำเนินการคำสั่งซื้อ {{order_no}} แล้ว'),
('tpl-work-completed','work_completed','ดำเนินการสำเร็จแล้ว','สวัสดี {{name}} คำสั่งซื้อ {{order_no}} ดำเนินการเรียบร้อยแล้ว'),
('tpl-slip-rejected','slip_rejected','ขอหลักฐานการชำระเงินใหม่','สวัสดี {{name}} กรุณาตรวจสอบคำสั่งซื้อ {{order_no}} เหตุผล: {{reason}}');

INSERT OR IGNORE INTO faqs (id,question,answer,sort_order) VALUES
('faq-payment','ชำระเงินอย่างไร?','เลือกชำระด้วย QR Code พร้อมเพย์ จากนั้นอัปโหลดสลิปเพื่อรอเจ้าหน้าที่ตรวจสอบ',1),
('faq-topup','เติมเกมอัตโนมัติหรือไม่?','ร้านดำเนินการเติมเกมโดยเจ้าหน้าที่หลังตรวจสอบการชำระเงินแล้ว',2),
('faq-font','รับไฟล์ฟอนต์อย่างไร?','เมื่อคำสั่งซื้อผ่านการตรวจสอบแล้ว สามารถดาวน์โหลดได้จากเมนูสินค้าของฉัน',3),
('faq-status','ติดตามคำสั่งซื้อได้ที่ไหน?','เข้าสู่ระบบด้วย Google และเลือกเมนูคำสั่งซื้อของฉัน',4);
