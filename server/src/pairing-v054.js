import {randomBytes} from 'node:crypto';

// v0.5.4: Optional, deliberately closed-by-default enrollment.
export function registerPairingV054({app,pool,requireAuth,dropDevice,teacherUser}) {
 const enabled=process.env.PAIRING_REQUESTS_ENABLED==='1';
 const allowHttp=process.env.ALLOW_INSECURE_PAIRING==='1';
 const codes='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
 const idRe=/^[a-zA-Z0-9_-]{1,64}$/;
 const hashRe=/^[0-9a-f]{64}$/;
 const requestRe=/^[0-9a-f]{32}$/;
 const recentIp=new Map(), pollTimes=new Map();
 let windowUntil=0;
 const err=(reply,status,code,message)=>reply.code(status).header('Cache-Control','no-store').send({error:message,code});
 const clean=s=>typeof s==='string'&&s.length>0&&s.length<=100&&!/[\x00-\x1f\x7f]/.test(s);
 const optional=s=>s===undefined||s===null||(typeof s==='string'&&s.length<=64&&!/[\x00-\x1f\x7f]/.test(s));
 const ipOf=req=>req.ip; // no trustProxy: direct peer IP, not spoofable X-Forwarded-For
 const safe=(req,reply)=>{
   if(!enabled)return err(reply,403,'pairing_closed','Otomatik eşleştirme devre dışı');
   if(!allowHttp && !req.raw.socket.encrypted)return err(reply,403,'tls_required','HTTPS gerekli');
   if(Date.now()>=windowUntil)return err(reply,403,'pairing_closed','Eşleştirme penceresi kapalı');
   return null;
 };
 const originGuard=(req,reply)=>{
  const origin=req.headers.origin;
  if(req.headers['sec-fetch-site']==='cross-site')return err(reply,403,'forbidden','Çapraz site isteği engellendi');
  if(origin){try{const u=new URL(origin);const host=req.headers.host;if(u.host!==host)return err(reply,403,'forbidden','İstek kaynağı geçersiz');}catch{return err(reply,403,'forbidden','İstek kaynağı geçersiz')}}
  return null;
 };
 const protect=async(req,reply)=>{reply.header('Cache-Control','no-store');await requireAuth(req,reply);if(reply.sent)return;return originGuard(req,reply)};
 const randCode=()=>Array.from({length:6},()=>codes[randomBytes(1)[0]%codes.length]).join('').replace(/^(.{3})/,'$1-');
 async function event(client,deviceId,type,detail){await client.query('INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)',[deviceId||null,type,JSON.stringify(detail)])}
 async function expire(){
  const {rows}=await pool.query("UPDATE pairing_requests SET status='expired',resolved_at=NOW() WHERE status='pending' AND expires_at<=NOW() RETURNING device_id,ip");
  for(const r of rows)await event(pool,null,'pairing.expired',{deviceId:r.device_id,ip:r.ip});
 }
 const timer=setInterval(async()=>{try{await expire();await pool.query("DELETE FROM pairing_requests WHERE created_at<NOW()-INTERVAL '24 hours'");const now=Date.now();for(const [ip,a] of recentIp) {const b=a.filter(t=>now-t<3600000);if(b.length)recentIp.set(ip,b);else recentIp.delete(ip)}for(const [id,t] of pollTimes)if(now-t>60000)pollTimes.delete(id)}catch(e){app.log.error({err:e},'Pairing cleanup failed')}},30000);timer.unref();

 app.post('/api/agent/pairing/requests',{bodyLimit:4096},async(req,reply)=>{
  reply.header('Cache-Control','no-store');if(safe(req,reply))return;
  const b=req.body||{};
  if(b.protocol!==1||!idRe.test(b.deviceId||'')||!clean(b.displayName)||!hashRe.test(b.keyHash||'')||!optional(b.machineName)||!optional(b.agentVersion))return err(reply,400,'invalid_request','Geçersiz eşleştirme isteği');
  const ip=ipOf(req),now=Date.now();const hits=(recentIp.get(ip)||[]).filter(t=>now-t<3600000);
  if(hits.filter(t=>now-t<60000).length>=5||hits.length>=20){reply.header('Retry-After','60');return err(reply,429,'rate_limited','Çok fazla istek')}
  // One transaction + advisory lock serializes queue checks across concurrent requests.
  const c=await pool.connect();try{
   await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(544054,1)');
   await c.query("UPDATE pairing_requests SET status='expired',resolved_at=NOW() WHERE status='pending' AND expires_at<=NOW()");
   const counts=await c.query("SELECT count(*)::int AS total,count(*) FILTER(WHERE ip=$1)::int AS same_ip FROM pairing_requests WHERE status='pending'",[ip]);
   if(counts.rows[0].total>=30||counts.rows[0].same_ip>=3){await c.query('ROLLBACK');reply.header('Retry-After','30');return err(reply,503,'queue_full','Eşleştirme kuyruğu dolu')}
   await c.query("UPDATE pairing_requests SET status='rejected',resolved_at=NOW() WHERE status='pending' AND ip=$1 AND device_id=$2",[ip,b.deviceId]);
   let requestId,userCode;
   for(let i=0;i<30;i++){
    requestId=randomBytes(16).toString('hex');userCode=randCode();
    const used=await c.query("SELECT 1 FROM pairing_requests WHERE user_code=$1 AND status IN ('pending','approved')",[userCode]);if(!used.rowCount)break;
   }
   await c.query(`INSERT INTO pairing_requests(id,device_id,display_name,user_code,key_hash,machine_name,agent_version,ip,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,NOW()+INTERVAL '600 seconds')`,[requestId,b.deviceId,b.displayName,userCode,b.keyHash,b.machineName||null,b.agentVersion||null,ip]);
   await event(c,null,'pairing.requested',{deviceId:b.deviceId,ip,userCode});
   await c.query('COMMIT');recentIp.set(ip,[...hits,now]);
   const expiresAt=new Date(now+600000).toISOString();return reply.code(201).send({requestId,userCode,expiresAt,pollIntervalSec:3});
  }catch(e){try{await c.query('ROLLBACK')}catch{}throw e}finally{c.release()}
 });

 app.get('/api/agent/pairing/requests/:requestId',async(req,reply)=>{
  reply.header('Cache-Control','no-store');if(!enabled)return err(reply,403,'pairing_closed','Eşleştirme kapalı');
  if(!allowHttp&&!req.raw.socket.encrypted)return err(reply,403,'tls_required','HTTPS gerekli');
  const id=req.params.requestId;if(!requestRe.test(id))return err(reply,404,'request_not_found','İstek bulunamadı');
  const now=Date.now(),prev=pollTimes.get(id)||0;
  if(now-prev<950){reply.header('Retry-After','2');return err(reply,429,'rate_limited','Çok sık sorgu')}
  pollTimes.set(id,now);
  const {rows}=await pool.query('SELECT status,expires_at,device_id,display_name FROM pairing_requests WHERE id=$1',[id]);
  if(!rows.length)return err(reply,404,'request_not_found','İstek bulunamadı');
  const r=rows[0];const status=r.status==='pending'&&new Date(r.expires_at).getTime()<=now?'expired':r.status==='completed'?'approved':r.status;
  if(status==='approved')return {status,deviceId:r.device_id,displayName:r.display_name,pollIntervalSec:3};
  if(status==='pending')return {status,expiresAt:r.expires_at,pollIntervalSec:3};
  return {status};
 });

 app.get('/api/pairing/requests',{preHandler:protect},async(req,reply)=>{
  if(reply.sent)return;
  await expire();
  const recent=req.query?.recent==='1';
  const {rows}=await pool.query(`SELECT p.id,p.device_id,p.display_name,p.user_code,p.machine_name,p.agent_version,p.ip,p.status,p.created_at,p.expires_at,p.resolved_at,
   (d.id IS NOT NULL) AS existing_device,CASE WHEN a.blocked THEN 'blocked' WHEN a.approved THEN 'approved' WHEN d.id IS NOT NULL THEN 'pending' ELSE NULL END AS existing_device_status
   FROM pairing_requests p LEFT JOIN devices d ON d.id=p.device_id LEFT JOIN agent_approvals a ON a.device_id=d.id
   WHERE p.status IN ('pending','approved') ${recent?"OR (p.status IN ('completed','rejected','expired') AND p.resolved_at>NOW()-INTERVAL '10 minutes')":''}
   ORDER BY p.created_at DESC LIMIT 100`);
  return {serverTime:new Date().toISOString(),window:{open:enabled&&Date.now()<windowUntil,expiresAt:enabled&&Date.now()<windowUntil?new Date(windowUntil).toISOString():null},requests:rows.map(r=>({requestId:r.id,deviceId:r.device_id,displayName:r.display_name,userCode:r.user_code,machineName:r.machine_name,agentVersion:r.agent_version,ip:r.ip,status:r.status,createdAt:r.created_at,expiresAt:r.expires_at,resolvedAt:r.resolved_at,existingDevice:r.existing_device,existingDeviceStatus:r.existing_device_status}))};
 });

 app.post('/api/pairing/window',{preHandler:protect},async(req,reply)=>{
  if(reply.sent)return;
  if(!enabled)return err(reply,403,'pairing_closed','Özellik devre dışı');
  const {open,minutes=10}=req.body||{};
  if(typeof open!=='boolean'||!Number.isInteger(minutes)||minutes<1||minutes>30)return err(reply,400,'invalid_request','Geçersiz süre');
  windowUntil=open?Date.now()+minutes*60000:0;
  return {open,expiresAt:open?new Date(windowUntil).toISOString():null};
 });

 app.post('/api/pairing/requests/:requestId/approve',{preHandler:protect},async(req,reply)=>{
  if(reply.sent)return;
  if(!enabled)return err(reply,403,'pairing_closed','Özellik devre dışı');
  const id=req.params.requestId,b=req.body||{};
  if(!requestRe.test(id)||b.replaceExisting!==undefined&&typeof b.replaceExisting!=='boolean'||b.displayName!==undefined&&!clean(b.displayName))return err(reply,400,'invalid_request','Geçersiz istek');
  const c=await pool.connect();let result=null;try{
   await c.query('BEGIN');const found=await c.query('SELECT * FROM pairing_requests WHERE id=$1 FOR UPDATE',[id]);
   if(!found.rowCount){await c.query('ROLLBACK');return err(reply,404,'request_not_found','İstek bulunamadı')}
   const r=found.rows[0];
   if(r.status!=='pending'){await c.query('ROLLBACK');return err(reply,409,'request_not_pending','İstek sonuçlandırılmış')}
   if(new Date(r.expires_at).getTime()<=Date.now()){
    await c.query("UPDATE pairing_requests SET status='expired',resolved_at=NOW() WHERE id=$1",[id]);await event(c,null,'pairing.expired',{deviceId:r.device_id,ip:r.ip});await c.query('COMMIT');return err(reply,410,'request_expired','İstek süresi doldu');
   }
   // Serialize all approvals of the same device ID, including distinct request IDs.
   await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[r.device_id]);
   const existing=await c.query('SELECT d.id,COALESCE(a.blocked,FALSE) AS blocked FROM devices d LEFT JOIN agent_approvals a ON a.device_id=d.id WHERE d.id=$1 FOR UPDATE OF d',[r.device_id]);
   if(existing.rowCount&&existing.rows[0].blocked){await c.query('ROLLBACK');return err(reply,409,'device_blocked','Cihaz engelli')}
   if(existing.rowCount&&b.replaceExisting!==true){await c.query('ROLLBACK');return err(reply,409,'device_exists','Cihaz zaten kayıtlı')}
   const name=b.displayName||r.display_name;
   await c.query('INSERT INTO devices(id,display_name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name',[r.device_id,name]);
   await c.query('INSERT INTO agent_credentials(device_id,key_hash) VALUES($1,$2) ON CONFLICT(device_id) DO UPDATE SET key_hash=EXCLUDED.key_hash,updated_at=NOW()',[r.device_id,r.key_hash]);
   await c.query('INSERT INTO agent_approvals(device_id,approved,blocked) VALUES($1,TRUE,FALSE) ON CONFLICT(device_id) DO UPDATE SET approved=TRUE,blocked=FALSE,updated_at=NOW()',[r.device_id]);
   await c.query("UPDATE pairing_requests SET status='approved',display_name=$2,resolved_at=NOW(),resolved_by=$3 WHERE id=$1",[id,name,teacherUser]);
   await event(c,r.device_id,'pairing.approved',{ip:r.ip,userCode:r.user_code,by:teacherUser,replacedExisting:existing.rowCount>0});
   await c.query('COMMIT');result={ok:true,requestId:id,deviceId:r.device_id,displayName:name,replacedExisting:existing.rowCount>0};
  }catch(e){try{await c.query('ROLLBACK')}catch{}throw e}finally{c.release()}
  if(result.replacedExisting)dropDevice(result.deviceId,'Key rotated');
  return result;
 });

 app.post('/api/pairing/requests/:requestId/reject',{preHandler:protect},async(req,reply)=>{
  if(reply.sent)return;
  if(!enabled)return err(reply,403,'pairing_closed','Özellik devre dışı');
  const id=req.params.requestId;if(!requestRe.test(id))return err(reply,404,'request_not_found','İstek bulunamadı');
  const c=await pool.connect();try{
   await c.query('BEGIN');const found=await c.query('SELECT * FROM pairing_requests WHERE id=$1 FOR UPDATE',[id]);
   if(!found.rowCount){await c.query('ROLLBACK');return err(reply,404,'request_not_found','İstek bulunamadı')}
   const r=found.rows[0];if(r.status!=='pending'){await c.query('ROLLBACK');return err(reply,409,'request_not_pending','İstek sonuçlandırılmış')}
   if(new Date(r.expires_at).getTime()<=Date.now()){
    await c.query("UPDATE pairing_requests SET status='expired',resolved_at=NOW() WHERE id=$1",[id]);await event(c,null,'pairing.expired',{deviceId:r.device_id,ip:r.ip});await c.query('COMMIT');return err(reply,410,'request_expired','İstek süresi doldu');
   }
   await c.query("UPDATE pairing_requests SET status='rejected',resolved_at=NOW(),resolved_by=$2 WHERE id=$1",[id,teacherUser]);
   await event(c,null,'pairing.rejected',{deviceId:r.device_id,ip:r.ip,userCode:r.user_code,by:teacherUser});await c.query('COMMIT');return {ok:true};
  }catch(e){try{await c.query('ROLLBACK')}catch{}throw e}finally{c.release()}
 });
}
