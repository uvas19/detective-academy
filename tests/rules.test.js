// Security-rules tests. Run with:  npm run test:rules   (starts the Firestore emulator, runs these, stops it)
import { readFileSync } from "node:fs";
import { test, before, after, beforeEach } from "node:test";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp } from "firebase/firestore";

let env;
const PARENT = { email: "parent@example.com", email_verified: true };
const OTHER = { email: "other@example.com", email_verified: true };
const STRANGER = { email: "stranger@example.com", email_verified: true };
const ANON = { firebase: { sign_in_provider: "anonymous" } };
const kid = (name) => ({ name, grade: "4", avatar: "owl", track: "g4-m1", state: { ch: {} } });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-detective",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") }
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "allowlist/parent@example.com"), { invited: true });
    await setDoc(doc(db, "allowlist/other@example.com"), { invited: true });
    await setDoc(doc(db, "families/p1"), { members: { p1: "owner" }, owner: "p1", ownerEmail: "parent@example.com", pin: "1234", devices: {} });
    await setDoc(doc(db, "users/p1"), { familyId: "p1" });
    await setDoc(doc(db, "families/p1/kids/kidA"), kid("Asha"));
    await setDoc(doc(db, "families/p1/kids/kidB"), kid("Ravi"));
    await setDoc(doc(db, "families/p1/kids/kidA/parent/main"), { spent: 0, rewards: [], review: {}, claims: {} });
    await setDoc(doc(db, "devices/dev1"), { fid: "p1", kids: ["kidA"], name: "Laptop" });
    await setDoc(doc(db, "families/p2"), { members: { p2: "owner" }, owner: "p2", ownerEmail: "other@example.com", pin: "9999" });
    await setDoc(doc(db, "families/p2/kids/kidX"), kid("Zed"));
  });
});
const as = (uid, token) => env.authenticatedContext(uid, token).firestore();
const nobody = () => env.unauthenticatedContext().firestore();

test("public: can check one invite and read the GA switch, but not list or read families", async () => {
  await assertSucceeds(getDoc(doc(nobody(), "allowlist/parent@example.com")));
  await assertSucceeds(getDoc(doc(nobody(), "config/app")));
  await assertFails(getDocs(collection(nobody(), "allowlist")));
  await assertFails(getDoc(doc(nobody(), "families/p1")));
  await assertFails(getDoc(doc(nobody(), "families/p1/kids/kidA")));
});

test("grown-up: full access to own family only", async () => {
  const db = as("p1", PARENT);
  await assertSucceeds(getDoc(doc(db, "families/p1")));
  await assertSucceeds(getDoc(doc(db, "families/p1/kids/kidA")));
  await assertSucceeds(updateDoc(doc(db, "families/p1/kids/kidA/parent/main"), { spent: 5 }));
  await assertSucceeds(updateDoc(doc(db, "families/p1/kids/kidA"), { "state.xp": 10 }));
  await assertFails(getDoc(doc(db, "families/p2")));
  await assertFails(getDoc(doc(db, "families/p2/kids/kidX")));
  await assertFails(updateDoc(doc(db, "families/p1"), { members: { p1: "owner", p2: "parent" } }));
  await assertFails(updateDoc(doc(db, "families/p1"), { ownerEmail: "someone@else.com" }));
});

test("grown-up: kid names are validated", async () => {
  const db = as("p1", PARENT);
  await assertSucceeds(setDoc(doc(db, "families/p1/kids/kidC"), kid("Mia")));
  await assertFails(setDoc(doc(db, "families/p1/kids/kidD"), kid("A name that is far too long for this")));
  await assertFails(setDoc(doc(db, "families/p1/kids/kidE"), { name: "NoState", grade: "4", avatar: "owl" }));
});

test("not invited: no family, no data, even signed in", async () => {
  const db = as("s1", STRANGER);
  await assertFails(setDoc(doc(db, "families/s1"), { members: { s1: "owner" }, owner: "s1", ownerEmail: "stranger@example.com" }));
  await assertFails(setDoc(doc(db, "users/s1"), { familyId: "s1" }));
  await assertFails(getDoc(doc(db, "families/p1")));
});

test("unverified email is treated as not invited", async () => {
  const db = as("p1", { email: "parent@example.com", email_verified: false });
  await assertFails(getDoc(doc(db, "families/p1")));
});

test("revoking an invite cuts off the grown-up and that family's kid devices", async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "allowlist/parent@example.com"), { invited: false }));
  await assertFails(getDoc(doc(as("p1", PARENT), "families/p1")));
  await assertFails(getDoc(doc(as("dev1", ANON), "families/p1/kids/kidA")));
});

test("kid device: reads only its children, saves only their progress", async () => {
  const db = as("dev1", ANON);
  await assertSucceeds(getDoc(doc(db, "families/p1/kids/kidA")));
  await assertSucceeds(getDoc(doc(db, "families/p1/kids/kidA/parent/main")));
  await assertSucceeds(updateDoc(doc(db, "families/p1/kids/kidA"), { "state.ch.w1d1": { done: true }, updatedAt: serverTimestamp() }));
  await assertFails(getDoc(doc(db, "families/p1/kids/kidB")));
  await assertFails(getDoc(doc(db, "families/p1")));
  await assertFails(getDoc(doc(db, "families/p2/kids/kidX")));
});

test("kid device: cannot approve, spend, change rewards, rename, delete or re-pair", async () => {
  const db = as("dev1", ANON);
  await assertFails(updateDoc(doc(db, "families/p1/kids/kidA/parent/main"), { spent: -100 }));
  await assertFails(setDoc(doc(db, "families/p1/kids/kidA/parent/main"), { review: { w1d1: { status: "approved" } } }));
  await assertFails(updateDoc(doc(db, "families/p1/kids/kidA"), { name: "Hacker" }));
  await assertFails(deleteDoc(doc(db, "families/p1/kids/kidA")));
  await assertFails(updateDoc(doc(db, "devices/dev1"), { kids: ["kidA", "kidB"] }));
  await assertFails(setDoc(doc(db, "devices/dev2"), { fid: "p1", kids: ["kidB"] }));
  await assertFails(updateDoc(doc(db, "families/p1"), { pin: "0000" }));
});

test("unpaired device: can ask to pair, nothing else", async () => {
  const db = as("dev9", ANON);
  await assertSucceeds(setDoc(doc(db, "pairRequests/ABCD2345"), { uid: "dev9", createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(db, "pairRequests/WXYZ2345"), { uid: "dev1", createdAt: serverTimestamp() }));
  await assertFails(setDoc(doc(db, "pairRequests/SHORT"), { uid: "dev9", createdAt: serverTimestamp() }));
  await assertFails(getDocs(collection(db, "pairRequests")));
  await assertFails(getDoc(doc(db, "families/p1/kids/kidA")));
  await assertSucceeds(getDoc(doc(db, "devices/dev9")));
});

test("pairing: only the family's grown-up can register a device to it", async () => {
  await assertSucceeds(setDoc(doc(as("p1", PARENT), "devices/dev9"), { fid: "p1", kids: ["kidB"], name: "Tablet" }));
  await assertFails(setDoc(doc(as("p2", OTHER), "devices/dev8"), { fid: "p1", kids: ["kidA"], name: "Sneaky" }));
  await assertSucceeds(deleteDoc(doc(as("p1", PARENT), "devices/dev1")));
});

test("GA switch: inviteOnly false lets anyone create a family", async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "config/app"), { inviteOnly: false }));
  const db = as("s1", STRANGER);
  await assertSucceeds(setDoc(doc(db, "families/s1"), { members: { s1: "owner" }, owner: "s1", ownerEmail: "stranger@example.com" }));
  await assertFails(getDoc(doc(db, "families/p1")));
});
