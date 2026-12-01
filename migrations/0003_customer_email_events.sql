INSERT OR IGNORE INTO email_templates (id,event_key,subject,body) VALUES
('tpl-member-joined','member_joined','มีสมาชิกใหม่สมัครเข้าร้าน','สมาชิกใหม่ {{name}} ({{email}}) สมัครเข้าระบบแล้ว'),
('tpl-email-received','email_received','ร้านรับอีเมลที่เกี่ยวข้องเรียบร้อยแล้ว','สวัสดี {{name}} ขั้นตอนการรับอีเมลของคำสั่งซื้อ {{order_no}} เรียบร้อยแล้ว เจ้าหน้าที่จะดำเนินการในขั้นตอนถัดไป');
