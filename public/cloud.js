// Detective Academy: Firebase backend (Google sign-in + Firestore).
// Config comes from Firebase Hosting's /__/firebase/init.json, so nothing to paste.
const V = "13.5.1";
const BASE = `https://www.gstatic.com/firebasejs/${V}/`;
function ready(api) { self.DA_BACKEND = api; dispatchEvent(new Event("da-backend")); }
try {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(BASE + "firebase-app.js"), import(BASE + "firebase-auth.js"), import(BASE + "firebase-firestore.js")
  ]);
  let cfg = self.FIREBASE_CONFIG;
  if (!cfg) { const r = await fetch("/__/firebase/init.json"); if (!r.ok) throw new Error("Firebase settings not found. Open the app from its web.app address."); cfg = await r.json(); }
  const app = initializeApp(cfg);
  const auth = A.getAuth(app);
  let db;
  try { db = F.initializeFirestore(app, { localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch (e) { db = F.getFirestore(app); }
  const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, addDoc, onSnapshot, serverTimestamp, writeBatch } = F;
  const email = () => (auth.currentUser.email || "").toLowerCase();
  const uid = () => auth.currentUser.uid;
  let famId = null, unwatch = null;
  const kidsCol = () => collection(db, "families", famId, "kids");
  const kidOut = (s) => ({ id: s.id, ...s.data() });
  // Invite gate. config/app { inviteOnly: false } opens the app to everyone (GA). Missing doc = invite-only.
  async function isInvited(em) {
    em = (em || "").trim().toLowerCase();
    if (!em) return false;
    try { const c = await getDoc(doc(db, "config", "app")); if (c.exists() && c.data().inviteOnly === false) return true; } catch (e) {}
    try { const a = await getDoc(doc(db, "allowlist", em)); return a.exists() && a.data().invited === true; } catch (e) { return false; }
  }

  ready({
    onAuth(cb) { A.onAuthStateChanged(auth, (u) => cb(u ? { uid: u.uid, email: u.email } : null)); },
    checkInvite: isInvited,
    async signIn(hint) {
      const p = new A.GoogleAuthProvider(); p.setCustomParameters(hint ? { prompt: "select_account", login_hint: hint } : { prompt: "select_account" });
      try { await A.signInWithPopup(auth, p); }
      catch (e) { if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) await A.signInWithRedirect(auth, p); else throw e; }
    },
    async signOut() { if (unwatch) unwatch(); unwatch = null; famId = null; await A.signOut(auth); },
    async loadFamily() {
      const u = await getDoc(doc(db, "users", uid())).catch(() => null);
      if (!(await isInvited(email()))) return { status: u && u.exists() ? "revoked" : "notInvited", email: email() };
      if (!u || !u.exists() || !u.data().familyId) return { status: "noFamily" };
      famId = u.data().familyId;
      const f = await getDoc(doc(db, "families", famId));
      if (!f.exists()) return { status: "noFamily" };
      const ks = await getDocs(kidsCol());
      const kids = ks.docs.map(kidOut).sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      return { status: "ok", family: { id: famId, ...f.data() }, kids };
    },
    async createFamily(consent) {
      famId = uid();
      const b = writeBatch(db);
      b.set(doc(db, "families", famId), { members: { [uid()]: "owner" }, owner: uid(), pin: null, consent: { ...consent, email: email() }, created: serverTimestamp() });
      b.set(doc(db, "users", uid()), { familyId: famId, email: email(), created: serverTimestamp() });
      await b.commit();
    },
    async addKid(k) {
      const data = { name: k.name, grade: k.grade, avatar: k.avatar, track: k.track, state: k.state, createdAt: new Date().toISOString(), updatedAt: serverTimestamp() };
      const ref = await addDoc(kidsCol(), data);
      return { id: ref.id, ...data };
    },
    async getKid(id) { const s = await getDoc(doc(db, "families", famId, "kids", id)); return s.exists() ? kidOut(s) : null; },
    watchKid(id, cb) {
      if (unwatch) unwatch();
      unwatch = onSnapshot(doc(db, "families", famId, "kids", id), (s) => { if (s.exists() && !s.metadata.hasPendingWrites) cb(kidOut(s)); }, () => {});
    },
    async saveKid(id, paths) { await updateDoc(doc(db, "families", famId, "kids", id), { ...paths, updatedAt: serverTimestamp() }); },
    async setPin(pin) { await updateDoc(doc(db, "families", famId), { pin: pin || null }); },
    // Not invited: remove the sign-in that Google just created (new person), or only sign out (existing family).
    async reject(deleteAccount) {
      if (unwatch) unwatch(); unwatch = null; famId = null;
      if (deleteAccount) { try { await A.deleteUser(auth.currentUser); return; } catch (e) {} }
      await A.signOut(auth);
    },
    async deleteKid(id) { await deleteDoc(doc(db, "families", famId, "kids", id)); },
    async exportAll() {
      const f = await getDoc(doc(db, "families", famId)), ks = await getDocs(kidsCol());
      const fam = f.data(); delete fam.pin;
      return { account: { email: email() }, family: fam, children: ks.docs.map(kidOut) };
    },
    async deleteFamily() {
      if (unwatch) unwatch(); unwatch = null;
      const ks = await getDocs(kidsCol());
      for (const k of ks.docs) await deleteDoc(k.ref);
      await deleteDoc(doc(db, "families", famId));
      await deleteDoc(doc(db, "users", uid()));
      famId = null;
      try { await A.deleteUser(auth.currentUser); } catch (e) { await A.signOut(auth); }
    }
  });
} catch (e) {
  ready({ error: "Couldn't start: " + (e && e.message ? e.message : e) });
}
