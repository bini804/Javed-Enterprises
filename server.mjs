/** Dependency-free self-hostable Node 22.13+ server. SQLite + private filesystem image storage. */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHmac, randomBytes, timingSafeEqual, scryptSync } from 'node:crypto';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { handleRequest } from './backend.mjs';
const ROOT=dirname(fileURLToPath(import.meta.url)),DATA=resolve(process.env.DATA_DIR||join(ROOT,'data'));
const HOST=process.env.HOST||'127.0.0.1',PORT=Number(process.env.PORT||3000);
const PUBLIC_ORIGIN=process.env.PUBLIC_ORIGIN?new URL(process.env.PUBLIC_ORIGIN).origin:null;
const publicMode=![ '127.0.0.1','localhost','::1' ].includes(HOST)&&!process.env.LOCAL_PREVIEW;
if(publicMode&&process.env.RAILWAY_ENVIRONMENT_ID&&(process.env.RAILWAY_VOLUME_MOUNT_PATH!==DATA||!existsSync(DATA)))throw new Error('Persistent storage is required in Railway.');
if(publicMode&&(!PUBLIC_ORIGIN?.startsWith('https://')||!process.env.ADMIN_PASSWORD||!process.env.ADMIN_EMAIL))throw new Error('Public mode requires HTTPS PUBLIC_ORIGIN, ADMIN_EMAIL and ADMIN_PASSWORD. See README.');
let configuredEmail='';try{configuredEmail=JSON.parse(readFileSync(join(ROOT,'admin-config.json'),'utf8')).email||''}catch{}
const email=String(process.env.ADMIN_EMAIL||configuredEmail||'owner@javed.local').trim().toLowerCase();
const password=process.env.ADMIN_PASSWORD||randomBytes(16).toString('base64url');
if(password.length<(publicMode?16:12))throw new Error('ADMIN_PASSWORD is too short.');
const salt=randomBytes(16),passwordHash=scryptSync(password,salt,32),sessionKey=randomBytes(32);
mkdirSync(DATA,{recursive:true,mode:0o700});mkdirSync(join(DATA,'photos'),{recursive:true,mode:0o700});
const db=new DatabaseSync(join(DATA,'marketplace.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
db.exec(readFileSync(join(ROOT,'schema.sql'),'utf8').replaceAll('--> statement-breakpoint',''));
class Statement{
  constructor(sql,args=[]){this.sql=sql;this.args=args}
  bind(...args){return new Statement(this.sql,args)}
  first(){return Promise.resolve(db.prepare(this.sql).get(...this.args)||null)}
  all(){return Promise.resolve({results:db.prepare(this.sql).all(...this.args)})}
  runSync(){const r=db.prepare(this.sql).run(...this.args);return {meta:{changes:Number(r.changes)}}}
  run(){return Promise.resolve(this.runSync())}
}
const DB={prepare(sql){return new Statement(sql)},async batch(stmts){db.exec('BEGIN IMMEDIATE');try{const out=[];for(const s of stmts)out.push(s.runSync());db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
function objectPath(k){if(!/^[a-f0-9-]{36}\/[a-f0-9-]{36}$/i.test(k))throw new Error('Invalid object key');return join(DATA,'photos',k)}
const BUCKET={
  async put(k,body){const path=objectPath(k);await mkdir(dirname(path),{recursive:true,mode:0o700});await writeFile(path,new Uint8Array(body),{mode:0o600})},
  async get(k){try{return {body:await readFile(objectPath(k))}}catch(e){if(e.code==='ENOENT')return null;throw e}},
  async delete(k){await rm(objectPath(k),{force:true})}
};
const authCSS="*{box-sizing:border-box}body{margin:0;background:#f3f6f2;color:#162e26;font:16px/1.6 system-ui,sans-serif;min-height:100vh;display:grid;place-items:center;padding:16px}main{background:white;border:1px solid #dfe8e1;padding:30px;border-radius:13px;max-width:480px;width:100%;box-shadow:0 8px 30px #163d2510}h1{font:400 34px/1.15 Georgia,serif}a{color:#155349;font-weight:700;text-decoration:none}.button,button{display:block;background:#155349;color:white;border:0;border-radius:8px;padding:13px;text-align:center;margin:18px 0;width:100%;font:700 15px system-ui;cursor:pointer}.secondary{display:block;text-align:center;margin-top:16px}label{display:grid;gap:6px;margin:12px 0;font-weight:700}input{font:16px system-ui;border:1px solid #cbd8d0;border-radius:8px;padding:12px;width:100%}.error{background:#fff0e7;border-radius:8px;padding:10px;color:#9d3830}";
const pages={market:await readFile(join(ROOT,'market.html'),'utf8'),admin:(await readFile(join(ROOT,'admin.html'),'utf8')).replace('/signout-with-chatgpt?return_to=%2F','/admin/logout'),authCSS,localLogin:true};
const env={DB,BUCKET,ADMIN_EMAIL:email};
const tokenName='javed_admin_session';
const sign=payload=>createHmac('sha256',sessionKey).update(payload).digest('base64url');
const createSession=()=>{const payload=String(Date.now()+8*3600000)+'.'+randomBytes(18).toString('base64url');return payload+'.'+sign(payload)};
const secure=Boolean(PUBLIC_ORIGIN?.startsWith('https://'));
const cookie=(value,maxAge)=>tokenName+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(secure?'; Secure':'');
function authenticated(headers){const value=(headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(tokenName+'='))?.slice(tokenName.length+1);if(!value)return false;const parts=value.split('.');if(parts.length!==3||!/^\d+$/.test(parts[0])||Number(parts[0])<Date.now())return false;const expected=Buffer.from(sign(parts[0]+'.'+parts[1]));const actual=Buffer.from(parts[2]);return actual.length===expected.length&&timingSafeEqual(actual,expected);}
const attempts=new Map();
function loginPage(error=''){return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Admin sign in</title><style>'+authCSS+'</style><body><main><a href="/">Javed Enterprises</a><h1>Administrator sign in</h1><p>Access the private marketplace review dashboard.</p>'+(error?'<p class="error">'+error+'</p>':'')+'<form method="post" action="/admin/login"><label>Administrator email<input type="email" name="email" required autocomplete="username"></label><label>Password<input type="password" name="password" required autocomplete="current-password"></label><button>Sign in</button></form><a class="secondary" href="/">Return to public website</a></main></body></html>',{status:error?401:200,headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",'X-Content-Type-Options':'nosniff'}})}
async function login(request,ip){
  if(request.method==='GET')return loginPage();
  if(request.method!=='POST'||request.headers.get('origin')!==new URL(request.url).origin)return new Response('Forbidden',{status:403});
  const previous=attempts.get(ip),current=Date.now();for(const [key,value] of attempts)if(current-value.start>900000)attempts.delete(key);
  const bucket=previous&&current-previous.start<900000?previous:{start:current,count:0};if(bucket.count>=8)return new Response('Too many login attempts. Try again later.',{status:429});bucket.count++;attempts.set(ip,bucket);
  const rd=request.body.getReader();let size=0;const chunks=[];while(true){const {value,done}=await rd.read();if(done)break;size+=value.byteLength;if(size>4096){await rd.cancel();return new Response('Request too large',{status:413})}chunks.push(Buffer.from(value));}
  const fields=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));const entered=fields.get('password')||'',who=String(fields.get('email')||'').trim().toLowerCase();const test=scryptSync(entered.slice(0,512),salt,32);
  if(!timingSafeEqual(test,passwordHash)||who!==email)return loginPage('Incorrect email or password.');
  attempts.delete(ip);return new Response(null,{status:303,headers:{Location:'/admin','Set-Cookie':cookie(createSession(),28800),'Cache-Control':'no-store'}});
}
const server=http.createServer(async (incoming,outgoing)=>{
  try{
    const localOrigin='http://'+((incoming.headers.host||'').startsWith('localhost:')?'localhost':'127.0.0.1')+':'+PORT;
    // The development preview may proxy the browser's loopback origin onto another local port.
    // Trust only a same-origin browser request at an explicitly local origin; public mode always uses PUBLIC_ORIGIN.
    const browserOrigin=String(incoming.headers.origin||'');
    const localPreviewOrigin=!PUBLIC_ORIGIN&&incoming.headers['sec-fetch-site']==='same-origin'&&(/^http:\/\/(?:127\.0\.0\.1|localhost|terminal\.local)(?::\d{1,5})?$/.test(browserOrigin))?browserOrigin:null;
    const origin=PUBLIC_ORIGIN||localPreviewOrigin||localOrigin,url=new URL(incoming.url,origin);
    if(url.origin!==origin){outgoing.writeHead(400);outgoing.end('Invalid request target');return}
    const headers=new Headers();
    for(const [key,value] of Object.entries(incoming.headers)){if(key.startsWith('oai-authenticated-user-')||key==='cf-connecting-ip'||key==='host')continue;if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(', '):value)}
    const ip=incoming.socket.remoteAddress||'local';headers.set('cf-connecting-ip',ip);
    if(authenticated(headers)){headers.set('oai-authenticated-user-id','local-administrator');headers.set('oai-authenticated-user-email',email);}
    const init={method:incoming.method,headers};if(!['GET','HEAD'].includes(incoming.method)){init.body=Readable.toWeb(incoming);init.duplex='half'}
    const request=new Request(url,init);
    let response;
    if(url.pathname==='/health'&&request.method==='GET')response=new Response('ok',{headers:{'Cache-Control':'no-store'}});
    else if(url.pathname==='/admin/login')response=await login(request,ip);
    else if(url.pathname==='/admin/logout')response=new Response(null,{status:303,headers:{Location:'/','Set-Cookie':cookie('',0),'Cache-Control':'no-store'}});
    else response=await handleRequest(request,env,pages);
    outgoing.writeHead(response.status,Object.fromEntries(response.headers));if(response.body)Readable.fromWeb(response.body).pipe(outgoing);else outgoing.end();
  }catch(error){console.error('Server request error:',error?.name||'Error');if(!outgoing.headersSent)outgoing.writeHead(500,{'Content-Type':'text/plain','Cache-Control':'no-store'});outgoing.end('Request failed.');}
});
server.requestTimeout=30000;server.headersTimeout=15000;server.maxHeadersCount=80;
server.listen(PORT,HOST,()=>{console.log('Javed Enterprises running at '+(PUBLIC_ORIGIN||'http://127.0.0.1:'+PORT));console.log('Admin dashboard: /admin');if(!publicMode&&!process.env.ADMIN_PASSWORD)console.log('Temporary admin password (new on each restart): '+password);console.log('Database: '+join(DATA,'marketplace.sqlite'));if(process.platform==='win32'&&process.env.OPEN_BROWSER==='1')spawn('cmd.exe',['/c','start','','http://127.0.0.1:'+PORT],{detached:true,stdio:'ignore'}).unref();});
