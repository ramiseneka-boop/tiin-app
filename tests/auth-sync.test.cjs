const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto').webcrypto;
const path = require('node:path');
const source = name => fs.readFileSync(path.join(__dirname, '..', 'src', name), 'utf8');
class Storage {
  constructor() { this.values = new Map(); }
  get length() { return this.values.size; }
  key(i) { return [...this.values.keys()][i]; }
  getItem(k) { return this.values.get(k) ?? null; }
  setItem(k,v) { this.values.set(k, String(v)); }
  removeItem(k) { this.values.delete(k); }
}
function context(storage = new Storage()) {
  const elements = new Map(['app','modal','modalOverlay'].map(k => [k, { style: {}, classList: { add(){}, remove(){} }, innerHTML:'' }]));
  const ctx = vm.createContext({ console, crypto, Storage: class extends Storage {}, localStorage: storage, URL, URLSearchParams, TextEncoder, Uint8Array, AbortSignal, navigator: { onLine:true },
    location: { origin:'https://tiin-app.vercel.app', pathname:'/', search:'' }, history: { replaceState(){} },
    setTimeout: () => 1, clearTimeout(){}, setInterval(){}, requestAnimationFrame(){}, alert(message) { ctx.lastAlert = message; },
    document: { hidden:false, addEventListener(){}, querySelector(){ return null; }, querySelectorAll(){ return []; }, getElementById(id) { return elements.get(id); }, head: { appendChild(){} } },
    addEventListener(){}, render(){}, closeModal(){}, fetch: global.fetch });
  ctx.window = ctx;
  return ctx;
}
function syncContext() {
  const ctx = context();
  ctx.localStorage = new ctx.Storage();
  const remote = new Map();
  const calls = [];
  const user = { id:'user-1', email:'test@example.invalid' };
  let locked = false;
  let hook = null;
  class Query {
    constructor(table) { this.table=table; this.filters=[]; this.mode='select'; this.fields='*'; }
    select(fields) { this.fields=fields; return this; }
    eq(k,v) { this.filters.push([k,v]); return this; }
    order() { return this; }
    limit() { return this; }
    maybeSingle() { this.single=true; return this; }
    upsert(row) { this.mode='upsert'; this.row=row; return this; }
    update(row) { this.mode='update'; this.row=row; return this; }
    insert(row) { this.mode='insert'; this.row=row; return this; }
    then(resolve,reject) { return this.execute().then(resolve,reject); }
    async execute() {
      assert.equal(locked,false,'Supabase API invoked inside auth callback');
      calls.push(this);
      if (this.table==='profiles') return {data:[],error:null};
      let found = [...remote.values()].filter(row => this.filters.every(([k,v]) => row[k]===v));
      if (this.mode==='select') return { data: this.single ? found[0] || null : found, error:null };
      if (hook) { const run=hook; hook=null; await run(); }
      found = [...remote.values()].filter(row => this.filters.every(([k,v]) => row[k]===v));
      if (this.mode==='update') { found.forEach(row => remote.set(row.document_key,{...row,...this.row})); return {data:found,error:null}; }
      if (this.mode==='insert' && remote.has(this.row.document_key)) return {data:null,error:{code:'23505'}};
      remote.set(this.row.document_key,this.row); return {data:[this.row],error:null};
    }
  }
  let listener;
  const client = { from(table){return new Query(table);}, auth: {
    async getSession(){ assert.equal(locked,false); return {data:{session:{user}},error:null}; },
    onAuthStateChange(fn){listener=fn;return {};}, startAutoRefresh(){}, async signOut(){return {error:null};}
  }};
  ctx.supabase={ createClient(url,key,options){ctx.options=options;return client;} };
  ctx.TIINAuthHandoff = {callback(){return {};},pending(){return null;},async resume(){return {};} };
  const instrumented=source('tiin-sync.js').replace('window.TIINCloud = {', 'window.__test = { state, getClient, boot, flush, uploadDocuments, pullCloudDocuments, queueDocument, collectLocalDocuments, mergeWithBaseline, markMigrated, baseline, setBaseline, reconcileSession }; window.TIINCloud = {');
  vm.runInContext(instrumented,ctx);
  return {ctx, client, remote, calls, user, setHook(fn){hook=fn;}, fire(){locked=true;listener('SIGNED_IN',{user});locked=false;} };
}
test('PKCE relay hands code to original PWA, not Safari session; survives PWA restart',async()=>{
  const challenges=new Map();
  async function fetchRelay(url,options){const b=JSON.parse(options.body); let row=challenges.get(b.id);
    if(b.action==='create'){row={hash:b.claimHash,expiresAt:new Date(Date.now()+600000).toISOString()};challenges.set(b.id,row);}
    if(b.action==='complete') row.code=b.code;
    if(b.action==='ack')challenges.delete(b.id);
    return {ok:true,async json(){return b.action==='create'?{expiresAt:row.expiresAt}:b.action==='claim'?{code:row.code}:{ready:true};}};
  }
  const pwa=context(); pwa.fetch=fetchRelay;
  vm.runInContext(source('tiin-auth-handoff.js'),pwa);
  const redirect=await pwa.TIINAuthHandoff.prepare();
  pwa.localStorage.setItem('verifier','original-device');
  const safari=context();safari.fetch=fetchRelay;safari.location.search=new URL(redirect).search+'&code=one-use-code';
  vm.runInContext(source('tiin-auth-handoff.js'),safari);
  const callback=await safari.TIINAuthHandoff.handleCallback(()=>{throw new Error('Safari must not exchange tokens');});
  assert.equal(callback.external,true);
  assert.equal(safari.localStorage.length,0);
  const restarted=context(pwa.localStorage);restarted.fetch=fetchRelay;
  vm.runInContext(source('tiin-auth-handoff.js'),restarted);
  const result=await restarted.TIINAuthHandoff.resume({auth:{async exchangeCodeForSession(code){assert.equal(code,'one-use-code');assert.equal(restarted.localStorage.getItem('verifier'),'original-device');return {data:{session:{user:{id:'u'}}},error:null};}}});
  assert.ok(result.session);
  assert.equal(restarted.TIINAuthHandoff.pending(),null);
});
test('same browser callback exchanges directly',async()=>{
  const ctx=context();ctx.fetch=async()=>({ok:true,json:async()=>({expiresAt:new Date(Date.now()+600000).toISOString()})});
  vm.runInContext(source('tiin-auth-handoff.js'),ctx);
  const redirect=await ctx.TIINAuthHandoff.prepare();ctx.location.search=new URL(redirect).search+'&code=direct-code';
  const result=await ctx.TIINAuthHandoff.handleCallback(async()=>({auth:{exchangeCodeForSession:async()=>({data:{session:{user:{id:'u'}}},error:null})}}));
  assert.equal(result.external,false);assert.equal(ctx.TIINAuthHandoff.pending(),null);
});
test('desktop email callback without relay ID exchanges only with the initiating browser verifier',async()=>{
  const ctx=context();ctx.location.search='?code=desktop-email-code';ctx.localStorage.setItem('verifier','this-browser');
  vm.runInContext(source('tiin-auth-handoff.js'),ctx);
  let exchanged=false;
  const result=await ctx.TIINAuthHandoff.handleCallback(async()=>({auth:{async exchangeCodeForSession(code){
    assert.equal(code,'desktop-email-code');assert.equal(ctx.localStorage.getItem('verifier'),'this-browser');exchanged=true;
    return {data:{session:{user:{id:'u'}}},error:null};
  }}}));
  assert.equal(result.external,false);assert.equal(exchanged,true);
});
test('offline relay errors retain pending login',async()=>{
  const ctx=context();ctx.fetch=async()=>({ok:true,json:async()=>({expiresAt:new Date(Date.now()+600000).toISOString()})});vm.runInContext(source('tiin-auth-handoff.js'),ctx);
  await ctx.TIINAuthHandoff.prepare();ctx.fetch=async()=>{throw new Error('offline');};
  await assert.rejects(ctx.TIINAuthHandoff.resume({}),/offline/);assert.ok(ctx.TIINAuthHandoff.pending());
});
test('Safari never exchanges a cloned PWA verifier',async()=>{
  const pwa=context();pwa.navigator.standalone=true;pwa.fetch=async()=>({ok:true,json:async()=>({expiresAt:new Date(Date.now()+600000).toISOString()})});
  vm.runInContext(source('tiin-auth-handoff.js'),pwa);const redirect=await pwa.TIINAuthHandoff.prepare();
  const safari=context(pwa.localStorage);safari.fetch=pwa.fetch;safari.location.search=new URL(redirect).search+'&code=valid-pkce-code';
  vm.runInContext(source('tiin-auth-handoff.js'),safari);const result=await safari.TIINAuthHandoff.handleCallback(()=>{throw new Error('Do not consume a code in Safari');});assert.equal(result.external,true);assert.ok(pwa.TIINAuthHandoff.pending());
});
test('expired challenge is cleared without touching finance data',async()=>{
  const ctx=context();ctx.localStorage.setItem('tiin_auth_pending_pkce_v1','{"id":"expired","expiresAt":1}');ctx.localStorage.setItem('txns_2026_9','[{"id":1}]');vm.runInContext(source('tiin-auth-handoff.js'),ctx);const result=await ctx.TIINAuthHandoff.resume({});assert.equal(result.expired,true);assert.equal(ctx.localStorage.getItem('txns_2026_9'),'[{"id":1}]');
});
test('auth uses persisted localStorage PKCE session',async()=>{
  const {ctx}=syncContext();await ctx.__test.getClient();assert.equal(ctx.options.auth.persistSession,true);assert.equal(ctx.options.auth.autoRefreshToken,true);assert.equal(ctx.options.auth.flowType,'pkce');assert.equal(ctx.options.auth.storage,ctx.localStorage);
});
test('email login never creates an account and works in desktop browser if the relay is down',async()=>{
  const {ctx,client}=syncContext();ctx.document.getElementById=(()=>{const previous=ctx.document.getElementById;return id=>id==='tiinAuthEmail'?{value:'existing@example.invalid'}:previous(id);})();
  ctx.TIINAuthHandoff.prepare=async()=>{throw new Error('relay offline');};
  client.auth.signInWithOtp=async args=>{ctx.emailRequest=args;return {error:null};};
  await ctx.TIINCloud.sendMagicLink();
  assert.equal(ctx.emailRequest.email,'existing@example.invalid');
  assert.equal(ctx.emailRequest.options.shouldCreateUser,false);
  assert.equal(ctx.emailRequest.options.emailRedirectTo,'https://tiin-app.vercel.app/');
  assert.match(ctx.document.getElementById('modal').innerHTML,/Ссылка отправлена/);
});
test('installed PWA does not send an email link without its handoff',async()=>{
  const {ctx,client}=syncContext();ctx.navigator.standalone=true;
  ctx.document.getElementById=(()=>{const previous=ctx.document.getElementById;return id=>id==='tiinAuthEmail'?{value:'existing@example.invalid'}:previous(id);})();
  ctx.TIINAuthHandoff.prepare=async()=>{throw new Error('relay offline');};
  client.auth.signInWithOtp=async()=>{throw new Error('must not send unusable email link');};
  await ctx.TIINCloud.sendMagicLink();
  assert.match(ctx.document.getElementById('modal').innerHTML,/relay offline/);
});
test('settings reflect current cloud session and the sync button calls the live action',()=>{
  const body=fs.readFileSync(path.join(__dirname,'..','src','tiin-settings.js'),'utf8');
  const start=body.indexOf('  function settings() {'),end=body.indexOf('  window.renderSettings=settings;',start);
  assert.ok(start>0 && end>start);
  const host={innerHTML:''};
  const scope={
    window:{TIINCloud:{getState:()=>({user:{email:'existing@example.invalid'},status:'offline',lastSync:null})}},
    document:{getElementById:()=>host},prefs:()=>({mode:'full',notifications:{}}),
    tr:ru=>ru,escape:value=>String(value),FAQ:()=>'',translateTree:()=>{}
  };
  vm.runInNewContext(body.slice(start,end)+'\nsettings();',scope);
  assert.match(host.innerHTML,/existing@example\.invalid/);
  assert.match(host.innerHTML,/облако недоступно/);
  assert.match(host.innerHTML,/TIINCloud\?\.syncOrLogin\?\.\(\)/);
  assert.doesNotMatch(host.innerHTML,/forceSync/);
});
test('auth callback does not call Supabase under the auth lock',async()=>{const s=syncContext();await s.ctx.__test.boot();s.fire();});
test('empty cloud never removes local financial records',async()=>{
  const {ctx,user}=syncContext();const value='[{"id":1,"amount":123,"type":"income"}]';ctx.localStorage.setItem('txns_2026_9',value);ctx.__test.state.user=user;
  await ctx.TIINCloud.syncNow();assert.equal(ctx.localStorage.getItem('txns_2026_9'),value);assert.match(ctx.document.getElementById('modal').innerHTML,/Найдены локальные/);
});
test('download does not queue itself or overwrite unsent edits',async()=>{
  const {ctx,user,remote}=syncContext();ctx.__test.state.user=user;ctx.__test.markMigrated();remote.set('txns_2026_9',{user_id:user.id,document_key:'txns_2026_9',payload:{value:'[{"id":1}]'},version:1});
  await ctx.__test.pullCloudDocuments();assert.equal(ctx.localStorage.getItem('tiin_sync_queue_v1'),null);
  ctx.localStorage.setItem('txns_2026_9','[{"id":1},{"id":2}]');ctx.__test.queueDocument('txns_2026_9');await ctx.__test.pullCloudDocuments();assert.equal(JSON.parse(ctx.localStorage.getItem('txns_2026_9')).length,2);
});
test('untracked local edits survive a cloud download and are backed up for reconciliation',async()=>{
  const {ctx,user,remote}=syncContext();ctx.__test.state.user=user;ctx.__test.markMigrated();
  remote.set('txns_2026_9',{user_id:user.id,document_key:'txns_2026_9',payload:{value:'[{"id":1,"amount":100}]'},version:2});
  ctx.localStorage.setItem('txns_2026_9','[{"id":1,"amount":120}]');
  await ctx.__test.pullCloudDocuments();
  assert.equal(ctx.localStorage.getItem('txns_2026_9'),'[{"id":1,"amount":120}]');
  assert.ok(ctx.localStorage.getItem('tiin_local_recovery_backup_v1'));
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].key,'txns_2026_9');
  assert.equal(remote.get('txns_2026_9').payload.value,'[{"id":1,"amount":100}]');
});
test('manual sync stays pending when it finds a local edit outside the queue',async()=>{
  const {ctx,user,remote}=syncContext();ctx.__test.state.user=user;ctx.__test.markMigrated();
  ctx.localStorage.setItem('txns_2026_9','[{"id":1,"amount":120}]');
  remote.set('txns_2026_9',{user_id:user.id,document_key:'txns_2026_9',payload:{value:'[{"id":1,"amount":100}]'},version:2});
  await ctx.TIINCloud.syncNow();
  assert.equal(ctx.TIINCloud.getState().status,'pending');
  assert.equal(ctx.localStorage.getItem('tiin_last_sync'),null);
  assert.equal(ctx.localStorage.getItem('txns_2026_9'),'[{"id":1,"amount":120}]');
});
test('migrated phone queues a local-only month after a cloud restore and uploads it',async()=>{
  const {ctx,user,remote}=syncContext();const key='txns_2026_12',value='[{"id":"local-only","amount":56000}]';
  ctx.localStorage.setItem(key,value);ctx.__test.state.user=user;ctx.__test.markMigrated();ctx.__test.setBaseline(key,value);
  assert.equal(ctx.localStorage.getItem('tiin_sync_queue_v1'),null);
  await ctx.__test.reconcileSession(await ctx.__test.getClient());
  assert.equal(ctx.localStorage.getItem(key),value);
  assert.equal(remote.has(key),false);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,value);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_local_recovery_backup_v1')).docs.find(doc=>doc.key===key).value,value);
  await ctx.__test.flush();
  assert.equal(remote.get(key).payload.value,value);
  assert.equal(ctx.localStorage.getItem(key),value);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1')).length,0);
});
test('missing remote month cannot be queued if a local recovery copy cannot be saved',async()=>{
  const {ctx,user,remote}=syncContext();const key='txns_2026_12',value='[{"id":"safe"}]';
  ctx.localStorage.setItem(key,value);ctx.__test.state.user=user;ctx.__test.markMigrated();
  const original=ctx.localStorage.setItem.bind(ctx.localStorage);
  ctx.localStorage.setItem=(name,data)=>{if(name==='tiin_local_recovery_backup_v1')throw new Error('quota');original(name,data);};
  await assert.rejects(ctx.__test.pullCloudDocuments(),/локальную копию/);
  assert.equal(ctx.localStorage.getItem(key),value);
  assert.equal(ctx.localStorage.getItem('tiin_sync_queue_v1'),null);
  assert.equal(remote.size,0);
});
test('an edit during local-only document upload remains queued and reaches the cloud later',async()=>{
  const s=syncContext(),{ctx,user,remote}=s,key='txns_2026_12';
  const first='[{"id":1}]',later='[{"id":1},{"id":2}]';
  ctx.localStorage.setItem(key,first);ctx.__test.state.user=user;ctx.__test.markMigrated();
  await ctx.__test.pullCloudDocuments();
  s.setHook(()=>{ctx.localStorage.setItem(key,later);ctx.__test.queueDocument(key);});
  await ctx.__test.flush();
  assert.equal(remote.get(key).payload.value,first);
  assert.equal(ctx.localStorage.getItem(key),later);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,later);
  await ctx.__test.flush();
  assert.equal(remote.get(key).payload.value,later);
  assert.equal(ctx.localStorage.getItem(key),later);
});
test('an absent cloud row preserves local data; an explicit deletion uses a tombstone',async()=>{
  const s=syncContext(),{ctx,user,remote}=s,key='txns_2026_12',value='[{"id":"saved"}]';
  ctx.localStorage.setItem(key,value);ctx.__test.state.user=user;ctx.__test.markMigrated();
  await ctx.__test.pullCloudDocuments();
  assert.equal(ctx.localStorage.getItem(key),value);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,value);
  await ctx.__test.flush();
  assert.equal(remote.get(key).payload.deleted,undefined);
  ctx.localStorage.removeItem(key);ctx.__test.queueDocument(key);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,null);
  await ctx.__test.flush();
  assert.equal(remote.get(key).payload.deleted,true);
  assert.equal(remote.get(key).payload.value,null);
  assert.equal(ctx.localStorage.getItem(key),null);
  const second=syncContext();second.ctx.__test.state.user=second.user;
  second.ctx.localStorage.setItem(key,value);second.ctx.__test.setBaseline(key,value);
  second.remote.set(key,remote.get(key));
  await second.ctx.__test.pullCloudDocuments();
  assert.equal(second.ctx.localStorage.getItem(key),null);
  assert.ok(second.ctx.localStorage.getItem('tiin_local_recovery_backup_v1'));
  assert.equal(second.ctx.localStorage.getItem('tiin_sync_queue_v1'),null);
});
test('a real local remove is queued as deletion, while a cloud-applied tombstone is not',async()=>{
  const {ctx,user,remote}=syncContext(),key='txns_2026_12',value='[{"id":1}]';
  await ctx.__test.boot();ctx.__test.state.user=user;ctx.__test.markMigrated();
  ctx.localStorage.setItem(key,value);ctx.__test.setBaseline(key,value);
  remote.set(key,{user_id:user.id,document_key:key,payload:{value},version:1});
  ctx.localStorage.removeItem(key);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,null);
  await ctx.__test.flush();
  assert.equal(remote.get(key).payload.deleted,true);
  await ctx.__test.pullCloudDocuments();
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1')).length,0);
});
test('a cloud tombstone cannot erase an untracked local edit or a conflicting remote edit',async()=>{
  const s=syncContext(),{ctx,user,remote}=s,key='txns_2026_12',old='[{"id":1}]',newer='[{"id":1},{"id":2}]';
  ctx.__test.state.user=user;ctx.__test.markMigrated();ctx.__test.setBaseline(key,old);
  ctx.localStorage.setItem(key,newer);
  remote.set(key,{user_id:user.id,document_key:key,payload:{value:null,deleted:true},version:2});
  await ctx.__test.pullCloudDocuments();
  assert.equal(ctx.localStorage.getItem(key),newer);
  assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,newer);
  const other=syncContext();other.ctx.__test.state.user=other.user;other.ctx.__test.markMigrated();
  other.ctx.__test.setBaseline(key,old);other.ctx.localStorage.removeItem(key);other.ctx.__test.queueDocument(key);
  other.remote.set(key,{user_id:other.user.id,document_key:key,payload:{value:newer},version:2});
  await other.ctx.__test.flush();
  assert.equal(other.remote.get(key).payload.value,newer);
  assert.equal(JSON.parse(other.ctx.localStorage.getItem('tiin_sync_queue_v1'))[0].value,null);
});
test('cloud download aborts before changing finance data if recovery backup fails',async()=>{
  const {ctx,user,remote}=syncContext();ctx.__test.state.user=user;
  ctx.localStorage.setItem('txns_2026_9','[{"id":1,"amount":120}]');
  remote.set('txns_2026_9',{user_id:user.id,document_key:'txns_2026_9',payload:{value:'[{"id":1,"amount":100}]'},version:2});
  const original=ctx.localStorage.setItem.bind(ctx.localStorage);
  ctx.localStorage.setItem=(key,value)=>{if(key==='tiin_local_recovery_backup_v1')throw new Error('quota');original(key,value);};
  await assert.rejects(ctx.__test.pullCloudDocuments(),/локальную копию/);
  assert.equal(ctx.localStorage.getItem('txns_2026_9'),'[{"id":1,"amount":120}]');
});
test('two-device additions, edits and deletes merge using a baseline',()=>{
  const {ctx}=syncContext();const merge=(local,remote,old)=>JSON.parse(ctx.__test.mergeWithBaseline(JSON.stringify(local),JSON.stringify(remote),JSON.stringify(old)));
  assert.deepEqual(merge([{id:1,v:2},{id:3}], [{id:1,v:1},{id:2}], [{id:1,v:1}]),[{id:1,v:2},{id:2},{id:3}]);
  assert.deepEqual(merge([], [{id:1},{id:2}], [{id:1}]),[{id:2}]);
});
test('in-flight local edit remains queued after upload finishes',async()=>{
  const s=syncContext(),{ctx,user}=s;ctx.__test.state.user=user;ctx.__test.markMigrated();ctx.localStorage.setItem('txns_2026_9','[{"id":1}]');ctx.__test.queueDocument('txns_2026_9');
  s.setHook(()=>{ctx.localStorage.setItem('txns_2026_9','[{"id":1},{"id":2}]');ctx.__test.queueDocument('txns_2026_9');});await ctx.__test.flush();assert.equal(JSON.parse(ctx.localStorage.getItem('tiin_sync_queue_v1')).length,1);assert.equal(JSON.parse(ctx.localStorage.getItem('txns_2026_9')).length,2);
});
test('migration backup required, upload verified and old records preserved',async()=>{
  const {ctx,user,remote}=syncContext();ctx.__test.state.user=user;ctx.localStorage.setItem('txns_2026_8','[{"id":1}]');remote.set('txns_2026_8',{user_id:user.id,document_key:'txns_2026_8',payload:{value:'[{"id":2}]'},version:1});await ctx.TIINCloud.confirmMigration();
  assert.ok(ctx.localStorage.getItem('tiin_local_recovery_backup_v1'));assert.equal(JSON.parse(ctx.localStorage.getItem('txns_2026_8')).length,2);assert.equal(ctx.localStorage.getItem('tiin_cloud_migration_confirmed_v1:'+user.id),'1');assert.equal(ctx.lastAlert,undefined);
});
test('migration stops if recovery snapshot cannot be saved',async()=>{
  const {ctx,user,remote}=syncContext();ctx.__test.state.user=user;ctx.localStorage.setItem('txns_2026_8','[{"id":1}]');const original=ctx.localStorage.setItem.bind(ctx.localStorage);ctx.localStorage.setItem=(key,value)=>{if(key==='tiin_local_recovery_backup_v1')throw new Error('quota');original(key,value);};await ctx.TIINCloud.confirmMigration();assert.equal(remote.size,0);assert.match(ctx.lastAlert,/резервную копию/);assert.equal(ctx.localStorage.getItem('txns_2026_8'),'[{"id":1}]');
});
test('migration status is scoped to account, not shared with another user',async()=>{const {ctx}=syncContext();ctx.__test.state.user={id:'other'};ctx.localStorage.setItem('tiin_cloud_migration_confirmed_v1:user-1','1');ctx.localStorage.setItem('txns_2026_9','[{"id":1}]');ctx.__test.queueDocument('txns_2026_9');await ctx.__test.flush();assert.equal(ctx.localStorage.getItem('tiin_sync_queue_v1')!==null,true);});
test('balance carryover anchors are included in cloud documents',()=>{const {ctx}=syncContext();ctx.localStorage.setItem('tiin_balance_anchor_v2_all','{"year":2026,"month":8}');assert.equal(ctx.__test.collectLocalDocuments()[0].key,'tiin_balance_anchor_v2_all');});
