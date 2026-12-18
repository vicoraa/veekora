/*
 * VEEKORA Firebase client setup
 *
 * Replace the placeholder configuration with your Firebase Web App values.
 * Never put social tokens, Paystack secrets or Cloudflare R2 credentials here.
 */

import { initializeApp } from
  'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';

import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile
} from
  'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';

import { getFirestore } from
  'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';

const firebaseConfig = {
  apiKey: 'YOUR_FIREBASE_WEB_API_KEY',
  authDomain: 'YOUR_FIREBASE_PROJECT_ID.firebaseapp.com',
  projectId: 'YOUR_FIREBASE_PROJECT_ID',
  storageBucket: 'YOUR_FIREBASE_PROJECT_ID.firebasestorage.app',
  messagingSenderId: 'YOUR_FIREBASE_MESSAGING_SENDER_ID',
  appId: 'YOUR_FIREBASE_WEB_APP_ID'
};

function validateConfig(config) {
  const required = [
    'apiKey',
    'authDomain',
    'projectId',
    'messagingSenderId',
    'appId'
  ];

  const missing = required.filter(key =>
    !config[key] || config[key].startsWith('YOUR_')
  );

  if (missing.length) {
    throw new Error(
      'Firebase configuration is incomplete: ' + missing.join(', ')
    );
  }
}

validateConfig(firebaseConfig);

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const googleProvider = new GoogleAuthProvider();

googleProvider.setCustomParameters({
  prompt: 'select_account'
});

await setPersistence(auth, browserLocalPersistence);

export {
  app,
  auth,
  db,
  googleProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile
};

export async function registerWithEmail(
  email,
  password,
  displayName = ''
) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must contain at least 8 characters.');
  }

  const credential = await createUserWithEmailAndPassword(
    auth,
    email.trim(),
    password
  );

  if (displayName.trim()) {
    await updateProfile(credential.user, {
      displayName: displayName.trim()
    });
  }

  await sendEmailVerification(credential.user);

  return credential;
}

export async function loginWithEmail(email, password) {
  return signInWithEmailAndPassword(
    auth,
    email.trim(),
    password
  );
}

export async function loginWithGoogle() {
  return signInWithPopup(auth, googleProvider);
}

export async function requestPasswordReset(email) {
  return sendPasswordResetEmail(auth, email.trim());
}

export async function logoutUser() {
  return signOut(auth);
}
