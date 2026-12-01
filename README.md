# smember

ระบบสมาชิกและร้านค้าดิจิทัลสำหรับแอปพรีเมียม เติมเกมโดยแอดมิน และฟอนต์ดิจิทัล

## Live URL
- Worker / storefront: https://smember.hr-phonixcenter.workers.dev
- Google OAuth callback: https://smember.hr-phonixcenter.workers.dev/auth/google/callback

## Stack
- Cloudflare Workers (Worker name: smember)
- Cloudflare D1 (database: smember)
- Cloudflare R2 (bucket: smember)
- Google OAuth 2.0 สำหรับเข้าสู่ระบบเท่านั้น
- Gmail SMTP ผ่าน App Password สำหรับอีเมลแจ้งเตือน

## Features
- Google-only sign-in; ดึงชื่อ อีเมล และรูปโปรไฟล์จาก Google
- สมาชิก, โปรไฟล์, ประวัติคำสั่งซื้อ, notifications, tickets
- Catalog สำหรับแอปพรีเมียม / เติมเกม / ฟอนต์
- PromptPay QR ตามยอดคำสั่งซื้อ, อัปโหลดสลิปเข้า R2, แอดมินอนุมัติเอง
- คิวงานแอปและเกมโดยเจ้าหน้าที่ (ไม่มี game-topup automation)
- Font download authorization
- Agent referrals, commissions, wallets, withdrawals
- Admin dashboard, product/order/member/coupon/ticket/content/staff management
- Audit log, email templates and sending logs
- Pastel-blue / cream responsive UI, bottom navigation, centered custom dialogs, Lucide icons, IBM Plex Sans Thai

## Gmail notifications (App Password)
ระบบส่งอีเมลผ่าน Gmail SMTP แบบ TLS บน port 465 โดยใช้ Gmail App Password ตามที่ร้านต้องการ ไม่ใช้ Gmail API refresh token
ตั้งค่า Worker secrets:
- GMAIL_USER (บัญชี Gmail ที่ใช้ส่ง)
- GMAIL_APP_PASSWORD (App Password 16 ตัว; ห้ามใส่รหัสผ่าน Gmail ปกติ)
ตั้งค่า variable ได้:
- GMAIL_SENDER_NAME (ชื่อผู้ส่งที่แสดง เช่น s.member)

ข้อกำหนด: บัญชี Gmail ต้องเปิด 2-Step Verification และสร้าง App Password ได้ตามนโยบายบัญชี Google ของคุณ ห้าม commit App Password ลง GitHub
Worker ใช้ TCP socket ของ Cloudflare เพื่อเชื่อม SMTP โดยใช้ TLS/465; Cloudflare ระบุว่ารองรับ TCP sockets สำหรับโปรโตคอล SMTP และบล็อก outbound port 25 จึงใช้พอร์ต 465 แทน

## Required Cloudflare bindings
ดูไฟล์ wrangler.jsonc:
- DB: D1 database smember
- FILES: R2 bucket smember

## Required Worker secrets / vars
Secrets:
- GOOGLE_CLIENT_ID
- GOOGLE_CLIENT_SECRET
- ADMIN_EMAILS (อีเมล Google ของแอดมินคนแรก; คั่นหลายอีเมลด้วย comma)
- PROMPTPAY_ID (เบอร์พร้อมเพย์ 10 หลักหรือเลข 13 หลักที่ผูกพร้อมเพย์)
- GMAIL_USER (Gmail ผู้ส่ง)
- GMAIL_APP_PASSWORD (App Password ไม่ใช่รหัสผ่านปกติ)

Variables (optional):
- APP_URL (URL จริงของ Worker; หากไม่ตั้ง ระบบใช้ origin ของ request โดยอัตโนมัติ)
- GMAIL_SENDER_NAME (ชื่อที่แสดงเป็นผู้ส่ง)

## Google OAuth setup
1. เปิด Google Cloud Console และสร้าง/เลือก Project
2. ตั้งค่า Google OAuth consent screen; ไม่ต้องเปิด Gmail API สำหรับระบบส่งอีเมล SMTP
3. สร้าง OAuth Client ID ชนิด Web application
4. Authorized redirect URI ต้องเป็น <APP_URL>/auth/google/callback
5. ตั้ง GOOGLE_CLIENT_ID และ GOOGLE_CLIENT_SECRET เป็น Worker secrets
6. Login scopes: openid, email, profile
7. สำหรับ Gmail ให้เปิด 2-Step Verification และสร้าง App Password จาก Google Account จากนั้นตั้ง GMAIL_USER และ GMAIL_APP_PASSWORD เป็น Worker Secrets
8. เพิ่มอีเมล Google ของเจ้าของร้านใน ADMIN_EMAILS ก่อนล็อกอินครั้งแรก

## Deploy
~~~bash
npm install
npx wrangler login
npx wrangler d1 migrations apply smember --remote
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put ADMIN_EMAILS
npx wrangler secret put PROMPTPAY_ID
# Optional - Gmail SMTP notifications
npx wrangler secret put GMAIL_USER
npx wrangler secret put GMAIL_APP_PASSWORD
npx wrangler deploy
~~~

หากใช้ workers.dev ตามค่าเริ่มต้น ไม่ต้องตั้ง APP_URL เพราะระบบใช้ origin อัตโนมัติ; หากใช้ custom domain ให้ตั้ง APP_URL เป็น Worker variable

## GitHub auto deploy (optional)
เพิ่ม GitHub Actions secrets ใน repository: `CLOUDFLARE_API_TOKEN` และ `CLOUDFLARE_ACCOUNT_ID` จากนั้น push เข้า branch `main` เพื่อให้ workflow deploy Worker โดยอัตโนมัติ (ไม่รัน D1 migrations ซ้ำในทุก deploy)

## Local development
~~~bash
npm install
npx wrangler dev
~~~
สำหรับ OAuth local ให้เพิ่ม http://localhost:8787/auth/google/callback เป็น redirect URI ใน Google Cloud Console และตั้ง APP_URL=http://localhost:8787 ใน local environment

## First run checklist
- [ ] ใส่ Google OAuth credentials
- [ ] ตั้ง ADMIN_EMAILS เป็นอีเมล Google ของเจ้าของร้าน
- [ ] ตั้ง PROMPTPAY_ID และทดสอบ QR ด้วยยอดเล็กน้อย
- [ ] ตรวจสอบสถานะ D1 migrations (migration 0001–0006 ถูกติดตั้งในฐานข้อมูลที่สร้างให้แล้ว; หากใช้ฐานข้อมูลใหม่ให้รัน `npx wrangler d1 migrations apply smember --remote`)
- [ ] ตั้งค่า APP_URL และ authorized redirect URI
- [ ] เปิด R2 binding
- [ ] ทดสอบสมัคร/เข้าสู่ระบบด้วย Google
- [ ] เพิ่มสินค้าและแพ็กเกจจริง
- [ ] ทดสอบอัปโหลดสลิปและตรวจสอบยอดเงินจริงก่อนอนุมัติ
- [ ] หากใช้ Gmail แจ้งเตือน ให้ตั้ง GMAIL_USER และ GMAIL_APP_PASSWORD แล้วทดสอบอีเมล
- [ ] ตรวจสอบสิทธิ์จำหน่ายสินค้าและเงื่อนไขคืนเงินก่อนเปิดขาย

## Security notes
- อนุมัติสลิปต้องเป็นการตรวจสอบเงินจริงโดยแอดมิน ไม่อนุมัติจากรูปภาพอัตโนมัติ
- ไฟล์ R2 ต้อง private; การดาวน์โหลดตรวจสิทธิ์จาก session และรายการซื้อ
- ห้ามเก็บรหัสผ่านบริการหรือข้อมูลบัญชีลูกค้าในหมายเหตุทั่วไป
- Staff permissions ต้องกำหนดเท่าที่จำเป็น
- สำรอง D1 และทดสอบ restore เป็นประจำ
