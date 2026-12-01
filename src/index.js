import { UI } from "./ui.js";
import { connect } from "cloudflare:sockets";

const COOKIE = "smember_session";
const ID = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const json = (data,status=200,headers={}) => new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store",...headers}});
const html = () => new Response(UI,{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"strict-origin-when-cross-origin"}});
const parse = (v,fallback) => { try { return JSON.parse(v||""); } catch(e) { return fallback; } };
const slugify = (s) => String(s||"").normalize("NFKD").toLowerCase().replace(/[^a-z0-9ก-๙]+/g,"-").replace(/^-+|-+$/g,"").slice(0,70) || ID().slice(0,8);
const cookieMap = (req) => Object.fromEntries((req.headers.get("cookie")||"").split(";").map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf("=");return [x.slice(0,i),decodeURIComponent(x.slice(i+1))]}));
const hash = async (s) => { const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)); return Array.from(new Uint8Array(b)).map(x=>x.toString(16).padStart(2,"0")).join(""); };
const cookie = (name,value,maxAge,secure=true) => name+"="+encodeURIComponent(value)+"; Path=/; HttpOnly; SameSite=Lax; Max-Age="+maxAge+(secure?"; Secure":"");
const clearCookie = (name,secure=true) => name+"=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"+(secure?"; Secure":"");
async function currentUser(req,env) {
 const token=cookieMap(req)[COOKIE]; if(!token) return null;
 const h=await hash(token); const row=await env.DB.prepare("SELECT u.id,u.email,u.name,u.avatar_url,u.phone,u.role,u.status,u.referral_code,u.referred_by,u.permissions_json FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?").bind(h,now()).first();
 if(!row || row.status!=="active") return null;
 return row;
}
function isAdmin(user) { return user && ["admin","super_admin"].includes(user.role); }
function allowed(user,resource) {
 if(!user) return false;
 if(["admin","super_admin"].includes(user.role)) return true;
 if(user.role!=="staff") return false;
 const perms=parse(user.permissions_json,"[]");
 return perms.includes("*") || perms.includes(resource) || perms.includes("admin:"+resource);
}
async function audit(env,user,action,type,entity,detail,req) {
 await env.DB.prepare("INSERT INTO audit_logs (id,actor_id,action,entity_type,entity_id,detail_json,ip_address) VALUES (?,?,?,?,?,?,?)")
 .bind(ID(),user?user.id:null,action,type,entity||null,JSON.stringify(detail||{}),req.headers.get("CF-Connecting-IP")||null).run();
}
function tlv(tag,value) { const s=String(value); return tag+String(s.length).padStart(2,"0")+s; }
function crc16(s) { let crc=0xffff; for(let i=0;i<s.length;i++){crc^=s.charCodeAt(i)<<8;for(let j=0;j<8;j++)crc=(crc&0x8000)?((crc<<1)^0x1021):(crc<<1);crc&=0xffff;}return crc.toString(16).toUpperCase().padStart(4,"0"); }
function promptPay(id,amount,ref) {
 const digits=String(id||"").replace(/\D/g,""); if(!digits) return null;
 let account="";
 if(digits.length===10 && digits[0]==="0") account=tlv("00","A000000677010111")+tlv("01","0066"+digits.slice(1));
 else if(digits.length===13) account=tlv("00","A000000677010111")+tlv("02",digits);
 else return null;
 let payload=tlv("00","01")+tlv("01","12")+tlv("29",account)+tlv("53","764")+tlv("54",Number(amount).toFixed(2))+tlv("58","TH")+tlv("59","SMEMBER")+tlv("60","THAILAND")+tlv("62",tlv("05",String(ref||"SM").slice(0,25)))+"6304";
 return payload+crc16(payload);
}
async function notify(env,userId,title,body,eventKey,vars) {
 const user=await env.DB.prepare("SELECT id,email,name FROM users WHERE id=?").bind(userId).first();
 await env.DB.prepare("INSERT INTO notifications (id,user_id,title,body,type) VALUES (?,?,?,?,?)").bind(ID(),userId,title,body,eventKey||"info").run();
 if(user && user.email && eventKey) await sendEvent(env,user,eventKey,vars||{});
}
async function notifyAdmins(env,title,body,eventKey,vars) {
 const rows=await env.DB.prepare("SELECT id,email,name FROM users WHERE role IN ('admin','super_admin') AND status='active'").all();
 for(const u of rows.results||[]) { await notify(env,u.id,title,body,eventKey,vars); }
}
function b64url(bytes) { let s=""; for(const b of bytes)s+=String.fromCharCode(b); return btoa(s).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,""); }
function utf8b64(s) { return b64url(new TextEncoder().encode(s)); }
function b64(bytes) {
 let binary="";
 for(let i=0;i<bytes.length;i++) binary+=String.fromCharCode(bytes[i]);
 return btoa(binary);
}
function smtpB64(text) { return b64(new TextEncoder().encode(String(text))); }
async function sendGmail(env,to,subject,body) {
 const username=String(env.GMAIL_USER||"").trim();
 const password=String(env.GMAIL_APP_PASSWORD||"").replace(/\s/g,"");
 if(!username||!password) throw new Error("ยังไม่ได้ตั้งค่า GMAIL_USER และ GMAIL_APP_PASSWORD");
 const senderName=String(env.GMAIL_SENDER_NAME||"s.member").replace(/[\r\n"]/g," ").slice(0,80);
 const cleanTo=String(to||"").replace(/[\r\n<>]/g,"").trim();
 if(!cleanTo) throw new Error("ไม่พบอีเมลผู้รับ");
 const socket=connect({hostname:"smtp.gmail.com",port:465},{secureTransport:"on"});
 const reader=socket.readable.getReader();
 const writer=socket.writable.getWriter();
 const decoder=new TextDecoder();
 const encoder=new TextEncoder();
 let buffer="";
 const write=async(text)=>writer.write(encoder.encode(text));
 const readReply=async()=>{
  const lines=[];
  while(true){
   let pos=buffer.indexOf("\n");
   while(pos<0){
    const chunk=await reader.read();
    if(chunk.done) throw new Error("SMTP connection closed unexpectedly");
    buffer+=decoder.decode(chunk.value,{stream:true});
    pos=buffer.indexOf("\n");
    if(buffer.length>65536)throw new Error("SMTP response too large");
   }
   const line=buffer.slice(0,pos).replace(/\r$/,"");
   buffer=buffer.slice(pos+1);
   lines.push(line);
   if(/^\d{3} /.test(line))return {code:Number(line.slice(0,3)),text:lines.join("\n")};
  }
 };
 const expect=async(codes)=>{
  const r=await readReply();
  if(!codes.includes(r.code))throw new Error("Gmail SMTP error: "+r.text);
  return r;
 };
 try{
  await socket.opened;
  await expect([220]);
  await write("EHLO smember\r\n"); await expect([250]);
  await write("AUTH LOGIN\r\n"); await expect([334]);
  await write(smtpB64(username)+"\r\n"); await expect([334]);
  await write(smtpB64(password)+"\r\n"); await expect([235]);
  await write("MAIL FROM:<"+username+">\r\n"); await expect([250]);
  await write("RCPT TO:<"+cleanTo+">\r\n"); await expect([250,251]);
  await write("DATA\r\n"); await expect([354]);
  const encodedBody=smtpB64(body).match(/.{1,76}/g)?.join("\r\n")||"";
  const encodedSubject=smtpB64(subject);
  const message=[
   "From: \""+senderName+"\" <"+username+">",
   "To: <"+cleanTo+">",
   "Subject: =?UTF-8?B?"+encodedSubject+"?=",
   "MIME-Version: 1.0",
   "Content-Type: text/plain; charset=UTF-8",
   "Content-Transfer-Encoding: base64",
   "",
   encodedBody
  ].join("\r\n").replace(/(^|\r\n)\./g,"$1..");
  await write(message+"\r\n.\r\n");
  await expect([250]);
  await write("QUIT\r\n");
 } finally {
  try { await writer.close(); } catch(e) {}
  try { await socket.close(); } catch(e) {}
 }
 return true;
}
async function sendEvent(env,user,eventKey,vars) {
 try {
  const t=await env.DB.prepare("SELECT subject,body FROM email_templates WHERE event_key=? AND active=1").bind(eventKey).first();
  if(!t) return;
  let subject=t.subject,body=t.body;
  const values={name:user.name,email:user.email,...(vars||{})};
  for(const [k,v] of Object.entries(values)){subject=subject.split("{{"+k+"}}").join(String(v==null?"":v));body=body.split("{{"+k+"}}").join(String(v==null?"":v));}
  await sendGmail(env,user.email,subject,body);
  await env.DB.prepare("INSERT INTO email_logs (id,recipient,subject,event_key,status) VALUES (?,?,?,?,?)").bind(ID(),user.email,subject,eventKey,"sent").run();
 } catch(e) {
  await env.DB.prepare("INSERT INTO email_logs (id,recipient,subject,event_key,status,error_message) VALUES (?,?,?,?,?,?)").bind(ID(),user.email||"unknown",eventKey,eventKey,"failed",String(e.message||e)).run();
 }
}
async function orderDetails(env,orderId) {
 const order=await env.DB.prepare("SELECT o.*,u.name,u.email FROM orders o JOIN users u ON u.id=o.user_id WHERE o.id=?").bind(orderId).first();
 if(!order) return null;
 const items=await env.DB.prepare("SELECT * FROM order_items WHERE order_id=?").bind(orderId).all();
 const payments=await env.DB.prepare("SELECT * FROM payments WHERE order_id=? ORDER BY created_at DESC").bind(orderId).all();
 const tasks=await env.DB.prepare("SELECT t.*,u.name AS assigned_name FROM service_tasks t LEFT JOIN users u ON u.id=t.assigned_to WHERE t.order_id=? ORDER BY t.created_at").bind(orderId).all();
 const downloads=await env.DB.prepare("SELECT fd.id,fd.downloads,fd.max_downloads,fd.expires_at,oi.product_name,oi.order_id FROM font_downloads fd JOIN order_items oi ON oi.id=fd.order_item_id WHERE oi.order_id=? AND fd.user_id=?").bind(orderId,order.user_id).all();
 const refunds=await env.DB.prepare("SELECT * FROM refund_requests WHERE order_id=? ORDER BY created_at DESC").bind(orderId).all();
 return {order,items:items.results||[],payments:payments.results||[],tasks:tasks.results||[],downloads:downloads.results||[],refunds:refunds.results||[]};
}
async function apiOrderCreate(req,env,user) {
 const b=await req.json(); const items=Array.isArray(b.items)?b.items:[]; if(!items.length) return json({error:"กรุณาเลือกสินค้า"},400);
 let subtotal=0; const prepared=[];
 for(const item of items) {
  const p=await env.DB.prepare("SELECT * FROM products WHERE id=? AND active=1").bind(item.product_id).first();
  if(!p) return json({error:"ไม่พบสินค้าหรือสินค้าปิดขายแล้ว"},400);
  const variants=parse(p.variants_json,"[]"); const variant=variants.find(v=>String(v.id||v.name)===String(item.variant_id||""));
  const qty=Math.max(1,Math.min(20,Number(item.quantity||1)));
  let price=user.role==="agent"&&p.agent_price!=null?Number(p.agent_price):Number(p.price);
  if(variant && variant.price!=null) price=Number(variant.price);
  if(!Number.isFinite(price)||price<0) return json({error:"ราคาสินค้าไม่ถูกต้อง"},400);
  const fields=parse(p.fields_json,"[]"); const custom=item.customer_fields||{};
  for(const f of fields) if(f.required && !String(custom[f.name]||"").trim()) return json({error:"กรุณากรอก"+(f.label||f.name)},400);
  subtotal+=price*qty;
  prepared.push({product:p,variant:variant||null,quantity:qty,price,custom});
 }
 let discount=0,couponId=null;
 if(b.coupon_code) {
  const c=await env.DB.prepare("SELECT * FROM coupons WHERE code=? COLLATE NOCASE AND active=1").bind(String(b.coupon_code).trim()).first();
  if(!c) return json({error:"ไม่พบคูปองหรือคูปองไม่พร้อมใช้"},400);
  const t=Date.now(); if(c.starts_at&&new Date(c.starts_at).getTime()>t)return json({error:"คูปองยังไม่เริ่มใช้งาน"},400);
  if(c.ends_at&&new Date(c.ends_at).getTime()<t)return json({error:"คูปองหมดอายุแล้ว"},400);
  if(c.usage_limit!=null&&c.used_count>=c.usage_limit)return json({error:"คูปองถูกใช้ครบแล้ว"},400);
  const used=await env.DB.prepare("SELECT COUNT(*) AS n FROM coupon_redemptions WHERE coupon_id=? AND user_id=?").bind(c.id,user.id).first();
  if(used.n>=c.per_user_limit)return json({error:"คุณใช้คูปองนี้ครบจำนวนแล้ว"},400);
  if(subtotal<Number(c.min_order||0))return json({error:"ยอดซื้อไม่ถึงขั้นต่ำของคูปอง"},400);
  discount=c.discount_type==="percent"?subtotal*Number(c.discount_value)/100:Number(c.discount_value);
  if(c.max_discount!=null)discount=Math.min(discount,Number(c.max_discount));
  discount=Math.min(subtotal,Math.max(0,discount));couponId=c.id;
 }
 const total=Math.max(0,Math.round((subtotal-discount)*100)/100);
 const oid=ID(), orderNo="SM-"+new Date().toISOString().slice(0,10).replace(/-/g,"")+"-"+crypto.randomUUID().slice(0,5).toUpperCase();
 const agent=user.referred_by?await env.DB.prepare("SELECT referral_code FROM users WHERE id=?").bind(user.referred_by).first():null;
 await env.DB.prepare("INSERT INTO orders (id,order_no,user_id,coupon_id,referral_code,subtotal,discount,total,status,customer_note) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(oid,orderNo,user.id,couponId,agent?agent.referral_code:null,subtotal,discount,total,"awaiting_payment",String(b.customer_note||"").slice(0,1000)).run();
 for(const x of prepared) {
  await env.DB.prepare("INSERT INTO order_items (id,order_id,product_id,product_name,product_type,variant_name,quantity,unit_price,total_price,customer_fields_json) VALUES (?,?,?,?,?,?,?,?,?,?)")
   .bind(ID(),oid,x.product.id,x.product.name,x.product.type,x.variant?x.variant.name:null,x.quantity,x.price,x.price*x.quantity,JSON.stringify(x.custom)).run();
 }
 if(couponId){await env.DB.prepare("INSERT INTO coupon_redemptions (id,coupon_id,user_id,order_id) VALUES (?,?,?,?)").bind(ID(),couponId,user.id,oid).run();await env.DB.prepare("UPDATE coupons SET used_count=used_count+1 WHERE id=?").bind(couponId).run();}
 await env.DB.prepare("INSERT INTO payments (id,order_id,amount,method,status) VALUES (?,?,?,?,?)").bind(ID(),oid,total,"promptpay","pending").run();
 await notify(env,user.id,"ได้รับคำสั่งซื้อแล้ว","ร้านได้รับคำสั่งซื้อ "+orderNo+" กรุณาชำระเงินและส่งสลิป","order_created",{order_no:orderNo,total:total.toFixed(2)});
 await notifyAdmins(env,"มีคำสั่งซื้อใหม่","ออเดอร์ "+orderNo+" ยอด "+total.toFixed(2)+" บาท","admin_new_order",{order_no:orderNo,total:total.toFixed(2),customer_name:user.name,customer_email:user.email});
 return json({order:{id:oid,order_no:orderNo,total,status:"awaiting_payment"},promptpay_payload:promptPay(env.PROMPTPAY_ID,total,orderNo)});
}
async function uploadFile(env,file,kind) {
 if(!file||!file.size) throw new Error("ไม่พบไฟล์");
 if(file.size>15*1024*1024) throw new Error("ไฟล์ต้องมีขนาดไม่เกิน 15 MB");
 const allowed=kind==="fonts"?["font/ttf","font/otf","application/octet-stream","application/zip","application/x-font-ttf","application/x-font-opentype","font/woff","font/woff2","application/zip"]:["image/jpeg","image/png","image/webp"];
 if(!allowed.includes(file.type) && !(kind==="fonts"&&/\.(ttf|otf|woff2?|zip)$/i.test(file.name))) throw new Error("ชนิดไฟล์ไม่รองรับ");
 const ext=(file.name.split(".").pop()||"bin").toLowerCase().replace(/[^a-z0-9]/g,"");
 const key=(kind==="fonts"?"fonts/":"images/")+new Date().toISOString().slice(0,10)+"/"+ID()+"."+ext;
 await env.FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type||"application/octet-stream"}});
 return key;
}
async function adminResourceList(env,resource) {
 const q={
  products:"SELECT p.*,c.name AS category_name FROM products p LEFT JOIN categories c ON c.id=p.category_id ORDER BY p.created_at DESC",
  categories:"SELECT * FROM categories ORDER BY sort_order,name",
  members:"SELECT id,email,name,avatar_url,phone,role,status,referral_code,created_at FROM users ORDER BY created_at DESC",
  agents:"SELECT id,email,name,phone,role,status,referral_code,created_at FROM users WHERE role='agent' ORDER BY created_at DESC",
  agentApplications:"SELECT a.*,u.name AS user_name,u.email FROM agent_applications a JOIN users u ON u.id=a.user_id ORDER BY a.created_at DESC",
  orders:"SELECT o.*,u.name,u.email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 300",
  payments:"SELECT p.*,o.order_no,u.name,u.email FROM payments p JOIN orders o ON o.id=p.order_id JOIN users u ON u.id=o.user_id ORDER BY p.created_at DESC LIMIT 300",
  tasks:"SELECT t.*,o.order_no,oi.product_name,oi.customer_fields_json,oi.variant_name,oi.quantity,u.name AS assigned_name FROM service_tasks t JOIN orders o ON o.id=t.order_id LEFT JOIN order_items oi ON oi.id=t.order_item_id LEFT JOIN users u ON u.id=t.assigned_to ORDER BY t.created_at DESC LIMIT 300",
  coupons:"SELECT * FROM coupons ORDER BY created_at DESC",
  withdrawals:"SELECT w.*,u.name AS user_name,u.email FROM withdrawals w JOIN users u ON u.id=w.user_id ORDER BY w.created_at DESC",
  tickets:"SELECT t.*,u.name,u.email FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.updated_at DESC",
  announcements:"SELECT * FROM announcements ORDER BY created_at DESC",
  faqs:"SELECT * FROM faqs ORDER BY sort_order",
  settings:"SELECT * FROM site_settings ORDER BY key",
  emailTemplates:"SELECT * FROM email_templates ORDER BY event_key",
  emailLogs:"SELECT * FROM email_logs ORDER BY sent_at DESC LIMIT 300",
  audit:"SELECT a.*,u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.created_at DESC LIMIT 500",
  staff:"SELECT id,email,name,role,status,permissions_json,created_at FROM users WHERE role IN ('staff','admin','super_admin') ORDER BY created_at DESC",
  commissions:"SELECT c.*,u.name AS agent_name,o.order_no FROM agent_commissions c JOIN users u ON u.id=c.agent_id JOIN orders o ON o.id=c.order_id ORDER BY c.created_at DESC LIMIT 300",
  refunds:"SELECT r.*,o.order_no,u.name AS user_name,u.email FROM refund_requests r JOIN orders o ON o.id=r.order_id JOIN users u ON u.id=r.user_id ORDER BY r.created_at DESC LIMIT 300"
 }[resource];
 if(!q) return null;
 const rows=await env.DB.prepare(q).all();return rows.results||[];
}
async function insertResource(env,resource,b) {
 const id=ID();
 if(resource==="products"){
  const slug=slugify(b.slug||b.name)+"-"+id.slice(0,5);
  await env.DB.prepare("INSERT INTO products (id,category_id,type,name,slug,description,images_json,variants_json,fields_json,price,member_price,agent_price,commission_type,commission_value,license_text,delivery_note,guarantee_days,stock_quantity,active,featured,file_key,download_limit) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .bind(id,b.category_id||null,b.type,b.name,slug,b.description||"",b.images_json||"[]",b.variants_json||"[]",b.fields_json||"[]",Number(b.price||0),b.member_price==null?null:Number(b.member_price),b.agent_price==null?null:Number(b.agent_price),b.commission_type||"none",Number(b.commission_value||0),b.license_text||"",b.delivery_note||"",Number(b.guarantee_days||0),b.stock_quantity==null?null:Number(b.stock_quantity),Number(b.active||0),Number(b.featured||0),b.file_key||null,Number(b.download_limit||5)).run();
 } else if(resource==="categories"){
  await env.DB.prepare("INSERT INTO categories (id,name,slug,icon,description,sort_order,active) VALUES (?,?,?,?,?,?,?)").bind(id,b.name,slugify(b.slug||b.name),b.icon||"package",b.description||"",Number(b.sort_order||0),Number(b.active===undefined?1:b.active)).run();
 } else if(resource==="coupons"){
  await env.DB.prepare("INSERT INTO coupons (id,code,discount_type,discount_value,min_order,max_discount,usage_limit,per_user_limit,starts_at,ends_at,active) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
   .bind(id,String(b.code||"").trim().toUpperCase(),b.discount_type||"fixed",Number(b.discount_value||0),Number(b.min_order||0),b.max_discount==null?null:Number(b.max_discount),b.usage_limit==null?null:Number(b.usage_limit),Number(b.per_user_limit||1),b.starts_at||null,b.ends_at||null,Number(b.active===undefined?1:b.active)).run();
 } else if(resource==="announcements"){
  await env.DB.prepare("INSERT INTO announcements (id,title,body,status,starts_at,ends_at) VALUES (?,?,?,?,?,?)").bind(id,b.title,b.body||"",b.status||"draft",b.starts_at||null,b.ends_at||null).run();
 } else if(resource==="faqs"){
  await env.DB.prepare("INSERT INTO faqs (id,question,answer,sort_order,active) VALUES (?,?,?,?,?)").bind(id,b.question,b.answer||"",Number(b.sort_order||0),Number(b.active===undefined?1:b.active)).run();
 } else if(resource==="settings"){
  await env.DB.prepare("INSERT INTO site_settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(b.key,String(b.value||""),now()).run();return b.key;
 } else if(resource==="emailTemplates"){
  await env.DB.prepare("INSERT INTO email_templates (id,event_key,subject,body,active) VALUES (?,?,?,?,?)").bind(id,b.event_key,b.subject,b.body,Number(b.active===undefined?1:b.active)).run();
 } else throw new Error("ไม่อนุญาตให้เพิ่มข้อมูลประเภทนี้");
 return id;
}
async function updateResource(env,resource,id,b,user) {
 const configs={
  products:["products",["category_id","type","name","description","images_json","variants_json","fields_json","price","member_price","agent_price","commission_type","commission_value","license_text","delivery_note","guarantee_days","stock_quantity","active","featured","file_key","download_limit"]],
  categories:["categories",["name","slug","icon","description","sort_order","active"]],
  coupons:["coupons",["code","discount_type","discount_value","min_order","max_discount","usage_limit","per_user_limit","starts_at","ends_at","active"]],
  announcements:["announcements",["title","body","status","starts_at","ends_at"]],
  faqs:["faqs",["question","answer","sort_order","active"]],
  members:["users",["name","phone","status","permissions_json"]],
  tickets:["tickets",["status","assigned_to"]],
  emailTemplates:["email_templates",["subject","body","active"]],
  withdrawals:["withdrawals",["status","admin_note"]],
  tasks:["service_tasks",["status","assigned_to","admin_note","customer_note","result_note"]]
 };
 if(resource==="settings"){if(!b.key)throw new Error("ต้องระบุ key");await env.DB.prepare("UPDATE site_settings SET value=?,updated_at=? WHERE key=?").bind(String(b.value||""),now(),b.key).run();return;}
 const conf=configs[resource];if(!conf)throw new Error("ไม่อนุญาตให้แก้ไขข้อมูลนี้");
 if(resource==="members"&&("role" in b)&&user.role!=="super_admin")throw new Error("เฉพาะ Super Admin เท่านั้นที่เปลี่ยนสิทธิ์ได้");
 const sets=[],vals=[];for(const k of conf[1])if(Object.prototype.hasOwnProperty.call(b,k)){sets.push(k+"=?");let v=b[k];if(["active","featured","sort_order","price","member_price","agent_price","commission_value","guarantee_days","stock_quantity","download_limit","discount_value","min_order","max_discount","usage_limit","per_user_limit"].includes(k)&&v!==null)v=Number(v);vals.push(v);}
 if(resource==="members"&&user.role==="super_admin"&&Object.prototype.hasOwnProperty.call(b,"role")){if(!["member","agent","staff","admin","super_admin"].includes(b.role))throw new Error("role ไม่ถูกต้อง");sets.push("role=?");vals.push(b.role);}
 if(!sets.length)return;
 sets.push("updated_at=?");vals.push(now());vals.push(id);
 await env.DB.prepare("UPDATE "+conf[0]+" SET "+sets.join(",")+" WHERE "+(resource==="settings"?"key":"id")+"=?").bind(...vals).run();
}
async function approvePayment(env,paymentId,admin,req) {
 const p=await env.DB.prepare("SELECT p.*,o.user_id,o.order_no,o.id AS oid,o.total FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=?").bind(paymentId).first();
 if(!p)throw new Error("ไม่พบรายการชำระเงิน");
 if(p.status==="approved")return;
 await env.DB.prepare("UPDATE payments SET status='approved',reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(admin.id,now(),now(),paymentId).run();
 await env.DB.prepare("UPDATE orders SET payment_status='paid',status='processing',updated_at=? WHERE id=?").bind(now(),p.oid).run();
 const items=await env.DB.prepare("SELECT * FROM order_items WHERE order_id=?").bind(p.oid).all();
 let tasks=0;
 for(const it of items.results||[]){
  const product=await env.DB.prepare("SELECT * FROM products WHERE id=?").bind(it.product_id).first();
  if(it.product_type==="font" && product && product.file_key){
   await env.DB.prepare("INSERT OR IGNORE INTO font_downloads (id,order_item_id,user_id,file_key,max_downloads) VALUES (?,?,?,?,?)").bind(ID(),it.id,p.user_id,product.file_key,Number(product.download_limit||5)).run();
  } else {
   await env.DB.prepare("INSERT INTO service_tasks (id,order_id,order_item_id,type,status) VALUES (?,?,?,?,?)").bind(ID(),p.oid,it.id,it.product_type,"queued").run();tasks++;
  }
  const buyer=await env.DB.prepare("SELECT referred_by FROM users WHERE id=?").bind(p.user_id).first();
  if(buyer&&buyer.referred_by&&product&&(product.commission_type==="fixed"||product.commission_type==="percent")){
   const amount=product.commission_type==="percent"?Number(it.total_price)*Number(product.commission_value)/100:Number(product.commission_value)*Number(it.quantity);
   if(amount>0){await env.DB.prepare("INSERT OR IGNORE INTO agent_commissions (id,agent_id,order_id,order_item_id,amount,status) VALUES (?,?,?,?,?,'pending')").bind(ID(),buyer.referred_by,p.oid,it.id,amount).run();await env.DB.prepare("INSERT INTO wallets (user_id,balance,pending_balance) VALUES (?,0,?) ON CONFLICT(user_id) DO UPDATE SET pending_balance=pending_balance+excluded.pending_balance").bind(buyer.referred_by,amount).run();}
  }
 }
 if(!tasks){
  await env.DB.prepare("UPDATE orders SET status='completed',updated_at=? WHERE id=?").bind(now(),p.oid).run();
  const direct=await env.DB.prepare("SELECT agent_id,SUM(amount) AS total FROM agent_commissions WHERE order_id=? AND status='pending' GROUP BY agent_id").bind(p.oid).all();
  for(const x of direct.results||[]){
   await env.DB.prepare("UPDATE agent_commissions SET status='available',updated_at=? WHERE order_id=? AND agent_id=? AND status='pending'").bind(now(),p.oid,x.agent_id).run();
   await env.DB.prepare("UPDATE wallets SET balance=balance+?,pending_balance=MAX(0,pending_balance-?),updated_at=? WHERE user_id=?").bind(x.total,x.total,now(),x.agent_id).run();
  }
  await notify(env,p.user_id,"ฟอนต์พร้อมดาวน์โหลดแล้ว","คำสั่งซื้อ "+p.order_no+" มีไฟล์พร้อมดาวน์โหลดในหน้ารายละเอียดคำสั่งซื้อ","work_completed",{order_no:p.order_no});
 }
 const details=await env.DB.prepare("SELECT name,email FROM users WHERE id=?").bind(p.user_id).first();
 await notify(env,p.user_id,"ยืนยันการชำระเงินแล้ว","ร้านตรวจสอบยอดชำระของ "+p.order_no+" เรียบร้อยแล้ว","payment_approved",{order_no:p.order_no});
 await audit(env,admin,"payment.approve","payments",paymentId,{order_no:p.order_no},req);
}
async function rejectPayment(env,paymentId,reason,admin,req) {
 const p=await env.DB.prepare("SELECT p.*,o.user_id,o.order_no,o.id AS oid FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=?").bind(paymentId).first();if(!p)throw new Error("ไม่พบรายการชำระเงิน");
 await env.DB.prepare("UPDATE payments SET status='rejected',rejection_reason=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(reason||"กรุณาตรวจสอบหลักฐาน",admin.id,now(),now(),paymentId).run();
 await env.DB.prepare("UPDATE orders SET payment_status='rejected',status='awaiting_payment',updated_at=? WHERE id=?").bind(now(),p.oid).run();
 await notify(env,p.user_id,"สลิปไม่ผ่านการตรวจสอบ","คำสั่งซื้อ "+p.order_no+" กรุณาอัปโหลดหลักฐานใหม่ เหตุผล: "+(reason||"ข้อมูลไม่ชัดเจน"),"slip_rejected",{order_no:p.order_no,reason:reason||"กรุณาส่งสลิปใหม่"});
 await audit(env,admin,"payment.reject","payments",paymentId,{reason:reason},req);
}
async function completeTask(env,taskId,b,admin,req) {
 const t=await env.DB.prepare("SELECT t.*,o.user_id,o.order_no FROM service_tasks t JOIN orders o ON o.id=t.order_id WHERE t.id=?").bind(taskId).first();if(!t)throw new Error("ไม่พบงาน");
 const status=b.status||"in_progress";
 await env.DB.prepare("UPDATE service_tasks SET status=?,assigned_to=COALESCE(?,assigned_to),customer_note=?,admin_note=?,result_note=?,started_at=CASE WHEN ?='in_progress' AND started_at IS NULL THEN ? ELSE started_at END,completed_at=CASE WHEN ?='completed' THEN ? ELSE completed_at END,updated_at=? WHERE id=?")
 .bind(status,admin.id,b.customer_note||null,b.admin_note||null,b.result_note||null,status,now(),status,now(),now(),taskId).run();
 if(status!=="completed"&&(b.customer_note||status==="in_progress"||status==="email_received"))await notify(env,t.user_id,status==="email_received"?"รับอีเมลเรียบร้อยแล้ว":"อัปเดตสถานะคำสั่งซื้อ","คำสั่งซื้อ "+t.order_no+" : "+(b.customer_note||status),status==="in_progress"?"work_started":status==="email_received"?"email_received":null,{order_no:t.order_no});
 const left=await env.DB.prepare("SELECT COUNT(*) AS n FROM service_tasks WHERE order_id=? AND status NOT IN ('completed','done','success')").bind(t.order_id).first();
 if(Number(left.n)===0){
  await env.DB.prepare("UPDATE orders SET status='completed',updated_at=? WHERE id=?").bind(now(),t.order_id).run();
  const cs=await env.DB.prepare("SELECT agent_id,SUM(amount) AS total FROM agent_commissions WHERE order_id=? AND status='pending' GROUP BY agent_id").bind(t.order_id).all();
  for(const c of cs.results||[]){await env.DB.prepare("UPDATE agent_commissions SET status='available',updated_at=? WHERE order_id=? AND agent_id=? AND status='pending'").bind(now(),t.order_id,c.agent_id).run();await env.DB.prepare("UPDATE wallets SET balance=balance+?,pending_balance=MAX(0,pending_balance-?),updated_at=? WHERE user_id=?").bind(c.total,c.total,now(),c.agent_id).run();}
  await notify(env,t.user_id,"คำสั่งซื้อสำเร็จแล้ว","คำสั่งซื้อ "+t.order_no+" ดำเนินการเรียบร้อยแล้ว","work_completed",{order_no:t.order_no});
 }
 await audit(env,admin,"task.update","service_tasks",taskId,{status:status},req);
}
async function dashboard(env) {
 const q=async(sql)=>{const r=await env.DB.prepare(sql).first();return r&&r.n||0};
 const sales=await env.DB.prepare("SELECT COALESCE(SUM(total),0) AS n FROM orders WHERE payment_status='paid' AND date(created_at)=date('now')").first();
 const recent=await env.DB.prepare("SELECT o.order_no,o.total,o.payment_status,o.status,o.created_at,u.email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 8").all();
 const byDay=await env.DB.prepare("SELECT date(created_at) AS day,COUNT(*) AS orders,SUM(total) AS sales FROM orders WHERE payment_status='paid' AND date(created_at)>=date('now','-29 day') GROUP BY date(created_at) ORDER BY day DESC").all();
 const top=await env.DB.prepare("SELECT oi.product_name,SUM(oi.quantity) AS quantity,SUM(oi.total_price) AS sales FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE o.payment_status='paid' GROUP BY oi.product_name ORDER BY sales DESC LIMIT 10").all();
 const refunds=await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM refund_requests WHERE status='paid'").first();
 const cancelled=await q("SELECT COUNT(*) AS n FROM orders WHERE status='cancelled'");
 return {today_sales:sales.n,orders_total:await q("SELECT COUNT(*) AS n FROM orders"),awaiting_slips:await q("SELECT COUNT(*) AS n FROM payments WHERE status IN ('pending','awaiting_review')"),open_tasks:await q("SELECT COUNT(*) AS n FROM service_tasks WHERE status NOT IN ('completed','done','success')"),members_total:await q("SELECT COUNT(*) AS n FROM users"),agents_total:await q("SELECT COUNT(*) AS n FROM users WHERE role='agent'"),recent_orders:recent.results||[],sales_by_day:byDay.results||[],top_products:top.results||[],refund_total:refunds.n,cancelled_orders:cancelled};
}
async function adminRoute(req,env,url,user) {
 const p=url.pathname.split("/").filter(Boolean);const resource=p[2]||"";
 if(!allowed(user,resource==="dashboard"||resource==="reports"?"dashboard":resource))return json({error:"ไม่มีสิทธิ์เข้าถึงเมนูนี้"},403);
 if(req.method==="GET"&&resource==="dashboard")return json(await dashboard(env));
 if(req.method==="GET"&&resource==="reports")return json({report:await dashboard(env)});
 if(req.method==="GET"&&p.length===3){const items=await adminResourceList(env,resource);if(!items)return json({error:"ไม่พบเมนู"},404);return json({items});}
 if(req.method==="GET"&&resource==="orders"&&p[3]){const d=await orderDetails(env,p[3]);return d?json(d):json({error:"ไม่พบคำสั่งซื้อ"},404);}
 if(req.method==="GET"&&resource==="payments"&&p[4]==="slip"){const pay=await env.DB.prepare("SELECT slip_key,slip_mime FROM payments WHERE id=?").bind(p[3]).first();if(!pay||!pay.slip_key)return json({error:"ไม่พบไฟล์สลิป"},404);const obj=await env.FILES.get(pay.slip_key);if(!obj)return json({error:"ไม่พบไฟล์สลิปใน R2"},404);return new Response(obj.body,{headers:{"content-type":pay.slip_mime||"application/octet-stream","cache-control":"private, no-store","content-disposition":"inline"}});}
 if(req.method==="POST"&&resource==="payments"&&p[4]==="approve"){await approvePayment(env,p[3],user,req);return json({ok:true});}
 if(req.method==="POST"&&resource==="payments"&&p[4]==="reject"){const b=await req.json();await rejectPayment(env,p[3],b.reason,user,req);return json({ok:true});}
 if(req.method==="POST"&&resource==="tasks"&&p[4]==="status"){const b=await req.json();await completeTask(env,p[3],b,user,req);return json({ok:true});}
 if(req.method==="POST"&&resource==="agent-applications"&&["approve","reject"].includes(p[4])){
  const b=await env.DB.prepare("SELECT * FROM agent_applications WHERE id=?").bind(p[3]).first();if(!b)return json({error:"ไม่พบใบสมัคร"},404);
  const state=p[4]==="approve"?"approved":"rejected";
  await env.DB.prepare("UPDATE agent_applications SET status=?,reviewed_by=?,reviewed_at=? WHERE id=?").bind(state,user.id,now(),p[3]).run();
  if(state==="approved"){await env.DB.prepare("UPDATE users SET role='agent',referral_code=COALESCE(referral_code,?),updated_at=? WHERE id=?").bind("AG"+crypto.randomUUID().slice(0,8).toUpperCase(),now(),b.user_id).run();await env.DB.prepare("INSERT OR IGNORE INTO wallets (user_id) VALUES (?)").bind(b.user_id).run();}
  await notify(env,b.user_id,state==="approved"?"อนุมัติการเป็นตัวแทนแล้ว":"ผลการสมัครตัวแทน","สถานะใบสมัครของคุณ: "+state,null);
  await audit(env,user,"agent_application."+state,"agent_applications",p[3],{},req);return json({ok:true});
 }
 if(req.method==="POST"&&resource==="refunds"&&["paid","reject","processing"].includes(p[4])){
  const r=await env.DB.prepare("SELECT r.*,o.order_no,o.id AS oid FROM refund_requests r JOIN orders o ON o.id=r.order_id WHERE r.id=?").bind(p[3]).first();if(!r)return json({error:"ไม่พบคำขอคืนเงิน"},404);
  const b=await req.json().catch(()=>({}));const action=p[4];
  if(action==="paid"){
   await env.DB.prepare("UPDATE refund_requests SET status='paid',admin_note=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(b.note||null,user.id,now(),now(),p[3]).run();
   await env.DB.prepare("UPDATE orders SET payment_status='refunded',status='refunded',updated_at=? WHERE id=?").bind(now(),r.oid).run();
   await env.DB.prepare("UPDATE payments SET status='refunded',updated_at=? WHERE order_id=?").bind(now(),r.oid).run();
   await notify(env,r.user_id,"คืนเงินเรียบร้อยแล้ว","คืนเงินคำสั่งซื้อ "+r.order_no+" จำนวน ฿"+Number(r.amount).toFixed(2)+" แล้ว","refund_paid",{order_no:r.order_no,amount:Number(r.amount).toFixed(2)});
  } else {
   const next=action==="processing"?"processing":"rejected";
   await env.DB.prepare("UPDATE refund_requests SET status=?,admin_note=?,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?").bind(next,b.note||null,user.id,now(),now(),p[3]).run();
   if(action==="reject")await notify(env,r.user_id,"คำขอคืนเงินมีการอัปเดต","คำขอคืนเงินคำสั่งซื้อ "+r.order_no+" : "+(b.note||"กรุณาติดต่อร้าน"),"refund_rejected",{order_no:r.order_no,reason:b.note||"กรุณาติดต่อร้าน"});
   else await notify(env,r.user_id,"กำลังตรวจสอบคำขอคืนเงิน","ร้านกำลังตรวจสอบคำขอคืนเงิน "+r.order_no,null);
  }
  await audit(env,user,"refund."+action,"refund_requests",p[3],{order_no:r.order_no,amount:r.amount},req);return json({ok:true});
 }
 if(req.method==="POST"&&resource==="orders"&&p[4]==="cancel"){
  const d=await orderDetails(env,p[3]);if(!d)return json({error:"ไม่พบคำสั่งซื้อ"},404);
  if(d.order.payment_status==="paid")return json({error:"ออเดอร์ที่ชำระเงินแล้วต้องใช้กระบวนการคืนเงิน"},400);
  await env.DB.prepare("UPDATE orders SET status='cancelled',updated_at=? WHERE id=?").bind(now(),p[3]).run();
  await notify(env,d.order.user_id,"คำสั่งซื้อถูกยกเลิก","คำสั่งซื้อ "+d.order.order_no+" ถูกยกเลิกโดยร้าน",null);await audit(env,user,"order.cancel","orders",p[3],{},req);return json({ok:true});
 }
 if(req.method==="POST"&&resource==="withdrawals"&&["paid","reject","approve"].includes(p[4])){
  const w=await env.DB.prepare("SELECT * FROM withdrawals WHERE id=?").bind(p[3]).first();if(!w)return json({error:"ไม่พบคำขอ"},404);
  const action=p[4],b=await req.json().catch(()=>({}));
  if(action==="reject"&&w.status!=="rejected"&&w.status!=="paid"){await env.DB.prepare("UPDATE wallets SET balance=balance+?,updated_at=? WHERE user_id=?").bind(w.amount,now(),w.user_id).run();await env.DB.prepare("DELETE FROM withdrawal_allocations WHERE withdrawal_id=?").bind(p[3]).run();}
  await env.DB.prepare("UPDATE withdrawals SET status=?,admin_note=?,processed_by=?,processed_at=? WHERE id=?").bind(action==="approve"?"approved":action==="paid"?"paid":"rejected",b.note||null,user.id,now(),p[3]).run();
  if(action==="paid"){
   const allocations=await env.DB.prepare("SELECT commission_id,amount FROM withdrawal_allocations WHERE withdrawal_id=?").bind(p[3]).all();
   for(const a of allocations.results||[]){
    await env.DB.prepare("UPDATE agent_commissions SET paid_amount=MIN(amount,paid_amount+?),status=CASE WHEN paid_amount+?>=amount-0.004 THEN 'paid' ELSE 'available' END,updated_at=? WHERE id=?").bind(a.amount,a.amount,now(),a.commission_id).run();
   }
  }
  await notify(env,w.user_id,"อัปเดตคำขอถอนเงิน","คำขอถอนเงิน "+Number(w.amount).toFixed(2)+" บาท: "+action,null);
  await audit(env,user,"withdrawal."+action,"withdrawals",p[3],{amount:w.amount},req);return json({ok:true});
 }
 if(req.method==="POST"&&resource==="tickets"&&p[4]==="reply"){
  const b=await req.json();await env.DB.prepare("INSERT INTO ticket_messages (id,ticket_id,sender_id,message,internal) VALUES (?,?,?,?,?)").bind(ID(),p[3],user.id,String(b.message||""),Number(b.internal||0)).run();
  await env.DB.prepare("UPDATE tickets SET status=?,updated_at=? WHERE id=?").bind(b.internal?"in_progress":"waiting_customer",now(),p[3]).run();
  const t=await env.DB.prepare("SELECT user_id,ticket_no FROM tickets WHERE id=?").bind(p[3]).first();if(t&&!b.internal)await notify(env,t.user_id,"มีการตอบกลับคำร้อง","เจ้าหน้าที่ตอบกลับคำร้อง "+t.ticket_no,null);
  await audit(env,user,"ticket.reply","tickets",p[3],{},req);return json({ok:true});
 }
 if(req.method==="POST"&&resource==="upload"){
  const form=await req.formData();const file=form.get("file");const kind=form.get("kind")==="fonts"?"fonts":"images";const key=await uploadFile(env,file,kind);await audit(env,user,"file.upload",kind,key,{name:file.name,size:file.size},req);return json({key,url:kind==="images"?"/media/"+encodeURIComponent(key):null});
 }
 if(req.method==="POST"&&resource==="email"&&p[3]==="test"){
  try{await sendGmail(env,user.email,"ทดสอบระบบอีเมล s.member","ส่งอีเมลทดสอบจากหลังบ้านสำเร็จ");await env.DB.prepare("INSERT INTO email_logs (id,recipient,subject,event_key,status) VALUES (?,?,?,?,?)").bind(ID(),user.email,"ทดสอบระบบอีเมล","test","sent").run();return json({ok:true});}catch(e){return json({error:e.message},400);}
 }
 if(req.method==="POST"&&resource==="notifications"&&p[3]==="broadcast"){
  const b=await req.json();const rows=await env.DB.prepare("SELECT id FROM users WHERE status='active'").all();for(const u of rows.results||[])await notify(env,u.id,b.title||"ประกาศจากร้าน",b.body||"",null);return json({sent:(rows.results||[]).length});
 }
 if(req.method==="POST"&&p.length===3&&resource!=="upload"){
  const b=await req.json();const id=await insertResource(env,resource,b);await audit(env,user,"resource.create",resource,id,{},req);return json({ok:true,id},201);
 }
 if(req.method==="PATCH"&&p.length===4){
  const b=await req.json();await updateResource(env,resource,p[3],b,user);await audit(env,user,"resource.update",resource,p[3],Object.keys(b),req);return json({ok:true});
 }
 if(req.method==="DELETE"&&p.length===4){
  const soft={products:"products",categories:"categories",coupons:"coupons"}[resource];if(!soft)return json({error:"รายการนี้ลบโดยตรงไม่ได้"},400);
  await env.DB.prepare("UPDATE "+soft+" SET active=0 WHERE id=?").bind(p[3]).run();await audit(env,user,"resource.disable",resource,p[3],{},req);return json({ok:true});
 }
 return json({error:"ไม่พบการทำงานหลังบ้าน"},404);
}
async function route(req,env,ctx) {
 const url=new URL(req.url);const path=url.pathname;
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{"access-control-allow-origin":url.origin,"access-control-allow-methods":"GET,POST,PATCH,DELETE,OPTIONS","access-control-allow-headers":"Content-Type","access-control-allow-credentials":"true"}});
 if(path==="/health")return json({ok:true,service:"smember",time:now()});
 if(path==="/")return html();
 if(path==="/auth/google/start"&&req.method==="GET"){
  if(!env.GOOGLE_CLIENT_ID||!env.GOOGLE_CLIENT_SECRET)return new Response("Google OAuth ยังไม่ได้ตั้งค่า กรุณาตั้ง GOOGLE_CLIENT_ID และ GOOGLE_CLIENT_SECRET ใน Cloudflare Worker Secrets",{status:503});
  const state=crypto.randomUUID()+crypto.randomUUID();const secure=url.protocol==="https:";
  await env.DB.prepare("INSERT INTO oauth_states (state_hash,expires_at) VALUES (?,?)").bind(await hash(state),new Date(Date.now()+10*60*1000).toISOString()).run();
  const redirect=(env.APP_URL||url.origin).replace(/\/$/,"")+"/auth/google/callback";
  const g=new URL("https://accounts.google.com/o/oauth2/v2/auth");g.searchParams.set("client_id",env.GOOGLE_CLIENT_ID);g.searchParams.set("redirect_uri",redirect);g.searchParams.set("response_type","code");g.searchParams.set("scope","openid email profile");g.searchParams.set("state",state);g.searchParams.set("prompt","select_account");
  const headers=new Headers({Location:g.toString()});headers.append("Set-Cookie",cookie("smember_oauth_state",state,600,secure));
  const ref=url.searchParams.get("ref");if(ref)headers.append("Set-Cookie","smember_ref="+encodeURIComponent(ref)+"; Path=/; SameSite=Lax; Max-Age=2592000"+(secure?"; Secure":""));
  return new Response(null,{status:302,headers});
 }
 if(path==="/auth/google/callback"&&req.method==="GET"){
  const c=cookieMap(req);const state=url.searchParams.get("state");const code=url.searchParams.get("code");const secure=url.protocol==="https:";
  if(!state||state!==c.smember_oauth_state)return new Response("OAuth state ไม่ถูกต้อง กรุณาเริ่มเข้าสู่ระบบใหม่",{status:400});
  const st=await env.DB.prepare("SELECT * FROM oauth_states WHERE state_hash=? AND expires_at>?").bind(await hash(state),now()).first();if(!st)return new Response("ลิงก์เข้าสู่ระบบหมดอายุ กรุณาลองใหม่",{status:400});
  await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash=?").bind(await hash(state)).run();
  const redirect=(env.APP_URL||url.origin).replace(/\/$/,"")+"/auth/google/callback";
  const tr=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({code:code||"",client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:redirect,grant_type:"authorization_code"})});
  const tok=await tr.json();if(!tok.access_token)return new Response("เข้าสู่ระบบ Google ไม่สำเร็จ กรุณาตรวจสอบ OAuth configuration",{status:400});
  const ur=await fetch("https://openidconnect.googleapis.com/v1/userinfo",{headers:{Authorization:"Bearer "+tok.access_token}});const info=await ur.json();
  if(!info.sub||!info.email||info.email_verified!==true)return new Response("บัญชี Google ต้องมีอีเมลที่ยืนยันแล้ว",{status:403});
  const admins=(env.ADMIN_EMAILS||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean);const isOwner=admins.includes(info.email.toLowerCase());
  let u=await env.DB.prepare("SELECT * FROM users WHERE google_sub=? OR email=?").bind(info.sub,info.email).first();
  if(!u){
   let referrer=null;const ref=c.smember_ref;if(ref)referrer=await env.DB.prepare("SELECT id FROM users WHERE referral_code=? AND role='agent'").bind(ref).first();
   const uid=ID();await env.DB.prepare("INSERT INTO users (id,google_sub,email,name,avatar_url,role,referral_code,referred_by) VALUES (?,?,?,?,?,?,?,?)").bind(uid,info.sub,info.email,info.name||info.email.split("@")[0],info.picture||null,isOwner?"super_admin":"member","MB"+crypto.randomUUID().slice(0,8).toUpperCase(),referrer?referrer.id:null).run();
   await env.DB.prepare("INSERT OR IGNORE INTO wallets (user_id) VALUES (?)").bind(uid).run();
   u=await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(uid).first();
   await notifyAdmins(env,"มีสมาชิกใหม่","สมาชิกใหม่ "+info.name+" ("+info.email+") สมัครเข้าระบบแล้ว","admin_member_joined",{name:info.name||info.email,email:info.email});
  }else{
   const role=isOwner?"super_admin":u.role;
   await env.DB.prepare("UPDATE users SET google_sub=?,email=?,name=COALESCE(NULLIF(name,''),?),avatar_url=?,role=?,updated_at=? WHERE id=?").bind(info.sub,info.email,info.name||"",info.picture||null,role,now(),u.id).run();
   u=await env.DB.prepare("SELECT * FROM users WHERE id=?").bind(u.id).first();
  }
  if(u.status!=="active")return new Response("บัญชีนี้ถูกระงับ กรุณาติดต่อผู้ดูแลร้าน",{status:403});
  const session=crypto.randomUUID()+crypto.randomUUID();await env.DB.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)").bind(ID(),u.id,await hash(session),new Date(Date.now()+30*24*60*60*1000).toISOString()).run();
  const headers=new Headers({Location:"/"});headers.append("Set-Cookie",cookie(COOKIE,session,30*24*60*60,secure));headers.append("Set-Cookie",clearCookie("smember_oauth_state",secure));headers.append("Set-Cookie",clearCookie("smember_ref",secure));
  return new Response(null,{status:302,headers});
 }
 if(path.startsWith("/media/")){
  const key=decodeURIComponent(path.slice(7));if(!key.startsWith("images/"))return new Response("Not found",{status:404});
  const obj=await env.FILES.get(key);if(!obj)return new Response("Not found",{status:404});
  return new Response(obj.body,{headers:{"content-type":obj.httpMetadata&&obj.httpMetadata.contentType||"application/octet-stream","cache-control":"public, max-age=3600","x-content-type-options":"nosniff"}});
 }
 if(path.startsWith("/api/")){
  const user=await currentUser(req,env);
  if(path==="/api/session"&&req.method==="GET"){
   const settings=await env.DB.prepare("SELECT key,value FROM site_settings WHERE key IN ('store_name','store_tagline','contact_email','contact_phone','contact_line','privacy_policy','terms_of_service','refund_policy')").all();
   const obj=Object.fromEntries((settings.results||[]).map(x=>[x.key,x.value]));
   if(!user)return json({user:null,settings:obj});
   const unread=await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL").bind(user.id).first();
   return json({user,settings:obj,unread:unread.n});
  }
  if(path==="/api/logout"&&req.method==="POST"){
   const c=cookieMap(req)[COOKIE];if(c)await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await hash(c)).run();
   return json({ok:true},200,{ "set-cookie":clearCookie(COOKIE,url.protocol==="https:")});
  }
  if(path==="/api/catalog"&&req.method==="GET"){
   const products=await env.DB.prepare("SELECT * FROM products WHERE active=1 ORDER BY featured DESC,created_at DESC").all();
   const categories=await env.DB.prepare("SELECT * FROM categories WHERE active=1 ORDER BY sort_order").all();
   return json({products:products.results||[],categories:categories.results||[]});
  }
  if(path==="/api/announcements"&&req.method==="GET"){const a=await env.DB.prepare("SELECT id,title,body,starts_at,ends_at,created_at FROM announcements WHERE status='published' AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>=?) ORDER BY created_at DESC LIMIT 10").bind(now(),now()).all();return json({announcements:a.results||[]});}
  if(path==="/api/faqs"&&req.method==="GET"){const f=await env.DB.prepare("SELECT * FROM faqs WHERE active=1 ORDER BY sort_order").all();return json({faqs:f.results||[]});}
  if(path==="/api/profile"&&req.method==="POST"){
   if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const b=await req.json();const name=String(b.name||"").trim();if(!name||name.length>80)return json({error:"กรุณาระบุชื่อไม่เกิน 80 ตัวอักษร"},400);
   await env.DB.prepare("UPDATE users SET name=?,phone=?,updated_at=? WHERE id=?").bind(name,String(b.phone||"").slice(0,30),now(),user.id).run();return json({user:await env.DB.prepare("SELECT id,email,name,avatar_url,phone,role,status,referral_code FROM users WHERE id=?").bind(user.id).first()});
  }
  if(path==="/api/orders"&&req.method==="POST"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);return apiOrderCreate(req,env,user);}
  if(path==="/api/orders"&&req.method==="GET"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const rows=await env.DB.prepare("SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC").bind(user.id).all();return json({orders:rows.results||[]});}
  const cancelMatch=path.match(/^\/api\/orders\/([^/]+)\/(cancel|refund-request)$/);
  if(cancelMatch&&req.method==="POST"){
   if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);
   const d=await orderDetails(env,cancelMatch[1]);
   if(!d||d.order.user_id!==user.id)return json({error:"ไม่พบคำสั่งซื้อ"},404);
   if(cancelMatch[2]==="cancel"){
    if(!["unpaid","rejected","expired"].includes(d.order.payment_status))return json({error:"ไม่สามารถยกเลิกคำสั่งซื้อในสถานะนี้ได้"},400);
    await env.DB.prepare("UPDATE orders SET status='cancelled',updated_at=? WHERE id=?").bind(now(),d.order.id).run();
    await notify(env,user.id,"ยกเลิกคำสั่งซื้อแล้ว","คำสั่งซื้อ "+d.order.order_no+" ถูกยกเลิกแล้ว",null);
    return json({ok:true});
   }
   if(d.order.payment_status!=="paid")return json({error:"คำขอคืนเงินทำได้หลังชำระเงินสำเร็จเท่านั้น"},400);
   const b=await req.json();const reason=String(b.reason||"").trim();
   if(reason.length<5)return json({error:"กรุณาระบุเหตุผลอย่างน้อย 5 ตัวอักษร"},400);
   const existing=await env.DB.prepare("SELECT id FROM refund_requests WHERE order_id=? AND status IN ('requested','processing')").bind(d.order.id).first();
   if(existing)return json({error:"มีคำขอคืนเงินของออเดอร์นี้อยู่แล้ว"},400);
   const rid=ID();
   await env.DB.prepare("INSERT INTO refund_requests (id,order_id,user_id,amount,reason) VALUES (?,?,?,?,?)").bind(rid,d.order.id,user.id,d.order.total,reason).run();
   await notifyAdmins(env,"มีคำขอคืนเงินใหม่","ออเดอร์ "+d.order.order_no+" เหตุผล: "+reason,"admin_refund",{order_no:d.order.order_no,customer_email:user.email,amount:Number(d.order.total).toFixed(2),reason:reason});
   return json({ok:true,id:rid},201);
  }
  const orderMatch=path.match(/^\/api\/orders\/([^/]+)(?:\/(slip))?$/);
  if(orderMatch){
   if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const d=await orderDetails(env,orderMatch[1]);if(!d||(!isAdmin(user)&&d.order.user_id!==user.id))return json({error:"ไม่พบคำสั่งซื้อ"},404);
   if(orderMatch[2]==="slip"&&req.method==="POST"){
    if(["paid","refunded"].includes(d.order.payment_status))return json({error:"คำสั่งซื้อนี้ชำระเงินเรียบร้อยแล้ว"},409);
    const form=await req.formData();const file=form.get("slip");if(!file||!file.size)return json({error:"กรุณาเลือกไฟล์สลิป"},400);
    if(file.size>8*1024*1024)return json({error:"สลิปต้องมีขนาดไม่เกิน 8 MB"},400);if(!["image/jpeg","image/png","image/webp","application/pdf"].includes(file.type))return json({error:"รองรับ JPG, PNG, WebP หรือ PDF"},400);const ext=(file.name.split(".").pop()||"bin").toLowerCase().replace(/[^a-z0-9]/g,"");const key="private/slips/"+d.order.id+"/"+ID()+"."+ext;await env.FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type}});const pay=d.payments[0];if(!pay)return json({error:"ไม่พบรายการชำระเงิน"},404);
    await env.DB.prepare("UPDATE payments SET status='awaiting_review',slip_key=?,slip_mime=?,updated_at=? WHERE id=?").bind(key,file.type,now(),pay.id).run();
    await env.DB.prepare("UPDATE orders SET payment_status='awaiting_review',updated_at=? WHERE id=?").bind(now(),d.order.id).run();
    await notify(env,user.id,"ร้านได้รับสลิปแล้ว","ร้านได้รับสลิปของคำสั่งซื้อ "+d.order.order_no+" แล้ว กำลังตรวจสอบการชำระเงิน","slip_received",{order_no:d.order.order_no});
    await notifyAdmins(env,"มีสลิปใหม่รอตรวจสอบ","ออเดอร์ "+d.order.order_no+" อัปโหลดหลักฐานแล้ว","admin_slip_uploaded",{order_no:d.order.order_no,customer_email:user.email});
    return json({ok:true});
   }
   if(req.method==="GET")return json({order:d.order,items:d.items,payments:d.payments,tasks:d.tasks,promptpay_payload:promptPay(env.PROMPTPAY_ID,d.order.total,d.order.order_no)});
  }
  if(path==="/api/notifications"&&req.method==="GET"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const n=await env.DB.prepare("SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100").bind(user.id).all();return json({notifications:n.results||[]});}
  const readMatch=path.match(/^\/api\/notifications\/([^/]+)\/read$/);if(readMatch&&req.method==="POST"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);await env.DB.prepare("UPDATE notifications SET read_at=? WHERE id=? AND user_id=?").bind(now(),readMatch[1],user.id).run();return json({ok:true});}
  if(path==="/api/tickets"&&req.method==="GET"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const q= isAdmin(user)?"SELECT t.*,u.email FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.updated_at DESC":"SELECT * FROM tickets WHERE user_id=? ORDER BY updated_at DESC";const r=isAdmin(user)?await env.DB.prepare(q).all():await env.DB.prepare(q).bind(user.id).all();return json({tickets:r.results||[]});}
  if(path==="/api/tickets"&&req.method==="POST"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const b=await req.json();if(!b.subject||!b.message)return json({error:"กรุณากรอกหัวข้อและรายละเอียด"},400);const tid=ID(),no="TK-"+Date.now().toString(36).toUpperCase();await env.DB.prepare("INSERT INTO tickets (id,ticket_no,user_id,subject,category) VALUES (?,?,?,?,?)").bind(tid,no,user.id,b.subject,b.category||"general").run();await env.DB.prepare("INSERT INTO ticket_messages (id,ticket_id,sender_id,message) VALUES (?,?,?,?)").bind(ID(),tid,user.id,b.message).run();await notifyAdmins(env,"มีคำร้องใหม่","คำร้อง "+no+": "+b.subject,"admin_ticket",{ticket_no:no,subject:b.subject,name:user.name,email:user.email});return json({ok:true,id:tid},201);}
  const ticketMatch=path.match(/^\/api\/tickets\/([^/]+)(?:\/(reply))?$/);if(ticketMatch&&req.method==="GET"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const t=await env.DB.prepare("SELECT * FROM tickets WHERE id=?").bind(ticketMatch[1]).first();if(!t||(!isAdmin(user)&&t.user_id!==user.id))return json({error:"ไม่พบคำร้อง"},404);const m=await env.DB.prepare("SELECT m.*,u.name AS sender_name FROM ticket_messages m JOIN users u ON u.id=m.sender_id WHERE m.ticket_id=? AND (m.internal=0 OR ?=1) ORDER BY m.created_at").bind(t.id,isAdmin(user)?1:0).all();return json({ticket:t,messages:m.results||[]});}
  if(ticketMatch&&ticketMatch[2]&&req.method==="POST"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const t=await env.DB.prepare("SELECT * FROM tickets WHERE id=?").bind(ticketMatch[1]).first();if(!t||(!isAdmin(user)&&t.user_id!==user.id))return json({error:"ไม่พบคำร้อง"},404);const b=await req.json();await env.DB.prepare("INSERT INTO ticket_messages (id,ticket_id,sender_id,message,internal) VALUES (?,?,?,?,?)").bind(ID(),t.id,user.id,String(b.message||""),Number(isAdmin(user)&&b.internal?1:0)).run();await env.DB.prepare("UPDATE tickets SET status=?,updated_at=? WHERE id=?").bind(isAdmin(user)?"in_progress":"open",now(),t.id).run();if(isAdmin(user))await notify(env,t.user_id,"มีการตอบกลับคำร้อง","เจ้าหน้าที่ตอบกลับคำร้อง "+t.ticket_no,null);return json({ok:true});}
  if(path==="/api/agent/apply"&&req.method==="POST"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);if(user.role==="agent")return json({error:"บัญชีนี้เป็นตัวแทนอยู่แล้ว"},400);const old=await env.DB.prepare("SELECT id,status FROM agent_applications WHERE user_id=? AND status='pending'").bind(user.id).first();if(old)return json({error:"คุณมีใบสมัครที่รอตรวจสอบอยู่แล้ว"},400);const b=await req.json();await env.DB.prepare("INSERT INTO agent_applications (id,user_id,channel,note,status) VALUES (?,?,?,?,?)").bind(ID(),user.id,String(b.channel||""),String(b.note||""),"pending").run();await notifyAdmins(env,"มีใบสมัครตัวแทนใหม่","สมาชิก "+user.email+" ส่งใบสมัครตัวแทน","admin_agent_application",{name:user.name,email:user.email});return json({ok:true});}
  if(path==="/api/agent/summary"&&req.method==="GET"){
   if(!user||user.role!=="agent")return json({error:"เมนูนี้สำหรับตัวแทน"},403);
   const w=await env.DB.prepare("SELECT * FROM wallets WHERE user_id=?").bind(user.id).first();
   const c=await env.DB.prepare("SELECT c.*,o.order_no FROM agent_commissions c JOIN orders o ON o.id=c.order_id WHERE c.agent_id=? ORDER BY c.created_at DESC LIMIT 100").bind(user.id).all();
   const referrals=await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE referred_by=?").bind(user.id).first();
   const wd=await env.DB.prepare("SELECT * FROM withdrawals WHERE user_id=? ORDER BY created_at DESC LIMIT 50").bind(user.id).all();
   const totals=await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS earned,COALESCE(SUM(paid_amount),0) AS paid FROM agent_commissions WHERE agent_id=?").bind(user.id).first();
   return json({wallet:w,commissions:c.results||[],withdrawals:wd.results||[],referrals:referrals.n,referral_code:user.referral_code,totals});
  }
  if(path==="/api/agent/referrals"&&req.method==="GET"){
   if(!user||user.role!=="agent")return json({error:"เมนูนี้สำหรับตัวแทน"},403);
   const rows=await env.DB.prepare("SELECT u.id,u.name,u.email,u.created_at,COUNT(o.id) AS orders_count,COALESCE(SUM(CASE WHEN o.payment_status='paid' THEN o.total ELSE 0 END),0) AS sales FROM users u LEFT JOIN orders o ON o.user_id=u.id WHERE u.referred_by=? GROUP BY u.id ORDER BY u.created_at DESC LIMIT 300").bind(user.id).all();
   return json({referrals:rows.results||[]});
  }
  if(path==="/api/agent/withdraw"&&req.method==="POST"){
   if(!user||user.role!=="agent")return json({error:"เมนูนี้สำหรับตัวแทน"},403);
   const b=await req.json();const amount=Number(b.amount);
   const minimum=await env.DB.prepare("SELECT value FROM site_settings WHERE key='agent_min_withdrawal'").first();
   const min=Number(minimum&&minimum.value||100);const w=await env.DB.prepare("SELECT * FROM wallets WHERE user_id=?").bind(user.id).first();
   if(!Number.isFinite(amount)||amount<min)return json({error:"ยอดถอนขั้นต่ำ ฿"+min},400);
   if(!w||amount>w.balance)return json({error:"ยอดเงินพร้อมถอนมีไม่เพียงพอ"},400);
   const available=await env.DB.prepare("SELECT id,MAX(0,amount-paid_amount) AS remaining FROM agent_commissions WHERE agent_id=? AND status IN ('available','paid') AND amount>paid_amount ORDER BY created_at").bind(user.id).all();
   let left=Math.round(amount*100)/100;const allocations=[];
   for(const row of available.results||[]){if(left<=0.004)break;const take=Math.min(left,Number(row.remaining));if(take>0){allocations.push({commission_id:row.id,amount:Math.round(take*100)/100});left=Math.round((left-take)*100)/100;}}
   if(left>0.004)return json({error:"ยอดถอนสูงกว่ายอดค่าคอมมิชชันที่พร้อมจ่าย กรุณาติดต่อแอดมิน"},400);
   const wid=ID();
   await env.DB.prepare("UPDATE wallets SET balance=balance-?,updated_at=? WHERE user_id=?").bind(amount,now(),user.id).run();
   await env.DB.prepare("INSERT INTO withdrawals (id,user_id,amount,bank_name,account_name,account_number) VALUES (?,?,?,?,?,?)").bind(wid,user.id,amount,b.bank_name,b.account_name,b.account_number).run();
   for(const a of allocations)await env.DB.prepare("INSERT INTO withdrawal_allocations (id,withdrawal_id,commission_id,amount) VALUES (?,?,?,?)").bind(ID(),wid,a.commission_id,a.amount).run();
   await notifyAdmins(env,"มีคำขอถอนเงินใหม่","ตัวแทน "+user.email+" ขอถอน ฿"+amount,"admin_withdrawal",{name:user.name,email:user.email,amount:amount.toFixed(2)});
   return json({ok:true,id:wid});
  }
  const downloadMatch=path.match(/^\/api\/download\/([^/]+)$/);if(downloadMatch&&req.method==="GET"){if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);const fd=await env.DB.prepare("SELECT * FROM font_downloads WHERE id=? AND user_id=?").bind(downloadMatch[1],user.id).first();if(!fd||fd.downloads>=fd.max_downloads||(fd.expires_at&&new Date(fd.expires_at)<new Date()))return json({error:"ไม่มีสิทธิ์ดาวน์โหลดหรือใช้สิทธิ์ครบแล้ว"},403);const obj=await env.FILES.get(fd.file_key);if(!obj)return json({error:"ไม่พบไฟล์ กรุณาติดต่อร้าน"},404);await env.DB.prepare("UPDATE font_downloads SET downloads=downloads+1 WHERE id=?").bind(fd.id).run();return new Response(obj.body,{headers:{"content-type":obj.httpMetadata&&obj.httpMetadata.contentType||"application/octet-stream","content-disposition":"attachment; filename=\"font-download\"","cache-control":"private, no-store"}});}
  if(path.startsWith("/api/admin/")){
   if(!user)return json({error:"กรุณาเข้าสู่ระบบ"},401);
   return adminRoute(req,env,url,user);
  }
  return json({error:"ไม่พบ API"},404);
 }
 return new Response("Not Found",{status:404});
}
export default { async fetch(request,env,ctx) { try { return await route(request,env,ctx); } catch(e) { return json({error:String(e&&e.message||e)},500); } } };