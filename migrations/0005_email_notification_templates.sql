INSERT OR IGNORE INTO email_templates (id,event_key,subject,body) VALUES
('tpl-slip-received','slip_received','ร้านได้รับสลิปแล้ว','สวัสดี {{name}} ร้านได้รับสลิปของคำสั่งซื้อ {{order_no}} แล้ว กำลังตรวจสอบการชำระเงิน'),
('tpl-admin-new-order','admin_new_order','มีคำสั่งซื้อใหม่เข้าร้าน','มีคำสั่งซื้อใหม่ {{order_no}} ยอด {{total}} บาท จาก {{customer_name}} ({{customer_email}}) กรุณาเปิดหลังบ้านเพื่อตรวจสอบ'),
('tpl-admin-slip','admin_slip_uploaded','มีสลิปใหม่รอตรวจสอบ','ลูกค้า {{customer_email}} ส่งสลิปสำหรับคำสั่งซื้อ {{order_no}} แล้ว กรุณาตรวจสอบยอดเงินเข้าบัญชี'),
('tpl-admin-member','admin_member_joined','มีสมาชิกใหม่สมัคร','สมาชิกใหม่ {{name}} ({{email}}) สมัครเข้าระบบแล้ว'),
('tpl-admin-agent','admin_agent_application','มีใบสมัครตัวแทนใหม่','สมาชิก {{name}} ({{email}}) ส่งใบสมัครตัวแทนแล้ว กรุณาตรวจสอบ'),
('tpl-admin-withdrawal','admin_withdrawal','มีคำขอถอนเงินใหม่','ตัวแทน {{name}} ({{email}}) ขอถอนเงิน {{amount}} บาท กรุณาตรวจสอบ'),
('tpl-admin-ticket','admin_ticket','มีคำร้องบริการลูกค้าใหม่','ลูกค้า {{name}} ({{email}}) ส่งคำร้อง {{ticket_no}} เรื่อง {{subject}}'),
('tpl-admin-refund','admin_refund','มีคำขอคืนเงินใหม่','คำสั่งซื้อ {{order_no}} จาก {{customer_email}} ขอคืนเงิน {{amount}} บาท เหตุผล: {{reason}}');
