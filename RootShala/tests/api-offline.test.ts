import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Server } from 'node:http';

// Deliberately no database, no external service credentials, no dotenv file.
process.env.DOTENV_CONFIG_PATH = '/nonexistent-rootshala-test-env';
for (const key of [
  'ROOTSHALA_DEMO_EMULATOR','FIREBASE_DATABASE_URL','FIREBASE_SERVICE_ACCOUNT_BASE64','FIREBASE_SERVICE_ACCOUNT_KEY',
  'FIREBASE_DATABASE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST','ROOTSHALA_ENABLE_EXTERNAL_AI',
  'GEMINI_API_KEY','GEMINI_API_KEY_2','OCR_SPACE_API_KEY','TTS_API_KEY'
]) delete process.env[key];

let server: Server, base:string;
before(async()=>{
  const {default:app} = await import('../api/index.ts');
  await new Promise<void>(resolve=>{server=app.listen(0,'127.0.0.1',resolve)});
  const address=server.address();
  if(!address || typeof address==='string') throw new Error('No local server address');
  base='http://127.0.0.1:'+address.port;
});
after(async()=>{if(server) await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));});
test('health is available but providers disabled; login cannot reach a database',async()=>{
  const health=await fetch(base+'/api/health');
  assert.equal(health.status,200);
  assert.equal((await health.json()).geminiEnabled,false);
  const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({staffId:'DEMO-ADMIN',password:'synthetic'})});
  assert.equal(login.status,503);
});
test('public staff lookup never returns user data',async()=>{
  const r=await fetch(base+'/api/auth/lookup/DEMO-ADMIN');
  assert.equal(r.status,404); assert.deepEqual(await r.json(),{found:false});
});
test('all protected API endpoints fail closed before unavailable backend or provider',async()=>{
  for (const [method,path] of [
    ['GET','/api/users'],['GET','/api/scoped/students'],['POST','/api/auth/register'],
    ['POST','/api/auth/reset-password'],['POST','/api/auth/logout'],['POST','/api/profile/name'],
    ['POST','/api/ai/command'],['POST','/api/documents/extract'],['POST','/api/timetable/generate'],
    ['POST','/api/ai/predict-risk'],['POST','/api/ai/lesson-plan'],['POST','/api/ai/briefing'],['POST','/api/tts']
  ]) {
    const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body:JSON.stringify({role:'Super Admin'})}:{})});
    assert.equal(response.status,401,path);
  }
});
