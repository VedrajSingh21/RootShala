import 'dotenv/config';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import bcrypt from 'bcryptjs';

async function main() {
  if (process.env.ROOTSHALA_DEMO_EMULATOR !== '1' ||
      process.env.FIREBASE_DATABASE_EMULATOR_HOST !== '127.0.0.1:9000' ||
      process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099') throw new Error('Refusing to seed anything except the loopback demo emulators.');
  const password = process.env.ROOTSHALA_DEMO_PASSWORD;
  if (!password || password.length < 10 || Buffer.byteLength(password) > 72) throw new Error('Set your own local-only demo password (10–72 bytes).');
  const app = initializeApp({ projectId: 'demo-rootshala', databaseURL: 'http://127.0.0.1:9000?ns=demo-rootshala' });
  try {
    const hash = await bcrypt.hash(password, 10);
    const users = Object.fromEntries([
      ['DEMO-ADMIN','Super Admin'], ['DEMO-PRINCIPAL','Principal'], ['DEMO-TEACHER','Class Teacher'], ['DEMO-FINANCE','Accountant'], ['DEMO-RECEPTION','Receptionist']
    ].map(([id,role]) => [id,{id, name: id, role, password: hash, ...(role === 'Class Teacher' ? {class_id:'Class 1-A'} : {})}]));
    const student = (id:string, section:string) => ({id,name:'Synthetic '+id,rollNo:id,grade:'Class 1',section,parentName:'Synthetic Parent',parentPhone:'',parentEmail:'parent@example.invalid',feeStatus:'PENDING',documentsStatus:'PENDING'});
    const result = await getDatabase(app).ref().transaction(existing => existing == null ? {
      users, students: {'SYN-A': student('SYN-A','A'),'SYN-B':student('SYN-B','B')},
      settings:{school:{grades:{'Class 1':['A','B']}}}
    } : undefined);
    if (!result.committed) throw new Error('Emulator already contains records; refusing to overwrite.');
    console.log('Synthetic emulator demo seeded. Use DEMO-ADMIN, DEMO-PRINCIPAL, DEMO-TEACHER, DEMO-FINANCE or DEMO-RECEPTION and your local password.');
  } finally { await deleteApp(app); }
}
main().catch(e => { console.error(e.message); process.exitCode = 1; });
