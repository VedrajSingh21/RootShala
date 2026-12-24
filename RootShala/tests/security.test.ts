import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertSucceeds, assertFails, RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { ref, get, set, update } from 'firebase/database';
import bcrypt from 'bcryptjs';

let env: RulesTestEnvironment;
const now = Date.now();
const user = (id:string,role:string,extra={}) => ({id,name:id,role,password:'server-only-hash',...extra});
const session = (staffId:string,role:string, createdAt=now) => ({staffId,role,createdAt});
const roles = {admin:'Super Admin', principal:'Principal', teacher:'Class Teacher', finance:'Accountant', reception:'Receptionist', pupil:'Student', unassigned:'Class Teacher'};
const student=(id:string,section:string)=>({id,name:id,grade:'Class 1',section,feeStatus:'PENDING',documentsStatus:'PENDING',parentPhone:'',parentEmail:'parent@example.invalid'});
const attendance=(id:string,studentId:string,section:string)=>({id,studentId,studentName:studentId,date:'2026-01-01',gradeClass:'Class 1-'+section,status:'PRESENT'});
const context=(id:keyof typeof roles, token=id+'-session') => env.authenticatedContext(id,{role:roles[id],sessionId:token}).database();
before(async () => {
  env=await initializeTestEnvironment({projectId:'demo-rootshala',database:{host:'127.0.0.1',port:9000,rules:await readFile('database.rules.json','utf8')}});
  await env.withSecurityRulesDisabled(async c => {
    const hash=await bcrypt.hash('temporary-test-credential',4);
    const users=Object.fromEntries(Object.entries(roles).map(([id,role])=>[id,user(id,role,{password:hash,...(id==='teacher'?{class_id:'Class 1-A'}:{})})]));
    const sessions=Object.fromEntries(Object.entries(roles).map(([id,role])=>[id+'-session',session(id,role)]));
    sessions['expired']=session('admin','Super Admin',now-7200000);
    await set(ref(c.database()),{users,sessions,students:{a:student('a','A'),b:student('b','B')},attendance:{a:attendance('a','a','A'),b:attendance('b','b','B')},fees:{f:{id:'f',amount:100}},documents:{fee:{id:'fee',type:'FEE_RECEIPT'},admission:{id:'admission',type:'ADMISSION_FORM'}},teachers:{t:{id:'t'}},settings:{school:{grades:{'Class 1':['A','B']}}},timetable:{x:{id:'x'}},tasks:{x:{id:'x'}},ai_logs:{x:{id:'x'}}});
  });
});
after(async()=>{await env.cleanup();});
test('anonymous and unknown role cannot read or write; users and sessions never directly readable',async()=>{
  const anonymous=env.unauthenticatedContext().database();
  await assertFails(get(ref(anonymous,'students')));
  await assertFails(set(ref(anonymous,'students/a'),student('a','A')));
  for(const id of ['admin','teacher'] as const){
    await assertFails(get(ref(context(id),'users/'+id)));
    await assertFails(update(ref(context(id),'users/'+id),{role:'Super Admin'}));
    await assertFails(get(ref(context(id),'sessions')));
  }
  await assertFails(get(ref(context('admin','expired'),'students')));
  await assertFails(get(ref(env.authenticatedContext('teacher',{role:'Super Admin',sessionId:'teacher-session'}).database(),'students')));
});
test('class teacher reads only assigned homeroom and cannot change financial status or class',async()=>{
  const db=context('teacher');
  await assertFails(get(ref(db,'students')));
  await assertSucceeds(get(ref(db,'students/a')));
  await assertFails(get(ref(db,'students/b')));
  await assertSucceeds(update(ref(db,'students/a'),{name:'Synthetic updated'}));
  await assertFails(update(ref(db,'students/a'),{section:'B'}));
  await assertFails(update(ref(db,'students/a'),{feeStatus:'PAID'}));
  await assertFails(update(ref(db,'students/b'),{section:'A'}));
  await assertFails(get(ref(context('unassigned'),'students/a')));
  await assertFails(get(ref(db,'fees')));
});
test('attendance requires matching student and homeroom; no cross-class spoofing',async()=>{
  const db=context('teacher');
  await assertSucceeds(get(ref(db,'attendance/a')));
  await assertFails(get(ref(db,'attendance/b')));
  await assertFails(get(ref(db,'attendance')));
  await assertSucceeds(set(ref(db,'attendance/new'),attendance('new','a','A')));
  await assertFails(set(ref(db,'attendance/spoof'),attendance('spoof','b','A')));
  await assertFails(set(ref(db,'attendance/swap'),attendance('swap','b','B')));
  await assertFails(update(ref(db,'attendance/b'),{gradeClass:'Class 1-A',studentId:'a'}));
});
test('finance and reception maintain only their own data types',async()=>{
  const f=context('finance'), r=context('reception');
  await assertSucceeds(get(ref(f,'fees')));
  await assertSucceeds(update(ref(f,'fees/f'),{amount:200}));
  await assertFails(get(ref(r,'fees')));
  await assertFails(get(ref(f,'students')));
  await assertFails(get(ref(f,'documents')));
  await assertSucceeds(get(ref(f,'documents/fee')));
  await assertFails(get(ref(f,'documents/admission')));
  await assertSucceeds(set(ref(r,'documents/new-admission'),{id:'new-admission',type:'ADMISSION_FORM'}));
  await assertFails(update(ref(r,'documents/fee'),{type:'ADMISSION_FORM'}));
  await assertFails(update(ref(r,'documents/new-admission'),{type:'FEE_RECEIPT'}));
});
test('management rights and immutable log entries; pupil access denied',async()=>{
  const a=context('admin'),p=context('principal'), pupil=context('pupil');
  await assertSucceeds(get(ref(a,'students')));
  await assertSucceeds(get(ref(p,'fees')));
  await assertFails(update(ref(p,'fees/f'),{amount:0}));
  await assertSucceeds(update(ref(p,'timetable/x'),{subject:'Synthetic'}));
  await assertFails(update(ref(context('teacher'),'timetable/x'),{subject:'Other'}));
  await assertFails(get(ref(pupil,'timetable')));
  await assertFails(get(ref(pupil,'tasks')));
  await assertFails(update(ref(a,'ai_logs/x'),{id:'fake'}));
  await assertSucceeds(set(ref(a,'ai_logs/new'),{id:'new'}));
});
test('revocation, forced reset and deleted users immediately deny existing rule session',async()=>{
  await env.withSecurityRulesDisabled(async c => {await update(ref(c.database(),'users/teacher'),{mustResetPassword:true});});
  await assertFails(get(ref(context('teacher'),'students/a')));
  await env.withSecurityRulesDisabled(async c => {await update(ref(c.database(),'users/teacher'),{mustResetPassword:false});await set(ref(c.database(),'sessions/teacher-session'),null);});
  await assertFails(get(ref(context('teacher'),'students/a')));
});
