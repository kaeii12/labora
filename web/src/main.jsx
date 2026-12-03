import React,{useEffect,useMemo,useRef,useState} from 'react';
import{createRoot}from'react-dom/client';
import './style.css';
import PairingRequests from './PairingRequests.jsx';
import FileManagement from './FileManagement.jsx'; // v0.6.0
import BroadcastPanel, { BroadcastPill } from './BroadcastPanel.jsx';
import { watchDevice } from './broadcastController.js';
import ClassTools, { UsbToaster } from './ClassTools.jsx';
import { useLesson, LessonBar, StudentTag, LessonHistory } from './Lessons.jsx'; // v0.7
import Cleanup from './Cleanup.jsx'; // v0.7
import Settings from './Settings.jsx'; // v0.7

const LAB_COUNT=24;
const labName=n=>`LAB-${String(n).padStart(2,'0')}`;
const STATUS_LABEL={approved:'Onaylı',pending:'Onay bekliyor',blocked:'Engelli'};
const fmtSeen=t=>{if(!t)return 'Hiç bağlanmadı';const s=Math.max(0,Math.round((Date.now()-new Date(t).getTime())/1000));if(s<60)return 'Az önce';if(s<3600)return `${Math.floor(s/60)} dk önce`;if(s<86400)return `${Math.floor(s/3600)} sa önce`;return new Date(t).toLocaleDateString('tr-TR')};
async function postJson(path,body){try{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const data=await r.json().catch(()=>({}));return {ok:r.ok,data}}catch{return {ok:false,data:{error:'Sunucuya ulaşılamadı'}}}}
async function copyText(text){try{await navigator.clipboard.writeText(text);return true}catch{const t=document.createElement('textarea');t.value=text;document.body.appendChild(t);t.select();let ok=false;try{ok=document.execCommand('copy')}catch{}t.remove();return ok}}

function DeviceManagement({flash}){
  const [data,setData]=useState({enforcementEnabled:true,devices:[]});
  const [loaded,setLoaded]=useState(false);
  const [busy,setBusy]=useState('');
  const [newId,setNewId]=useState('');
  const [newName,setNewName]=useState('');
  const [keyInfo,setKeyInfo]=useState(null);
  const [copied,setCopied]=useState('');

  async function load(){try{const r=await fetch('/api/pairing/devices');if(r.ok){setData(await r.json());setLoaded(true)}}catch{}}
  useEffect(()=>{load();const t=setInterval(load,3000);return()=>clearInterval(t)},[]);

  async function run(id,fn){if(busy)return;setBusy(id);try{await fn()}finally{setBusy('');load()}}
  const approve=d=>run(d.id,async()=>{const r=await postJson('/api/pairing/approval',{deviceId:d.id,approved:true});flash(r.ok?`${d.display_name} onaylandı`:(r.data.error||'Onaylanamadı'))});
  const revokeApproval=d=>{if(!confirm(`${d.display_name} için onay kaldırılsın mı?\n\nBağlantısı kesilir ve cihaz yeniden onay bekler.`))return;return run(d.id,async()=>{const r=await postJson('/api/pairing/approval',{deviceId:d.id,approved:false});flash(r.ok?`${d.display_name} onayı kaldırıldı, bağlantısı kesildi`:(r.data.error||'İşlem başarısız'))})};
  const setBlocked=(d,blocked)=>{if(blocked&&!confirm(`${d.display_name} engellensin mi?\n\nBağlantısı hemen kesilir ve doğru anahtarla bile bağlanamaz.`))return;return run(d.id,async()=>{const r=await postJson('/api/pairing/block',{deviceId:d.id,blocked});flash(r.ok?(blocked?`${d.display_name} engellendi${r.data.dropped?' ve bağlantısı kesildi':''}`:`${d.display_name} engeli kaldırıldı. Yeniden onaylamanız gerekir`):(r.data.error||'İşlem başarısız'))})};
  const removeDevice=d=>{if(!confirm(`${d.display_name} (${d.id}) kayıttan SİLİNSİN mi?\n\nCihazın anahtarı ve onayı kaldırılır; bilgisayar yeniden eşleştirilmeden bağlanamaz.\nDosya geçmişi ve toplanan dosyalar silinmez.`))return;return run(d.id,async()=>{const r=await postJson('/api/pairing/remove-device',{deviceId:d.id});flash(r.ok?`${d.display_name} silindi`:(r.data.error||'Silinemedi'))})};
  const issue=d=>{if(!confirm(`${d.display_name} için yeni güvenlik anahtarı üretilsin mi?\n\nVarsa eski anahtar geçersiz olur ve cihazın bağlantısı hemen kesilir. Yeni anahtarı öğrenci bilgisayarına girmeniz gerekir.`))return;return run(d.id,async()=>{const r=await postJson('/api/pairing/issue-key',{deviceId:d.id});if(r.ok)setKeyInfo({deviceId:d.id,name:d.display_name,key:r.data.pairingKey,isNew:false,disconnected:r.data.disconnected});else flash(r.data.error||'Anahtar üretilemedi')})};
  async function addDevice(e){e.preventDefault();const id=newId.trim();if(!id||busy)return;setBusy('add');try{const r=await postJson('/api/pairing/add-device',{deviceId:id,displayName:newName.trim()||id});if(r.ok){setKeyInfo({deviceId:r.data.deviceId,name:r.data.displayName,key:r.data.pairingKey,isNew:true});setNewId('');setNewName('')}else flash(r.data.error||'Cihaz eklenemedi')}finally{setBusy('');load()}}
  async function copy(what,text){const ok=await copyText(text);setCopied(ok?what:'');setTimeout(()=>setCopied(''),2000);if(!ok)flash('Kopyalanamadı, metni elle seçip kopyalayın')}

  const list=data.devices;
  const online=list.filter(d=>d.online).length,pending=list.filter(d=>d.status==='pending').length,blocked=list.filter(d=>d.status==='blocked').length;
  const proto=location.protocol==='https:'?'wss:':'ws:';
  const snippet=keyInfo?JSON.stringify({serverUrl:`${proto}//${location.host}/ws/agent`,deviceId:keyInfo.deviceId,displayName:keyInfo.name,pairingKey:keyInfo.key,captureIntervalMs:2000},null,2):'';
  const localOnly=/^(localhost|127\.|\[?::1)/.test(location.hostname);

  return <main className="main">
    <div className="stats stats4">
      <div className="stat"><span>Kayıtlı cihaz</span><strong>{list.length}</strong><small>Cihaz Yönetimi listesi</small></div>
      <div className="stat"><span>Çevrimiçi</span><strong className="green">{online}</strong><small>Şu an bağlı</small></div>
      <div className="stat"><span>Onay bekleyen</span><strong className={pending?'amber':''}>{pending}</strong><small>Öğretmen onayı gerekli</small></div>
      <div className="stat"><span>Engelli</span><strong className={blocked?'red':''}>{blocked}</strong><small>Bağlanamaz</small></div>
    </div>
    {loaded&&!data.enforcementEnabled&&<div className="dm-banner">⚠ <b>Zorunlu eşleştirme kapalı.</b> Sunucuda <code>PAIRING_ENFORCE=1</code> tanımlı değil. Engelleme ve anahtar yenileme bağlantıyı keser, ancak cihaz eski ortak anahtarla hemen yeniden bağlanabilir. Gerçek koruma için <code>server/.env</code> dosyasına <code>PAIRING_ENFORCE=1</code> ekleyip sunucuyu yeniden başlatın.</div>}
    <PairingRequests flash={flash} onChanged={load}/>
    <div className="section-head"><div><h2>Cihaz Yönetimi</h2><p>Bilgisayarları onaylayın, engelleyin veya güvenlik anahtarlarını yenileyin.</p></div></div>
    <form className="dm-add" onSubmit={addDevice}>
      <label>Cihaz kimliği<input value={newId} onChange={e=>setNewId(e.target.value)} placeholder="LAB-05" maxLength={64} pattern="[A-Za-z0-9_-]{1,64}" title="Harf, rakam, - ve _" required/></label>
      <label>Görünen ad<input value={newName} onChange={e=>setNewName(e.target.value)} placeholder="LAB-05" maxLength={100}/></label>
      <button className="bulk-send" disabled={busy==='add'||!newId.trim()}>＋ Yeni cihaz ekle ve anahtar üret</button>
    </form>
    <div className="dm-wrap"><table className="dm-table">
      <thead><tr><th>Cihaz</th><th>Durum</th><th>Bağlantı</th><th>Son görülme</th><th>İşlemler</th></tr></thead>
      <tbody>
        {list.map(d=><tr key={d.id} className={d.awaitingApproval?'dm-awaiting':''}>
          <td><b>{d.display_name}</b><div className="dm-id">{d.id}</div></td>
          <td><span className={`badge ${d.status}`}>{STATUS_LABEL[d.status]}</span>{!d.hasKey&&<div className="dm-id">Anahtar yok</div>}</td>
          <td>{d.awaitingApproval?<span className="status awaiting-status"><i/>Bağlanmaya çalışıyor</span>:d.online?<span className="status online-status"><i/>Çevrimiçi</span>:<span className="status"><i/>Çevrimdışı</span>}</td>
          <td className="dm-seen">{fmtSeen(d.last_seen)}</td>
          <td><div className="dm-actions">
            {d.status==='pending'&&<button className="sm go" disabled={!!busy||!d.hasKey} title={d.hasKey?'':'Önce anahtar oluşturun'} onClick={()=>approve(d)}>Onayla</button>}
            {d.status==='approved'&&<button className="sm" disabled={!!busy} onClick={()=>revokeApproval(d)}>Onayı kaldır</button>}
            {d.status==='blocked'?<button className="sm" disabled={!!busy} onClick={()=>setBlocked(d,false)}>Engeli kaldır</button>:<button className="sm danger" disabled={!!busy} onClick={()=>setBlocked(d,true)}>Engelle</button>}
            <button className="sm" disabled={!!busy} onClick={()=>issue(d)}>{d.hasKey?'Yeni anahtar':'Anahtar oluştur'}</button>
            <button className="sm danger" disabled={!!busy||d.online} title={d.online?'Bağlı cihaz silinemez: önce Agent\'ı kapatın':'Kayıttan sil'} onClick={()=>removeDevice(d)}>Sil</button>
          </div></td>
        </tr>)}
      </tbody>
    </table>
    {loaded&&list.length===0&&<div className="empty">Henüz kayıtlı cihaz yok. Yukarıdan "Yeni cihaz ekle" ile başlayın.</div>}</div>
    {keyInfo&&<div className="overlay"><div className="modal key-modal">
      <div className="modal-head"><h2>{keyInfo.isNew?'Cihaz eklendi':'Yeni güvenlik anahtarı'} — {keyInfo.name}</h2></div>
      <p className="key-warn">⚠ Bu anahtar <b>yalnızca şimdi</b> gösterilir. Pencereyi kapatınca tekrar görüntülenemez; gerekirse yeni anahtar üretebilirsiniz.{keyInfo.disconnected&&' Cihazın önceki bağlantısı kesildi.'}</p>
      <label>Güvenlik anahtarı</label>
      <input className="mono" readOnly value={keyInfo.key} onFocus={e=>e.target.select()}/>
      <button className="outline dm-copy" onClick={()=>copy('key',keyInfo.key)}>{copied==='key'?'✓ Kopyalandı':'Anahtarı kopyala'}</button>
      <label>Öğrenci bilgisayarındaki agent-config.json içeriği</label>
      <textarea className="mono" readOnly rows={8} value={snippet} onFocus={e=>e.target.select()}/>
      <button className="outline dm-copy" onClick={()=>copy('cfg',snippet)}>{copied==='cfg'?'✓ Kopyalandı':'Yapılandırmayı kopyala'}</button>
      {localOnly&&<p className="dm-hint">Not: <code>serverUrl</code> içindeki adres bu bilgisayara özgüdür. Başka bir öğrenci bilgisayarında kullanacaksanız <code>{location.hostname}</code> yerine öğretmen bilgisayarının ağ adresini (örn. 192.168.1.10) yazın.</p>}
      <p className="dm-hint">Cihaz bağlandıktan sonra bu listede <b>Onay bekliyor</b> olarak görünür; <b>Onayla</b> düğmesine basana kadar bağlantı kabul edilmez.</p>
      <button className="primary" onClick={()=>{setKeyInfo(null);setCopied('')}}>Anahtarı kaydettim, kapat</button>
    </div></div>}
  </main>;
}

function App(){
 const [logged,setLogged]=useState(false),[username,setUsername]=useState('ogretmen'),[password,setPassword]=useState(''),[error,setError]=useState('');
 const [devices,setDevices]=useState([]),[frames,setFrames]=useState({}),[selected,setSelected]=useState(null),[filter,setFilter]=useState('all'),[notice,setNotice]=useState('');
 const [checked,setChecked]=useState([]),[bulkBusy,setBulkBusy]=useState(false),[view,setView]=useState('lab');
const [activeDeviceId,setActiveDeviceId]=useState(null);
 const lessonSt=useLesson(logged);
 const wsRef=useRef(null);
 
  async function screenControl(action, deviceId = null) {
    const ids = deviceId ? [deviceId] : [...selectedIds];

    if (!ids.length) {
      flash('Once bilgisayar secin.');
      return;
    }

    const labels = {
      lock: 'kilitlemek',
      blackout: 'karartmak',
      unlock: 'kilidini acmak'
    };

    if (!labels[action]) return;

    if (!confirm(`${ids.length} bilgisayarin ekranini ${labels[action]} istiyor musunuz?`)) return;

    try {
      const r = await fetch('/api/screen-control', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({deviceIds: ids, action})
      });

      const result = await r.json();

      if (!r.ok) {
        flash(result.error || 'Islem basarisiz.');
        return;
      }

      flash(`${result.sentCount} bilgisayara komut gonderildi. ${result.offlineCount} bilgisayara ulasilamadi.`);
    } catch {
      flash('Sunucuya baglanilamadi.');
    }
  }

  async function powerControl(action, deviceId = null, all = false) {
    const ids = deviceId ? [deviceId] : all ? [...onlineIds] : [...selectedIds];
    if (!ids.length) {
      flash('İşlem yapılacak bağlı bilgisayar seçilmedi.');
      return;
    }
    if (!['shutdown', 'restart', 'cancel'].includes(action)) return;

    if (action === 'cancel') {
      if (!confirm(`${ids.length} bilgisayardaki bekleyen kapatma / yeniden başlatma işlemi iptal edilsin mi?`)) return;
    } else {
      const label = action === 'shutdown' ? 'KAPATILACAK' : 'YENİDEN BAŞLATILACAK';
      if (!confirm(
        `DİKKAT!\n\n${ids.length} bilgisayar ${label}.\n\n` +
        'Kaydedilmemiş çalışmalar kaybolabilir.\n' +
        'İşlem 30 saniye sonra gerçekleşecektir.\n\n' +
        'Devam etmek istiyor musunuz?'
      )) return;
    }

    try {
      const r = await fetch('/api/power-control', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({deviceIds: ids, action})
      });
      const result = await r.json();
      if (!r.ok) {
        flash(result.error || 'İşlem başarısız.');
        return;
      }
      if (action === 'cancel') {
        flash(`${result.sentCount} bilgisayara iptal komutu gönderildi. ${result.offlineCount} bilgisayara ulaşılamadı. İptal sonucu Agent tarafından doğrulanmalıdır.`);
      } else {
        flash(`${result.sentCount} bilgisayara komut gönderildi. ${result.offlineCount} bilgisayara ulaşılamadı.`);
      }
    } catch {
      flash('Sunucuya bağlanılamadı.');
    }
  }
async function load(){try{const r=await fetch('/api/devices');if(r.ok)setDevices(await r.json());}catch{}}
 useEffect(()=>{fetch('/api/me').then(r=>{if(r.ok)setLogged(true)}).catch(()=>{});},[]);
 useEffect(()=>{if(!selected)return;const id=selected.id;watchDevice(id,true);const t=setInterval(()=>watchDevice(id,true),30000);return()=>{clearInterval(t);watchDevice(id,false)}},[selected?.id]);
 useEffect(()=>{if(!logged)return;load();const timer=setInterval(load,5000);const proto=location.protocol==='https:'?'wss:':'ws:';const ws=new WebSocket(`${proto}//${location.host}/ws/viewer`);wsRef.current=ws;
 ws.onmessage=e=>{try{const m=JSON.parse(e.data);if(m.type==='screen.frame')setFrames(p=>({...p,[m.deviceId]:'data:image/jpeg;base64,'+m.image}));if(m.type==='device.status')load();if(m.type==='usb.alert')window.dispatchEvent(new CustomEvent('labora-usb',{detail:m}));if(m.type==='lesson.state')window.dispatchEvent(new CustomEvent('labora-lesson',{detail:m.lesson}));if(m.type==='lesson.ended')window.dispatchEvent(new CustomEvent('labora-lesson-ended'));}catch{}};
 return()=>{clearInterval(timer);ws.close()};},[logged]);
 const slots=useMemo(()=>Array.from({length:LAB_COUNT},(_,i)=>{const name=labName(i+1);const d=devices.find(x=>x.display_name?.toUpperCase()===name||x.id===name);return {name,device:d};}),[devices]);
 const connected=slots.filter(s=>s.device?.online).length;
 const onlineIds=slots.filter(s=>s.device?.online).map(s=>s.device.id);
 const selectedIds=checked.filter(id=>onlineIds.includes(id));
 const visible=slots.filter(s=>filter==='all'||(filter==='online'?s.device?.online:!s.device?.online));
 function flash(msg){setNotice(msg);setTimeout(()=>setNotice(''),5000)}
 function toggle(id){setChecked(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id])}
 async function login(e){e.preventDefault();try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});if(r.ok){setLogged(true);setError('');setPassword('')}else setError('Kullanıcı adı veya şifre hatalı');}catch{setError('Sunucuya ulaşılamadı')}}
 async function send(d){const text=prompt(`${d.display_name} için mesaj:`);if(!text?.trim())return;if(text.length>500){flash('Mesaj en fazla 500 karakter olabilir');return}try{const r=await fetch('/api/message',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceId:d.id,text:text.trim()})});if(!r.ok){const body=await r.json().catch(()=>({}));flash(body.error||'Mesaj gönderilemedi');}else flash('Mesaj gönderildi');}catch{flash('Sunucuya ulaşılamadı')}}
 async function sendBulk(){if(bulkBusy||!selectedIds.length)return;const text=prompt(`${selectedIds.length} bağlı bilgisayara gönderilecek mesaj:`);if(text===null)return;if(!text.trim()){flash('Boş mesaj gönderilemez');return}if(text.length>500){flash('Mesaj en fazla 500 karakter olabilir');return}
 setBulkBusy(true);try{const r=await fetch('/api/messages/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({deviceIds:selectedIds,text:text.trim()})});const data=await r.json().catch(()=>({}));if(!r.ok){flash(data.error||'Toplu mesaj gönderilemedi');return}flash(`${data.sentCount??0} bilgisayara mesaj gönderildi, ${data.offlineCount??0} bilgisayara ulaşılamadı.`);setChecked([])}catch{flash('Sunucuya ulaşılamadı')}finally{setBulkBusy(false)}}
 async function logout(){await fetch('/api/logout',{method:'POST'}).catch(()=>{});setLogged(false);setFrames({});setSelected(null);setChecked([])}
 if(!logged)return <main className="login"><form onSubmit={login}><img className="login-logo" src="/labora-icon.png" alt="Labora"/><h1>Labora</h1><p>Öğretmen kontrol paneli</p><label>Kullanıcı adı<input value={username} onChange={e=>setUsername(e.target.value)} autoComplete="username" required/></label><label>Şifre<input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" required/></label><button className="primary">Giriş yap</button><p className="error" role="alert">{error}</p></form></main>;
 return <div className="app"><aside className="sidebar"><div className="brand"><img className="brand-logo" src="/labora-icon.png" alt="Labora"/><span><b>LABORA</b></span></div><button className={view==='lab'?'nav-active':'nav-item'} onClick={()=>setView('lab')}>▣ &nbsp; Laboratuvar</button><button className={view==='devices'?'nav-active':'nav-item'} onClick={()=>setView('devices')}>🔐 &nbsp; Cihaz Yönetimi</button><button className={view==='files'?'nav-active':'nav-item'} onClick={()=>setView('files')}>📁 &nbsp; Dosya Yönetimi</button><button className={view==='broadcast'?'nav-active':'nav-item'} onClick={()=>setView('broadcast')}>📡 &nbsp; Ekran Yayını</button><button className={view==='classtools'?'nav-active':'nav-item'} onClick={()=>setView('classtools')}>🧰 &nbsp; Sınıf Araçları</button>{lessonSt.enabled&&<button className={view==='lessons'?'nav-active':'nav-item'} onClick={()=>setView('lessons')}>📒 &nbsp; Geçmiş Dersler</button>}{lessonSt.enabled&&<button className={view==='settings'?'nav-active':'nav-item'} onClick={()=>setView('settings')}>⚙ &nbsp; Ayarlar</button>}<div className="side-foot">Yerel test ortamı<br/><small>24 bilgisayarlık görünüm</small></div></aside>
 <div className="content"><header className="top"><div><div className="eyebrow">ÖĞRETMEN KONTROL PANELİ</div><h1>{view==='settings'?'Ayarlar':view==='lessons'?'Geçmiş Dersler':view==='classtools'?'Sınıf Araçları':view==='broadcast'?'Ekran Yayını':view==='files'?'Dosya Yönetimi':view==='devices'?'Cihaz Yönetimi':'Laboratuvar Genel Bakış'}</h1></div><BroadcastPill/><UsbToaster/>{lessonSt.enabled&&<Cleanup flash={flash}/>}<button className="outline" onClick={logout}>Çıkış yap</button></header>
 {view==='settings'&&lessonSt.enabled?<Settings flash={flash}/>:view==='lessons'&&lessonSt.enabled?<LessonHistory flash={flash}/>:view==='classtools'?<ClassTools flash={flash} devices={devices} preselected={selectedIds}/>:view==='broadcast'?<BroadcastPanel flash={flash} devices={devices} preselected={selectedIds}/>:view==='files'?<FileManagement flash={flash} devices={devices} preselected={selectedIds}/>:view==='devices'?<DeviceManagement flash={flash}/>:<main className="main"><div className="stats"><div className="stat"><span>Toplam bilgisayar</span><strong>{LAB_COUNT}</strong><small>Planlanan laboratuvar kapasitesi</small></div><div className="stat"><span>Çevrimiçi</span><strong className="green">{connected}</strong><small>Gerçek bağlantı</small></div><div className="stat"><span>Çevrimdışı</span><strong>{LAB_COUNT-connected}</strong><small>Bağlı olmayan yuvalar</small></div></div>
 <div className="section-head"><div><h2>Bilgisayar ekranları</h2><p>Bağlı cihazın ekranını büyütmek için görüntüsüne tıklayın.</p></div><div className="filters"><button className={filter==='all'?'active':''} onClick={()=>setFilter('all')}>Tümü</button><button className={filter==='online'?'active':''} onClick={()=>setFilter('online')}>Bağlı</button><button className={filter==='offline'?'active':''} onClick={()=>setFilter('offline')}>Çevrimdışı</button></div></div>
 <div className="bulk-toolbar"><span><b>{selectedIds.length}</b> bilgisayar seçildi</span><div className="bulk-actions"><button className="outline" disabled={!connected} onClick={()=>setChecked(onlineIds)}>Tüm bağlıları seç</button><button className="outline" disabled={!checked.length} onClick={()=>setChecked([])}>Seçimi temizle</button><button className="bulk-send" disabled={!selectedIds.length||bulkBusy} onClick={sendBulk}>{bulkBusy?'Gönderiliyor…':'✉ Seçilenlere mesaj gönder'}</button></div></div>
 {lessonSt.enabled&&<LessonBar lesson={lessonSt.lesson} devices={devices} selectedIds={selectedIds} flash={flash}/>}
 

<div className="bulk-toolbar">
  <span>
    <b>Ekran Kontrolü</b>
    {' — '}
    {selectedIds.length} bilgisayar seçildi
  </span>

  <div className="bulk-actions">
    <button
      className="outline"
      disabled={!selectedIds.length}
      onClick={() => screenControl('lock')}
    >
      🔒 Kilitle
    </button>

    <button
      className="outline"
      disabled={!selectedIds.length}
      onClick={() => screenControl('blackout')}
    >
      ◼ Karart
    </button>

    <button
      className="outline"
      disabled={!selectedIds.length}
      onClick={() => screenControl('unlock')}
    >
      🔓 Kilidi Aç
    </button>
  </div>
</div>




<div className="bulk-toolbar">
  <span>
    <b>Güç Yönetimi</b>
    {' — '}
    {selectedIds.length} bilgisayar seçildi
  </span>

  <div className="bulk-actions">
    <button
      className="outline"
      disabled={!selectedIds.length}
      onClick={()=>powerControl('shutdown')}
    >
      ⏻ Seçilenleri Kapat
    </button>

    <button
      className="outline"
      disabled={!selectedIds.length}
      onClick={()=>powerControl('restart')}
    >
      ↻ Seçilenleri Yeniden Başlat
    </button>

    <button className="outline" disabled={!selectedIds.length}
      onClick={()=>powerControl('cancel')}>
      ⛔ Seçilenlerde İptal Et
    </button>

    <button
      className="outline"
      disabled={!connected}
      onClick={()=>powerControl('shutdown',null,true)}
    >
      ⏻ Tüm Bağlıları Kapat
    </button>

    <button className="outline" disabled={!connected}
      onClick={()=>powerControl('cancel',null,true)}>
      ⛔ Tümünde İptal Et
    </button>
  </div>
</div>

<section className="grid">{visible.map(({name,device:d})=>

<article
  key={name}
  className={`${d?.online?'device online':'device offline'} ${d?.online&&activeDeviceId===d.id?'device-selected':''}`}
  

onClick={(e)=>{
  if (!d?.online) return;
  if (e.target.closest('button, input, label')) return;

  if (e.ctrlKey || e.metaKey) {
    // Ctrl + tıklama: toplu seçime ekle/çıkar
    toggle(d.id);
  } else {
    // Normal tıklama: tekli seçim
    setActiveDeviceId(prev =>
      prev === d.id ? null : d.id
    );
  }
}}

  style={{cursor:d?.online?'pointer':'default'}}
>

<button className="screen" disabled={!d?.online} onClick={()=>setSelected(d)} aria-label={`${name} ekranını büyüt`}>{d?.online&&frames[d.id]?<img src={frames[d.id]} alt={`${name} ekranı`}/>:<div className="placeholder"><span>▣</span><small>{d?.online?'Görüntü bekleniyor':'Bağlantı yok'}</small></div>}</button><div className="device-bottom"><div className="device-title"><strong>{name}</strong>
{activeDeviceId===d?.id && d?.online && (
  <span style={{
    color:'#2563eb',
    fontSize:'11px',
    fontWeight:700
  }}>
    ● Tekli seçildi
  </span>
)}

<span className={d?.online?'status online-status':'status'}><i/>{d?.online?'Bağlı':'Çevrimdışı'}</span></div>{d&&lessonSt.enabled&&<StudentTag lesson={lessonSt.lesson} deviceId={d.id} online={!!d.online} flash={flash}/>}<label className="device-select"><input type="checkbox" disabled={!d?.online} checked={!!d?.online&&selectedIds.includes(d.id)} onChange={()=>d?.online&&toggle(d.id)}/><span>
  {selectedIds.includes(d?.id)
    ? '✓ Toplu seçildi'
    : 'Toplu işlem için seç'}
</span>

</label>


<div className="device-controls" style={{
  display:'flex',
  gap:'5px',
  marginTop:'8px',
  marginBottom:'8px'
}}>
  <button
    className="outline"
    style={{flex:1,padding:'8px 3px',fontSize:'12px'}}
    disabled={!d?.online}
    onClick={()=>screenControl('lock',d.id)}
  >
    🔒 Kilitle
  </button>
  <button
    className="outline"
    style={{flex:1,padding:'8px 3px',fontSize:'12px'}}
    disabled={!d?.online}
    onClick={()=>screenControl('blackout',d.id)}
  >
    ◼ Karart
  </button>
  <button
    className="outline"
    style={{flex:1,padding:'8px 3px',fontSize:'12px'}}
    disabled={!d?.online}
    onClick={()=>screenControl('unlock',d.id)}
  >
    🔓 Aç
  </button>
</div>

<div style={{display:'flex',gap:'5px',marginTop:'8px',marginBottom:'8px'}}>
  <button
    className="outline"
    style={{flex:1,padding:'8px 3px',fontSize:'12px'}}
    disabled={!d?.online}
    onClick={()=>powerControl('shutdown',d.id)}
  >
    ⏻ Kapat
  </button>

  <button
    className="outline"
    style={{flex:1,padding:'8px 3px',fontSize:'12px'}}
    disabled={!d?.online}
    onClick={()=>powerControl('restart',d.id)}
  >
    ↻ Yeniden Başlat
  </button>
  <button className="outline" style={{flex:1,padding:'8px 3px',fontSize:'12px'}}
    disabled={!d?.online} onClick={()=>powerControl('cancel',d.id)}>
    ⛔ İptal Et
  </button>
</div>

<button className="message" disabled={!d?.online} onClick={()=>send(d)}>✉ Mesaj gönder</button></div></article>)}</section>
 {visible.length===0&&<div className="empty">Bu filtreye uygun bilgisayar bulunamadı.</div>}
 {devices.some(d=>!slots.some(s=>s.device?.id===d.id))&&<p className="hint">Not: LAB-01–LAB-24 dışında adlandırılmış kayıtlı cihazlar bu 24 yuvalı görünümde gösterilmiyor.</p>}
 </main>}</div>{notice&&<div className="toast" role="status">{notice}</div>}
 {selected&&<div className="overlay" onClick={()=>setSelected(null)}><div className="modal" onClick={e=>e.stopPropagation()}><div className="modal-head"><h2>{selected.display_name} — Canlı ekran</h2><button className="outline" onClick={()=>setSelected(null)}>Kapat ✕</button></div>{frames[selected.id]?<img src={frames[selected.id]} alt={`${selected.display_name} büyük ekran`}/>:<div className="modal-wait">Görüntü bekleniyor</div>}</div></div>}</div>;
}
createRoot(document.getElementById('root')).render(<App/>);
