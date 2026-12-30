// Shared Cloudflare/Node marketplace request handler. Personal records are never selected in public routes.
const TYPES = ['House','Residential Plot','Apartment','Commercial'];
const PURPOSES = ['sale','rent','buy-wanted','rent-wanted'];
const INTERESTS = ['Buying a property','Renting a property','Selling a property','Investment inquiry','Other'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE_HEADERS = {'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self' https://wa.me; frame-ancestors 'none'";
const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...BASE_HEADERS,'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
const html = (value,status=200)=>new Response(value,{status,headers:{...BASE_HEADERS,'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':CSP}});
const bad=(message,status=400)=>json({error:message},status);
const safeHTML=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const now=()=>new Date().toISOString();
const normalizeEmail=value=>String(value||'').trim().toLowerCase();
const admin = (request,env) => {
  // Hosted dispatch validates and supplies the signed-in ChatGPT identity.
  const allowed=normalizeEmail(env.ADMIN_EMAIL);
  const id=request.headers.get('oai-authenticated-user-id');
  const email=normalizeEmail(request.headers.get('oai-authenticated-user-email'));
  return Boolean(allowed && id && email && email===allowed);
};
const field=(form,name,max,required=true)=>{
  const value=String(form.get(name)||'').trim();
  if((required&&!value)||value.length>max)throw new Error('Please enter a valid '+name.replaceAll('_',' ')+'.');
  return value;
};
function contact(form){
  const name=field(form,'name',100), raw=field(form,'phone',30);
  const phone=raw.replace(/[\s()-]/g,'');
  if(!/^\+?\d{10,15}$/.test(phone))throw new Error('Enter a valid phone number (10–15 digits).');
  const email=normalizeEmail(field(form,'email',150,false));
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('Enter a valid email address.');
  if(form.get('consent')!=='yes')throw new Error('Please confirm that Javed Enterprises may contact you.');
  return {name,phone,email:email||null};
}
function publicText(value){
  // Keep contact details out of public fields. Review still required to catch other private details.
  if(/[^\s@]+@[^\s@]+\.[^\s@]+/.test(value)||/(?:\+?\d[\s().-]*){10,15}/.test(value))throw new Error('Please put phone numbers and email addresses only in the private contact fields.');
  return value;
}
const integer=(value,min,max,label)=>{const n=Number(value);if(!Number.isInteger(n)||n<min||n>max)throw new Error('Enter a valid '+label+'.');return n};
async function readForm(request,max){
  const length=Number(request.headers.get('content-length')||'0');
  if(length>max)throw new Error('Upload is too large.');
  // Cloudflare/Node enforce a body bound; do not parse unbounded chunked submissions.
  const reader=request.body?.getReader(); if(!reader)throw new Error('No submission received.');
  const chunks=[];let total=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>max){await reader.cancel();throw new Error('Upload is too large.');}chunks.push(value);}}
  finally{reader.releaseLock();}
  const body=new Uint8Array(total);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}
  return await new Response(body,{headers:{'Content-Type':request.headers.get('content-type')||''}}).formData();
}
async function photoMime(file){
  const b=new Uint8Array(await file.slice(0,16).arrayBuffer());
  if(b.length>=12&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff)return 'image/jpeg';
  if(b.length>=12&&[137,80,78,71,13,10,26,10].every((n,i)=>b[i]===n))return 'image/png';
  if(b.length>=12&&String.fromCharCode(...b.slice(0,4))==='RIFF'&&String.fromCharCode(...b.slice(8,12))==='WEBP')return 'image/webp';
  return null;
}
async function permitted(request,env,kind){
  const ip=request.headers.get('cf-connecting-ip')||'local';
  const hour=Math.floor(Date.now()/3600000), base=kind+':'+hour+':'+ip;
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(base))),x=>x.toString(16).padStart(2,'0')).join('');
  // Expire old rotating buckets; store no raw IP.
  await env.DB.prepare('DELETE FROM submit_limits WHERE expires_at < ?').bind(Date.now()).run();
  const result=await env.DB.prepare('INSERT INTO submit_limits (bucket,attempts,expires_at) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind(hash,(hour+1)*3600000).first();
  return result.attempts <= (kind==='listing'?5:12);
}
async function listingForm(request,env){
  if(!await permitted(request,env,'listing'))return bad('Too many submissions. Please try again later.',429);
  const f=await readForm(request,12*1024*1024);
  if(String(f.get('website')||'').trim())return bad('Invalid submission.');
  const person=contact(f);
  const purpose=field(f,'purpose',20),type=field(f,'type',30);
  if(!PURPOSES.includes(purpose)||!TYPES.includes(type))return bad('Please select a valid listing type.');
  const title=publicText(field(f,'title',90));
  const city=publicText(field(f,'city',60)), location=publicText(field(f,'location',110));
  const price=integer(field(f,'price',16),1,100000000000,'price');
  const area=publicText(field(f,'area',45));
  const beds=f.get('beds')?integer(f.get('beds'),0,50,'bedrooms'):null;
  const baths=f.get('baths')?integer(f.get('baths'),0,50,'bathrooms'):null;
  const description=publicText(field(f,'description',2000));
  const files=f.getAll('photos').filter(x=>typeof x!=='string'&&x.size>0);
  const wanted=purpose.endsWith('-wanted');
  if(files.length>5||(!wanted&&files.length===0))return bad('Please attach 1–5 property photos for a sale or rental listing.');
  if(files.length&&f.get('property_photos')!=='yes')return bad('Confirm that the photos show this property and you have permission to use them.');
  const verified=[];let total=0;
  for(const file of files){total+=file.size;if(file.size>3*1024*1024||total>10*1024*1024)return bad('Photos must be under 3 MB each and 10 MB total.');
    const mime=await photoMime(file);if(!mime||file.type!==mime)return bad('Only valid JPEG, PNG and WebP images are accepted.');verified.push({file,mime});}
  const id=crypto.randomUUID(), uploaded=[];
  try{
    const records=[];
    for(let i=0;i<verified.length;i++){
      const {file,mime}=verified[i], pid=crypto.randomUUID(), key=id+'/'+pid;
      await env.BUCKET.put(key,await file.arrayBuffer(),{httpMetadata:{contentType:mime}});
      uploaded.push(key);records.push(env.DB.prepare('INSERT INTO photos (id,listing_id,object_key,mime,position,size) VALUES (?,?,?,?,?,?)').bind(pid,id,key,mime,i,file.size));
    }
    await env.DB.batch([env.DB.prepare('INSERT INTO listings (id,purpose,type,title,city,location,price,area,beds,baths,description,name,phone,email,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,purpose,type,title,city,location,price,area,beds,baths,description,person.name,person.phone,person.email,'pending',now()),...records]);
  }catch(error){for(const key of uploaded){try{await env.BUCKET.delete(key)}catch{}}throw error;}
  return json({ok:true,id,status:'pending'},201);
}
async function inquiryForm(request,env){
  if(!await permitted(request,env,'inquiry'))return bad('Too many inquiries. Please try again later.',429);
  const f=await readForm(request,32*1024);
  if(String(f.get('website')||'').trim())return bad('Invalid submission.');
  const person=contact(f), interest=field(f,'interest',50),message=field(f,'message',2000);
  if(!INTERESTS.includes(interest))return bad('Select an inquiry type.');
  let listingId=field(f,'listing_id',40,false)||null;
  if(listingId&&(!UUID.test(listingId)||!await env.DB.prepare("SELECT id FROM listings WHERE id=? AND status='approved'").bind(listingId).first()))return bad('This listing is not available.');
  const id=crypto.randomUUID();
  await env.DB.prepare('INSERT INTO inquiries (id,listing_id,name,phone,email,interest,message,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)').bind(id,listingId,person.name,person.phone,person.email,interest,message,'new',now()).run();
  return json({ok:true,id},201);
}
async function publicListings(env){
  const result=await env.DB.prepare("SELECT id,purpose,type,title,city,location,price,area,beds,baths,description,created_at FROM listings WHERE status='approved' ORDER BY created_at DESC").all();
  const photos=await env.DB.prepare("SELECT p.id,p.listing_id FROM photos p INNER JOIN listings l ON l.id=p.listing_id WHERE l.status='approved' ORDER BY p.position").all();
  const map=new Map();for(const p of photos.results){const a=map.get(p.listing_id)||[];a.push('/api/photos/'+p.id);map.set(p.listing_id,a);}
  return json({listings:result.results.map(l=>({...l,photos:map.get(l.id)||[]}))});
}
async function image(request,env,id){
  if(!UUID.test(id))return bad('Not found.',404);
  const row=await env.DB.prepare('SELECT p.object_key,p.mime,l.status FROM photos p JOIN listings l ON l.id=p.listing_id WHERE p.id=?').bind(id).first();
  if(!row||(row.status!=='approved'&&!admin(request,env)))return bad('Not found.',404);
  const object=await env.BUCKET.get(row.object_key);if(!object)return bad('Not found.',404);
  return new Response(object.body,{headers:{...BASE_HEADERS,'Content-Type':row.mime,'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'"}});
}
async function adminRecord(env){
  const [listings,photos,inquiries]=await Promise.all([
    env.DB.prepare('SELECT * FROM listings ORDER BY created_at DESC').all(),
    env.DB.prepare('SELECT id,listing_id,mime,position FROM photos ORDER BY position').all(),
    env.DB.prepare('SELECT i.*,l.title AS listing_title FROM inquiries i LEFT JOIN listings l ON i.listing_id=l.id ORDER BY i.created_at DESC').all()]);
  const map=new Map();for(const p of photos.results){const a=map.get(p.listing_id)||[];a.push('/api/photos/'+p.id);map.set(p.listing_id,a);}
  return json({listings:listings.results.map(l=>({...l,photos:map.get(l.id)||[]})),inquiries:inquiries.results});
}
async function handleAdminAction(request,env,id,kind){
  if(!UUID.test(id))return bad('Not found.',404);
  const f=await readForm(request,16*1024),action=field(f,'action',20);
  if(kind==='inquiry'){
    if(!['new','contacted','closed'].includes(action))return bad('Invalid status.');
    const r=await env.DB.prepare('UPDATE inquiries SET status=? WHERE id=?').bind(action,id).run();
    return r.meta.changes?json({ok:true}):bad('Not found.',404);
  }
  if(!['approved','rejected','archived','pending'].includes(action))return bad('Invalid status.');
  const record=await env.DB.prepare('SELECT status,purpose FROM listings WHERE id=?').bind(id).first();if(!record)return bad('Not found.',404);
  if(action==='approved'){
    if(record.status!=='pending')return bad('Only pending listings can be approved. Return the listing to pending first.');
    if(f.get('reviewed')!=='yes')return bad('Confirm that you reviewed the property and every photo first.');
    if(!record.purpose.endsWith('-wanted')&&!await env.DB.prepare('SELECT id FROM photos WHERE listing_id=? LIMIT 1').bind(id).first())return bad('Sale/rental listings must have a property photo.');
  }
  const reason=action==='rejected'?field(f,'reason',300):null;
  await env.DB.prepare('UPDATE listings SET status=?,rejection_reason=?,reviewed_at=? WHERE id=?').bind(action,reason,now(),id).run();
  return json({ok:true});
}
export async function handleRequest(request,env,pages){
  const {pathname,origin}=new URL(request.url),method=request.method;
  if(pathname==='/'&&method==='GET')return html(pages.market);
  if(pathname==='/admin'&&method==='GET'){
    if(admin(request,env))return html(pages.admin);
    const signed=!!request.headers.get('oai-authenticated-user-id');
    const login=pages.localLogin?'/admin/login':'/signin-with-chatgpt?return_to=%2Fadmin';
    return html('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Admin | Javed Enterprises</title><style>'+pages.authCSS+'</style><body><main><a href="/">Javed Enterprises</a><h1>Private admin access</h1><p>'+(!env.ADMIN_EMAIL?'Admin has not been configured yet.':signed?'Your signed-in account is not authorized for this dashboard.':'Sign in using the administrator account to review listings and customer inquiries.')+'</p>'+(!signed&&env.ADMIN_EMAIL?'<a class="button" href="'+safeHTML(login)+'">Sign in as administrator</a>':'')+'<a class="secondary" href="/">Return to website</a></main></body></html>',signed||!env.ADMIN_EMAIL?403:401);
  }
  if(!pathname.startsWith('/api/'))return new Response('Not found',{status:404,headers:BASE_HEADERS});
  if(pathname.startsWith('/api/admin')&&!admin(request,env))return bad('Administrator access required.',403);
  if(method==='POST'){
    const requestOrigin=request.headers.get('origin');
    if(requestOrigin!==origin)return bad('Cross-origin requests are not permitted.',403);
  }
  try{
    if(pathname==='/api/listings'&&method==='GET')return await publicListings(env);
    if(pathname==='/api/listings'&&method==='POST')return await listingForm(request,env);
    if(pathname==='/api/inquiries'&&method==='POST')return await inquiryForm(request,env);
    if(pathname.startsWith('/api/photos/')&&method==='GET')return await image(request,env,pathname.slice(12));
    if(pathname==='/api/admin/records'&&method==='GET')return await adminRecord(env);
    const mod=pathname.match(/^\/api\/admin\/(listing|inquiry)\/([a-f0-9-]+)$/i);
    if(mod&&method==='POST')return await handleAdminAction(request,env,mod[2],mod[1]);
    return bad('Not found.',404);
  }catch(error){
    // Expected form validation errors are safe; database internals are not sent to visitors.
    if(error instanceof Error&&/^(Please|Enter|Select|Upload|No submission|Invalid|Only|Confirm)/.test(error.message))return bad(error.message);
    console.error('Marketplace operation failed:',error?.name||'Error');
    return bad('The request could not be completed. Please try again.',500);
  }
}
