// Detective Academy: Firebase backend (Google sign-in for grown-ups, paired kid devices, Firestore).
// Firebase settings come from Firebase Hosting's /__/firebase/init.json, so nothing to paste.
// Optional App Check site key comes from config.js (window.DA_APPCHECK_KEY).
const V = "13.5.1";
const BASE = `https://www.gstatic.com/firebasejs/${V}/`;
const SHARED = (() => { try { return localStorage.getItem("da-shared") === "1"; } catch (e) { return false; } })();
function ready(api) { self.DA_BACKEND = api; dispatchEvent(new Event("da-backend")); }
try {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(BASE + "firebase-app.js"), import(BASE + "firebase-auth.js"), import(BASE + "firebase-firestore.js")
  ]);
  let cfg = self.FIREBASE_CONFIG;
  if (!cfg) { const r = await fetch("/__/firebase/init.json"); if (!r.ok) throw new Error("Firebase settings not found. Open the app from its web.app address."); cfg = await r.json(); }
  const app = initializeApp(cfg);
  if (self.DA_APPCHECK_KEY) {
    const AC = await import(BASE + "firebase-app-check.js");
    const k = String(self.DA_APPCHECK_KEY);
    const provider = k.startsWith("v3:") ? new AC.ReCaptchaV3Provider(k.slice(3)) : new AC.ReCaptchaEnterpriseProvider(k);
    AC.initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
  }
  // Shared computer: nothing is kept after the tab closes. Otherwise stay signed in and keep an offline copy.
  const auth = A.initializeAuth(app, {
    persistence: SHARED ? A.browserSessionPersistence : [A.indexedDBLocalPersistence, A.browserLocalPersistence],
    popupRedirectResolver: A.browserPopupRedirectResolver
  });
  let db;
  try { db = F.initializeFirestore(app, { localCache: SHARED ? F.memoryLocalCache() : F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }) }); }
  catch (e) { db = F.getFirestore(app); }
  const { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, onSnapshot, serverTimestamp, writeBatch, deleteField } = F;
  const me = () => auth.currentUser;
  const email = () => ((me() && me().email) || "").toLowerCase();
  const uid = () => me().uid;
  let famId = null, role = null, unwatch = [];
  const stopWatch = () => { unwatch.forEach((u) => u()); unwatch = []; };
  const kidRef = (id) => doc(db, "families", famId, "kids", id);
  const parRef = (id) => doc(db, "families", famId, "kids", id, "parent", "main");
  const kidOut = (s) => ({ id: s.id, ...s.data() });
  async function kidWithParent(s) {
    const k = kidOut(s);
    const p = await getDoc(parRef(s.id)).catch(() => null);
    k.parent = p && p.exists() ? p.data() : null;
    return k;
  }
  // Invite gate. config/app { inviteOnly: false } opens the app to everyone (GA). Missing doc = invite-only.
  async function isInvited(em) {
    em = (em || "").trim().toLowerCase();
    if (!em) return false;
    try { const c = await getDoc(doc(db, "config", "app")); if (c.exists() && c.data().inviteOnly === false) return true; } catch (e) {}
    try { const a = await getDoc(doc(db, "allowlist", em)); return a.exists() && a.data().invited === true; } catch (e) { return false; }
  }
  const CODE = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const newCode = () => { const b = new Uint32Array(8); crypto.getRandomValues(b); return [...b].map((n) => CODE[n % CODE.length]).join(""); };

  ready({
    shared: SHARED,
    setShared(on) { try { on ? localStorage.setItem("da-shared", "1") : localStorage.removeItem("da-shared"); } catch (e) {} },
    onAuth(cb) { A.onAuthStateChanged(auth, (u) => cb(u ? { uid: u.uid, email: u.email, anon: u.isAnonymous } : null)); },
    checkInvite: isInvited,
    async signIn(hint) {
      const p = new A.GoogleAuthProvider(); p.setCustomParameters(hint ? { prompt: "select_account", login_hint: hint } : { prompt: "select_account" });
      try { await A.signInWithPopup(auth, p); }
      catch (e) { if (e && (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment")) await A.signInWithRedirect(auth, p); else throw e; }
    },
    // Sign out AND wipe this device's offline copy, then the page reloads.
    async signOut() {
      stopWatch(); famId = null; role = null;
      if (me() && me().isAnonymous) { // a kid device leaving: drop its pairing and its anonymous sign-in
        try { await deleteDoc(doc(db, "devices", uid())); } catch (e) {}
        try { await A.deleteUser(me()); } catch (e) {}
      }
      try { await A.signOut(auth); } catch (e) {}
      try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch (e) {}
      try { localStorage.removeItem("da-last-kid"); localStorage.removeItem("da-shared"); } catch (e) {}
      location.reload();
    },
    // ---- kid devices ----
    async startPairing() {
      if (!me()) await A.signInAnonymously(auth);
      for (let i = 0; i < 5; i++) {
        const code = newCode();
        try { await setDoc(doc(db, "pairRequests", code), { uid: uid(), createdAt: serverTimestamp() }); return code; } catch (e) { if (i === 4) throw e; }
      }
    },
    watchPairing(cb) { stopWatch(); unwatch.push(onSnapshot(doc(db, "devices", uid()), (s) => { if (s.exists()) cb(s.data()); }, () => {})); },
    async loadFamily() {
      if (me().isAnonymous) {
        const d = await getDoc(doc(db, "devices", uid())).catch(() => null);
        if (!d || !d.exists()) return { status: "unpaired" };
        famId = d.data().fid; role = "kid";
        const kids = [];
        for (const id of d.data().kids || []) { const s = await getDoc(kidRef(id)).catch(() => null); if (s && s.exists()) kids.push(await kidWithParent(s)); }
        if (!kids.length) return { status: "unpaired" };
        return { status: "ok", role, family: { id: famId, pin: null, deviceName: d.data().name || "" }, kids: kids.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || ""))) };
      }
      const u = await getDoc(doc(db, "users", uid())).catch(() => null);
      if (!(await isInvited(email()))) return { status: u && u.exists() ? "revoked" : "notInvited", email: email() };
      if (!u || !u.exists() || !u.data().familyId) return { status: "noFamily" };
      famId = u.data().familyId; role = "parent";
      const f = await getDoc(doc(db, "families", famId));
      if (!f.exists()) return { status: "noFamily" };
      if (!f.data().ownerEmail && f.data().owner === uid()) await updateDoc(doc(db, "families", famId), { ownerEmail: email() }).catch(() => {});
      const ks = await getDocs(collection(db, "families", famId, "kids"));
      const kids = [];
      for (const s of ks.docs) kids.push(await kidWithParent(s));
      kids.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      return { status: "ok", role, family: { id: famId, ...f.data() }, kids };
    },
    async createFamily(consent) {
      famId = uid();
      const b = writeBatch(db);
      b.set(doc(db, "families", famId), { members: { [uid()]: "owner" }, owner: uid(), ownerEmail: email(), pin: null, devices: {}, consent: { ...consent, email: email() }, created: serverTimestamp() });
      b.set(doc(db, "users", uid()), { familyId: famId, email: email(), created: serverTimestamp() });
      await b.commit();
    },
    async addKid(k) {
      const ref = doc(collection(db, "families", famId, "kids"));
      const data = { name: k.name, grade: k.grade, avatar: k.avatar, track: k.track, state: k.state, createdAt: new Date().toISOString(), updatedAt: serverTimestamp() };
      const b = writeBatch(db);
      b.set(ref, data);
      b.set(doc(db, "families", famId, "kids", ref.id, "parent", "main"), k.parent);
      await b.commit();
      return { id: ref.id, ...data, parent: k.parent };
    },
    async getKid(id) { const s = await getDoc(kidRef(id)); return s.exists() ? kidWithParent(s) : null; },
    watchKid(id, cb) {
      stopWatch();
      let kid = null, par;
      const emit = () => { if (kid && par !== undefined) cb({ ...kid, parent: par }); };
      unwatch.push(onSnapshot(kidRef(id), (s) => { if (s.exists() && !s.metadata.hasPendingWrites) { kid = kidOut(s); emit(); } }, () => {}));
      unwatch.push(onSnapshot(parRef(id), (s) => { if (!s.metadata.hasPendingWrites) { par = s.exists() ? s.data() : null; emit(); } }, () => {}));
      if (role === "kid") unwatch.push(onSnapshot(doc(db, "devices", uid()), (s) => { if (!s.exists()) location.reload(); }, () => {}));
    },
    async saveKid(id, paths) { await updateDoc(kidRef(id), { ...paths, updatedAt: serverTimestamp() }); },
    async saveParent(id, data, paths) {
      if (role !== "parent") return;
      if (data) await setDoc(parRef(id), data); else await updateDoc(parRef(id), paths);
    },
    async setPin(pin) { if (role === "parent") await updateDoc(doc(db, "families", famId), { pin: pin || null }); },
    async deleteKid(id) {
      const b = writeBatch(db); b.delete(parRef(id)); b.delete(kidRef(id)); await b.commit();
    },
    // ---- grown-up: manage kid devices ----
    async approvePairing(code, kids, name) {
      code = (code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const s = await getDoc(doc(db, "pairRequests", code)).catch(() => null);
      if (!s || !s.exists()) throw new Error("That code wasn't found. Check it, or make a new one on the child's device.");
      const at = s.data().createdAt && s.data().createdAt.toMillis ? s.data().createdAt.toMillis() : 0;
      if (Date.now() - at > 15 * 60 * 1000) throw new Error("That code has expired. Make a new one on the child's device.");
      const devUid = s.data().uid, rec = { name: name || "Kid device", kids, at: new Date().toISOString() };
      const b = writeBatch(db);
      b.set(doc(db, "devices", devUid), { fid: famId, ...rec });
      b.update(doc(db, "families", famId), { ["devices." + devUid]: rec });
      b.delete(doc(db, "pairRequests", code));
      await b.commit();
      return { uid: devUid, ...rec };
    },
    async removeDevice(devUid) {
      const b = writeBatch(db);
      b.delete(doc(db, "devices", devUid));
      b.update(doc(db, "families", famId), { ["devices." + devUid]: deleteField() });
      await b.commit();
    },
    async exportAll() {
      const f = await getDoc(doc(db, "families", famId)), ks = await getDocs(collection(db, "families", famId, "kids"));
      const fam = f.data(); delete fam.pin;
      const kids = []; for (const s of ks.docs) kids.push(await kidWithParent(s));
      return { account: { email: email() }, family: fam, children: kids };
    },
    async deleteFamily() {
      stopWatch();
      const f = await getDoc(doc(db, "families", famId));
      for (const d of Object.keys((f.exists() && f.data().devices) || {})) await deleteDoc(doc(db, "devices", d)).catch(() => {});
      const ks = await getDocs(collection(db, "families", famId, "kids"));
      for (const k of ks.docs) { await deleteDoc(parRef(k.id)).catch(() => {}); await deleteDoc(k.ref); }
      await deleteDoc(doc(db, "families", famId));
      await deleteDoc(doc(db, "users", uid()));
      famId = null;
      try { await A.deleteUser(me()); } catch (e) {}
      try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch (e) {}
      location.reload();
    },
    // Not invited: remove the sign-in Google just created (new person), or only sign out (existing family).
    async reject(deleteAccount) {
      stopWatch(); famId = null;
      if (deleteAccount) { try { await A.deleteUser(me()); return; } catch (e) {} }
      await A.signOut(auth);
    }
  });
} catch (e) {
  ready({ error: "Couldn't start: " + (e && e.message ? e.message : e) });
}
