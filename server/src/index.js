import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { Pool } from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerPairingV054 } from './pairing-v054.js';
import { registerFilesV060 } from './files-v060.js'; // v0.6.0
import { registerBroadcastV061 } from './broadcast-v061.js'; // v0.6.1 adayı
import { registerClassToolsV061 } from './classtools-v061.js'; // v0.6.1 adayı: site kısıtlama, rastgele seçim, anket, USB uyarısı

const required = ['DATABASE_URL','TEACHER_USER','TEACHER_PASSWORD','AGENT_PAIRING_KEY'];
for (const k of required) if (!process.env[k] || process.env[k].startsWith('CHANGE')) throw new Error(`Set ${k} in server/.env`);
const app = Fastify({logger:true,bodyLimit:64*1024});
await app.register(cors,{origin:false});
const pool = new Pool({connectionString:process.env.DATABASE_URL});
await pool.query('SELECT 1');
const schema = fs.readFileSync(new URL('../schema.sql',import.meta.url),'utf8');
await pool.query(schema);
const enforcePairing=process.env.PAIRING_ENFORCE==='1';
const keyDigest=key=>createHash('sha256').update(typeof key==='string'?key:'','utf8').digest('hex');
const sessions=new Map(); const agents=new Map(); const viewers=new Set();
// Onay bekleyen (geçerli anahtarla bağlanmaya çalışan ama henüz onaylanmamış) cihazlar. Bellekte tutulur.
const awaiting=new Map(); const AWAITING_TTL_MS=2*60_000;
// v0.5.2: staged device approval registry.
await pool.query(`CREATE TABLE IF NOT EXISTS agent_approvals (
 device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
 approved BOOLEAN NOT NULL DEFAULT FALSE,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`);
// v0.5.3: engelleme durumu (onaylı/bekleyen/engelli ayrımı için)
await pool.query(`ALTER TABLE agent_approvals ADD COLUMN IF NOT EXISTS blocked BOOLEAN NOT NULL DEFAULT FALSE`);

await pool.query(`CREATE TABLE IF NOT EXISTS agent_credentials (device_id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
const constantEqual=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&timingSafeEqual(x,y)};
const auth={verify:async pw=>typeof pw==='string'&&constantEqual(pw,process.env.TEACHER_PASSWORD)}; // v0.7: Ayarlar modülü, şifre panelden değiştirilince bunu geçersiz kılar
const cookies=(s)=>Object.fromEntries((s||'').split(';').map(x=>x.trim().split('=').slice(0,2)).filter(x=>x.length===2));
const authorized=req=>{const token=cookies(req.headers.cookie).sid;const exp=sessions.get(token);return !!exp&&exp>Date.now()};
const requireAuth=async(req,reply)=>{if(!authorized(req))return reply.code(401).send({error:'Oturum gerekli'})};
const ID_RE=/^[a-zA-Z0-9_-]{1,64}$/;
app.post('/api/login',async(req,reply)=>{
 const {username,password}=req.body||{};
 if(!constantEqual(username,process.env.TEACHER_USER)||!(await auth.verify(password))) return reply.code(401).send({error:'Hatalı kullanıcı adı veya şifre'});
 const sid=randomBytes(32).toString('hex');sessions.set(sid,Date.now()+8*3600_000);
 reply.header('Set-Cookie',`sid=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${process.env.SECURE_COOKIES==='1'?'; Secure':''}`);
 return {ok:true};
});
app.post('/api/logout',{preHandler:requireAuth},async(req,reply)=>{sessions.delete(cookies(req.headers.cookie).sid);reply.header('Set-Cookie','sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return {ok:true}});
app.get('/api/me',{preHandler:requireAuth},async()=>({username:process.env.TEACHER_USER}));
app.get('/api/devices',{preHandler:requireAuth},async()=>{
 const {rows}=await pool.query('SELECT id,display_name,last_seen FROM devices ORDER BY display_name');
 return rows.map(r=>({...r,online:agents.has(r.id)}));
});

// ---------------------------------------------------------------
// v0.5.3: Cihaz Yönetimi (yalnızca öğretmen oturumu)
// ---------------------------------------------------------------
function notify(payload){const data=JSON.stringify(payload);for(const v of viewers)if(v.readyState===WebSocket.OPEN)v.send(data)}
function fireOffline(deviceId){for(const h of hooks.offline){Promise.resolve().then(()=>h(deviceId)).catch(e=>app.log.warn({err:e},'offline hook'))}}
// Bir cihazın bağlantısını hemen keser: komut yolu anında kapanır, 2 sn içinde soket zorla sonlandırılır.
function dropDevice(deviceId,reason){
 const ws=agents.get(deviceId);
 if(!ws)return false;
 agents.delete(deviceId);
 notify({type:'device.status',deviceId,online:false});fireOffline(deviceId);
 try{ws.close(1008,reason)}catch{}
 setTimeout(()=>{try{ws.terminate()}catch{}},2000).unref();
 return true;
}
async function issueKey(deviceId,by){
 const key=randomBytes(32).toString('hex');
 await pool.query(`INSERT INTO agent_credentials(device_id,key_hash) VALUES($1,$2)
 ON CONFLICT(device_id) DO UPDATE SET key_hash=EXCLUDED.key_hash,updated_at=NOW()`,[deviceId,keyDigest(key)]);
 awaiting.delete(deviceId);
 const dropped=dropDevice(deviceId,'Key rotated'); // eski anahtarla bağlı olan cihaz düşer
 await pool.query(`INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)`,[deviceId,'pairing.key_issued',JSON.stringify({by,dropped})]);
 return {key,dropped};
}
const statusOf=r=>r.blocked?'blocked':(r.approved?'approved':'pending');
app.get('/api/pairing/devices',{preHandler:requireAuth},async()=>{
 const {rows}=await pool.query(`SELECT d.id,d.display_name,d.last_seen,
 COALESCE(a.approved,FALSE) AS approved,
 COALESCE(a.blocked,FALSE) AS blocked,
 (c.device_id IS NOT NULL) AS has_key,
 c.updated_at AS key_updated_at
 FROM devices d
 LEFT JOIN agent_approvals a ON a.device_id=d.id
 LEFT JOIN agent_credentials c ON c.device_id=d.id
 ORDER BY d.display_name`);
 const now=Date.now();
 return {enforcementEnabled:enforcePairing,devices:rows.map(d=>{
  const w=awaiting.get(d.id);
  return {id:d.id,display_name:d.display_name,last_seen:d.last_seen,
   status:statusOf(d),approved:d.approved,blocked:d.blocked,hasKey:d.has_key,keyUpdatedAt:d.key_updated_at,
   online:agents.has(d.id),
   awaitingApproval:!!w&&now-w.at<AWAITING_TTL_MS&&statusOf(d)==='pending'};
 })};
});
app.post('/api/pairing/approval',{preHandler:requireAuth},async(req,reply)=>{
 const {deviceId,approved}=req.body||{};
 if(typeof deviceId!=='string'||!ID_RE.test(deviceId)||typeof approved!=='boolean')
  return reply.code(400).send({error:'Geçersiz eşleştirme isteği'});
 // Onaylamak engeli de kaldırır; onayı geri almak cihazı "bekleyen" yapar ve bağlantısını keser.
 const result=await pool.query(`INSERT INTO agent_approvals(device_id,approved,blocked)
 SELECT id,$2,FALSE FROM devices WHERE id=$1
 ON CONFLICT(device_id) DO UPDATE SET approved=EXCLUDED.approved,blocked=FALSE,updated_at=NOW()
 RETURNING device_id,approved`,[deviceId,approved]);
 if(!result.rowCount)return reply.code(404).send({error:'Cihaz bulunamadı'});
 await pool.query(`INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)`,
 [deviceId,'pairing.approval_changed',JSON.stringify({approved})]);
 if(approved)awaiting.delete(deviceId);
 else dropDevice(deviceId,'Approval revoked');
 return {ok:true,deviceId,approved,enforcementEnabled:enforcePairing};
});
// Engelle / engeli kaldır. Engellenen cihazın bağlantısı hemen kesilir ve geçerli anahtarla bile bağlanamaz.
app.post('/api/pairing/block',{preHandler:requireAuth},async(req,reply)=>{
 const {deviceId,blocked}=req.body||{};
 if(typeof deviceId!=='string'||!ID_RE.test(deviceId)||typeof blocked!=='boolean')
  return reply.code(400).send({error:'Geçersiz engelleme isteği'});
 // Engeli kaldırınca cihaz otomatik onaylanmaz; öğretmen yeniden onaylamalıdır.
 const result=await pool.query(`INSERT INTO agent_approvals(device_id,approved,blocked)
 SELECT id,FALSE,$2 FROM devices WHERE id=$1
 ON CONFLICT(device_id) DO UPDATE SET approved=FALSE,blocked=EXCLUDED.blocked,updated_at=NOW()
 RETURNING device_id`,[deviceId,blocked]);
 if(!result.rowCount)return reply.code(404).send({error:'Cihaz bulunamadı'});
 awaiting.delete(deviceId);
 const dropped=blocked?dropDevice(deviceId,'Blocked'):false;
 await pool.query(`INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)`,
 [deviceId,blocked?'pairing.blocked':'pairing.unblocked',JSON.stringify({dropped})]);
 return {ok:true,deviceId,blocked,dropped,enforcementEnabled:enforcePairing};
});
// v0.6.1: Kayıttan cihaz silme. Yalnızca ÇEVRİMDIŞI cihaz silinir. Denetim kayıtları (events) korunur, cihaz bağı kopar.
// Dosya gönderme/toplama geçmişi ve diskteki dosyalar silinmez.
app.post('/api/pairing/remove-device',{preHandler:requireAuth},async(req,reply)=>{
 const {deviceId}=req.body||{};
 if(typeof deviceId!=='string'||!ID_RE.test(deviceId))return reply.code(400).send({error:'Geçersiz cihaz kimliği'});
 if(agents.has(deviceId))return reply.code(409).send({error:'Cihaz şu an bağlı. Önce öğrenci bilgisayarındaki Agent\'ı kapatın veya cihazı engelleyin.'});
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const ex=await c.query('SELECT display_name FROM devices WHERE id=$1 FOR UPDATE',[deviceId]);
  if(!ex.rowCount){await c.query('ROLLBACK');return reply.code(404).send({error:'Cihaz bulunamadı'})}
  await c.query(`UPDATE events SET detail=detail||$2::jsonb,device_id=NULL WHERE device_id=$1`,[deviceId,JSON.stringify({removedDevice:deviceId})]);
  await c.query('DELETE FROM agent_credentials WHERE device_id=$1',[deviceId]);
  await c.query(`DELETE FROM pairing_requests WHERE device_id=$1 AND status IN ('pending','approved')`,[deviceId]);
  await c.query('DELETE FROM devices WHERE id=$1',[deviceId]);
  await c.query(`INSERT INTO events(device_id,event_type,detail) VALUES(NULL,'device.removed',$1)`,[JSON.stringify({deviceId,displayName:ex.rows[0].display_name})]);
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e}finally{c.release()}
 awaiting.delete(deviceId);
 notify({type:'device.status',deviceId,online:false});
 return {ok:true,deviceId};
});
// Yeni cihaz kaydı: kimlik + ad girilir, tek seferlik gösterilen anahtar üretilir. F12 gerekmez.
app.post('/api/pairing/add-device',{preHandler:requireAuth},async(req,reply)=>{
 const {deviceId,displayName}=req.body||{};
 if(typeof deviceId!=='string'||!ID_RE.test(deviceId))return reply.code(400).send({error:'Cihaz kimliği yalnızca harf, rakam, - ve _ içerebilir (en fazla 64)'});
 const name=typeof displayName==='string'&&displayName.trim()?displayName.trim():deviceId;
 if(name.length>100)return reply.code(400).send({error:'Cihaz adı en fazla 100 karakter olabilir'});
 const ins=await pool.query(`INSERT INTO devices(id,display_name) VALUES($1,$2) ON CONFLICT(id) DO NOTHING RETURNING id`,[deviceId,name]);
 if(!ins.rowCount)return reply.code(409).send({error:'Bu kimlikle kayıtlı bir cihaz zaten var'});
 await pool.query(`INSERT INTO agent_approvals(device_id,approved,blocked) VALUES($1,FALSE,FALSE) ON CONFLICT(device_id) DO NOTHING`,[deviceId]);
 const {key}=await issueKey(deviceId,process.env.TEACHER_USER);
 return {ok:true,deviceId,displayName:name,pairingKey:key,warning:'Anahtar yalnızca bu yanıtta gösterilir. Gizli tutun.'};
});
// Mevcut cihaz için yeni anahtar üretir (eski anahtar geçersiz olur, bağlı cihaz düşer).
app.post('/api/pairing/issue-key',{preHandler:requireAuth},async(req,reply)=>{
 const {deviceId}=req.body||{};
 if(typeof deviceId!=='string'||!ID_RE.test(deviceId))return reply.code(400).send({error:'Geçersiz cihaz kimliği'});
 const exists=await pool.query('SELECT id FROM devices WHERE id=$1',[deviceId]);
 if(!exists.rowCount)return reply.code(404).send({error:'Cihaz bulunamadı. Önce "Yeni cihaz ekle" ile kaydedin.'});
 const {key,dropped}=await issueKey(deviceId,process.env.TEACHER_USER);
 return {ok:true,deviceId,pairingKey:key,disconnected:dropped,warning:'Anahtar yalnızca bu yanıtta gösterilir. Gizli tutun.'};
});
registerPairingV054({app,pool,requireAuth,dropDevice,teacherUser:process.env.TEACHER_USER});
await registerFilesV060({app,pool,requireAuth,agents,notify,keyDigest,constantEqual,enforcePairing,teacherUser:process.env.TEACHER_USER,idRe:ID_RE}); // v0.6.0 (FILES_ENABLED=1 ile açılır)
const hooks={message:[],online:[],offline:[]}; // v0.6.1 adayı: modüllerin agent olaylarını dinlemesi için
await registerBroadcastV061({app,pool,requireAuth,authorized,agents,server:app.server,keyDigest,constantEqual,enforcePairing,idRe:ID_RE}); // v0.6.1 adayı
await registerClassToolsV061({app,pool,requireAuth,authorized,agents,notify,hooks,idRe:ID_RE,sessions,cookies,auth,enforcePairing}); // v0.6.1 adayı

app.post('/api/message',{preHandler:requireAuth},async(req,reply)=>{
 const {deviceId,text}=req.body||{};
 if(typeof text!=='string'||!text.trim()||text.length>500||typeof deviceId!=='string')return reply.code(400).send({error:'Geçersiz mesaj'});
 const ws=agents.get(deviceId);if(!ws||ws.readyState!==WebSocket.OPEN)return reply.code(409).send({error:'Cihaz çevrimdışı'});
 ws.send(JSON.stringify({type:'teacher.message',text:text.trim()}));
 await pool.query('INSERT INTO events(device_id,event_type,detail) VALUES($1,$2,$3)',[deviceId,'message.sent',JSON.stringify({length:text.length})]);
 return {ok:true};
});

app.post('/api/messages/bulk', {preHandler:requireAuth}, async(req,reply)=>{
  const {deviceIds,text}=req.body||{};

  if(
    !Array.isArray(deviceIds) ||
    deviceIds.length===0 ||
    deviceIds.length>24 ||
    new Set(deviceIds).size!==deviceIds.length ||
    !deviceIds.every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id)) ||
    typeof text!=='string' ||
    !text.trim() ||
    text.length>500
  ){
    return reply.code(400).send({error:'Geçersiz istek'});
  }

  const sent=[];
  const offline=[];

  for(const deviceId of deviceIds){
    const ws=agents.get(deviceId);

    if(!ws || ws.readyState!==WebSocket.OPEN){
      offline.push(deviceId);
      continue;
    }

    try{
      ws.send(JSON.stringify({
        type:'teacher.message',
        text:text.trim()
      }));
      sent.push(deviceId);
    }catch(err){
      app.log.warn({err,deviceId},'Mesaj gönderilemedi');
      offline.push(deviceId);
    }
  }

  if(sent.length){
    await pool.query(
      `INSERT INTO events(device_id,event_type,detail)
       SELECT id,'message.sent',$2
       FROM unnest($1::text[]) AS id`,
      [sent,JSON.stringify({length:text.trim().length,bulk:true})]
    );
  }

  return {
    ok:true,
    sentCount:sent.length,
    offlineCount:offline.length,
    sent,
    offline
  };
});

app.post('/api/screen-control', {preHandler:requireAuth}, async(req,reply)=>{
  const {deviceIds,action}=req.body||{};

  const commands={
    lock:'teacher.lock',
    blackout:'teacher.blackout',
    unlock:'teacher.unlock'
  };

  if(
    !Object.hasOwn(commands,action) ||
    !Array.isArray(deviceIds) ||
    deviceIds.length===0 ||
    deviceIds.length>24 ||
    new Set(deviceIds).size!==deviceIds.length ||
    !deviceIds.every(id=>
      typeof id==='string' &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(id)
    )
  ){
    return reply.code(400).send({
      error:'Geçersiz ekran kontrol isteği'
    });
  }

  const sent=[];
  const offline=[];

  for(const deviceId of deviceIds){
    const ws=agents.get(deviceId);

    if(!ws || ws.readyState!==WebSocket.OPEN){
      offline.push(deviceId);
      continue;
    }

    try{
      ws.send(JSON.stringify({
        type:commands[action]
      }));
      sent.push(deviceId);
    }catch(err){
      app.log.warn({err,deviceId},'Ekran komutu gönderilemedi');
      offline.push(deviceId);
    }
  }

  if(sent.length){
    await pool.query(
      `INSERT INTO events(device_id,event_type,detail)
       SELECT id,$2,$3
       FROM unnest($1::text[]) AS id`,
      [
        sent,
        `screen.${action}`,
        JSON.stringify({count:sent.length})
      ]
    );
  }

  return {
    ok:true,
    action,
    sentCount:sent.length,
    offlineCount:offline.length,
    sent,
    offline
  };
});

app.post('/api/power-control', {preHandler:requireAuth}, async(req,reply)=>{
  const {deviceIds,action}=req.body||{};

 const commands = {
  shutdown: 'teacher.shutdown',
  restart: 'teacher.restart',
  cancel: 'teacher.cancelShutdown'
};

  if(
    !Object.hasOwn(commands,action) ||
    !Array.isArray(deviceIds) ||
    deviceIds.length===0 ||
    deviceIds.length>24 ||
    new Set(deviceIds).size!==deviceIds.length ||
    !deviceIds.every(id=>
      typeof id==='string' &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(id)
    )
  ){
    return reply.code(400).send({
      error:'Geçersiz güç kontrol isteği',
      reason: !Object.hasOwn(commands,action)
        ? 'Geçersiz action (shutdown, restart veya cancel bekleniyor)'
        : !Array.isArray(deviceIds)
          ? 'deviceIds bir dizi olmalı'
          : deviceIds.length===0
            ? 'En az bir cihaz seçilmeli'
            : deviceIds.length>24
              ? 'En fazla 24 cihaz seçilebilir'
              : new Set(deviceIds).size!==deviceIds.length
                ? 'Tekrarlanan cihaz kimliği var'
                : 'Geçersiz cihaz kimliği',
      receivedAction: typeof action==='string' ? action.slice(0,80) : null,
      receivedDeviceIdsType: Array.isArray(deviceIds) ? 'array' : typeof deviceIds,
      receivedDeviceCount: Array.isArray(deviceIds) ? deviceIds.length : null
    });
  }

  const sent=[];
  const offline=[];

  for(const deviceId of deviceIds){
    const ws=agents.get(deviceId);

    if(!ws || ws.readyState!==WebSocket.OPEN){
      offline.push(deviceId);
      continue;
    }

    try{
      ws.send(JSON.stringify({
        type:commands[action]
      }));
      sent.push(deviceId);
    }catch(err){
      app.log.warn({err,deviceId},'Güç komutu gönderilemedi');
      offline.push(deviceId);
    }
  }

  if(sent.length){
    await pool.query(
      `INSERT INTO events(device_id,event_type,detail)
       SELECT id,$2,$3
       FROM unnest($1::text[]) AS id`,
      [
        sent,
        `power.${action}`,
        JSON.stringify({
  mode:'real',
  delaySeconds:action==='cancel'?0:30
})
      ]
    );
  }

  return {
    ok:true,
    mode:'real',
    action,
    sentCount:sent.length,
    offlineCount:offline.length,
    sent,
    offline
  };
});

const dist=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../web/dist');
if(fs.existsSync(dist)){
 await app.register(fastifyStatic,{root:dist,prefix:'/'});
 app.setNotFoundHandler((req,reply)=>{if(req.url.startsWith('/api/'))return reply.code(404).send({error:'Bulunamadı'});return reply.sendFile('index.html')});
}else app.get('/',async()=>({message:'Run npm run build in web directory first'}));
const server=app.server;
const viewerOriginOk=req=>{
 const origin=req.headers.origin;
 if(origin===undefined)return true;
 let host;try{host=new URL(origin).host.toLowerCase()}catch{return false}
 if(host===String(req.headers.host||'').toLowerCase())return true;
 const extra=(process.env.ALLOWED_ORIGINS||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
 return extra.includes(origin.toLowerCase());
};
const wss=new WebSocketServer({noServer:true,maxPayload:512*1024});
server.on('upgrade',(req,socket,head)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/ws/broadcast/'))return; // v0.6.1: broadcast-v061.js karşılar (kapalıysa orada reddedilir)
 if(url.pathname!=='/ws/agent'&&url.pathname!=='/ws/viewer'){socket.destroy();return}
 const isAgent=url.pathname==='/ws/agent';
 // v0.7: panel (viewer) bağlantısında kaynak (Origin) denetimi. Tarayıcı Origin gönderir; sunucunun kendi adresiyle
 // (Host) aynı değilse reddedilir. Origin göndermeyen (tarayıcı dışı) istemci yine oturum çerezi ister.
 if(!isAgent&&!viewerOriginOk(req)){socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');socket.destroy();return}
 const allowed=isAgent?(enforcePairing?typeof req.headers['x-agent-key']==='string' && req.headers['x-agent-key'].length>=32:constantEqual(req.headers['x-agent-key'],process.env.AGENT_PAIRING_KEY)):authorized(req);
 if(!allowed){socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');socket.destroy();return}
 wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req,isAgent));
});
wss.on('connection',(ws,req,isAgent)=>{
 ws.isAlive=true;ws.on('pong',()=>ws.isAlive=true);
 if(!isAgent){viewers.add(ws);ws.on('close',()=>viewers.delete(ws));return}
 let deviceId=null;
 // hello göndermeyen (kimliği doğrulanmamış) bağlantı 10 sn içinde kapatılır
 const helloTimer=setTimeout(()=>{if(!deviceId)ws.close(1008,'Hello timeout')},10_000);
 ws.on('message',async(raw,binary)=>{
  try{
   if(binary){if(!deviceId||agents.get(deviceId)!==ws||raw.length>400000)return;const frame=JSON.stringify({type:'screen.frame',deviceId,image:raw.toString('base64')});for(const v of viewers)if(v.readyState===WebSocket.OPEN&&v.bufferedAmount<1024*1024)v.send(frame);return}
   const m=JSON.parse(raw.toString());
   if(m.type==='agent.hello'){
    if(deviceId)return ws.close(1008,'Duplicate hello');
    if(typeof m.deviceId!=='string'||!ID_RE.test(m.deviceId)||typeof m.name!=='string'||m.name.length>100)return ws.close(1008,'Invalid device');
    if(enforcePairing){
     const supplied=req.headers['x-agent-key'];
     const check=await pool.query(`SELECT c.key_hash,COALESCE(a.approved,FALSE) AS approved,COALESCE(a.blocked,FALSE) AS blocked
      FROM agent_credentials c LEFT JOIN agent_approvals a ON a.device_id=c.device_id
      WHERE c.device_id=$1`,[m.deviceId]);
     const row=check.rows[0];
     // Anahtar doğrulanmadan hiçbir durum bilgisi (engelli/bekliyor) ifşa edilmez ve kayıt tutulmaz.
     if(!row||!constantEqual(keyDigest(supplied),row.key_hash)){
      app.log.warn({deviceId:m.deviceId},'Agent pairing rejected');
      return ws.close(1008,'Pairing denied');
     }
     if(row.blocked){
      app.log.warn({deviceId:m.deviceId},'Blocked agent rejected');
      return ws.close(1008,'Blocked');
     }
     if(!row.approved){
      awaiting.set(m.deviceId,{at:Date.now(),ip:req.socket.remoteAddress});
      notify({type:'device.pending',deviceId:m.deviceId});
      return ws.close(1008,'Awaiting approval');
     }
    }
    deviceId=m.deviceId;awaiting.delete(deviceId);
    const previous=agents.get(deviceId);if(previous&&previous!==ws)previous.close(1000,'Reconnected');
    agents.set(deviceId,ws);
    await pool.query('INSERT INTO devices(id,display_name,last_seen) VALUES($1,$2,NOW()) ON CONFLICT(id) DO UPDATE SET display_name=EXCLUDED.display_name,last_seen=NOW()',[deviceId,m.name]);
    notify({type:'device.status',deviceId,online:true});
    for(const h of hooks.online){try{await h(deviceId)}catch(e){app.log.warn({err:e},'online hook')}}
    return;
   }
   if(!deviceId||agents.get(deviceId)!==ws)return;
   if(m.type==='agent.heartbeat')await pool.query('UPDATE devices SET last_seen=NOW() WHERE id=$1',[deviceId]);
   for(const h of hooks.message){try{await h(deviceId,m)}catch(e){app.log.warn({err:e},'message hook')}}
  }catch(err){app.log.warn({err},'Bad agent message')}
 });
 ws.on('close',(code,reason)=>{
  clearTimeout(helloTimer);
  app.log.warn({deviceId,code,reason:reason?.toString()},'Agent bağlantısı kapandı');
  if(deviceId&&agents.get(deviceId)===ws){agents.delete(deviceId);notify({type:'device.status',deviceId,online:false});fireOffline(deviceId)}
 });
});
setInterval(()=>{for(const ws of wss.clients){if(!ws.isAlive){ws.terminate();continue}ws.isAlive=false;ws.ping()}for(const [token,exp] of sessions)if(exp<Date.now())sessions.delete(token);for(const [id,w] of awaiting)if(Date.now()-w.at>AWAITING_TTL_MS)awaiting.delete(id)},30000).unref();
await app.listen({port:Number(process.env.PORT||3000),host:'0.0.0.0'});
