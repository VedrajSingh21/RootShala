import { initializeApp } from "firebase/app";
import { getDatabase, connectDatabaseEmulator } from "firebase/database";
import { getAuth, connectAuthEmulator } from "firebase/auth";

const cloud = import.meta.env.VITE_FIREBASE_MODE === "cloud";
const firebaseConfig = cloud ? {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL
} : {
  apiKey: "demo-key", authDomain: "demo-rootshala.firebaseapp.com",
  projectId: "demo-rootshala", appId: "demo-app",
  databaseURL: "http://127.0.0.1:9000?ns=demo-rootshala"
};
if (cloud && Object.values(firebaseConfig).some(value => !value)) throw new Error("Explicit Firebase client configuration required.");
const app = initializeApp(firebaseConfig);
const db = getDatabase(app);
const auth = getAuth(app);
if (!cloud) {
  connectDatabaseEmulator(db, "127.0.0.1", 9000);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
}
export { app, db, auth };
