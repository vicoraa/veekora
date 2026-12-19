/*
 * VEEKORA Firebase client bootstrap
 *
 * Configure this file with the Firebase Web App settings from:
 * Firebase Console > Project settings > Your apps > Web app.
 *
 * Firebase web configuration is public client configuration. It is NOT
 * a place for private keys, service-account JSON, Paystack secret keys,
 * social access tokens, Cloudflare R2 credentials, or signing secrets.
 *
 * VEEKORA media files are stored in Cloudflare R2 through secured backend
 * upload URLs. This file intentionally does not initialize Firebase Storage.
 *
 * Load pages that import this module with <script type="module">.
 */

import {
  initializeApp,
  getApp,
  getApps
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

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
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
  getFirestore
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

/*
 * Replace every YOUR_... value with the matching value from your
 * Firebase Web App configuration. Do not invent these values.
 */
const firebaseConfig = {
  apiKey: "YOUR_FIREBASE_WEB_API_KEY",
  authDomain: "YOUR_FIREBASE_PROJECT_ID.firebaseapp.com",
  projectId: "YOUR_FIREBASE_PROJECT_ID",
  messagingSenderId: "YOUR_FIREBASE_MESSAGING_SENDER_ID",
  appId: "YOUR_FIREBASE_WEB_APP_ID"
};

function validateFirebaseConfig(config) {
  const requiredKeys = [
    "apiKey",
    "authDomain",
    "projectId",
    "messagingSenderId",
    "appId"
  ];

  const missingKeys = requiredKeys.filter((key) => {
    const value = config[key];

    return (
      typeof value !== "string" ||
      value.trim() === "" ||
      value.startsWith("YOUR_")
    );
  });

  if (missingKeys.length > 0) {
    throw new Error(
      "VEEKORA Firebase is not configured. Add the following Firebase " +
      "Web App values in firebase.js: " +
      missingKeys.join(", ")
    );
  }

  if (!/^[a-zA-Z0-9-]+\.firebaseapp\.com$/.test(config.authDomain)) {
    throw new Error(
      "The Firebase authDomain does not look valid. Copy it from your " +
      "Firebase Web App configuration."
    );
  }
}

validateFirebaseConfig(firebaseConfig);

// Reuse the existing app if this module is initialized more than once.
const app = getApps().length > 0
  ? getApp()
  : initializeApp(firebaseConfig);

const auth = getAuth(app);
const db = getFirestore(app);

const googleProvider = new GoogleAuthProvider();

googleProvider.setCustomParameters({
  prompt: "select_account"
});

// Keep the user signed in across browser sessions on this device.
const authReady = setPersistence(auth, browserLocalPersistence);

auth.languageCode = "en";

function normalizeEmail(email) {
  if (typeof email !== "string") {
    throw new Error("Enter a valid email address.");
  }

  const normalized = email.trim().toLowerCase();

  if (
    normalized.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  ) {
    throw new Error("Enter a valid email address.");
  }

  return normalized;
}

function validatePassword(password) {
  if (typeof password !== "string" || password.length < 8) {
    throw new Error("Your password must contain at least 8 characters.");
  }

  if (password.length > 128) {
    throw new Error("Your password is too long.");
  }
}

async function registerWithEmail(email, password, displayName = "") {
  const normalizedEmail = normalizeEmail(email);
  validatePassword(password);

  if (typeof displayName !== "string") {
    throw new Error("Enter a valid name.");
  }

  const cleanName = displayName.trim();

  if (cleanName.length > 80) {
    throw new Error("Your name must be 80 characters or fewer.");
  }

  await authReady;

  const credential = await createUserWithEmailAndPassword(
    auth,
    normalizedEmail,
    password
  );

  try {
    if (cleanName) {
      await updateProfile(credential.user, {
        displayName: cleanName
      });
    }

    await sendEmailVerification(credential.user);
  } catch (error) {
    // The account may already exist if profile or verification setup fails.
    throw error;
  }

  return credential;
}

async function loginWithEmail(email, password) {
  const normalizedEmail = normalizeEmail(email);

  if (typeof password !== "string" || password.length === 0) {
    throw new Error("Enter your password.");
  }

  await authReady;

  return signInWithEmailAndPassword(
    auth,
    normalizedEmail,
    password
  );
}

async function loginWithGoogle() {
  await authReady;
  return signInWithPopup(auth, googleProvider);
}

async function requestPasswordReset(email) {
  const normalizedEmail = normalizeEmail(email);

  await authReady;

  return sendPasswordResetEmail(auth, normalizedEmail);
}

async function resendVerificationEmail(user = auth.currentUser) {
  await authReady;

  if (!user) {
    throw new Error("Please sign in before requesting verification.");
  }

  if (user.emailVerified) {
    throw new Error("This email address is already verified.");
  }

  return sendEmailVerification(user);
}

async function logoutUser() {
  await authReady;
  return signOut(auth);
}

export {
  app,
  auth,
  db,
  googleProvider,
  authReady,

  // Firebase SDK functions retained for existing page compatibility.
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,

  // VEEKORA authentication helpers.
  registerWithEmail,
  loginWithEmail,
  loginWithGoogle,
  requestPasswordReset,
  resendVerificationEmail,
  logoutUser
};
